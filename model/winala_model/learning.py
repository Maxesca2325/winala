"""Step 9: the model learns from its own errors, honestly and slowly.

What already learned before this module: team attack/defence, refitted at
every run on up-to-date results with time decay. What never moved: the
70% market anchor, the decay xi, and known Poisson biases (e.g. under 3.5
goals overstated). Those are what is learned here.

Two measured loops, deliberately separate:
  * Main tuning: walk-forward backtest on the free football-data history
    (thousands of matches, pre-match odds, every market).
  * Settled-pick calibration (Maxime, 2026-12-24): the sealed tracker
    picks that actually settled are compared with their results, market
    by market. The tracker holds only the top pick per market (selection
    bias) and older model versions, so this loop is far more heavily
    shrunk and capped than the backtest one, and only covers the two
    markets whose pick maps safely onto a market probability (BTTS,
    over/under 2.5). 1X2 and exact score are measured and reported,
    never corrected here. A tracker correction is kept ONLY if it proves
    itself on the most recent settled picks, which never chose it.

Method, with guardrails against learning noise:
  * Walk-forward records: refit every 14 days per league, predict only
    matches after the fit. Pre-match average odds only, never closing.
  * Temporal split: tune on the older period, validate on the most recent
    120 days (holdout never used to choose the value, only to accept it).
  * One small step per week at most: blend +/-0.05 inside [0.50, 0.85],
    xi one candidate step inside [0.0008, 0.0040], market logit shifts
    halved, capped at +/-0.15 total and +/-0.05 movement per week.
  * An adjustment is kept ONLY if it improves log loss on the holdout by a
    stated margin. Otherwise the old value stays and the journal says why.
  * Per-league shifts only with enough matches on both sides of the split,
    extra shift capped at +/-0.08, stricter margin. Else global only.
  * Any failure: keep the previous parameters, log it, never break the
    daily pipeline.

Parameters live in Supabase (model_learning_state + model_learning_log,
migration 20261218010000), not in the repo: GitHub Actions runs with
contents:read and cannot commit a file back. The log table is the journal
and the rollback path (params_before of every run). If the table does not
exist yet, the pipeline runs on the historical defaults and says so.

This does not beat the bookmaker and promises nothing: it keeps the
probabilities as true as the data allows, a little better each week or
not at all.
"""
from __future__ import annotations

import copy
import math
from datetime import datetime, timedelta, timezone

UTC = timezone.utc
MARKETS = ("over15", "over25", "over35", "btts")
TRACKER_MARKETS = {"BTTS": ("btts", "Oui"), "Plus/Moins 2,5": ("over25", "Over")}
DEFAULT_PARAMS = {"blend": 0.7, "xi": 0.0019,
                  "shifts": {m: 0.0 for m in MARKETS}, "leagues": {},
                  "tracker_shifts": {m: 0.0 for m, _ in TRACKER_MARKETS.values()}}
BLEND_BOUNDS, XI_BOUNDS = (0.50, 0.85), (0.0008, 0.0040)
SHIFT_CAP, SHIFT_STEP, LEAGUE_SHIFT_CAP = 0.15, 0.05, 0.08
HOLDOUT_DAYS, TOTAL_DAYS, LEARN_EVERY_DAYS = 120, 460, 7
MIN_HOLDOUT, MIN_LEAGUE_TUNE, MIN_LEAGUE_HOLDOUT = 800, 400, 100
# Settled-pick loop: much tighter than the backtest loop, on purpose.
TRACKER_SHIFT_CAP, TRACKER_SHIFT_STEP = 0.06, 0.02
TRACKER_MIN_TUNE, TRACKER_MIN_HOLDOUT = 150, 60
TRACKER_SHRINKAGE_N = 300  # target shift scaled by n / (n + this)


def clean_params(p: dict | None) -> dict:
    """Anything read from the database is clamped back inside the bounds."""
    out = copy.deepcopy(DEFAULT_PARAMS)
    if not isinstance(p, dict):
        return out
    try:
        out["blend"] = min(BLEND_BOUNDS[1], max(BLEND_BOUNDS[0], float(p["blend"])))
        out["xi"] = min(XI_BOUNDS[1], max(XI_BOUNDS[0], float(p["xi"])))
        for m in MARKETS:
            out["shifts"][m] = min(SHIFT_CAP, max(-SHIFT_CAP, float(p["shifts"][m])))
        for lg, shifts in (p.get("leagues") or {}).items():
            kept = {m: min(LEAGUE_SHIFT_CAP, max(-LEAGUE_SHIFT_CAP, float(v)))
                    for m, v in shifts.items() if m in MARKETS}
            if kept:
                out["leagues"][str(lg)] = kept
        for m in out["tracker_shifts"]:
            v = (p.get("tracker_shifts") or {}).get(m, 0.0)
            out["tracker_shifts"][m] = min(TRACKER_SHIFT_CAP,
                                           max(-TRACKER_SHIFT_CAP, float(v)))
    except (KeyError, TypeError, ValueError):
        return copy.deepcopy(DEFAULT_PARAMS)
    return out


def _shift(p: float, s: float) -> float:
    p = min(0.999, max(0.001, p))
    return 1 / (1 + math.exp(-(math.log(p / (1 - p)) + s)))


def apply_params(mk: dict, league: str, params: dict | None) -> dict:
    """Bounded logit calibration of the goals/BTTS markets of one match.
    1X2 is untouched here (the learned blend handles it). Over lines stay
    monotone. Exact scores keep the raw matrix: shifts are at most a few
    points, and rewriting the score matrix from them would be false
    precision -- stated, not hidden."""
    p = clean_params(params) if params else DEFAULT_PARAMS
    extra = p["leagues"].get(league, {})
    out = dict(mk)
    for m in MARKETS:
        s = p["shifts"][m] + extra.get(m, 0.0) + p["tracker_shifts"].get(m, 0.0)
        s = min(SHIFT_CAP + TRACKER_SHIFT_CAP, max(-SHIFT_CAP - TRACKER_SHIFT_CAP, s))
        if s:
            out[m] = _shift(float(mk[m]), s)
    out["over25"] = min(out["over25"], out["over15"])
    out["over35"] = min(out["over35"], out["over25"])
    return out


def logloss_binary(probs, outcomes) -> float:
    probs = [min(0.999, max(0.001, float(p))) for p in probs]
    return -sum(y * math.log(p) + (1 - y) * math.log(1 - p)
                for p, y in zip(probs, outcomes)) / len(probs)


def logloss_1x2(rows: list[dict]) -> float:
    return -sum(math.log(min(0.999, max(0.001, r["p1x2"][r["y"]]))) for r in rows) / len(rows)


def accepted(old: float, new: float, margin: float) -> bool:
    return new <= old - margin


def walk_forward_records(now: datetime, xi: float, leagues=None) -> list[dict]:
    """Out-of-sample records: refit every 14 days, predict the next 14.
    Only matches with pre-match odds (production always has Paryaj odds)."""
    import pandas as pd
    from . import data, dixon_coles
    from .blend import devig
    start = now - timedelta(days=TOTAL_DAYS)
    records = []
    for lg in (leagues or data.LEAGUES):
        try:
            hist = data.load_history(lg.div, 2023)
        except Exception as e:  # one league down must not kill learning
            print(f"APPRENTISSAGE : ligue {lg.id} illisible ({e}), sautée")
            continue
        cutoff = start
        while cutoff < now:
            nxt = min(now, cutoff + timedelta(days=14))
            chunk = hist[(hist["kickoff"] >= pd.Timestamp(cutoff))
                         & (hist["kickoff"] < pd.Timestamp(nxt))]
            if len(chunk) and (hist["kickoff"] < pd.Timestamp(cutoff)).sum() >= 150:
                fit = dixon_coles.fit(hist, pd.Timestamp(cutoff), xi=xi)
                for _, r in chunk.iterrows():
                    m1 = devig([r.get("AvgH"), r.get("AvgD"), r.get("AvgA")])
                    if m1 is None:
                        continue
                    mo = devig([r.get("Avg<2.5"), r.get("Avg>2.5")])
                    lam, mu = fit.rates(r["HomeTeam"], r["AwayTeam"])
                    hg, ag = int(r["FTHG"]), int(r["FTAG"])
                    records.append({
                        "league": lg.id, "kickoff": r["kickoff"].to_pydatetime(),
                        "lam": lam, "mu": mu, "rho": fit.rho,
                        "m1": [float(x) for x in m1],
                        "over": None if mo is None else float(mo[1]),
                        "y": 0 if hg > ag else 1 if hg == ag else 2,
                        "over15": int(hg + ag > 1.5), "over25": int(hg + ag > 2.5),
                        "over35": int(hg + ag > 3.5), "btts": int(hg > 0 and ag > 0)})
            cutoff = nxt
    return records


def _predict(records: list[dict], blend: float) -> list[dict]:
    import numpy as np
    from .blend import anchored_matrix
    from .markets import markets_from_matrix
    out = []
    for r in records:
        mk = markets_from_matrix(anchored_matrix(
            r["lam"], r["mu"], r["rho"], np.array(r["m1"]), r["over"], blend))
        out.append({**r, "p1x2": [mk["home"], mk["draw"], mk["away"]],
                    **{f"p_{m}": mk[m] for m in MARKETS}})
    return out


def _fit_shift(rows: list[dict], market: str) -> float:
    from scipy.optimize import minimize_scalar
    res = minimize_scalar(
        lambda s: logloss_binary([_shift(r[f"p_{market}"], s) for r in rows],
                                 [r[market] for r in rows]),
        bounds=(-SHIFT_CAP, SHIFT_CAP), method="bounded")
    return float(res.x)


def _calibration(rows: list[dict], key: str, outcome: str) -> dict:
    if not rows:
        return {"n": 0}
    return {"n": len(rows),
            "predicted": round(sum(r[key] for r in rows) / len(rows), 4),
            "observed": round(sum(r[outcome] for r in rows) / len(rows), 4),
            "logloss": round(logloss_binary([r[key] for r in rows],
                                            [r[outcome] for r in rows]), 4)}


def _settled_market_rows(rows: list[dict], market_label: str) -> list[dict]:
    """Sealed picks of one market -> (market probability, outcome, time).
    The stored probability is the pick's; when the pick is the negative
    side (BTTS Non, Under), the market probability is its complement and
    the outcome flips with the result. Unsettled or malformed rows drop."""
    _, positive = TRACKER_MARKETS[market_label]
    out = []
    for r in rows:
        if r.get("market") != market_label or r.get("result") not in ("WIN", "LOSS"):
            continue
        try:
            p_pick = float(r["probability"])
        except (KeyError, TypeError, ValueError):
            continue
        if not 0.0 < p_pick < 1.0:
            continue
        is_positive = r.get("predicted_pick") == positive
        out.append({"p": p_pick if is_positive else 1.0 - p_pick,
                    "y": int((r["result"] == "WIN") == is_positive),
                    "t": str(r.get("settled_at") or r.get("kickoff_time")
                             or r.get("published_at") or "")})
    return sorted(out, key=lambda r: r["t"])


def calibration_audit(rows: list[dict]) -> dict:
    """Predicted vs observed on settled picks, with Brier and ECE.
    Reporting only: this is the measurement Maxime asked to see."""
    if not rows:
        return {"n": 0}
    n = len(rows)
    buckets: dict[int, list[dict]] = {}
    for r in rows:
        buckets.setdefault(min(9, int(r["p"] * 10)), []).append(r)
    ece = sum(len(b) / n * abs(sum(x["p"] for x in b) / len(b)
                                - sum(x["y"] for x in b) / len(b))
              for b in buckets.values())
    return {"n": n,
            "predicted": round(sum(r["p"] for r in rows) / n, 4),
            "observed": round(sum(r["y"] for r in rows) / n, 4),
            "brier": round(sum((r["p"] - r["y"]) ** 2 for r in rows) / n, 4),
            "ece": round(ece, 4),
            "logloss": round(logloss_binary([r["p"] for r in rows],
                                            [r["y"] for r in rows]), 4)}


def learn_from_settled(params: dict, tracker: list[dict]) -> tuple[dict, list, dict]:
    """Bounded bias correction from the picks that actually settled.

    Per market (BTTS, over/under 2.5 only): temporal split, older picks
    choose a shrunk logit shift, the most recent picks only accept or
    refuse it. One step of at most 0.02 per week, total cap 0.06, and
    acceptance needs a real holdout log-loss gain with Brier no worse.
    Anything else leaves the shift exactly as it was and says why."""
    params = clean_params(params)
    journal, report = [], {}
    for label, (market, _) in TRACKER_MARKETS.items():
        rows = _settled_market_rows(tracker, label)
        audit = calibration_audit(rows)
        report[market] = {"audit": audit, "shift": params["tracker_shifts"][market]}
        cut = int(len(rows) * 0.7)
        tune, hold = rows[:cut], rows[cut:]
        if len(tune) < TRACKER_MIN_TUNE or len(hold) < TRACKER_MIN_HOLDOUT:
            journal.append(
                f"réglés {market} : {len(rows)} picks réglés "
                f"(prédit {audit.get('predicted')}, observé {audit.get('observed')}), "
                f"pas assez pour corriger sans deviner, rien changé")
            continue
        raw = _fit_shift([{"p_x": r["p"], "x": r["y"]} for r in tune], "x")
        target = raw * len(tune) / (len(tune) + TRACKER_SHRINKAGE_N)
        target = min(TRACKER_SHIFT_CAP, max(-TRACKER_SHIFT_CAP, target))
        cur = params["tracker_shifts"][market]
        new = cur + min(TRACKER_SHIFT_STEP, max(-TRACKER_SHIFT_STEP, target - cur))
        old_ll = logloss_binary([_shift(r["p"], cur) for r in hold],
                                [r["y"] for r in hold])
        new_ll = logloss_binary([_shift(r["p"], new) for r in hold],
                                [r["y"] for r in hold])
        old_brier = sum((_shift(r["p"], cur) - r["y"]) ** 2 for r in hold) / len(hold)
        new_brier = sum((_shift(r["p"], new) - r["y"]) ** 2 for r in hold) / len(hold)
        report[market].update({"tune_n": len(tune), "holdout_n": len(hold),
                               "target_shift": round(target, 4),
                               "holdout_logloss_before": round(old_ll, 4),
                               "holdout_logloss_after": round(new_ll, 4)})
        if abs(new - cur) > 0.002 and accepted(old_ll, new_ll, 0.002) \
                and new_brier <= old_brier:
            params["tracker_shifts"][market] = round(new, 4)
            report[market]["shift"] = round(new, 4)
            journal.append(
                f"réglés {market} : biais {cur:+.3f} -> {new:+.3f} "
                f"(prédit {audit['predicted']}, observé {audit['observed']}, "
                f"holdout {len(hold)} picks {old_ll:.4f} -> {new_ll:.4f})")
        else:
            journal.append(
                f"réglés {market} : biais inchangé ({cur:+.3f}), "
                f"pas de gain prouvé sur les {len(hold)} picks récents")
    return params, journal, report


def learn(now: datetime, current: dict, tracker: list[dict] | None = None) -> dict:
    """One learning run. Returns params (maybe unchanged), journal, report."""
    params = clean_params(current)
    journal, split = [], now - timedelta(days=HOLDOUT_DAYS)

    # 1. Decay xi, on the pure model (blend would mask it), one step only.
    xi_now = params["xi"]
    candidates = sorted({round(min(XI_BOUNDS[1], max(XI_BOUNDS[0], xi_now * f)), 6)
                         for f in (1 / 1.5, 1.0, 1.5)})
    records_by_xi = {}
    for xi in candidates:
        rec = walk_forward_records(now, xi)
        records_by_xi[xi] = rec
    base = records_by_xi.get(xi_now) or next(iter(records_by_xi.values()))
    holdout_n = sum(r["kickoff"] >= split for r in base)
    if holdout_n < MIN_HOLDOUT:
        # Backtest too small to tune on, but the settled-pick loop has its
        # own evidence and its own guardrails: it still runs.
        params, t_journal, t_report = learn_from_settled(params, tracker or [])
        return {"params": params,
                "changed": clean_params(params) != clean_params(current),
                "journal": [f"holdout backtest trop petit ({holdout_n} < {MIN_HOLDOUT}), "
                            f"ancrage et xi inchangés"] + t_journal,
                "report": {"holdout_matches": holdout_n,
                           "tracker_calibration": t_report,
                           "tracker_monitoring": tracker_report(tracker or [])}}
    def pure_ll(rec, rows_filter):
        from .dixon_coles import score_matrix
        from .markets import markets_from_matrix
        rows = []
        for r in rec:
            if rows_filter(r):
                mk = markets_from_matrix(score_matrix(r["lam"], r["mu"], r["rho"]))
                rows.append({**r, "p1x2": [mk["home"], mk["draw"], mk["away"]]})
        return logloss_1x2(rows)
    xi_scores = {xi: {"tune": pure_ll(r, lambda x: x["kickoff"] < split),
                      "holdout": pure_ll(r, lambda x: x["kickoff"] >= split)}
                 for xi, r in records_by_xi.items()}
    best_xi = min(xi_scores, key=lambda x: xi_scores[x]["tune"])
    if best_xi != xi_now and accepted(xi_scores[xi_now]["holdout"],
                                      xi_scores[best_xi]["holdout"], 0.001):
        journal.append(f"xi {xi_now} -> {best_xi} (holdout "
                       f"{xi_scores[xi_now]['holdout']:.4f} -> {xi_scores[best_xi]['holdout']:.4f})")
        params["xi"] = best_xi
    else:
        journal.append(f"xi inchangé ({xi_now}) : pas de gain prouvé sur le holdout")
    records = records_by_xi[params["xi"]]

    # 2. Market anchor, +/-0.05 at most.
    blend_now = params["blend"]
    preds = {}
    for b in sorted({round(min(BLEND_BOUNDS[1], max(BLEND_BOUNDS[0], blend_now + d)), 4)
                     for d in (-0.05, 0.0, 0.05)}):
        preds[b] = _predict(records, b)
    def side(rows, holdout):
        return [r for r in rows if (r["kickoff"] >= split) == holdout]
    blend_scores = {b: {"tune": logloss_1x2(side(r, False)),
                        "holdout": logloss_1x2(side(r, True))} for b, r in preds.items()}
    best_b = min(blend_scores, key=lambda b: blend_scores[b]["tune"])
    if best_b != blend_now and accepted(blend_scores[blend_now]["holdout"],
                                        blend_scores[best_b]["holdout"], 0.0005):
        journal.append(f"ancrage marché {blend_now} -> {best_b} (holdout "
                       f"{blend_scores[blend_now]['holdout']:.4f} -> {blend_scores[best_b]['holdout']:.4f})")
        params["blend"] = best_b
    else:
        journal.append(f"ancrage inchangé ({blend_now}) : pas de gain prouvé sur le holdout")
    rows = preds[params["blend"]]
    tune, hold = side(rows, False), side(rows, True)

    # 3. Global market shifts, halved and step-capped; then per-league extras.
    for m in MARKETS:
        target = 0.5 * _fit_shift(tune, m)
        new = params["shifts"][m] + min(SHIFT_STEP, max(-SHIFT_STEP,
                                                        target - params["shifts"][m]))
        old_ll = logloss_binary([_shift(r[f"p_{m}"], params["shifts"][m]) for r in hold],
                                [r[m] for r in hold])
        new_ll = logloss_binary([_shift(r[f"p_{m}"], new) for r in hold],
                                [r[m] for r in hold])
        if abs(new - params["shifts"][m]) > 0.005 and accepted(old_ll, new_ll, 0.0003):
            journal.append(f"biais {m} {params['shifts'][m]:+.3f} -> {new:+.3f} "
                           f"(holdout {old_ll:.4f} -> {new_ll:.4f})")
            params["shifts"][m] = round(new, 4)
        else:
            journal.append(f"biais {m} inchangé ({params['shifts'][m]:+.3f})")
    for lg in sorted({r["league"] for r in rows}):
        lt = [r for r in tune if r["league"] == lg]
        lh = [r for r in hold if r["league"] == lg]
        if len(lt) < MIN_LEAGUE_TUNE or len(lh) < MIN_LEAGUE_HOLDOUT:
            continue
        for m in MARKETS:
            cur = params["leagues"].get(lg, {}).get(m, 0.0)
            shifted = [{**r, f"p_{m}": _shift(r[f"p_{m}"], params["shifts"][m])} for r in lt]
            target = min(LEAGUE_SHIFT_CAP, max(-LEAGUE_SHIFT_CAP, 0.5 * _fit_shift(shifted, m)))
            new = cur + min(SHIFT_STEP, max(-SHIFT_STEP, target - cur))
            base_p = [_shift(r[f"p_{m}"], params["shifts"][m]) for r in lh]
            old_ll = logloss_binary([_shift(p, cur) for p in base_p], [r[m] for r in lh])
            new_ll = logloss_binary([_shift(p, new) for p in base_p], [r[m] for r in lh])
            if abs(new - cur) > 0.01 and accepted(old_ll, new_ll, 0.002):
                params["leagues"].setdefault(lg, {})[m] = round(new, 4)
                journal.append(f"biais {lg}/{m} {cur:+.3f} -> {new:+.3f} "
                               f"(n holdout {len(lh)}, {old_ll:.4f} -> {new_ll:.4f})")

    params, t_journal, t_report = learn_from_settled(params, tracker or [])
    journal += t_journal

    report = {
        "learned_at": now.isoformat(), "split": split.isoformat(),
        "tracker_calibration": t_report,
        "tune_matches": len(tune), "holdout_matches": len(hold),
        "source": "backtest walk-forward football-data, cotes pré-match moyennes; "
                  "tracker en surveillance seulement (petit, biaisé top-pick)",
        "xi_scores": {str(k): v for k, v in xi_scores.items()},
        "blend_scores": {str(k): v for k, v in blend_scores.items()},
        "holdout_1x2_logloss": round(logloss_1x2(hold), 4),
        "holdout_markets": {m: _calibration(hold, f"p_{m}", m) for m in MARKETS},
        "holdout_per_league": {
            lg: {"n": len([r for r in hold if r["league"] == lg]),
                 "logloss_1x2": round(logloss_1x2([r for r in hold if r["league"] == lg]), 4),
                 "over25": _calibration([r for r in hold if r["league"] == lg], "p_over25", "over25")}
            for lg in sorted({r["league"] for r in hold})},
        "tracker_monitoring": tracker_report(tracker or []),
    }
    return {"params": clean_params(params),
            "changed": clean_params(params) != clean_params(current),
            "journal": journal, "report": report}


def tracker_report(rows: list[dict]) -> dict:
    """Sealed picks per market, predicted vs observed. 1X2 and exact score
    live here only: measured, never corrected by the settled loop."""
    out = {}
    for market in sorted({r.get("market") for r in rows if r.get("market")}):
        settled = [r for r in rows if r.get("market") == market
                   and r.get("result") in ("WIN", "LOSS") and r.get("probability") is not None]
        if settled:
            out[market] = {"n": len(settled),
                           "predicted": round(sum(float(r["probability"]) for r in settled) / len(settled), 4),
                           "observed": round(sum(r["result"] == "WIN" for r in settled) / len(settled), 4)}
    return out


def load_or_learn(db, now: datetime, dry_run: bool = False) -> dict:
    """Pipeline entry point. NEVER raises: any failure keeps the previous
    (or default) parameters and says so, the daily run goes on."""
    try:
        state = db.get_service("/rest/v1/model_learning_state",
                               {"select": "*", "id": "eq.1", "limit": 1})
    except Exception as e:
        print(f"APPRENTISSAGE : état illisible ({e}). Paramètres historiques "
              f"(ancrage 70 %, xi 0.0019). SQL de l'étape 9 appliqué ?")
        return copy.deepcopy(DEFAULT_PARAMS)
    current = clean_params(state[0]["params"]) if state else copy.deepcopy(DEFAULT_PARAMS)
    learned_at = state[0].get("learned_at") if state else None
    due = True
    if learned_at:
        due = now - datetime.fromisoformat(str(learned_at).replace("Z", "+00:00")) \
            >= timedelta(days=LEARN_EVERY_DAYS)
    if not due or dry_run:
        print(f"APPRENTISSAGE : paramètres du {learned_at} utilisés "
              f"(ancrage {current['blend']}, xi {current['xi']}, biais {current['shifts']})")
        return current
    try:
        tracker = []
        try:
            # Every settled pick, service read: the public RPC caps at
            # 1000 recent rows, which would starve the calibration loop.
            for offset in range(0, 20000, 1000):
                page = db.get_service(
                    "/rest/v1/predictions_results",
                    {"select": "market,predicted_pick,probability,result,settled_at",
                     "result": "not.is.null", "order": "settled_at.asc",
                     "limit": 1000, "offset": offset}) or []
                tracker += page
                if len(page) < 1000:
                    break
        except Exception:
            try:
                tracker = db.rpc_public("get_public_tracker", {"p_limit": 1000}) or []
            except Exception:
                tracker = []
        result = learn(now, current, tracker)
        for line in result["journal"]:
            print(f"APPRENTISSAGE : {line}")
        db.write_service("POST", "/rest/v1/model_learning_log",
                         {"learned_at": now.isoformat(), "params_before": current,
                          "params_after": result["params"], "journal": result["journal"],
                          "report": result["report"]})
        db.write_service("POST", "/rest/v1/model_learning_state",
                         {"id": 1, "params": result["params"], "report": result["report"],
                          "learned_at": now.isoformat()},
                         prefer="resolution=merge-duplicates")
        return result["params"]
    except Exception as e:
        print(f"APPRENTISSAGE ÉCHOUÉ ({e}) : anciens paramètres gardés, "
              f"le pipeline quotidien continue")
        return current
