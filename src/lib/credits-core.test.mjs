// No front framework in this repo: plain node (type stripping reads the .ts).
// Run: node --test src/lib/credits-core.test.mjs
import assert from "node:assert/strict";
import test from "node:test";
import {
  packLine,
  parseBalance,
  parseReferral,
  parseReferrerStatus,
  referralExample,
  referralLink,
  sanitizeRefCode,
  whatsappShareUrl,
} from "./credits-core.ts";

test("my_balance: the contract shape, jsonb object or one table row", () => {
  const row = { daily: 2, referral: 0, referralValidUntil: null, permanent: 57, total: 59, day: "2026-12-17", daily_allowance: 3 };
  assert.deepEqual(parseBalance(row), { daily: 2, referral: 0, referralValidUntil: null, permanent: 57, total: 59, day: "2026-12-17", dailyAllowance: 3 });
  assert.deepEqual(parseBalance([row]), parseBalance(row));
  // Numeric strings and a missing total still read; the server total wins.
  assert.equal(parseBalance({ daily: "3", permanent: "0" }).total, 3);
  assert.equal(parseBalance({ daily: 1, permanent: 1, total: 5 }).total, 5);
});

test("my_balance: anything untrustworthy is null, so the app falls back", () => {
  for (const v of [null, undefined, [], {}, { daily: 3 }, { daily: -1, permanent: 0 }, { daily: 1.5, permanent: 0 }, "x"])
    assert.equal(parseBalance(v), null, JSON.stringify(v));
  // A bad day/allowance is dropped, not fatal.
  assert.deepEqual(parseBalance({ daily: 0, permanent: 4, day: "demain" }), {
    daily: 0, referral: 0, referralValidUntil: null, permanent: 4, total: 4, day: null, dailyAllowance: null,
  });
});

test("my_referral: contract shape, malformed details dropped", () => {
  const r = parseReferral({
    code: "MAX7K2", referees: 2, credits_earned: 27, cap_per_referee: 15, percent: 20,
    details: [
      { credits_earned: 12, cap_reached: false, since: "2026-12-10" },
      { credits_earned: 15, cap_reached: true, since: "2026-12-01T14:00:00Z" },
      { credits_earned: "beaucoup" }, null,
    ],
  });
  assert.equal(r.code, "MAX7K2");
  assert.equal(r.referees, 2);
  assert.equal(r.creditsEarned, 27);
  assert.equal(r.details.length, 2);
  assert.equal(r.details[1].capReached, true);
});

test("my_referral: no usable code = no section; missing counts derived", () => {
  assert.equal(parseReferral(null), null);
  assert.equal(parseReferral({ referees: 3 }), null);
  assert.equal(parseReferral({ code: "a b!" }), null);
  const r = parseReferral({ code: "ABC123", details: [{ credits_earned: 12 }] });
  assert.deepEqual([r.referees, r.creditsEarned, r.capPerReferee, r.percent], [1, 12, 15, 20]);
});

test("set_referrer: any status word is definitive, silence is not", () => {
  for (const s of ["OK", "UNKNOWN_CODE", "SELF", "ALREADY_HAS_REFERRER", "ALREADY_PURCHASED", "QUELQUE_CHOSE"])
    assert.equal(parseReferrerStatus({ status: s }), s);
  assert.equal(parseReferrerStatus("OK"), "OK");
  for (const v of [null, {}, { status: "" }, { status: 3 }]) assert.equal(parseReferrerStatus(v), null);
});

test("ref codes: exact case kept, junk and oversize refused", () => {
  assert.equal(sanitizeRefCode("  AbC-12_3 "), "AbC-12_3");
  for (const v of ["ab", "a".repeat(33), "code avec espaces", "<script>", "", null, 42])
    assert.equal(sanitizeRefCode(v), null, String(v));
});

test("the shared link respects the GitHub Pages base path", () => {
  assert.equal(referralLink("https://maxesca2325.github.io", "/winala", "MAX7K2"),
    "https://maxesca2325.github.io/winala/?ref=MAX7K2");
  assert.equal(referralLink("https://winala.example", "", "MAX7K2"), "https://winala.example/?ref=MAX7K2");
  const wa = whatsappShareUrl("https://x/?ref=A");
  assert.ok(wa.startsWith("https://wa.me/?text="));
  assert.ok(decodeURIComponent(wa).includes("Pas des scores garantis"));
});

test("pack line: what it gives, never a rounded price per credit", () => {
  assert.equal(packLine(60), "60 crédits · jusqu'à 60 analyses, sans expiration");
  assert.ok(!packLine(420).includes("HTG le crédit"));
});

test("referral example: exact arithmetic only", () => {
  assert.equal(referralExample(20, 15), 12); // 20 % of the 60 pack
  assert.equal(referralExample(20, 15, 180), null); // 36 would break the cap
  assert.equal(referralExample(17, 15), null); // rounding unknown: say nothing
});
