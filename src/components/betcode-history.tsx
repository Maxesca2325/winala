"use client";
import { useEffect, useState } from "react";
import { ExternalLink, History } from "lucide-react";
import { LIVE, haitiDay, haitiTime, sb, useAuth } from "@/lib/backend";
import { odds as fmtOdds, probText } from "@/lib/model";
import type { BasketLeg } from "@/lib/basket";

interface Row { id: number; code: string; source: string; legs: BasketLeg[]; total_odds: number; combined_probability: number; link: string | null; created_at: string }

/** Generated betcodes, kept in the database (own rows only). Silent while
 * the table does not exist yet, so the screen never breaks before the SQL. */
export function BetcodeHistory() {
  const { session, ready } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    if (!LIVE || !ready || !session) return;
    let alive = true;
    const load = () => sb().from("user_betcodes").select("id,code,source,legs,total_odds,combined_probability,link,created_at")
      .order("created_at", { ascending: false }).limit(50)
      .then(({ data, error }) => { if (alive && !error) setRows((data as Row[] | null) ?? []); });
    load();
    window.addEventListener("winala-betcode-saved", load);
    return () => { alive = false; window.removeEventListener("winala-betcode-saved", load); };
  }, [ready, session]);
  if (rows.length === 0) return null;
  return (
    <section className="rounded-card border border-line bg-surface p-4" aria-label="Mes betcodes générés">
      <h2 className="flex items-center gap-2 font-semibold"><History size={18} className="text-text-2" aria-hidden="true" /> Mes betcodes générés <span className="text-sm font-normal text-text-3">· {rows.length}</span></h2>
      <ul className="mt-1 divide-y divide-line">
        {rows.map((r) => (
          <li key={r.id} className="py-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="select-all font-display text-2xl tracking-[0.1em]">{r.code}</span>
              <span className="text-xs text-text-2"><span className="capitalize">{haitiDay(r.created_at)}</span> · {haitiTime(r.created_at)} · {r.source === "combo" ? "combo" : "mon choix"}</span>
            </div>
            <p className="mt-1 text-sm text-text-2">Cote <strong className="text-text">{fmtOdds(Number(r.total_odds))}</strong> · probabilité vraie {probText(Number(r.combined_probability))} · {r.legs.length} sélection{r.legs.length > 1 ? "s" : ""}</p>
            <ul className="mt-1.5 space-y-0.5 text-xs text-text-2">
              {r.legs.map((l, i) => <li key={i}>{l.match_label} — {l.label} · {fmtOdds(l.odds)}</li>)}
            </ul>
            {r.link && <a href={r.link} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex h-11 items-center gap-2 rounded-xl border border-line px-3 text-sm font-semibold hover:bg-surface-2"><ExternalLink size={15} aria-hidden="true" /> Ouvrir sur Paryaj Lakay</a>}
          </li>
        ))}
      </ul>
      <p className="text-xs text-text-3">Un match commencé peut rendre un vieux code inutilisable chez Paryaj Lakay : l&apos;historique reste, le code peut expirer.</p>
    </section>
  );
}
