// Run: node --test src/lib/exact-score-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { BIG_MATCH_TEAMS, exactScoresFor, isBigMatch } from "./exact-score-core.ts";

const scores = [
  { score: "2-1", probability: 0.11 }, { score: "1-1", probability: 0.10 },
  { score: "2-0", probability: 0.09 }, { score: "3-1", probability: 0.07 },
  { score: "1-0", probability: 0.07 },
];
const pred = (league, h, a, top = scores) => ({
  markets: { top_scores: top },
  paryaj: { league, winala_home: h, winala_away: a },
});

test("14 équipes, 4 ligues, Marseille oui, Monaco non", () => {
  assert.deepEqual(Object.keys(BIG_MATCH_TEAMS).sort(), ["l1", "liga", "pl", "seriea"]);
  assert.equal(Object.values(BIG_MATCH_TEAMS).flat().length, 14);
  assert.ok(BIG_MATCH_TEAMS.l1.includes("Marseille"));
  assert.ok(!Object.values(BIG_MATCH_TEAMS).flat().some((t) => t.includes("Monaco")));
});

test("grand match : la ligue ET une équipe, noms canoniques seulement", () => {
  assert.ok(isBigMatch("liga", "Barcelona", "Sociedad"));
  assert.ok(isBigMatch("pl", "Fulham", "Man United"));
  assert.ok(!isBigMatch("l1", "Monaco", "Lyon"));
  assert.ok(!isBigMatch("bundesliga", "Bayern Munich", "Dortmund"));
  assert.ok(!isBigMatch("liga", "FC Barcelone", "Sociedad"));
  assert.ok(!isBigMatch("liga", null, null));
});

test("analyse : 3 vrais scores sans seuil, rien ailleurs, rien sans canoniques", () => {
  // 11 % était refusé par l'ancien seuil de 18 % ; une vieille analyse à
  // 5 scores est ramenée à 3 dès l'affichage.
  assert.deepEqual(exactScoresFor(pred("liga", "Barcelona", "Sociedad")).map((t) => t.score),
                   ["2-1", "1-1", "2-0"]);
  assert.equal(exactScoresFor(pred("seriea", "Venezia", "Monza")), null);
  assert.equal(exactScoresFor(pred("l1", "Monaco", "Lyon")), null);
  assert.equal(exactScoresFor({ markets: { top_scores: scores } }), null);
  assert.equal(exactScoresFor(pred("pl", "Arsenal", "Fulham", [])), null);
});
