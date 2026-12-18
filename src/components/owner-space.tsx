"use client";

/**
 * The owner's room. Nothing here is protected by hiding: every read and
 * action is a database function (winala_owner_*) that checks the signed-in
 * account server-side and refuses everyone else with NOT_OWNER. Someone
 * who finds this address without the owner's account sees a plain refusal
 * and no data. No secret is ever shown.
 */
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { sb, useAuth } from "@/lib/backend";

interface PendingTx {
  reference: string;
  provider: string;
  amount: number;
  credits_added: number;
  created_at: string;
  email: string;
}
interface RecentUser {
  email: string;
  created_at: string;
  credits_balance: number;
  daily_credits: number;
}
interface Overview {
  [key: string]: unknown;
  pending_payments: PendingTx[];
  recent_users: RecentUser[];
}

const num = (o: Overview, k: string) => Number(o[k] ?? 0);
const when = (v: unknown) =>
  v ? new Date(String(v)).toLocaleString("fr-FR", { timeZone: "America/Port-au-Prince", dateStyle: "medium", timeStyle: "short" }) : "jamais";

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-card border border-line bg-surface p-4">
      <h2 className="mb-3 text-sm font-semibold text-text-2">{title}</h2>
      {children}
    </section>
  );
}
function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-1 text-sm">
      <span className="text-text-2">{label}</span>
      <span className="text-right font-semibold">{value}</span>
    </div>
  );
}

export function OwnerSpace() {
  const { session, ready } = useAuth();
  const [data, setData] = useState<Overview | null>(null);
  const [state, setState] = useState<"loading" | "refused" | "missing" | "ok">("loading");
  const [email, setEmail] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const { data: out, error } = await sb().rpc("winala_owner_overview");
    if (error) {
      setState(/NOT_OWNER|42501/.test(error.message) ? "refused" : "missing");
      return;
    }
    setData(out as Overview);
    setState("ok");
  }, []);

  useEffect(() => {
    if (ready && session) load();
  }, [ready, session, load]);

  if (!ready) return <div className="h-40 animate-pulse rounded-card bg-surface" />;
  if (!session) {
    return (
      <div className="space-y-4 rounded-card border border-line bg-surface p-5">
        <p>Connecte-toi avec ton compte pour ouvrir ton espace.</p>
        <Link href="/connexion" className="flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent">
          Connexion
        </Link>
      </div>
    );
  }
  if (state === "refused") return <p className="rounded-card border border-line bg-surface p-5 text-sm text-text-2">Ce compte n&apos;a pas accès à cet espace.</p>;
  if (state === "missing")
    return (
      <p className="rounded-card border border-line bg-surface p-5 text-sm text-text-2">
        L&apos;espace n&apos;est pas encore branché en base : le SQL propriétaire reste à coller dans Supabase. Reviens ensuite, tout
        s&apos;affichera ici.
      </p>
    );
  if (!data) return <div className="h-40 animate-pulse rounded-card bg-surface" />;

  async function act(fn: () => PromiseLike<{ data: unknown; error: { message: string } | null }>, ok: (d: never) => string) {
    setBusy(true);
    setMessage(null);
    const { data: out, error } = await fn();
    setBusy(false);
    if (error) {
      // Never the word "Refusé" here: an error means nothing was written,
      // and Maxime must not read it as a payment refused.
      const missing = /PGRST202|Could not find the function|does not exist|schema cache/i.test(error.message);
      return setMessage(
        missing
          ? "Rien n'a été fait : cette action n'existe pas encore en base, son SQL reste à coller dans Supabase. Le paiement est toujours en cours, pas refusé."
          : "Rien n'a été fait, erreur en base : " + error.message,
      );
    }
    setMessage(ok(out as never));
    load();
  }

  return (
    <div className="space-y-4">
      <header>
        <h1 className="font-display text-3xl">Ton espace</h1>
        <p className="text-sm text-text-2">Winala en chiffres réels, lus en base à l&apos;instant. Heure d&apos;Haïti.</p>
      </header>
      {message && <p className="rounded-lg bg-surface-2 p-3 text-sm">{message}</p>}

      <Card title="Argent">
        <Row label="Revenus confirmés" value={`${num(data, "revenue_htg")} HTG`} />
        <Row label="Sur 30 jours" value={`${num(data, "revenue_30d_htg")} HTG`} />
        <Row label="Paiements réussis" value={num(data, "pay_completed")} />
        <Row label="En cours" value={num(data, "pay_pending")} />
        <Row label="Échoués" value={num(data, "pay_failed")} />
      </Card>

      <Card title="Comptes">
        <Row label="Comptes au total (testeurs tant que le lancement n'est pas fait)" value={num(data, "users_total")} />
        <Row label="Nouveaux aujourd'hui" value={num(data, "users_today")} />
        <Row label="Nouveaux sur 7 jours" value={num(data, "users_7d")} />
      </Card>

      <Card title="Crédits et usage">
        <Row label="Crédits sans expiration en circulation" value={num(data, "credits_permanent")} />
        <Row label="Crédits gratuits du jour restants" value={num(data, "credits_daily_left")} />
        <Row label="Crédits parrainage" value={num(data, "credits_referral")} />
        <Row label="Crédits dépensés depuis le début" value={num(data, "credits_spent")} />
        <Row label="Analyses débloquées" value={`${num(data, "unlocks_total")} (${num(data, "unlocks_today")} aujourd'hui)`} />
        <Row label="Combos achetés" value={num(data, "combos_total")} />
        <Row label="Betcodes générés" value={`${num(data, "betcodes_total")} (${num(data, "betcodes_today")} aujourd'hui)`} />
      </Card>

      <Card title="Pipeline">
        <Row label="Matchs à venir" value={num(data, "matches_upcoming")} />
        <Row label="Analyses prêtes" value={num(data, "analyses_upcoming")} />
        <Row label="Dernière analyse calculée" value={when(data.last_analysis_at)} />
        <Row label="Modèle réappris" value={when(data.model_learned_at)} />
      </Card>

      {data.pending_payments.length > 0 && (
        <Card title="Paiements en cours ou bloqués">
          <p className="mb-2 text-xs text-text-3">
            Confirme à la main seulement si tu as vu l&apos;argent arriver. Même chemin que le webhook : jamais un second crédit.
            Refuser ferme le paiement pour de bon, sans aucun crédit : à faire seulement si l&apos;argent n&apos;est pas arrivé.
          </p>
          <ul className="divide-y divide-line">
            {data.pending_payments.map((t) => (
              <li key={t.reference} className="space-y-2 py-2.5 text-sm">
                <span className="block min-w-0">
                  <span className="font-semibold">{Number(t.amount)} HTG · +{t.credits_added} crédits</span>
                  <span className="block truncate text-xs text-text-3">{t.reference} · {t.provider} · {t.email} · {when(t.created_at)}</span>
                </span>
                <span className="flex gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (window.confirm(`Confirmer ${t.reference} (${Number(t.amount)} HTG) ? Seulement si l'argent est arrivé.`))
                        act(() => sb().rpc("winala_owner_confirm", { p_reference: t.reference }), () => `${t.reference} confirmé, crédits livrés.`);
                    }}
                    className="h-10 flex-1 rounded-xl border border-line px-3 font-semibold hover:bg-surface-2 disabled:opacity-50"
                  >
                    Confirmer
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      if (
                        window.confirm(
                          `Refuser ${t.reference} (${Number(t.amount)} HTG, +${t.credits_added} crédits) ? Le paiement sera fermé pour de bon, aucun crédit ne sera livré. À faire seulement si l'argent n'est pas arrivé.`,
                        )
                      )
                        act(
                          () => sb().rpc("winala_owner_refuse", { p_reference: t.reference }),
                          () => `${t.reference} refusé et fermé. Aucun crédit livré.`,
                        );
                    }}
                    className="h-10 flex-1 rounded-xl border border-bad/50 px-3 font-semibold text-bad hover:bg-surface-2 disabled:opacity-50"
                  >
                    Refuser
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title="Donner des crédits">
        <div className="space-y-2">
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email du compte" type="email" className="h-12 w-full rounded-xl border border-line bg-bg px-4 outline-none focus:border-accent" />
          <input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Nombre de crédits" type="number" min="1" max="10000" className="h-12 w-full rounded-xl border border-line bg-bg px-4 outline-none focus:border-accent" />
          <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Raison (optionnel, gardée dans l'historique)" className="h-12 w-full rounded-xl border border-line bg-bg px-4 outline-none focus:border-accent" />
          <button
            type="button"
            disabled={busy || !email.trim() || !(Number(amount) >= 1)}
            onClick={() =>
              act(
                () => sb().rpc("winala_owner_grant", { p_email: email.trim(), p_amount: Number(amount), p_note: note.trim() || null }),
                (d: { added: number; balance: number }) => `+${d.added} crédits livrés. Nouveau solde sans expiration : ${d.balance}.`,
              )
            }
            className="flex h-12 w-full items-center justify-center rounded-xl bg-accent font-semibold text-on-accent hover:bg-accent-press disabled:opacity-50"
          >
            Donner les crédits
          </button>
        </div>
      </Card>

      <Card title="Derniers comptes">
        <ul className="divide-y divide-line">
          {data.recent_users.map((u) => (
            <li key={u.email + u.created_at} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <span className="min-w-0">
                <button type="button" onClick={() => setEmail(u.email)} className="block max-w-full truncate text-left font-semibold underline-offset-2 hover:underline">
                  {u.email}
                </button>
                <span className="block text-xs text-text-3">Inscrit le {when(u.created_at)}</span>
              </span>
              <span className="shrink-0 text-right text-xs text-text-2">
                {u.credits_balance} + {u.daily_credits} du jour
              </span>
            </li>
          ))}
        </ul>
      </Card>

      <button type="button" onClick={load} className="w-full py-2 text-xs text-text-3 underline">
        Relire les chiffres
      </button>
    </div>
  );
}
