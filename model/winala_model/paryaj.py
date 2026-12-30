"""Read-only Paryaj Lakay reader for Winala (step 2, December 2026).

Reads the same public pre-match data the paryajlakay.com website loads for
any visitor: upcoming football events, markets and decimal odds. No account,
no bet, no betcode, no geoblock workaround. If the site refuses this
environment (403/429), the reader stops and says so instead of retrying
around it.

Scope: only the leagues Winala already covers (see sportscore.LEAGUES), only
matches that have not started, only the markets the model computes:
1X2 (10001), double chance (10008), total goals (10003), both teams to
score (10010). Team-name matching against Winala is step 3, not here: names
are kept exactly as Paryaj Lakay spells them.

Polite by design: one request at a time, a pause between requests, the
category tree cached for a day, event details cached for a few minutes,
explicit errors. Standard library only, so it runs anywhere Python does.

Usage:
    python -m winala_model.paryaj --days 10 --out paryaj.json
    python -m winala_model.paryaj --probe     # environment proof, 3 GETs
"""
from __future__ import annotations

import argparse
import http.client
import json
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path

SITE = "https://paryajlakay.com"
EVENTS_API = "https://hg-event-api-prod.sporty-tech.net/api/"
BETTING_API = "https://hg-betting-api-prod.sporty-tech.net/api/"
FOOTBALL_ENTRY_POINT = 101
PAGE_SIZE = 30  # the API caps `length` at 30 whatever we ask
UTC = timezone.utc

MARKET_1X2 = 10001
MARKET_GOALS = 10003
MARKET_DOUBLE_CHANCE = 10008
MARKET_BTTS = 10010
WANTED_MARKETS = {MARKET_1X2, MARKET_GOALS, MARKET_DOUBLE_CHANCE, MARKET_BTTS}


@dataclass(frozen=True)
class LeagueMap:
    winala_id: str          # public.leagues.id, same as sportscore.LEAGUES
    country: str            # country name as Paryaj Lakay spells it
    names: tuple[str, ...]  # league names accepted, exact after normalising


# League-level mapping only. Team matching is step 3.
# Names verified against the live category tree on 2026-12-17; Ligue 2 was
# absent that day (winter break), hence the accepted aliases and the
# "missing leagues" report instead of a crash.
LEAGUES = [
    LeagueMap("pl", "Angleterre", ("Premier League",)),
    LeagueMap("bundesliga", "Allemagne", ("Bundesliga",)),
    LeagueMap("bundesliga2", "Allemagne", ("Bundesliga 2", "2. Bundesliga")),
    LeagueMap("seriea", "Italie", ("Serie A",)),
    LeagueMap("serieb", "Italie", ("Serie B",)),
    LeagueMap("liga", "Espagne", ("LaLiga", "La Liga")),
    LeagueMap("liga2", "Espagne", ("LaLiga 2", "La Liga 2")),
    LeagueMap("l1", "France", ("Ligue 1",)),
    LeagueMap("l2", "France", ("Ligue 2",)),
    LeagueMap("liga-pt", "Portugal", ("Primeira Liga",)),
    LeagueMap("super-lig", "Turquie", ("Süper Lig", "Super Lig")),
    LeagueMap("super-league-gr", "Grèce", ("Super League",)),
    # Coverage lot 1, verified live 2026-12-17 (category ids 24145, 76896,
    # 24166, 25667): already in data.LEAGUES and in production
    # public.leagues, free football-data history (E1/SC0/N1/B1), every
    # current team aliased in team_matching. Scotland is the LEAF
    # "Premiership" under "D1 Écosse" -- accepting the parent name too
    # would resolve the parent id, which no event carries. Same reason
    # Greece above is the leaf "Super League", not "D1 Grèce".
    LeagueMap("championship", "Angleterre", ("Championship",)),
    LeagueMap("scotland", "Ecosse", ("Premiership",)),
    LeagueMap("eredivisie", "Pays-Bas", ("Eredivisie",)),
    LeagueMap("jupiler", "Belgique", ("D1 Belgique",)),
]


class ParyajError(RuntimeError):
    """Explicit failure: HTTP status when there is one, URL, short reason."""

    def __init__(self, reason: str, url: str = "", status: int | None = None):
        self.reason, self.url, self.status = reason, url, status
        super().__init__(f"{reason} (status={status} url={url})" if url else reason)


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c))
    return " ".join(text.lower().replace(".", " ").split())


@dataclass
class Client:
    cache_dir: Path = Path(__file__).resolve().parent.parent / ".cache" / "paryaj"
    pause_seconds: float = 0.8
    timeout: int = 25
    requests_made: int = 0
    cache_hits: int = 0
    _last_request: float = field(default=0.0, repr=False)

    def _headers(self) -> dict:
        return {
            "Origin": SITE,
            "Referer": f"{SITE}/sports/{FOOTBALL_ENTRY_POINT}",
            "Accept": "application/json",
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
                          "(KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        }

    def get_json(self, url: str, cache_key: str | None = None,
                 cache_ttl: timedelta | None = None):
        if cache_key and cache_ttl:
            cached = self._read_cache(cache_key, cache_ttl)
            if cached is not None:
                self.cache_hits += 1
                return cached
        data = self._get_json_live(url)
        if cache_key and cache_ttl:
            self._write_cache(cache_key, data)
        return data

    def _get_json_live(self, url: str):
        last: Exception | None = None
        for attempt in range(3):
            wait = self.pause_seconds - (time.monotonic() - self._last_request)
            if wait > 0:
                time.sleep(wait)
            self._last_request = time.monotonic()
            self.requests_made += 1
            try:
                req = urllib.request.Request(url, headers=self._headers())
                with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code in (403, 429):
                    # Refused environment or rate limit: stop, never work around it.
                    raise ParyajError(
                        "Paryaj Lakay refuse cet environnement" if e.code == 403
                        else "Paryaj Lakay limite le rythme (429), arrêt",
                        url, e.code) from e
                if e.code < 500:
                    raise ParyajError("réponse HTTP inattendue", url, e.code) from e
                last = e
            except (urllib.error.URLError, TimeoutError, json.JSONDecodeError,
                    http.client.IncompleteRead, ConnectionError) as e:
                # A body cut mid-stream (seen 2026-12-18) is a transient
                # network fault, retried like the others, never a crash.
                last = e
            time.sleep(2 * (attempt + 1))
        raise ParyajError(f"échec après 3 essais: {last}", url)

    def _cache_path(self, key: str) -> Path:
        return self.cache_dir / (urllib.parse.quote(key, safe="") + ".json")

    def _read_cache(self, key: str, ttl: timedelta):
        path = self._cache_path(key)
        try:
            blob = json.loads(path.read_text(encoding="utf-8"))
            saved = datetime.fromisoformat(blob["saved_at"])
            if datetime.now(UTC) - saved <= ttl:
                return blob["data"]
        except (OSError, ValueError, KeyError):
            return None
        return None

    def _write_cache(self, key: str, data) -> None:
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            self._cache_path(key).write_text(
                json.dumps({"saved_at": datetime.now(UTC).isoformat(), "data": data},
                           ensure_ascii=False), encoding="utf-8")
        except OSError:
            pass  # cache is an optimisation, never a reason to fail


def resolve_leagues(categories: list) -> tuple[dict[int, LeagueMap], list[str]]:
    """Map Paryaj category ids to Winala leagues, by country + exact league name.

    Returns (category_id -> LeagueMap, winala ids not found today). A league
    on winter break is simply absent from the tree; that is reported, not
    treated as an error, and never guessed.
    """
    wanted = {(_norm(lg.country), _norm(n)): lg for lg in LEAGUES for n in lg.names}
    found: dict[int, LeagueMap] = {}

    def walk(node: dict, country: str) -> None:
        lg = wanted.get((_norm(country), _norm(node.get("name", ""))))
        if lg is not None and lg.winala_id not in {x.winala_id for x in found.values()}:
            found[int(node["id"])] = lg
        for sub in node.get("subCategories") or []:
            walk(sub, country)

    for country_node in categories:
        walk(country_node, country_node.get("name", ""))
    missing = [lg.winala_id for lg in LEAGUES
               if lg.winala_id not in {x.winala_id for x in found.values()}]
    return found, missing


def _kickoff(event: dict) -> datetime | None:
    raw = event.get("expectedStart")
    if not raw:
        return None
    try:
        return datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        return None


def normalise_markets(event: dict) -> list[dict]:
    """The four Winala markets, available selections only, ids kept verbatim.

    Selection keys are stable and model-friendly: 1x2:1, dc:1x,
    goals:over_2.5, goals:under_2.5, btts:yes, btts:no.
    """
    selections: list[dict] = []
    for market in event.get("eventBetTypes") or []:
        bet_type = market.get("betTypeId")
        if bet_type not in WANTED_MARKETS:
            continue
        if not market.get("active", True) or not market.get("bettingAllowed", True):
            continue
        line = None
        if bet_type == MARKET_GOALS:
            try:
                line = float(json.loads(market.get("betTypeContext") or "{}")["total"])
            except (ValueError, KeyError, TypeError):
                continue  # a goals market without its line is unusable, skip it
        for item in market.get("eventBetTypeItems") or []:
            if not item.get("active", True) or not item.get("bettingAllowed", True):
                continue
            odds = item.get("odds")
            if not isinstance(odds, (int, float)) or odds <= 1.0:
                continue
            name = (item.get("shortName") or "").strip()
            if bet_type == MARKET_1X2 and name in ("1", "X", "2"):
                key = f"1x2:{name.lower()}"
            elif bet_type == MARKET_DOUBLE_CHANCE and name in ("1X", "12", "X2"):
                key = f"dc:{name.lower()}"
            elif bet_type == MARKET_BTTS and _norm(name) in ("oui", "non"):
                key = "btts:yes" if _norm(name) == "oui" else "btts:no"
            elif bet_type == MARKET_GOALS and name.startswith((">", "<")):
                key = f"goals:{'over' if name[0] == '>' else 'under'}_{line}"
            else:
                continue
            selections.append({
                "key": key,
                "selection_id": item["id"],       # id a betcode would need, step 4
                "bet_type_id": bet_type,
                "market_name": market.get("name"),
                "line": line,
                "name": name,
                "odds": float(odds),
            })
    return sorted(selections, key=lambda s: s["key"])


def normalise_event(event: dict, league: LeagueMap, read_at: datetime) -> dict:
    kickoff = _kickoff(event)
    return {
        "paryaj_event_id": event["id"],
        "display_id": event.get("displayId"),
        "source_ref": event.get("sourceRef"),
        "winala_league_id": league.winala_id,
        "paryaj_category_id": event.get("categoryId"),
        "paryaj_category_path": event.get("categoryPath"),
        "paryaj_categories": event.get("categories"),
        "kickoff_utc": kickoff.isoformat() if kickoff else None,
        "home_team": event.get("homeTeamName"),   # raw spelling, matching is step 3
        "away_team": event.get("awayTeamName"),
        "state_details": event.get("stateDetails"),
        "odds_read_at": read_at.isoformat(),
        "selections": normalise_markets(event),
    }


def read_upcoming(client: Client, days: int = 10, now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    horizon = now + timedelta(days=days)
    categories = client.get_json(
        f"{EVENTS_API}eventcategories/{FOOTBALL_ENTRY_POINT}?l=fr",
        cache_key="categories-101", cache_ttl=timedelta(hours=24))
    by_category, missing = resolve_leagues(categories)

    # The list is chronological and capped at 30 per page; the category
    # filter parameters the site ignores are not used. We page until the
    # horizon, keeping only covered leagues, then read each kept match once
    # for its full markets (the list carries only the main market).
    from .youth_guard import youth_reason
    kept: list[tuple[dict, LeagueMap]] = []
    youth_rejected: list[dict] = []
    seen: set[int] = set()
    pages = scanned = 0
    offset = 0
    while True:
        page = client.get_json(
            f"{EVENTS_API}events/sports?offset={offset}&length={PAGE_SIZE}"
            f"&entryPointId={FOOTBALL_ENTRY_POINT}&l=fr")
        if not isinstance(page, list) or not page:
            break
        pages += 1
        scanned += len(page)
        for event in page:
            league = by_category.get(event.get("categoryId"))
            kickoff = _kickoff(event)
            if (league and kickoff and now < kickoff <= horizon
                    and event.get("stateDetails") == "NotStarted"
                    and not event.get("isVirtual")
                    and event["id"] not in seen):
                # Youth guard (Maxime 2026-12-29): U18/U19/U21/reserve
                # never enters, logged with reason. B teams stay.
                reason = youth_reason(event.get("homeTeamName"),
                                      event.get("awayTeamName"),
                                      event.get("categoryPath"))
                seen.add(event["id"])
                if reason:
                    youth_rejected.append({"paryaj_event_id": event["id"],
                                           "reason": reason})
                    continue
                kept.append((event, league))
        last_kickoff = _kickoff(page[-1])
        if len(page) < PAGE_SIZE or (last_kickoff and last_kickoff > horizon):
            break
        offset += PAGE_SIZE

    matches, detail_errors = [], []
    for event, league in kept:
        read_at = datetime.now(UTC)
        try:
            detail = client.get_json(
                f"{EVENTS_API}events/{event['id']}?l=fr",
                cache_key=f"event-{event['id']}", cache_ttl=timedelta(minutes=10))
        except ParyajError as e:
            if e.status in (403, 429):
                raise
            detail_errors.append({"paryaj_event_id": event["id"], "error": str(e)})
            continue
        matches.append(normalise_event(detail, league, read_at))

    matches.sort(key=lambda m: (m["kickoff_utc"] or "", m["paryaj_event_id"]))
    per_league: dict[str, int] = {}
    for m in matches:
        per_league[m["winala_league_id"]] = per_league.get(m["winala_league_id"], 0) + 1
    return {
        "source": "paryajlakay.com (public pre-match data, read-only)",
        "read_at": datetime.now(UTC).isoformat(),
        "horizon_days": days,
        "leagues_missing_today": missing,
        "matches_per_league": per_league,
        "detail_errors": detail_errors,
        "youth_rejected": youth_rejected,
        "stats": {"pages_scanned": pages, "events_scanned": scanned,
                  "matches_kept": len(matches),
                  "selections": sum(len(m["selections"]) for m in matches),
                  "http_requests": client.requests_made,
                  "cache_hits": client.cache_hits},
        "matches": matches,
    }


def probe(client: Client) -> dict:
    """Environment proof: three read-only GETs, no account, no bet, no POST."""
    checks = []
    targets = [
        ("site", f"{SITE}/sports/{FOOTBALL_ENTRY_POINT}"),
        ("events", f"{EVENTS_API}events/sports?offset=0&length=3"
                   f"&entryPointId={FOOTBALL_ENTRY_POINT}&l=fr"),
        ("categories", f"{EVENTS_API}eventcategories/{FOOTBALL_ENTRY_POINT}?l=fr"),
    ]
    for name, url in targets:
        wait = client.pause_seconds - (time.monotonic() - client._last_request)
        if wait > 0:
            time.sleep(wait)
        client._last_request = time.monotonic()
        try:
            req = urllib.request.Request(url, headers=client._headers())
            with urllib.request.urlopen(req, timeout=client.timeout) as resp:
                body = resp.read()
                checks.append({"check": name, "url": url, "status": resp.status,
                               "bytes": len(body)})
        except urllib.error.HTTPError as e:
            checks.append({"check": name, "url": url, "status": e.code, "bytes": 0})
        except Exception as e:  # network, DNS, timeout: report, do not hide
            checks.append({"check": name, "url": url, "status": None, "error": str(e)})
    ok = all(c.get("status") == 200 for c in checks)
    return {"read_at": datetime.now(UTC).isoformat(),
            "environment_accepted": ok, "checks": checks}


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Lecteur Paryaj Lakay, lecture seule")
    ap.add_argument("--days", type=int, default=10)
    ap.add_argument("--out", help="fichier JSON de sortie (défaut: stdout)")
    ap.add_argument("--probe", action="store_true",
                    help="preuve d'environnement seulement, 3 GET en lecture seule")
    ap.add_argument("--pause", type=float, default=0.8,
                    help="pause minimale entre requêtes, en secondes")
    args = ap.parse_args(argv)
    client = Client(pause_seconds=args.pause)
    try:
        result = probe(client) if args.probe else read_upcoming(client, days=args.days)
    except ParyajError as e:
        print(json.dumps({"error": e.reason, "status": e.status, "url": e.url},
                         ensure_ascii=False, indent=2), file=sys.stderr)
        return 2
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
        summary = {k: result[k] for k in result if k != "matches"}
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    else:
        print(text)
    return 0 if (not args.probe or result["environment_accepted"]) else 3


if __name__ == "__main__":
    raise SystemExit(main())
