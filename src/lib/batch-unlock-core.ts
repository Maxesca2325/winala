/**
 * Step 7B, analysing several matches at once: pure logic (no React, no
 * Supabase), import-free so node can test it as-is, like basket-core.
 *
 * There is NO batch RPC in the database, only unlock_match, one match per
 * transaction (row lock, idempotent: an owned match is never charged twice).
 * So a batch here is a sequence of single unlocks, and a sequence can stop
 * halfway. This file owns that honesty:
 * - a match already unlocked, or today's free match, costs 0 and is never
 *   even sent to the RPC (so a free match read before midnight can never
 *   turn into a surprise debit);
 * - a match-specific refusal (started, analysis not ready…) does not stop
 *   the others; an empty balance or a dead session stops the sequence and
 *   the rest is reported as NOT attempted, never as refused by the server;
 * - an answer lost on the network is ambiguous — the debit may have
 *   happened. It is checked by re-reading the match, and if that check also
 *   fails the match is reported as UNKNOWN and the sequence stops. No debit
 *   is ever assumed, in either direction.
 */

/** The part of a MatchCard (lib/backend) this logic needs. */
export interface BatchCard {
  id: string;
  league_name: string;
  home_team: string;
  away_team: string;
  kickoff_time: string;
  status: string;
  confidence: string | null;
  is_free: boolean;
  unlocked: string | null;
}

/** public.analysis_cost('STANDARD') in the core migration. */
export const ANALYSIS_COST = 1;

/**
 * Selectable = scheduled, not started, and the analysis exists.
 * match_cards left-joins the STANDARD prediction, so no confidence label
 * means no analysis yet: quoting a credit for it would only end in an
 * ANALYSIS_NOT_READY refusal.
 */
export function isSelectable(c: BatchCard, now = Date.now()): boolean {
  return c.status === "SCHEDULED" && Date.parse(c.kickoff_time) > now && c.confidence !== null;
}

/** 0 when already unlocked or offered — never paid twice. */
export function matchCost(c: BatchCard): number {
  return c.unlocked || c.is_free ? 0 : ANALYSIS_COST;
}

/** One entry per match, kickoff order: the order paid, shown and walked. */
export function sortBatch<T extends BatchCard>(cards: T[]): T[] {
  const byId = new Map<string, T>();
  for (const c of cards) if (!byId.has(c.id)) byId.set(c.id, c);
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.kickoff_time) - Date.parse(b.kickoff_time) || a.id.localeCompare(b.id),
  );
}

export interface BatchSummary {
  matches: number;
  /** Matches that will actually be charged. */
  paid: number;
  already: number;
  free: number;
  total: number;
  /** Balance after, null while the balance is still being read. */
  after: number | null;
  /** Credits short, 0 when the balance covers it, null when unread. */
  missing: number | null;
}

export function summarize(cards: BatchCard[], credits: number | null): BatchSummary {
  const batch = sortBatch(cards);
  const already = batch.filter((c) => c.unlocked).length;
  const free = batch.filter((c) => !c.unlocked && c.is_free).length;
  const paid = batch.length - already - free;
  const total = paid * ANALYSIS_COST;
  return {
    matches: batch.length,
    paid,
    already,
    free,
    total,
    after: credits === null ? null : credits - total,
    missing: credits === null ? null : Math.max(0, total - credits),
  };
}

/**
 * Shrink a selection the balance cannot cover: everything at 0 credit
 * stays, then the earliest kickoffs the balance pays for. Offered as one
 * tap next to "Recharger", never applied silently.
 */
export function reduceToBalance<T extends BatchCard>(cards: T[], credits: number): T[] {
  let left = Math.max(0, credits);
  return sortBatch(cards).filter((c) => {
    const cost = matchCost(c);
    if (cost > left) return false;
    left -= cost;
    return true;
  });
}

/**
 * A match inside its batch. Repeated `lot` params, not a joined string, so
 * no assumption about what a provider id may contain. Static route, so the
 * walk from one analysis to the next survives a reload and the back button.
 */
export function batchHref(id: string, ids: string[]): string {
  const lot = [...new Set(ids)].map((x) => `&lot=${encodeURIComponent(x)}`).join("");
  return `/app/match?id=${encodeURIComponent(id)}${lot}`;
}

export interface BatchPosition {
  /** 0-based. */
  index: number;
  total: number;
  prev: string | null;
  next: string | null;
  ids: string[];
}

/** Where this match sits in its lot, null when there is no lot to walk. */
export function batchPosition(id: string, ids: string[]): BatchPosition | null {
  const lot = [...new Set(ids.filter(Boolean))];
  const index = lot.indexOf(id);
  if (index < 0 || lot.length < 2) return null;
  return {
    index,
    total: lot.length,
    prev: lot[index - 1] ?? null,
    next: lot[index + 1] ?? null,
    ids: lot,
  };
}

/* ───────── the sequence itself ───────── */

/** One unlock_match call, as the component reports it. `code` is a known
 *  database refusal; null means the answer never arrived (ambiguous). */
export type UnlockAttempt =
  | { ok: true; charged: number }
  | { ok: false; code: string | null };

export type BatchOutcome =
  /** Open now. `charged` is null only when the unlock was confirmed by
   *  re-reading after a lost answer: open for sure, amount not seen. */
  | { card: BatchCard; state: "open"; kind: "unlocked" | "already" | "free"; charged: number | null }
  /** Refused, with the reason, and nothing charged for this match. */
  | { card: BatchCard; state: "refused"; code: string }
  /** Lost answer and the check failed too: nobody knows yet. */
  | { card: BatchCard; state: "unknown" }
  /** Never sent, because the sequence stopped before it (`code` says why). */
  | { card: BatchCard; state: "skipped"; code: string };

export interface BatchDeps {
  unlock: (id: string) => Promise<UnlockAttempt>;
  /** Re-read one match: "open", "locked", or null when unreadable. */
  verify: (id: string) => Promise<"open" | "locked" | null>;
  now?: () => number;
  /** Before each paid call: (2, 5) reads "déblocage 2 sur 5". */
  onProgress?: (current: number, paidTotal: number) => void;
}

/** Refusals that make every later paid call pointless. */
const STOPPING = new Set(["INSUFFICIENT_CREDITS", "NOT_AUTHENTICATED", "PROFILE_NOT_FOUND"]);

export async function runBatchUnlock(
  cards: BatchCard[],
  deps: BatchDeps,
): Promise<BatchOutcome[]> {
  const batch = sortBatch(cards);
  const now = deps.now ?? Date.now;
  const paidTotal = batch.filter((c) => matchCost(c) > 0).length;
  const outcomes: BatchOutcome[] = [];
  let paidSeen = 0;
  let stopped: string | null = null;

  for (const card of batch) {
    if (card.unlocked) {
      outcomes.push({ card, state: "open", kind: "already", charged: 0 });
      continue;
    }
    if (card.is_free) {
      outcomes.push({ card, state: "open", kind: "free", charged: 0 });
      continue;
    }
    paidSeen += 1;
    if (stopped) {
      outcomes.push({ card, state: "skipped", code: stopped });
      continue;
    }
    // Kicked off while the person was choosing: the RPC would refuse it
    // anyway, and not sending it keeps the sequence honest and shorter.
    if (card.status !== "SCHEDULED" || Date.parse(card.kickoff_time) <= now()) {
      outcomes.push({ card, state: "refused", code: "MATCH_NOT_AVAILABLE" });
      continue;
    }

    deps.onProgress?.(paidSeen, paidTotal);
    const res = await deps.unlock(card.id).catch((): UnlockAttempt => ({ ok: false, code: null }));
    if (res.ok) {
      outcomes.push({ card, state: "open", kind: "unlocked", charged: res.charged });
      continue;
    }
    if (res.code) {
      outcomes.push({ card, state: "refused", code: res.code });
      if (STOPPING.has(res.code)) stopped = res.code;
      continue;
    }
    // No answer: the debit may or may not have landed. Ask the database
    // what is true instead of guessing, and stop if it cannot be reached.
    const seen = await deps.verify(card.id).catch(() => null);
    if (seen === "open") {
      outcomes.push({ card, state: "open", kind: "unlocked", charged: null });
    } else if (seen === "locked") {
      outcomes.push({ card, state: "refused", code: "CONNECTION" });
    } else {
      outcomes.push({ card, state: "unknown" });
      stopped = "CONNECTION";
    }
  }
  return outcomes;
}
