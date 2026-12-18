"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Plus, Ticket, X } from "lucide-react";
import { haitiDay, haitiTime } from "@/lib/backend";
import { MAX_LEGS, addToBasket, removeFromBasket, useBasket } from "@/lib/basket";
import { odds as fmtOdds, pct, type ParyajBlock, type ParyajSelection } from "@/lib/model";

/**
 * Step 7B, on an UNLOCKED analysis only (match-view mounts this solely when
 * the locked content carries its paryaj block and the match has not started):
 * the real Paryaj Lakay selections, the person's own choice, one per match.
 * Winala suggests no ticket here — every selection is listed, with the model
 * probability next to the real odds, and the person picks or picks nothing.
 */

// Readable order, keys exactly as the model records them (tickets.py LABELS).
const GROUPS: { title: string; keys: string[] }[] = [
  { title: "Résultat", keys: ["1x2:1", "1x2:x", "1x2:2"] },
  { title: "Double chance", keys: ["dc:1x", "dc:12", "dc:x2"] },
  {
    title: "Buts",
    keys: [
      "goals:over_1.5", "goals:under_1.5",
      "goals:over_2.5", "goals:under_2.5",
      "goals:over_3.5", "goals:under_3.5",
    ],
  },
  { title: "Les deux équipes marquent", keys: ["btts:yes", "btts:no"] },
];

export function ParyajSelections({
  matchId,
  home,
  away,
  paryaj,
  compact = false,
}: {
  matchId: string;
  home: string;
  away: string;
  paryaj: ParyajBlock;
  compact?: boolean;
}) {
  const legs = useBasket();
  const [notice, setNotice] = useState<string | null>(null);
  const mine = legs.find((l) => l.match_id === matchId);
  const byKey = new Map(paryaj.selections.map((s) => [s.key, s]));
  const known = new Set(GROUPS.flatMap((g) => g.keys));
  const groups = [
    ...GROUPS.map((g) => ({
      title: g.title,
      selections: g.keys.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : [])),
    })),
    { title: "Autres", selections: paryaj.selections.filter((s) => !known.has(s.key)) },
  ].filter((g) => g.selections.length > 0);
  if (groups.length === 0) return null;

  const hint = (s: ParyajSelection) =>
    s.key === "dc:1x"
      ? `${home} gagne ou nul`
      : s.key === "dc:x2"
        ? `nul ou ${away} gagne`
        : s.key === "dc:12"
          ? `un vainqueur, pas de nul`
          : null;

  function pick(s: ParyajSelection) {
    const r = addToBasket({
      match_id: matchId,
      event_id: paryaj.event_id,
      selection_id: s.selection_id,
      label: s.label,
      match_label: `${home} – ${away}`,
      kickoff_utc: paryaj.kickoff_utc,
      odds: s.odds,
      probability: s.probability,
    });
    setNotice(
      r.ok
        ? r.replaced
          ? `Sélection remplacée : une seule par match, c'est « ${s.label} » maintenant.`
          : `✓ « ${s.label} » ajoutée à ton betcode (${r.legs.length} sélection${r.legs.length > 1 ? "s" : ""}). Touche « Voir mon betcode » en bas pour générer ton code, ou continue avec un autre match.`
        : r.reason === "FULL"
          ? `Ton betcode a déjà ${MAX_LEGS} sélections, le maximum. Retire-en une pour ajouter celle-ci.`
          : r.reason === "STARTED"
            ? "Ce match vient de commencer : il ne peut plus entrer dans ton betcode."
            : "Cette sélection n'est plus utilisable.",
    );
  }

  return (
    <section id={compact ? undefined : "betcode"} className={compact ? "scroll-mt-20" : "scroll-mt-20 rounded-card border border-line bg-surface p-4"} aria-label="Sélections Paryaj Lakay">
      {!compact && <><h2 className="flex items-center gap-2 font-semibold">
        <Ticket size={18} className="text-text-2" aria-hidden="true" /> Mon betcode, mon choix
      </h2>
      <p className="mt-1.5 text-sm leading-snug text-text-2">
        Les vraies sélections Paryaj Lakay de ce match, avec la probabilité du modèle. Ajoute celle que
        tu veux, ou aucune : une seule par match. Débloquer une analyse ne remplit pas le betcode tout seul, c&apos;est ce bouton « Ajouter » qui le fait.
      </p>
      <p className="mt-1.5 text-xs leading-snug text-text-3">
        {paryaj.odds_read_at ? (
          <>
            Cotes lues chez Paryaj Lakay le <span className="capitalize">{haitiDay(paryaj.odds_read_at)}</span> à{" "}
            {haitiTime(paryaj.odds_read_at)} (heure d&apos;Haïti).
          </>
        ) : (
          <>Cotes Paryaj Lakay enregistrées avec l&apos;analyse.</>
        )}{" "}
        Elles peuvent avoir bougé depuis : elles sont revérifiées au moment de générer ton betcode.
      </p></>}

      {notice && (
        <p role="status" className="mt-3 rounded-lg bg-surface-2 px-3 py-2 text-sm text-text-2">
          {notice}
        </p>
      )}

      {groups.map((g) => (
        <div key={g.title} className="mt-4">
          <h3 className="text-xs font-semibold uppercase tracking-[0.06em] text-text-3">{g.title}</h3>
          <ul className="mt-1.5 divide-y divide-line">
            {g.selections.map((s) => {
              const inTicket = mine?.selection_id === s.selection_id;
              return (
                <li key={s.key} className="flex items-center gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="text-[0.95rem] font-semibold leading-tight">{s.label}</div>
                    <div className="mt-0.5 text-xs text-text-2">
                      {hint(s) ? `${hint(s)} · ` : ""}modèle : {pct(s.probability)}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-display text-lg leading-none">{fmtOdds(s.odds)}</div>
                    <div className="mt-0.5 text-[0.68rem] text-text-3">cote</div>
                  </div>
                  {inTicket ? (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span className="flex h-10 items-center gap-1 rounded-xl bg-accent/10 px-2.5 text-xs font-semibold text-accent-ink">
                        <Check size={15} aria-hidden="true" /> Dans mon betcode
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          removeFromBasket(matchId);
                          setNotice(null);
                        }}
                        aria-label={`Retirer « ${s.label} » de mon betcode`}
                        className="grid h-10 w-10 place-items-center rounded-xl border border-line text-text-2 hover:text-text"
                      >
                        <X size={16} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => pick(s)}
                      className="flex h-10 shrink-0 items-center gap-1 rounded-xl border border-line px-2.5 text-xs font-semibold hover:bg-surface-2"
                    >
                      <Plus size={15} aria-hidden="true" />
                      {mine ? "Remplacer" : "Ajouter à mon betcode"}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {!compact && legs.length > 0 && (
        <Link
          href="/app/ticket"
          className="mt-4 flex h-12 items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press"
        >
          <Ticket size={17} aria-hidden="true" />
          Voir mon betcode ({legs.length} sélection{legs.length > 1 ? "s" : ""})
        </Link>
      )}
    </section>
  );
}
