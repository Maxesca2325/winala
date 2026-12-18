import unittest
import urllib.parse
from datetime import datetime, timedelta, timezone
from unittest import mock

from winala_model import app_analyses
from winala_model.daily_tickets import (Supabase, find_score, leg_result,
                                        missing_targets, seal_payload,
                                        settle_ticket, ticket_result)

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


class SupabaseQueryEncoding(unittest.TestCase):
    def test_run2_recent_matches_query_is_encoded(self):
        """Run #2 (2026-12-17): publish() re-read pending matches with a
        raw '+00:00' in the URL; Supabase saw a space and answered 400
        invalid timestamp. Reproduce that exact call and prove the URL
        now round-trips."""
        now = datetime(2026, 12, 17, 23, 19, tzinfo=UTC)
        seen = {}

        class FakeDB:
            def get_public(self, path, params=None):
                seen["path"], seen["params"] = path, params
                return []

        with mock.patch.object(app_analyses, "analyse_matches",
                               return_value={"payloads": [], "rejected": [],
                                             "known": {}}):
            app_analyses.publish(FakeDB(), {"matches": []}, now, dry_run=True)
        self.assertEqual(seen["path"], "/rest/v1/matches")
        self.assertEqual(seen["params"]["kickoff_time"],
                         "lte.2026-12-17T21:19:00+00:00")
        url = Supabase._path(seen["path"], seen["params"])
        self.assertNotIn("+00:00", url)          # the raw fault is gone
        self.assertIn("%2B00%3A00", url)
        parsed = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        self.assertEqual(parsed["kickoff_time"], ["lte.2026-12-17T21:19:00+00:00"])
        self.assertEqual(parsed["select"],
                         ["id,league_id,home_team,away_team,kickoff_time,status"])
        self.assertEqual(parsed["limit"], ["1000"])
        # No date window, no prefix filter, oldest first: a backlog can
        # never fall out of the settlement read again.
        self.assertEqual(parsed["status"], ["eq.SCHEDULED"])
        self.assertEqual(parsed["order"], ["kickoff_time.asc"])

    def test_every_parameter_is_encoded(self):
        url = Supabase._path("/rest/v1/matches",
                             {"id": "eq.paryaj-1&status=eq.X Y", "select": "*"})
        parsed = urllib.parse.parse_qs(urllib.parse.urlsplit(url).query)
        self.assertEqual(parsed, {"id": ["eq.paryaj-1&status=eq.X Y"],
                                  "select": ["*"]})
        self.assertEqual(Supabase._path("/rest/v1/rpc/x"), "/rest/v1/rpc/x")


if __name__ == "__main__":
    unittest.main()


class LegsAllOnDay(unittest.TestCase):
    def test_guard_before_betcode(self):
        from winala_model.daily_tickets import legs_all_on_day
        today = leg(kickoff=datetime(2026, 12, 18, 19, 30, tzinfo=UTC))
        tomorrow = leg(kickoff=datetime(2026, 12, 19, 17, 0, tzinfo=UTC))
        self.assertTrue(legs_all_on_day([today], "2026-12-18"))
        self.assertFalse(legs_all_on_day([today, tomorrow], "2026-12-18"))
        self.assertFalse(legs_all_on_day([], "2026-12-18"))


class SettleOnlyHourly(unittest.TestCase):
    def test_settle_only_never_reads_paryaj_or_publishes(self):
        from winala_model import daily_tickets as dt
        fake_db = mock.Mock()
        fake_db.tickets.return_value = []
        with mock.patch.object(dt, "Supabase", return_value=fake_db), \
             mock.patch.object(app_analyses, "settle_open_matches",
                               return_value={"finished": [], "postponed": [],
                                             "waiting": []}) as settle, \
             mock.patch.object(app_analyses, "publish",
                               side_effect=AssertionError("publish en horaire")):
            self.assertEqual(dt.main(["--settle-only"]), 0)
        settle.assert_called_once()
        fake_db.rpc.assert_not_called()
