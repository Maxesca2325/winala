import os
import unittest
from datetime import datetime, timezone
from unittest import mock

from winala_model.freemodel_observation import (
    MAX_CALLS_PER_DAY, choose_model, collect, news_text, parse_signal)

NOW = datetime(2026, 12, 29, 21, 0, tzinfo=timezone.utc)


def event(event_id="401879191", date="2026-12-30T19:30Z"):
    return {"id": event_id, "date": date,
            "status": {"type": {"completed": False, "state": "pre"}},
            "competitions": [{"competitors": [
                {"homeAway": "home",
                 "team": {"displayName": "Lecce"}},
                {"homeAway": "away",
                 "team": {"displayName": "Internazionale"}}]}]}


def summary_with_news():
    return {"news": {"articles": [
        {"headline": "Lecce without captain",
         "description": "Lecce captain Baschirotto is injured and "
                        "will miss the match against Inter, the club "
                        "confirmed on Tuesday morning."},
        {"headline": "Inter doubt",
         "description": "Lautaro Martinez is doubtful with a knock "
                        "and will be assessed before kickoff."}]}}


class FakeResponse:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        pass

    def json(self):
        return self.payload


class FakeSession:
    """ESPN scoreboard/summary plus FreeModel /models and chat."""

    def __init__(self, events=None, summary=None, answer=None):
        self.events = events if events is not None else [event()]
        self.summary = summary if summary is not None \
            else summary_with_news()
        self.answer = answer or (
            '{"home_absences": ["Baschirotto"], "away_absences": [], '
            '"home_doubtful": [], '
            '"away_doubtful": ["Lautaro Martinez"], '
            '"key_context": "Capitaine de Lecce absent.", '
            '"confidence": "medium", "probability": 0.99}')
        self.chat_calls = 0
        self.models_calls = 0
        self.last_chat = None

    def get(self, url, timeout=None, headers=None):
        if url.endswith("/models"):
            self.models_calls += 1
            return FakeResponse({"data": [
                {"id": "some-other-model"},
                {"id": "deepseek-v4.1-flash-1017"}]})
        if "/summary" in url:
            return FakeResponse(self.summary)
        if "ita.1/scoreboard" in url and "20261230" in url:
            return FakeResponse({"events": self.events})
        return FakeResponse({"events": []})

    def post(self, url, timeout=None, headers=None, json=None):
        self.chat_calls += 1
        self.last_chat = (url, headers, json)
        return FakeResponse({
            "choices": [{"message": {"content": self.answer}}],
            "usage": {"prompt_tokens": 300, "completion_tokens": 80,
                      "total_tokens": 380}})


class FakeDb:
    def __init__(self, existing=()):
        self.rows = [{"espn_event_id": e,
                      "observed_day": "2026-12-29"} for e in existing]
        self.writes = []

    def get_service(self, path, params=None):
        return list(self.rows)

    def write_service(self, method, path, body, prefer=None):
        self.writes.append((method, path, body, prefer))
        self.rows.append({"espn_event_id": body["espn_event_id"],
                          "observed_day": body["observed_day"]})


class Pure(unittest.TestCase):
    def test_choose_model_prefers_documented_free(self):
        self.assertEqual(
            choose_model(["x", "deepseek-v4.1-flash-1017"]),
            "deepseek-v4.1-flash-1017")
        self.assertEqual(choose_model(["big", "tiny-flash"]),
                         "tiny-flash")
        self.assertIsNone(choose_model([]))

    def test_parse_signal_drops_probability_and_junk(self):
        signal = parse_signal(
            '```json\n{"home_absences": ["A"], "confidence": "high",'
            ' "probability": 0.9, "pick": "1"}\n```')
        self.assertEqual(signal["home_absences"], ["A"])
        self.assertEqual(signal["confidence"], "high")
        self.assertNotIn("probability", signal)
        self.assertNotIn("pick", signal)
        self.assertIsNone(parse_signal("no json here"))
        self.assertIsNone(parse_signal(""))

    def test_news_text_caps_and_headlines(self):
        headlines, text = news_text(summary_with_news())
        self.assertEqual(len(headlines), 2)
        self.assertIn("Baschirotto", text)
        self.assertEqual(news_text({}), ([], ""))


class Collect(unittest.TestCase):
    def run_collect(self, db, session, **kw):
        with mock.patch.dict(os.environ,
                             {"FREEMODEL_API": "fm_test_only"}):
            return collect(db, now=NOW, session=session, **kw)

    def test_collect_seals_signal_then_rerun_idempotent(self):
        db, session = FakeDb(), FakeSession()
        stats = self.run_collect(db, session)
        self.assertEqual((stats["called"], stats["stored"]), (1, 1))
        body = db.writes[0][2]
        self.assertEqual(body["model"], "deepseek-v4.1-flash-1017")
        self.assertEqual(body["signal"]["home_absences"],
                         ["Baschirotto"])
        self.assertEqual(body["away_team_winala"], "Inter")
        self.assertEqual(body["usage"]["total_tokens"], 380)
        self.assertNotIn("probability", str(body["signal"]))
        # The key travels in the header only, never in the payload.
        url, headers, payload = session.last_chat
        self.assertTrue(url.startswith("https://freemodel.in/v1/"))
        self.assertIn("Bearer fm_test_only",
                      headers["Authorization"])
        self.assertNotIn("fm_test_only", str(payload))
        again = self.run_collect(db, session)
        self.assertEqual((again["called"], again["already"]), (0, 1))
        self.assertEqual(session.chat_calls, 1)

    def test_no_news_never_calls_model(self):
        db = FakeDb()
        session = FakeSession(summary={"news": {"articles": []}})
        stats = self.run_collect(db, session)
        self.assertEqual((stats["called"], stats["stored"]), (0, 0))
        self.assertEqual(session.chat_calls, 0)

    def test_missing_key_never_calls_never_raises(self):
        session = FakeSession()
        with mock.patch.dict(os.environ, {}, clear=True):
            stats = collect(FakeDb(), now=NOW, session=session)
        self.assertEqual(stats["called"], 0)
        self.assertEqual(session.chat_calls, 0)

    def test_daily_cap_protects_tokens(self):
        db = FakeDb(existing=[f"e{i}" for i in
                              range(MAX_CALLS_PER_DAY)])
        session = FakeSession()
        stats = self.run_collect(db, session)
        self.assertEqual(stats["called"], 0)
        self.assertEqual(session.chat_calls, 0)
        self.assertEqual(session.models_calls, 0)

    def test_missing_table_never_raises(self):
        class BrokenDb:
            def get_service(self, path, params=None):
                raise RuntimeError("404 relation does not exist")
        stats = self.run_collect(BrokenDb(), FakeSession())
        self.assertEqual(stats["stored"], 0)

    def test_dry_run_spends_no_tokens(self):
        session = FakeSession()
        with mock.patch.dict(os.environ, {}, clear=True):
            stats = collect(FakeDb(), now=NOW, session=session,
                            dry_run=True)
        self.assertEqual(stats["stored"], 1)
        self.assertEqual(session.chat_calls, 0)




class NearestFirst(unittest.TestCase):
    def test_capped_calls_go_to_nearest_kickoff(self):
        import winala_model.freemodel_observation as fm
        far = event("far", "2027-01-01T19:30Z")
        near = event("near", "2026-12-30T19:30Z")
        # Scoreboard returns far first; sorting must still call near.
        session = FakeSession(events=[far, near])
        db = FakeDb()
        with mock.patch.object(fm, "MAX_CALLS_PER_RUN", 1):
            with mock.patch.dict(os.environ,
                                 {"FREEMODEL_API": "fm_test_only"}):
                stats = collect(db, now=NOW, session=session)
        self.assertEqual(stats["called"], 1)
        self.assertEqual(db.writes[0][2]["espn_event_id"], "near")

if __name__ == "__main__":
    unittest.main()
