"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { LogoMark } from "./logo";
import { BETA_GROUP_URL } from "@/lib/features";
import { betaGroupJoined, markBetaGroupJoined, whenInstallInviteDone } from "@/lib/notifications";

/**
 * Testers-group invite as a notification (Maxime, 2026-12-17 evening),
 * same style as the install invite, never at the same time: installation
 * first, this one only once that is done for this opening, after a short
 * breath. Once per opening at most -- shown means marked for the session,
 * whatever screen the person moves to -- dismissible, and tapping
 * Rejoindre anywhere in the app silences it on this device for good.
 * BETA_GROUP_URL null at launch removes it with everything else.
 */

const SESSION_KEY = "winala-beta-group-invite-shown";

export function BetaGroupNotification() {
  const [show, setShow] = useState(false);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    if (!show) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
    return () => cancelAnimationFrame(id);
  }, [show]);

  useEffect(() => {
    if (!BETA_GROUP_URL || betaGroupJoined()) return;
    try {
      if (window.sessionStorage.getItem(SESSION_KEY)) return;
    } catch {
      /* private mode: it still shows once, this mount only */
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = whenInstallInviteDone(() => {
      // A short breath after the install invite, never a pile-up.
      timer = setTimeout(() => {
        if (betaGroupJoined()) return;
        try {
          window.sessionStorage.setItem(SESSION_KEY, "1");
        } catch {
          /* nothing to remember with */
        }
        setShow(true);
      }, 1500);
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (!show || !BETA_GROUP_URL) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 px-3 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
      <section
        role="alert"
        aria-label="Rejoindre le groupe des testeurs"
        className={`pointer-events-auto relative mx-auto w-full max-w-md rounded-[1.4rem] border border-line bg-surface/95 p-3.5 shadow-2xl shadow-black/40 backdrop-blur-xl transition-all duration-500 ease-out ${
          entered ? "translate-y-0 opacity-100" : "-translate-y-[130%] opacity-0"
        }`}
      >
        <div className="flex items-center gap-3">
          <LogoMark size={42} className="shrink-0" />
          <div className="min-w-0 flex-1">
            <p className="flex items-baseline justify-between gap-2 text-[0.68rem] font-semibold tracking-wide text-text-3 uppercase">
              Winala <span className="font-normal normal-case">maintenant</span>
            </p>
            <h2 className="leading-tight font-semibold">Rejoins le groupe des testeurs</h2>
            <p className="text-[0.82rem] leading-snug text-text-2">
              Le groupe WhatsApp de la bêta : ce qui marche, ce qui casse, et un cadeau au lancement.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShow(false)}
            aria-label="Fermer pour cette fois"
            className="grid size-8 shrink-0 place-items-center self-start rounded-full bg-surface-2 text-text-2 hover:text-text"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <a
          href={BETA_GROUP_URL}
          target="_blank"
          rel="noopener noreferrer"
          onClick={() => {
            markBetaGroupJoined();
            setShow(false);
          }}
          className="mt-3 flex h-12 w-full items-center justify-center rounded-xl bg-accent text-base font-bold text-on-accent hover:bg-accent-press"
        >
          Rejoindre le groupe
        </a>
      </section>
    </div>
  );
}
