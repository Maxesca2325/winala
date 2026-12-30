"""FreeModel context observation, Dixon + IA (Maxime, 2026-12-29).

Rule, in his words: Dixon stays the base, the IA only brings what
Dixon does not have, an IA analysis alone never counts. This module
is observation only: for upcoming Winala matches it reads the ESPN
news text attached to the match (the only free pre-match context
ESPN gives: no injuries endpoint, no probable lineups) and asks a
FreeModel model to extract a structured signal, absences and doubts
named in the text, nothing else. The signal is sealed in its own
table beside the match identity. It reads no Dixon probability,
writes no probability, and no published number changes because of
it. An adjustment will only exist if a later backtest on sealed
predictions proves a gain; until then this is collected evidence.

Budget guard: Maxime's free plan is 1M tokens. Calls are capped per
run and per UTC day (counted from today's sealed rows), news text
per call is truncated, output is capped, matches without news text
never call the model, and a match already observed today is never
re-asked. Full pipeline runs only (twice a day), never the hourly
settlement run.

Secret: environment variable FREEMODEL_API, mapped in the workflow
from the GitHub repository secret of the same name, created by
Maxime himself. Never a value in code or chat. Missing key, missing
table, FreeModel outage or malformed answer: logged, pipeline
continues untouched. This module never raises.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone

from .espn_results import ESPN_ALIASES, ESPN_LEAGUES

TABLE = "/rest/v1/freemodel_context_observations"
BASE_URL = "https://freemodel.in/v1"
# Documented in FreeModel's quickstart (2026-12-29) as a free-plan
# model; verified against GET /models at runtime, never assumed.
PREFERRED_MODEL = "deepseek-v4.1-flash-1017"
MAX_CALLS_PER_RUN = 10
MAX_CALLS_PER_DAY = 20
MAX_NEWS_CHARS = 6000
MAX_OUTPUT_TOKENS = 500
WINDOW_HOURS = 72

SYSTEM_PROMPT = (
    "Tu extrais des faits d'un texte de news sportive. Tu ne prédis "
    "rien, tu ne donnes aucune probabilité, aucun pronostic. Tu "
    "réponds uniquement avec un objet JSON valide, sans texte autour, "
    "avec exactement ces clés : home_absences (liste de noms de "
    "joueurs de l'équipe à domicile déclarés absents, blessés ou "
    "suspendus dans le texte), away_absences (même chose pour "
    "l'équipe visiteuse), home_doubtful (liste, incertains), "
    "away_doubtful (liste, incertains), key_context (une phrase "
    "courte de contexte factuel, ou chaîne vide), confidence "
    "(\"low\", \"medium\" ou \"high\" selon la clarté du texte). "
    "N'invente aucun nom : si le texte ne nomme personne, listes "
    "vides et confidence \"low\". Ajoute aussi ces clés booléennes, "
    "true seulement si le texte le dit explicitement : home_fatigue, "
    "away_fatigue (calendrier chargé, match récent, prolongation), "
    "away_long_travel (long déplacement du visiteur), home_must_win, "
    "away_must_win (enjeu décisif : titre, relégation, qualification)."
)


def api_key() -> str:
    return (os.environ.get("FREEMODEL_API", "")
            or os.environ.get("FREEMODEL_API_KEY", "")).strip()


def choose_model(model_ids: list[str]) -> str | None:
    """Preferred documented free model if listed, else a flash/free
    looking id, else the first listed. None when nothing is listed."""
    ids = [str(m) for m in model_ids if m]
    if not ids:
        return None
    if PREFERRED_MODEL in ids:
        return PREFERRED_MODEL
    for marker in ("flash", "free", "mini", "small"):
        for m in ids:
            if marker in m.lower():
                return m
    return ids[0]


def parse_signal(text: str) -> dict | None:
    """Model answer -> validated signal dict, or None if unusable.

    Only the six expected keys survive, lists of short strings,
    confidence from the closed set. Any probability or prediction
    the model might add is dropped here, by construction.
    """
    if not text:
        return None
    cleaned = re.sub(r"^```(?:json)?|```$", "", text.strip(),
                     flags=re.MULTILINE).strip()
    start, end = cleaned.find("{"), cleaned.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        raw = json.loads(cleaned[start:end + 1])
    except (ValueError, TypeError):
        return None
    if not isinstance(raw, dict):
        return None

    def names(key: str) -> list[str]:
        value = raw.get(key)
        if not isinstance(value, list):
            return []
        out = []
        for item in value[:12]:
            if isinstance(item, str) and item.strip():
                out.append(item.strip()[:80])
        return out

    confidence = raw.get("confidence")
    if confidence not in ("low", "medium", "high"):
        confidence = "low"
    context = raw.get("key_context")
    return {
        "home_absences": names("home_absences"),
        "away_absences": names("away_absences"),
        "home_doubtful": names("home_doubtful"),
        "away_doubtful": names("away_doubtful"),
        "key_context": context.strip()[:300]
        if isinstance(context, str) else "",
        "confidence": confidence,
        "home_fatigue": raw.get("home_fatigue") is True,
        "away_fatigue": raw.get("away_fatigue") is True,
        "away_long_travel": raw.get("away_long_travel") is True,
        "home_must_win": raw.get("home_must_win") is True,
        "away_must_win": raw.get("away_must_win") is True,
    }


def news_text(summary: dict) -> tuple[list[str], str]:
    """ESPN summary -> (headlines, joined text capped for the call)."""
    articles = ((summary.get("news") or {}).get("articles") or [])
    headlines, parts = [], []
    for a in articles[:6]:
        if not isinstance(a, dict):
            continue
        headline = str(a.get("headline") or "").strip()
        description = str(a.get("description") or "").strip()
        if headline:
            headlines.append(headline[:200])
        joined = " ".join(p for p in (headline, description) if p)
        if joined:
            parts.append(joined)
    return headlines, "\n".join(parts)[:MAX_NEWS_CHARS]


def upcoming_events(session, code: str, now: datetime) -> list[dict]:
    """Not-yet-started events kicking off inside the window."""
    out = []
    for ahead in range(4):
        day = (now + timedelta(days=ahead)).strftime("%Y%m%d")
        r = session.get(
            f"https://site.api.espn.com/apis/site/v2/sports/soccer/"
            f"{code}/scoreboard?dates={day}", timeout=20,
            headers={"User-Agent": "winala-model/1.0"})
        r.raise_for_status()
        for e in r.json().get("events") or []:
            status = ((e.get("status") or {}).get("type") or {})
            if status.get("completed") or status.get("state") == "in":
                continue
            try:
                kickoff = datetime.fromisoformat(
                    str(e.get("date") or "").replace("Z", "+00:00"))
            except ValueError:
                continue
            if now < kickoff <= now + timedelta(hours=WINDOW_HOURS):
                out.append(e)
    return out


def _sides(league: str, event: dict) -> dict | None:
    comps = (event.get("competitions") or [{}])[0].get("competitors") or []
    sides = {c.get("homeAway"): c for c in comps}
    if "home" not in sides or "away" not in sides:
        return None
    out = {}
    for side in ("home", "away"):
        raw = ((sides[side].get("team") or {}).get("displayName")
               or "").strip()
        if not raw:
            return None
        out[side] = raw
        out[f"{side}_winala"] = ESPN_ALIASES.get(league, {}).get(raw)
    return out


def _ask(session, key: str, model: str, league: str, sides: dict,
         text: str) -> tuple[dict | None, dict | None]:
    user = (f"Ligue : {league}\nDomicile : {sides['home']}\n"
            f"Visiteur : {sides['away']}\n\nNews :\n{text}")
    r = session.post(
        f"{BASE_URL}/chat/completions", timeout=60,
        headers={"Authorization": f"Bearer {key}",
                 "Content-Type": "application/json"},
        json={"model": model,
              "messages": [{"role": "system", "content": SYSTEM_PROMPT},
                           {"role": "user", "content": user}],
              "max_tokens": MAX_OUTPUT_TOKENS,
              "temperature": 0})
    r.raise_for_status()
    payload = r.json()
    choices = payload.get("choices") or []
    content = ""
    if choices:
        content = ((choices[0].get("message") or {}).get("content")
                   or "")
    usage = payload.get("usage") if isinstance(
        payload.get("usage"), dict) else None
    return parse_signal(content), usage


def weather_for_match(session, summary: dict, kickoff_iso: str):
    """Open-Meteo forecast at venue city/kickoff, no key. None on any
    failure: missing weather means factor 0, never invented."""
    try:
        venue = ((summary.get("gameInfo") or {}).get("venue") or {})
        address = venue.get("address") or {}
        city = str(address.get("city") or "").strip()
        if not city:
            return None
        kickoff = datetime.fromisoformat(
            str(kickoff_iso or "").replace("Z", "+00:00"))
        r = session.get("https://geocoding-api.open-meteo.com/v1/search",
                        params={"name": city, "count": 1},
                        timeout=15, headers={"User-Agent": "winala-model/1.0"})
        r.raise_for_status()
        results = r.json().get("results") or []
        if not results:
            return None
        lat, lon = results[0]["latitude"], results[0]["longitude"]
        r = session.get("https://api.open-meteo.com/v1/forecast",
                        params={"latitude": lat, "longitude": lon,
                                "hourly": "temperature_2m,precipitation,wind_speed_10m",
                                "timezone": "UTC",
                                "start_date": kickoff.date().isoformat(),
                                "end_date": kickoff.date().isoformat()},
                        timeout=15, headers={"User-Agent": "winala-model/1.0"})
        r.raise_for_status()
        hourly = r.json().get("hourly") or {}
        times = hourly.get("time") or []
        target = kickoff.strftime("%Y-%m-%dT%H:00")
        if target not in times:
            return None
        i = times.index(target)
        def val(key):
            series = hourly.get(key) or []
            return series[i] if i < len(series) else None
        return {"city": city, "temp_c": val("temperature_2m"),
                "precip_mm": val("precipitation"),
                "wind_kmh": val("wind_speed_10m"),
                "source": "open-meteo"}
    except Exception:
        return None


def collect(db, now: datetime | None = None, dry_run: bool = False,
            session=None) -> dict:
    """Observe upcoming matches' news context. Never raises.

    Returns counts for the run log. No probability is read or
    written anywhere in this path.
    """
    stats = {"candidates": 0, "already": 0, "called": 0,
             "stored": 0, "skipped": 0}
    try:
        now = now or datetime.now(timezone.utc)
        key = api_key()
        if not key and not dry_run:
            print("OBSERVATION FREEMODEL : clé absente (variable "
                  "FREEMODEL_API non mappée dans le workflow ?), "
                  "rien appelé, pipeline intact.")
            return stats
        if session is None:
            import requests
            session = requests.Session()
        today = now.date().isoformat()
        existing: set[str] = set()
        calls_today = 0
        if not dry_run:
            rows = db.get_service(
                TABLE, {"select": "espn_event_id,observed_day",
                        "observed_day": f"eq.{today}", "limit": 500})
            existing = {str(r["espn_event_id"]) for r in rows or []}
            calls_today = len(existing)
        budget = min(MAX_CALLS_PER_RUN,
                     MAX_CALLS_PER_DAY - calls_today)
        if budget <= 0 and not dry_run:
            print(f"OBSERVATION FREEMODEL : plafond du jour atteint "
                  f"({calls_today}/{MAX_CALLS_PER_DAY}), aucun appel, "
                  "les 1M tokens gratuits sont protégés.")
            return stats
        model = None
        referee_cache: dict = {}
        # Nearest kickoff first (Maxime 2026-12-29): sealed future
        # matches must get their IA update before they start, so the
        # capped calls go to the soonest matches across all leagues,
        # never to whichever league sorts first alphabetically.
        candidates = []
        for league in sorted(ESPN_LEAGUES):
            try:
                events = upcoming_events(session, ESPN_LEAGUES[league],
                                         now)
            except Exception as e:
                print(f"OBSERVATION FREEMODEL {league} scoreboard "
                      f"indisponible ({e}), ligue sautée")
                continue
            for event in events:
                candidates.append((str(event.get("date") or ""),
                                   league, event))
        candidates.sort(key=lambda c: c[0])
        if True:
            for _kickoff, league, event in candidates:
                if stats["called"] >= budget and not dry_run:
                    break
                event_id = str(event.get("id") or "")
                sides = _sides(league, event)
                if not event_id or sides is None:
                    continue
                stats["candidates"] += 1
                if event_id in existing:
                    stats["already"] += 1
                    continue
                try:
                    r = session.get(
                        f"https://site.api.espn.com/apis/site/v2/"
                        f"sports/soccer/{ESPN_LEAGUES[league]}/summary"
                        f"?event={event_id}", timeout=20,
                        headers={"User-Agent": "winala-model/1.0"})
                    r.raise_for_status()
                    summary_json = r.json()
                    headlines, text = news_text(summary_json)
                except Exception as e:
                    print(f"OBSERVATION FREEMODEL {league} match "
                          f"{event_id} summary illisible ({e})")
                    stats["skipped"] += 1
                    continue
                if len(text) < 80:
                    stats["skipped"] += 1  # no news: never burn tokens
                    continue
                if dry_run:
                    print(f"[dry-run] OBSERVATION FREEMODEL {league} "
                          f"{sides['home']} - {sides['away']} : "
                          f"{len(headlines)} news, appel IA simulé, "
                          "aucun token dépensé")
                    stats["stored"] += 1
                    continue
                if model is None:
                    r = session.get(
                        f"{BASE_URL}/models", timeout=30,
                        headers={"Authorization": f"Bearer {key}"})
                    r.raise_for_status()
                    ids = [m.get("id") for m in
                           (r.json().get("data") or [])
                           if isinstance(m, dict)]
                    model = choose_model(ids)
                    if model is None:
                        print("OBSERVATION FREEMODEL : aucun modèle "
                              "listé par /models, rien appelé.")
                        return stats
                    print(f"OBSERVATION FREEMODEL : modèle {model} "
                          f"(plafond {MAX_CALLS_PER_DAY}/jour)")
                try:
                    signal, usage = _ask(session, key, model, league,
                                         sides, text)
                except Exception as e:
                    print(f"OBSERVATION FREEMODEL appel refusé ({e}), "
                          "match sauté, pipeline intact")
                    stats["skipped"] += 1
                    continue
                stats["called"] += 1
                if signal is not None:
                    signal["weather"] = weather_for_match(
                        session, summary_json, str(event.get("date") or ""))
                    # Referee phase 1 (Maxime validated 2026-12-29):
                    # official page IA reader, strict validation,
                    # absent = no adjustment. Never raises.
                    from . import referee as _ref
                    signal["referee"] = _ref.referee_for_match(
                        session, key, model, league, sides["home"],
                        sides["away"], str(event.get("date") or "")[:10],
                        referee_cache)
                if signal is None:
                    stats["skipped"] += 1
                    continue
                row = {
                    "espn_event_id": event_id,
                    "observed_day": today,
                    "league": league,
                    "espn_league_code": ESPN_LEAGUES[league],
                    "kickoff_utc": str(event.get("date") or ""),
                    "home_team_espn": sides["home"],
                    "away_team_espn": sides["away"],
                    "home_team_winala": sides["home_winala"],
                    "away_team_winala": sides["away_winala"],
                    "model": model,
                    "signal": signal,
                    "news_headlines": headlines,
                    "usage": usage,
                }
                db.write_service(
                    "POST", TABLE, row,
                    prefer="resolution=ignore-duplicates")
                existing.add(event_id)
                stats["stored"] += 1
        print(f"OBSERVATION FREEMODEL : {stats['candidates']} matchs "
              f"à venir vus, {stats['already']} déjà observés "
              f"aujourd'hui, {stats['called']} appels IA, "
              f"{stats['stored']} signaux scellés, "
              f"{stats['skipped']} sautés. Aucune probabilité touchée.")
    except Exception as e:  # missing table, no service key, network
        print(f"OBSERVATION FREEMODEL non collectée ({e}). SQL "
              "20261229030000_freemodel_context_observations.sql "
              "appliqué ? Le pipeline continue, aucune probabilité "
              "touchée.")
    return stats
