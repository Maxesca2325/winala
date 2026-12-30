import unittest
from winala_model import referee
from winala_model.ia_adjustment import factors_for_signal, shift_for_signal

APPTS = [{"home": "Arsenal", "away": "Chelsea", "referee": "M Oliver",
          "date": "2027-01-03"},
         {"home": "Liverpool", "away": "Everton", "referee": "Invented",
          "date": "2027-01-04"}]


class RefereeTest(unittest.TestCase):
    def test_parse_strict(self):
        txt = '{"appointments":[{"home":"Arsenal","away":"Chelsea",' \
              '"referee":"M Oliver","date":"2027-01-03"},' \
              '{"home":"X","away":"Y","referee":"","date":"bad"}]}'
        self.assertEqual(len(referee.parse_appointments(txt)), 1)
        self.assertEqual(referee.parse_appointments("nope"), [])

    def test_validate_both_teams_same_day(self):
        ref = referee.validate(APPTS, "pl", "Arsenal FC", "Chelsea FC",
                               "2027-01-03")
        self.assertEqual(ref["name"], "M Oliver")
        self.assertIsNone(referee.validate(APPTS, "pl", "Arsenal",
                                           "Chelsea", "2027-01-04"))
        self.assertIsNone(referee.validate(APPTS, "pl", "Arsenal",
                                           "Everton", "2027-01-03"))

    def test_factor_extreme_only_bounded(self):
        sig = {"confidence": "low", "referee": {"name": "M Oliver",
               "history": {"extreme": True, "direction": 1,
                           "matches": 12}}}
        self.assertEqual(factors_for_signal(sig)["referee"], 0.005)
        sig["referee"]["history"] = {"extreme": False, "matches": 3}
        self.assertEqual(factors_for_signal(sig)["referee"], 0.0)
        self.assertEqual(factors_for_signal({"confidence": "high"})
                         ["referee"], 0.0)

    def test_total_cap_still_5(self):
        sig = {"confidence": "high",
               "home_absences": [], "away_absences": ["a", "b", "c", "d"],
               "home_doubtful": [], "away_doubtful": [],
               "away_fatigue": True, "away_long_travel": True,
               "home_must_win": True,
               "weather": {"wind_kmh": 60},
               "referee": {"history": {"extreme": True, "direction": 1}}}
        self.assertLessEqual(shift_for_signal(sig), 0.05)

    def test_non_phase1_absent(self):
        self.assertIsNone(referee.referee_for_match(
            None, "k", "m", "liga", "A", "B", "2027-01-03", {}))


if __name__ == "__main__":
    unittest.main()
