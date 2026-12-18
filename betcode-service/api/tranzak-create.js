// Start a real pack purchase. GET says only whether payments are switched
// on (env present), so the app can show "en cours d'activation" instead of
// a broken button. POST: signed-in Winala user, pack id + MonCash/NatCash +
// the payer name Tranzak requires. The amount is never read from the
// browser: create_payment() in the database freezes price and credits from
// credit_packs on a PENDING WN-XXXXXX row (called with the USER's JWT, so
// auth.uid() and the 5-pending-per-hour guard apply), then this server asks
// Tranzak for a payment_url for exactly that row and stores Tranzak's
// transaction id on it -- which is what lets a webhook carrying only
// transaction_id + amount find its row. The API key never leaves Vercel.
import {
  METHODS, SUPABASE_PUBLISHABLE, SUPABASE_URL, cors, patchTransaction,
  parseTranzakPayload, paymentsEnabled, requireUser, tranzak,
} from "../lib/tranzak.js";

const PACKS = ["decouverte", "weekend", "pro"]; // ids only; prices are the database's

export default async function handler(req, res) {
  cors(req, res, "GET, POST, OPTIONS");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method === "GET")
    return res.status(200).json({ enabled: paymentsEnabled(), methods: ["moncash", "natcash"] });
  if (req.method !== "POST") return res.status(405).json({ error: "POST seulement" });
  if (!paymentsEnabled())
    return res.status(503).json({ code: "PAYMENTS_NOT_ENABLED", error: "Le paiement en ligne est en cours d'activation. Aucun argent n'a été débité." });

  const user = await requireUser(req);
  if (!user) return res.status(401).json({ error: "Session expirée : reconnecte-toi pour recharger." });

  const packId = String(req.body?.pack_id || "");
  const provider = String(req.body?.provider || "").toUpperCase();
  const customerName = String(req.body?.customer_name || "").trim().slice(0, 80);
  const phone = String(req.body?.customer_phone || "").replace(/[^\d+]/g, "").slice(0, 20);
  if (!PACKS.includes(packId)) return res.status(400).json({ error: "Pack inconnu." });
  if (!METHODS[provider]) return res.status(400).json({ error: "Choisis MonCash ou NatCash." });
  if (customerName.length < 2) return res.status(400).json({ error: "Écris le nom du compte qui paye." });
  if (phone && phone.replace(/\D/g, "").length < 8)
    return res.status(400).json({ error: "Ce numéro de téléphone semble incomplet." });

  // 1. The database row, with the user's own JWT: frozen price and credits.
  const created = await fetch(`${SUPABASE_URL}/rest/v1/rpc/create_payment`, {
    method: "POST",
    headers: { apikey: SUPABASE_PUBLISHABLE, Authorization: `Bearer ${user.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ p_pack_id: packId, p_provider: provider }),
  });
  const tx = await created.json().catch(() => null);
  if (!created.ok || !tx?.reference) {
    const msg = String(tx?.message || "");
    return res.status(created.status === 401 ? 401 : 400).json({
      error: msg.includes("TOO_MANY_PENDING")
        ? "Trop de paiements en attente cette heure-ci. Termine ou laisse expirer ceux en cours, puis réessaie."
        : msg.includes("PACK_NOT_FOUND")
          ? "Ce pack n'est plus proposé."
          : "La recharge n'a pas pu être préparée. Aucun argent n'a été débité, réessaie.",
    });
  }

  // 2. Tranzak, for exactly that row. Amount in real HTG, our reference,
  //    and the same reference in metadata in case the webhook echoes only it.
  let answer;
  try {
    answer = await tranzak("", {
      method: "POST",
      body: JSON.stringify({
        payment_method: METHODS[provider],
        amount: Number(tx.amount),
        currency: "HTG",
        customer_name: customerName,
        ...(user.email ? { customer_email: user.email } : {}),
        ...(phone ? { customer_phone: phone } : {}),
        description: `Winala, ${tx.credits_added} crédits (${tx.reference})`,
        reference: tx.reference,
        metadata: { reference: tx.reference, pack_id: tx.pack_id },
      }),
    });
  } catch {
    answer = { ok: false, status: 0, body: null };
  }
  const p = parseTranzakPayload(answer.body);
  const url = p.paymentUrl && /^https:\/\//.test(p.paymentUrl) ? p.paymentUrl : null;
  if (!answer.ok || answer.body?.success === false || !url) {
    // No payment page was ever shown, so nobody can pay this row: close it
    // instead of eating one of the 5 pending slots for an hour.
    await patchTransaction(tx.reference, { status: "FAILED" }, "PENDING").catch(() => {});
    console.error("tranzak create refused", answer.status, tx.reference);
    return res.status(502).json({
      error: "Le service de paiement n'a pas ouvert la page de paiement. Aucun argent n'a été débité, réessaie dans un moment.",
    });
  }
  if (p.transactionId)
    await patchTransaction(tx.reference, { external_ref: p.transactionId }, "PENDING").catch((e) =>
      console.error("tranzak id not stored", tx.reference, e.message));

  return res.status(200).json({
    payment_url: url,
    reference: tx.reference,
    amount: Number(tx.amount),
    credits_added: tx.credits_added,
    provider: tx.provider,
  });
}
