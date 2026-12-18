"use client";

import { useEffect, useState } from "react";
import { EllipsisVertical, HousePlus, Share, X } from "lucide-react";
import { LogoMark } from "./logo";

/**
 * Install invite (Maxime, 2026-12-17): every time Winala is opened on the
 * web and is not installed yet, ask to install it. Closing it hides it for
 * this session only -- sessionStorage, not localStorage -- so it comes back
 * at the next opening. It never shows when the app already runs installed
 * (standalone display, or the home-screen flag some phones set).
 *
 * Presented as a notification sliding down from the top of the screen,
 * with one visible "Installer" button (Maxime, 2026-12-17 evening). Where
 * the browser offers a native install prompt, that button installs in one
 * tap. Where the system forbids direct installation, the same button opens
 * the short visual steps -- never a fake promise. Platform-neutral wording:
 * the browser, the installed application, never a brand name.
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
  const [entered, setEntered] = useState(false);
  const [steps, setSteps] = useState(false);

  // Slide down like a notification, once it is on screen.
  useEffect(() => {
    if (!show) return;
    const id = requestAnimationFrame(() => requestAnimationFrame(() => setEntered(true)));
    return () => cancelAnimationFrame(id);
  }, [show]);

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
    if (!nativePrompt) return setSteps((v) => !v);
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

  const step = (n: number, icon: React.ReactNode, text: React.ReactNode) => (
    <li className="flex items-center gap-3 py-1.5">
      <span className="grid size-6 shrink-0 place-items-center rounded-full bg-accent text-xs font-bold text-on-accent">{n}</span>
      <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-text">{icon}</span>
      <span className="text-sm leading-snug text-text-2">{text}</span>
    </li>
  );

  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-50 px-3 pt-[calc(env(safe-area-inset-top)+0.75rem)]">
      <section
        role="alert"
        aria-label="Installer Winala"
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
            <h2 className="leading-tight font-semibold">Installe Winala sur ton téléphone</h2>
            <p className="text-[0.82rem] leading-snug text-text-2">Une vraie application sur ton écran d&apos;accueil.</p>
          </div>
          <button
            type="button"
            onClick={close}
            aria-label="Fermer pour cette fois"
            className="grid size-8 shrink-0 place-items-center self-start rounded-full bg-surface-2 text-text-2 hover:text-text"
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          onClick={install}
          aria-expanded={nativePrompt ? undefined : steps}
          className="mt-3 flex h-12 w-full items-center justify-center rounded-xl bg-accent text-base font-bold text-on-accent hover:bg-accent-press"
        >
          Installer
        </button>

        {steps && !nativePrompt && (
          <div className="pt-2">
            <ol>
              {shareMenu ? (
                <>
                  {step(1, <Share size={17} aria-hidden="true" />, <>Touche <strong className="text-text">Partager</strong> dans le navigateur, en bas de l&apos;écran.</>)}
                  {step(2, <HousePlus size={17} aria-hidden="true" />, <>Choisis <strong className="text-text">Sur l&apos;écran d&apos;accueil</strong>, puis <strong className="text-text">Ajouter</strong>.</>)}
                </>
              ) : (
                <>
                  {step(1, <EllipsisVertical size={17} aria-hidden="true" />, <>Ouvre le <strong className="text-text">menu du navigateur</strong>.</>)}
                  {step(2, <HousePlus size={17} aria-hidden="true" />, <>Choisis <strong className="text-text">Installer l&apos;application</strong> ou <strong className="text-text">Ajouter à l&apos;écran d&apos;accueil</strong>.</>)}
                </>
              )}
            </ol>
            <p className="pt-1 text-xs text-text-3">
              Sur ce téléphone, le navigateur ne laisse aucun site installer tout seul : ces deux touches sont le vrai chemin, et
              Winala s&apos;ouvrira ensuite comme une application.
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
