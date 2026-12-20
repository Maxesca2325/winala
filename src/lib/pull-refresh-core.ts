/** Pure gesture rules for pull-to-refresh, kept testable away from the DOM.
 * The installed app (standalone) gets no native gesture from the phone, so
 * Winala provides its own — but only at the very top of the page, only for a
 * clearly vertical downward pull, so normal scrolling is never hijacked. */

/** Raw finger travel (px) that arms the refresh on release. */
export const PULL_THRESHOLD = 72;
/** Below this travel we are not sure it is a pull yet: never preventDefault. */
export const PULL_INTENT_PX = 12;

/** True once the gesture is unambiguously a downward pull from the top. */
export function isPullIntent(dx: number, dy: number, scrollY: number): boolean {
  return scrollY <= 0 && dy > PULL_INTENT_PX && dy > Math.abs(dx) * 1.5;
}

/** Indicator travel: damped so it feels like resistance, capped. */
export function pullOffset(dy: number): number {
  if (dy <= 0) return 0;
  return Math.min(96, Math.round(dy * 0.55));
}

export function pullArmed(dy: number): boolean {
  return dy >= PULL_THRESHOLD;
}
