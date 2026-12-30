"""Dixon + IA bounded adjustment active now (Maxime, 2026-12-29)."""
import unittest

from winala_model.ia_adjustment import (MAX_SHIFT, adjusted_matrix,
                                        load_signals, measurement,
                                        diagnostics_for_signal, factors_for_signal,
                                        shift_for_signal,
                                        signal_for_match)
from winala_model.markets import markets_from_matrix


def sig(conf="high", ha=(), aa=(), hd=(), ad=()):
    return {"confidence": conf, "home_absences": list(ha),
            "away_absences": list(aa), "home_doubtful": list(hd),
            "away_doubtful": list(ad), "key_context": ""}


class ShiftTest(unittest.TestCase):
    def test_no_signal_dixon_pure_low_confidence_serves_small(self):
        self.assertEqual(shift_for_signal(None), 0.0)
        self.assertEqual(shift_for_signal(sig("high")), 0.0)
        # Beta threshold lowered (Maxime 2026-12-29): low serves 0.5 pt
        self.assertAlmostEqual(shift_for_signal(sig("low", aa=["X", "Y"])), 0.01)
        self.assertAlmostEqual(shift_for_signal(sig("low", aa=["X"])), 0.005)
        self.assertAlmostEqual(shift_for_signal(sig("medium", aa=["X"])), 0.01)
        self.assertAlmostEqual(shift_for_signal(sig("high", aa=["X"])), 0.015)

    def test_absence_factor_capped_at_three(self):
        self.assertAlmostEqual(shift_for_signal(sig(ha=["X"])), -0.015)
        self.assertAlmostEqual(
            shift_for_signal(sig(aa=["A", "B", "C", "D"])), 0.03)
        self.assertAlmostEqual(
            shift_for_signal(sig(ha=["A", "B"], aa=["C"])), -0.015)
        self.assertAlmostEqual(shift_for_signal(sig(ad=["X", "Y"])), 0.015)

    def test_factual_factors_always_count_and_diagnostics(self):
        s = sig("low")
        s.update({"away_fatigue": True, "home_must_win": True})
        f = factors_for_signal(s)
        self.assertAlmostEqual(f["fatigue_travel"], 0.01)
        self.assertAlmostEqual(f["stakes"], 0.005)
        self.assertEqual(diagnostics_for_signal(s), [])
        empty = sig("low")
        reasons = diagnostics_for_signal(empty)
        self.assertIn("aucune_absence_nette", reasons)
        self.assertIn("meteo_absente", reasons)
        self.assertIn("arbitre_absent", reasons)
        self.assertEqual(diagnostics_for_signal(None), ["signal_absent"])


    def test_beta_factors_weather_fatigue_stakes_total_cap_five(self):
        s = sig(aa=["A", "B", "C"])
        s.update({"weather": {"wind_kmh": 55, "precip_mm": 0, "temp_c": 10},
                  "away_fatigue": True, "away_long_travel": True,
                  "home_must_win": True})
        f = factors_for_signal(s)
        self.assertAlmostEqual(f["absences"], 0.03)
        self.assertAlmostEqual(f["weather"], 0.01)
        self.assertAlmostEqual(f["fatigue_travel"], 0.015)
        self.assertAlmostEqual(f["stakes"], 0.005)
        self.assertAlmostEqual(shift_for_signal(s), MAX_SHIFT)
        self.assertEqual(MAX_SHIFT, 0.05)

    def test_weather_counts_even_low_confidence_missing_is_zero(self):
        s = sig("low", aa=["A"])
        s["weather"] = {"wind_kmh": 10, "precip_mm": 8, "temp_c": 12}
        self.assertAlmostEqual(shift_for_signal(s), 0.015)  # weather 1 + low absence 0.5
        s["weather"] = None
        self.assertAlmostEqual(shift_for_signal(s), 0.005)  # low absence still serves


class MatrixTest(unittest.TestCase):
    def test_shift_moves_home_probability_within_cap(self):
        mat, pure = adjusted_matrix(1.6, 1.1, -0.05, None, None, 0.0, 0.02)
        diff = markets_from_matrix(mat)["home"] - markets_from_matrix(pure)["home"]
        self.assertGreater(diff, 0.015)
        self.assertLessEqual(diff, MAX_SHIFT + 0.0005)

    def test_negative_shift_and_zero_is_pure(self):
        mat, pure = adjusted_matrix(1.6, 1.1, -0.05, None, None, 0.0, -0.02)
        diff = markets_from_matrix(mat)["home"] - markets_from_matrix(pure)["home"]
        self.assertLess(diff, -0.015)
        self.assertGreaterEqual(diff, -MAX_SHIFT - 0.0005)
        same, pure2 = adjusted_matrix(1.6, 1.1, -0.05, None, None, 0.0, 0.0)
        self.assertAlmostEqual(markets_from_matrix(same)["home"],
                               markets_from_matrix(pure2)["home"])


class MatchingTest(unittest.TestCase):
    def test_signal_matches_league_day_and_both_teams(self):
        match = {"winala_league_id": "pl", "kickoff_utc": "2026-12-30T20:00:00+00:00",
                 "winala_home": "Arsenal", "winala_away": "Chelsea",
                 "home_team": "Arsenal FC", "away_team": "Chelsea FC"}
        rows = [{"league": "pl", "kickoff_utc": "2026-12-30T20:00:00Z",
                 "home_team_winala": "Arsenal", "away_team_winala": "Chelsea",
                 "home_team_espn": "Arsenal", "away_team_espn": "Chelsea",
                 "signal": sig(aa=["Palmer"]), "model": "m"}]
        self.assertIs(signal_for_match(match, rows), rows[0])
        rows[0]["league"] = "liga"
        self.assertIsNone(signal_for_match(match, rows))

    def test_load_signals_failsafe_and_measurement(self):
        class Broken:
            def get_service(self, *a, **k):
                raise RuntimeError("table absente")
        self.assertEqual(load_signals(Broken()), [])
        row = {"signal": sig(aa=["Palmer"]), "model": "deepseek"}
        pure = {"home": 0.5, "draw": 0.27, "away": 0.23}
        adj = {"home": 0.51, "draw": 0.265, "away": 0.225}
        m = measurement(row, 0.01, pure, adj)
        self.assertTrue(m["active"])
        self.assertEqual(m["dixon_pure_1x2"]["home"], 0.5)
        self.assertEqual(m["adjusted_1x2"]["home"], 0.51)
        self.assertEqual(m["away_absences"], ["Palmer"])


if __name__ == "__main__":
    unittest.main()
