// Tranzak / LakayPay callback, declared in their Developer page as
// https://winala-betcode.vercel.app/api/tranzak-webhook
//
// The signature is HMAC SHA256 hex of the RAW body (X-Tranzak-Signature,
// whsec secret), so the body must arrive unparsed: bodyParser off, stream
// read by hand, constant-time comparison. An unsigned or badly signed call
// is 401 and touches nothing. A signed one is always acknowledged 200 once
// read -- retries cannot fix an unknown reference or a wrong amount, and
// crediting itself is idempotent in confirm_payment(), so a genuine retry
// of a success answers ALREADY_PROCESSED without a second credit.
// Money checks (exact amount, HTG, method, stored transaction id) live in
// lib/tranzak.js, shared with the verify fallback.
import { closeFailure, creditSuccess, env, parseTranzakPayload, statusKind, validSignature } from "../lib/tranzak.js";

export const config = { api: { bodyParser: false } };

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  if (req.method === "GET")
    return res.status(200).json({ service: "winala-tranzak-webhook", configured: Boolean(env().webhookSecret && env().serviceRole) });
  if (req.method !== "POST") return res.status(405).json({ error: "POST seulement" });
  // Not configured yet: 503, so Tranzak retries later instead of dropping it.
  if (!env().webhookSecret || !env().serviceRole)
    return res.status(503).json({ error: "Paiement en cours d'activation" });

  const raw = await rawBody(req);
  if (!validSignature(raw, req.headers["x-tranzak-signature"], env().webhookSecret))
    return res.status(401).json({ error: "Signature invalide" });

  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "Corps JSON invalide" });
  }
  const p = parseTranzakPayload(body);
  const event = String(p.event || "").toLowerCase();
  const kind = event.includes("success") || event.includes("completed") || event.includes("paid")
    ? "success"
    : event.includes("fail") || event.includes("cancel") || event.includes("expired")
      ? "failure"
      : statusKind(p.status);

  try {
    if (kind === "success") {
      const out = await creditSuccess(p);
      if (!["COMPLETED", "ALREADY_PROCESSED"].includes(out.outcome))
        console.error("tranzak webhook success NOT credited", out.outcome, out.reference || p.reference, p.transactionId);
      return res.status(200).json({ received: true, credited: out.outcome === "COMPLETED", outcome: out.outcome });
    }
    if (kind === "failure") {
      const out = await closeFailure(p);
      return res.status(200).json({ received: true, credited: false, outcome: out.outcome });
    }
    return res.status(200).json({ received: true, credited: false, outcome: "IGNORED" });
  } catch (e) {
    // Database unreachable: 500 asks Tranzak to retry; nothing was credited
    // twice, confirm_payment is idempotent when the retry lands.
    console.error("tranzak webhook error", e.message);
    return res.status(500).json({ error: "Erreur temporaire" });
  }
}
