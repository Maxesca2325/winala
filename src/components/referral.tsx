"use client";

import { useEffect, useState } from "react";
import { Check, Copy, Users } from "lucide-react";
import { BASE_PATH } from "@/lib/base-path";
import { haitiDay, sb } from "@/lib/backend";
import { isMissingRpc } from "@/lib/combo-core";
import { parseReferral, referralExample, referralLink, whatsappShareUrl, type Referral } from "@/lib/credits-core";
import { REFERRAL_ENABLED } from "@/lib/features";

/**
 * Step 10 referral, on the credits page. The rules run in the database
 * (my_referral); this card only shows them without dressing them up:
 * 20 % of what a friend BUYS, 15 credits per friend at most, nothing at
 * sign-up, nothing if the friend never buys. No names: a referee is
 * "Ami 1", never an email. Until the migration is applied the RPC does not
 * exist and the card simply is not there.
 */

type State = { state: "loading" } | { state: "missing" } | { state: "error" } | { state: "ok"; r: Referral };

const creditsText = (n: number) => `${n} crédit${n > 1 ? "s" : ""}`;

/** "2026-12-10" stays that day (no timezone shift); a datetime is Haiti time. */
const sinceText = (s: string) => haitiDay(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00Z` : s);

export function ReferralCard() {
  if (!REFERRAL_ENABLED) {
    return (
      <section className="rounded-card border border-line bg-surface p-4">
        <h2 className="flex items-center gap-2 font-display text-lg">
          <Users className="size-5 text-accent-ink" aria-hidden /> Parrainage
        </h2>
        <p className="mt-1 text-sm text-text-2">
          Bientôt disponible. Le parrainage n&apos;est pas encore ouvert : aucun lien à partager pour
          l&apos;instant, on te préviendra ici quand il démarrera.
        </p>
      </section>
    );
  }
  return <ReferralCardActive />;
}

function ReferralCardActive() {
  const [s, setS] = useState<State>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let alive = true;
    sb()
      .rpc("my_referral")
      .then(({ data, error: e }) => {
        if (!alive) return;
        if (e) return setS(isMissingRpc(e) ? { state: "missing" } : { state: "error" });
        const r = parseReferral(data);
        setS(r ? { state: "ok", r } : { state: "missing" });
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  if (s.state === "loading" || s.state === "missing") return null;
  if (s.state === "error") {
    return (
      <section className="rounded-card border border-line bg-surface p-4 text-sm text-text-2">
        Ton parrainage n&apos;a pas pu être lu.{" "}
        <button type="button" onClick={() => setAttempt((a) => a + 1)} className="font-semibold text-accent-ink underline">
          Réessayer
        </button>
      </section>
    );
  }

  const { r } = s;
  const link = referralLink(window.location.origin, BASE_PATH, r.code);
  const example = referralExample(r.percent, r.capPerReferee);

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(false); // the field below stays selectable by hand
    }
  }

  return (
    <section className="rounded-card border border-line bg-surface p-4">
      <h2 className="flex items-center gap-2 font-semibold">
        <Users size={18} className="text-text-2" aria-hidden="true" /> Invite tes amis
      </h2>
      <p className="mt-2 text-sm leading-snug text-text-2">
        Quand un ami s&apos;inscrit avec ton lien <strong className="text-text">puis achète des crédits</strong>, tu reçois{" "}
        {r.percent} % des crédits qu&apos;il achète, jusqu&apos;à {creditsText(r.capPerReferee)} par ami au total.
        {example !== null && <> Un pack de 60 crédits chez lui, c&apos;est {example} crédits pour toi.</>}
      </p>
      <p className="mt-2 text-sm leading-snug text-text-2">
        En clair : rien à l&apos;inscription, rien s&apos;il n&apos;achète pas, et jamais plus de {r.capPerReferee} crédits pour un
        même ami, même s&apos;il achète beaucoup, et <strong className="text-text">{r.maxEarningReferees} amis qui rapportent au maximum</strong> : au-delà, tes amis peuvent toujours s&apos;inscrire avec ton lien, mais les nouveaux ne rapportent rien. Les crédits de parrainage ne sont pas instantanés :
        ils sont versés <strong className="text-text">chaque dimanche</strong> et valables <strong className="text-text">7 jours</strong>,
        jusqu&apos;au dimanche suivant à minuit, heure d&apos;Haïti. Après, ils expirent.
      </p>

      <p className="mt-3 rounded-lg bg-surface-2 p-3 text-sm text-text-2">
        Le paiement en ligne est en cours d&apos;activation : ton lien inscrit déjà tes amis, et les crédits de
        parrainage arriveront avec leurs premiers achats confirmés.
      </p>

      <div className="mt-4 flex gap-2">
        <input
          readOnly
          value={link}
          aria-label="Ton lien d'invitation"
          onFocus={(e) => e.target.select()}
          className="h-12 min-w-0 flex-1 rounded-xl border border-line bg-surface-2 px-3 text-sm text-text-2 outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={copy}
          className="flex h-12 shrink-0 items-center gap-1.5 rounded-xl border border-line px-3.5 text-sm font-semibold hover:bg-surface-2"
        >
          {copied ? <Check size={16} className="text-good" aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          {copied ? "Copié" : "Copier"}
        </button>
      </div>
      <a
        href={whatsappShareUrl(link)}
        target="_blank"
        rel="noreferrer"
        className="mt-2 flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent transition-colors hover:bg-accent-press"
      >
        Partager sur WhatsApp
      </a>

      <p className="mt-4 text-sm font-semibold">
        {r.earningReferees}/{r.maxEarningReferees} filleuls qui rapportent
        {r.earningReferees >= r.maxEarningReferees && <span className="font-normal text-text-2"> · maximum atteint, les nouveaux inscrits ne rapportent rien</span>}
      </p>
      {(r.pending > 0 || r.available > 0) && (
        <p className="mt-4 rounded-lg bg-surface-2 p-3 text-sm leading-snug text-text-2">
          {r.available > 0 && <>Disponibles maintenant : <strong className="text-text">{creditsText(r.available)}</strong>{r.validUntil && <>, à utiliser avant le <span className="capitalize">{sinceText(r.validUntil)}</span> à minuit</>}. </>}
          {r.pending > 0 && <>En attente : <strong className="text-text">{creditsText(r.pending)}</strong>{r.nextPayout && <>, versés le <span className="capitalize">{sinceText(r.nextPayout)}</span></>}.</>}
        </p>
      )}
      <p className="mt-4 text-sm text-text-2">
        {r.referees === 0 ? (
          "Personne n'est encore inscrit avec ton lien."
        ) : (
          <>
            <strong className="text-text">
              {r.referees} ami{r.referees > 1 ? "s" : ""}
            </strong>{" "}
            inscrit{r.referees > 1 ? "s" : ""} avec ton lien ·{" "}
            <strong className="text-text">{creditsText(r.creditsEarned)}</strong> gagné{r.creditsEarned > 1 ? "s" : ""} au total
          </>
        )}
      </p>
      {r.details.length > 0 && (
        <ul className="mt-2 divide-y divide-line text-sm">
          {r.details.map((d, i) => (
            <li key={i} className="flex items-center justify-between gap-3 py-2.5">
              <span>
                <span className="font-semibold">Ami {i + 1}</span>
                {d.since && <span className="block text-xs text-text-3">depuis le {sinceText(d.since)}</span>}
              </span>
              <span className="text-right text-text-2">
                {d.creditsEarned} / {r.capPerReferee} crédits
                {d.capReached && <span className="block text-xs text-text-3">plafond atteint</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
