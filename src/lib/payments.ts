/**
 * Tranzak / LakayPay, browser side. No key, no price, no crediting here:
 * the Vercel service (betcode-service/api/tranzak-*) asks the database for
 * the frozen pack price, opens the Tranzak page, and the signed webhook (or
 * the verify fallback) credits through confirm_payment(). The browser only
 * remembers which WN- reference it left with, so coming back from the
 * payment page -- Tranzak returns to /app, not to the credits screen --
 * can show the real state and re-read the balance.
 */
const SERVICE = (process.env.NEXT_PUBLIC_BETCODE_URL ?? "https://winala-betcode.vercel.app/api/betcode").replace(/\/betcode$/, "");
export const TRANZAK_CREATE_URL = `${SERVICE}/tranzak-create`;
export const TRANZAK_VERIFY_URL = `${SERVICE}/tranzak-verify`;

const KEY = "winala-pending-payment";

export interface PendingPayment {
  reference: string;
  amount: number;
  credits: number;
  provider: string;
  at: number;
}

export function rememberPending(p: Omit<PendingPayment, "at">) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ ...p, at: Date.now() }));
  } catch {
    /* private mode: the webhook still credits, only the banner is lost */
  }
}

export function readPending(): PendingPayment | null {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as PendingPayment;
    if (!/^WN-[A-Za-z0-9-]{4,40}$/.test(p.reference || "")) return null;
    // A week is far beyond any MonCash/NatCash page; older is forgotten.
    if (Date.now() - (p.at || 0) > 7 * 24 * 3600 * 1000) {
      forgetPending();
      return null;
    }
    return p;
  } catch {
    return null;
  }
}

export function forgetPending() {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    /* nothing to clean */
  }
}

export interface VerifyAnswer {
  status: "PENDING" | "COMPLETED" | "FAILED";
  credits_added?: number;
  needs_review?: boolean;
}

/** Ask the server what Tranzak and the database say. Null = no answer. */
export async function verifyPayment(reference: string, token: string): Promise<VerifyAnswer | null> {
  try {
    const res = await fetch(TRANZAK_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ reference }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as VerifyAnswer | null;
    return body && ["PENDING", "COMPLETED", "FAILED"].includes(body.status) ? body : null;
  } catch {
    return null;
  }
}
