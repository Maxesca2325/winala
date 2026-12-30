"""Referee phase 1, Dixon + IA (Maxime validated 2026-12-29).

Official appointment pages for 7 leagues are read once per run and a
FreeModel model extracts match -> referee. Strict validation: both
teams must match a known upcoming ESPN match in the same league and
the appointment date must be that match's day; anything else is
dropped, no name is ever invented. Absent signal = no adjustment.

Historical deviation: football-data.co.uk referee cards history for
England (Premier League, Championship). Other phase-1 leagues seal
the appointment now and build their own history from our collection;
until a referee has 10+ measured matches with an extreme deviation
from the league mean, the factor is 0. Factor cap 0.5 point inside
the beta total cap of 5 points (ia_adjustment.REFEREE_CAP).
Never raises.
"""
from __future__ import annotations

import csv
import io
import json
import re
import unicodedata

PHASE1 = ("pl", "championship", "bundesliga", "bundesliga2",
          "seriea", "l1", "eredivisie")
# Official federation/league appointment landing pages (report
# 2026-12-29, fetch-tested). Weekly article URLs change; the IA
# reader extracts from the landing page text and validation drops
# anything that does not match a known upcoming match.
SOURCES = {
    "pl": "https://www.premierleague.com/news",
    "championship": "https://proref.co.uk/",
    "bundesliga": "https://www.dfb.de/",
    "bundesliga2": "https://www.dfb.de/",
    "seriea": "https://www.legaseriea.it/en",
    "l1": "https://ligue1.com/",
    "eredivisie": "https://www.knvb.nl/",
}
FD_DIV = {"pl": "E0", "championship": "E1"}
MAX_PAGE_CHARS = 12000
MIN_HISTORY = 10
EXTREME_CARDS = 1.5  # cards/match above league mean = extreme

PROMPT = (
    "Tu extrais des désignations d'arbitres d'une page officielle. "
    "Tu ne prédis rien. Réponds uniquement avec un objet JSON "
    "{\"appointments\": [{\"home\": str, \"away\": str, "
    "\"referee\": str, \"date\": \"YYYY-MM-DD\"}]}. "
    "N'invente aucun nom : seulement les matchs et arbitres "
    "explicitement écrits dans le texte. Liste vide si aucun."
)


def _norm(name) -> str:
    s = unicodedata.normalize("NFKD", str(name or ""))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def _tokens(name) -> set:
    stop = {"fc", "cf", "sc", "ac", "rc", "club", "de", "the", "and"}
    return {t for t in _norm(name).split() if len(t) >= 3 and t not in stop}


def parse_appointments(text: str) -> list[dict]:
    if not text:
        return []
    cleaned = re.sub(r"^```(?:json)?|```$", "", text.strip(),
                     flags=re.MULTILINE).strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start < 0 or end <= start:
        return []
    try:
        raw = json.loads(cleaned[start:end + 1])
    except (ValueError, TypeError):
        return []
    out = []
    for a in (raw.get("appointments") or [])[:40]:
        if not isinstance(a, dict):
            continue
        home, away, ref = (str(a.get(k) or "").strip()[:80]
                           for k in ("home", "away", "referee"))
        date = str(a.get("date") or "")[:10]
        if home and away and ref and re.fullmatch(r"\d{4}-\d{2}-\d{2}", date):
            out.append({"home": home, "away": away, "referee": ref,
                        "date": date})
    return out


def validate(appointments, league, home, away, kickoff_day):
    """Strict: same day, both teams token-match the known match."""
    ht, at = _tokens(home), _tokens(away)
    for a in appointments or []:
        if a.get("date") != kickoff_day:
            continue
        if ht & _tokens(a.get("home")) and at & _tokens(a.get("away")):
            return {"name": a["referee"], "league": league,
                    "source": SOURCES.get(league), "date": a["date"]}
    return None


def page_text(session, league) -> str:
    r = session.get(SOURCES[league], timeout=20,
                    headers={"User-Agent": "winala-model/1.0"})
    r.raise_for_status()
    text = re.sub(r"<script.*?</script>|<style.*?</style>", " ",
                  r.text, flags=re.S | re.I)
    text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text)[:MAX_PAGE_CHARS]


def extract(session, key, model, league, text) -> list[dict]:
    from .freemodel_observation import BASE_URL
    r = session.post(
        f"{BASE_URL}/chat/completions", timeout=60,
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json"},
        json={"model": model,
              "messages": [{"role": "system", "content": PROMPT},
                           {"role": "user",
                            "content": f"Ligue {league}\n\n{text}"}],
              "max_tokens": 800, "temperature": 0})
    r.raise_for_status()
    choices = r.json().get("choices") or []
    content = ((choices[0].get("message") or {}).get("content")
               if choices else "") or ""
    return parse_appointments(content)


def history_deviation(session, league, referee_name):
    """football-data cards history (England). Returns dict or None.

    Extreme only: 10+ matches and cards/match at least EXTREME_CARDS
    from the league mean. Direction: a very strict referee hurts the
    travelling side more (fouls/cards), +0.5 home; very lenient,
    -0.5. Bounded in ia_adjustment regardless.
    """
    div = FD_DIV.get(league)
    if not div or not referee_name:
        return None
    try:
        r = session.get(f"https://football-data.co.uk/mmz4281/2627/{div}.csv",
                        timeout=20, headers={"User-Agent": "winala-model/1.0"})
        r.raise_for_status()
        rows = list(csv.DictReader(io.StringIO(r.text)))
    except Exception:
        return None
    def cards(row):
        try:
            return sum(int(row.get(k) or 0) for k in ("HY", "AY", "HR", "AR"))
        except ValueError:
            return None
    all_cards = [c for c in (cards(r) for r in rows) if c is not None]
    mine = [c for r in rows if _norm(r.get("Referee")) == _norm(referee_name)
            for c in [cards(r)] if c is not None]
    if len(mine) < MIN_HISTORY or not all_cards:
        return {"matches": len(mine), "extreme": False}
    mean = sum(all_cards) / len(all_cards)
    mine_mean = sum(mine) / len(mine)
    dev = mine_mean - mean
    return {"matches": len(mine), "cards_per_match": round(mine_mean, 2),
            "league_mean": round(mean, 2), "deviation": round(dev, 2),
            "extreme": abs(dev) >= EXTREME_CARDS,
            "direction": 1 if dev > 0 else -1}


def referee_for_match(session, key, model, league, home, away,
                      kickoff_day, cache: dict):
    """Validated referee signal dict or None. Never raises."""
    try:
        if league not in PHASE1 or not key or not model:
            return None
        if league not in cache:
            cache[league] = extract(session, key, model, league,
                                    page_text(session, league))
        ref = validate(cache[league], league, home, away, kickoff_day)
        if ref is None:
            return None
        ref["history"] = history_deviation(session, league, ref["name"])
        return ref
    except Exception as e:
        print(f"ARBITRE {league} indisponible ({e}), aucun ajustement, "
              "Dixon pur sur ce facteur.")
        return None
