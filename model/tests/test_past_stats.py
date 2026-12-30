"""Past-match domination factor (Maxime, 2026-12-30): backtest
winners only, capped 2 pts, fail-safe 0."""
import unittest

import pandas as pd

from winala_model.past_stats import DOMINATION_CAP, domination_shift

NOW = pd.Timestamp("2026-12-30", tz="UTC")


def hist(home_shots=20, away_shots=5, n=6):
    rows = []
    for i in range(n):
        rows.append(dict(kickoff=pd.Timestamp(f"2026-12-{10+i}", tz="UTC"),
                         HomeTeam="Strong", AwayTeam="Weak",
                         HS=home_shots, AS=away_shots, HST=8, AST=1,
                         HC=9, AC=2))
        rows.append(dict(kickoff=pd.Timestamp(f"2026-12-{10+i}", tz="UTC"),
                         HomeTeam="Other", AwayTeam="Strong",
                         HS=4, AS=home_shots, HST=1, AST=8, HC=2, AC=9))
        rows.append(dict(kickoff=pd.Timestamp(f"2026-12-{10+i}", tz="UTC"),
                         HomeTeam="Weak", AwayTeam="Other",
                         HS=away_shots, AS=18, HST=1, AST=7, HC=2, AC=8))
    return pd.DataFrame(rows)


class PastStatsTest(unittest.TestCase):
    def test_dominant_home_positive_capped(self):
        s = domination_shift(hist(), "Strong", "Weak", NOW)
        assert 0 < s <= DOMINATION_CAP


    def test_reverse_negative(self):
        s = domination_shift(hist(), "Weak", "Strong", NOW)
        assert -DOMINATION_CAP <= s < 0


    def test_missing_team_zero(self):
        assert domination_shift(hist(), "Unknown", "Weak", NOW) == 0.0


    def test_too_few_matches_zero(self):
        assert domination_shift(hist(n=1), "Strong", "Weak", NOW) == 0.0


    def test_missing_columns_zero(self):
        h = hist().drop(columns=["HS", "AS"])
        assert domination_shift(h, "Strong", "Weak", NOW) == 0.0


    def test_future_matches_ignored(self):
        h = hist()
        future = pd.DataFrame([dict(
            kickoff=pd.Timestamp("2027-01-05", tz="UTC"), HomeTeam="Weak",
            AwayTeam="Strong", HS=30, AS=1, HST=15, AST=0, HC=15, AC=0)] * 6)
        h2 = pd.concat([h, future], ignore_index=True)
        assert domination_shift(h2, "Strong", "Weak", NOW) == \
            domination_shift(h, "Strong", "Weak", NOW)
