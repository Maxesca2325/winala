"""Unit tests for the read-only Paryaj Lakay reader, on real samples saved
2026-12-17 (category tree subset + one full event detail). No network."""
import json
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
from winala_model import paryaj  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"


class TestResolveLeagues(unittest.TestCase):
    def setUp(self):
        self.categories = json.loads(
            (FIXTURES / "paryaj_categories.json").read_text(encoding="utf-8"))

    def test_covered_leagues_found_by_country_and_exact_name(self):
        found, missing = paryaj.resolve_leagues(self.categories)
        ids = {lg.winala_id for lg in found.values()}
        self.assertTrue({"pl", "bundesliga", "bundesliga2", "seriea", "serieb",
                         "liga", "liga2", "l1", "liga-pt", "super-lig",
                         "super-league-gr"} <= ids)
        # Ligue 2 was on winter break the day the sample was saved:
        # absent must be reported, never guessed.
        self.assertEqual(missing, ["l2"])

    def test_coverage_lot1_exact_category_ids(self):
        # Live 2026-12-17: Championship (England, not Scotland's),
        # Premiership leaf under D1 Écosse, Eredivisie, D1 Belgique.
        found, missing = paryaj.resolve_leagues(self.categories)
        by_id = {lg.winala_id: cid for cid, lg in found.items()}
        self.assertEqual({k: by_id[k] for k in
                          ("championship", "scotland", "eredivisie", "jupiler")},
                         {"championship": 24145, "scotland": 76896,
                          "eredivisie": 24166, "jupiler": 25667})
        self.assertNotIn(23817, found)  # Scottish Championship: not this lot
        self.assertNotIn(24149, found)  # D1 Écosse parent: no event carries it
        self.assertEqual(missing, ["l2"])

    def test_premier_league_category_id(self):
        found, _ = paryaj.resolve_leagues(self.categories)
        pl = [cid for cid, lg in found.items() if lg.winala_id == "pl"]
        self.assertEqual(pl, [24175])


class TestNormaliseMarkets(unittest.TestCase):
    def setUp(self):
        self.event = json.loads(
            (FIXTURES / "paryaj_event_detail.json").read_text(encoding="utf-8"))
        self.selections = paryaj.normalise_markets(self.event)
        self.by_key = {s["key"]: s for s in self.selections}

    def test_four_winala_markets_only(self):
        self.assertEqual({s["bet_type_id"] for s in self.selections},
                         {10001, 10008, 10003, 10010})
        for key in ("1x2:1", "1x2:x", "1x2:2", "dc:1x", "dc:12", "dc:x2",
                    "btts:yes", "btts:no", "goals:over_2.5", "goals:under_2.5"):
            self.assertIn(key, self.by_key)

    def test_ids_and_odds_kept_verbatim(self):
        self.assertEqual(self.by_key["btts:yes"]["selection_id"], 13109048116)
        self.assertEqual(self.by_key["btts:yes"]["odds"], 1.4)
        self.assertEqual(self.by_key["goals:over_2.5"]["line"], 2.5)
        self.assertTrue(all(s["odds"] > 1.0 for s in self.selections))

    def test_inactive_or_unpriced_selections_dropped(self):
        event = json.loads(json.dumps(self.event))
        for market in event["eventBetTypes"]:
            if market["betTypeId"] == 10001:
                market["eventBetTypeItems"][0]["bettingAllowed"] = False
                market["eventBetTypeItems"][1]["odds"] = 1.0
        keys = {s["key"] for s in paryaj.normalise_markets(event)}
        self.assertNotIn("1x2:1", keys)
        self.assertNotIn("1x2:x", keys)
        self.assertIn("1x2:2", keys)

    def test_normalise_event_keeps_raw_names_and_timestamp(self):
        league = paryaj.LeagueMap("pl", "Angleterre", ("Premier League",))
        read_at = datetime(2026, 12, 17, tzinfo=timezone.utc)
        m = paryaj.normalise_event(self.event, league, read_at)
        self.assertEqual(m["paryaj_event_id"], 97371727)
        self.assertEqual(m["home_team"], "Sporting FC")
        self.assertEqual(m["kickoff_utc"], "2026-12-18T01:00:00+00:00")
        self.assertEqual(m["odds_read_at"], read_at.isoformat())


if __name__ == "__main__":
    unittest.main()
