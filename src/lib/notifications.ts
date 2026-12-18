/**
 * One notification at a time (Maxime, 2026-12-17). The install invite goes
 * first; the testers-group invite only appears once the install one is done
 * for this opening -- closed, installed, already installed, or not needed.
 * A window flag plus an event, so the order the two components mount in
 * does not matter.
 */

const INSTALL_DONE_EVENT = "winala-install-invite-done";

/** Set on this device when the person taps Rejoindre, anywhere in the app. */
const GROUP_JOINED_KEY = "winala-beta-group-joined";

export function markInstallInviteDone(): void {
  (window as { __winalaInstallInviteDone?: boolean }).__winalaInstallInviteDone = true;
  window.dispatchEvent(new Event(INSTALL_DONE_EVENT));
}

/** Run `next` once the install invite is done, now if it already is. */
export function whenInstallInviteDone(next: () => void): () => void {
  if ((window as { __winalaInstallInviteDone?: boolean }).__winalaInstallInviteDone) {
    next();
    return () => {};
  }
  window.addEventListener(INSTALL_DONE_EVENT, next, { once: true });
  return () => window.removeEventListener(INSTALL_DONE_EVENT, next);
}

export function betaGroupJoined(): boolean {
  try {
    return Boolean(window.localStorage.getItem(GROUP_JOINED_KEY));
  } catch {
    return false;
  }
}

export function markBetaGroupJoined(): void {
  try {
    window.localStorage.setItem(GROUP_JOINED_KEY, "1");
  } catch {
    /* private mode: nothing to remember with */
  }
}
