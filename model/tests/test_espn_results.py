import unittest
from winala_model.espn_results import parse_events

def event(home, away, hs, as_, completed=True):
    return {"date": "2026-12-18T19:45Z",
            "status": {"type": {"completed": completed}},
            "competitions": [{"competitors": [
                {"homeAway": "home", "score": str(hs), "team": {"displayName": home}},
                {"homeAway": "away", "score": str(as_), "team": {"displayName": away}}]}]}

class Espn(unittest.TestCase):
    def test_finished_alias_and_unfinished_skipped(self):
        rows = parse_events("seriea", [event("Lecce", "Internazionale", 1, 5),
                                       event("Milan", "Como", 0, 0, completed=False),
                                       event("Lecce", "Unknown FC", 2, 0)],
                            {"Lecce", "Inter", "Milan", "Como"})
        self.assertEqual(len(rows), 1)
        self.assertEqual((rows[0]["home"], rows[0]["away"],
                          rows[0]["home_goals"], rows[0]["away_goals"]),
                         ("Lecce", "Inter", 1, 5))

if __name__ == "__main__":
    unittest.main()
