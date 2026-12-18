/**
 * Step 10, credits: pure logic (no React, no Supabase), import-free so node
 * can test it as-is, like combo-core / batch-unlock-core.
 *
 * Contract with the step-10 migration (built in parallel, applied by hand):
 *   my_balance()   → { daily, permanent, total, day, daily_allowance }
 *   my_referral()  → { code, referees, credits_earned, cap_per_referee,
 *                      percent, details: [{ credits_earned, cap_reached, since }] }
 *   set_referrer(p_code) → { status }
 * Every rule that matters (the 3 daily credits expiring at midnight Haiti
 * time, spent first; purchased credits never expiring; referral = 20 % of
 * what a referee BUYS, capped at 15 credits per referee, nothing at
 * sign-up) runs in the database. This file only validates what the RPCs
 * return before a screen trusts it. Until the migration is applied the RPCs
 * simply do not exist: parse*() returning null is what lets the app fall
 * back to the old single balance instead of breaking.
 */

export interface Balance {
  /** Free credits of today still left: spent first, gone at midnight (Haiti). */
  daily: number;
  /** Sunday referral credits still left (0 before the final SQL). */
  referral: number;
  /** Exclusive expiry day of the referral batch, YYYY-MM-DD. */
  referralValidUntil: string | null;
  /** Purchased credits: no expiry. */
  permanent: number;
  total: number;
  /** Haiti calendar day the daily credits belong to, "YYYY-MM-DD", if given. */
  day: string | null;
  /** Free credits granted each day (3), if the RPC says so. */
  dailyAllowance: number | null;
}

export interface RefereeDetail {
  creditsEarned: number;
  capReached: boolean;
  /** ISO date or datetime the referee joined with the link, if given. */
  since: string | null;
}

export interface Referral {
  code: string;
  referees: number;
  creditsEarned: number;
  capPerReferee: number;
  percent: number;
  details: RefereeDetail[];
  earningReferees: number;
  maxEarningReferees: number;
  pending: number;
  nextPayout: string | null;
  available: number;
  validUntil: string | null;
}

const obj = (v: unknown): Record<string, unknown> | null => {
  // A jsonb RPC returns the object itself, a table RPC an array of one row.
  const x = Array.isArray(v) ? v[0] : v;
  return typeof x === "object" && x !== null ? (x as Record<string, unknown>) : null;
};
/** Non-negative integer, accepting the numeric strings Postgres sometimes sends. */
const count = (v: unknown): number | null => {
  const n = typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
};
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** my_balance() → Balance, or null when the answer cannot be trusted. */
export function parseBalance(v: unknown): Balance | null {
  const b = obj(v);
  if (!b) return null;
  const daily = count(b.daily);
  const permanent = count(b.permanent);
  if (daily === null || permanent === null) return null;
  return {
    daily,
    referral: count(b.referral) ?? 0,
    referralValidUntil: typeof b.referral_valid_until === "string" && DAY_RE.test(b.referral_valid_until) ? b.referral_valid_until : null,
    permanent,
    // The server's total wins when it sends one; it knows its own buckets.
    total: count(b.total) ?? daily + permanent,
    day: typeof b.day === "string" && DAY_RE.test(b.day) ? b.day : null,
    dailyAllowance: count(b.daily_allowance),
  };
}

/** my_referral() → Referral, or null (no code = nothing honest to show). */
export function parseReferral(v: unknown): Referral | null {
  const r = obj(v);
  const code = r ? sanitizeRefCode(r.code) : null;
  if (!r || !code) return null;
  const details: RefereeDetail[] = [];
  if (Array.isArray(r.details)) {
    for (const raw of r.details) {
      const d = obj(raw);
      const earned = d ? count(d.credits_earned) : null;
      if (!d || earned === null) continue;
      details.push({
        creditsEarned: earned,
        capReached: d.cap_reached === true,
        since: typeof d.since === "string" && d.since.length >= 10 ? d.since : null,
      });
    }
  }
  return {
    code,
    referees: count(r.referees) ?? details.length,
    creditsEarned: count(r.credits_earned) ?? details.reduce((s, d) => s + d.creditsEarned, 0),
    // Decided values, only as a display fallback if the RPC omits them.
    capPerReferee: count(r.cap_per_referee) ?? 15,
    percent: count(r.percent) ?? 20,
    details,
    earningReferees: count(r.earning_referees) ?? details.filter((d) => d.creditsEarned > 0).length,
    maxEarningReferees: count(r.max_earning_referees) ?? 10,
    pending: count(r.pending) ?? 0,
    nextPayout: typeof r.next_payout === "string" && DAY_RE.test(r.next_payout) ? r.next_payout : null,
    available: count(r.available) ?? 0,
    validUntil: typeof r.valid_until === "string" && DAY_RE.test(r.valid_until) ? r.valid_until : null,
  };
}

/**
 * set_referrer() → its status word, whatever it is (OK, UNKNOWN_CODE, SELF,
 * ALREADY_HAS_REFERRER, ALREADY_PURCHASED…), or null when the answer carries
 * none. Any status is a definitive answer: the pending code is dropped and
 * never retried, and none of them is ever shown raw to the user.
 */
export function parseReferrerStatus(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  const s = obj(v)?.status;
  return typeof s === "string" && s.trim() ? s.trim() : null;
}

/**
 * A referral code as it may travel in a URL and localStorage. Case is kept
 * exactly: the code is the database's, we do not guess its alphabet.
 */
export function sanitizeRefCode(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const code = v.trim();
  return /^[A-Za-z0-9_-]{3,32}$/.test(code) ? code : null;
}

/**
 * The link to share: the site root with ?ref=, under the GitHub Pages
 * base path when there is one ("/winala" today, "" on a domain).
 */
export function referralLink(origin: string, basePath: string, code: string): string {
  return `${origin}${basePath}/?ref=${encodeURIComponent(code)}`;
}

/** WhatsApp share, honest wording: calculated analyses, never a promise. */
export function whatsappShareUrl(link: string): string {
  const text =
    `Je regarde Winala : des analyses foot calculées par un modèle statistique, ` +
    `avec l'historique public. Pas des scores garantis. 3 crédits gratuits chaque jour : ${link}`;
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

/**
 * What a pack gives, said straight. Never "X HTG le crédit" rounded:
 * 100 HTG / 60 credits is not 2 HTG, and the user can do that maths too.
 * "jusqu'à" because a combo costs more than the 1 credit of one analysis.
 */
export function packLine(credits: number): string {
  return `${credits} crédits · jusqu'à ${credits} analyses, sans expiration`;
}

/**
 * Concrete referral example, only when the arithmetic is exact (we do not
 * know the database's rounding, so we never print a guessed number).
 * 20 % of the 60-credit pack = 12, under the 15 cap.
 */
export function referralExample(percent: number, cap: number, bought = 60): number | null {
  const earned = (bought * percent) / 100;
  return Number.isInteger(earned) && earned > 0 && earned <= cap ? earned : null;
}
