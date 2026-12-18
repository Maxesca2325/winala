"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, LoaderCircle, LockOpen, Ticket, TriangleAlert, X } from "lucide-react";
import { haitiDay, haitiTime, sb, useAuth, type Analysis, type MatchCard } from "@/lib/backend";
import {
  batchHref,
  batchPosition,
  reduceToBalance,
  runBatchUnlock,
  summarize,
  type BatchOutcome,
  type UnlockAttempt,
} from "@/lib/batch-unlock-core";
import { useBasket } from "@/lib/basket";

/**
 * Step 7B, several matches at once (asked for while testing): the sticky
 * summary bar under the match list, and the honest report afterwards.
 *
 * There is no batch RPC, so this sends unlock_match once per closed match,
 * in kickoff order, and says exactly what came back — see
 * lib/batch-unlock-core for the sequence rules. The balance shown after is
 * always re-read from the database, never computed here: on a slow
 * connection only the database knows what was charged.
 */

export interface BatchReport {
  outcomes: BatchOutcome[];
  /** Balance re-read after the sequence, null when it could not be read. */
  balance: number | null;
  /** False when everything was already open or offered: nothing was sent. */
  paid: boolean;
}

const creditsText = (n: number) => `${n} crédit${n > 1 ? "s" : ""}`;
const matchesText = (n: number) => `${n} match${n > 1 ? "s" : ""}`;

/** Refusals the database names; anything else is a lost answer, not a no. */
const KNOWN = [
  "INSUFFICIENT_CREDITS",
  "MATCH_NOT_AVAILABLE",
  "ANALYSIS_NOT_READY",
  "NOT_AUTHENTICATED",
  "MATCH_NOT_FOUND",
  "PROFILE_NOT_FOUND",
];

const REASONS: Record<string, string> = {
  INSUFFICIENT_CREDITS: "solde insuffisant au moment du déblocage",
  MATCH_NOT_AVAILABLE: "match commencé ou plus disponible",
  ANALYSIS_NOT_READY: "analyse pas encore prête",
  NOT_AUTHENTICATED: "session expirée, reconnecte-toi",
  MATCH_NOT_FOUND: "match introuvable",
  PROFILE_NOT_FOUND: "compte introuvable",
  CONNECTION: "connexion coupée, rien n'a été débloqué pour ce match",
};

async function unlockOne(id: string): Promise<UnlockAttempt> {
  const { data, error } = await sb().rpc("unlock_match", { p_match_id: id, p_type: "STANDARD" });
  if (error) return { ok: false, code: KNOWN.find((k) => error.message?.includes(k)) ?? null };
  const charged = (data as Analysis | null)?.charged;
  // An answer without its amount proves nothing: let the check decide.
  return typeof charged === "number" ? { ok: true, charged } : { ok: false, code: null };
}

async function verifyOne(id: string): Promise<"open" | "locked" | null> {
  const { data, error } = await sb().rpc("match_card", { p_match_id: id });
  const card = ((data as MatchCard[] | null) ?? [])[0];
  if (error || !card) return null;
  return card.unlocked || card.is_free ? "open" : "locked";
}

export function BatchBar({
  cards,
  onClear,
  onReduce,
  onPending,
  onDone,
}: {
  cards: MatchCard[];
  onClear: () => void;
  onReduce: (kept: MatchCard[]) => void;
  onPending: (pending: boolean) => void;
  onDone: (report: BatchReport) => void;
}) {
  const { session, credits, balance: split, refreshCredits } = useAuth();
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [progress, setProgress] = useState<[number, number] | null>(null);
  const busy = useRef(false);
  const s = summarize(cards, credits);
  const kept = credits === null ? [] : reduceToBalance(cards, credits);

  async function run() {
    if (busy.current || !session) return; // double tap on slow 3G: one sequence only
    if (s.total > 0 && (credits === null || (s.missing ?? 0) > 0)) return;
    if (step === "idle" && s.total > 0) {
      setStep("confirm");
      return;
    }
    busy.current = true;
    setStep("pending");
    onPending(true);
    try {
      const outcomes = await runBatchUnlock(cards, {
        unlock: unlockOne,
        verify: verifyOne,
        onProgress: (current, paidTotal) => setProgress([current, paidTotal]),
      });
      let balance: number | null = credits;
      if (s.paid > 0) {
        // The real balance, re-read: partial refusals and lost answers
        // make any local arithmetic a guess. refreshCredits reads the
        // step-10 total (daily + permanent), old column until then.
        balance = await refreshCredits();
      }
      onDone({ outcomes, balance, paid: s.paid > 0 });
    } finally {
      busy.current = false;
      onPending(false);
    }
  }

  const zero = [
    s.already > 0 ? `${s.already} déjà débloqué${s.already > 1 ? "s" : ""}` : null,
    s.free > 0 ? `${s.free} offert${s.free > 1 ? "s" : ""}` : null,
  ].filter(Boolean);

  return (
    <div className="sticky bottom-[calc(4rem+env(safe-area-inset-bottom))] z-20 rounded-card border border-accent/40 bg-surface p-4 shadow-[0_16px_40px_-16px_rgb(0_0_0/0.55)]">
      <div className="flex items-baseline justify-between gap-3">
        <p className="font-semibold">
          {matchesText(s.matches)} <span className="text-text-3">·</span>{" "}
          <span className="font-display text-lg">{s.total}</span> crédit{s.total > 1 ? "s" : ""}
        </p>
        {step !== "pending" && (
          <button type="button" onClick={onClear} className="shrink-0 text-sm font-semibold text-text-2 hover:text-text">
            Tout effacer
          </button>
        )}
      </div>
      <p className="mt-1 text-sm leading-snug text-text-2">
        {s.paid > 0
          ? `${s.paid} analyse${s.paid > 1 ? "s" : ""} à 1 crédit${zero.length ? `, ${zero.join(" et ")} à 0` : ""}.`
          : `${zero.join(" et ")} : aucun crédit à payer.`}{" "}
        {credits === null
          ? "Lecture de ton solde…"
          : s.total === 0
            ? `Solde : ${creditsText(credits)}.`
            : (s.missing ?? 0) > 0
              ? `Solde : ${creditsText(credits)}.`
              : `Solde ${credits}, il restera ${s.after}.`}
      </p>

      {step === "pending" ? (
        <p role="status" className="mt-3 flex items-center gap-2 rounded-xl bg-surface-2 px-4 py-3.5 text-sm font-semibold">
          <LoaderCircle size={18} className="shrink-0 animate-spin" aria-hidden="true" />
          <span>
            {progress ? `Déblocage ${progress[0]} sur ${progress[1]}…` : "Déblocage…"}{" "}
            <span className="font-normal text-text-2">Ne ferme pas la page, chaque match est débité une seule fois.</span>
          </span>
        </p>
      ) : (s.missing ?? 0) > 0 ? (
        <div className="mt-3 space-y-2">
          <p className="text-sm font-semibold text-bad">
            Il te manque {creditsText(s.missing!)} pour ce lot. Rien n&apos;a été débité.
          </p>
          <div className="flex gap-2">
            {kept.length > 0 && (
              <button
                type="button"
                onClick={() => onReduce(kept)}
                className="h-12 flex-1 rounded-xl border border-line px-3 text-sm font-semibold text-text-2 hover:text-text"
              >
                Réduire à mon solde ({matchesText(kept.length)})
              </button>
            )}
            <Link
              href="/app/credits"
              className="flex h-12 flex-1 items-center justify-center rounded-xl bg-accent px-3 text-sm font-semibold text-on-accent hover:bg-accent-press"
            >
              Recharger
            </Link>
          </div>
          <p className="text-xs text-text-3">
            Tu peux aussi décocher les matchs que tu veux laisser de côté.
            {split !== null && " Tes 3 crédits gratuits reviennent à minuit, heure d'Haïti."}
          </p>
        </div>
      ) : step === "confirm" ? (
        <div className="mt-3 space-y-2">
          <p className="text-sm leading-snug text-text-2">
            {creditsText(s.total)} {s.total > 1 ? "seront débités" : "sera débité"}, 1 par match encore fermé, dans
            l&apos;ordre des coups d&apos;envoi. Un match refusé en cours de route (commencé, analyse pas prête) ne te
            coûte rien, et je te dirai exactement lesquels sont ouverts.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={run}
              className="flex h-14 flex-1 items-center justify-between gap-3 rounded-xl bg-accent px-4 font-semibold text-on-accent transition-colors hover:bg-accent-press"
            >
              <span>Confirmer le débit</span>
              <span className="font-display text-lg">{s.total} cr</span>
            </button>
            <button
              type="button"
              onClick={() => setStep("idle")}
              className="h-14 rounded-xl border border-line px-4 text-sm font-semibold text-text-2 hover:text-text"
            >
              Retour
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={run}
          disabled={s.total > 0 && credits === null}
          className="mt-3 flex h-14 w-full items-center justify-between gap-3 rounded-xl bg-accent px-4 font-semibold text-on-accent transition-colors hover:bg-accent-press disabled:opacity-60"
        >
          <span className="flex items-center gap-2">
            <LockOpen size={18} aria-hidden="true" />
            {s.total === 0
              ? s.matches > 1
                ? "Ouvrir ces analyses"
                : "Ouvrir cette analyse"
              : s.matches > 1
                ? `Analyser ces ${s.matches} matchs`
                : "Analyser ce match"}
          </span>
          <span className="font-display text-lg">{s.total} cr</span>
        </button>
      )}
    </div>
  );
}

export function BatchResults({
  report, onClose }: { report: BatchReport; onClose: () => void }) {
  const legs = useBasket();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "start" });
  }, []);

  const open = report.outcomes.filter((o) => o.state === "open");
  const rest = report.outcomes.filter((o) => o.state !== "open");
  const ids = open.map((o) => o.card.id);
  const ambiguous = report.outcomes.some((o) => o.state === "unknown" || (o.state === "open" && o.charged === null));
  const debited = open.reduce((n, o) => n + (o.charged ?? 0), 0);

  return (
    <section
      ref={ref}
      aria-label="Résultat du déblocage"
      className="scroll-mt-16 rounded-card border border-accent/40 bg-surface p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 className="flex items-center gap-2 font-semibold">
          <LockOpen size={18} className="shrink-0 text-good" aria-hidden="true" />
          {open.length === 0
            ? "Aucune analyse ouverte"
            : rest.length === 0
              ? open.length > 1
                ? `Tes ${open.length} analyses sont ouvertes`
                : "Ton analyse est ouverte"
              : `${open.length} analyse${open.length > 1 ? "s" : ""} ouverte${open.length > 1 ? "s" : ""} sur ${report.outcomes.length}`}
        </h2>
        <button type="button" onClick={onClose} aria-label="Fermer ce récapitulatif" className="-m-1 shrink-0 p-1.5 text-text-2 hover:text-text">
          <X size={16} />
        </button>
      </div>
      <p className="mt-1.5 text-sm leading-snug text-text-2">
        {!report.paid
          ? "Aucun crédit débité."
          : report.balance === null
            ? "Ton solde n'a pas pu être relu (connexion). Vérifie-le dans Crédits avant de débloquer autre chose : un match déjà ouvert ne te sera jamais débité deux fois."
            : ambiguous
              ? `Solde relu sur ton compte : ${creditsText(report.balance)}. C'est lui qui fait foi, une réponse s'est perdue en route.`
              : `${debited === 0 ? "Aucun crédit débité" : `${creditsText(debited)} ${debited > 1 ? "débités" : "débité"}`}. Solde relu sur ton compte : ${creditsText(report.balance)}.`}
      </p>

      {open.length > 0 && (
        <>
          <ul className="mt-2 divide-y divide-line">
            {open.map((o, i) => (
              <li key={o.card.id}>
                <Link href={batchHref(o.card.id, ids)} className="-mx-1 flex items-center gap-3 rounded-lg px-1 py-3 hover:bg-surface-2">
                  <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-surface-3 text-xs font-bold">{i + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.95rem] font-semibold">
                      {o.card.home_team} – {o.card.away_team}
                    </span>
                    <span className="block truncate text-sm text-text-2">
                      {o.card.league_name} · <span className="capitalize">{haitiDay(o.card.kickoff_time)}</span> ·{" "}
                      {haitiTime(o.card.kickoff_time)}
                    </span>
                  </span>
                  <span className="shrink-0 text-xs font-semibold text-text-3">
                    {o.kind === "already"
                      ? "Déjà débloqué"
                      : o.kind === "free"
                        ? "Offert"
                        : o.charged === null
                          ? "Ouvert"
                          : `${o.charged} cr`}
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden="true" />
                </Link>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex gap-2">
            <Link
              href={batchHref(ids[0], ids)}
              className="flex h-12 flex-1 items-center justify-center rounded-xl bg-accent px-3 text-sm font-semibold text-on-accent hover:bg-accent-press"
            >
              {open.length > 1 ? "Commencer la première" : "Voir l'analyse"}
            </Link>
            {legs.length > 0 && (
              <Link href="/app/ticket" className="flex h-12 items-center justify-center gap-1.5 rounded-xl border border-line px-4 text-sm font-semibold text-text-2 hover:text-text">
                <Ticket size={16} aria-hidden="true" /> Mon betcode ({legs.length})
              </Link>
            )}
          </div>
          {open.length > 1 && (
            <p className="mt-2 text-xs text-text-3">
              Dans chaque analyse, « Suivante » t&apos;emmène à la prochaine du lot. Tes sélections Paryaj Lakay
              s&apos;ajoutent au même betcode, avec le bouton « Ajouter à mon betcode » dans chaque analyse.
            </p>
          )}
        </>
      )}

      {rest.length > 0 && (
        <ul className="mt-3 space-y-2 border-t border-line pt-3">
          {rest.map((o) => (
            <li key={o.card.id} className="flex gap-2 text-sm leading-snug">
              <TriangleAlert size={16} className="mt-0.5 shrink-0 text-bad" aria-hidden="true" />
              <span>
                <Link href={`/app/match?id=${encodeURIComponent(o.card.id)}`} className="font-semibold underline-offset-2 hover:underline">
                  {o.card.home_team} – {o.card.away_team}
                </Link>{" "}
                <span className="text-text-2">
                  {o.state === "unknown"
                    ? ": réponse perdue et vérification impossible, on ne sait pas encore s'il est débloqué. Rouvre-le dans un instant, il ne te sera jamais débité deux fois."
                    : o.state === "skipped"
                      ? `: non tenté (${REASONS[o.code] ?? "séquence arrêtée"}). Rien n'a été débité pour ce match.`
                      : o.state === "refused"
                        ? `: refusé, ${REASONS[o.code] ?? "raison inconnue"}. Rien n'a été débité pour ce match.`
                        : ""}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/**
 * Walking a lot, on the match page. The lot travels in the URL (repeated
 * `lot` params), so the walk survives a reload, the back button and the
 * static hosting — no state to lose between two analyses.
 */
export function BatchNav({ id, lot }: { id: string; lot: string[] }) {
  const p = batchPosition(id, lot);
  if (!p) return null;
  const arrow = "flex h-9 shrink-0 items-center gap-0.5 rounded-lg border border-line px-2.5 text-sm font-semibold";
  return (
    <nav aria-label="Ton lot d'analyses" className="flex items-center gap-2 rounded-card border border-line bg-surface px-3 py-2">
      {p.prev ? (
        <Link href={batchHref(p.prev, p.ids)} className={`${arrow} text-text-2 hover:text-text`}>
          <ChevronLeft size={16} aria-hidden="true" /> Précédente
        </Link>
      ) : (
        <span className={`${arrow} text-text-3 opacity-50`} aria-disabled="true">
          <ChevronLeft size={16} aria-hidden="true" /> Précédente
        </span>
      )}
      <span className="flex-1 text-center text-sm font-semibold" aria-label={`Analyse ${p.index + 1} sur ${p.total}`}>
        {p.index + 1} <span className="font-normal text-text-2">sur {p.total}</span>
      </span>
      {p.next ? (
        <Link href={batchHref(p.next, p.ids)} className={`${arrow} text-text-2 hover:text-text`}>
          Suivante <ChevronRight size={16} aria-hidden="true" />
        </Link>
      ) : (
        <span className={`${arrow} text-text-3 opacity-50`} aria-disabled="true">
          Suivante <ChevronRight size={16} aria-hidden="true" />
        </span>
      )}
    </nav>
  );
}

/** After the analysis and its Paryaj Lakay selections: the next one, or the ticket. */
export function BatchFooter({
  id, lot }: { id: string; lot: string[] }) {
  const legs = useBasket();
  const p = batchPosition(id, lot);
  if (!p) return null;
  if (!p.next) {
    return (
      <div className="rounded-card border border-line bg-surface p-4">
        <p className="text-sm text-text-2">{legs.length > 0 ? `C'était la dernière analyse du lot. ${legs.length} sélection${legs.length > 1 ? "s" : ""} t'attend${legs.length > 1 ? "ent" : ""} dans ton betcode.` : "C'était la dernière analyse du lot, et ton betcode est encore vide : débloquer ne le remplit pas tout seul. Remonte dans une analyse et touche « Ajouter à mon betcode » sur les sélections que tu choisis."}</p>
        <div className="mt-3 flex gap-2">
          <Link
            href="/app/ticket"
            className="flex h-12 flex-1 items-center justify-center gap-1.5 rounded-xl bg-accent px-3 text-sm font-semibold text-on-accent hover:bg-accent-press"
          >
            <Ticket size={16} aria-hidden="true" /> {legs.length > 0 ? `Voir mon betcode (${legs.length})` : "Mon betcode"}
          </Link>
          <Link
            href="/app"
            className="flex h-12 items-center justify-center rounded-xl border border-line px-4 text-sm font-semibold text-text-2 hover:text-text"
          >
            Matchs
          </Link>
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2">
      <Link
        href={batchHref(p.next, p.ids)}
        className="flex h-14 flex-1 items-center justify-center gap-1 rounded-xl bg-accent px-3 font-semibold text-on-accent hover:bg-accent-press"
      >
        Analyse suivante ({p.index + 2} sur {p.total}) <ChevronRight size={18} aria-hidden="true" />
      </Link>
      <Link
        href="/app/ticket"
        aria-label="Mon betcode"
        className="flex h-14 items-center justify-center gap-1.5 rounded-xl border border-line px-4 text-sm font-semibold text-text-2 hover:text-text"
      >
        <Ticket size={16} aria-hidden="true" /> Betcode{legs.length > 0 ? ` (${legs.length})` : ""}
      </Link>
    </div>
  );
}
