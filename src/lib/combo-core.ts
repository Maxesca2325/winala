/**
 * Step 8, paid combos: pure logic (no React, no Supabase), import-free so
 * node can test it as-is, like basket-core / batch-unlock-core.
 *
 * Contract with supabase/migrations/20261218000000_combos.sql — every rule
 * that matters (which selections, the price, the debit, idempotence) runs
 * in the database. This file only mirrors the DISPLAYED price, validates
 * what the RPCs return before a screen trusts it, and turns the RPC error
 * codes into plain French. The migration is applied by hand, so until it
 * is, combo_availability / buy_combo / my_combos simply do not exist:
 * isMissingRpc() lets the screen say so cleanly instead of crashing.
 */

export const MIN_TEAMS = 2;
export const MAX_TEAMS = 10;
export const TEAM_SIZES = [2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

/** Decided price: teams + 1 credits (2 → 3 … 10 → 11). The DB re-decides it. */
export function comboPrice(teams: number): number {
  return teams + 1;
}

/** From here up, a combo passes rarely: the screen must warn before payment. */
export const BIG_COMBO_FROM = 7;

export interface ComboDay {
  day_offset: number;
  /** Haiti calendar day, "YYYY-MM-DD". */
  day: string;
  eligible_matches: number;
  /** 0 when fewer than 2 matches are eligible (nothing to sell that day). */
  max_teams: number;
}

/**
 * One combo leg: the BasketLeg shape (lib/basket-core, so the betcode block
 * takes it as-is) plus what the combo RPC adds. Validated here rather than
 * imported, to keep this file import-free for the node tests.
 */
export interface ComboLeg {
  match_id: string;
  event_id: number;
  selection_id: number;
  label: string;
  match_label: string;
  kickoff_utc: string;
  odds: number;
  probability: number;
  key: string | null;
  edge: number | null;
  odds_read_at: string | null;
}

export interface Combo {
  id: string;
  combo_day: string;
  teams: number;
  legs: ComboLeg[];
  total_odds: number;
  combined_probability: number;
  /** p × total odds − 1: normally negative (the bookmaker margin, compounded). */
  expected_edge: number;
  credits_spent: number;
  first_kickoff: string;
  last_kickoff: string;
  started: boolean;
  created_at: string;
  /** buy_combo only (absent from my_combos). */
  day_offset: number | null;
  charged: number | null;
  balance: number | null;
  already_owned: boolean;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
/**
 * The REAL wire shape (production bug, 2026-12-17): buy_combo / my_combos
 * return JSONB built in SQL, so a bigint id and every numeric travel as JSON
 * NUMBERS — "id": 1, not "id": "1". The first parser demanded a string id,
 * so a combo the database had created AND debited parsed to null at purchase
 * and again in "Mes combos": paid, invisible. Numbers are therefore read
 * for what they are, numeric strings are tolerated too (a table-shaped RPC
 * or a PostgREST setting would send bigint/numeric that way), and every
 * range check below still applies. Big ids must stay exact: an integer past
 * Number.MAX_SAFE_INTEGER is refused, never silently rounded into another
 * Paryaj Lakay selection.
 */
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
};
const int = (v: unknown): number | null => {
  const n = num(v);
  return n !== null && Number.isSafeInteger(n) ? n : null;
};
/** user_combos.id is a bigint: a JSON number live, kept as a string here. */
const rowId = (v: unknown): string | null =>
  typeof v === "string" && v.length > 0 ? v : int(v) !== null && (int(v) as number) >= 0 ? String(v) : null;
const str = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** combo_availability() → sorted days, malformed rows dropped, null if unusable. */
export function parseAvailability(v: unknown): ComboDay[] | null {
  const days = obj(v)?.days;
  if (!Array.isArray(days)) return null;
  const out: ComboDay[] = [];
  for (const raw of days) {
    const d = obj(raw);
    const dayOffset = d ? int(d.day_offset) : null;
    const eligible = d ? int(d.eligible_matches) : null;
    const maxTeams = d ? int(d.max_teams) : null;
    if (
      !d || dayOffset === null || dayOffset < 0 || dayOffset > 9 ||
      !str(d.day) || !DAY_RE.test(d.day) ||
      eligible === null || eligible < 0 ||
      maxTeams === null || maxTeams < 0 || maxTeams > MAX_TEAMS
    ) continue;
    // A day the DB calls unsellable stays unsellable, whatever the count says.
    out.push({
      day_offset: dayOffset,
      day: d.day,
      eligible_matches: eligible,
      max_teams: maxTeams >= MIN_TEAMS ? maxTeams : 0,
    });
  }
  return out.sort((a, b) => a.day_offset - b.day_offset);
}

function parseLeg(v: unknown): ComboLeg | null {
  const l = obj(v);
  const eventId = l ? int(l.event_id) : null;
  const selectionId = l ? int(l.selection_id) : null;
  const odds = l ? num(l.odds) : null;
  const probability = l ? num(l.probability) : null;
  if (
    !l || !str(l.match_id) || eventId === null || selectionId === null ||
    !str(l.label) || typeof l.match_label !== "string" ||
    !str(l.kickoff_utc) || !Number.isFinite(Date.parse(l.kickoff_utc)) ||
    odds === null || odds <= 1 ||
    probability === null || probability <= 0 || probability > 1
  ) return null;
  return {
    match_id: l.match_id,
    event_id: eventId,
    selection_id: selectionId,
    label: l.label,
    match_label: l.match_label,
    kickoff_utc: l.kickoff_utc,
    odds,
    probability,
    key: str(l.key) ? l.key : null,
    edge: num(l.edge),
    odds_read_at: str(l.odds_read_at) ? l.odds_read_at : null,
  };
}

/**
 * buy_combo() / one my_combos() row. Null on anything malformed — a paid
 * combo is never shown half-parsed (wrong leg count included): the screen
 * then points at "Mes combos", where the frozen row can be re-read.
 */
export function parseCombo(v: unknown): Combo | null {
  const c = obj(v);
  const id = c ? rowId(c.id) : null;
  const teams = c ? int(c.teams) : null;
  const totalOdds = c ? num(c.total_odds) : null;
  const combined = c ? num(c.combined_probability) : null;
  const expectedEdge = c ? num(c.expected_edge) : null;
  const creditsSpent = c ? int(c.credits_spent) : null;
  if (
    !c || id === null || !str(c.combo_day) || !DAY_RE.test(c.combo_day) ||
    teams === null || teams < MIN_TEAMS || teams > MAX_TEAMS ||
    !Array.isArray(c.legs) ||
    totalOdds === null || totalOdds <= 1 ||
    combined === null || combined <= 0 || combined > 1 ||
    expectedEdge === null || creditsSpent === null || creditsSpent < 0 ||
    !str(c.first_kickoff) || !str(c.last_kickoff) || !str(c.created_at)
  ) return null;
  const legs = c.legs.map(parseLeg);
  if (legs.length !== teams || legs.some((l) => l === null)) return null;
  return {
    id,
    combo_day: c.combo_day,
    teams,
    legs: legs as ComboLeg[],
    total_odds: totalOdds,
    combined_probability: combined,
    expected_edge: expectedEdge,
    credits_spent: creditsSpent,
    first_kickoff: c.first_kickoff,
    last_kickoff: c.last_kickoff,
    started: c.started === true,
    created_at: c.created_at,
    day_offset: int(c.day_offset),
    charged: int(c.charged),
    balance: int(c.balance),
    already_owned: c.already_owned === true,
  };
}

/** my_combos() → the combos that parse, in the DB's order (newest day first). */
export function parseCombos(v: unknown): Combo[] {
  if (!Array.isArray(v)) return [];
  return v.map(parseCombo).filter((c): c is Combo => c !== null);
}

/** First day that can actually be sold, or null (thin week: say so, sell nothing). */
export function firstAvailable(days: ComboDay[]): ComboDay | null {
  return days.find((d) => d.max_teams >= MIN_TEAMS) ?? null;
}

/** Keep the chosen size inside what the day offers (2..max_teams). */
export function clampTeams(teams: number, maxTeams: number): number {
  if (maxTeams < MIN_TEAMS) return MIN_TEAMS;
  return Math.min(Math.max(teams, MIN_TEAMS), maxTeams);
}

/** Combos of this day and size already bought (each next one uses other matches). */
export function findOwned(combos: Combo[], day: string, teams: number): Combo | null {
  return combos.find((c) => c.combo_day === day && c.teams === teams) ?? null;
}
export function countOwned(combos: Combo[], day: string, teams: number): number {
  return combos.filter((c) => c.combo_day === day && c.teams === teams).length;
}

/* ───────── RPC errors ───────── */

export interface RpcError {
  message?: string;
  code?: string;
  details?: string;
}

/**
 * The combos migration has not been applied yet. PostgREST answers
 * PGRST202 ("Could not find the function … in the schema cache"), Postgres
 * itself 42883 (undefined_function). Not a network error, not a crash:
 * the screen shows "pas encore activé" and no debit is ever attempted.
 */
export function isMissingRpc(e: RpcError | null | undefined): boolean {
  if (!e) return false;
  if (e.code === "PGRST202" || e.code === "42883") return true;
  return /could not find the function|function .* does not exist|schema cache/i.test(e.message ?? "");
}

const detail = (e: RpcError, key: string): number | null => {
  const m = `${e.details ?? ""} ${e.message ?? ""}`.match(new RegExp(`${key}=(\\d+)`));
  return m ? Number(m[1]) : null;
};

/** Plain French for a buy_combo refusal. Every one of these debited NOTHING. */
export function comboErrorText(e: RpcError | null | undefined): string {
  const msg = e?.message ?? "";
  if (isMissingRpc(e))
    return "Les combos ne sont pas encore activés côté serveur. Aucun crédit n'a été débité, réessaie plus tard.";
  if (msg.includes("COMBO_NO_DIFFERENT")) {
    const n = e ? detail(e, "remaining") : null;
    return `Plus assez de matchs propres pour un combo différent de cette taille ce jour-là${n === null ? "" : ` : il ne reste que ${n} match${n > 1 ? "s" : ""} jamais utilisé${n > 1 ? "s" : ""} dans tes combos de cette taille`}. Winala ne te revend pas le même combo. Aucun crédit n'a été débité. Choisis moins d'équipes ou un autre jour.`;
  }
  if (msg.includes("COMBO_NOT_ENOUGH")) {
    const n = e ? detail(e, "eligible") : null;
    return n === null
      ? "Il n'y a plus assez de matchs éligibles ce jour-là pour cette taille. Aucun crédit n'a été débité."
      : `Il ne reste que ${n} match${n > 1 ? "s" : ""} éligible${n > 1 ? "s" : ""} ce jour-là : pas assez pour cette taille. Aucun crédit n'a été débité. Choisis moins d'équipes ou un autre jour.`;
  }
  if (msg.includes("INSUFFICIENT_CREDITS")) {
    const bal = e ? detail(e, "balance") : null;
    const cost = e ? detail(e, "cost") : null;
    return bal !== null && cost !== null
      ? `Solde insuffisant : ce combo coûte ${cost} crédits et il t'en reste ${bal}. Aucun crédit n'a été débité.`
      : "Solde insuffisant. Aucun crédit n'a été débité.";
  }
  if (msg.includes("NOT_AUTHENTICATED")) return "Connecte-toi pour débloquer un combo.";
  if (msg.includes("COMBO_INVALID_TEAMS")) return "Un combo fait entre 2 et 10 équipes. Aucun crédit n'a été débité.";
  if (msg.includes("COMBO_INVALID_DAY")) return "Ce jour n'est plus proposé. Aucun crédit n'a été débité, recharge la page.";
  if (msg.includes("PROFILE_NOT_FOUND")) return "Ton compte n'est pas encore prêt. Aucun crédit n'a été débité, réessaie dans un instant.";
  return "Connexion difficile. Si le combo a été débloqué, il est dans « Mes combos » et ne sera pas débité deux fois.";
}

/* ───────── day labels (a Haiti calendar day, never shifted by a timezone) ───────── */

const noonUtc = (day: string) => new Date(`${day}T12:00:00Z`);
const fmt = (day: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("fr-HT", { timeZone: "UTC", ...o }).format(noonUtc(day));

/** "ven." — chip top line. */
export const dayShort = (day: string) => fmt(day, { weekday: "short" });
/** "18 déc." — chip second line. */
export const dayDate = (day: string) => fmt(day, { day: "numeric", month: "short" });
/** "vendredi 18 décembre". */
export const dayLong = (day: string) => fmt(day, { weekday: "long", day: "numeric", month: "long" });

/** "Aujourd'hui" / "Demain" / "vendredi 18 décembre", from the RPC offset. */
export function dayName(offset: number | null, day: string): string {
  if (offset === 0) return "Aujourd'hui";
  if (offset === 1) return "Demain";
  return dayLong(day);
}
