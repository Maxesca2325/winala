// Settlement rules, no network: the Python logic (app_analyses,
// daily_tickets, espn_results, team_matching) checked rule for rule.
// Run: node --test settle.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  aliasTargets, espnDays, findScore, legResult, londonToUtcMs, norm,
  parseArchiveCsv, parseEspnEvents, pickResult, resolveTeam,
  settleTicket, settlementPlan, ticketResult,
} from "./lib/settle.js";

const DAY = 86400000;
const T = Date.parse("2026-12-19T20:00:00Z");
const knownPl = new Set(["Arsenal", "Chelsea", "Man City", "Man United", "Nott'm Forest"]);

test("norm : accents, formes légales, ponctuation (team_matching.norm)", () => {
  assert.equal(norm("Atlético Madrid"), "atletico madrid");
  assert.equal(norm("FC Cologne"), "cologne");
  assert.equal(norm("Nott'm Forest"), "nott m forest");
  assert.equal(norm("St. Gilloise"), "st gilloise");
  assert.equal(norm(""), "");
});

test("resolveTeam : alias vérifié, exact normalisé, jamais fuzzy", () => {
  assert.deepEqual(resolveTeam("pl", "Manchester City FC", knownPl), ["Man City", "alias"]);
  assert.deepEqual(resolveTeam("pl", "Manchester United", knownPl), ["Man United", "alias"]); // legacy
  assert.deepEqual(resolveTeam("pl", "Arsenal", knownPl), ["Arsenal", "normalised-exact"]);
  assert.equal(resolveTeam("pl", "Manchster City", knownPl)[0], null); // typo: refused
  assert.equal(resolveTeam("pl", "Manchester", knownPl)[0], null); // ambiguous-ish: refused
  assert.equal(resolveTeam("pl", "Liverpool FC", knownPl)[0], null); // alias target not known
  assert.ok(aliasTargets("pl").has("Liverpool")); // ...but the run unions verified targets
});

test("pickResult : les 4 marchés du tracker", () => {
  assert.equal(pickResult("1X2", "Arsenal", "Arsenal", "Chelsea", 2, 1), "WIN");
  assert.equal(pickResult("1X2", "Nul", "Arsenal", "Chelsea", 1, 1), "WIN");
  assert.equal(pickResult("1X2", "Chelsea", "Arsenal", "Chelsea", 1, 1), "LOSS");
  assert.equal(pickResult("BTTS", "Oui", "A", "B", 1, 1), "WIN");
  assert.equal(pickResult("BTTS", "Non", "A", "B", 2, 0), "WIN");
  assert.equal(pickResult("Plus/Moins 2,5", "Over", "A", "B", 2, 1), "WIN");
  assert.equal(pickResult("Plus/Moins 2,5", "Under", "A", "B", 2, 1), "LOSS");
  assert.equal(pickResult("Score exact", "2-1", "A", "B", 2, 1), "WIN");
  assert.throws(() => pickResult("Corners", "x", "A", "B", 0, 0));
});

const espnEvent = (completed, home, away, hs, as, date = "2026-12-19T20:00Z") => ({
  date, status: { type: { completed } },
  competitions: [{ competitors: [
    { homeAway: "home", team: { displayName: home }, score: String(hs) },
    { homeAway: "away", team: { displayName: away }, score: String(as) },
  ] }],
});

test("ESPN : completed seulement, un match en cours ne règle JAMAIS", () => {
  const rows = parseEspnEvents("pl", [
    espnEvent(true, "Arsenal", "Chelsea", 2, 1),
    espnEvent(false, "Manchester City", "Arsenal", 5, 0), // live, huge score: ignored
    espnEvent(true, "Équipe Inconnue", "Chelsea", 1, 0), // unresolved: skipped
    espnEvent(true, "Arsenal", "Arsenal", 1, 0),
  ], knownPl);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].home, rows[0].away, rows[0].home_goals, rows[0].away_goals],
                   ["Arsenal", "Chelsea", 2, 1]);
});

test("ESPN : alias ESPN vérifié (Internazionale -> Inter)", () => {
  const rows = parseEspnEvents("seriea", [espnEvent(true, "Internazionale", "Roma", 1, 0)],
                               new Set(["Inter", "Roma"]));
  assert.equal(rows[0].home, "Inter");
});

test("espnDays : jours en attente +/-1, rien de vieux ni de futur", () => {
  assert.deepEqual(espnDays([T], T + 3 * 3600000), ["20261218", "20261219", "20261220"]);
  assert.deepEqual(espnDays([T - 30 * DAY, T + DAY], T), []);
});

test("findScore : exact, même ligue, tolérance 3 jours, premier hit (ESPN)", () => {
  const leg = { kickoff_ms: T, league: "pl", winala_home: "Arsenal", winala_away: "Chelsea" };
  const r = (ms, hg, lg = "pl", away = "Chelsea") =>
    ({ league: lg, home: "Arsenal", away, kickoff_ms: ms, home_goals: hg, away_goals: 1 });
  assert.deepEqual(findScore(leg, [r(T + 2 * DAY, 2)], T + 3 * DAY), [2, 1]); // rescheduled within tolerance
  assert.equal(findScore(leg, [r(T + 4 * DAY, 2)], T + 5 * DAY), null); // another fixture, refused
  assert.equal(findScore(leg, [r(T, 2, "championship")], T + DAY), null);
  assert.equal(findScore(leg, [r(T, 2, "pl", "Man City")], T + DAY), null);
  assert.deepEqual(findScore(leg, [r(T, 2), r(T, 9)], T + DAY), [2, 1]); // ESPN before archive
});

test("archive football-data : heure UK -> UTC, été et hiver", () => {
  assert.equal(new Date(londonToUtcMs(2026, 12, 19, 20, 0)).toISOString(), "2026-12-19T20:00:00.000Z");
  assert.equal(new Date(londonToUtcMs(2026, 8, 15, 15, 0)).toISOString(), "2026-08-15T14:00:00.000Z");
  const rows = parseArchiveCsv("pl",
    "Div,Date,Time,HomeTeam,AwayTeam,FTHG,FTAG\n" +
    "E0,19/12/2026,20:00,Arsenal,Chelsea,2,1\n" +
    "E0,20/12/2026,15:00,Man City,Arsenal,,\n"); // not played: no score row
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kickoff_ms, T);
});

const match = (id, kickoff, home = "Arsenal FC", away = "Chelsea FC") =>
  ({ id, league_id: "pl", home_team: home, away_team: away,
     kickoff_time: new Date(kickoff).toISOString(), status: "SCHEDULED" });
const scoreRow = { league: "pl", home: "Arsenal", away: "Chelsea",
                   kickoff_ms: T, home_goals: 2, away_goals: 1, completed: true };
const archiveRow = { ...scoreRow, completed: undefined }; // no final marker

test("plan : réglé dès 100 min si score final, jamais avant, jamais sans score", () => {
  const tracker = [{ match_id: "m1", market: "1X2", predicted_pick: "Arsenal FC", result: null },
                   { match_id: "m1", market: "Score exact", predicted_pick: "1-0", result: null },
                   { match_id: "m1", market: "BTTS", predicted_pick: "Oui", result: "WIN" }]; // already settled
  let plan = settlementPlan([match("m1", T)], tracker, [scoreRow], { pl: knownPl }, T + 99 * 60000);
  assert.equal(plan.finished.length, 0); // too early to even look
  plan = settlementPlan([match("m1", T)], tracker, [], { pl: knownPl }, T + 5 * 3600000);
  assert.deepEqual([plan.finished.length, plan.waiting], [0, ["m1"]]); // no score, no guess
  plan = settlementPlan([match("m1", T)], tracker, [scoreRow], { pl: knownPl }, T + 100 * 60000);
  assert.equal(plan.finished.length, 1);
  assert.deepEqual(plan.finished[0].picks,
    [{ market: "1X2", result: "WIN" }, { market: "Score exact", result: "LOSS" }]);
});

test("plan : reporté/remboursé après 7 jours sans résultat, pas avant", () => {
  const m = match("old", T, "Équipe Inconnue", "Chelsea FC");
  assert.equal(settlementPlan([m], [], [], { pl: knownPl }, T + 7 * DAY).postponed.length, 0);
  assert.equal(settlementPlan([m], [], [], { pl: knownPl }, T + 7 * DAY + 1).postponed.length, 1);
  // A real score still wins over the 7-day rule.
  assert.equal(settlementPlan([match("m1", T)], [], [scoreRow], { pl: knownPl },
                              T + 30 * DAY).finished.length, 1);
});

test("tickets paryaj : LOSS immédiat, VOID bat WIN, ouvert si jambe en attente", () => {
  assert.equal(legResult("dc:1x", 1, 1), "WIN");
  assert.equal(legResult("goals:over_2.5", 2, 1), "WIN");
  assert.equal(ticketResult(["WIN", "VOID"]), "VOID");
  assert.equal(ticketResult(["LOSS", null]), "LOSS");
  const leg = (key, ms, home = "Arsenal", away = "Chelsea") =>
    ({ key, league: "pl", winala_home: home, winala_away: away,
       kickoff_utc: new Date(ms).toISOString(), label: key });
  const now = T + 5 * 3600000;
  assert.equal(settleTicket({ legs: [leg("1x2:1", T), leg("1x2:1", T + DAY)] },
                            [scoreRow], now), null); // second leg not played
  const lost = settleTicket({ legs: [leg("1x2:2", T), leg("1x2:1", T + DAY)] }, [scoreRow], now);
  assert.equal(lost.result, "LOSS");
  assert.equal(lost.legs[0].score, "2-1");
  const voided = settleTicket({ legs: [leg("1x2:1", T, "Man City", "Man United")] },
                              [], T + 8 * DAY);
  assert.equal(voided.result, "VOID");
  assert.equal(settleTicket({ legs: [leg("corners:over", T)] }, [scoreRow], now), null);
});

test("fenêtre 100 min - 2 h : seul un score marqué final par la source écrit", () => {
  // A match with stoppage time often ends after 100 min, and the endpoint
  // can be called the minute it becomes eligible: inside that window an
  // unmarked archive row must never settle, an ESPN completed one may.
  const m = match("m1", T);
  for (const at of [T + 100 * 60000, T + 119 * 60000]) {
    assert.equal(settlementPlan([m], [], [archiveRow], { pl: knownPl }, at).finished.length, 0);
    assert.equal(settlementPlan([m], [], [scoreRow], { pl: knownPl }, at).finished.length, 1);
  }
  // The Python 2 h clock: from there the archive final score counts.
  assert.equal(settlementPlan([m], [], [archiveRow], { pl: knownPl },
                              T + 2 * 3600000).finished.length, 1);
  // Same guard on ticket legs, whose kickoff only has to be past.
  const leg = { key: "1x2:1", league: "pl", winala_home: "Arsenal", winala_away: "Chelsea",
                kickoff_utc: new Date(T).toISOString(), label: "x" };
  assert.equal(settleTicket({ legs: [leg] }, [archiveRow], T + 105 * 60000), null);
  assert.equal(settleTicket({ legs: [leg] }, [scoreRow], T + 105 * 60000).result, "WIN");
  // And a live ESPN event never even becomes a row (completed only).
  assert.equal(parseEspnEvents("pl", [espnEvent(false, "Arsenal", "Chelsea", 2, 1)],
                               knownPl).length, 0);
});
