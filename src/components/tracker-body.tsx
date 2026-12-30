"use client";

import { useEffect, useMemo, useState } from "react";
import { Check, Clock3, Lock, Minus, X } from "lucide-react";
import { LIVE, sb } from "@/lib/backend";
import { highConfidenceShowcase, summarize, summaryFromDb, type TrackerSummaryRow } from "@/lib/tracker-summary";
import type { TrackerRow } from "@/lib/tracker-types";
import { trackerRowShowsExactScore } from "@/lib/exact-score-core";
import { dedupeLegacy } from "@/lib/dedupe-core";

const MARKETS = ["Tous", "1X2", "Plus/Moins 2,5", "BTTS", "Score exact"] as const;
const MARKET_ORDER = ["1X2", "Plus/Moins 2,5", "BTTS", "Score exact"];
const label = (m: string) => (m === "BTTS" ? "Les deux marquent" : m);
const pickLabel = (p: string | null) => (p === "Over" ? "Plus de 2,5" : p === "Under" ? "Moins de 2,5" : p);

const fmt = new Intl.DateTimeFormat("fr-HT", {
  timeZone: "America/Port-au-Prince",
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

const fmtDay = new Intl.DateTimeFormat("fr-HT", {
  timeZone: "America/Port-au-Prince",
  day: "numeric",
  month: "short",
  year: "numeric",
});

const pct1 = (v: number) => `${(v * 100).toFixed(1).replace(".", ",")} %`;

interface Group {
  match_id: string;
  home: string;
  away: string;
  league: string;
  kickoff: string;
  published: string;
  commitment: string;
  played: boolean;
  rows: TrackerRow[];
}

const SEALED_SHOWN = 20;

export function TrackerBody() {
  const [rows, setRows] = useState<TrackerRow[] | null>(LIVE ? null : []);
  const [market, setMarket] = useState<(typeof MARKETS)[number]>("Tous");
  const [dbSummary, setDbSummary] = useState<TrackerSummaryRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!LIVE) return;
    const load = () => {
      const rows = Promise.resolve(sb()
        .rpc("get_public_tracker", { p_limit: 10000 }))
        .then(({ data, error }) => {
          // A failed load is not an empty history: never show fake zeros.
          if (error) { setFailed(true); return []; }
          // Exact score only on big matches, display included: rows
          // sealed before the 2026-12-20 rule on other matches never
          // show again (Maxime, 2026-12-24). Sealed data untouched.
          const list = dedupeLegacy(((data as TrackerRow[] | null) ?? []).filter(trackerRowShowsExactScore));
          setRows(list);
          return list;
        })
        .catch(() => { setFailed(true); return []; });
      // Totals from the database; until that SQL is pasted this errors and
      // the browser sum below stays as fallback, nothing breaks.
      sb()
        .rpc("get_public_tracker_summary")
        .then(({ data, error }) => { if (!error && data) setDbSummary(data as TrackerSummaryRow[]); });
      return rows;
    };
    load().then((list) => {
      // Settlement does not wait on GitHub Actions crons (hours late or
      // absent, 2026-12-19): if a past match is still unsettled here, ask
      // the settle endpoint in the background -- it reads no parameter,
      // only real final scores can write, once in the database -- then
      // reload if it actually settled something. Never blocks the page.
      const stale = list.some(
        (r) => r.result === null && +new Date(r.kickoff_time) <= Date.now() - 100 * 60 * 1000,
      );
      if (!stale) return;
      const service = (process.env.NEXT_PUBLIC_BETCODE_URL ?? "https://winala-betcode.vercel.app/api/betcode")
        .replace(/\/betcode$/, "");
      fetch(`${service}/settle`, { method: "POST" })
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => { if (s && (s.settled > 0 || s.postponed > 0 || s.tickets_settled > 0)) load(); })
        .catch(() => {});
    });
  }, []);

  const groups = useMemo<Group[]>(() => {
    if (!rows) return [];
    const by = new Map<string, Group>();
    for (const r of rows) {
      if (market !== "Tous" && r.market !== market) continue;
      let g = by.get(r.match_id);
      if (!g) {
        g = {
          match_id: r.match_id,
          home: r.home_team,
          away: r.away_team,
          league: r.league_name,
          kickoff: r.kickoff_time,
          published: r.published_at,
          commitment: r.commitment,
          played: false,
          rows: [],
        };
        by.set(r.match_id, g);
      }
      g.rows.push(r);
    }
    for (const g of by.values()) {
      g.rows.sort((a, b) => MARKET_ORDER.indexOf(a.market) - MARKET_ORDER.indexOf(b.market));
      // Sealed until settled (Maxime 2026-12-19): kickoff alone never
      // reveals a pick, or live viewers take the paid analysis free.
      g.played = g.rows.length > 0 && g.rows.every((r) => r.result !== null);
    }
    return [...by.values()];
  }, [rows, market]);

  if (failed && rows === null) {
    return (
      <div className="mt-8 flex flex-col items-center gap-2 rounded-card border border-dashed border-line px-6 py-12 text-center">
        <Clock3 className="text-text-3" size={24} aria-hidden="true" />
        <p className="font-semibold">L&apos;historique n&apos;a pas pu se charger.</p>
        <p className="max-w-xs text-sm text-text-2">Connexion trop faible pour l&apos;instant. Aucun chiffre inventé en attendant, réessaie dans un moment.</p>
      </div>
    );
  }
  if (rows === null) return <div className="mt-8 h-24 animate-pulse rounded-card bg-surface" aria-label="Chargement" />;

  const s = summaryFromDb(dbSummary, market)
    ?? summarize(market === "Tous" ? rows : rows.filter((r) => r.market === market));
  const showcase = highConfidenceShowcase(market === "Tous" ? rows : rows.filter((r) => r.market === market));
  const played = groups.filter((g) => g.played).sort((a, b) => +new Date(b.kickoff) - +new Date(a.kickoff));
  const sealed = groups.filter((g) => !g.played).sort((a, b) => +new Date(a.kickoff) - +new Date(b.kickoff));

  return (
    <>
      <div className="no-scrollbar -mx-4 mt-8 flex gap-2 overflow-x-auto px-4">
        {MARKETS.map((m) => (
          <button
            key={m}
            onClick={() => setMarket(m)}
            aria-pressed={market === m}
            className={`h-8 shrink-0 rounded-full border px-3.5 text-sm font-semibold ${
              market === m ? "border-text bg-text text-bg" : "border-line text-text-2 hover:text-text"
            }`}
          >
            {m === "BTTS" ? "Les deux marquent" : m}
          </button>
        ))}
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-4">
        {[
          ["Réglés", String(s.settled)],
          ["Gagnés", String(s.wins)],
          ["Réussite", s.rate === null ? "—" : `${Math.round(s.rate * 100)} %`],
          ["Attendu", s.settled ? s.expected.toFixed(1).replace(".", ",") : "—"],
        ].map(([k, v]) => (
          <div key={k} className="bg-surface px-4 py-4">
            <dt className="text-xs text-text-2">{k}</dt>
            <dd className="font-display text-3xl">{v}</dd>
          </div>
        ))}
      </dl>
      {s.brier !== null && <p className="mt-3 text-sm text-text-2">Score de Brier : {s.brier.toFixed(3).replace(".", ",")}</p>}

      {showcase && (
        <section className="mt-8" aria-labelledby="haute-confiance">
          <h2 id="haute-confiance" className="text-base font-semibold">Haute confiance, 60 % et plus</h2>
          <p className="mt-1 max-w-xl text-sm text-text-2">
            Sur la fenêtre récente affichée ci-dessous, les pronostics scellés réglés où le modèle
            annonçait au moins 60 %, score exact exclu. À lire à côté de l&apos;historique complet
            ci-dessus, jamais à sa place.
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-px overflow-hidden rounded-card border border-line bg-line sm:grid-cols-4">
            <div className="bg-surface px-4 py-4">
              <dt className="text-xs text-text-2">Réussite</dt>
              <dd className="font-display text-3xl text-accent-ink">{pct1(showcase.rate)}</dd>
            </div>
            <div className="bg-surface px-4 py-4">
              <dt className="text-xs text-text-2">Pronostics réglés</dt>
              <dd className="font-display text-3xl">{showcase.wins}/{showcase.settled}</dd>
            </div>
            <div className="bg-surface px-4 py-4">
              <dt className="text-xs text-text-2">Confiance moyenne</dt>
              <dd className="font-display text-3xl">{pct1(showcase.meanConfidence)}</dd>
            </div>
            <div className="bg-surface px-4 py-4">
              <dt className="text-xs text-text-2">Par jour</dt>
              <dd className="font-display text-3xl">{showcase.perDay.toFixed(1).replace(".", ",")}</dd>
            </div>
          </dl>
          {showcase.from && showcase.to && (
            <p className="mt-3 text-sm text-text-2">
              Période : {fmtDay.format(showcase.from)} au {fmtDay.format(showcase.to)}, coups d&apos;envoi heure Haïti.
            </p>
          )}
        </section>
      )}

      {groups.length === 0 ? (
        <div className="mt-6 flex flex-col items-center gap-2 rounded-card border border-dashed border-line px-6 py-12 text-center">
          <Clock3 className="text-text-3" size={24} aria-hidden="true" />
          <p className="font-semibold">Aucun pronostic publié pour l&apos;instant.</p>
        </div>
      ) : (
        <>
          {sealed.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold text-text-2">
                <Lock size={14} aria-hidden="true" /> Pronostics scellés
              </h2>
              <p className="mb-3 text-xs text-text-3">
                Publiés et horodatés avant le coup d&apos;envoi. Rien n&apos;apparaît pendant le match : les chiffres et le résultat arrivent après le règlement.
              </p>
              <div className="space-y-2">
                {sealed.slice(0, SEALED_SHOWN).map((g) => (
                  <SealedCard key={g.match_id} g={g} />
                ))}
              </div>
              {sealed.length > SEALED_SHOWN && (
                <p className="mt-3 text-center text-sm text-text-3">+ {sealed.length - SEALED_SHOWN} autres matchs scellés</p>
              )}
            </section>
          )}

          {played.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-3 text-sm font-semibold text-text-2">Résultats</h2>
              <div className="space-y-3">
                {played.map((g) => (
                  <PlayedCard key={g.match_id} g={g} />
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </>
  );
}

function resultIcon(result: TrackerRow["result"]) {
  if (result === "WIN") return <Check className="text-good" size={16} aria-label="Gagné" />;
  if (result === "LOSS") return <X className="text-bad" size={16} aria-label="Perdu" />;
  if (result === "VOID") return <Minus className="text-text-3" size={16} aria-label="Annulé" />;
  return <Clock3 className="text-text-3" size={16} aria-label="Résultat à venir" />;
}

function PlayedCard({ g }: { g: Group }) {
  return (
    <div className="overflow-hidden rounded-card border border-line bg-surface">
      <div className="border-b border-line px-4 py-2.5">
        <div className="truncate font-semibold">
          {g.home} – {g.away}
        </div>
        <div className="text-xs text-text-3">
          {g.league} · coup d&apos;envoi {fmt.format(new Date(g.kickoff))}
        </div>
      </div>
      <ul className="divide-y divide-line">
        {g.rows.map((r) => (
          <li key={r.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
            <span>{resultIcon(r.result)}</span>
            <span className="flex-1 text-text-2">{label(r.market)}</span>
            <span className="font-semibold">
              {pickLabel(r.predicted_pick)}
              {r.probability !== null && <span className="ml-1 font-normal text-text-3">{Math.round(Number(r.probability) * 100)} %</span>}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SealedCard({ g }: { g: Group }) {
  return (
    <div className="rounded-card border border-line bg-surface px-4 py-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-semibold">
            {g.home} – {g.away}
          </div>
          <div className="text-xs text-text-3">
            {g.league} · coup d&apos;envoi {fmt.format(new Date(g.kickoff))}
          </div>
        </div>
        <span className="flex shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs font-semibold text-text-2">
          <Lock size={11} aria-hidden="true" /> scellé
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {g.rows.map((r) => (
          <span key={r.id} className="rounded-md bg-surface-2 px-2 py-0.5 text-[0.7rem] font-semibold text-text-2">
            {label(r.market)}
          </span>
        ))}
        <code className="ml-auto font-mono text-[0.68rem] text-text-3" title={g.commitment}>
          empreinte {g.commitment.slice(0, 8)}…
        </code>
      </div>
    </div>
  );
}
