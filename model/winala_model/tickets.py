"""Ticket factory (step 4): Winala probabilities x real Paryaj Lakay odds.

No Supabase, no paid API. The existing Dixon-Coles model is fitted locally on
the free football-data.co.uk history already used by the backtest
(winala_model.data), then anchored exactly as the backtest does (xi=0.0019,
70% market) -- except the market is now Paryaj Lakay itself: its own 1X2 and
+/-2.5 odds, margin removed. One coherent score matrix per match; the model
code is not rewritten here.

Explicit rules, all enforced below, none hidden:
- Matches: step-3 matched only, kickoff after now AND on the same Haiti
  calendar day as now (America/Port-au-Prince). Maxime, 2026-12-18:
  "match kap jwe jodia selman" -- a free daily betcode never carries a
  match from tomorrow. If the day itself has too few clean matches,
  there is simply no ticket that day, logged, never forced.
- Markets: 1X2, double chance, goals 1.5/2.5/3.5, BTTS. Nothing the model
  does not compute.
- A selection is eligible only if 0.60 <= p <= 0.90, 1.12 <= odds <= 1.90
  and -0.08 <= edge <= +0.02, where edge = p*odds - 1. Justification,
  measured 2026-12-17 on 90 real matches: Paryaj's mean 1X2 margin was
  9.2% and the median selection edge -7.6%. Below -8% a selection is taxed
  worse than the book's normal margin, so it is dropped as badly paid.
  Above +2% against odds the model is 70% anchored to, the likeliest cause
  is a stale price or a model error, not free money, so it is dropped as
  suspect. Proven on the first real run: an unconstrained optimiser filled
  both tickets with "under 3.5 goals" at +3 to +6% edge -- Poisson tails
  understate high scores, so the model overstates under 3.5. The backtest
  already showed value bets lose; positive edge here is a warning, not a find.
- One selection per match: the eligible one with the best edge (the least
  taxed), never merely the highest probability. That fixes the old
  "A miser" flaw of ignoring the price.
- Tickets: 2 to 4 legs, distinct matches, total odds within
  [0.95*target, 1.10*target] for targets ~2.0 and ~3.0, exhaustive search
  maximising the combined probability. Combined probability is the plain
  product of leg probabilities: matches are treated as independent, an
  approximation stated in the output, never inflated.
- The ~3.0 ticket reuses no match from the ~2.0 ticket (two distinct
  products, not the same bet twice).
- "No ticket today" is a valid output: if nothing passes, tickets is empty
  and the reason is reported. Nothing is ever forced.
- Edge and book margin are printed on every ticket. Expected edge is
  normally NEGATIVE (the margin, compounded per leg). This module makes
  better-built, honestly priced tickets; it does not beat the bookmaker
  and promises no gain. No betcode here (step 5), no bet, no account.

  python -m winala_model.tickets --paryaj paryaj.json --out tickets.json
"""
from __future__ import annotations

import argparse
import itertools
import json
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

XI = 0.0019
BLEND = 0.7
MIN_P, MAX_P = 0.60, 0.90
MIN_ODDS, MAX_ODDS = 1.12, 1.90
MIN_EDGE, MAX_EDGE = -0.08, 0.02
TARGETS = (2.0, 3.0)
HAITI = ZoneInfo("America/Port-au-Prince")


def _aware(dt: datetime) -> datetime:
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def haiti_day(dt: datetime):
    """Calendar day in Haiti, the only day a daily ticket knows."""
    return _aware(dt).astimezone(HAITI).date()


def same_haiti_day(kickoff: datetime, now: datetime) -> bool:
    """Not yet started, and played today in Haiti. A 23:59 Haiti kickoff
    counts, a 00:00 kickoff tomorrow never does, whatever UTC says."""
    kickoff, now = _aware(kickoff), _aware(now)
    return kickoff > now and haiti_day(kickoff) == haiti_day(now)


def on_haiti_day(kickoff: datetime, now: datetime, day) -> bool:
    """Not yet started, and played on that exact Haiti calendar day.
    Used to seal tomorrow's ticket the evening before: every leg is
    tomorrow's, never a mix, never a match borrowed from another day."""
    kickoff, now = _aware(kickoff), _aware(now)
    return kickoff > now and haiti_day(kickoff) == day

LABELS = {
    "1x2:1": "Victoire {home}", "1x2:x": "Match nul", "1x2:2": "Victoire {away}",
    "dc:1x": "Double chance 1X", "dc:x2": "Double chance X2", "dc:12": "Double chance 12",
    "btts:yes": "Les deux équipes marquent : oui", "btts:no": "Les deux équipes marquent : non",
    "goals:over_1.5": "Plus de 1,5 buts", "goals:under_1.5": "Moins de 1,5 buts",
    "goals:over_2.5": "Plus de 2,5 buts", "goals:under_2.5": "Moins de 2,5 buts",
    "goals:over_3.5": "Plus de 3,5 buts", "goals:under_3.5": "Moins de 3,5 buts",
}


def probabilities(mk: dict) -> dict:
    return {
        "1x2:1": mk["home"], "1x2:x": mk["draw"], "1x2:2": mk["away"],
        "dc:1x": mk["home"] + mk["draw"], "dc:x2": mk["draw"] + mk["away"],
        "dc:12": mk["home"] + mk["away"],
        "btts:yes": mk["btts"], "btts:no": 1 - mk["btts"],
        "goals:over_1.5": mk["over15"], "goals:under_1.5": 1 - mk["over15"],
        "goals:over_2.5": mk["over25"], "goals:under_2.5": 1 - mk["over25"],
        "goals:over_3.5": mk["over35"], "goals:under_3.5": 1 - mk["over35"],
    }


def eligible(p: float, odds: float) -> bool:
    return MIN_P <= p <= MAX_P and MIN_ODDS <= odds <= MAX_ODDS and MIN_EDGE <= p * odds - 1 <= MAX_EDGE


def best_selection(match: dict, mk: dict) -> dict | None:
    """Least-taxed eligible selection of one match, or None."""
    probs = probabilities(mk)
    sel = {s["key"]: s for s in match["selections"]}
    margin = (sum(1 / sel[k]["odds"] for k in ("1x2:1", "1x2:x", "1x2:2")) - 1
              if all(k in sel for k in ("1x2:1", "1x2:x", "1x2:2")) else None)
    cands = []
    for s in match["selections"]:
        p = probs.get(s["key"])
        if p is None or not eligible(p, s["odds"]):
            continue
        cands.append({
            "paryaj_event_id": match["paryaj_event_id"],
            "selection_id": s["selection_id"], "key": s["key"],
            "label": LABELS[s["key"]].format(home=match["home_team"], away=match["away_team"]),
            "league": match["winala_league_id"], "kickoff_utc": match["kickoff_utc"],
            "home_team": match["home_team"], "away_team": match["away_team"],
            # Canonical football-data names: settlement (step 6) finds the
            # real score with these, never by guessing from the French name.
            "winala_home": match.get("winala_home"), "winala_away": match.get("winala_away"),
            "probability": round(float(p), 4), "odds": s["odds"],
            "edge": round(float(p * s["odds"] - 1), 4),
            "book_margin_1x2": round(margin, 4) if margin is not None else None,
        })
    return max(cands, key=lambda c: (c["edge"], c["probability"])) if cands else None


def build_ticket(pool: list[dict], target: float) -> dict | None:
    """Exhaustive 2-4 leg search, distinct matches, max combined probability."""
    lo, hi = 0.95 * target, 1.10 * target
    best = None
    for n in (2, 3, 4):
        for legs in itertools.combinations(pool, n):
            odds = 1.0
            for leg in legs:
                odds *= leg["odds"]
            if not lo <= odds <= hi:
                continue
            p = 1.0
            for leg in legs:
                p *= leg["probability"]
            key = (p, -n)
            if best is None or key > best[0]:
                best = (key, legs, odds, p)
    if best is None:
        return None
    _, legs, odds, p = best
    legs = sorted(legs, key=lambda x: x["kickoff_utc"])
    return {
        "target_odds": target, "legs": legs,
        "total_odds": round(odds, 3),
        "combined_probability": round(p, 4),
        "expected_edge": round(p * odds - 1, 4),
        "independence_assumption": "produit des probabilités, matchs supposés indépendants",
    }


def make_tickets(pool: list[dict]) -> dict:
    tickets, used, missing = [], set(), []
    for target in TARGETS:
        t = build_ticket([c for c in pool if c["paryaj_event_id"] not in used], target)
        if t is None:
            missing.append({"target_odds": target,
                            "reason": "aucune combinaison de 2 à 4 sélections éligibles parmi les seuls matchs du jour même (Haïti) dans la fourchette de cote, aucun match de demain emprunté"})
        else:
            tickets.append(t)
            used |= {leg["paryaj_event_id"] for leg in t["legs"]}
    return {"tickets": tickets, "no_ticket": missing,
            "message": None if tickets else "Pas de ticket aujourd'hui : rien ne passe les règles."}


def analyse(paryaj: dict, now, window_days: float = 4.0, first_year: int = 2023,
            params: dict | None = None, target_day=None,
            signals: list[dict] | None = None) -> dict:
    """Fit the existing model per league on free history, anchor on Paryaj odds."""
    import pandas as pd

    from . import data, dixon_coles
    from .blend import anchored_matrix, devig
    from .learning import apply_params, clean_params
    from .markets import markets_from_matrix
    from .team_matching import DIVISIONS, match_matches
    learned = clean_params(params) if params else None
    xi = learned["xi"] if learned else XI
    blend = learned["blend"] if learned else BLEND

    leagues = sorted({m["winala_league_id"] for m in paryaj["matches"]})
    history, known, provenance = {}, {}, {}
    for lg in leagues:
        h = data.load_history(DIVISIONS[lg], first_year)
        history[lg], known[lg] = h, set(h.HomeTeam) | set(h.AwayTeam)
        provenance[lg] = {"matches": len(h), "from": str(h.kickoff.min()), "to": str(h.kickoff.max())}
    accepted, rejected = match_matches(paryaj["matches"], known)
    start = now.to_pydatetime() if hasattr(now, "to_pydatetime") else now
    pool, in_window = [], 0
    for lg in leagues:
        rows = [m for m in accepted if m["winala_league_id"] == lg]
        if not rows:
            continue
        fit = dixon_coles.fit(history[lg], pd.Timestamp(now), xi=xi)
        provenance[lg]["fit_matches"] = fit.n_matches
        for m in rows:
            kickoff = datetime.fromisoformat(m["kickoff_utc"])
            # window_days is kept for call compatibility only: it can
            # never widen a daily ticket past today in Haiti.
            if not on_haiti_day(kickoff, start, target_day or haiti_day(start)):
                continue
            in_window += 1
            sel = {s["key"]: s for s in m["selections"]}
            lam, mu = fit.rates(m["winala_home"], m["winala_away"])
            m1 = (devig([sel[k]["odds"] for k in ("1x2:1", "1x2:x", "1x2:2")])
                  if all(k in sel for k in ("1x2:1", "1x2:x", "1x2:2")) else None)
            over = None
            if "goals:under_2.5" in sel and "goals:over_2.5" in sel:
                v = devig([sel["goals:under_2.5"]["odds"], sel["goals:over_2.5"]["odds"]])
                over = float(v[1]) if v is not None else None
            from .ia_adjustment import (adjusted_matrix, shift_for_signal,
                                        signal_for_match)
            row = signal_for_match(m, signals or [])
            from .past_stats import domination_shift
            dom = domination_shift(history[lg], m["winala_home"],
                                   m["winala_away"], pd.Timestamp(now))
            shift = max(-0.05, min(0.05,
                        shift_for_signal((row or {}).get("signal")) + dom))
            mat, _pure = adjusted_matrix(lam, mu, fit.rho, m1, over,
                                         blend if m1 is not None else 0.0, shift)
            best = best_selection(m, apply_params(markets_from_matrix(mat), lg, learned))
            if best:
                pool.append(best)
    return {
        "generated_at": start.isoformat(), "odds_read_at": paryaj.get("read_at"),
        "window_days": window_days, "same_haiti_day_only": True,
        "haiti_day": (target_day or haiti_day(start)).isoformat(),
        "model": "Dixon-Coles existant, xi=0.0019, ancrage 70% sur les cotes Paryaj Lakay 1X2 et +/-2,5 (marge retirée), comme le backtest",
        "history": {"source": "football-data.co.uk gratuit", "first_season_start": first_year, "leagues": provenance},
        "matches_matched": len(accepted), "matches_rejected": rejected,
        "matches_in_window": in_window, "matches_with_eligible_selection": len(pool),
        "rules": {"probability": [MIN_P, MAX_P], "odds": [MIN_ODDS, MAX_ODDS],
                  "edge": [MIN_EDGE, MAX_EDGE], "legs": [2, 4], "targets": list(TARGETS),
                  "one_selection_per_match": "meilleur edge (le moins taxé), pas la plus haute probabilité"},
        "warning": "Tickets de preuve, pas une promesse de gain : l'edge attendu est normalement négatif (marge du bookmaker).",
        **make_tickets(pool),
    }


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--paryaj", required=True, help="JSON du lecteur Paryaj Lakay (étape 2)")
    ap.add_argument("--out")
    ap.add_argument("--window-days", type=float, default=4.0)
    ap.add_argument("--now", help="ISO; défaut : heure de lecture des cotes")
    a = ap.parse_args()
    paryaj = json.loads(Path(a.paryaj).read_text())
    now = datetime.fromisoformat(a.now or paryaj["read_at"])
    result = analyse(paryaj, now, a.window_days)
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if a.out:
        Path(a.out).write_text(text)
    print(text)


if __name__ == "__main__":
    main()
