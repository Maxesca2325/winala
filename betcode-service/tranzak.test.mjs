// Simulated Tranzak + Supabase: no network, no real secret, no real payment.
// Run: node --test tranzak.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";

process.env.TRANZAK_API_KEY = "test-key";
process.env.TRANZAK_WEBHOOK_SECRET = "whsec_test";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";

const webhook = (await import("./api/tranzak-webhook.js")).default;
const create = (await import("./api/tranzak-create.js")).default;
const verify = (await import("./api/tranzak-verify.js")).default;

let tx, confirms, tranzakCalls, tranzakAnswer, authUser;
beforeEach(() => {
  tx = { id: "1", user_id: "user-1", provider: "MONCASH", pack_id: "pro", amount: "500.00",
         currency: "HTG", credits_added: 420, status: "PENDING", reference: "WN-ABC123",
         external_ref: "tz-1", created_at: "2026-12-17T00:00:00Z" };
  confirms = []; tranzakCalls = [];
  authUser = { id: "user-1", email: "jean.exemple@b.ht" };
  tranzakAnswer = { success: true, transaction_id: "tz-1", amount: "500.00", currency: "HTG",
                    status: "processing", payment_url: "https://pay.example/tz-1" };
  global.fetch = async (url, options = {}) => {
    const u = String(url);
    const json = (body, ok = true, status = 200) => ({ ok, status, json: async () => body });
    if (u.includes("/auth/v1/user"))
      return options.headers.Authorization === "Bearer good" ? json(authUser) : json({}, false, 401);
    if (u.includes("/rpc/create_payment")) return json({ ...tx, external_ref: null });
    if (u.includes("/rpc/confirm_payment")) {
      confirms.push(JSON.parse(options.body));
      if (tx.status === "COMPLETED") return json({ status: "ALREADY_PROCESSED" });
      tx.status = "COMPLETED";
      return json({ status: "COMPLETED", credits_added: tx.credits_added });
    }
    if (u.includes("/rest/v1/transactions")) {
      if (options.method === "PATCH") {
        const fields = JSON.parse(options.body);
        if (!u.includes("status=eq.") || u.includes(`status=eq.${tx.status}`)) Object.assign(tx, fields);
        return json([tx]);
      }
      const wanted = decodeURIComponent(u);
      const hit = (wanted.includes("reference=eq.WN-ABC123") || wanted.includes("external_ref=eq.tz-1")) ? [tx] : [];
      return json(hit);
    }
    if (u.startsWith("https://api.tranzak.co")) {
      tranzakCalls.push({ url: u, options });
      return json(tranzakAnswer, tranzakAnswer.__ok !== false, tranzakAnswer.__status || 200);
    }
    throw new Error("unexpected fetch " + u);
  };
});

function res() {
  return { code: null, body: null, setHeader() {},
    status(c) { this.code = c; return this; },
    json(b) { this.body = b; return this; }, end() { return this; } };
}
const signedReq = (payload, secret = "whsec_test") => {
  const raw = Buffer.from(JSON.stringify(payload));
  return { method: "POST", headers: { "x-tranzak-signature": createHmac("sha256", secret).update(raw).digest("hex") },
           async *[Symbol.asyncIterator]() { yield raw; } };
};
const postReq = (body, token = "good") =>
  ({ method: "POST", headers: { origin: "https://maxesca2325.github.io", authorization: `Bearer ${token}` }, body });

test("webhook: valid success credits once, duplicate credits never again", async () => {
  const payload = { event: "payment.success", data: { transaction_id: "tz-1", amount: "500.00", currency: "HTG", reference: "WN-ABC123", payment_method: "moncash" } };
  let r = res(); await webhook(signedReq(payload), r);
  assert.equal(r.code, 200); assert.equal(r.body.outcome, "COMPLETED"); assert.equal(r.body.credited, true);
  assert.equal(confirms.length, 1);
  assert.deepEqual(confirms[0], { p_reference: "WN-ABC123", p_provider: "MONCASH", p_external_ref: "tz-1", p_amount: 500 });
  r = res(); await webhook(signedReq(payload), r);
  assert.equal(r.body.outcome, "ALREADY_PROCESSED"); assert.equal(r.body.credited, false);
  assert.equal(confirms.length, 1);
});

test("webhook: documented fields only (transaction_id + amount) still finds the row", async () => {
  const r = res();
  await webhook(signedReq({ event: "payment.success", data: { transaction_id: "tz-1", amount: 500 } }), r);
  assert.equal(r.body.outcome, "COMPLETED");
});

test("webhook: bad signature is 401 and touches nothing", async () => {
  const r = res();
  await webhook(signedReq({ event: "payment.success", data: { transaction_id: "tz-1", amount: 500 } }, "wrong"), r);
  assert.equal(r.code, 401); assert.equal(confirms.length, 0); assert.equal(tx.status, "PENDING");
});

test("webhook: wrong amount (under AND over), currency, method, id: never credited", async () => {
  for (const [data, outcome] of [
    [{ transaction_id: "tz-1", amount: "499.99" }, "AMOUNT_MISMATCH"],
    [{ transaction_id: "tz-1", amount: "1000.00" }, "AMOUNT_MISMATCH"],
    [{ transaction_id: "tz-1", amount: 500, currency: "USD" }, "CURRENCY_MISMATCH"],
    [{ transaction_id: "tz-1", amount: 500, payment_method: "natcash" }, "METHOD_MISMATCH"],
    [{ transaction_id: "tz-other", amount: 500, reference: "WN-ABC123" }, "TRANSACTION_MISMATCH"],
    [{ transaction_id: "tz-none", amount: 500, reference: "WN-NOPE99" }, "UNKNOWN_REFERENCE"],
  ]) {
    const r = res(); await webhook(signedReq({ event: "payment.success", data }), r);
    assert.equal(r.body.outcome, outcome, JSON.stringify(data));
    assert.equal(r.body.credited, false);
  }
  assert.equal(confirms.length, 0); assert.equal(tx.status, "PENDING"); // kept for a human
});

test("webhook: failure closes pending, never a completed row", async () => {
  let r = res();
  await webhook(signedReq({ event: "payment.failed", data: { transaction_id: "tz-1", amount: 500 } }), r);
  assert.equal(r.body.outcome, "FAILED"); assert.equal(tx.status, "FAILED");
  tx.status = "COMPLETED"; r = res();
  await webhook(signedReq({ event: "payment.failed", data: { transaction_id: "tz-1", amount: 500 } }), r);
  assert.equal(tx.status, "COMPLETED");
});

test("create: price from the database row, key server-side, id stored, url returned", async () => {
  const r = res();
  // No payer form (Maxime, 2026-12-17): even a forged name/phone in the
  // body must be ignored -- name comes from the account, phone never sent.
  await create(postReq({ pack_id: "pro", provider: "MONCASH", customer_name: "Forged Name",
                         customer_phone: "+509 3700 0000", amount: 1, price_htg: 1 }), r);
  assert.equal(r.code, 200);
  assert.equal(r.body.payment_url, "https://pay.example/tz-1");
  assert.equal(r.body.reference, "WN-ABC123"); assert.equal(r.body.amount, 500);
  const sent = JSON.parse(tranzakCalls[0].options.body);
  assert.equal(sent.amount, 500); // the browser's 1 HTG was never read
  assert.equal(sent.payment_method, "moncash"); assert.equal(sent.currency, "HTG");
  assert.equal(sent.reference, "WN-ABC123"); assert.equal(sent.metadata.reference, "WN-ABC123");
  assert.equal(sent.customer_name, "jean exemple"); // email local part, not the browser's word
  assert.ok(!("customer_phone" in sent));
  assert.equal(tranzakCalls[0].options.headers["X-API-Key"], "test-key");
  assert.equal(tx.external_ref, "tz-1");
  assert.ok(!JSON.stringify(r.body).includes("test-key"));
});

test("create: auth, pack and provider are enforced; Tranzak refusal closes the row", async () => {
  let r = res(); await create(postReq({ pack_id: "pro", provider: "MONCASH", customer_name: "Jean" }, "bad"), r);
  assert.equal(r.code, 401);
  for (const body of [
    { pack_id: "free", provider: "MONCASH", customer_name: "Jean" },
    { pack_id: "pro", provider: "CARD", customer_name: "Jean" },
  ]) { r = res(); await create(postReq(body), r); assert.equal(r.code, 400); }
  tranzakAnswer = { success: false, __ok: false, __status: 422 };
  r = res(); await create(postReq({ pack_id: "pro", provider: "MONCASH", customer_name: "Jean Exemple" }), r);
  assert.equal(r.code, 502); assert.equal(tx.status, "FAILED");
});

test("create: customer_name from auth metadata, else email, else fallback; no form needed", async () => {
  for (const [user, expected] of [
    [{ id: "user-1", email: "x@b.ht", user_metadata: { full_name: "  Marie   Exemple " } }, "Marie Exemple"],
    [{ id: "user-1", email: "max_509@b.ht" }, "max 509"],
    [{ id: "user-1", email: "a@b.ht" }, "Client Winala"],
    [{ id: "user-1" }, "Client Winala"],
  ]) {
    authUser = user; tranzakCalls = []; tx.status = "PENDING";
    const r = res(); await create(postReq({ pack_id: "pro", provider: "NATCASH" }), r);
    assert.equal(r.code, 200, JSON.stringify(user));
    const sent = JSON.parse(tranzakCalls[0].options.body);
    assert.equal(sent.customer_name, expected);
    assert.ok(!("customer_phone" in sent));
  }
});

test("verify: lost webhook recovered once; someone else's reference is 404", async () => {
  tranzakAnswer = { transaction_id: "tz-1", amount: "500.00", currency: "HTG", status: "success", reference: "WN-ABC123" };
  let r = res(); await verify(postReq({ reference: "WN-ABC123" }), r);
  assert.equal(r.body.status, "COMPLETED"); assert.equal(confirms.length, 1);
  r = res(); await verify(postReq({ reference: "WN-ABC123" }), r);
  assert.equal(r.body.status, "COMPLETED"); assert.equal(confirms.length, 1);
  tx.user_id = "someone-else"; r = res(); await verify(postReq({ reference: "WN-ABC123" }), r);
  assert.equal(r.code, 404);
});

test("without env keys: clean not-enabled answers, no crash", async () => {
  const saved = { ...process.env };
  delete process.env.TRANZAK_API_KEY; delete process.env.TRANZAK_WEBHOOK_SECRET; delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    let r = res(); await create({ method: "GET", headers: {} }, r);
    assert.deepEqual(r.body.enabled, false);
    r = res(); await create(postReq({ pack_id: "pro", provider: "MONCASH", customer_name: "Jean" }), r);
    assert.equal(r.code, 503); assert.equal(r.body.code, "PAYMENTS_NOT_ENABLED");
    r = res(); await webhook(signedReq({ event: "payment.success", data: {} }), r);
    assert.equal(r.code, 503);
  } finally { Object.assign(process.env, saved); }
});
