// Run: node --test src/lib/tracker-summary.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { highConfidenceShowcase } from "./tracker-summary.ts";

const row = (result, probability, kickoff_time, market = "1X2") => ({
  result, probability, kickoff_time, market,
});

test("showcase: sealed settled 60%+ only, exact score separate", () => {
  const s = highConfidenceShowcase([
    row("WIN", 0.65, "2026-12-18T20:00:00Z"),
    row("LOSS", 0.6, "2026-12-27T20:00:00Z", "BTTS"),
    row("WIN", 0.59, "2026-12-27T20:00:00Z"),
    row("WIN", 0.9, "2026-12-27T20:00:00Z", "Score exact"),
    row(null, 0.8, "2026-12-30T20:00:00Z"),
    row("VOID", 0.8, "2026-12-27T20:00:00Z"),
  ]);
  assert.equal(s.settled, 2);
  assert.equal(s.wins, 1);
  assert.equal(s.rate, 0.5);
  assert.equal(s.meanConfidence, 0.625);
  assert.equal(s.from.toISOString(), "2026-12-18T20:00:00.000Z");
  assert.equal(s.to.toISOString(), "2026-12-27T20:00:00.000Z");
  assert.equal(s.perDay, 0.2);
});

test("showcase: empty sample returns null, never fake zeros", () => {
  assert.equal(highConfidenceShowcase([row("WIN", 0.5, "2026-12-18T20:00:00Z")]), null);
});
