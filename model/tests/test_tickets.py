import unittest

from winala_model.tickets import best_selection, build_ticket, eligible, make_tickets

MK = {"home": .5, "draw": .27, "away": .23, "btts": .55, "over15": .78, "over25": .52, "over35": .28}


def match(eid, sels, kickoff="2026-12-19T15:00:00+00:00"):
    return {"paryaj_event_id": eid, "winala_league_id": "pl", "kickoff_utc": kickoff,
            "home_team": "A", "away_team": "B",
            "selections": [{"key": k, "selection_id": i, "odds": o} for i, (k, o) in enumerate(sels)]}


def leg(eid, p, odds):
    return {"paryaj_event_id": eid, "probability": p, "odds": odds,
            "kickoff_utc": f"2026-12-19T1{eid}:00:00+00:00", "edge": p * odds - 1}


class Tickets(unittest.TestCase):
    def test_eligibility_thresholds(self):
        self.assertTrue(eligible(.70, 1.36))          # edge -4.8%
        self.assertFalse(eligible(.70, 1.25))         # edge -12.5%, badly paid
        self.assertFalse(eligible(.70, 1.50))         # edge +5%, suspect (model error)
        self.assertFalse(eligible(.55, 1.70))         # probability too low
        self.assertFalse(eligible(.95, 1.02))         # wide line, tiny odds

    def test_best_selection_is_least_taxed_not_most_probable(self):
        m = match(1, [("dc:1x", 1.18), ("goals:over_1.5", 1.20), ("goals:under_3.5", 1.32),
                      ("1x2:1", 1.90), ("1x2:x", 3.40), ("1x2:2", 4.00)])
        best = best_selection(m, MK)
        # dc:1x p=.77 edge -9.1% dropped; under_3.5 p=.72 edge -5% vs over_1.5 p=.78 edge -6.4%
        self.assertEqual(best["key"], "goals:under_3.5")
        self.assertIsNotNone(best["book_margin_1x2"])

    def test_no_eligible_selection(self):
        self.assertIsNone(best_selection(match(1, [("dc:1x", 1.10), ("1x2:1", 1.90)]), MK))

    def test_ticket_product_and_negative_edge_shown(self):
        pool = [leg(1, .70, 1.36), leg(2, .72, 1.32), leg(3, .65, 1.45), leg(4, .68, 1.40)]
        t = build_ticket(pool, 2.0)
        self.assertTrue(1.90 <= t["total_odds"] <= 2.20)
        p = 1
        for x in t["legs"]:
            p *= x["probability"]
        self.assertAlmostEqual(t["combined_probability"], round(p, 4), places=4)
        self.assertLess(t["expected_edge"], 0)  # margin compounded, said plainly
        self.assertEqual(len({x["paryaj_event_id"] for x in t["legs"]}), len(t["legs"]))

    def test_no_ticket_is_valid(self):
        r = make_tickets([leg(1, .70, 1.36)])
        self.assertEqual(r["tickets"], [])
        self.assertIn("Pas de ticket", r["message"])
        self.assertEqual(len(r["no_ticket"]), 2)

    def test_tickets_do_not_reuse_matches(self):
        pool = [leg(i, .68 + i % 3 * .02, 1.38 + i % 4 * .04) for i in range(1, 10)]
        r = make_tickets(pool)
        ids = [x["paryaj_event_id"] for t in r["tickets"] for x in t["legs"]]
        self.assertEqual(len(ids), len(set(ids)))


if __name__ == "__main__":
    unittest.main()


class SameHaitiDay(unittest.TestCase):
    def test_today_only_in_haiti_not_utc(self):
        from datetime import datetime, timezone
        from winala_model.tickets import same_haiti_day
        now = datetime(2026, 12, 18, 14, 32, tzinfo=timezone.utc)  # 09:32 Haiti
        # Tonight 23:59 Haiti is tomorrow in UTC, still today for Winala.
        self.assertTrue(same_haiti_day(datetime(2026, 12, 19, 4, 59, tzinfo=timezone.utc), now))
        # Midnight Haiti belongs to tomorrow, never borrowed.
        self.assertFalse(same_haiti_day(datetime(2026, 12, 19, 5, 0, tzinfo=timezone.utc), now))
        # Milan tomorrow noon Haiti: the exact leg Maxime refused.
        self.assertFalse(same_haiti_day(datetime(2026, 12, 19, 17, 0, tzinfo=timezone.utc), now))
        # Already started today: out too.
        self.assertFalse(same_haiti_day(datetime(2026, 12, 18, 14, 0, tzinfo=timezone.utc), now))
