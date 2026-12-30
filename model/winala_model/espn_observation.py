"""ESPN lineup observation collection (Maxime, 2026-12-29).

Rule, in his words: Dixon stays the base, the IA only adds what Dixon
does not have, an IA analysis alone never counts. This module is the
observation half of that rule and nothing more: after matches finish,
it stores the confirmed ESPN lineups (starters, bench, formation) so a
later backtest can measure, on sealed predictions, whether an
absence adjustment would have beaten Dixon alone. It reads no
probability, writes no probability, and no published number changes
because of it. The adjustment itself does not exist yet and will only
exist if that backtest proves a gain on picks never used for tuning.

Mechanics: scoreboards of the last days per Winala league (same ESPN
codes as espn_results), finished events only, one summary fetch per
event not already stored, rows upserted ignore-duplicates on the ESPN
event id, so re-running is always safe and cheap. Team names keep the
ESPN spelling and, when resolvable through the same alias table as
settlement, the Winala canonical name beside it; an unresolved name
is stored as ESPN-only and logged, never guessed.

Failure posture: observation must never break the pipeline. A missing
table (SQL not pasted yet), an ESPN outage or a malformed summary is
logged and the run continues; settlement and publishing are untouched.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

from .espn_results import ESPN_ALIASES, ESPN_LEAGUES

TABLE = "/rest/v1/espn_lineup_observations"
MAX_SUMMARIES_PER_RUN = 120


def _player(p: dict) -> dict | None:
    athlete = p.get("athlete") or {}
    name = athlete.get("displayName") or athlete.get("fullName")
    if not name:
        return None
    position = (p.get("position") or {}).get("abbreviation")
    return {"espn_id": str(athlete.get("id") or "") or None,
            "name": name,
            "jersey": str(p.get("jersey") or "") or None,
            "position": position,
            "starter": bool(p.get("starter"))}


def parse_summary(league: str, event: dict, summary: dict,
                  known: set[str] | None = None) -> dict | None:
    """One finished ESPN event + its summary -> one observation row.

    None when the summary carries no usable lineup for either side
    (ESPN sometimes publishes the score before the rosters): the event
    stays unstored and a later run retries it inside the window.
    """
    from .team_matching import resolve_team
    comps = (event.get("competitions") or [{}])[0].get("competitors") or []
    sides = {c.get("homeAway"): c for c in comps}
    rosters = {r.get("homeAway"): r for r in summary.get("rosters") or []}
    if "home" not in sides or "away" not in sides:
        return None
    row: dict = {"espn_event_id": str(event.get("id") or ""),
                 "league": league,
                 "espn_league_code": ESPN_LEAGUES.get(league),
                 "kickoff_utc": str(event.get("date") or "")}
    if not row["espn_event_id"] or not row["kickoff_utc"]:
        return None
    for side in ("home", "away"):
        raw = ((sides[side].get("team") or {}).get("displayName") or "").strip()
        roster = rosters.get(side) or {}
        players = [q for q in (_player(p) for p in roster.get("roster") or [])
                   if q]
        starters = [q for q in players if q["starter"]]
        if not raw or len(starters) < 7:
            return None
        # The alias table was verified team by team against the league
        # histories (espn_results), so it resolves without a download;
        # a known set, when the caller has one, resolves the rest.
        resolved = ESPN_ALIASES.get(league, {}).get(raw)
        if not resolved and known:
            resolved = resolve_team(league, raw, known)[0]
            if not resolved:
                print(f"OBSERVATION ESPN {league} : équipe non résolue "
                      f"{raw!r}, nom ESPN seul stocké")
        try:
            goals = int(sides[side]["score"])
        except (KeyError, TypeError, ValueError):
            goals = None
        row[f"{side}_team_espn"] = raw
        row[f"{side}_team_winala"] = resolved
        row[f"{side}_formation"] = roster.get("formation")
        row[f"{side}_starters"] = starters
        row[f"{side}_bench"] = [q for q in players if not q["starter"]]
        row[f"{side}_goals"] = goals
    return row


def _finished_events(session, code: str, days: int,
                     now: datetime) -> list[dict]:
    out = []
    for back in range(days):
        day = (now - timedelta(days=back)).strftime("%Y%m%d")
        r = session.get(
            f"https://site.api.espn.com/apis/site/v2/sports/soccer/"
            f"{code}/scoreboard?dates={day}", timeout=20,
            headers={"User-Agent": "winala-model/1.0"})
        r.raise_for_status()
        for e in r.json().get("events") or []:
            if ((e.get("status") or {}).get("type") or {}).get("completed"):
                out.append(e)
    return out


def collect(db, now: datetime | None = None, days: int = 4,
            dry_run: bool = False, session=None,
            known_by_league: dict | None = None) -> dict:
    """Collect finished-match lineups for every Winala league.

    Never raises. Returns counts for the run log: seen finished events,
    already stored, newly stored, skipped without usable lineup.
    """
    stats = {"finished": 0, "already": 0, "stored": 0, "skipped": 0}
    try:
        now = now or datetime.now(timezone.utc)
        if session is None:
            import requests
            session = requests.Session()
        existing: set[str] = set()
        if not dry_run:
            rows = db.get_service(TABLE, {"select": "espn_event_id",
                                          "order": "kickoff_utc.desc",
                                          "limit": 2000})
            existing = {str(r["espn_event_id"]) for r in rows or []}
        fetched = 0
        for league in sorted(ESPN_LEAGUES):
            try:
                events = _finished_events(session, ESPN_LEAGUES[league],
                                          days, now)
            except Exception as e:  # one league down: others still collect
                print(f"OBSERVATION ESPN {league} indisponible ({e}), "
                      "ligue sautée, pipeline intact")
                continue
            known = None
            for event in events:
                stats["finished"] += 1
                event_id = str(event.get("id") or "")
                if event_id in existing:
                    stats["already"] += 1
                    continue
                if fetched >= MAX_SUMMARIES_PER_RUN:
                    stats["skipped"] += 1
                    continue
                if known is None and known_by_league is not None:
                    known = set(known_by_league.get(league, ())) or None
                try:
                    r = session.get(
                        f"https://site.api.espn.com/apis/site/v2/sports/"
                        f"soccer/{ESPN_LEAGUES[league]}/summary"
                        f"?event={event_id}", timeout=20,
                        headers={"User-Agent": "winala-model/1.0"})
                    r.raise_for_status()
                    fetched += 1
                    row = parse_summary(league, event, r.json(), known)
                except Exception as e:
                    print(f"OBSERVATION ESPN {league} match {event_id} "
                          f"illisible ({e}), réessai au prochain run")
                    stats["skipped"] += 1
                    continue
                if row is None:
                    stats["skipped"] += 1
                    continue
                if dry_run:
                    print(f"[dry-run] OBSERVATION {league} "
                          f"{row['home_team_espn']} - "
                          f"{row['away_team_espn']} "
                          f"{len(row['home_starters'])}+"
                          f"{len(row['away_starters'])} titulaires")
                else:
                    db.write_service(
                        "POST", TABLE, row,
                        prefer="resolution=ignore-duplicates")
                    existing.add(event_id)
                stats["stored"] += 1
        print(f"OBSERVATION ESPN : {stats['finished']} matchs terminés vus, "
              f"{stats['already']} déjà stockés, {stats['stored']} nouveaux, "
              f"{stats['skipped']} sans composition exploitable. "
              "Aucune probabilité touchée.")
    except Exception as e:  # missing table, no service key, network: log only
        print(f"OBSERVATION ESPN non collectée ({e}). SQL "
              "20261229000000_espn_lineup_observations.sql appliqué ? "
              "Le pipeline continue, aucune probabilité touchée.")
    return stats
