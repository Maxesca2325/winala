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
# Verified in production public.leagues on 2026-12-17 (public read):
# all 16 covered leagues already exist there, championship, scotland,
# eredivisie and jupiler included -- no migration needed for this lot.
# Names below are the production spellings.
LEAGUE_NAMES = {"pl": "Premier League", "bundesliga": "Bundesliga",
                "bundesliga2": "2. Bundesliga", "seriea": "Serie A",
                "serieb": "Serie B", "liga": "La Liga", "liga2": "La Liga 2",
                "l1": "Ligue 1", "l2": "Ligue 2", "liga-pt": "Primeira Liga",
                "super-lig": "Süper Lig", "super-league-gr": "Super League",
                "championship": "Championship", "scotland": "Scottish Premiership",
                "eredivisie": "Eredivisie", "jupiler": "Pro League"}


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
    # Exact score exists only on a big match (markets.is_big_match). On
    # every other match the third argument is the BTTS one, never a score.
    cs = out["markets"].get("correct_score")
    if cs:
        return [first, goals,
                f"Score le plus probable : {cs['prediction']} ({_pct(cs['confidence'])}). "
                f"Un score exact reste rare : environ 1 fois sur {max(2, round(1 / cs['confidence']))}."]
    btts = out["markets"]["btts"]
    second = (f"Les deux équipes marquent dans {_pct(btts['confidence'])} des cas simulés : "
              "les deux attaques ont de quoi trouver le chemin des filets."
              if btts["prediction"] == "Oui" else
              f"Au moins une équipe reste muette dans {_pct(btts['confidence'])} des cas simulés : "
              "une défense devrait prendre le dessus.")
    return [first, second, goals]


def analysis_payload(match: dict, mk: dict, ia: dict | None = None) -> dict:
    """Existing model JSON contract + the locked Paryaj block for 7B."""
    from .markets import is_big_match, model_output
    from .tickets import LABELS, probabilities
    mid = f"paryaj-{match['paryaj_event_id']}"
    home, away = match["home_team"], match["away_team"]
    # Canonical resolved names decide the big match, never Paryaj spellings.
    out = model_output(mid, home, away, mk, None,  # value bets stay off
                       exact_score=is_big_match(match["winala_league_id"],
                                                match.get("winala_home"),
                                                match.get("winala_away")))
    out["key_arguments"] = build_arguments(out, home, away)
    if ia is not None:
        # Dixon pure vs IA-adjusted, stored for measurement (Maxime
        # 2026-12-29: adjustment active now, capped, measured).
        out["ia_adjustment"] = ia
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


def analyse_matches(read: dict, now: datetime, first_year: int = 2023,
                    params: dict | None = None,
                    signals: list[dict] | None = None) -> dict:
    """Every matched upcoming match (the reader's horizon), not a ticket pool."""
    import pandas as pd
    from . import data, dixon_coles
    from .blend import anchored_matrix, devig
    from .markets import markets_from_matrix
    from .team_matching import DIVISIONS, match_matches
    from .learning import apply_params, clean_params
    learned = clean_params(params) if params else None
    xi = learned["xi"] if learned else 0.0019
    blend = learned["blend"] if learned else 0.7
    leagues = sorted({m["winala_league_id"] for m in read["matches"]})
    history, known = {}, {}
    for lg in leagues:
        h = data.load_history(DIVISIONS[lg], first_year)
        history[lg], known[lg] = h, set(h.HomeTeam) | set(h.AwayTeam)
    accepted, rejected = match_matches(read["matches"], known)
    # Youth guard, second layer (Maxime 2026-12-29) + one sealing per
    # match: canonical teams + league + kickoff day is the identity, so
    # the same match under two spellings or two Paryaj ids seals once,
    # with the Paryaj display name the user finds on Paryaj Lakay.
    from .youth_guard import youth_reason
    clean, seen_matches = [], set()
    for m in accepted:
        reason = youth_reason(m.get("home_team"), m.get("away_team"))
        if reason:
            rejected.append({**{k: m.get(k) for k in ("paryaj_event_id", "winala_league_id", "kickoff_utc", "home_team", "away_team")}, "reason": reason})
            continue
        identity = (m["winala_league_id"], m.get("winala_home"),
                    m.get("winala_away"), str(m["kickoff_utc"])[:10])
        if identity in seen_matches:
            rejected.append({**{k: m.get(k) for k in ("paryaj_event_id", "winala_league_id", "kickoff_utc", "home_team", "away_team")}, "reason": "doublon du même match, une seule analyse scellée"})
            continue
        seen_matches.add(identity)
        clean.append(m)
    accepted = clean
    payloads = []
    ia_diag = {"matched": 0, "unmatched_matches": 0, "reasons": {},
               "matched_ids": set()}
    for lg in leagues:
        rows = [m for m in accepted if m["winala_league_id"] == lg
                and datetime.fromisoformat(m["kickoff_utc"]) > now]
        if not rows:
            continue
        fit = dixon_coles.fit(history[lg], pd.Timestamp(now), xi=xi)
        for m in rows:
            sel = {s["key"]: s for s in m["selections"]}
            lam, mu = fit.rates(m["winala_home"], m["winala_away"])
            m1 = (devig([sel[k]["odds"] for k in ("1x2:1", "1x2:x", "1x2:2")])
                  if all(k in sel for k in ("1x2:1", "1x2:x", "1x2:2")) else None)
            over = None
            if "goals:under_2.5" in sel and "goals:over_2.5" in sel:
                v = devig([sel["goals:under_2.5"]["odds"], sel["goals:over_2.5"]["odds"]])
                over = float(v[1]) if v is not None else None
            # Dixon + IA active now (Maxime, 2026-12-29): bounded
            # absence adjustment before sealing, new analyses only.
            # No signal / low confidence = Dixon pure (fail-safe).
            from .ia_adjustment import (adjusted_matrix,
                                        diagnostics_for_signal, measurement,
                                        shift_for_signal, signal_for_match)
            row = signal_for_match(m, signals or [])
            if row is not None:
                ia_diag["matched"] += 1
                ia_diag["matched_ids"].add(id(row))
                for reason in diagnostics_for_signal(row.get("signal")):
                    ia_diag["reasons"][reason] = ia_diag["reasons"].get(reason, 0) + 1
            else:
                ia_diag["unmatched_matches"] += 1
            # Past-match stats domination (Maxime, 2026-12-30):
            # backtest-proven factor, capped 2 pts inside beta 5.
            from .past_stats import domination_shift
            dom = domination_shift(history[lg], m["winala_home"],
                                   m["winala_away"], pd.Timestamp(now))
            shift = max(-0.05, min(0.05,
                        shift_for_signal((row or {}).get("signal")) + dom))
            mat, pure_mat = adjusted_matrix(
                lam, mu, fit.rho, m1, over,
                blend if m1 is not None else 0.0, shift)
            mk = apply_params(markets_from_matrix(mat), lg, learned)
            ia = measurement(row, shift,
                             apply_params(markets_from_matrix(pure_mat), lg, learned),
                             mk, extra_factors={"domination": dom}) \
                if (row or dom) else None
            if shift:
                print(f"AJUSTEMENT IA {m['home_team']} - {m['away_team']} : "
                      f"{shift * 100:+.1f} point(s) domicile "
                      f"(absences domicile {ia['home_absences']}, "
                      f"visiteur {ia['away_absences']}, "
                      f"confiance {ia['confidence']})")
            payloads.append(analysis_payload(m, mk, ia=ia))
    payloads.sort(key=lambda p: p["match"]["kickoff_time"])
    unlinked = len(signals or []) - len(ia_diag["matched_ids"])
    shifted = sum(1 for p in payloads
                  if (p["output"].get("ia_adjustment") or {}).get("active"))
    print(f"DIAGNOSTIC IA : {ia_diag['matched']} signaux relies a un match, "
          f"{shifted} analyses ajustees, rejets {ia_diag['reasons']}, "
          f"{unlinked} signaux non relies, "
          f"{ia_diag['unmatched_matches']} matchs sans signal")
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
    still waiting. EVERY scheduled match, whatever its source prefix
    (paryaj-, legacy SportScore ss-, fd-): the old rows were the bug --
    118 played matches stayed SCHEDULED because 7A only looked at
    paryaj- and the SportScore settler never wrote. Legacy names resolve
    through the verified aliases in team_matching; a name that does not
    resolve exactly gets no score, never a guess, and falls to the
    >7-days POSTPONED/refund rule. History is settled or voided, never
    deleted."""
    from .daily_tickets import find_score
    from .team_matching import resolve_team
    finished, postponed, waiting = [], [], []
    picks: dict[str, list[dict]] = {}
    for r in tracker:
        if r.get("result") is None and r.get("predicted_pick"):
            picks.setdefault(r["match_id"], []).append(r)
    for m in matches:
        if m.get("status") != "SCHEDULED":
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


def open_picks(db, match_ids: list[str]) -> list[dict]:
    """All still-open tracker picks for these matches, read with
    service_role. NOT get_public_tracker: that RPC is capped at 500 rows,
    newest first (125 matches), so old picks silently fall out of it --
    settling from it would mark a match FINISHED with its picks forever
    open. Chunked so neither the URL nor PostgREST's row cap truncates.
    Without a service key (local dry-run) fall back to the public RPC and
    say so: that view may be incomplete."""
    if not getattr(db, "service", ""):
        print("RÈGLEMENT : pas de clé service_role, tracker public seulement "
              "(plafonné à 500 lignes, peut être incomplet)")
        return db.rpc_public("get_public_tracker", {"p_limit": 500}) or []
    rows = []
    for i in range(0, len(match_ids), 100):
        ids = ",".join(f'"{mid}"' for mid in match_ids[i:i + 100])
        rows += db.get_service("/rest/v1/predictions_results",
                               {"select": "match_id,market,predicted_pick,result",
                                "result": "is.null", "match_id": f"in.({ids})",
                                "limit": 1000})
    return rows


def settle_open_matches(db, now: datetime, dry_run: bool = False,
                        known: dict | None = None) -> dict:
    """Drain EVERY past SCHEDULED match, whatever its prefix, from real
    free results -- or POSTPONED/refund after 7 days. Standalone on
    purpose: the daily pipeline calls this BEFORE reading Paryaj Lakay,
    so a Paryaj outage or 403 can never again freeze the public history
    (the 2026-11-24 SportScore backlog stayed at 0 settled for weeks
    because settlement lived inside a pipeline that no longer ran).
    Paginated oldest-first, no date window, no prefix filter: the old
    30-day, unordered, limit-500 read let a backlog fall out of the
    window. Params as a dict, encoded by the client: an ISO date ends
    in +00:00 and a raw '+' in a URL is read as a space by Supabase
    (run #2 failure). Never deletes, never invents a score."""
    from .daily_tickets import free_results
    known = dict(known or {})
    matches, offset = [], 0
    while True:
        page = db.get_public("/rest/v1/matches",
                             {"select": "id,league_id,home_team,away_team,kickoff_time,status",
                              "status": "eq.SCHEDULED",
                              "kickoff_time": f"lte.{(now - timedelta(hours=2)).isoformat()}",
                              "order": "kickoff_time.asc", "limit": 1000, "offset": offset})
        matches += page
        if len(page) < 1000:
            break
        offset += 1000
    pending_leagues = {m["league_id"] for m in matches if m["league_id"] in LEAGUE_NAMES}
    plan = {"finished": [], "postponed": [], "waiting": []}
    if matches:
        for lg in pending_leagues:  # aliases need that league's known teams
            if lg not in known:
                from . import data
                from .team_matching import DIVISIONS
                h = data.load_history(DIVISIONS[lg], 2023)
                known[lg] = set(h.HomeTeam) | set(h.AwayTeam)
        tracker = open_picks(db, [m["id"] for m in matches])
        plan = settlement_plan(matches, tracker,
                               free_results(pending_leagues) if pending_leagues else [],
                               known, now)
    if not dry_run:
        for f in plan["finished"]:
            for pk in f["picks"]:
                db.rpc("settle_prediction", {"p_match_id": f["match"]["id"],
                                             "p_market": pk["market"], "p_result": pk["result"]})
            db.patch_match(f["match"]["id"], {"status": "FINISHED"})
        for m in plan["postponed"]:
            db.patch_match(m["id"], {"status": "POSTPONED"})  # refund trigger
    print(f"RÈGLEMENT HISTORIQUE : {len(matches)} matchs passés en attente, "
          f"{len(plan['finished'])} réglés avec un vrai score, "
          f"{len(plan['postponed'])} reportés/remboursés (aucun résultat après "
          f"{VOID_AFTER_DAYS} jours), {len(plan['waiting'])} en attente de résultat")
    return plan


def publish(db, read: dict, now: datetime, dry_run: bool = False,
            plan: dict | None = None, params: dict | None = None) -> dict:
    """Settle/refund first (unless the caller already did, before the
    Paryaj read), then record analyses and free matches. Loud."""
    from .ia_adjustment import load_signals
    signals = [] if dry_run else load_signals(db, now)
    analysed = analyse_matches(read, now, params=params, signals=signals)
    payloads, known = analysed["payloads"], analysed["known"]
    if plan is None:
        plan = settle_open_matches(db, now, dry_run=dry_run, known=known)
    tracker_updated = tracker_inserted = 0
    if not dry_run:
        for p in payloads:
            # Future sealed matches are re-ingested every full run:
            # ingest supersedes their tracker picks pre-kickoff when
            # the IA-adjusted output changed them, archiving the old
            # Dixon-pure version (Maxime 2026-12-29). Played/live or
            # settled rows are frozen in the database guard.
            answer = db.rpc("ingest_prediction",
                            {"p_match": p["match"], "p_type": "STANDARD",
                             "p_output": p["output"]}) or {}
            if isinstance(answer, dict):
                tracker_updated += int(answer.get("tracker_updated") or 0)
                tracker_inserted += int(answer.get("tracker_inserted") or 0)
        for fm in free_matches(payloads):
            db.upsert_free_match(fm)
    summary = {"analyses": len(payloads), "rejected": len(analysed["rejected"]),
               "free_matches": len(free_matches(payloads)),
               "finished": len(plan["finished"]), "postponed_refunded": len(plan["postponed"]),
               "waiting_result": len(plan["waiting"]),
               "tracker_updated": tracker_updated,
               "tracker_inserted": tracker_inserted,
               "ia_shifted": sum(1 for p in payloads
                                 if (p["output"].get("ia_adjustment") or {})
                                 .get("active")),
               "per_league": {}}
    for p in payloads:
        lg = p["match"]["league_id"]
        summary["per_league"][lg] = summary["per_league"].get(lg, 0) + 1
    print(f"APP WINALA : {summary['analyses']} analyses enregistrées "
          f"{summary['per_league']}, {summary['free_matches']} matchs gratuits, "
          f"{summary['finished']} réglés, {summary['postponed_refunded']} reportés/remboursés, "
          f"{summary['waiting_result']} en attente de résultat, {summary['rejected']} rejetés, "
          f"{summary['ia_shifted']} analyses ajustées IA, "
          f"{summary['tracker_updated']} lignes historique mises à jour avant coup d'envoi "
          f"(ancienne version archivée), {summary['tracker_inserted']} nouvelles lignes")
    return summary
