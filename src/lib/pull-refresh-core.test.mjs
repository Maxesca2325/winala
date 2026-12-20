// Run: node --test src/lib/pull-refresh-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import { PULL_THRESHOLD, isPullIntent, pullArmed, pullOffset } from "./pull-refresh-core.ts";

test("tirage seulement tout en haut, vers le bas, clairement vertical", () => {
  assert.ok(isPullIntent(0, 40, 0));
  assert.ok(!isPullIntent(0, 40, 120), "page déjà défilée : jamais");
  assert.ok(!isPullIntent(0, -40, 0), "vers le haut : défilement normal");
  assert.ok(!isPullIntent(60, 40, 0), "geste horizontal : pas un tirage");
  assert.ok(!isPullIntent(0, 8, 0), "trop court pour être sûr");
});

test("seuil de déclenchement et indicateur amorti", () => {
  assert.ok(!pullArmed(PULL_THRESHOLD - 1));
  assert.ok(pullArmed(PULL_THRESHOLD));
  assert.equal(pullOffset(0), 0);
  assert.equal(pullOffset(-50), 0);
  assert.ok(pullOffset(72) > 0 && pullOffset(72) < 72);
  assert.equal(pullOffset(1000), 96, "plafonné");
});
