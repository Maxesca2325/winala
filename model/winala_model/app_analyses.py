"""Step 7A: fill the Winala app from Paryaj Lakay, no paid API.

The product, as Maxime built it: the person chooses their team/match, asks
for the analysis already recorded (1 credit), then later takes their own
betcode or direct Paryaj Lakay link (7B). Winala imposes no ticket here.

Each run: matches and real odds read from Paryaj Lakay (existing reader),
the existing Dixon-Coles model fitted on free football-data history and
anchored on Paryaj's own odds, one recorded STANDARD analysis per matched
match in the EXISTING schema (matches + model_predictions through the
service_role ingest_prediction RPC, which also seals the public tracker
on first sight, before kickoff). Public cards still show only the
number-free confidence label: every number, and the Paryaj selection ids
and odds stored in the analysis for the 7B basket, live in
model_predictions.content_json, reachable only through unlock/get_analysis.
One free match per Haiti day. Settlement and refunds without SportScore:
exact canonical names against free results; a match with no result 7 days
after kickoff is marked POSTPONED, which runs the database refund trigger
and voids its tracker picks. Never a guessed score. Idempotent everywhere
(upserts, settle only open rows, refund trigger once). No logos needed:
the app draws initial/colour chips. No bet, no account, no secret in code.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

UTC = timezone.utc
HAITI = ZoneInfo("America/Port-au-Prince")
VOID_AFTER_DAYS = 7
# Verified in production public.leagues on 2026-12-17: all 12 covered
# leagues already exist, no migration needed.
LEAGUE_NAMES = {"pl": "Premier League", "bundesliga": "Bundesliga",
                "bundesliga2": "2. Bundesliga", "seriea": "Serie A",
                "serieb": "Serie B", "liga": "La Liga", "liga2": "La Liga 2",
                "l1": "Ligue 1", "l2": "Ligue 2", "liga-pt": "Primeira Liga",
                "super-lig": "Süper Lig", "super-league-gr": "Super League"}


def _pct(p: float) -> str:
    return f"{round(p * 100)} %"


def build_arguments(out: dict, home: str, away: str) -> list[str]:
    """Same fixed French templates as supabase/functions/_shared/arguments.ts
    (v1: no LLM, model numbers only), because this path writes through the
    service_role RPC directly instead of the ingest Edge Function."""
    p = out["probabilities"]
    ph, pd, pa = p["home"], p["draw"], p["away"]
    fav, fp, other, qp = (home, ph, away, pa) if ph >= pa else (away, pa, home, ph)
    if pd >= max(ph, pa):
        first = (f"Match très serré : le nul est l'issue la plus probable ({_pct(pd)}), "
                 f"devant {home} ({_pct(ph)}) et {away} ({_pct(pa)}).")
    elif fp - qp >= 0.2:
        first = f"{fav} gagne dans {_pct(fp)} des scénarios du modèle, contre {_pct(qp)} pour {other}. Écart net."
    elif fp - qp >= 0.08:
        first = f"{fav} part devant ({_pct(fp)}) mais {other} reste dans le coup ({_pct(qp)}), avec {_pct(pd)} de nul."
    else:
        first = f"Match équilibré : {home} {_pct(ph)}, nul {_pct(pd)}, {away} {_pct(pa)}."
    ou = out["markets"]["over_under_2_5"]
    xg = out.get("expected_goals")
    suffix = (f" ({str(round(xg['home'], 1)).replace('.', ',')} – "
              f"{str(round(xg['away'], 1)).replace('.', ',')} buts attendus)") if xg else ""
    goals = (f"Plus de 2,5 buts dans {_pct(ou['confidence'])} des scénarios{suffix} : le modèle attend un match ouvert."
             if ou["prediction"] == "Over" else
             f"Moins de 2,5 buts dans {_pct(ou['confidence'])} des scénarios{suffix} : le modèle attend un match fermé.")
    cs = out["markets"]["correct_score"]
    third = (f"Score le plus probable : {cs['prediction']} ({_pct(cs['confidence'])}). "
             f"Un score exact reste rare : environ 1 fois sur {max(2, round(1 / cs['confidence']))}.")
    return [first, goals, third]


def analysis_payload(match: dict, mk: dict) -> dict:
    """Existing model JSON contract + the locked Paryaj block for 7B."""
    from .markets import model_output
    from .tickets import LABELS, probabilities
    mid = f"paryaj-{match['paryaj_event_id']}"
    home, away = match["home_team"], match["away_team"]
    out = model_output(mid, home, away, mk, None)  # value bets stay off
    out["key_arguments"] = build_arguments(out, home, away)
    probs = probabilities(mk)
    out["paryaj"] = {
        "event_id": match["paryaj_event_id"], "display_id": match.get("display_id"),
        "odds_read_at": match.get("odds_read_at"), "kickoff_utc": match["kickoff_utc"],
        "league": match["winala_league_id"],
        "winala_home": match.get("winala_home"), "winala_away": match.get("winala_away"),
        "selections": [
            {"key": s["key"], "selection_id": s["selection_id"], "odds": s["odds"],
             "label": LABELS[s["key"]].format(home=home, away=away),
             "probability": round(float(probs[s["key"]]), 4),
             "market_name": s.get("market_name"), "line": s.get("line"), "name": s.get("name")}
            for s in match["selections"] if s["key"] in probs],
    }
    return {"match": {"id": mid, "league_id": match["winala_league_id"],
                      "league_name": LEAGUE_NAMES[match["winala_league_id"]],
                      "home_team": home, "away_team": away,
                      "kickoff_time": match["kickoff_utc"]},
            "output": out}


def analyse_matches(read: dict, now: datetime, first_year: int = 2023) -> dict:
    """Every matched upcoming match (the reader's horizon), not a ticket pool."""
    import pandas as pd
    from . import data, dixon_coles
    from .blend import anchored_matrix, devig
    from .markets import markets_from_matrix
    from .team_matching import DIVISIONS, match_matches
    from .tickets import BLEND, XI
    leagues = sorted({m["winala_league_id"] for m in read["matches"]})
    history, known = {}, {}
    for lg in leagues:
        h = data.load_history(DIVISIONS[lg], first_year)
        history[lg], known[lg] = h, set(h.HomeTeam) | set(h.AwayTeam)
    accepted, rejected = match_matches(read["matches"], known)
    payloads = []
    for lg in leagues:
        rows = [m for m in accepted if m["winala_league_id"] == lg
                and datetime.fromisoformat(m["kickoff_utc"]) > now]
        if not rows:
            continue
        fit = dixon_coles.fit(history[lg], pd.Timestamp(now), xi=XI)
        for m in rows:
            sel = {s["key"]: s for s in m["selections"]}
            lam, mu = fit.rates(m["winala_home"], m["winala_away"])
            m1 = (devig([sel[k]["odds"] for k in ("1x2:1", "1x2:x", "1x2:2")])
                  if all(k in sel for k in ("1x2:1", "1x2:x", "1x2:2")) else None)
            over = None
            if "goals:under_2.5" in sel and "goals:over_2.5" in sel:
                v = devig([sel["goals:under_2.5"]["odds"], sel["goals:over_2.5"]["odds"]])
                over = float(v[1]) if v is not None else None
            mat = anchored_matrix(lam, mu, fit.rho, m1, over, BLEND if m1 is not None else 0.0)
            payloads.append(analysis_payload(m, markets_from_matrix(mat)))
    payloads.sort(key=lambda p: p["match"]["kickoff_time"])
    return {"payloads": payloads, "rejected": rejected, "known": known}


def free_matches(payloads: list[dict]) -> list[dict]:
    """One free match per Haiti day: the one the model is most sure about
    (the rule the old pipeline already used)."""
    best: dict[str, tuple[float, str]] = {}
    for p in payloads:
        day = datetime.fromisoformat(p["match"]["kickoff_time"]).astimezone(HAITI).date().isoformat()
        top = max(p["output"]["probabilities"].values())
        if day not in best or top > best[day][0]:
            best[day] = (top, p["match"]["id"])
    return [{"day": d, "match_id": mid} for d, (_, mid) in sorted(best.items())]


def pick_result(market: str, pick: str, home: str, away: str, hg: int, ag: int) -> str:
    if market == "1X2":
        actual = home if hg > ag else away if ag > hg else "Nul"
        return "WIN" if pick == actual else "LOSS"
    if market == "BTTS":
        return "WIN" if pick == ("Oui" if hg > 0 and ag > 0 else "Non") else "LOSS"
    if market == "Plus/Moins 2,5":
        return "WIN" if pick == ("Over" if hg + ag > 2.5 else "Under") else "LOSS"
    if market == "Score exact":
        return "WIN" if pick == f"{hg}-{ag}" else "LOSS"
    raise ValueError(market)


def settlement_plan(matches: list[dict], tracker: list[dict], results: list[dict],
                    known: dict, now: datetime) -> dict:
    """Pure plan: finished (exact score), postponed (>7 days, no result),
    still waiting. Only paryaj- matches; SportScore rows are not guessed."""
    from .daily_tickets import find_score
    from .team_matching import resolve_team
    finished, postponed, waiting = [], [], []
    picks: dict[str, list[dict]] = {}
    for r in tracker:
        if r.get("result") is None and r.get("predicted_pick"):
            picks.setdefault(r["match_id"], []).append(r)
    for m in matches:
        if not str(m["id"]).startswith("paryaj-") or m.get("status") != "SCHEDULED":
            continue
        kickoff = datetime.fromisoformat(str(m["kickoff_time"]).replace("Z", "+00:00"))
        if kickoff > now - timedelta(hours=2):
            continue
        lg = m["league_id"]
        home, _ = resolve_team(lg, m["home_team"], set(known.get(lg, ())))
        away, _ = resolve_team(lg, m["away_team"], set(known.get(lg, ())))
        score = find_score({"kickoff_utc": kickoff.isoformat(), "league": lg,
                            "winala_home": home, "winala_away": away}, results) if home and away else None
        if score is not None:
            finished.append({"match": m, "score": score,
                             "picks": [{"market": r["market"],
                                        "result": pick_result(r["market"], r["predicted_pick"],
                                                              m["home_team"], m["away_team"], *score)}
                                       for r in picks.get(m["id"], [])]})
        elif now - kickoff > timedelta(days=VOID_AFTER_DAYS):
            postponed.append(m)  # DB trigger refunds unlocks and voids picks
        else:
            waiting.append(m["id"])
    return {"finished": finished, "postponed": postponed, "waiting": waiting}


def publish(db, read: dict, now: datetime, dry_run: bool = False) -> dict:
    """Settle/refund first, then record analyses and free matches. Loud."""
    from .daily_tickets import free_results
    analysed = analyse_matches(read, now)
    payloads, known = analysed["payloads"], analysed["known"]
    since = (now - timedelta(days=30)).isoformat()
    # Params as a dict, encoded by the client: 'since' ends in +00:00 and
    # a raw '+' in a URL is read as a space by Supabase (run #2 failure).
    matches = db.get_public("/rest/v1/matches",
                            {"select": "id,league_id,home_team,away_team,kickoff_time,status",
                             "kickoff_time": f"gte.{since}", "limit": 500})
    pending_leagues = {m["league_id"] for m in matches
                       if str(m["id"]).startswith("paryaj-") and m.get("status") == "SCHEDULED"
                       and m["league_id"] in LEAGUE_NAMES}
    plan = {"finished": [], "postponed": [], "waiting": []}
    if pending_leagues:
        for lg in pending_leagues:  # aliases need that league's known teams
            if lg not in known:
                from . import data
                from .team_matching import DIVISIONS
                h = data.load_history(DIVISIONS[lg], 2023)
                known[lg] = set(h.HomeTeam) | set(h.AwayTeam)
        tracker = db.rpc_public("get_public_tracker", {"p_limit": 500}) or []
        plan = settlement_plan(matches, tracker, free_results(pending_leagues), known, now)
    if not dry_run:
        for f in plan["finished"]:
            for p in f["picks"]:
                db.rpc("settle_prediction", {"p_match_id": f["match"]["id"],
                                             "p_market": p["market"], "p_result": p["result"]})
            db.patch_match(f["match"]["id"], {"status": "FINISHED"})
        for m in plan["postponed"]:
            db.patch_match(m["id"], {"status": "POSTPONED"})  # refund trigger
        for p in payloads:
            db.rpc("ingest_prediction", {"p_match": p["match"], "p_type": "STANDARD",
                                         "p_output": p["output"]})
        for fm in free_matches(payloads):
            db.upsert_free_match(fm)
    summary = {"analyses": len(payloads), "rejected": len(analysed["rejected"]),
               "free_matches": len(free_matches(payloads)),
               "finished": len(plan["finished"]), "postponed_refunded": len(plan["postponed"]),
               "waiting_result": len(plan["waiting"]),
               "per_league": {}}
    for p in payloads:
        lg = p["match"]["league_id"]
        summary["per_league"][lg] = summary["per_league"].get(lg, 0) + 1
    print(f"APP WINALA : {summary['analyses']} analyses enregistrées "
          f"{summary['per_league']}, {summary['free_matches']} matchs gratuits, "
          f"{summary['finished']} réglés, {summary['postponed_refunded']} reportés/remboursés, "
          f"{summary['waiting_result']} en attente de résultat, {summary['rejected']} rejetés")
    return summary
