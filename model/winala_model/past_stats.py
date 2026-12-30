"""Past-match stats mining (Maxime, 2026-12-30): Dixon only sees
past scores, not how matches were played. A team winning 1-0 while
conceding 20 shots is not as strong as one winning 1-0 with 20
shots for. This factor brings that missing information from
finished matches (football-data.co.uk, already the Dixon source,
16 leagues: shots HS/AS, shots on target HST/AST, corners HC/AC).

Walk-forward backtest 2024-08-31 to 2026-12-28, 11,165 samples,
coefficients chosen on the first 60% only, evaluated on the last
40% untouched (4,466 matches): shots form, shots-on-target form
and corners form (last 5, for-minus-against, home minus away)
each improved log-loss on the untouched segment; points form,
rest, cards, fouls, home/away points and goals form did not and
are NOT branched. The three winners are correlated, so they are
combined into ONE domination factor (mean of the three
standardized form diffs) instead of triple-counting: backtest
log-loss -0.00344 and Brier -0.00277 on the untouched segment.
xG form also won on its smaller 2026/27-only sample and can join
later once coverage grows.

Branched at HALF the backtest coefficient, factor capped at
2 points inside the beta total cap of 5, Dixon pure vs adjusted
stored side by side as usual. Missing stats or fewer than 3
recent matches for either team = factor 0, never invented.
"""
from __future__ import annotations

DOMINATION_CAP = 0.02       # 2 points, inside beta total cap 5
DOMINATION_COEF = 0.019     # half the backtest coefficient (0.038)
# Train-segment standard deviations of each form diff (backtest).
_SD = {"sot": 2.81, "shots": 6.68, "corners": 3.23}
_COLS = {"sot": ("HST", "AST"), "shots": ("HS", "AS"),
         "corners": ("HC", "AC")}


def _form_diff(history, team: str, now, last: int = 5):
    """Mean (for - against) per stat over the team's last matches
    strictly before now. None if fewer than 3 usable matches."""
    try:
        h = history[history["kickoff"] < now]
        rows = h[(h["HomeTeam"] == team) | (h["AwayTeam"] == team)]
        rows = rows.sort_values("kickoff").tail(last)
    except Exception:
        return None
    if len(rows) < 3:
        return None
    out = {}
    for name, (hc, ac) in _COLS.items():
        if hc not in rows.columns or ac not in rows.columns:
            return None
        vals = []
        for _, r in rows.iterrows():
            try:
                hv, av = float(r[hc]), float(r[ac])
            except (TypeError, ValueError):
                continue
            vals.append(hv - av if r["HomeTeam"] == team else av - hv)
        if len(vals) < 3:
            return None
        out[name] = sum(vals) / len(vals)
    return out


def domination_shift(history, home: str, away: str, now) -> float:
    """Signed home shift from past-match domination, capped 2 pts.

    Positive when the home team's recent shots / shots on target /
    corners balance beats the away team's. Fail-safe 0 on any
    missing data; never raises.
    """
    try:
        hf = _form_diff(history, home, now)
        af = _form_diff(history, away, now)
        if not hf or not af:
            return 0.0
        parts = [(hf[k] - af[k]) / _SD[k] for k in _COLS]
        domination = sum(parts) / len(parts)
        shift = DOMINATION_COEF * domination
        return max(-DOMINATION_CAP, min(DOMINATION_CAP, shift))
    except Exception:
        return 0.0
