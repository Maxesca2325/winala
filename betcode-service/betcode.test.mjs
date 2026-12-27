// Service tests (step 8): fetch is fully mocked, no network, no bet.
// Run: node --test betcode-service/betcode.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import handler from "./api/betcode.js";

const future = new Date(Date.now() + 2 * 864e5).toISOString();
const legs = (n) => Array.from({ length: n }, (_, i) => ({
  event_id: 100 + i, selection_id: 1000 + i, odds: 1.5, label: `match ${i}`,
}));

let sharedIds = null;
globalThis.fetch = async (url, options = {}) => {
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  if (String(url).includes("/auth/v1/user")) return ok({ id: "test-user" });
  const event = String(url).match(/events\/(\d+)\?/);
  if (event) {
    const i = Number(event[1]) - 100;
    return ok({ stateDetails: "NotStarted", expectedStart: future,
      eventBetTypes: [{ active: true, bettingAllowed: true,
        eventBetTypeItems: [{ id: 1000 + i, active: true, bettingAllowed: true, odds: 1.5 }] }] });
  }
  if (String(url).includes("betting/get-my-code")) {
    sharedIds = JSON.parse(options.body).eventBetTypeItemIds;
    return ok({ code: "123456" });
  }
  if (String(url).includes("betting/123456"))
    return ok({ betLines: sharedIds.map((id) => ({ eventBetTypeItem: { id } })) });
  throw new Error(`unexpected fetch ${url}`);
};

async function call(body, headers = { authorization: "Bearer test" }) {
  const res = { code: null, body: null,
    setHeader() {}, status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
  await handler({ method: "POST", headers, body }, res);
  return res;
}

test("10 legs accepted, code read back exactly, no bet placed", async () => {
  const r = await call({ legs: legs(10) });
  assert.equal(r.code, 200);
  assert.equal(r.body.code, "123456");
  assert.equal(r.body.bet_placed, false);
  assert.equal(r.body.legs.length, 10);
  assert.deepEqual(sharedIds, legs(10).map((l) => l.selection_id));
});
test("manual betcode has no Winala cap (Maxime, 2026-12-27): 25 legs accepted, empty refused", async () => {
  const r = await call({ legs: legs(25) });
  assert.equal(r.code, 200);
  assert.equal(r.body.legs.length, 25);
  assert.deepEqual(sharedIds, legs(25).map((l) => l.selection_id));
  const empty = await call({ legs: [] });
  assert.equal(empty.code, 400);
  assert.match(empty.body.error, /au moins 1/);
});
test("1 leg still works, duplicate match and missing session refused", async () => {
  assert.equal((await call({ legs: legs(1) })).code, 200);
  assert.equal((await call({ legs: [legs(1)[0], legs(1)[0]] })).code, 400);
  assert.equal((await call({ legs: legs(10) }, {})).code, 401);
});
