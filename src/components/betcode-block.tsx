"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Check, Copy, ExternalLink, LoaderCircle, Ticket } from "lucide-react";
import { LIVE, sb, useAuth } from "@/lib/backend";
import { combinedProbability, legsSignature, totalOdds, type BasketLeg } from "@/lib/basket";
import { odds as fmtOdds } from "@/lib/model";

/**
 * The Paryaj Lakay betcode, shared by "Mon ticket" (7B, the person's own
 * selections) and the combos (step 8, the frozen legs they bought). Only
 * when the person taps the button: the service re-reads every selection at
 * Paryaj Lakay before generating anything and refuses cleanly (409, exact
 * reasons, shown as-is) if a match started or a selection vanished.
 * NO BET IS EVER PLACED by Winala: the person takes the code or the direct
 * link and decides there, on their own account.
 *
 * Callers key this block by what the legs ARE (a combo id), so a code made
 * for one set of legs never lingers under another.
 */
const BETCODE_URL = process.env.NEXT_PUBLIC_BETCODE_URL ?? "https://winala-betcode.vercel.app/api/betcode";

interface Betcode {
  code: string;
  link: string;
  total_odds: number;
  legs: { selection_id: number; odds: number }[];
  /** Legs this code was made for: a later edit must not pass as this code. */
  signature: string;
  snapshot: BasketLeg[];
}

/** Only a real Paryaj Lakay https link ever gets rendered. */
function safeLink(v: unknown): string | null {
  try {
    const u = new URL(String(v));
    return u.protocol === "https:" && (u.hostname === "paryajlakay.com" || u.hostname.endsWith(".paryajlakay.com"))
      ? u.toString()
      : null;
  } catch {
    return null;
  }
}

export function BetcodeBlock({
  legs,
  keptText = "Tes sélections sont conservées.",
  source = "personnel",
  refusalHint = "Tes sélections sont conservées : retire ou remplace la sélection concernée, puis réessaie.",
}: {
  legs: BasketLeg[];
  /** What survives a failure, said in the caller's words (ticket, combo…). */
  keptText?: string;
  /** What to do after a clean 409 refusal from the service. */
  refusalHint?: string;
  source?: "personnel" | "combo";
}) {
  const { session, ready } = useAuth();
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ error: string; reasons: string[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [betcode, setBetcode] = useState<Betcode | null>(null);
  const busy = useRef(false);

  async function generate() {
    if (busy.current || legs.length === 0) return; // double tap on slow 3G: one request
    busy.current = true;
    setPending(true);
    setRefusal(null);
    setError(null);
    try {
      const { data } = await sb().auth.getSession();
      const token = data.session?.access_token;
      if (!token) {
        setError(`Connecte-toi pour générer ton betcode. ${keptText}`);
        return;
      }
      const snapshot = legs;
      const res = await fetch(BETCODE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          legs: snapshot.map((l) => ({
            event_id: l.event_id,
            selection_id: l.selection_id,
            odds: l.odds,
            label: l.label,
          })),
        }),
        signal: AbortSignal.timeout(45_000),
      });
      const body: Record<string, unknown> = await res.json().catch(() => ({}));
      if (res.status === 409) {
        // Clean refusal from the service, shown exactly as it said it.
        setRefusal({
          error: typeof body.error === "string" ? body.error : "Sélections refusées, rien n'a été généré.",
          reasons: Array.isArray(body.reasons) ? body.reasons.map(String) : [],
        });
        return;
      }
      const code = typeof body.code === "string" && /^\d+$/.test(body.code) ? body.code : null;
      if (!res.ok || !code) {
        setError(
          typeof body.error === "string"
            ? body.error
            : `Le betcode n'a pas pu être généré. ${keptText} Réessaie dans un instant.`,
        );
        return;
      }
      // History in the database (own rows, RLS): a lost phone keeps it.
      // Best effort — a missing table (SQL not pasted yet) never hides the code.
      const uid = data.session?.user?.id;
      if (uid) sb().from("user_betcodes").insert({
        user_id: uid, code, source, legs: snapshot,
        total_odds: typeof body.total_odds === "number" ? body.total_odds : totalOdds(snapshot),
        combined_probability: Math.round(combinedProbability(snapshot) * 10000) / 10000,
        link: safeLink(body.link),
      }).then(() => window.dispatchEvent(new Event("winala-betcode-saved")));
      setBetcode({
        code,
        link: safeLink(body.link) ?? "",
        total_odds: typeof body.total_odds === "number" ? body.total_odds : totalOdds(snapshot),
        legs: Array.isArray(body.legs) ? (body.legs as Betcode["legs"]) : [],
        signature: legsSignature(snapshot),
        snapshot,
      });
    } catch {
      setError(`Connexion difficile : le betcode n'a pas pu être généré. ${keptText} Réessaie.`);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  return (
    <>
      {refusal && (
        <div role="alert" className="rounded-card border border-bad/40 bg-surface p-4">
          <p className="font-semibold text-bad">{refusal.error}</p>
          {refusal.reasons.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-text-2">
              {refusal.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-sm text-text-2">{refusalHint}</p>
        </div>
      )}
      {error && (
        <p role="alert" className="rounded-card border border-line bg-surface p-4 text-sm text-bad">
          {error}
        </p>
      )}

      {betcode && <BetcodeCard betcode={betcode} changed={legsSignature(legs) !== betcode.signature} />}

      {!LIVE ? (
        <p className="rounded-card border border-line bg-surface p-4 text-sm text-text-2">
          Mode démo : aucun betcode réel n&apos;est généré ici.
        </p>
      ) : ready && !session ? (
        <Link
          href="/connexion"
          className="flex h-14 items-center justify-center rounded-xl bg-accent px-4 text-center font-semibold text-on-accent hover:bg-accent-press"
        >
          Connecte-toi pour générer ton betcode
        </Link>
      ) : (
        <button
          type="button"
          onClick={generate}
          disabled={pending || !ready}
          className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-accent px-4 font-semibold text-on-accent transition-colors hover:bg-accent-press disabled:opacity-80"
        >
          {pending ? (
            <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
          ) : (
            <Ticket size={18} aria-hidden="true" />
          )}
          {pending ? "Vérification chez Paryaj Lakay…" : betcode ? "Régénérer mon betcode" : "Générer mon betcode Paryaj Lakay"}
        </button>
      )}
      <p className="px-1 text-xs leading-snug text-text-3">
        Générer un betcode ne place aucun pari. Tu décides ensuite, chez Paryaj Lakay,
        sur ton propre compte.
      </p>
    </>
  );
}

function BetcodeCard({ betcode, changed }: { betcode: Betcode; changed: boolean }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "manual">("idle");
  const fresh = new Map(betcode.legs.map((l) => [l.selection_id, l.odds]));
  const moved = betcode.snapshot.filter(
    (l) => fresh.has(l.selection_id) && Math.abs(fresh.get(l.selection_id)! - l.odds) > 0.001,
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(betcode.code);
      setCopied("ok");
      return;
    } catch {
      /* older browser or no permission: fall through to the textarea trick */
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = betcode.code;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      setCopied(ok ? "ok" : "manual");
    } catch {
      setCopied("manual");
    }
  }

  return (
    <section className="rounded-card border border-accent/50 bg-surface p-4" aria-label="Mon betcode Paryaj Lakay">
      <h2 className="text-sm font-semibold text-text-2">Ton betcode Paryaj Lakay</h2>
      <div className="mt-1 select-all text-center font-display text-5xl tracking-[0.12em]">{betcode.code}</div>
      <p className="mt-1 text-center text-sm text-text-2">
        Cote totale revérifiée : <strong className="text-text">{fmtOdds(betcode.total_odds)}</strong>
      </p>
      {moved.length > 0 && (
        <ul className="mt-3 space-y-1 rounded-lg bg-surface-2 px-3 py-2 text-sm text-text-2">
          {moved.map((l) => (
            <li key={l.match_id}>
              {l.label} ({l.match_label}) : cote passée de {fmtOdds(l.odds)} à {fmtOdds(fresh.get(l.selection_id)!)}.
            </li>
          ))}
        </ul>
      )}
      {changed && (
        <p role="status" className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm text-text-2">
          Les sélections ont changé depuis ce code : ce betcode correspond aux anciennes. Régénère-le pour les
          sélections actuelles.
        </p>
      )}
      <div className="mt-4 grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={copy}
          className="flex h-12 items-center justify-center gap-2 rounded-xl border border-line font-semibold hover:bg-surface-2"
        >
          {copied === "ok" ? <Check size={17} aria-hidden="true" /> : <Copy size={17} aria-hidden="true" />}
          {copied === "ok" ? "Copié" : "Copier"}
        </button>
        {betcode.link ? (
          <a
            href={betcode.link}
            target="_blank"
            rel="noopener noreferrer"
            className="flex h-12 items-center justify-center gap-2 rounded-xl bg-accent px-2 text-center text-sm font-semibold text-on-accent hover:bg-accent-press"
          >
            <ExternalLink size={16} aria-hidden="true" /> Ouvrir Paryaj Lakay
          </a>
        ) : (
          <span className="flex h-12 items-center justify-center rounded-xl bg-surface-2 px-2 text-center text-xs text-text-2">
            Entre ce code sur Paryaj Lakay
          </span>
        )}
      </div>
      {copied === "manual" && (
        <p role="status" className="mt-2 text-sm text-text-2">
          La copie automatique n&apos;a pas marché : appuie longuement sur le code pour le copier.
        </p>
      )}
      <p className="mt-3 text-xs leading-snug text-text-3">
        Aucun pari n&apos;a été placé par Winala. Les cotes peuvent encore bouger, et un match qui commence peut
        rendre le code inutilisable : vérifie tes sélections chez Paryaj Lakay avant de décider quoi que ce soit.
      </p>
    </section>
  );
}
