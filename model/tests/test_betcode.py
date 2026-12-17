"""Step 5 tests: refusal rules and payload, no network."""
import unittest
from datetime import datetime, timezone

from winala_model.betcode import (BetcodeRefused, build_payload, check_leg)

NOW = datetime(2026, 12, 17, 22, 30, tzinfo=timezone.utc)
LEG = {"paryaj_event_id": 1, "selection_id": 42, "label": "Moins de 3,5 buts",
       "odds": 1.36, "probability": 0.74}


def event(odds=1.36, state="NotStarted", item_id=42, active=True):
    return {"stateDetails": state, "expectedStart": "2026-12-19T14:00:00Z",
            "eventBetTypes": [{
                "betTypeId": 10003, "name": "Nombre de buts", "active": True,
                "bettingAllowed": True, "betTypeContext": '{"total": 3.5}',
                "eventBetTypeItems": [
                    {"id": item_id, "shortName": "< 3.5", "odds": odds,
                     "active": active, "bettingAllowed": True},
                    {"id": 43, "shortName": "> 3.5", "odds": 2.8,
                     "active": True, "bettingAllowed": True}]}]}


class TestBetcode(unittest.TestCase):
    def test_fresh_leg_accepted(self):
        leg = check_leg(LEG, event(1.37), NOW)
        self.assertEqual(leg["odds"], 1.37)
        self.assertEqual(leg["odds_at_selection"], 1.36)

    def test_odds_drift_refused(self):
        with self.assertRaises(BetcodeRefused):
            check_leg(LEG, event(1.28), NOW)   # -5.9% > 3%

    def test_missing_selection_refused(self):
        with self.assertRaises(BetcodeRefused):
            check_leg(LEG, event(item_id=99), NOW)

    def test_inactive_selection_refused(self):
        with self.assertRaises(BetcodeRefused):
            check_leg(LEG, event(active=False), NOW)

    def test_started_match_refused(self):
        with self.assertRaises(BetcodeRefused):
            check_leg(LEG, event(state="InProgress"), NOW)

    def test_payload_is_share_only(self):
        p = build_payload([LEG, dict(LEG, selection_id=7, odds=1.42)])
        self.assertEqual(p["eventBetTypeItemIds"], [42, 7])
        self.assertEqual(p["betSystemType"], "Multiple")
        self.assertEqual(p["totalOdds"], 1.93)
        self.assertEqual(p["totalStake"], 10)


if __name__ == "__main__":
    unittest.main()
