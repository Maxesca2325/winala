import unittest

from winala_model.markets import EXACT_SCORE_MIN, model_output


def mk(top_p):
    return {"home": .45, "draw": .28, "away": .27, "btts": .5,
            "over15": .75, "over25": .5, "over35": .28,
            "top_scores": [{"score": "1-1", "probability": top_p},
                           {"score": "2-1", "probability": .10}],
            "exp_home": 1.4, "exp_away": 1.1}


class ExactScore(unittest.TestCase):
    def test_noise_score_is_not_a_pick(self):
        # 13% is the backtest mean: no correct_score key, so the tracker
        # ingest records no exact-score row for this match.
        out = model_output("m", "A", "B", mk(.13), None)
        self.assertNotIn("correct_score", out["markets"])

    def test_confident_score_is_kept(self):
        out = model_output("m", "A", "B", mk(.19), None)
        self.assertEqual(out["markets"]["correct_score"]["confidence"], .19)

    def test_threshold_is_18_percent(self):
        self.assertEqual(EXACT_SCORE_MIN, 0.18)
        self.assertIn("correct_score", model_output("m", "A", "B", mk(.18), None)["markets"])


if __name__ == "__main__":
    unittest.main()
