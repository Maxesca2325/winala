"use client";

import Link from "next/link";
import { ShieldAlert, Ticket, X } from "lucide-react";
import { BetcodeBlock } from "./betcode-block";
import { BetcodeHistory } from "./betcode-history";
import { LIVE, haitiDay, haitiTime } from "@/lib/backend";
import {
  MAX_LEGS,
  clearBasket,
  combinedProbability,
  oneIn,
  removeFromBasket,
  totalOdds,
  useBasket,
} from "@/lib/basket";
import { numFr, odds as fmtOdds, pct, probText } from "@/lib/model";

/**
 * Step 7B: the person's own ticket — their selections, the honest
 * arithmetic, and (betcode-block, shared with the step-8 combos) their
 * Paryaj Lakay betcode, only when they tap the button. NO BET IS EVER
 * PLACED by Winala.
 */
export function TicketView() {
  const legs = useBasket();
  const p = combinedProbability(legs);

  return (
    <div className="space-y-3">
      <h1 className="flex items-center gap-2 px-1 pt-1 text-lg font-semibold">
        <Ticket size={20} className="text-text-2" aria-hidden="true" /> Mon betcode
      </h1>

      {legs.length === 0 ? (
        <div className="rounded-card border border-line bg-surface p-5">
          <p className="font-semibold">Ton betcode est vide.</p>
          <p className="mt-1.5 text-sm leading-snug text-text-2">
            {LIVE
              ? "Débloquer une analyse ne remplit pas le betcode tout seul. Le plus direct : ouvre « Mes analyses », touche « Choisir une sélection pour mon betcode » sous chaque équipe déjà analysée, choisis une sélection par match, puis « Générer mon betcode ». Elle apparaît ici, avec le compteur sur l'onglet Betcode. Winala ne t'impose aucune sélection."
              : "En mode démo il n'y a pas de vraies cotes : le betcode arrive avec les analyses réelles."}
          </p>
          <Link
            href="/app"
            className="mt-4 flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press"
          >
            Voir les matchs
          </Link>
          {LIVE && (
            <Link href="/app/analyses" className="mt-2 flex h-12 items-center justify-center rounded-xl border border-line font-semibold text-text-2 hover:text-text">
              Mes analyses débloquées
            </Link>
          )}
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
                    aria-label={`Retirer « ${l.label} » (${l.match_label}) de mon betcode`}
                    className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line text-text-2 hover:text-text"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-text-3">Les matchs commencés sortent du betcode automatiquement.</p>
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
              Environ <strong className="text-text">1 fois sur {numFr(oneIn(p))}</strong> selon le modèle : le produit
              des probabilités, matchs supposés indépendants. Chaque sélection ajoutée fait monter la cote et
              baisser cette probabilité — c&apos;est le vrai échange, à toi de le doser.
            </p>
          </section>

          {LIVE && <Link href="/app/analyses" className="flex h-12 items-center justify-center rounded-xl border border-line font-semibold text-text-2 hover:text-text">Ajouter depuis Mes analyses</Link>}
          <BetcodeBlock legs={legs} />
        </>
      )}

      <BetcodeHistory />

      <p className="flex items-start gap-2 rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
        <ShieldAlert size={17} className="mt-0.5 shrink-0 text-text-3" aria-hidden="true" />
        <span>
          <strong className="text-text">18+</strong> · Parier comporte des risques : ne mise que ce que tu peux
          perdre, un betcode n&apos;est jamais sûr.{" "}
          <Link href="/jeu-responsable" className="font-semibold text-accent-ink hover:underline">
            Jeu responsable
          </Link>
        </span>
      </p>
    </div>
  );
}

