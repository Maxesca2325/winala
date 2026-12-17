"use client";

import { useSyncExternalStore } from "react";
import {
  addLeg,
  prune,
  removeLeg,
  type AddResult,
  type BasketLeg,
} from "./basket-core";

export {
  MAX_LEGS,
  combinedProbability,
  legsSignature,
  oneIn,
  totalOdds,
  type BasketLeg,
} from "./basket-core";

/**
 * The person's ticket, kept in THIS browser only (same store pattern as
 * backend.ts / demo-wallet.ts). Nothing is sent anywhere until they tap
 * "Générer mon betcode" themselves. Matches that have started are purged
 * on every read, and once a minute while the app stays open, so a ticket
 * never quietly carries a match already under way.
 */
const KEY = "winala-basket-v1";
const EMPTY: BasketLeg[] = [];

let legs: BasketLeg[] = EMPTY;
let loaded = false;
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function persist() {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(legs));
  } catch {
    /* private mode or blocked storage: the ticket lives in memory */
  }
}

function set(next: BasketLeg[]) {
  legs = next;
  persist();
  listeners.forEach((l) => l());
}

/** Purge started matches; only a real change creates a new snapshot. */
function purge() {
  const next = prune(legs);
  if (next.length !== legs.length) set(next);
}

function load() {
  if (loaded || typeof window === "undefined") return;
  loaded = true;
  try {
    const raw = window.localStorage.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    legs = prune(Array.isArray(parsed) ? (parsed as BasketLeg[]) : []);
    if (raw && JSON.stringify(legs) !== raw) persist(); // write the purge back
  } catch {
    legs = EMPTY;
  }
  // Another tab of the same phone/browser editing the ticket.
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    try {
      const parsed: unknown = e.newValue ? JSON.parse(e.newValue) : [];
      legs = prune(Array.isArray(parsed) ? (parsed as BasketLeg[]) : []);
    } catch {
      legs = EMPTY;
    }
    listeners.forEach((l) => l());
  });
}

function subscribe(l: () => void) {
  load();
  purge();
  listeners.add(l);
  timer ??= setInterval(purge, 60_000);
  return () => {
    listeners.delete(l);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useBasket(): BasketLeg[] {
  return useSyncExternalStore(
    subscribe,
    () => {
      load();
      return legs;
    },
    () => EMPTY,
  );
}

/** Returns what happened so the screen can say it plainly (replaced, full…). */
export function addToBasket(leg: BasketLeg): AddResult {
  load();
  const r = addLeg(legs, leg);
  set(r.legs);
  return r;
}

export function removeFromBasket(matchId: string) {
  load();
  set(removeLeg(legs, matchId));
}

export function clearBasket() {
  load();
  set([]);
}
