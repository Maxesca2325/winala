"""Fast free results from ESPN's public scoreboard (no key).

Why (2026-12-19): football-data.co.uk publishes a round days later
(checked that morning: last results 2026-12-14, Friday's matches
absent), so an hourly settlement run had nothing to settle and the
public history looked frozen. ESPN's scoreboard has the final score
the same evening. It is the FIRST source for the last days;
football-data stays the archive and the fallback. Only finished
matches (completed), exact team resolution through team_matching
plus the ESPN spellings below, verified 2026-12-19 team by team
against each league's current football-data list. An unresolved
name is skipped and logged, never guessed. Any ESPN failure is
logged and settlement continues on football-data alone.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

ESPN_LEAGUES = {"pl": "eng.1", "championship": "eng.2", "scotland": "sco.1",
                "bundesliga": "ger.1", "bundesliga2": "ger.2", "seriea": "ita.1",
                "serieb": "ita.2", "liga": "esp.1", "liga2": "esp.2",
                "l1": "fra.1", "l2": "fra.2", "eredivisie": "ned.1",
                "jupiler": "bel.1", "liga-pt": "por.1", "super-lig": "tur.1",
                "super-league-gr": "gre.1"}

ESPN_ALIASES = {
 "championship": {"Norwich City": "Norwich", "West Ham United": "West Ham",
                  "Wolverhampton Wanderers": "Wolves"},
 "scotland": {"Heart of Midlothian": "Hearts"},
 "bundesliga": {"Hamburg SV": "Hamburg", "SV Elversberg": "Elversberg"},
 "bundesliga2": {"1. FC Heidenheim 1846": "Heidenheim", "Dynamo Dresden": "Dresden",
                 "TSV Eintracht Braunschweig": "Braunschweig", "VfL Bochum": "Bochum",
                 "VfL Osnabruck": "Osnabruck"},
 "seriea": {"Internazionale": "Inter"},
 "liga": {"Deportivo": "La Coruna"},
 "liga2": {"RC Celta Fortuna": "Celta B", "Real Sociedad II": "Sociedad B"},
 "l1": {"AJ Auxerre": "Auxerre"},
 "l2": {"AS Nancy Lorraine": "Nancy", "Clermont Foot": "Clermont",
        "Dijon FCO": "Dijon", "Red Star FC 93": "Red Star",
        "Rodez Aveyron": "Rodez", "Saint-Étienne": "St Etienne",
        "Stade Laval": "Laval", "Stade de Reims": "Reims"},
 "eredivisie": {"ADO Den Haag": "Den Haag", "NEC Nijmegen": "Nijmegen"},
 "jupiler": {"Cercle Brugge KSV": "Cercle Brugge", "KAA Gent": "Gent",
             "KV Kortrijk": "Kortrijk", "KV Mechelen": "Mechelen",
             "OH Leuven": "Oud-Heverlee Leuven", "Racing Genk": "Genk",
             "Royal Charleroi SC": "Charleroi", "Sint-Truidense": "St Truiden",
             "Standard Liege": "Standard", "Union St.-Gilloise": "St. Gilloise",
             "Waasland-Beveren": "Beveren"},
 "liga-pt": {"Académico de Viseu": "Academico Viseu", "Braga": "Sp Braga",
             "C.D. Nacional": "Nacional", "Vitória de Guimaraes": "Guimaraes"},
 "super-lig": {"Amed SFK": "Amedspor", "Caykur Rizespor": "Rizespor",
               "Erzurum BB": "Erzurumspor", "Goztepe": "Goztep",
               "Istanbul Basaksehir": "Buyuksehyr"},
 "super-league-gr": {"Asteras Tripoli": "Asteras Tripolis"},
}


def parse_events(league: str, events: list[dict], known: set[str]) -> list[dict]:
    """Finished ESPN events -> the same result rows as football-data."""
    from .team_matching import resolve_team
    out = []
    for e in events:
        status = ((e.get("status") or {}).get("type") or {})
        if not status.get("completed"):
            continue
        comps = (e.get("competitions") or [{}])[0].get("competitors") or []
        sides = {c.get("homeAway"): c for c in comps}
        if "home" not in sides or "away" not in sides:
            continue
        names, goals, ok = {}, {}, True
        for side in ("home", "away"):
            raw = (sides[side].get("team") or {}).get("displayName", "")
            target = ESPN_ALIASES.get(league, {}).get(raw)
            name = target if target in known else resolve_team(league, raw, known)[0]
            try:
                goals[side] = int(sides[side]["score"])
            except (KeyError, TypeError, ValueError):
                ok = False
            if not name:
                print(f"ESPN {league} : équipe non résolue {raw!r}, score ignoré")
                ok = False
            names[side] = name
        if not ok or names["home"] == names["away"]:
            continue
        kickoff = datetime.fromisoformat(str(e["date"]).replace("Z", "+00:00"))
        out.append({"league": league, "home": names["home"], "away": names["away"],
                    "kickoff": kickoff, "home_goals": goals["home"],
                    "away_goals": goals["away"]})
    return out


def recent_results(leagues: set[str], known_by_league: dict,
                   now: datetime | None = None, days: int = 8) -> list[dict]:
    import requests
    now = now or datetime.now(timezone.utc)
    out, session = [], requests.Session()
    for lg in sorted(leagues):
        code = ESPN_LEAGUES.get(lg)
        if not code:
            continue
        for back in range(days):
            day = (now - timedelta(days=back)).strftime("%Y%m%d")
            try:
                r = session.get(
                    f"https://site.api.espn.com/apis/site/v2/sports/soccer/"
                    f"{code}/scoreboard?dates={day}", timeout=20,
                    headers={"User-Agent": "winala-model/1.0"})
                r.raise_for_status()
                out += parse_events(lg, r.json().get("events") or [],
                                    set(known_by_league.get(lg, ())))
            except Exception as e:  # fast source down: archive still settles
                print(f"ESPN {lg} {day} indisponible ({e}), football-data seul")
                break
    return out
