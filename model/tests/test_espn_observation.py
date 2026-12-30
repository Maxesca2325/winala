import unittest
from datetime import datetime, timezone

from winala_model.espn_observation import collect, parse_summary


def player(name, starter=True, jersey="9"):
    return {"starter": starter, "jersey": jersey,
            "athlete": {"id": "42", "displayName": name},
            "position": {"abbreviation": "F"}}


def event(home="Lecce", away="Internazionale", completed=True):
    return {"id": "401879190", "date": "2026-12-29T19:30Z",
            "status": {"type": {"completed": completed}},
            "competitions": [{"competitors": [
                {"homeAway": "home", "score": "1",
                 "team": {"displayName": home}},
                {"homeAway": "away", "score": "5",
                 "team": {"displayName": away}}]}]}


def summary(n_home=11, n_away=11):
    def roster(side, team, n):
        return {"homeAway": side, "formation": "4-3-3",
                "team": {"displayName": team},
                "roster": [player(f"{team} {i}") for i in range(n)]
                + [player(f"{team} sub", starter=False)]}
    return {"rosters": [roster("home", "Lecce", n_home),
                        roster("away", "Internazionale", n_away)]}


class Parse(unittest.TestCase):
    def test_row_starters_bench_alias_resolution(self):
        row = parse_summary("seriea", event(), summary(),
                            {"Lecce", "Inter"})
        self.assertEqual(row["espn_event_id"], "401879190")
        self.assertEqual(row["home_team_winala"], "Lecce")
        self.assertEqual(row["away_team_winala"], "Inter")
        self.assertEqual(len(row["home_starters"]), 11)
        self.assertEqual(len(row["away_bench"]), 1)
        self.assertEqual((row["home_goals"], row["away_goals"]), (1, 5))
        self.assertEqual(row["home_formation"], "4-3-3")

    def test_incomplete_lineup_refused_for_retry(self):
        self.assertIsNone(parse_summary("seriea", event(),
                                        summary(n_away=0), {"Lecce"}))
        self.assertIsNone(parse_summary("seriea", event(), {},
                                        {"Lecce"}))

    def test_unresolved_team_keeps_espn_name_only(self):
        row = parse_summary("seriea", event(away="Unknown FC"),
                            summary(), {"Lecce", "Inter"})
        self.assertEqual(row["away_team_espn"], "Unknown FC")
        self.assertIsNone(row["away_team_winala"])


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self.payload


class FakeSession:
    """Scoreboard with one finished match, summary with full lineups."""

    def __init__(self):
        self.summary_calls = 0

    def get(self, url, timeout=None, headers=None):
        if "/summary" in url:
            self.summary_calls += 1
            return FakeResponse(summary())
        if "ita.1/scoreboard" in url and "20261229" in url:
            return FakeResponse({"events": [event(),
                                            event(completed=False)]})
        return FakeResponse({"events": []})


class FakeDb:
    def __init__(self, existing=()):
        self.rows = [{"espn_event_id": e} for e in existing]
        self.writes = []

    def get_service(self, path, params=None):
        return list(self.rows)

    def write_service(self, method, path, body, prefer=None):
        self.writes.append((method, path, body, prefer))
        if body["espn_event_id"] not in {r["espn_event_id"]
                                         for r in self.rows}:
            self.rows.append({"espn_event_id": body["espn_event_id"]})


class Collect(unittest.TestCase):
    NOW = datetime(2026, 12, 29, 21, 0, tzinfo=timezone.utc)

    def test_collect_then_rerun_idempotent(self):
        db, session = FakeDb(), FakeSession()
        stats = collect(db, now=self.NOW, days=1, session=session,
                        known_by_league={"seriea": {"Lecce", "Inter"}})
        self.assertEqual((stats["finished"], stats["stored"],
                          stats["already"]), (1, 1, 0))
        self.assertEqual(len(db.writes), 1)
        self.assertEqual(db.writes[0][3],
                         "resolution=ignore-duplicates")
        again = collect(db, now=self.NOW, days=1, session=session,
                        known_by_league={"seriea": {"Lecce", "Inter"}})
        self.assertEqual((again["stored"], again["already"]), (0, 1))
        self.assertEqual(session.summary_calls, 1)  # no refetch stored

    def test_missing_table_never_raises(self):
        class BrokenDb:
            def get_service(self, path, params=None):
                raise RuntimeError("404 relation does not exist")
        stats = collect(BrokenDb(), now=self.NOW, days=1,
                        session=FakeSession())
        self.assertEqual(stats["stored"], 0)


if __name__ == "__main__":
    unittest.main()
