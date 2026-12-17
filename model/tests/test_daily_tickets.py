import unittest
from datetime import datetime, timedelta, timezone

from winala_model.daily_tickets import (find_score, leg_result, missing_targets,
                                        seal_payload, settle_ticket, ticket_result)

UTC = timezone.utc
K = datetime(2026, 12, 19, 17, 0, tzinfo=UTC)


def leg(key="goals:under_3.5", home="Sassuolo", away="Parma", kickoff=K):
    return {"key": key, "label": key, "league": "seriea", "winala_home": home,
            "winala_away": away, "kickoff_utc": kickoff.isoformat(), "odds": 1.36}


def result(home="Sassuolo", away="Parma", hg=1, ag=1, kickoff=K):
    return {"league": "seriea", "home": home, "away": away, "kickoff": kickoff,
            "home_goals": hg, "away_goals": ag}


class DailyTickets(unittest.TestCase):
    def test_every_market(self):
        self.assertEqual(leg_result("1x2:1", 2, 0), "WIN")
        self.assertEqual(leg_result("1x2:x", 2, 0), "LOSS")
        self.assertEqual(leg_result("dc:12", 1, 1), "LOSS")
        self.assertEqual(leg_result("dc:x2", 1, 1), "WIN")
        self.assertEqual(leg_result("btts:yes", 1, 1), "WIN")
        self.assertEqual(leg_result("btts:no", 1, 1), "LOSS")
        self.assertEqual(leg_result("goals:over_2.5", 2, 1), "WIN")
        self.assertEqual(leg_result("goals:under_3.5", 2, 2), "LOSS")
        with self.assertRaises(ValueError):
            leg_result("corners", 1, 0)

    def test_ticket_rules(self):
        self.assertEqual(ticket_result(["WIN", "WIN"]), "WIN")
        self.assertEqual(ticket_result(["WIN", "VOID"]), "VOID")
        self.assertEqual(ticket_result(["LOSS", None]), "LOSS")  # final at once
        self.assertIsNone(ticket_result(["WIN", None]))

    def test_exact_score_only(self):
        self.assertEqual(find_score(leg(), [result()]), (1, 1))
        self.assertIsNone(find_score(leg(), [result(home="Parma", away="Sassuolo")]))
        self.assertIsNone(find_score(leg(), [result(kickoff=K + timedelta(days=30))]))

    def test_settle_win_loss_void_and_open(self):
        t = {"legs": [leg(), leg("1x2:1", "Milan", "Como")]}
        scores = [result(), result("Milan", "Como", 2, 0)]
        self.assertEqual(settle_ticket(t, scores, K + timedelta(days=1))["result"], "WIN")
        scores[1] = result("Milan", "Como", 0, 1)
        self.assertEqual(settle_ticket(t, scores, K + timedelta(days=1))["result"], "LOSS")
        self.assertIsNone(settle_ticket(t, scores[:1], K + timedelta(days=1)))
        late = settle_ticket(t, scores[:1], K + timedelta(days=8))
        self.assertEqual(late["result"], "VOID")
        self.assertEqual(late["legs"][0]["score"], "1-1")

    def test_idempotence_and_seal_payload(self):
        existing = [{"ticket_day": "2026-12-18", "target_odds": "2.00"}]
        self.assertEqual(missing_targets(existing, "2026-12-18"), [3.0])
        self.assertEqual(missing_targets(existing, "2026-12-19"), [2.0, 3.0])
        coded = {"target_odds": 2.0, "betcode": "915064", "share_link": "https://x",
                 "total_odds": 1.931, "combined_probability": 0.524,
                 "legs": [leg(kickoff=K + timedelta(days=1)), leg()]}
        p = seal_payload("2026-12-18", coded)
        self.assertEqual(p["first_kickoff"], K.isoformat())
        self.assertEqual(p["betcode"], "915064")
        self.assertEqual(len(p["legs"]), 2)


if __name__ == "__main__":
    unittest.main()
