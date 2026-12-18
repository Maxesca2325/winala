"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, History, LockOpen, Ticket } from "lucide-react";
import { Crest } from "./analysis";
import { LIVE, haitiDay, haitiTime, sb, teamFromName, useAuth, type Analysis } from "@/lib/backend";
import { combinedProbability, oneIn, totalOdds, useBasket } from "@/lib/basket";
import { numFr, odds as fmtOdds, probText, type ParyajBlock } from "@/lib/model";
import { ParyajSelections } from "./paryaj-selections";

/**
 * The person's own analysis history: every match they unlocked, read from
 * user_unlocks (RLS: own rows only) joined to the public matches table.
 * No new RPC needed. Reopening goes through the match page, where
 * get_analysis serves the already-bought analysis — never a second debit,
 * before or after kickoff.
 */
interface Row {
  match_id: string;
  unlocked_at: string;
  credits_spent: number;
  refunded_at: string | null;
  matches: {
    league_name: string;
    home_team: string;
    away_team: string;
    kickoff_time: string;
    status: string;
  } | null;
}

/** Direct path asked by Maxime: pick from teams already analysed, without
 * reopening every analysis. Lazy get_analysis per opened match only — that
 * RPC serves the already-bought analysis, so no debit and nothing locked
 * can leak. Selections go into the shared basket; betcode generation stays
 * on the Betcode screen (same Vercel service, no duplicated logic). */
function ChooseForBetcode({ row }: { row: Row }) {
  const legs = useBasket();
  const [open, setOpen] = useState(false);
  const [block, setBlock] = useState<ParyajBlock | null | "none" | "error">(null);
  const m = row.matches!;
  const mine = legs.find((l) => l.match_id === row.match_id);
  async function toggle() {
    const next = !open; setOpen(next);
    if (!next || block !== null) return;
    const { data, error } = await sb().rpc("get_analysis", { p_match_id: row.match_id });
    if (error) return setBlock("error");
    const a = data as (Analysis & { locked?: boolean }) | null;
    setBlock(a && !a.locked && a.content?.paryaj ? a.content.paryaj : "none");
  }
  return (
    <div className="pb-3">
      <button type="button" onClick={toggle} aria-expanded={open}
        className="flex h-11 w-full items-center justify-center gap-2 rounded-xl border border-accent/60 bg-accent/[0.08] text-sm font-semibold text-accent-ink">
        {mine ? <Check size={16} aria-hidden="true" /> : <Ticket size={16} aria-hidden="true" />}
        {mine ? `Dans mon betcode : ${mine.label} · changer` : "Choisir une sélection pour mon betcode"}
        <ChevronDown size={15} className={open ? "rotate-180" : ""} aria-hidden="true" />
      </button>
      {open && (block === null
        ? <div className="mt-3 h-24 animate-pulse rounded-xl bg-surface-2" aria-label="Chargement des cotes" />
        : block === "error"
          ? <p className="mt-3 text-sm text-text-2">Connexion difficile. Ferme et rouvre ce match dans un instant.</p>
          : block === "none"
            ? <p className="mt-3 text-sm text-text-2">Pas de cotes Paryaj Lakay enregistrées pour cette analyse : elle ne peut pas entrer dans un betcode.</p>
            : <ParyajSelections compact matchId={row.match_id} home={m.home_team} away={m.away_team} paryaj={block} />)}
    </div>
  );
}

function BetcodeSummary() {
  const legs = useBasket();
  if (legs.length === 0) return null;
  const p = combinedProbability(legs);
  return (
    <section className="sticky bottom-[calc(5rem+env(safe-area-inset-bottom))] z-10 rounded-card border border-accent/50 bg-surface p-4 shadow-lg" aria-label="Mon betcode en cours">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <strong>{legs.length} sélection{legs.length > 1 ? "s" : ""}</strong>
        <span className="text-text-2">cote <strong className="text-text">{fmtOdds(totalOdds(legs))}</strong> · {probText(p)} · 1 fois sur {numFr(oneIn(p))}</span>
      </div>
      <Link href="/app/ticket" className="mt-3 flex h-12 items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press">
        <Ticket size={17} aria-hidden="true" /> Générer mon betcode
      </Link>
    </section>
  );
}

export function MyAnalyses() {
  const { session, ready } = useAuth();
  const [rows, setRows] = useState<Row[] | null | "error">(null);

  useEffect(() => {
    if (!LIVE || !ready || !session) return;
    let alive = true;
    sb()
      .from("user_unlocks")
      .select("match_id, unlocked_at, credits_spent, refunded_at, matches(league_name, home_team, away_team, kickoff_time, status)")
      .order("unlocked_at", { ascending: false })
      .limit(200)
      .then(({ data, error }) => {
        if (alive) setRows(error ? "error" : ((data as unknown as Row[] | null) ?? []).filter((r) => r.matches));
      });
    return () => { alive = false; };
  }, [ready, session]);

  const head = (
    <>
    <Link href="/app" className="-ml-1 inline-flex items-center gap-1 rounded-md py-2.5 pr-3 text-sm font-semibold text-text-2 hover:text-text">
      <ChevronLeft size={18} aria-hidden="true" /> Matchs
    </Link>
    <h1 className="flex items-center gap-2 px-1 pt-1 text-lg font-semibold">
      <History size={20} className="text-text-2" aria-hidden="true" /> Mes analyses
    </h1>
    </>
  );

  if (!LIVE) return <div className="space-y-3">{head}<p className="rounded-card border border-line bg-surface p-5 text-sm text-text-2">En mode démo, aucune analyse réelle n&apos;est enregistrée.</p></div>;
  if (!ready) return <div className="space-y-3">{head}<div className="h-48 animate-pulse rounded-card bg-surface" aria-label="Chargement" /></div>;
  if (!session)
    return (
      <div className="space-y-3">{head}
        <Link href="/connexion" className="flex h-14 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press">
          Connecte-toi pour voir tes analyses
        </Link>
      </div>
    );
  if (rows === null) return <div className="space-y-3">{head}<div className="h-48 animate-pulse rounded-card bg-surface" aria-label="Chargement" /></div>;
  if (rows === "error") return <div className="space-y-3">{head}<p className="rounded-card border border-line bg-surface p-5 text-sm text-text-2">Connexion difficile. Recharge la page dans un instant, tes analyses ne sont pas perdues.</p></div>;

  const now = Date.now();
  const upcoming = rows.filter((r) => r.matches!.status === "SCHEDULED" && Date.parse(r.matches!.kickoff_time) > now);
  const past = rows.filter((r) => !upcoming.includes(r));

  const section = (title: string, items: Row[], choosable = false) =>
    items.length > 0 && (
      <section className="rounded-card border border-line bg-surface p-4" aria-label={title}>
        <h2 className="font-semibold">{title} <span className="text-sm font-normal text-text-3">· {items.length}</span></h2>
        <ul className="mt-1 divide-y divide-line">
          {items.map((r) => {
            const m = r.matches!;
            return (
              <li key={r.match_id}>
                <Link href={`/app/match?id=${encodeURIComponent(r.match_id)}`} className="flex items-center gap-3 py-3">
                  <span className="flex shrink-0 -space-x-1.5">
                    <Crest team={teamFromName(m.home_team)} size={30} />
                    <Crest team={teamFromName(m.away_team)} size={30} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[0.95rem] font-semibold">{m.home_team} – {m.away_team}</span>
                    <span className="block truncate text-xs text-text-2">
                      {m.league_name} · <span className="capitalize">{haitiDay(m.kickoff_time)}</span> · {haitiTime(m.kickoff_time)}
                      {m.status === "POSTPONED" ? " · reporté" : m.status === "CANCELLED" ? " · annulé" : ""}
                    </span>
                    <span className="block text-xs text-text-3">
                      Débloquée le <span className="capitalize">{haitiDay(r.unlocked_at)}</span>
                      {r.refunded_at ? " · crédits remboursés" : " · rouvrable sans repayer"}
                    </span>
                  </span>
                  <LockOpen size={16} className="shrink-0 text-accent-ink" aria-hidden="true" />
                  <ChevronRight size={16} className="shrink-0 text-text-3" aria-hidden="true" />
                </Link>
                {choosable && !r.refunded_at && <ChooseForBetcode row={r} />}
              </li>
            );
          })}
        </ul>
      </section>
    );

  return (
    <div className="space-y-3">
      {head}
      {rows.length === 0 ? (
        <div className="rounded-card border border-line bg-surface p-5">
          <p className="font-semibold">Aucune analyse débloquée pour l&apos;instant.</p>
          <p className="mt-1.5 text-sm leading-snug text-text-2">Chaque analyse que tu débloques reste ici, rouvrable sans repayer.</p>
          <Link href="/app" className="mt-4 flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press">Voir les matchs</Link>
        </div>
      ) : (
        <>
          {upcoming.length > 0 && <p className="rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">Tes équipes déjà analysées : touche <strong className="text-text">« Choisir une sélection »</strong> sous chaque match, une sélection par match aux vraies cotes Paryaj Lakay, sans repayer et sans rouvrir chaque analyse. Le total s&apos;affiche en bas, puis <strong className="text-text">Générer mon betcode</strong>.</p>}
          {section("Matchs à venir", upcoming, true)}
          <BetcodeSummary />
          {section("Matchs passés", past)}
        </>
      )}
    </div>
  );
}
