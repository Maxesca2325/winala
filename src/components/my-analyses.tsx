"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronRight, History, LockOpen } from "lucide-react";
import { Crest } from "./analysis";
import { LIVE, haitiDay, haitiTime, sb, teamFromName, useAuth } from "@/lib/backend";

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
    <h1 className="flex items-center gap-2 px-1 pt-1 text-lg font-semibold">
      <History size={20} className="text-text-2" aria-hidden="true" /> Mes analyses
    </h1>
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

  const section = (title: string, items: Row[]) =>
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
          {section("Matchs à venir", upcoming)}
          {section("Matchs passés", past)}
        </>
      )}
    </div>
  );
}
