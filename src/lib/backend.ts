"use client";

import { createClient, type Session, type SupabaseClient } from "@supabase/supabase-js";
import { useEffect, useSyncExternalStore } from "react";
import { parseBalance, parseReferrerStatus, sanitizeRefCode, type Balance } from "./credits-core";
import type { Team } from "./demo-data";
import type { ModelOutput } from "./model";

/**
 * Live mode: the browser talks to Supabase with the PUBLISHABLE key only.
 * Every rule that matters (credits, unlocks, refunds, payments) runs inside
 * the database (supabase/migrations), never here. Without the env vars the
 * app stays in clearly labelled demo mode.
 */
import { LIVE } from "./live";
export { LIVE };
const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL;
const KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

let client: SupabaseClient | null = null;
export function sb(): SupabaseClient {
  if (!LIVE) throw new Error("Supabase not configured");
  client ??= createClient(URL_!, KEY!, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  return client;
}

/* ───────── session + profile store ───────── */
interface AuthState {
  ready: boolean;
  session: Session | null;
  /** The total every screen spends against (daily + permanent). */
  credits: number | null;
  /** Step 10 split, null while my_balance() does not exist yet (old balance). */
  balance: Balance | null;
}
let auth: AuthState = { ready: !LIVE, session: null, credits: null, balance: null };
const listeners = new Set<() => void>();
const emit = (next: Partial<AuthState>) => {
  auth = { ...auth, ...next };
  listeners.forEach((l) => l());
};
let started = false;

/**
 * The balance, re-read from the database: my_balance() when the step-10
 * migration is in (3 free credits a day, expiring at midnight Haiti time
 * and spent first, plus the credits that never expire), the old single
 * credits_balance until then — a missing RPC must never break the app.
 * Returns the total read, null when nothing could be read (the last known
 * balance then stays on screen instead of a fake 0).
 */
async function loadCredits(): Promise<number | null> {
  const userId = auth.session?.user.id;
  if (!userId) {
    emit({ credits: null, balance: null });
    return null;
  }
  const still = () => auth.session?.user.id === userId; // session may change mid-read
  const { data, error } = await sb().rpc("my_balance");
  const balance = error ? null : parseBalance(data);
  if (balance) {
    if (still()) emit({ credits: balance.total, balance });
    return balance.total;
  }
  const { data: profile, error: e } = await sb().from("profiles").select("credits_balance").eq("id", userId).maybeSingle();
  if (e || typeof profile?.credits_balance !== "number") return null;
  if (still()) emit({ credits: profile.credits_balance, balance: null });
  return profile.credits_balance;
}

/* ───────── referral: the code a visitor arrived with ───────── */
const REF_KEY = "winala-ref";

/** ?ref= on arrival → localStorage, so it survives sign-up, Google and the
 *  email round-trip on the same browser. Latest valid link wins; the
 *  database alone decides whether it may still be attached. */
export function captureRefFromUrl() {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  const code = sanitizeRefCode(url.searchParams.get("ref"));
  if (!url.searchParams.has("ref")) return;
  if (code) {
    try {
      window.localStorage.setItem(REF_KEY, code);
    } catch {
      /* private mode: no referral, never a broken page */
    }
  }
  url.searchParams.delete("ref"); // a clean address bar; hash (auth) untouched
  window.history.replaceState(null, "", url);
}

let referrerBusy = false;
/**
 * Attach the pending code once a session exists, exactly once per definitive
 * answer. Silent by design: OK, unknown code, own code, referrer already
 * set, already purchased — none of it blocks or even interrupts the user,
 * and no raw status is ever shown. A missing RPC or a dead network keeps
 * the code for the next session instead of losing the friend's referral.
 */
export async function applyPendingReferrer() {
  if (!LIVE || referrerBusy || !auth.session || typeof window === "undefined") return;
  let code: string | null = null;
  try {
    code = sanitizeRefCode(window.localStorage.getItem(REF_KEY));
  } catch {
    return;
  }
  if (!code) return;
  referrerBusy = true;
  try {
    const { data, error } = await sb().rpc("set_referrer", { p_code: code });
    if (!error && parseReferrerStatus(data)) window.localStorage.removeItem(REF_KEY);
  } catch {
    /* kept for next time */
  } finally {
    referrerBusy = false;
  }
}

function start() {
  if (started || !LIVE || typeof window === "undefined") return;
  started = true;
  sb()
    .auth.getSession()
    .then(({ data }) => {
      emit({ session: data.session, ready: true });
      loadCredits();
    });
  sb().auth.onAuthStateChange((_e, session) => {
    emit({ session, ready: true });
    loadCredits();
  });
}

export function useAuth() {
  const s = useSyncExternalStore(
    (l) => {
      start();
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => auth,
    () => auth,
  );
  return {
    ...s,
    refreshCredits: loadCredits,
    // unlock / buy_combo answer with the new TOTAL: show it at once, then
    // re-read the daily/permanent split (only the database knows which
    // bucket was spent — the daily credits go first).
    setCredits: (c: number) => {
      emit({ credits: c, balance: null });
      void loadCredits();
    },
  };
}

/** Re-read the balance when the tab comes back (payment done on another app). */
export function useCreditsOnFocus() {
  useEffect(() => {
    if (!LIVE) return;
    const f = () => document.visibilityState === "visible" && loadCredits();
    document.addEventListener("visibilitychange", f);
    return () => document.removeEventListener("visibilitychange", f);
  }, []);
}

/* ───────── data types ───────── */
export interface MatchCard {
  id: string;
  league_id: string;
  league_name: string;
  home_team: string;
  away_team: string;
  kickoff_time: string;
  status: "SCHEDULED" | "LIVE" | "FINISHED" | "POSTPONED" | "CANCELLED";
  confidence: "faible" | "moyenne" | "élevée" | null;
  has_value_bet: boolean;
  is_free: boolean;
  unlocked: "STANDARD" | "DEEP" | null;
}

export interface Analysis {
  analysis_type: "STANDARD" | "DEEP";
  is_lineup_updated: boolean;
  content: ModelOutput;
  charged?: number;
  balance?: number;
}


const PALETTE = ["#2f6fdf", "#c8102e", "#0f8a5f", "#7a3fd1", "#d9730d", "#0e7c86", "#b5179e", "#4d5b70", "#a4161a", "#1b6e3a"];
export function teamFromName(name: string): Team {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const words = name.replace(/[^A-Za-zÀ-ÿ ]/g, "").split(/\s+/).filter(Boolean);
  const short = (words.length > 1 ? words.map((w) => w[0]).join("") : name).slice(0, 3).toUpperCase();
  // 7A: no crests, initial/colour chips only (Paryaj Lakay gives none).
  return { name, short, color: PALETTE[h % PALETTE.length] };
}

const HAITI_TZ = "America/Port-au-Prince";
export const haitiTime = (iso: string) =>
  new Intl.DateTimeFormat("fr-HT", { timeZone: HAITI_TZ, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
export const haitiDay = (iso: string) =>
  new Intl.DateTimeFormat("fr-HT", { timeZone: HAITI_TZ, weekday: "long", day: "numeric", month: "long" }).format(new Date(iso));

/** [start, end) in UTC of a Haiti calendar day, offset from today. */
export function haitiDayRange(offset: number): [string, string] {
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: HAITI_TZ }).format(new Date()); // YYYY-MM-DD
  const [y, m, d] = ymd.split("-").map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d + offset, 12));
  // "GMT-05:00" or "GMT-04:00" (Haiti observes DST).
  const name = new Intl.DateTimeFormat("en-US", { timeZone: HAITI_TZ, timeZoneName: "longOffset" })
    .formatToParts(noon)
    .find((x) => x.type === "timeZoneName")!.value;
  const mm = name.match(/GMT([+-])(\d{2}):(\d{2})/);
  const offMin = mm ? (mm[1] === "-" ? 1 : -1) * (Number(mm[2]) * 60 + Number(mm[3])) : 300;
  const start = new Date(Date.UTC(y, m - 1, d + offset) + offMin * 60000);
  return [start.toISOString(), new Date(start.getTime() + 86400000).toISOString()];
}

export const ERRORS: Record<string, string> = {
  INSUFFICIENT_CREDITS: "Solde insuffisant.",
  MATCH_NOT_AVAILABLE: "Ce match a commencé ou n'est plus disponible.",
  ANALYSIS_NOT_READY: "L'analyse de ce match n'est pas encore prête.",
  NOT_AUTHENTICATED: "Connecte-toi pour débloquer.",
  TOO_MANY_PENDING: "Trop de paiements en attente. Termine ou attends ceux en cours.",
};
export function errorText(msg: string | undefined) {
  const key = Object.keys(ERRORS).find((k) => msg?.includes(k));
  return key ? ERRORS[key] : "Connexion difficile. Réessaie dans un instant.";
}
