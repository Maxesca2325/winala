// No front framework in this repo: plain node (type stripping reads the .ts).
// Run: node --test src/lib/basket-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  MAX_LEGS,
  addLeg,
  combinedProbability,
  legsSignature,
  oneIn,
  prune,
  removeLeg,
  totalOdds,
} from "./basket-core.ts";

const NOW = Date.parse("2026-12-17T18:00:00Z");
const leg = (n, extra = {}) => ({
  match_id: `paryaj-${n}`,
  event_id: 97371727 + n,
  selection_id: 13109048116 + n,
  label: "Plus de 2,5 buts",
  match_label: `Équipe ${n} – Adversaire ${n}`,
  kickoff_utc: "2026-12-18T20:00:00+00:00",
  odds: 1.8,
  probability: 0.6,
  ...extra,
});

test("une sélection par match : la deuxième remplace la première", () => {
  const a = addLeg([], leg(1), NOW);
  assert.equal(a.ok, true);
  assert.equal(a.replaced, false);
  const b = addLeg(a.legs, leg(1, { selection_id: 999, label: "Match nul", odds: 3.1, probability: 0.3 }), NOW);
  assert.equal(b.ok, true);
  assert.equal(b.replaced, true);
  assert.equal(b.legs.length, 1);
  assert.equal(b.legs[0].label, "Match nul");
});

test("max 10 (prouvé chez Paryaj Lakay) : le 11e match est refusé, remplacer reste possible", () => {
  assert.equal(MAX_LEGS, 10);
  let legs = [];
  for (let n = 1; n <= MAX_LEGS; n++) legs = addLeg(legs, leg(n), NOW).legs;
  const full = addLeg(legs, leg(99), NOW);
  assert.deepEqual([full.ok, full.reason, full.legs.length], [false, "FULL", MAX_LEGS]);
  assert.equal(addLeg(legs, leg(1, { selection_id: 5 }), NOW).ok, true);
});

test("match commencé ou sélection invalide : refus propre", () => {
  assert.equal(addLeg([], leg(1, { kickoff_utc: "2026-12-17T17:59:00Z" }), NOW).reason, "STARTED");
  assert.equal(addLeg([], leg(1, { odds: 1 }), NOW).reason, "INVALID");
  assert.equal(addLeg([], leg(1, { selection_id: "42" }), NOW).reason, "INVALID");
});

test("purge à la lecture : commencés, doublons et débris sortent", () => {
  const kept = prune(
    [leg(2), leg(1, { kickoff_utc: "2026-12-17T10:00:00Z" }), leg(2, { selection_id: 7 }), null, "x", leg(3)],
    NOW,
  );
  assert.deepEqual(kept.map((l) => l.match_id), ["paryaj-2", "paryaj-3"]);
});

test("cote totale = produit, probabilité combinée = produit qui baisse", () => {
  const legs = [leg(1, { odds: 1.5, probability: 0.7 }), leg(2, { odds: 2, probability: 0.5 })];
  assert.equal(totalOdds(legs), 3);
  assert.ok(Math.abs(combinedProbability(legs) - 0.35) < 1e-12);
  assert.ok(combinedProbability([...legs, leg(3)]) < combinedProbability(legs));
  assert.equal(totalOdds([]), 1);
});

test("1 fois sur X, retrait, signature", () => {
  assert.equal(oneIn(0.35), 2.9);
  assert.equal(oneIn(0.04), 25);
  assert.equal(oneIn(1), 1);
  const legs = [leg(1), leg(2)];
  assert.deepEqual(removeLeg(legs, "paryaj-1").map((l) => l.match_id), ["paryaj-2"]);
  assert.notEqual(legsSignature(legs), legsSignature([leg(1, { selection_id: 1 }), leg(2)]));
});

test("tri par coup d'envoi", () => {
  const r = addLeg([leg(2)], leg(1, { kickoff_utc: "2026-12-18T17:00:00Z" }), NOW);
  assert.deepEqual(r.legs.map((l) => l.match_id), ["paryaj-1", "paryaj-2"]);
});
