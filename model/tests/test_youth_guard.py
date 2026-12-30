import unittest

from winala_model.youth_guard import youth_reason


class YouthGuardTest(unittest.TestCase):
    def test_rejects_youth_and_reserve(self):
        for name in ["Arsenal U18", "France U-21", "Real Madrid U19",
                     "Primavera 1", "Youth League", "Équipe Réserve",
                     "Ajax Reserves", "Moins de 18 ans", "Under 17"]:
            self.assertIsNotNone(youth_reason(name), name)

    def test_keeps_senior_and_spanish_b_teams(self):
        # Maxime 2026-12-29: Spanish B teams stay, Serie B is senior.
        for name in ["Real Sociedad B", "Celta Vigo B", "Serie B",
                     "Benfica Lisbonne", "Everton FC", "LaLiga 2"]:
            self.assertIsNone(youth_reason(name), name)


if __name__ == "__main__":
    unittest.main()
