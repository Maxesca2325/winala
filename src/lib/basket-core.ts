/**
 * Step 7B, pure basket logic (no React, no storage): the person's OWN
 * ticket. Winala imposes nothing — it only keeps the selections the person
 * picked from analyses they unlocked, one per match, and does the honest
 * arithmetic. Kept import-free so node can test it as-is
 * (basket-core.test.mjs, no framework, no dependency).
 */

export interface BasketLeg {
  match_id: string;
  event_id: number;
  selection_id: number;
  /** Selection label as recorded in the analysis, e.g. "Plus de 2,5 buts". */
  label: string;
  /** "Milan AC – Inter", for the ticket screen. */
  match_label: string;
  kickoff_utc: string;
  /** Paryaj Lakay odds as read when the analysis was recorded. */
  odds: number;
  /** Model probability of this selection, 0..1. */
  probability: number;
}

/**
 * Same cap as the betcode service (betcode-service/api/betcode.js): 10,
 * proven on the Paryaj Lakay share endpoint on 2026-12-17 (step 8).
 */
export const MAX_LEGS = 10;

export function isLeg(v: unknown): v is BasketLeg {
  if (typeof v !== "object" || v === null) return false;
  const l = v as Record<string, unknown>;
  return (
    typeof l.match_id === "string" && l.match_id.length > 0 &&
    Number.isInteger(l.event_id) &&
    Number.isInteger(l.selection_id) &&
    typeof l.label === "string" && l.label.length > 0 &&
    typeof l.match_label === "string" &&
    typeof l.kickoff_utc === "string" && Number.isFinite(Date.parse(l.kickoff_utc)) &&
    typeof l.odds === "number" && l.odds > 1 &&
    typeof l.probability === "number" && l.probability > 0 && l.probability <= 1
  );
}

const byKickoff = (a: BasketLeg, b: BasketLeg) =>
  a.kickoff_utc.localeCompare(b.kickoff_utc) || a.match_id.localeCompare(b.match_id);

/** Drop matches that have started (and anything malformed / duplicated). */
export function prune(legs: BasketLeg[], now: number = Date.now()): BasketLeg[] {
  const seen = new Set<string>();
  const kept: BasketLeg[] = [];
  for (const l of legs) {
    if (!isLeg(l) || Date.parse(l.kickoff_utc) <= now || seen.has(l.match_id)) continue;
    seen.add(l.match_id);
    kept.push(l);
  }
  return kept.slice(0, MAX_LEGS).sort(byKickoff);
}

export type AddResult =
  | { ok: true; legs: BasketLeg[]; replaced: boolean }
  | { ok: false; legs: BasketLeg[]; reason: "FULL" | "STARTED" | "INVALID" };

/**
 * One selection per match: adding another selection of a match already in
 * the ticket REPLACES the old one (the screen says so). A new match beyond
 * MAX_LEGS is refused, never silently dropped.
 */
export function addLeg(legs: BasketLeg[], leg: BasketLeg, now: number = Date.now()): AddResult {
  const current = prune(legs, now);
  if (!isLeg(leg)) return { ok: false, legs: current, reason: "INVALID" };
  if (Date.parse(leg.kickoff_utc) <= now) return { ok: false, legs: current, reason: "STARTED" };
  const replaced = current.some((l) => l.match_id === leg.match_id);
  if (!replaced && current.length >= MAX_LEGS) return { ok: false, legs: current, reason: "FULL" };
  return {
    ok: true,
    replaced,
    legs: [...current.filter((l) => l.match_id !== leg.match_id), leg].sort(byKickoff),
  };
}

export function removeLeg(legs: BasketLeg[], matchId: string): BasketLeg[] {
  return legs.filter((l) => l.match_id !== matchId);
}

/** Product of the odds. 1 for an empty ticket (screens hide it then). */
export function totalOdds(legs: BasketLeg[]): number {
  return legs.reduce((t, l) => t * l.odds, 1);
}

/**
 * True combined probability: the product, matches assumed independent
 * (the screens say that out loud). It only ever goes DOWN as legs are added.
 */
export function combinedProbability(legs: BasketLeg[]): number {
  return legs.reduce((p, l) => p * l.probability, 1);
}

/** "environ 1 fois sur X": one decimal while X is small, whole after. */
export function oneIn(p: number): number {
  if (!(p > 0) || p >= 1) return 1;
  const x = 1 / p;
  return x < 10 ? Math.round(x * 10) / 10 : Math.round(x);
}

/** Identity of a ticket, to notice it changed after a betcode was made. */
export function legsSignature(legs: BasketLeg[]): string {
  return legs.map((l) => `${l.event_id}:${l.selection_id}`).join("|");
}
