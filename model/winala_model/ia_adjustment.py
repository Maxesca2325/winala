"""Dixon + IA bounded adjustment, active now (Maxime, 2026-12-29).

Maxime's decision, in his words: the IA brings what Dixon does not
have, so it must start now, not after 2-3 weeks of observation.
Mechanism, bounded and measured:

- Dixon stays the base. The FreeModel signal (absences named in ESPN
  news, confidence medium/high only) shifts the home 1X2 probability
  by at most MAX_SHIFT = 5 percentage points during the beta test
  (Maxime, 2026-12-29: beta is for learning fast). Factors, each
  bounded: absences 1 point each capped 3, severe weather 1 point
  toward home, fatigue/travel capped 1.5, stakes capped 0.5. Low confidence, no signal,
  no key, missing table: Dixon pure, untouched (fail-safe).
- The shift is applied BEFORE kickoff, on new analyses and on
  already-sealed FUTURE matches (Maxime 2026-12-29: 78+ sealed
  unplayed matches must not wait), by
  tilting the expected-goals rates and re-solving the coherent
  score matrix, so every market (1X2, goals, BTTS, double chance,
  exact score) stays consistent. Played/live or settled rows are
  never rewritten: ingest supersedes a tracker pick only before
  kickoff while unsettled, archiving the old version verbatim in
  prediction_versions, version+1 with a fresh fingerprint. History
  counts the final pre-kickoff version.
- Measurement: every adjusted analysis stores Dixon-pure and
  adjusted 1X2 probabilities side by side in its content_json
  (output.ia_adjustment), so after 2-3 weeks pure vs adjusted can
  be compared on real results and the adjustment kept, raised or
  cut on evidence.
"""
from __future__ import annotations

import re
import unicodedata
from datetime import datetime, timedelta, timezone

MAX_SHIFT = 0.05          # 5 points hard cap during beta test
PER_ABSENCE = 0.01        # 1 point per net named absence
ABSENCE_CAP = 0.03
WEATHER_CAP = 0.01
FATIGUE_CAP = 0.015
STAKES_CAP = 0.005
REFEREE_CAP = 0.005  # 0.5 point, extreme deviation only
DOUBTFUL_WEIGHT = 0.5
TABLE = "/rest/v1/freemodel_context_observations"


def _norm(name: str | None) -> str:
    s = unicodedata.normalize("NFKD", str(name or ""))
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    return re.sub(r"[^a-z0-9]+", " ", s).strip()


def factors_for_signal(signal: dict | None) -> dict:
    """Bounded factor breakdown in probability points (signed home).

    Absences need medium/high confidence. Weather is deterministic
    Open-Meteo data sealed in the signal, so it counts even when the
    news text was thin. Fatigue/travel/stakes are factual flags the
    IA extracted from news, medium/high confidence only. Missing
    data = factor 0, never invented.
    """
    out = {"absences": 0.0, "weather": 0.0, "fatigue_travel": 0.0,
           "stakes": 0.0, "referee": 0.0}
    if not isinstance(signal, dict):
        return out
    w = signal.get("weather") if isinstance(signal.get("weather"), dict) else {}
    try:
        wind = float(w.get("wind_kmh") or 0)
        rain = float(w.get("precip_mm") or 0)
        temp = w.get("temp_c")
        temp = float(temp) if temp is not None else None
    except (TypeError, ValueError):
        wind = rain = 0.0; temp = None
    if wind >= 40 or rain >= 5 or (temp is not None and (temp <= 0 or temp >= 32)):
        out["weather"] = WEATHER_CAP  # harsh conditions hurt the traveller
    # Referee: deterministic validated appointment + measured
    # historical extreme deviation only, counts regardless of news
    # confidence, like weather. Absent/non-extreme = 0.
    ref = signal.get("referee") if isinstance(signal.get("referee"), dict) else {}
    hist = ref.get("history") if isinstance(ref.get("history"), dict) else {}
    if hist.get("extreme") and hist.get("direction") in (1, -1):
        out["referee"] = REFEREE_CAP * hist["direction"]
    if signal.get("confidence") not in ("medium", "high"):
        return out
    def count(key):
        v = signal.get(key)
        return len(v) if isinstance(v, list) else 0
    home_weak = count("home_absences") + DOUBTFUL_WEIGHT * count("home_doubtful")
    away_weak = count("away_absences") + DOUBTFUL_WEIGHT * count("away_doubtful")
    out["absences"] = max(-ABSENCE_CAP, min(ABSENCE_CAP,
                                            (away_weak - home_weak) * PER_ABSENCE))
    fatigue = 0.0
    if signal.get("away_fatigue"): fatigue += 0.01
    if signal.get("home_fatigue"): fatigue -= 0.01
    if signal.get("away_long_travel"): fatigue += 0.005
    out["fatigue_travel"] = max(-FATIGUE_CAP, min(FATIGUE_CAP, fatigue))
    stakes = 0.0
    if signal.get("home_must_win"): stakes += STAKES_CAP
    if signal.get("away_must_win"): stakes -= STAKES_CAP
    out["stakes"] = max(-STAKES_CAP, min(STAKES_CAP, stakes))
    return out


def shift_for_signal(signal: dict | None) -> float:
    """Signed home shift, total hard-capped at MAX_SHIFT (5 pts beta)."""
    total = sum(factors_for_signal(signal).values())
    return max(-MAX_SHIFT, min(MAX_SHIFT, total))


def load_signals(db, now: datetime | None = None) -> list[dict]:
    """Recent sealed FreeModel signals. Never raises: any failure
    (missing table, no service key) returns [] and Dixon runs pure."""
    try:
        now = now or datetime.now(timezone.utc)
        since = (now - timedelta(days=3)).date().isoformat()
        rows = db.get_service(
            TABLE,
            {"select": "league,kickoff_utc,home_team_espn,away_team_espn,"
                       "home_team_winala,away_team_winala,signal,model",
             "observed_day": f"gte.{since}", "limit": 500,
             "order": "observed_day.desc"})
        print(f"AJUSTEMENT IA : {len(rows or [])} signaux FreeModel "
              f"récents chargés (plafond {MAX_SHIFT * 100:.0f} points, "
              "confiance medium/high seulement)")
        return rows or []
    except Exception as e:
        print(f"AJUSTEMENT IA : signaux illisibles ({e}), Dixon pur, "
              "pipeline intact.")
        return []


def signal_for_match(match: dict, signals: list[dict]) -> dict | None:
    """Match a Paryaj analysis match to its FreeModel signal row.

    Same league, same kickoff day, and both teams matching by
    canonical Winala name or normalized ESPN/Paryaj spelling.
    """
    league = match.get("winala_league_id")
    day = str(match.get("kickoff_utc") or "")[:10]
    homes = {_norm(match.get("winala_home")), _norm(match.get("home_team"))} - {""}
    aways = {_norm(match.get("winala_away")), _norm(match.get("away_team"))} - {""}
    for row in signals:
        if row.get("league") != league:
            continue
        if str(row.get("kickoff_utc") or "")[:10] != day:
            continue
        rh = {_norm(row.get("home_team_winala")), _norm(row.get("home_team_espn"))} - {""}
        ra = {_norm(row.get("away_team_winala")), _norm(row.get("away_team_espn"))} - {""}
        if homes & rh and aways & ra:
            return row
    return None


def adjusted_matrix(lam, mu, rho, market_1x2, market_over, weight,
                    shift: float):
    """Coherent matrix whose home probability moved by ~shift.

    Tilts the goal rates (lam up / mu down for a positive shift)
    through the same market anchoring, binary-searching the tilt so
    the final home-probability move never exceeds the cap. Returns
    (matrix, pure_matrix). shift 0 returns the pure matrix twice.
    """
    from .blend import anchored_matrix
    from .markets import markets_from_matrix

    pure = anchored_matrix(lam, mu, rho, market_1x2, market_over, weight)
    if not shift:
        return pure, pure
    pure_home = markets_from_matrix(pure)["home"]
    target = pure_home + max(-MAX_SHIFT, min(MAX_SHIFT, shift))
    lo, hi = 0.0, 0.35  # log-rate tilt bracket
    best = pure
    for _ in range(24):
        mid = (lo + hi) / 2
        f = 2.718281828 ** (mid if shift > 0 else -mid)
        cand = anchored_matrix(lam * f, mu / f, rho, market_1x2,
                               market_over, weight)
        home = markets_from_matrix(cand)["home"]
        best = cand
        if abs(home - target) < 0.0005:
            break
        if (home < target) == (shift > 0):
            lo = mid
        else:
            hi = mid
    # Hard cap guarantee: if the tilt overshot, fall back toward pure.
    home = markets_from_matrix(best)["home"]
    if abs(home - pure_home) > MAX_SHIFT + 0.0005:
        return pure, pure
    return best, pure


def measurement(signal_row: dict | None, shift: float,
                pure_mk: dict, adj_mk: dict) -> dict:
    """Dixon pure vs adjusted, stored in the analysis for measurement."""
    sig = (signal_row or {}).get("signal") or {}
    return {
        "active": bool(shift),
        "shift_points": round(shift * 100, 2),
        "cap_points": MAX_SHIFT * 100,
        "confidence": sig.get("confidence"),
        "home_absences": sig.get("home_absences") or [],
        "away_absences": sig.get("away_absences") or [],
        "home_doubtful": sig.get("home_doubtful") or [],
        "away_doubtful": sig.get("away_doubtful") or [],
        "model": (signal_row or {}).get("model"),
        "beta_cap": True,
        "factors_points": {k: round(v * 100, 2)
                           for k, v in factors_for_signal(sig).items()},
        "weather": sig.get("weather"),
        "referee": sig.get("referee"),
        "key_context": sig.get("key_context") or "",
        "dixon_pure_1x2": {k: round(pure_mk[k], 4)
                           for k in ("home", "draw", "away")},
        "adjusted_1x2": {k: round(adj_mk[k], 4)
                         for k in ("home", "draw", "away")},
    }
