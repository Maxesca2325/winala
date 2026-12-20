"use client";

import { useEffect } from "react";
import { BASE_PATH } from "@/lib/base-path";

const OFFLINE_URL = `${BASE_PATH}/offline${process.env.NEXT_PUBLIC_TRAILING_SLASH === "1" ? "/" : ""}`;

/** Registers /sw.js in production only (dev reloads would fight the cache).
 * Also checks for a new worker on open and when the app comes back to the
 * front — an installed app can otherwise sit on an old worker for days —
 * and reloads once when a new one takes over, never on first install. */
export function ServiceWorker() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production") return;
    if (!("serviceWorker" in navigator)) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    let registration: ServiceWorkerRegistration | undefined;
    let reloading = false;

    const onControllerChange = () => {
      if (!hadController || reloading) return;
      if (sessionStorage.getItem("winala-sw-reloaded")) return;
      reloading = true;
      sessionStorage.setItem("winala-sw-reloaded", "1");
      window.location.reload();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") registration?.update().catch(() => {});
    };
    navigator.serviceWorker.addEventListener("controllerchange", onControllerChange);
    document.addEventListener("visibilitychange", onVisible);

    const register = () => {
      navigator.serviceWorker
        .register(`${BASE_PATH}/sw.js?offline=${encodeURIComponent(OFFLINE_URL)}`, {
          scope: `${BASE_PATH}/`,
          updateViaCache: "none",
        })
        .then((reg) => {
          registration = reg;
          return reg.update();
        })
        .catch(() => {
          /* offline-first is a bonus, never a blocker */
        });
    };
    if (document.readyState === "complete") register();
    else window.addEventListener("load", register, { once: true });
    return () => {
      navigator.serviceWorker.removeEventListener("controllerchange", onControllerChange);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);
  return null;
}
