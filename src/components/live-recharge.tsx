"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { LoaderCircle } from "lucide-react";
import { sb, useAuth } from "@/lib/backend";
import { rememberPending, TRANZAK_CREATE_URL } from "@/lib/payments";
import { packLine } from "@/lib/credits-core";
import { ReferralCard } from "./referral";

interface Pack {
  id: string;
  name: string;
  credits: number;
  price_htg: number;
}
interface Tx {
  id: string;
  provider: "MONCASH" | "NATCASH";
  amount: number;
  credits_added: number;
  status: "PENDING" | "COMPLETED" | "FAILED";
  reference: string;
  created_at: string;
}
type Provider = Tx["provider"];

const PROVIDERS: { id: Provider; name: string; hint: string }[] = [
  { id: "MONCASH", name: "MonCash", hint: "Digicel" },
  { id: "NATCASH", name: "NatCash", hint: "Natcom" },
];
const name = (p: Provider) => (p === "MONCASH" ? "MonCash" : "NatCash");

export function LiveRecharge() {
  const { session, ready, credits, balance, refreshCredits } = useAuth();
  const [packs, setPacks] = useState<Pack[]>([]);
  const [txs, setTxs] = useState<Tx[]>([]);
  const [packId, setPackId] = useState("weekend");
  const [provider, setProvider] = useState<Provider | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // null = asking the service; false = Tranzak keys not in Vercel yet.
  const [paymentsOn, setPaymentsOn] = useState<boolean | null>(null);
  const [payerName, setPayerName] = useState("");
  const [phone, setPhone] = useState("");

  useEffect(() => {
    sb()
      .from("credit_packs")
      .select("id,name,credits,price_htg")
      .order("price_htg")
      .then(({ data }) => setPacks((data as Pack[]) ?? []));
  }, []);

  useEffect(() => {
    fetch(TRANZAK_CREATE_URL, { signal: AbortSignal.timeout(15_000) })
      .then((r) => r.json())
      .then((b) => setPaymentsOn(b?.enabled === true))
      .catch(() => setPaymentsOn(false));
  }, []);

  useEffect(() => {
    if (!session) return;
    sb()
      .from("transactions")
      .select("id,provider,amount,credits_added,status,reference,created_at")
      .order("created_at", { ascending: false })
      .limit(20)
      .then(({ data }) => setTxs((data as Tx[]) ?? []));
    refreshCredits();
  }, [session, refreshCredits]);

  if (!ready) return <div className="h-40 animate-pulse rounded-card bg-surface" />;
  if (!session) {
    return (
      <div className="space-y-4 rounded-card border border-line bg-surface p-5">
        <p>Connecte-toi pour voir ton solde et recharger. 3 crédits gratuits t&apos;attendent chaque jour.</p>
        <Link href="/connexion" className="flex h-12 items-center justify-center rounded-xl bg-accent font-semibold text-on-accent">
          Connexion
        </Link>
      </div>
    );
  }

  const pack = packs.find((p) => p.id === packId);

  async function pay() {
    if (!provider || pending || !paymentsOn) return;
    if (payerName.trim().length < 2) return setError("Écris le nom du compte qui paye.");
    setPending(true);
    setError(null);
    try {
      const { data } = await sb().auth.getSession();
      const token = data.session?.access_token;
      if (!token) throw new Error("Session expirée : reconnecte-toi pour recharger.");
      // The server and the database decide the price; only the pack, the
      // method and the payer identity Tranzak requires leave the browser.
      const res = await fetch(TRANZAK_CREATE_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          pack_id: packId,
          provider,
          customer_name: payerName.trim(),
          customer_phone: phone.trim() || undefined,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      const body = await res.json().catch(() => ({}));
      if (body?.code === "PAYMENTS_NOT_ENABLED") setPaymentsOn(false);
      if (!res.ok || !body?.payment_url)
        throw new Error(body?.error || "La page de paiement n'a pas pu s'ouvrir. Aucun argent n'a été débité.");
      rememberPending({
        reference: body.reference,
        amount: Number(body.amount),
        credits: Number(body.credits_added),
        provider: body.provider,
      });
      window.location.assign(body.payment_url);
    } catch (e) {
      setPending(false);
      setError(e instanceof Error ? e.message : "La page de paiement n'a pas pu s'ouvrir. Aucun argent n'a été débité, réessaie.");
    }
  }

  return (
    <div className="space-y-5">
      <section className="rounded-card border border-line bg-surface p-4">
        <div className="flex items-end justify-between">
          <div>
            <h1 className="text-sm text-text-2">Ton solde</h1>
            <p className="font-display text-5xl leading-none">
              {credits ?? "…"}
              <span className="ml-1.5 text-lg font-semibold text-text-2">crédit{(credits ?? 0) > 1 ? "s" : ""}</span>
            </p>
          </div>
          <p className="text-right text-xs text-text-3">
            1 crédit = 1 analyse
            <br />
            combo = équipes + 1
          </p>
        </div>
        {/* Step 10 split, only when my_balance() answered: until the
            migration is in, the old single balance is shown alone. */}
        {balance && (
          <dl className="mt-4 space-y-3 border-t border-line pt-3 text-sm">
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <dt className="font-semibold">Crédits du jour</dt>
                <dd className="text-text-2">
                  {balance.dailyAllowance ?? 3} gratuits chaque jour, dépensés en premier.{" "}
                  {balance.daily > 0
                    ? "Ceux qui restent expirent à minuit, heure d'Haïti."
                    : "Utilisés pour aujourd'hui : les prochains arrivent à minuit, heure d'Haïti."}
                </dd>
              </div>
              <dd className="font-display text-2xl">{balance.daily}</dd>
            </div>
            {balance.referral > 0 && (
              <div className="flex items-baseline justify-between gap-3">
                <div>
                  <dt className="font-semibold">Parrainage du dimanche</dt>
                  <dd className="text-text-2">Valables 7 jours{balance.referralValidUntil ? `, jusqu'au ${balance.referralValidUntil} à minuit (Haïti)` : ""}. Dépensés après ceux du jour, avant tes achats.</dd>
                </div>
                <dd className="font-display text-2xl">{balance.referral}</dd>
              </div>
            )}
            <div className="flex items-baseline justify-between gap-3">
              <div>
                <dt className="font-semibold">Sans expiration</dt>
                <dd className="text-text-2">Tes crédits achetés. Ils ne périment pas, et ils sont dépensés en dernier.</dd>
              </div>
              <dd className="font-display text-2xl">{balance.permanent}</dd>
            </div>
          </dl>
        )}
      </section>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-text-2">1. Choisis un pack</legend>
        <div className="space-y-2">
          {packs.map((p) => (
            <label
              key={p.id}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3.5 transition-colors ${
                packId === p.id ? "border-accent bg-accent/[0.07]" : "border-line bg-surface hover:bg-surface-2"
              }`}
            >
              <input type="radio" name="pack" checked={packId === p.id} onChange={() => setPackId(p.id)} className="size-4 accent-[var(--accent)]" />
              <span className="flex-1">
                <span className="block font-semibold">{p.name}</span>
                <span className="block text-sm text-text-2">
                  {packLine(p.credits)}
                </span>
              </span>
              <span className="font-display text-2xl">
                {Number(p.price_htg)}
                <span className="ml-1 text-xs font-semibold text-text-2">HTG</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend className="mb-2 text-sm font-semibold text-text-2">2. Paye avec</legend>
        <div className="grid grid-cols-2 gap-2">
          {PROVIDERS.map((p) => (
            <label
              key={p.id}
              className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3.5 transition-colors ${
                provider === p.id ? "border-accent bg-accent/[0.07]" : "border-line bg-surface hover:bg-surface-2"
              }`}
            >
              <input type="radio" name="provider" checked={provider === p.id} onChange={() => setProvider(p.id)} className="size-4 accent-[var(--accent)]" />
              <span>
                <span className="block font-semibold">{p.name}</span>
                <span className="block text-xs text-text-2">{p.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      {paymentsOn && (
        <fieldset>
          <legend className="mb-2 text-sm font-semibold text-text-2">3. Le compte qui paye</legend>
          <div className="space-y-2">
            <input
              type="text"
              value={payerName}
              onChange={(e) => setPayerName(e.target.value)}
              placeholder="Nom complet du compte MonCash ou NatCash"
              autoComplete="name"
              className="h-12 w-full rounded-xl border border-line bg-surface px-4 outline-none focus:border-accent"
            />
            <input
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Numéro de téléphone du compte (optionnel)"
              autoComplete="tel"
              className="h-12 w-full rounded-xl border border-line bg-surface px-4 outline-none focus:border-accent"
            />
          </div>
          <p className="mt-2 text-xs text-text-3">
            Tu payes sur la page sécurisée de Tranzak. Tes crédits arrivent dès la confirmation, en général en quelques secondes.
          </p>
        </fieldset>
      )}

      {paymentsOn === false && (
        <p className="rounded-lg bg-surface-2 p-3 text-sm text-text-2">
          Le paiement MonCash et NatCash en ligne est en cours d&apos;activation. Tes 3 crédits gratuits du jour restent disponibles,
          et les packs ouvriront ici même, sans rien à installer.
        </p>
      )}

      <button
        type="button"
        onClick={pay}
        disabled={!provider || pending || !pack || !paymentsOn}
        className="flex h-14 w-full items-center justify-center gap-2 rounded-xl bg-accent font-semibold text-on-accent transition-colors hover:bg-accent-press disabled:cursor-not-allowed disabled:opacity-50"
      >
        {pending && <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />}
        {paymentsOn === null
          ? "Vérification du paiement…"
          : !paymentsOn
            ? "Paiement en cours d'activation"
            : pending
              ? "Ouverture de la page de paiement…"
              : provider && pack
                ? `Payer ${Number(pack.price_htg)} HTG`
                : "Choisis MonCash ou NatCash"}
      </button>
      {error && <p className="text-sm text-bad">{error}</p>}

      <ReferralCard />

      {txs.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold text-text-2">Historique des recharges</h2>
          <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface text-sm">
            {txs.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 px-4 py-3">
                <span>
                  <span className="font-semibold">+{t.credits_added} crédits</span>
                  <span className="block text-xs text-text-3">
                    {Number(t.amount)} HTG · {name(t.provider)} · {t.reference}
                  </span>
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                    t.status === "COMPLETED" ? "bg-good/10 text-good" : t.status === "FAILED" ? "bg-bad/10 text-bad" : "bg-warn/10 text-warn"
                  }`}
                >
                  {t.status === "COMPLETED" ? "Confirmé" : t.status === "FAILED" ? "Échoué" : "En attente"}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <button type="button" onClick={() => sb().auth.signOut()} className="w-full py-2 text-xs text-text-3 underline">
        Se déconnecter
      </button>
    </div>
  );
}
