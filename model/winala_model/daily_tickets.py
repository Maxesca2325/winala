"""Daily Paryaj Lakay pipeline (step 6): settle, then publish, no paid API.

One run does, in order:
  1. Settle every open sealed ticket whose matches are finished, from the
     free football-data.co.uk results (canonical team names stored in each
     leg, exact match within 3 days of kickoff, never a guess). A leg with
     no result 7 days after kickoff is VOID (postponed/cancelled). Ticket:
     LOSS as soon as one leg loses; VOID if a leg is void and none lost;
     WIN only when every leg wins. Settled once, enforced in the database.
  2. Publish today's tickets (~2.0 and ~3.0) if they do not exist yet:
     read Paryaj Lakay, fit the existing model on free history, build the
     tickets, generate the betcode (fresh-odds check, no bet placed), seal
     in Supabase before kickoff. Every leg is played the same Haiti day
     (Maxime, 2026-12-18: "match kap jwe jodia selman"), checked again
     here before any betcode. "No ticket today" is a normal, logged
     outcome, never a forced ticket and never a match borrowed from
     tomorrow.

Idempotent: one ticket per Haiti day and target in the database, existing
targets are skipped before any betcode is created, settlement only touches
open tickets. Re-running is always safe.

Loud failures: if Paryaj Lakay refuses this environment (403/429, the
GitHub Actions IP question is NOT proven yet), the run prints it clearly
and exits 3 -- no circumvention, no silent death. Supabase errors exit 4.

Environment only, never a value in code:
  SUPABASE_URL, SUPABASE_ANON_KEY (public), SUPABASE_SERVICE_ROLE_KEY
  (GitHub secret WINALA_SUPABASE_SERVICE_ROLE_KEY; writes are the two
  service_role RPCs of migration 20261217000000_paryaj_tickets.sql).
The old SportScore pipeline (predict.py/settle.py) is untouched; this is
the new tickets path only. No bet is ever placed, no Paryaj account.

    python -m winala_model.daily_tickets [--dry-run] [--settle-only]

--settle-only (hourly tracker, Maxime 2026-12-18): steps 1 and 1b only.
No Paryaj read, no analysis upsert, no free-match churn during the day,
no ticket, no betcode. The full pipeline stays twice a day. Settlement
is idempotent: only open rows, settled once in the database. Note the
free results source itself may publish a score hours after full time,
so hourly means "as soon as the source has it", never an invented score.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

UTC = timezone.utc
HAITI = ZoneInfo("America/Port-au-Prince")
VOID_AFTER_DAYS = 7
RESULT_TOLERANCE_DAYS = 3


def leg_result(key: str, home_goals: int, away_goals: int) -> str:
    total = home_goals + away_goals
    won = {
        "1x2:1": home_goals > away_goals, "1x2:x": home_goals == away_goals,
        "1x2:2": away_goals > home_goals,
        "dc:1x": home_goals >= away_goals, "dc:x2": away_goals >= home_goals,
        "dc:12": home_goals != away_goals,
        "btts:yes": home_goals > 0 and away_goals > 0,
        "btts:no": home_goals == 0 or away_goals == 0,
        "goals:over_1.5": total > 1.5, "goals:under_1.5": total < 1.5,
        "goals:over_2.5": total > 2.5, "goals:under_2.5": total < 2.5,
        "goals:over_3.5": total > 3.5, "goals:under_3.5": total < 3.5,
    }
    if key not in won:
        raise ValueError(f"marché inconnu au règlement : {key}")
    return "WIN" if won[key] else "LOSS"


def ticket_result(leg_results: list[str | None]) -> str | None:
    """None = still open. LOSS is final immediately; VOID beats WIN."""
    if "LOSS" in leg_results:
        return "LOSS"
    if any(r is None for r in leg_results):
        return None
    return "VOID" if "VOID" in leg_results else "WIN"


def find_score(leg: dict, results: list[dict]) -> tuple[int, int] | None:
    """Exact canonical home/away in the same league, within tolerance."""
    kickoff = datetime.fromisoformat(leg["kickoff_utc"])
    for r in results:
        if (r["league"] == leg["league"] and r["home"] == leg.get("winala_home")
                and r["away"] == leg.get("winala_away")
                and abs(r["kickoff"] - kickoff) <= timedelta(days=RESULT_TOLERANCE_DAYS)):
            return int(r["home_goals"]), int(r["away_goals"])
    return None


def settle_ticket(ticket: dict, results: list[dict], now: datetime) -> dict | None:
    """Settlement payload if the ticket can close now, else None."""
    legs = []
    for leg in ticket["legs"]:
        kickoff = datetime.fromisoformat(leg["kickoff_utc"])
        score = find_score(leg, results) if kickoff < now else None
        if score is not None:
            legs.append({"label": leg.get("label"), "key": leg["key"],
                         "score": f"{score[0]}-{score[1]}",
                         "result": leg_result(leg["key"], *score)})
        elif now - kickoff > timedelta(days=VOID_AFTER_DAYS):
            legs.append({"label": leg.get("label"), "key": leg["key"], "score": None,
                         "result": "VOID",
                         "reason": f"aucun résultat {VOID_AFTER_DAYS} jours après le coup d'envoi"})
        else:
            legs.append({"label": leg.get("label"), "key": leg["key"],
                         "score": None, "result": None})
    result = ticket_result([l["result"] for l in legs])
    if result is None:
        return None
    return {"result": result, "legs": legs,
            "source": "football-data.co.uk (gratuit)", "settled_by": "daily_tickets"}


def seal_payload(ticket_day: str, coded: dict) -> dict:
    kickoffs = sorted(l["kickoff_utc"] for l in coded["legs"])
    return {"ticket_day": ticket_day, "target_odds": coded["target_odds"],
            "betcode": coded["betcode"], "share_link": coded["share_link"],
            "total_odds": coded["total_odds"],
            "combined_probability": coded["combined_probability"],
            "legs": coded["legs"], "first_kickoff": kickoffs[0],
            "last_kickoff": kickoffs[-1]}


def legs_all_on_day(legs: list[dict], ticket_day: str) -> bool:
    """Last guard before a betcode exists: every leg kicks off on the
    ticket's own Haiti calendar day."""
    return bool(legs) and all(
        datetime.fromisoformat(l["kickoff_utc"]).astimezone(HAITI).date().isoformat()
        == ticket_day for l in legs)


def ticket_days(now: datetime) -> list[str]:
    """Today, plus tomorrow from 15:00 Haiti (Maxime, 2026-12-19).

    GitHub crons land 5-6 hours late, so the 06:30 Facebook betcode
    cannot wait for a same-day run: the evening run seals tomorrow's
    ticket too, tomorrow's legs only. 15:00 keeps a morning run from
    sealing tomorrow on day-old odds; the Facebook task still
    re-verifies the betcode and odds before posting."""
    local = now.astimezone(HAITI)
    days = [local.date().isoformat()]
    if local.hour >= 15:
        days.append((local.date() + timedelta(days=1)).isoformat())
    return days


def missing_targets(existing: list[dict], ticket_day: str, targets=(2.0, 3.0)) -> list[float]:
    have = {float(t["target_odds"]) for t in existing if str(t["ticket_day"]) == ticket_day}
    return [t for t in targets if t not in have]


class Supabase:
    def __init__(self) -> None:
        self.url = os.environ["SUPABASE_URL"].strip().rstrip("/")
        self.anon = os.environ["SUPABASE_ANON_KEY"].strip()
        self.service = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "").strip()

    @staticmethod
    def _path(path: str, params: dict | None = None) -> str:
        """Encode EVERY query parameter. Never interpolate one into a path:
        a raw ISO date carries '+00:00', and an unencoded '+' reaches
        Supabase as a space (run #2, 2026-12-17: 400 invalid timestamp)."""
        return f"{path}?{urllib.parse.urlencode(params)}" if params else path

    def _call(self, method: str, path: str, key: str, body: dict | None = None,
              params: dict | None = None):
        import requests
        path = self._path(path, params)
        r = requests.request(method, f"{self.url}{path}", json=body, timeout=40,
                             headers={"apikey": key, "Authorization": f"Bearer {key}",
                                      "Content-Type": "application/json"})
        if r.status_code >= 400:
            raise RuntimeError(f"Supabase {method} {path} -> {r.status_code} {r.text[:300]}")
        return r.json() if r.content else None

    def tickets(self) -> list[dict]:
        return self._call("GET", "/rest/v1/public_paryaj_tickets", self.anon,
                          params={"select": "*", "order": "ticket_day.desc",
                                  "limit": 200}) or []

    def get_public(self, path: str, params: dict | None = None):
        return self._call("GET", path, self.anon, params=params) or []

    def get_service(self, path: str, params: dict | None = None):
        """service_role read. Needed for settlement: the public tracker RPC
        is capped at 500 rows, newest first, so old open picks fall out of
        it and would be orphaned when their match is marked FINISHED."""
        return self._call("GET", path, self._service(), params=params) or []

    def rpc_public(self, fn: str, args: dict):
        return self._call("POST", f"/rest/v1/rpc/{urllib.parse.quote(fn, safe='')}",
                          self.anon, args)

    def _service(self):
        if not self.service:
            raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY absent")
        return self.service

    def patch_match(self, match_id: str, body: dict):
        return self._call("PATCH", "/rest/v1/matches", self._service(), body,
                          params={"id": f"eq.{match_id}"})

    def upsert_free_match(self, body: dict):
        import requests
        r = requests.post(f"{self.url}/rest/v1/daily_free_match", json=body, timeout=40,
                          headers={"apikey": self._service(),
                                   "Authorization": f"Bearer {self._service()}",
                                   "Content-Type": "application/json",
                                   "Prefer": "resolution=merge-duplicates"})
        if r.status_code >= 400:
            raise RuntimeError(f"Supabase daily_free_match -> {r.status_code} {r.text[:300]}")

    def write_service(self, method: str, path: str, body: dict,
                      prefer: str | None = None):
        import requests
        headers = {"apikey": self._service(),
                   "Authorization": f"Bearer {self._service()}",
                   "Content-Type": "application/json"}
        if prefer:
            headers["Prefer"] = prefer
        r = requests.request(method, f"{self.url}{path}", json=body,
                             timeout=40, headers=headers)
        if r.status_code >= 400:
            raise RuntimeError(f"Supabase {method} {path} -> {r.status_code} {r.text[:300]}")
        return r.json() if r.content else None

    def rpc(self, fn: str, args: dict):
        if not self.service:
            raise RuntimeError("SUPABASE_SERVICE_ROLE_KEY absent : secret GitHub "
                               "WINALA_SUPABASE_SERVICE_ROLE_KEY à créer")
        return self._call("POST", f"/rest/v1/rpc/{urllib.parse.quote(fn, safe='')}",
                          self.service, args)


def free_results(leagues: set[str]) -> list[dict]:
    from . import data
    from .team_matching import DIVISIONS
    out, known = [], {}
    for lg in sorted(leagues):
        # Previous season too: a backlog that crosses 1 July must
        # still find its real results instead of being voided.
        h = data.load_history(DIVISIONS[lg], data.current_season_start() - 1)
        known[lg] = set(h.HomeTeam) | set(h.AwayTeam)
        for _, r in h.iterrows():
            out.append({"league": lg, "home": r["HomeTeam"], "away": r["AwayTeam"],
                        "kickoff": r["kickoff"].to_pydatetime(),
                        "home_goals": int(r["FTHG"]), "away_goals": int(r["FTAG"])})
    # Fast source first (2026-12-19): football-data publishes a round
    # days later, ESPN has the final score the same evening. Archive
    # rows stay as fallback; find_score takes the first exact match.
    from . import espn_results
    fast = espn_results.recent_results(set(leagues), known)
    print(f"RÉSULTATS : {len(fast)} scores récents ESPN, {len(out)} archive")
    return fast + out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Pipeline quotidien tickets Paryaj Lakay")
    ap.add_argument("--dry-run", action="store_true", help="aucune écriture Supabase, aucun betcode")
    ap.add_argument("--window-days", type=float, default=4.0)
    ap.add_argument("--settle-only", action="store_true",
                    help="règlement seulement (horaire) : aucun Paryaj, "
                         "aucune analyse, aucun ticket, aucun betcode")
    args = ap.parse_args(argv)
    now = datetime.now(UTC)
    day = now.astimezone(HAITI).date().isoformat()
    db = Supabase()
    try:
        existing = db.tickets()
    except Exception as e:
        print(f"ÉCHEC SUPABASE (lecture tracker) : {e}", file=sys.stderr)
        return 4

    # 1. Settlement first: the public record before new tickets.
    open_tickets = [t for t in existing if not t.get("result")]
    if open_tickets:
        results = free_results({l["league"] for t in open_tickets for l in t["legs"]})
        for t in open_tickets:
            s = settle_ticket(t, results, now)
            if s is None:
                print(f"ticket {t['betcode']} ({t['ticket_day']}) : encore ouvert")
                continue
            print(f"ticket {t['betcode']} ({t['ticket_day']}) : {s['result']} "
                  f"{[l['score'] for l in s['legs']]}")
            if not args.dry_run:
                db.rpc("settle_paryaj_ticket",
                       {"p_id": t["id"], "p_result": s["result"], "p_settlement": s})

    # 1b. App history next, BEFORE any Paryaj read: a Paryaj outage or
    # 403 must never freeze settlement again (0 settled for weeks after
    # the SportScore pipeline stopped, 2026-11-24 -> 2026-12-17).
    from . import app_analyses
    try:
        settled_plan = app_analyses.settle_open_matches(db, now, dry_run=args.dry_run)
    except Exception as e:
        print(f"ÉCHEC RÈGLEMENT HISTORIQUE : {e}", file=sys.stderr)
        return 4

    # 1c. Dixon + IA, observation only (Maxime, 2026-12-29): store the
    # confirmed ESPN lineups of finished matches for a later backtest.
    # Never raises, never touches a probability; a missing table or an
    # ESPN outage only logs. Idempotent on the ESPN event id.
    from . import espn_observation
    espn_observation.collect(db, now, days=2 if args.settle_only else 4,
                             dry_run=args.dry_run)

    # 1d. Dixon + IA (Maxime, 2026-12-29): the FreeModel layer reads
    # ESPN news context of upcoming matches and seals a structured
    # absence signal, then the bounded adjustment (max 2 points,
    # medium/high confidence) applies before sealing new analyses
    # in publish()/tickets below. Full runs only, capped calls per
    # day to protect the free tokens, never raises; no signal means
    # Dixon pure. Needs env FREEMODEL_API mapped from the repository
    # secret of the same name in tickets.yml.
    if not args.settle_only:
        from . import freemodel_observation
        freemodel_observation.collect(db, now, dry_run=args.dry_run)

    if args.settle_only:
        print("RÈGLEMENT SEUL (horaire) : terminé, aucun Paryaj lu, "
              "aucune analyse ni ticket touchés")
        return 0

    # 2. Today's tickets, plus tomorrow's from 15:00 Haiti.
    from . import paryaj, tickets as factory
    from .betcode import BetcodeRefused, make_betcode
    client = paryaj.Client()
    try:
        read = paryaj.read_upcoming(client, days=10, now=now)
    except paryaj.ParyajError as e:
        print(f"ÉCHEC PARYAJ LAKAY : {e}. Si c'est un 403, cet environnement "
              "(IP GitHub Actions ?) est refusé : héberger le pipeline ailleurs, "
              "aucun contournement.", file=sys.stderr)
        return 3
    print(f"Paryaj Lakay : {len(read['matches'])} matchs couverts lus")
    # Step 9: learned parameters (weekly, guardrailed, never raises --
    # any learning failure keeps the previous parameters and this run goes on).
    from . import learning
    params = learning.load_or_learn(db, now, dry_run=args.dry_run)
    # 7A first, the product: recorded analyses in the app (the person
    # chooses their match). Tickets below stay as they were, undecided.
    try:
        app_analyses.publish(db, read, now, dry_run=args.dry_run, plan=settled_plan,
                             params=params)
    except paryaj.ParyajError:
        raise
    except Exception as e:
        print(f"ÉCHEC APP WINALA (analyses) : {e}", file=sys.stderr)
        return 4
    from datetime import date as _date
    for ticket_day in ticket_days(now):
        todo = missing_targets(existing, ticket_day)
        if not todo:
            print(f"{ticket_day} : tickets déjà scellés (idempotent)")
            continue
        from .ia_adjustment import load_signals
        analysis = factory.analyse(read, now, args.window_days, params=params,
                                   target_day=_date.fromisoformat(ticket_day),
                                   signals=[] if args.dry_run else load_signals(db, now))
        print(f"{ticket_day} modèle : {analysis['matches_matched']} appariés, "
              f"{analysis['matches_with_eligible_selection']} sélections éligibles")
        for m in analysis.get("no_ticket") or []:
            print(f"{ticket_day} cible {m['target_odds']} : pas de ticket, {m['reason']}")
        if not analysis["tickets"]:
            print(f"{ticket_day} : " + (analysis.get("message") or "pas de ticket propre, rien de forcé."))
            continue
        for ticket in analysis["tickets"]:
            if float(ticket["target_odds"]) not in todo:
                continue
            if not legs_all_on_day(ticket["legs"], ticket_day):
                print(f"{ticket_day} cible {ticket['target_odds']} : refusé proprement, "
                      f"un match n'est pas de ce jour-là (Haïti), aucun betcode créé")
                continue
            if args.dry_run:
                print(f"[dry-run] {ticket_day} cible {ticket['target_odds']} cote "
                      f"{ticket['total_odds']} p={ticket['combined_probability']}")
                continue
            try:
                coded = make_betcode(client, ticket)
            except (BetcodeRefused, paryaj.ParyajError) as e:
                print(f"{ticket_day} cible {ticket['target_odds']} : betcode refusé proprement, {e}")
                continue
            try:
                answer = db.rpc("seal_paryaj_ticket", {"p_ticket": seal_payload(ticket_day, coded)})
            except Exception as e:
                print(f"ÉCHEC SUPABASE (scellement) : {e}", file=sys.stderr)
                return 4
            print(f"SCELLÉ {ticket_day} cible {coded['target_odds']} : BETCODE {coded['betcode']} "
                  f"cote {coded['total_odds']} probabilité vraie {coded['combined_probability']} "
                  f"-> {json.dumps(answer, ensure_ascii=False)}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
