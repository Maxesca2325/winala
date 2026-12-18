"use client";

import { useEffect, useState } from "react";
import { Share, X } from "lucide-react";
import { LogoMark } from "./logo";

/**
 * Install invite (Maxime, 2026-12-17): every time Winala is opened on the
 * web and is not installed yet, ask to install it. Closing it hides it for
 * this session only -- sessionStorage, not localStorage -- so it comes back
 * at the next opening. It never shows when the app already runs installed
 * (standalone display, or the home-screen flag some phones set).
 *
 * Where the browser offers a native install prompt, the button triggers
 * that prompt. Where it does not (the browser decides when to offer it,
 * and some phones never do), short honest instructions instead of a button
 * that would do nothing. Platform-neutral wording: the browser, the
 * installed application, never a brand name.
 */

interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

const SESSION_KEY = "winala-install-invite-closed";

function alreadyInstalled(): boolean {
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
  return (navigator as { standalone?: boolean }).standalone === true;
}

/** Phones where installation goes through the browser's Share menu. */
function shareMenuPhone(): boolean {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  // Tablets that announce themselves as a desktop but have a touch screen.
  return /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
}

export function InstallApp() {
  const [show, setShow] = useState(false);
  const [shareMenu, setShareMenu] = useState(false);
  const [nativePrompt, setNativePrompt] = useState<InstallPromptEvent | null>(null);

  useEffect(() => {
    if (alreadyInstalled()) return;
    try {
      if (window.sessionStorage.getItem(SESSION_KEY)) return;
    } catch {
      /* private mode: the invite still shows, closing just won't stick */
    }
    setShareMenu(shareMenuPhone());
    // Some browsers can say the app is already installed even in a web
    // tab; when they can, believe them and stay quiet.
    const related = (navigator as { getInstalledRelatedApps?: () => Promise<unknown[]> }).getInstalledRelatedApps;
    if (related) {
      related.call(navigator).then((apps) => { if (!apps.length) setShow(true); }).catch(() => setShow(true));
    } else setShow(true);

    const kept = (window as { __winalaInstallPrompt?: InstallPromptEvent }).__winalaInstallPrompt;
    if (kept) setNativePrompt(kept);
    const onPrompt = () => {
      const event = (window as { __winalaInstallPrompt?: InstallPromptEvent }).__winalaInstallPrompt;
      if (event) setNativePrompt(event);
    };
    const onInstalled = () => {
      setShow(false);
      setNativePrompt(null);
    };
    window.addEventListener("winala-install-ready", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("winala-install-ready", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  if (!show) return null;

  function close() {
    setShow(false);
    try {
      window.sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* nothing to remember with */
    }
  }

  async function install() {
    if (!nativePrompt) return;
    const event = nativePrompt;
    setNativePrompt(null); // a prompt event is single-use
    try {
      await event.prompt();
      const { outcome } = await event.userChoice;
      // Accepted: appinstalled closes it. Refused: close for this session,
      // the invite returns at the next opening.
      if (outcome === "dismissed") close();
    } catch {
      close();
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl px-4 pt-3">
      <section
        aria-label="Installer Winala"
        className="relative flex items-start gap-3 rounded-card border border-line bg-surface p-4 pr-11"
      >
        <LogoMark size={36} />
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">Installe Winala sur ton téléphone</h2>
          {nativePrompt ? (
            <>
              <p className="mt-0.5 text-sm text-text-2">
                Une vraie application sur ton écran d&apos;accueil, sans passer par le navigateur à chaque fois.
              </p>
              <button
                type="button"
                onClick={install}
                className="mt-3 flex h-11 items-center justify-center rounded-xl bg-accent px-5 font-semibold text-on-accent hover:bg-accent-press"
              >
                Installer l&apos;application
              </button>
            </>
          ) : shareMenu ? (
            <p className="mt-0.5 text-sm leading-relaxed text-text-2">
              Touche{" "}
              <span className="inline-flex translate-y-0.5 items-center gap-1 font-semibold text-text">
                <Share size={14} aria-hidden="true" /> Partager
              </span>{" "}
              dans le navigateur, puis <strong className="text-text">Sur l&apos;écran d&apos;accueil</strong>. Winala
              s&apos;ouvrira ensuite comme une application.
            </p>
          ) : (
            <p className="mt-0.5 text-sm leading-relaxed text-text-2">
              Ouvre le menu du navigateur, puis{" "}
              <strong className="text-text">Installer l&apos;application</strong> ou{" "}
              <strong className="text-text">Ajouter à l&apos;écran d&apos;accueil</strong>. Winala s&apos;ouvrira ensuite
              comme une application.
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={close}
          aria-label="Fermer pour cette fois"
          className="absolute top-2 right-2 grid size-9 place-items-center rounded-full text-text-2 hover:bg-surface-2 hover:text-text"
        >
          <X size={17} aria-hidden="true" />
        </button>
      </section>
    </div>
  );
}
