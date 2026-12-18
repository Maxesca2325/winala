"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Layers, LoaderCircle, LockOpen, RefreshCw, ShieldAlert, TriangleAlert } from "lucide-react";
import { BetcodeBlock } from "./betcode-block";
import { LIVE, haitiDay, haitiTime, sb, useAuth } from "@/lib/backend";
import { oneIn } from "@/lib/basket";
import {
  BIG_COMBO_FROM,
  TEAM_SIZES,
  clampTeams,
  comboErrorText,
  comboPrice,
  dayDate,
  dayLong,
  dayName,
  dayShort,
  countOwned,
  firstAvailable,
  isMissingRpc,
  parseAvailability,
  parseCombo,
  parseCombos,
  type Combo,
  type ComboDay,
} from "@/lib/combo-core";
import { numFr, odds as fmtOdds, pct, probText } from "@/lib/model";

/**
 * Step 8: paid combos. The person chooses a Haiti day and 2 to 10 teams;
 * the DATABASE assembles the most probable combo among the least taxed
 * selections of that day's locked analyses, decides the price (teams + 1
 * credits), debits once (unique per day and size) and freezes the legs
 * (supabase/migrations/20261218000000_combos.sql). This screen only shows
 * what can honestly be sold — availability counts before payment, the exact
 * price, a warning from 7 teams up — then the frozen combo with its true
 * probability in big figures and the shared betcode block. No promise, no
 * fake combo in demo, and a clean "not activated yet" until the migration
 * is applied. NO BET IS EVER PLACED by Winala.
 */
type Avail =
  | { state: "loading" }
  | { state: "missing" }
  | { state: "error" }
  | { state: "ok"; days: ComboDay[] };

const creditsText = (n: number) => `${n} crédit${n > 1 ? "s" : ""}`;

export function CombosView() {
  const { session, ready, credits, balance, setCredits, refreshCredits } = useAuth();
  const [attempt, setAttempt] = useState(0);
  const [avail, setAvail] = useState<Avail>({ state: "loading" });
  const [mine, setMine] = useState<Combo[] | null>(null);
  const [mineError, setMineError] = useState(false);
  const [offset, setOffset] = useState<number | null>(null);
  const [teams, setTeams] = useState(3);
  const [step, setStep] = useState<"idle" | "confirm" | "pending">("idle");
  const [buyError, setBuyError] = useState<string | null>(null);
  const [opened, setOpened] = useState<Combo | null>(null);
  const busy = useRef(false);
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (!LIVE) return;
    let alive = true;
    sb()
      .rpc("combo_availability", { p_days: 10 })
      .then(({ data, error: e }) => {
        if (!alive) return;
        if (e) return setAvail(isMissingRpc(e) ? { state: "missing" } : { state: "error" });
        const days = parseAvailability(data);
        setAvail(days ? { state: "ok", days } : { state: "error" });
      });
    return () => {
      alive = false;
    };
  }, [attempt]);

  useEffect(() => {
    if (!LIVE || !userId) return;
    let alive = true;
    sb()
      .rpc("my_combos", { p_limit: 30 })
      .then(({ data, error: e }) => {
        if (!alive) return;
        // Missing RPC is already said once, big, by the availability card.
        setMineError(Boolean(e) && !isMissingRpc(e));
        setMine(e ? [] : parseCombos(data));
      });
    return () => {
      alive = false;
    };
  }, [userId, attempt]);

  function open(c: Combo) {
    setOpened(c);
    window.scrollTo(0, 0);
  }

  function pick(next: () => void) {
    if (step === "pending") return;
    next();
    setStep("idle"); // a changed day or size is a new price: confirm again
    setBuyError(null);
  }

  if (opened && session) {
    return (
      <div className="space-y-3">
        <button
          type="button"
          onClick={() => setOpened(null)}
          className="flex h-10 items-center gap-1 px-1 text-sm font-semibold text-text-2 hover:text-text"
        >
          <ChevronLeft size={17} aria-hidden="true" /> Tous les combos
        </button>
        <ComboDetail combo={opened} />
        <ResponsibleNote />
      </div>
    );
  }

  const days = avail.state === "ok" ? avail.days : [];
  const day = days.find((d) => d.day_offset === offset && d.max_teams >= 2) ?? firstAvailable(days);
  const size = clampTeams(teams, day?.max_teams ?? 0);
  const price = comboPrice(size);
  const ownedCount = day && mine ? countOwned(mine, day.day, size) : 0;

  async function buy() {
    if (busy.current || !day) return; // double tap on slow 3G: one request (the DB also debits once)
    if (step === "idle") {
      setStep("confirm");
      setBuyError(null);
      return;
    }
    busy.current = true;
    setStep("pending");
    const { data, error: e } = await sb().rpc("buy_combo", { p_teams: size, p_day_offset: day.day_offset });
    busy.current = false;
    setStep("idle");
    if (e) {
      setBuyError(comboErrorText(e));
      // A refusal debits nothing, but a lost answer might hide a committed
      // purchase: re-read the balance and "Mes combos" either way, so the
      // screen never shows a stale solde next to an invisible combo.
      void refreshCredits();
      setAttempt((a) => a + 1);
      return;
    }
    const combo = parseCombo(data);
    if (!combo) {
      // The RPC answered without error, so its transaction committed: the
      // debit and the frozen row exist together (same transaction in SQL).
      // Never show a half-read combo — re-read the balance and the row.
      setBuyError(
        "L'achat est passé côté serveur, mais sa réponse n'a pas pu être lue ici. Je relis ton solde et « Mes combos » ci-dessous : ton combo y est, sans second débit. Ne réappuie pas tout de suite : vérifie d'abord « Mes combos ».",
      );
      void refreshCredits();
      setAttempt((a) => a + 1);
      return;
    }
    if (combo.balance !== null) setCredits(combo.balance);
    else void refreshCredits();
    setMine((m) => [combo, ...(m ?? []).filter((c) => c.id !== combo.id)]);
    open(combo);
  }

  return (
    <div className="space-y-3">
      <h1 className="flex items-center gap-2 px-1 pt-1 text-lg font-semibold">
        <Layers size={20} className="text-text-2" aria-hidden="true" /> Combos
      </h1>

      <section className="rounded-card border border-line bg-surface p-4">
        <p className="text-sm leading-snug text-text-2">
          Tu choisis le jour et le nombre d&apos;équipes. Winala assemble{" "}
          <strong className="text-text">le plus probable parmi les sélections les moins taxées</strong> de ses
          analyses ce jour-là : une sélection par match, jamais les cotes minuscules gonflées, jamais les sélections
          lourdement taxées par Paryaj Lakay.
        </p>
        <p className="mt-2 text-sm leading-snug text-text-2">
          Ce n&apos;est pas une promesse : aucun combo n&apos;est sûr, la marge de Paryaj Lakay est dans chaque cote,
          et la probabilité vraie du combo t&apos;est montrée en gros avant que tu décides quoi que ce soit. Tu
          préfères choisir toi-même ?{" "}
          <Link href="/app/ticket" className="font-semibold text-accent-ink hover:underline">
            Ton betcode
          </Link>{" "}
          reste à toi.
        </p>
      </section>

      {!LIVE ? (
        <>
          <p className="rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
            <strong className="text-text">Mode démo.</strong> Pas de vrais matchs ni de vraies cotes ici, donc aucun
            combo — même pas un exemple déguisé en vrai. Voici seulement les tailles et leurs prix.
          </p>
          <TeamGrid max={0} value={0} onPick={() => {}} />
        </>
      ) : avail.state === "loading" ? (
        <div className="space-y-3" aria-label="Chargement">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-28 animate-pulse rounded-card bg-surface" />
          ))}
        </div>
      ) : avail.state !== "ok" ? (
        <div className="rounded-card border border-line bg-surface p-5">
          <p className="font-semibold">
            {avail.state === "missing" ? "Les combos arrivent bientôt." : "Connexion difficile."}
          </p>
          <p className="mt-1.5 text-sm leading-snug text-text-2">
            {avail.state === "missing"
              ? "La fonction n'est pas encore activée côté serveur : rien à acheter pour l'instant, aucun crédit ne peut être débité. Les prix seront simples — le nombre d'équipes plus un crédit, de 3 crédits pour 2 équipes à 11 pour 10."
              : "Les jours disponibles n'ont pas pu être lus. Aucun crédit n'a été débité."}
          </p>
          <button
            type="button"
            onClick={() => {
              setAvail({ state: "loading" });
              setAttempt((a) => a + 1);
            }}
            className="mt-4 flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-line font-semibold hover:bg-surface-2"
          >
            <RefreshCw size={16} aria-hidden="true" /> Réessayer
          </button>
        </div>
      ) : (
        <>
          <section className="rounded-card border border-line bg-surface p-4" aria-label="Choisir le jour">
            <h2 className="font-semibold">Le jour</h2>
            <div className="no-scrollbar -mx-4 mt-3 flex gap-2 overflow-x-auto px-4">
              {days.map((d) => {
                const sellable = d.max_teams >= 2;
                const active = day?.day_offset === d.day_offset;
                return (
                  <button
                    key={d.day_offset}
                    type="button"
                    disabled={!sellable}
                    aria-pressed={active}
                    aria-label={`${dayName(d.day_offset, d.day)}, ${d.eligible_matches} match${d.eligible_matches > 1 ? "s" : ""} éligible${d.eligible_matches > 1 ? "s" : ""}${sellable ? "" : ", pas assez pour un combo"}`}
                    onClick={() => pick(() => setOffset(d.day_offset))}
                    className={`flex w-[4.6rem] shrink-0 flex-col items-center rounded-xl border px-1 py-2.5 transition-colors ${
                      active
                        ? "border-accent bg-accent/[0.08]"
                        : sellable
                          ? "border-line hover:bg-surface-2"
                          : "border-line opacity-45"
                    }`}
                  >
                    <span className={`text-xs font-semibold ${active ? "text-accent-ink" : "text-text-2"}`}>
                      {d.day_offset === 0 ? "Auj." : d.day_offset === 1 ? "Dem." : dayShort(d.day)}
                    </span>
                    <span className="font-display text-base leading-tight">{dayDate(d.day)}</span>
                    <span className="mt-0.5 text-[0.68rem] leading-tight text-text-3">
                      {d.eligible_matches} match{d.eligible_matches > 1 ? "s" : ""}
                    </span>
                  </button>
                );
              })}
            </div>
            <p className="mt-3 text-xs leading-snug text-text-3">
              Match éligible : analysé, pas commencé, avec une sélection probable et pas lourdement taxée. Un jour
              grisé n&apos;en a pas assez pour un combo — Winala ne force rien.
            </p>
          </section>

          {!day ? (
            <p className="rounded-card border border-dashed border-line px-4 py-10 text-center text-text-2">
              Aucun jour n&apos;a assez de matchs éligibles pour un combo en ce moment. Les analyses sont publiées
              quelques jours avant les matchs : reviens un peu plus tard, rien ne t&apos;a été débité.
            </p>
          ) : (
            <>
              <section className="rounded-card border border-line bg-surface p-4" aria-label="Choisir le nombre d'équipes">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="font-semibold">Les équipes</h2>
                  <span className="text-xs text-text-3">
                    {day.eligible_matches} matchs éligibles · 2 à {day.max_teams}
                  </span>
                </div>
                <div className="mt-3">
                  <TeamGrid max={day.max_teams} value={size} onPick={(n) => pick(() => setTeams(n))} />
                </div>
                <p className="mt-3 text-xs leading-snug text-text-3">
                  Prix : le nombre d&apos;équipes plus un crédit. Plus d&apos;équipes, une cote plus grosse — et une
                  probabilité plus basse. C&apos;est le vrai échange.
                </p>
              </section>

              {size >= BIG_COMBO_FROM && (
                <p role="alert" className="flex items-start gap-2 rounded-card border border-warn/50 bg-surface p-4 text-sm leading-snug text-text-2">
                  <TriangleAlert size={17} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
                  <span>
                    <strong className="text-text">
                      {size} équipes, ça passe rarement{size < 10 ? " — et 10 encore moins" : ""}.
                    </strong>{" "}
                    Même avec des sélections probables, chaque match doit passer et un seul raté fait tout tomber. La
                    probabilité vraie s&apos;affichera en gros avec le combo : regarde-la avant de miser quoi que ce
                    soit, et ne mise que ce que tu peux perdre.
                  </span>
                </p>
              )}

              <p className="px-1 text-sm text-text-2" aria-live="polite">
                Combo de <strong className="text-text">{size} équipes</strong> ·{" "}
                <span className="capitalize">{dayName(day.day_offset, day.day)}</span> ·{" "}
                <strong className="text-text">{creditsText(price)}</strong>
                {session && credits !== null && <> · ton solde : {creditsText(credits)}</>}
              </p>

              {ownedCount > 0 && (
                <p className="rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
                  Tu as déjà <strong className="text-text">{ownedCount} combo{ownedCount > 1 ? "s" : ""} de {size}</strong> ce
                  jour-là, dans « Mes combos » plus bas. Le prochain sera composé{" "}
                  <strong className="text-text">d&apos;autres matchs, jamais le même</strong> — et forcément un peu moins fort
                  que le premier, puisque les meilleures sélections sont déjà prises. S&apos;il ne reste pas assez de matchs
                  propres, rien n&apos;est débité.
                </p>
              )}

              {buyError && (
                <p role="alert" className="rounded-card border border-line bg-surface p-4 text-sm text-bad">
                  {buyError}
                </p>
              )}

              {ready && !session ? (
                <>
                  <Link
                    href="/connexion"
                    className="flex h-14 items-center justify-center rounded-xl bg-accent px-4 text-center font-semibold text-on-accent hover:bg-accent-press"
                  >
                    Connecte-toi pour débloquer ce combo
                  </Link>
                  <p className="px-1 text-xs leading-snug text-text-3">
                    Les jours, les tailles et les prix sont les mêmes pour tout le monde. La connexion sert seulement à
                    débiter tes crédits et à garder tes combos.
                  </p>
                </>
              ) : session && credits !== null && credits < price && step === "idle" ? (
                <div className="rounded-card border border-line bg-surface p-4">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold">Solde insuffisant</div>
                      <div className="text-sm text-text-2">
                        Ce combo coûte {creditsText(price)} · il t&apos;en reste {credits}
                      </div>
                    </div>
                    <Link href="/app/credits" className="shrink-0 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent">
                      Recharger
                    </Link>
                  </div>
                  <p className="mt-2 text-xs leading-snug text-text-3">
                    Ou choisis moins d&apos;équipes : un combo plus petit coûte moins cher et passe plus souvent.
                    {balance !== null && " Tes 3 crédits gratuits reviennent aussi à minuit, heure d'Haïti."}
                  </p>
                </div>
              ) : (
                <div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={buy}
                      disabled={step === "pending" || !ready || credits === null}
                      className="flex h-14 flex-1 items-center justify-between gap-3 rounded-xl bg-accent px-4 font-semibold text-on-accent transition-colors hover:bg-accent-press disabled:opacity-80"
                    >
                      <span className="flex items-center gap-2">
                        {step === "pending" ? (
                          <LoaderCircle size={18} className="animate-spin" aria-hidden="true" />
                        ) : (
                          <LockOpen size={18} aria-hidden="true" />
                        )}
                        {step === "pending"
                          ? "Assemblage du combo…"
                          : credits === null
                            ? "Chargement du solde…"
                            : step === "confirm"
                              ? "Confirmer le débit"
                              : ownedCount > 0 ? `Générer un autre combo de ${size}` : `Débloquer le combo de ${size}`}
                      </span>
                      <span className="font-display text-lg">{price} cr</span>
                    </button>
                    {step === "confirm" && (
                      <button
                        type="button"
                        onClick={() => setStep("idle")}
                        className="h-14 rounded-xl border border-line px-4 text-sm font-semibold text-text-2 hover:text-text"
                      >
                        Annuler
                      </button>
                    )}
                  </div>
                  {step === "confirm" && credits !== null && (
                    <p className="mt-2 px-1 text-sm leading-snug text-text-2">
                      {creditsText(price)} seront débités pour ce combo. Solde après : {credits - price}. Tu
                      pourras le revoir gratuitement, même après les matchs, et en générer un autre différent si le jour
                      a encore assez de matchs propres. Sinon, rien n&apos;est débité.
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {session && (
            <section className="rounded-card border border-line bg-surface p-4" aria-label="Mes combos">
              <h2 className="font-semibold">Mes combos</h2>
              {mine === null ? (
                <div className="mt-3 h-16 animate-pulse rounded-xl bg-surface-2" aria-label="Chargement de mes combos" />
              ) : mineError ? (
                <button
                  type="button"
                  onClick={() => setAttempt((a) => a + 1)}
                  className="mt-2 flex items-center gap-2 text-sm text-text-2 hover:text-text"
                >
                  <RefreshCw size={15} aria-hidden="true" /> Tes combos n&apos;ont pas pu être lus. Touche pour réessayer.
                </button>
              ) : mine.length === 0 ? (
                <p className="mt-1.5 text-sm leading-snug text-text-2">
                  Aucun combo pour l&apos;instant. Ceux que tu débloques restent ici, re-visionnables gratuitement.
                </p>
              ) : (
                <ul className="mt-1 divide-y divide-line">
                  {mine.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        onClick={() => open(c)}
                        className="flex w-full items-center gap-3 py-3 text-left"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-semibold">
                            {c.teams} équipes · <span className="capitalize">{dayLong(c.combo_day)}</span>
                          </div>
                          <div className="mt-0.5 text-xs text-text-2">
                            Probabilité vraie {probText(c.combined_probability)} · environ 1 fois sur{" "}
                            {numFr(oneIn(c.combined_probability))}
                            {c.started && " · matchs commencés"}
                          </div>
                        </div>
                        <div className="shrink-0 text-right">
                          <div className="font-display text-lg leading-none">{fmtOdds(c.total_odds)}</div>
                          <div className="mt-0.5 text-[0.68rem] text-text-3">cote totale</div>
                        </div>
                        <ChevronRight size={17} className="shrink-0 text-text-3" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
        </>
      )}

      <ResponsibleNote />
    </div>
  );
}

/** 2..10 teams with the exact price on every button; beyond the day, disabled. */
function TeamGrid({ max, value, onPick }: { max: number; value: number; onPick: (n: number) => void }) {
  return (
    <div className="grid grid-cols-3 gap-2" role="group" aria-label="Nombre d'équipes et prix">
      {TEAM_SIZES.map((n) => {
        const sellable = n <= max;
        const active = n === value;
        return (
          <button
            key={n}
            type="button"
            disabled={!sellable}
            aria-pressed={active}
            aria-label={`${n} équipes, ${creditsText(comboPrice(n))}${sellable ? "" : ", pas assez de matchs ce jour-là"}`}
            onClick={() => onPick(n)}
            className={`flex h-14 flex-col items-center justify-center rounded-xl border transition-colors ${
              active
                ? "border-accent bg-accent/[0.08]"
                : sellable
                  ? "border-line bg-surface hover:bg-surface-2"
                  : "border-line bg-surface opacity-45"
            }`}
          >
            <span className="font-display text-xl leading-none">{n}</span>
            <span className={`mt-1 text-[0.68rem] font-semibold leading-none ${active ? "text-accent-ink" : "text-text-3"}`}>
              {comboPrice(n)} crédits
            </span>
          </button>
        );
      })}
    </div>
  );
}

function ComboDetail({ combo: c }: { combo: Combo }) {
  const p = c.combined_probability;
  return (
    <>
      <div className="px-1">
        <h1 className="text-lg font-semibold">
          Combo de {c.teams} équipes · <span className="capitalize">{dayLong(c.combo_day)}</span>
        </h1>
        <p className="mt-0.5 text-sm text-text-2">
          {c.already_owned
            ? "Déjà débloqué, 0 crédit : c'est ton combo, tel qu'il a été assemblé."
            : c.charged
              ? `${creditsText(c.charged)} débités, une seule fois. Il reste dans « Mes combos », gratuit à revoir.`
              : "Tel qu'il a été assemblé et gelé au déblocage."}
        </p>
      </div>

      <section className="rounded-card border border-line bg-surface p-4" aria-label="Cote totale et probabilité vraie">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-xs text-text-2">Cote totale</div>
            <div className="font-display text-3xl leading-tight">{fmtOdds(c.total_odds)}</div>
          </div>
          <div>
            <div className="text-xs text-text-2">Probabilité de tout passer</div>
            <div className="font-display text-3xl leading-tight">{probText(p)}</div>
          </div>
        </div>
        <p className="mt-2 text-sm leading-snug text-text-2">
          Environ <strong className="text-text">1 fois sur {numFr(oneIn(p))}</strong> selon le modèle : le produit des
          probabilités, matchs supposés indépendants. Le plus probable parmi les sélections les moins taxées de ce
          jour — pas un combo sûr, il n&apos;en existe pas.
        </p>
        <p className="mt-2 text-sm leading-snug text-text-2">
          {c.expected_edge < 0
            ? `En moyenne, selon le modèle, ce combo rend environ ${Math.round((1 + c.expected_edge) * 100)} % de la mise : la marge de Paryaj Lakay, composée à chaque sélection. Un combo est un plaisir qui se paie, pas un revenu.`
            : "Selon le modèle, les cotes enregistrées sont proches du juste prix pour ce combo. Ça ne le rend ni sûr ni rentable à coup sûr : les cotes bougent et le modèle peut se tromper."}
        </p>
      </section>

      <section className="rounded-card border border-line bg-surface p-4" aria-label="Les sélections du combo">
        <h2 className="font-semibold">{c.legs.length} sélections</h2>
        <ul className="mt-1 divide-y divide-line">
          {c.legs.map((l) => (
            <li key={l.match_id} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-text-2">{l.match_label}</div>
                <div className="text-[0.95rem] font-semibold leading-tight">{l.label}</div>
                <div className="mt-0.5 text-xs text-text-2">
                  <span className="capitalize">{haitiDay(l.kickoff_utc)}</span> · {haitiTime(l.kickoff_utc)} · modèle :{" "}
                  {pct(l.probability)}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="font-display text-lg leading-none">{fmtOdds(l.odds)}</div>
                <div className="mt-0.5 text-[0.68rem] text-text-3">cote</div>
              </div>
            </li>
          ))}
        </ul>
        <p className="text-xs leading-snug text-text-3">
          Cotes lues chez Paryaj Lakay au moment des analyses, gelées avec le combo : elles ont pu bouger depuis. La
          génération du betcode les revérifie une par une et te dit ce qui a changé.
        </p>
      </section>

      {c.started ? (
        <p className="rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
          <strong className="text-text">Un match de ce combo a commencé.</strong> Il ne peut plus être joué tel quel
          chez Paryaj Lakay, donc pas de betcode. Il reste ici, tel qu&apos;il a été débloqué.
        </p>
      ) : (
        <BetcodeBlock
          key={c.id}
          legs={c.legs}
          source="combo"
          keptText="Ton combo reste dans « Mes combos »."
          refusalHint="Aucun crédit de plus n'a été débité. Si un match a commencé ou si une sélection a disparu chez Paryaj Lakay, ce combo ne peut plus être joué tel quel ; il reste dans « Mes combos »."
        />
      )}
    </>
  );
}

function ResponsibleNote() {
  return (
    <p className="flex items-start gap-2 rounded-card border border-line bg-surface p-4 text-sm leading-snug text-text-2">
      <ShieldAlert size={17} className="mt-0.5 shrink-0 text-text-3" aria-hidden="true" />
      <span>
        <strong className="text-text">18+</strong> · Parier comporte des risques : ne mise que ce que tu peux perdre,
        un combo n&apos;est jamais sûr.{" "}
        <Link href="/jeu-responsable" className="font-semibold text-accent-ink hover:underline">
          Jeu responsable
        </Link>
      </span>
    </p>
  );
}
