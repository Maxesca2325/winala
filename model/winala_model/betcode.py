"""Automatic Paryaj Lakay betcode for a Winala ticket (step 5, December 2026).

Takes a ticket produced by tickets.py (selection ids already present),
re-reads fresh odds for every leg immediately before, and refuses cleanly
rather than share a bad ticket when:
  - a match has started, disappeared, or is no longer pre-match;
  - a selection has disappeared, is inactive, or betting is not allowed;
  - a leg's odds moved by more than MAX_ODDS_DRIFT (relative, either way):
    the ticket was chosen for those odds, a moved price is another ticket.
Only then does it call the site's own share endpoint
(POST betting/get-my-code, proven in step 1): no account, NO BET IS PLACED,
the placement endpoint is never called. `totalStake` is only the default
amount shown in the shared slip (10 HTG), not a payment.

The code is then read back (GET betting/<code>) and the selection ids must
match exactly, otherwise the result is an error, not a code.

Output: code, share link (https://paryajlakay.com/sports?betcode=<code>,
the URL the site's own short link redirects to), and the full timestamped
ticket with fresh odds, ready to be sealed in the tracker later. No
Supabase here, no secret, no account.

Usage:
    python -m winala_model.betcode --tickets tickets.json --out betcodes.json
"""
from __future__ import annotations

import argparse
import json
import math
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

from .paryaj import BETTING_API, EVENTS_API, SITE, Client, ParyajError, normalise_markets

UTC = timezone.utc
MAX_ODDS_DRIFT = 0.03   # 3% relative per leg; beyond that, rebuild the ticket
DEFAULT_STAKE = 10      # slip display only, never a payment


class BetcodeRefused(RuntimeError):
    """Clean refusal with the exact reason, never a wrong code."""


def check_leg(leg: dict, event: dict, now: datetime) -> dict:
    """Validate one leg against a fresh event detail; return the fresh leg."""
    kickoff_raw = event.get("expectedStart")
    kickoff = (datetime.fromisoformat(kickoff_raw.replace("Z", "+00:00"))
               if kickoff_raw else None)
    if event.get("stateDetails") != "NotStarted" or (kickoff and kickoff <= now):
        raise BetcodeRefused(
            f"match {leg['paryaj_event_id']} déjà commencé ou fermé "
            f"(état {event.get('stateDetails')})")
    fresh = {s["selection_id"]: s for s in normalise_markets(event)}
    sel = fresh.get(leg["selection_id"])
    if sel is None:
        raise BetcodeRefused(
            f"sélection {leg['selection_id']} ({leg.get('label')}) disparue "
            f"ou inactive sur le match {leg['paryaj_event_id']}")
    old, new = float(leg["odds"]), float(sel["odds"])
    drift = abs(new - old) / old
    if drift > MAX_ODDS_DRIFT:
        raise BetcodeRefused(
            f"cote bougée de {drift:.1%} sur {leg.get('label')} "
            f"({old} -> {new}), seuil {MAX_ODDS_DRIFT:.0%} : reconstruire le ticket")
    out = dict(leg)
    out["odds_at_selection"] = old
    out["odds"] = new
    out["odds_drift"] = round(drift, 4)
    return out


def build_payload(legs: list[dict]) -> dict:
    total = math.prod(float(l["odds"]) for l in legs)
    return {
        "betSystemId": None,
        "totalOdds": round(total, 2),
        "eventBetTypeItemIds": [l["selection_id"] for l in legs],
        "hasBetBuilderBetLines": False,
        "totalStake": DEFAULT_STAKE,
        "maxPayout": round(DEFAULT_STAKE * total, 2),
        "betSystemType": "Multiple",
        "betCategory": "SportsFixedOdds",
        "oddsBoostIds": [], "manualOddsBoostIds": [],
        "drawGameSelections": [], "horseRacingSelections": [],
        "stakePerLine": [],
    }


def _post_json(client: Client, url: str, payload: dict) -> dict:
    wait = client.pause_seconds - (time.monotonic() - client._last_request)
    if wait > 0:
        time.sleep(wait)
    client._last_request = time.monotonic()
    client.requests_made += 1
    headers = dict(client._headers(), **{"Content-Type": "application/json"})
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode("utf-8"),
        headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=client.timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raise ParyajError("génération du betcode refusée", url, e.code) from e


def verify_code(client: Client, code: str, expected_ids: list[int]) -> dict:
    data = client.get_json(f"{BETTING_API}betting/{code}")
    lines = data.get("betLines") or []
    got = [l["eventBetTypeItem"]["id"] for l in lines]
    if sorted(got) != sorted(expected_ids):
        raise BetcodeRefused(
            f"relecture du code {code} différente : {got} au lieu de {expected_ids}")
    return {"bet_category": data.get("betCategory"),
            "bet_system_type": data.get("betSystemType"),
            "selection_ids": got,
            "odds_read_back": [l["eventBetTypeItem"]["odds"] for l in lines]}


def make_betcode(client: Client, ticket: dict, now: datetime | None = None) -> dict:
    now = now or datetime.now(UTC)
    legs = []
    for leg in ticket["legs"]:
        event = client.get_json(f"{EVENTS_API}events/{leg['paryaj_event_id']}?l=fr")
        legs.append(check_leg(leg, event, now))
    payload = build_payload(legs)
    answer = _post_json(client, f"{BETTING_API}betting/get-my-code", payload)
    code = str(answer.get("code") or "")
    if not code.isdigit():
        raise BetcodeRefused(f"réponse sans code numérique : {answer}")
    check = verify_code(client, code, payload["eventBetTypeItemIds"])
    total = math.prod(float(l["odds"]) for l in legs)
    return {
        "betcode": code,
        "share_link": f"{SITE}/sports?betcode={code}",
        "generated_at": datetime.now(UTC).isoformat(),
        "odds_rechecked_at": now.isoformat(),
        "max_odds_drift": MAX_ODDS_DRIFT,
        "target_odds": ticket.get("target_odds"),
        "legs": legs,
        "total_odds": round(total, 3),
        "combined_probability": ticket.get("combined_probability"),
        "independence_assumption": ticket.get("independence_assumption"),
        "verified_by_read_back": check,
        "bet_placed": False,
        "note": ("Code de partage seulement, aucun pari placé. Les cotes peuvent "
                 "bouger après génération ; expiration du code inconnue "
                 "(aucune date affichée par Paryaj Lakay)."),
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Betcode Paryaj Lakay automatique, sans pari")
    ap.add_argument("--tickets", required=True, help="JSON de tickets.py")
    ap.add_argument("--out", help="fichier JSON de sortie")
    args = ap.parse_args(argv)
    source = json.loads(Path(args.tickets).read_text(encoding="utf-8"))
    client = Client()
    results, refusals = [], []
    for ticket in source.get("tickets") or []:
        try:
            results.append(make_betcode(client, ticket))
        except (BetcodeRefused, ParyajError) as e:
            refusals.append({"target_odds": ticket.get("target_odds"),
                             "reason": str(e)})
    out = {"generated_at": datetime.now(UTC).isoformat(),
           "betcodes": results, "refused": refusals, "bet_placed": False}
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if results and not refusals else (2 if refusals else 3)


if __name__ == "__main__":
    raise SystemExit(main())
