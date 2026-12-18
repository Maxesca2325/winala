"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock3, X, XCircle } from "lucide-react";
import { LIVE, sb, useAuth } from "@/lib/backend";
import { forgetPending, readPending, verifyPayment, type PendingPayment } from "@/lib/payments";

/**
 * Back from the Tranzak page (it returns to /app). If this browser left
 * with a WN- reference, the state is checked at once and a few more times
 * -- the webhook usually lands in seconds, and the server verify recovers
 * a lost one -- the balance is re-read from the database, and the banner
 * says only what the database confirmed. No pending payment, no banner.
 */
export function PaymentReturn() {
  const { session, refreshCredits } = useAuth();
  const [pending, setPending] = useState<PendingPayment | null>(null);
  const [state, setState] = useState<"checking" | "PENDING" | "COMPLETED" | "FAILED" | "review">("checking");
  const [dismissed, setDismissed] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (!LIVE || !session || started.current) return;
    const p = readPending();
    if (!p) return;
    started.current = true;
    let alive = true;
    const delays = [0, 4000, 8000, 15000, 30000, 60000];
    (async () => {
      setPending(p);
      for (const delay of delays) {
        if (delay) await new Promise((r) => setTimeout(r, delay));
        if (!alive) return;
        const { data } = await sb().auth.getSession();
        const token = data.session?.access_token;
        if (!token) return;
        const answer = await verifyPayment(p.reference, token);
        if (!alive || !answer) continue;
        if (answer.status === "COMPLETED") {
          forgetPending();
          setState("COMPLETED");
          await refreshCredits();
          return;
        }
        if (answer.status === "FAILED") {
          forgetPending();
          setState("FAILED");
          return;
        }
        setState(answer.needs_review ? "review" : "PENDING");
        if (answer.needs_review) return;
      }
    })();
    return () => {
      alive = false;
    };
  }, [session, refreshCredits]);

  if (!pending || dismissed) return null;
  const provider = pending.provider === "NATCASH" ? "NatCash" : "MonCash";
  const done = state === "COMPLETED";
  const failed = state === "FAILED";

  return (
    <section
      role="status"
      className={`mx-auto mt-3 w-full max-w-2xl rounded-card border p-4 ${
        done ? "border-good/40 bg-good/10" : failed ? "border-bad/40 bg-bad/10" : "border-warn/40 bg-warn/10"
      }`}
    >
      <div className="flex items-start gap-3 px-1">
        {done ? (
          <CheckCircle2 size={20} className="mt-0.5 shrink-0 text-good" aria-hidden="true" />
        ) : failed ? (
          <XCircle size={20} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />
        ) : (
          <Clock3 size={20} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
        )}
        <div className="flex-1 text-sm">
          <p className="font-semibold">
            {done
              ? `Paiement confirmé : +${pending.credits} crédits`
              : failed
                ? "Paiement non abouti"
                : state === "review"
                  ? "Paiement à vérifier"
                  : "Paiement en cours de confirmation"}
          </p>
          <p className="mt-1 text-text-2">
            {done
              ? `Tes ${pending.credits} crédits sont sur ton compte, sans expiration. Référence ${pending.reference}.`
              : failed
                ? `Le paiement ${provider} ${pending.reference} n'a pas été confirmé et aucun crédit n'a été ajouté. Si de l'argent est parti de ton compte, garde cette référence et écris-nous.`
                : state === "review"
                  ? `Tranzak signale le paiement ${pending.reference} comme payé, mais un détail ne correspond pas à ta recharge. Rien n'est perdu : garde cette référence et écris-nous, on vérifie à la main.`
                  : `${pending.amount} HTG via ${provider}, référence ${pending.reference}. La confirmation prend en général quelques secondes, cette page vérifie toute seule. Ne paye pas une deuxième fois.`}
          </p>
          <Link href="/app/credits" className="mt-2 inline-block font-semibold underline">
            Voir mon solde
          </Link>
        </div>
        <button type="button" onClick={() => setDismissed(true)} aria-label="Fermer" className="p-1 text-text-3">
          <X size={18} aria-hidden="true" />
        </button>
      </div>
    </section>
  );
}
