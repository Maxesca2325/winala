import type { TrackerRow } from "./tracker-types";

export function summarize(rows: TrackerRow[]) {
  const settled = rows.filter(
    (r): r is TrackerRow & { probability: number } =>
      (r.result === "WIN" || r.result === "LOSS") && r.probability !== null,
  );
  const wins = settled.filter((r) => r.result === "WIN").length;
  // Brier score on the published pick: mean (p - outcome)^2. Lower is better.
  const brier = settled.length
    ? settled.reduce((s, r) => s + (r.probability - (r.result === "WIN" ? 1 : 0)) ** 2, 0) / settled.length
    : null;
  // Expected wins if the model were perfectly calibrated.
  const expected = settled.reduce((s, r) => s + r.probability, 0);
  return { settled: settled.length, wins, rate: settled.length ? wins / settled.length : null, brier, expected };
}

/** High-confidence showcase beside the full history (Maxime, 2026-12-30):
 * sealed settled picks only, threshold 60%+, exact score kept separate.
 * Carries threshold, sample, period and mean confidence next to its rate. */
export function highConfidenceShowcase(rows: TrackerRow[], threshold = 0.6) {
  const settled = rows.filter(
    (r): r is TrackerRow & { probability: number } =>
      (r.result === "WIN" || r.result === "LOSS") &&
      r.probability !== null &&
      Number(r.probability) >= threshold &&
      r.market !== "Score exact",
  );
  if (!settled.length) return null;
  const wins = settled.filter((r) => r.result === "WIN").length;
  const times = settled.map((r) => +new Date(r.kickoff_time)).filter(Number.isFinite);
  const from = times.length ? new Date(Math.min(...times)) : null;
  const to = times.length ? new Date(Math.max(...times)) : null;
  const days = from && to ? Math.max(1, Math.round((+to - +from) / 86400000) + 1) : 1;
  return {
    threshold,
    settled: settled.length,
    wins,
    rate: wins / settled.length,
    meanConfidence: settled.reduce((s, r) => s + Number(r.probability), 0) / settled.length,
    from,
    to,
    perDay: settled.length / days,
  };
}

export interface TrackerSummaryRow {
  market: string;
  settled: number;
  wins: number;
  expected: number;
  brier: number | null;
  published: number;
}

/** Database totals (every row), shaped like summarize(). The row list is
 * capped for the cards, so browser sums went backwards as Winala grew. */
export function summaryFromDb(rows: TrackerSummaryRow[] | null, market: string) {
  const r = rows?.find((x) => x.market === market);
  if (!r) return null;
  const settled = Number(r.settled), wins = Number(r.wins);
  return {
    settled, wins,
    rate: settled ? wins / settled : null,
    brier: r.brier === null ? null : Number(r.brier),
    expected: Number(r.expected),
    published: Number(r.published),
  };
}
