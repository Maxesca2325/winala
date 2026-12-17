// No front framework in this repo: plain node (type stripping reads the .ts).
// Run: node --test src/lib/batch-unlock-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  batchHref,
  batchPosition,
  isSelectable,
  matchCost,
  reduceToBalance,
  runBatchUnlock,
  sortBatch,
  summarize,
} from "./batch-unlock-core.ts";

const NOW = Date.parse("2026-12-17T18:00:00Z");
const card = (n, extra = {}) => ({
  id: `m${n}`,
  league_name: "Ligue 1",
  home_team: `Équipe ${n}`,
  away_team: `Adversaire ${n}`,
  kickoff_time: `2026-12-18T${String(12 + n).padStart(2, "0")}:00:00Z`,
  status: "SCHEDULED",
  confidence: "moyenne",
  is_free: false,
  unlocked: null,
  ...extra,
});
const deps = (unlock, verify = async () => null) => ({ unlock, verify, now: () => NOW });

test("sélectionnable : programmé, pas commencé, analyse prête", () => {
  assert.equal(isSelectable(card(1), NOW), true);
  assert.equal(isSelectable(card(1, { kickoff_time: "2026-12-17T17:59:00Z" }), NOW), false);
  assert.equal(isSelectable(card(1, { status: "POSTPONED" }), NOW), false);
  assert.equal(isSelectable(card(1, { status: "LIVE" }), NOW), false);
  // match_cards sans prédiction STANDARD : aucun crédit à annoncer
  assert.equal(isSelectable(card(1, { confidence: null }), NOW), false);
});

test("total : 1 crédit par analyse fermée, déjà débloqué et offert à 0", () => {
  const batch = [card(1), card(2, { unlocked: "STANDARD" }), card(3, { is_free: true }), card(4), card(1)];
  assert.equal(matchCost(card(2, { unlocked: "DEEP", is_free: true })), 0);
  assert.deepEqual(summarize(batch, 5), {
    matches: 4, paid: 2, already: 1, free: 1, total: 2, after: 3, missing: 0,
  });
  assert.deepEqual([summarize(batch, 1).missing, summarize(batch, 1).after], [1, -1]);
  assert.deepEqual([summarize(batch, null).missing, summarize(batch, null).after], [null, null]);
  assert.deepEqual(sortBatch([card(3), card(1), card(1)]).map((c) => c.id), ["m1", "m3"]);
});

test("réduire au solde : le 0 crédit reste, puis les premiers coups d'envoi", () => {
  const batch = [card(4), card(1), card(2, { is_free: true }), card(3)];
  assert.deepEqual(reduceToBalance(batch, 2).map((c) => c.id), ["m1", "m2", "m3"]);
  assert.deepEqual(reduceToBalance(batch, 0).map((c) => c.id), ["m2"]);
});

test("séquence : payés dans l'ordre, 0 crédit jamais envoyé à la RPC", async () => {
  const sent = [];
  const outcomes = await runBatchUnlock(
    [card(3), card(1, { unlocked: "STANDARD" }), card(2, { is_free: true }), card(4)],
    deps(async (id) => { sent.push(id); return { ok: true, charged: 1}; }),
  );
  assert.deepEqual(sent, ["m3", "m4"]);
  assert.deepEqual(outcomes.map((o) => [o.card.id, o.state, o.kind, o.charged]), [
    ["m1", "open", "already", 0],
    ["m2", "open", "free", 0],
    ["m3", "open", "unlocked", 1],
    ["m4", "open", "unlocked", 1],
  ]);
});

test("échec partiel : un refus de match n'arrête pas les autres", async () => {
  const outcomes = await runBatchUnlock(
    [card(1), card(2), card(3)],
    deps(async (id) => (id === "m2" ? { ok: false, code: "ANALYSIS_NOT_READY" } : { ok: true, charged: 1})),
  );
  assert.deepEqual(outcomes.map((o) => [o.card.id, o.state, o.code ?? o.charged]), [
    ["m1", "open", 1],
    ["m2", "refused", "ANALYSIS_NOT_READY"],
    ["m3", "open", 1],
  ]);
});

test("solde épuisé en cours de route : la suite est non tentée, pas refusée", async () => {
  const sent = [];
  const outcomes = await runBatchUnlock(
    [card(1), card(2), card(3), card(4, { is_free: true })],
    deps(async (id) => {
      sent.push(id);
      return id === "m1" ? { ok: true, charged: 1} : { ok: false, code: "INSUFFICIENT_CREDITS" };
    }),
  );
  assert.deepEqual(sent, ["m1", "m2"]); // m3 jamais envoyé
  assert.deepEqual(outcomes.map((o) => o.state), ["open", "refused", "skipped", "open"]);
  assert.equal(outcomes[2].code, "INSUFFICIENT_CREDITS");
});

test("réponse perdue : on relit le match, jamais de débit supposé", async () => {
  // Le débit était passé : ouvert, montant non vu (null), on continue.
  const landedOutcomes = await runBatchUnlock(
    [card(1), card(2)],
    deps(async (id) => (id === "m1" ? { ok: false, code: null } : { ok: true, charged: 1}), async () => "open"),
  );
  assert.deepEqual(landedOutcomes.map((o) => [o.state, o.charged]), [["open", null], ["open", 1]]);

  // Rien n'était passé : refus connexion, pas de faux déblocage.
  const lostOutcomes = await runBatchUnlock([card(1)], deps(async () => { throw new Error("offline"); }, async () => "locked"));
  assert.deepEqual(lostOutcomes.map((o) => [o.state, o.code]), [["refused", "CONNECTION"]]);

  // Impossible à vérifier : inconnu, et on n'envoie rien d'autre.
  const sent = [];
  const blindOutcomes = await runBatchUnlock(
    [card(1), card(2)],
    deps(async (id) => { sent.push(id); return { ok: false, code: null }; }, async () => null),
  );
  assert.deepEqual(sent, ["m1"]);
  assert.deepEqual(blindOutcomes.map((o) => o.state), ["unknown", "skipped"]);
});

test("match commencé pendant le choix : refusé sans appel RPC", async () => {
  const sent = [];
  const outcomes = await runBatchUnlock(
    [card(1, { kickoff_time: "2026-12-17T17:00:00Z" }), card(2, { unlocked: "STANDARD", kickoff_time: "2026-12-17T17:30:00Z" })],
    deps(async (id) => { sent.push(id); return { ok: true, charged: 1}; }),
  );
  assert.deepEqual(sent, []);
  assert.deepEqual(outcomes.map((o) => [o.state, o.code ?? o.kind]), [
    ["refused", "MATCH_NOT_AVAILABLE"],
    ["open", "already"], // déjà payé : l'analyse reste lisible
  ]);
});

test("lot dans l'URL : position, précédent, suivant, ids sans hypothèse", () => {
  assert.equal(batchHref("a b", ["a b", "c,d", "a b"]), "/app/match?id=a%20b&lot=a%20b&lot=c%2Cd");
  assert.deepEqual(batchPosition("m2", ["m1", "m2", "m3", "m2"]), {
    index: 1, total: 3, prev: "m1", next: "m3", ids: ["m1", "m2", "m3"],
  });
  assert.equal(batchPosition("m1", ["m1"]), null);
  assert.equal(batchPosition("x", ["m1", "m2"]), null);
});
