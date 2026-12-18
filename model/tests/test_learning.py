import unittest
from datetime import datetime, timedelta, timezone

from winala_model import learning as L

NOW = datetime(2026, 12, 17, tzinfo=timezone.utc)


class TestLearning(unittest.TestCase):
    def test_params_are_always_clamped(self):
        p = L.clean_params({"blend": 0.99, "xi": 1.0,
                            "shifts": {m: 5 for m in L.MARKETS},
                            "leagues": {"pl": {"btts": -9, "junk": 1}}})
        self.assertEqual(p["blend"], 0.85)
        self.assertEqual(p["xi"], 0.0040)
        self.assertTrue(all(v == 0.15 for v in p["shifts"].values()))
        self.assertEqual(p["leagues"], {"pl": {"btts": -0.08}})
        self.assertEqual(L.clean_params({"broken": 1}), L.DEFAULT_PARAMS)
        self.assertEqual(L.clean_params(None), L.DEFAULT_PARAMS)

    def test_apply_params_bounded_and_monotone(self):
        mk = {"home": .5, "draw": .25, "away": .25, "over15": .70,
              "over25": .69, "over35": .68, "btts": .55}
        p = {"blend": .7, "xi": .0019,
             "shifts": {"over15": -.15, "over25": .15, "over35": .15, "btts": .1},
             "leagues": {}}
        out = L.apply_params(mk, "pl", p)
        self.assertGreaterEqual(out["over15"], out["over25"])
        self.assertGreaterEqual(out["over25"], out["over35"])
        self.assertEqual(out["home"], .5)  # 1X2 handled by the blend, not shifts
        self.assertLess(abs(out["btts"] - .55), .04)  # a few points at most
        self.assertEqual(L.apply_params(mk, "pl", None)["btts"], .55)

    def test_acceptance_requires_a_real_holdout_gain(self):
        self.assertTrue(L.accepted(1.0000, 0.9990, 0.0005))
        self.assertFalse(L.accepted(1.0000, 0.9998, 0.0005))  # noise, refused
        self.assertFalse(L.accepted(1.0000, 1.0010, 0.0005))

    def test_tracker_is_monitoring_only(self):
        rows = [{"market": "1X2", "result": "WIN", "probability": .6},
                {"market": "1X2", "result": "LOSS", "probability": .5},
                {"market": "1X2", "result": None, "probability": .9}]
        self.assertEqual(L.tracker_report(rows),
                         {"1X2": {"n": 2, "predicted": .55, "observed": .5}})

    def test_small_holdout_learns_nothing(self):
        original = L.walk_forward_records
        L.walk_forward_records = lambda now, xi, leagues=None: [
            {"league": "pl", "kickoff": now - timedelta(days=1), "lam": 1.4,
             "mu": 1.1, "rho": -.07, "m1": [.45, .28, .27], "over": .5,
             "y": 0, "over15": 1, "over25": 1, "over35": 0, "btts": 1}]
        try:
            r = L.learn(NOW, L.DEFAULT_PARAMS)
        finally:
            L.walk_forward_records = original
        self.assertFalse(r["changed"])
        self.assertEqual(r["params"], L.DEFAULT_PARAMS)

    def test_pipeline_never_breaks_on_learning_failure(self):
        class BrokenDB:
            def get_service(self, *a, **k):
                raise RuntimeError("table missing")
        self.assertEqual(L.load_or_learn(BrokenDB(), NOW), L.DEFAULT_PARAMS)

        class ExplodingDB:
            def get_service(self, *a, **k):
                return []  # due to learn, then learn() will be made to fail
            def rpc_public(self, *a, **k):
                return []
        original = L.learn
        L.learn = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("boom"))
        try:
            self.assertEqual(L.load_or_learn(ExplodingDB(), NOW), L.DEFAULT_PARAMS)
        finally:
            L.learn = original

    def test_weekly_cadence(self):
        class DB:
            def get_service(self, *a, **k):
                return [{"params": L.DEFAULT_PARAMS,
                         "learned_at": (NOW - timedelta(days=2)).isoformat()}]
        # Not due: returns stored params without learning (learn would explode).
        original = L.learn
        L.learn = lambda *a, **k: (_ for _ in ()).throw(AssertionError("learned too soon"))
        try:
            self.assertEqual(L.load_or_learn(DB(), NOW), L.DEFAULT_PARAMS)
        finally:
            L.learn = original


if __name__ == "__main__":
    unittest.main()
