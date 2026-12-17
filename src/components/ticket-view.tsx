"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { Check, Copy, ExternalLink, LoaderCircle, ShieldAlert, Ticket, X } from "lucide-react";
import { LIVE, haitiDay, haitiTime, sb, useAuth } from "@/lib/backend";
import {
  MAX_LEGS,
  clearBasket,
  combinedProbability,
  legsSignature,
  oneIn,
  removeFromBasket,
  totalOdds,
  useBasket,
  type BasketLeg,
} from "@/lib/basket";
import { odds as fmtOdds, pct } from "@/lib/model";

/**
 * Step 7B: the person's own ticket and, only when they tap the button,
 * their Paryaj Lakay betcode. The service re-reads every selection at
 * Paryaj Lakay before generating anything and refuses cleanly (409, exact
 * reasons, shown as-is) if a match started or a selection vanished.
 * NO BET IS EVER PLACED by Winala: the person takes the code or the direct
 * link and decides there, on their own account.
 */
const BETCODE_URL = process.env.NEXT_PUBLIC_BETCODE_URL ?? "https://winala-betcode.vercel.app/api/betcode";

interface Betcode {
  code: string;
  link: string;
  total_odds: number;
  legs: { selection_id: number; odds: number }[];
  /** Ticket this code was made for: a later edit must not pass as this code. */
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

/** "35 %", "4,2 %", "0,35 %" — small probabilities stay readable, not "0 %". */
function probText(p: number) {
  if (p >= 0.1) return pct(p);
  const digits = p >= 0.01 ? 1 : 2;
  return `${(p * 100).toFixed(digits).replace(".", ",")} %`;
}

const num = (x: number) => String(x).replace(".", ",");

export function TicketView() {
  const legs = useBasket();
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
        setError("Connecte-toi pour générer ton betcode. Ton ticket est conservé.");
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
          error: typeof body.error === "string" ? body.error : "Ticket refusé, rien n'a été généré.",
          reasons: Array.isArray(body.reasons) ? body.reasons.map(String) : [],
        });
        return;
      }
      const code = typeof body.code === "string" && /^\d+$/.test(body.code) ? body.code : null;
      if (!res.ok || !code) {
        setError(
          typeof body.error === "string"
            ? body.error
            : "Le betcode n'a pas pu être généré. Ton ticket est conservé, réessaie dans un instant.",
        );
        return;
      }
      setBetcode({
        code,
        link: safeLink(body.link) ?? "",
        total_odds: typeof body.total_odds === "number" ? body.total_odds : totalOdds(snapshot),
        legs: Array.isArray(body.legs) ? (body.legs as Betcode["legs"]) : [],
        signature: legsSignature(snapshot),
        snapshot,
      });
    } catch {
      setError("Connexion difficile : le betcode n'a pas pu être généré. Ton ticket est conservé, réessaie.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const p = combinedProbability(legs);

  return (
    <div className="space-y-3">
      <h1 className="flex items-center gap-2 px-1 pt-1 text-lg font-semibold">
        <Ticket size={20} className="text-text-2" aria-hidden="true" /> Mon ticket
      </h1>

      {legs.length === 0 ? (
        <div className="rounded-card border border-line bg-surface p-5">
          <p className="font-semibold">Ton ticket est vide.</p>
          <p className="mt-1.5 text-sm leading-snug text-text-2">
            {LIVE
              ? "Débloque l'analyse d'un match, regarde les vraies cotes Paryaj Lakay, et ajoute les sélections que tu choisis toi-même. Winala ne t'impose aucun ticket."
              : "En mode démo il n'y a pas de vraies cotes : le ticket et le betcode arrivent avec les analyses réelles."}
          </p>
          <Link
            href="/app"
            className="mt-4 flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press"
          >
            Voir les matchs
          </Link>
        </div>
      ) : (
        <>
          <section className="rounded-card border border-line bg-surface p-4" aria-label="Mes sélections">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="font-semibold">
                {legs.length} sélection{legs.length > 1 ? "s" : ""}{" "}
                <span className="text-sm font-normal text-text-3">/ {MAX_LEGS} max</span>
              </h2>
              <button
                type="button"
                onClick={clearBasket}
                className="shrink-0 text-sm font-semibold text-text-2 hover:text-text"
              >
                Tout vider
              </button>
            </div>
            <ul className="mt-1 divide-y divide-line">
              {legs.map((l) => (
                <li key={l.match_id} className="flex items-center gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    <Link
                      href={`/app/match?id=${encodeURIComponent(l.match_id)}`}
                      className="text-xs font-semibold text-text-2 hover:text-text"
                    >
                      {l.match_label}
                    </Link>
                    <div className="text-[0.95rem] font-semibold leading-tight">{l.label}</div>
                    <div className="mt-0.5 text-xs text-text-2">
                      <span className="capitalize">{haitiDay(l.kickoff_utc)}</span> · {haitiTime(l.kickoff_utc)} ·
                      modèle : {pct(l.probability)}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-display text-lg leading-none">{fmtOdds(l.odds)}</div>
                    <div className="mt-0.5 text-[0.68rem] text-text-3">cote</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeFromBasket(l.match_id)}
                    aria-label={`Retirer « ${l.label} » (${l.match_label}) de mon ticket`}
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line text-text-2 hover:text-text"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-3">Les matchs commencés sortent du ticket automatiquement.</p>
          </section>

          <section className="rounded-card border border-line bg-surface p-4" aria-label="Cote totale et probabilité">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-xs text-text-2">Cote totale</div>
                <div className="font-display text-3xl leading-tight">{fmtOdds(totalOdds(legs))}</div>
              </div>
              <div>
                <div className="text-xs text-text-2">Probabilité de tout passer</div>
                <div className="font-display text-3xl leading-tight">{probText(p)}</div>
              </div>
            </div>
            <p className="mt-2 text-sm leading-snug text-text-2">
              Environ <strong className="text-text">1 fois sur {num(oneIn(p))}</strong> selon le modèle : le produit
              des probabilités, matchs supposés indépendants. Chaque sélection ajoutée fait monter la cote et
              baisser cette probabilité — c&apos;est le vrai échange, à toi de le doser.
            </p>
          </section>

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
              <p className="mt-2 text-sm text-text-2">
                Ton ticket est conservé : retire ou remplace la sélection concernée, puis réessaie.
              </p>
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
      )}

      <p className="flex items-start gap-2 rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
        <ShieldAlert size={17} className="mt-0.5 shrink-0 text-text-3" aria-hidden="true" />
        <span>
          <strong className="text-text">18+</strong> · Parier comporte des risques : ne mise que ce que tu peux
          perdre, un ticket n&apos;est jamais sûr.{" "}
          <Link href="/jeu-responsable" className="font-semibold text-accent-ink hover:underline">
            Jeu responsable
          </Link>
        </span>
      </p>
    </div>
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
          Ton ticket a changé depuis ce code : ce betcode correspond à l&apos;ancien ticket. Régénère-le pour le
          ticket actuel.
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
        rendre le code inutilisable : vérifie ton ticket chez Paryaj Lakay avant de décider quoi que ce soit.
      </p>
    </section>
  );
}
