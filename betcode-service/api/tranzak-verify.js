// The safety net when a webhook is lost or slow: the app, back from the
// Tranzak page, asks here about ITS OWN reference. The row must belong to
// the signed-in user; Tranzak is then read by reference (then by stored
// transaction id), and a success goes through the exact same checks and
// the same idempotent confirm_payment() as the webhook -- so verify and
// webhook racing each other still credit once. Nothing here trusts the
// browser beyond "which of my references".
import {
  closeFailure, cors, creditSuccess, findTransaction, parseTranzakPayload,
  paymentsEnabled, requireUser, statusKind, tranzak,
} from "../lib/tranzak.js";

export default async function handler(req, res) {
  cors(req, res);
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST seulement" });
  if (!paymentsEnabled())
    return res.status(503).json({ code: "PAYMENTS_NOT_ENABLED", error: "Le paiement en ligne est en cours d'activation." });

  const user = await requireUser(req);
  if (!user) return res.status(401).json({ error: "Session expirée : reconnecte-toi." });
  const reference = String(req.body?.reference || "").trim();
  if (!/^WN-[A-Za-z0-9-]{4,40}$/.test(reference)) return res.status(400).json({ error: "Référence invalide." });

  let tx;
  try {
    tx = await findTransaction({ reference });
  } catch {
    return res.status(502).json({ error: "Vérification impossible pour le moment, réessaie." });
  }
  if (!tx || tx.user_id !== user.id) return res.status(404).json({ error: "Paiement introuvable sur ton compte." });
  const view = (status, extra = {}) =>
    res.status(200).json({ status, reference: tx.reference, amount: Number(tx.amount), credits_added: tx.credits_added, provider: tx.provider, ...extra });
  if (tx.status !== "PENDING") return view(tx.status);

  // Still pending here: ask Tranzak what it knows.
  let p = null;
  for (const path of [
    `/reference/${encodeURIComponent(tx.reference)}`,
    ...(tx.external_ref ? [`/${encodeURIComponent(tx.external_ref)}`] : []),
  ]) {
    const answer = await tranzak(path).catch(() => null);
    if (answer?.ok && answer.body) {
      const parsed = parseTranzakPayload(answer.body);
      if (parsed.status || parsed.transactionId) { p = parsed; break; }
    }
  }
  if (!p) return view("PENDING");

  const kind = statusKind(p.status);
  try {
    if (kind === "success") {
      const out = await creditSuccess({
        reference: tx.reference,
        transactionId: p.transactionId || tx.external_ref,
        amount: p.amount,
        currency: p.currency,
        method: p.method,
      });
      if (["COMPLETED", "ALREADY_PROCESSED"].includes(out.outcome)) return view("COMPLETED");
      // Paid at Tranzak but incoherent here (amount, method…): never a fake
      // success, never a silent loss -- the app tells the user to keep the
      // reference, and the row stays PENDING for a human.
      console.error("tranzak verify success NOT credited", out.outcome, tx.reference);
      return view("PENDING", { needs_review: true });
    }
    if (kind === "failure") {
      await closeFailure({ reference: tx.reference, transactionId: p.transactionId || tx.external_ref });
      return view("FAILED");
    }
  } catch (e) {
    console.error("tranzak verify error", e.message);
  }
  return view("PENDING");
}
