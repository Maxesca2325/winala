import unittest
from datetime import date, datetime, timezone

from winala_model.daily_tickets import legs_all_on_day, ticket_days
from winala_model.tickets import on_haiti_day


class TicketDays(unittest.TestCase):
    def test_morning_only_today(self):
        # 14:00 UTC = 09:00 Haiti
        self.assertEqual(ticket_days(datetime(2026,12,19,14,0,tzinfo=timezone.utc)), ["2026-12-19"])

    def test_evening_also_tomorrow(self):
        # 02:17 UTC next day = 21:17 Haiti previous evening
        self.assertEqual(ticket_days(datetime(2026,12,20,2,17,tzinfo=timezone.utc)),
                         ["2026-12-19", "2026-12-20"])

    def test_tomorrow_legs_only(self):
        now = datetime(2026,12,20,2,17,tzinfo=timezone.utc)  # 19 Dec 21:17 Haiti
        tomorrow = date(2026,12,20)
        self.assertTrue(on_haiti_day(datetime(2026,12,20,14,0,tzinfo=timezone.utc), now, tomorrow))
        self.assertFalse(on_haiti_day(datetime(2026,12,20,4,0,tzinfo=timezone.utc), now, tomorrow))  # 19 Dec 23:00 Haiti
        self.assertFalse(on_haiti_day(datetime(2026,12,21,14,0,tzinfo=timezone.utc), now, tomorrow))
        leg = {"kickoff_utc": "2026-12-20T14:00:00+00:00"}
        self.assertTrue(legs_all_on_day([leg], "2026-12-20"))
        self.assertFalse(legs_all_on_day([leg], "2026-12-19"))


if __name__ == "__main__":
    unittest.main()
