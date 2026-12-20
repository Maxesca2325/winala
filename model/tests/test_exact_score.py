import unittest

from winala_model.app_analyses import analysis_payload
from winala_model.markets import BIG_MATCH_TEAMS, is_big_match, model_output
from winala_model.team_matching import ALIASES, LEGACY_ALIASES


def mk():
    return {"home": .45, "draw": .28, "away": .27, "btts": .5,
            "over15": .75, "over25": .5, "over35": .28,
            "top_scores": [{"score": "2-1", "probability": .11},
                           {"score": "1-1", "probability": .10},
                           {"score": "2-0", "probability": .09},
                           {"score": "3-1", "probability": .07},
                           {"score": "1-0", "probability": .07}],
            "exp_home": 1.4, "exp_away": 1.1}


def match(league, home, away, winala_home, winala_away):
    return {"paryaj_event_id": 1, "display_id": 1, "odds_read_at": None,
            "kickoff_utc": "2026-12-21T20:00:00+00:00",
            "winala_league_id": league, "home_team": home, "away_team": away,
            "winala_home": winala_home, "winala_away": winala_away,
            "selections": []}


class ExactScore(unittest.TestCase):
    def test_fourteen_teams_four_leagues_monaco_out(self):
        self.assertEqual(set(BIG_MATCH_TEAMS), {"liga", "pl", "seriea", "l1"})
        self.assertEqual(sum(len(v) for v in BIG_MATCH_TEAMS.values()), 14)
        self.assertIn("Marseille", BIG_MATCH_TEAMS["l1"])
        self.assertFalse(any("Monaco" in t for v in BIG_MATCH_TEAMS.values() for t in v))

    def test_names_are_the_verified_canonical_ones(self):
        # Every big team is a canonical target of a verified alias table,
        # never a spelling invented for this rule.
        for league, teams in BIG_MATCH_TEAMS.items():
            known = (set(ALIASES.get(league, {}).values())
                     | set(LEGACY_ALIASES.get(league, {}).values()))
            self.assertTrue(teams <= known, (league, teams - known))

    def test_big_match_needs_the_league_and_a_team(self):
        self.assertTrue(is_big_match("liga", "Barcelona", "Sociedad"))
        self.assertTrue(is_big_match("pl", "Fulham", "Man United"))
        self.assertTrue(is_big_match("l1", "Marseille", "Monaco"))
        self.assertFalse(is_big_match("l1", "Monaco", "Lyon"))
        self.assertFalse(is_big_match("liga", "Sociedad", "Betis"))
        # A big name in the wrong league, or a Paryaj spelling, never counts.
        self.assertFalse(is_big_match("bundesliga", "Bayern Munich", "Dortmund"))
        self.assertFalse(is_big_match("liga", "FC Barcelone", "Sociedad"))
        self.assertFalse(is_big_match("liga", None, None))
        self.assertFalse(is_big_match(None, "Barcelona", "Sociedad"))

    def test_no_threshold_big_match_keeps_three_true_scores(self):
        # 11% was refused by the old 18% rule: now shown as it is, 3 scores,
        # and correct_score is the one honest tracker pick.
        out = model_output("m", "A", "B", mk(), None, exact_score=True)
        self.assertEqual(out["markets"]["correct_score"],
                         {"prediction": "2-1", "confidence": .11})
        self.assertEqual([t["score"] for t in out["markets"]["top_scores"]],
                         ["2-1", "1-1", "2-0"])

    def test_elsewhere_no_exact_score_at_all(self):
        out = model_output("m", "A", "B", mk(), None)
        self.assertNotIn("correct_score", out["markets"])
        self.assertNotIn("top_scores", out["markets"])

    def test_payload_uses_canonical_names_and_arguments_follow(self):
        big = analysis_payload(
            match("liga", "FC Barcelone", "Real Sociedad", "Barcelona", "Sociedad"), mk())
        self.assertEqual(len(big["output"]["markets"]["top_scores"]), 3)
        self.assertIn("Score le plus probable : 2-1 (11 %)",
                      big["output"]["key_arguments"][2])
        small = analysis_payload(
            match("seriea", "Venezia", "AC Monza", "Venezia", "Monza"), mk())
        self.assertNotIn("correct_score", small["output"]["markets"])
        self.assertNotIn("top_scores", small["output"]["markets"])
        self.assertFalse(any("score exact" in a.lower() or "score le plus" in a.lower()
                             for a in small["output"]["key_arguments"]))
        self.assertEqual(len(small["output"]["key_arguments"]), 3)


if __name__ == "__main__":
    unittest.main()
