// Winala payments through Tranzak / LakayPay (https://api.tranzak.co).
//
// Money rules, in one place so create, webhook and verify cannot drift:
// * The price and the credits NEVER come from the browser. The database
//   function create_payment(pack, provider) freezes them from credit_packs
//   on a PENDING transaction with our own WN-XXXXXX reference; this server
//   only forwards that row to Tranzak.
// * Crediting happens ONLY inside confirm_payment() (service_role only,
//   idempotent on our reference AND on the provider transaction id, buyer
//   credited in the same SQL transaction as the COMPLETED flip).
// * Before confirm_payment is even called, this server re-reads the row and
//   refuses anything incoherent: unknown reference, already FAILED, amount
//   not EXACTLY the frozen amount (the SQL only refuses underpayment),
//   currency other than HTG, payment method different from the row, or a
//   Tranzak transaction id different from the one stored at creation.
//   A refused success stays PENDING on purpose: real money may have moved,
//   a human looks, nothing is silently failed or credited.
// * Secrets live only in Vercel env: TRANZAK_API_KEY,
//   TRANZAK_WEBHOOK_SECRET, SUPABASE_SERVICE_ROLE_KEY. Without them every
//   endpoint answers cleanly and the app shows "en cours d'activation".
import { createHmac, timingSafeEqual } from "node:crypto";

export const SUPABASE_URL = "https://mbufjulnnzggxosvhtvf.supabase.co";
export const SUPABASE_PUBLISHABLE = "sb_publishable_NDKEQPiuAw4FgNgbNrvLEQ_PGwRVdom"; // public, browser-safe
export const TRANZAK_BASE = "https://api.tranzak.co/api/gateway/v1/payments";
const ALLOWED_ORIGINS = ["https://maxesca2325.github.io"];

// DB enum is MONCASH/NATCASH only. Card/crypto would need a schema change
// and a product decision; deliberately not offered here.
export const METHODS = { MONCASH: "moncash", NATCASH: "natcash" };
export const PROVIDER_OF = { moncash: "MONCASH", natcash: "NATCASH" };

export const env = () => ({
  apiKey: process.env.TRANZAK_API_KEY || "",
  webhookSecret: process.env.TRANZAK_WEBHOOK_SECRET || "",
  serviceRole: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
});
export const paymentsEnabled = () => Boolean(env().apiKey && env().serviceRole);

export function cors(req, res, methods = "POST, OPTIONS") {
  const origin = req.headers.origin || "";
  if (ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", methods);
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

/** The signed-in Winala user behind a Bearer JWT, or null. */
export async function requireUser(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const r = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_PUBLISHABLE, Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const user = await r.json().catch(() => null);
  return user?.id ? { ...user, token } : null;
}

/**
 * The customer_name Tranzak requires, derived server-side from the
 * signed-in account -- Maxime removed the payer form on 2026-12-17, and
 * the profiles table holds no name. Auth metadata name first, else the
 * part of the email before @ (separators read as spaces), else a plain
 * fallback. Never the browser's word, never a phone number.
 */
export function customerNameOf(user) {
  const meta = user?.user_metadata || {};
  for (const v of [meta.full_name, meta.name, meta.display_name]) {
    const n = String(v || "").trim().replace(/\s+/g, " ");
    if (n.length >= 2) return n.slice(0, 80);
  }
  const local = String(user?.email || "").split("@")[0]
    .replace(/[._+\-]+/g, " ").replace(/[^\p{L}\p{N} ]/gu, "").trim().replace(/\s+/g, " ");
  return local.length >= 2 ? local.slice(0, 80) : "Client Winala";
}

const serviceHeaders = () => ({
  apikey: env().serviceRole,
  Authorization: `Bearer ${env().serviceRole}`,
  "Content-Type": "application/json",
});

/** One transaction row by our reference or by the stored Tranzak id. */
export async function findTransaction({ reference, transactionId }) {
  const cols = "id,user_id,provider,pack_id,amount,currency,credits_added,status,reference,external_ref,created_at";
  const filter = reference
    ? `reference=eq.${encodeURIComponent(reference)}`
    : `external_ref=eq.${encodeURIComponent(transactionId)}`;
  const r = await fetch(`${SUPABASE_URL}/rest/v1/transactions?select=${cols}&${filter}&limit=1`, {
    headers: serviceHeaders(),
  });
  if (!r.ok) throw new Error(`Supabase transactions HTTP ${r.status}`);
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows[0] || null : null;
}

/** Patch a transaction, guarded by its current status when asked. */
export async function patchTransaction(reference, fields, onlyStatus) {
  const guard = onlyStatus ? `&status=eq.${onlyStatus}` : "";
  const r = await fetch(
    `${SUPABASE_URL}/rest/v1/transactions?reference=eq.${encodeURIComponent(reference)}${guard}`,
    { method: "PATCH", headers: { ...serviceHeaders(), Prefer: "return=representation" }, body: JSON.stringify(fields) },
  );
  if (!r.ok) throw new Error(`Supabase patch HTTP ${r.status}`);
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) ? rows[0] || null : null;
}

/** Exact money comparison in cents: "500.00", 500 and 500.0 are the same. */
export const cents = (v) => {
  const n = typeof v === "string" ? Number(v.trim()) : Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
};

/**
 * Credit a Tranzak success, or explain why not. Returns
 * { outcome, credits_added? } where outcome is COMPLETED, ALREADY_PROCESSED,
 * UNKNOWN_REFERENCE, AMOUNT_MISMATCH, CURRENCY_MISMATCH, METHOD_MISMATCH,
 * TRANSACTION_MISMATCH or ALREADY_FAILED. Only COMPLETED moves credits, and
 * only confirm_payment() can produce it.
 */
export async function creditSuccess({ reference, transactionId, amount, currency, method }) {
  if (!transactionId) return { outcome: "TRANSACTION_MISMATCH" };
  const tx =
    (reference && (await findTransaction({ reference }))) ||
    (await findTransaction({ transactionId }));
  if (!tx) return { outcome: "UNKNOWN_REFERENCE" };
  if (tx.status === "COMPLETED") return { outcome: "ALREADY_PROCESSED", reference: tx.reference };
  if (tx.status === "FAILED") return { outcome: "ALREADY_FAILED", reference: tx.reference };
  if (tx.external_ref && tx.external_ref !== String(transactionId))
    return { outcome: "TRANSACTION_MISMATCH", reference: tx.reference };
  if (currency && String(currency).toUpperCase() !== "HTG")
    return { outcome: "CURRENCY_MISMATCH", reference: tx.reference };
  const claimed = method ? PROVIDER_OF[String(method).toLowerCase()] : null;
  if (method && claimed !== tx.provider) return { outcome: "METHOD_MISMATCH", reference: tx.reference };
  if (cents(amount) === null || cents(amount) !== cents(tx.amount))
    return { outcome: "AMOUNT_MISMATCH", reference: tx.reference, expected: tx.amount, received: amount ?? null };

  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/confirm_payment`, {
    method: "POST",
    headers: serviceHeaders(),
    body: JSON.stringify({
      p_reference: tx.reference,
      p_provider: tx.provider, // the row decides, never the caller
      p_external_ref: String(transactionId),
      p_amount: Number(tx.amount),
    }),
  });
  if (!r.ok) throw new Error(`confirm_payment HTTP ${r.status}`);
  const out = await r.json().catch(() => ({}));
  return { outcome: out?.status || "UNKNOWN", reference: tx.reference, credits_added: out?.credits_added };
}

/** A failure only ever closes a still-PENDING row, and only its own payment. */
export async function closeFailure({ reference, transactionId }) {
  const tx =
    (reference && (await findTransaction({ reference }))) ||
    (transactionId && (await findTransaction({ transactionId })));
  if (!tx) return { outcome: "UNKNOWN_REFERENCE" };
  if (tx.status !== "PENDING") return { outcome: `ALREADY_${tx.status}`, reference: tx.reference };
  if (tx.external_ref && transactionId && tx.external_ref !== String(transactionId))
    return { outcome: "TRANSACTION_MISMATCH", reference: tx.reference };
  await patchTransaction(tx.reference, { status: "FAILED" }, "PENDING");
  return { outcome: "FAILED", reference: tx.reference };
}

/** HMAC SHA256 hex of the RAW body, constant-time. Accepts "sha256=" too. */
export function validSignature(raw, header, secret) {
  if (!secret || !header) return false;
  const given = String(header).trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(given)) return false;
  const expected = createHmac("sha256", secret).update(raw).digest("hex");
  return timingSafeEqual(Buffer.from(given, "hex"), Buffer.from(expected, "hex"));
}

/**
 * Tranzak documents data.transaction_id and data.amount on webhooks; the
 * rest is read defensively (reference may sit at the top, in data, or in
 * the metadata we sent). Missing reference is fine: the transaction id was
 * stored on the row at creation.
 */
export function parseTranzakPayload(body) {
  const root = body && typeof body === "object" ? body : {};
  const data = root.data || root.payment || root.transaction || root;
  const meta = data.metadata || root.metadata || {};
  const str = (v) => (v === undefined || v === null || v === "" ? null : String(v));
  return {
    event: str(root.event || root.type || root.event_type || data.event),
    status: str(data.status || root.status),
    transactionId: str(data.transaction_id || data.transactionId || data.id || root.transaction_id),
    reference: str(data.reference || data.internal_reference || meta.reference || root.reference),
    amount: data.amount ?? root.amount ?? null,
    currency: str(data.currency || root.currency),
    method: str(data.payment_method || data.method || root.payment_method),
    paymentUrl: str(data.payment_url || data.checkout_url || data.url || root.payment_url),
  };
}

const SUCCESS = ["success", "successful", "succeeded", "completed", "complete", "paid", "approved", "confirmed"];
const FAILURE = ["failed", "failure", "cancelled", "canceled", "expired", "declined", "rejected"];
export const statusKind = (s) => {
  const v = String(s || "").toLowerCase();
  return SUCCESS.includes(v) ? "success" : FAILURE.includes(v) ? "failure" : "pending";
};

export async function tranzak(path, options = {}) {
  const r = await fetch(`${TRANZAK_BASE}${path}`, {
    ...options,
    headers: { "X-API-Key": env().apiKey, "Content-Type": "application/json", Accept: "application/json", ...(options.headers || {}) },
  });
  const body = await r.json().catch(() => null);
  return { ok: r.ok, status: r.status, body };
}
