"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { LIVE, useAuth } from "@/lib/backend";
import { isInstalledApp } from "@/lib/installed-app";

/**
 * First opening of the installed application (Maxime, 2026-12-17): on some
 * phones the installed copy has its own storage, separate from the browser,
 * so a person signed in on the web lands signed out here with no explanation
 * ("Connecte-toi d'abord" on a screen that looks broken). Instead, the very
 * first installed opening with no session goes straight to the sign-in
 * screen, which explains the one-time sign-in. The session then persists in
 * the installed copy (Supabase persistSession + auto refresh), so this runs
 * once: the flag is set before leaving, and nobody is ever forced again --
 * going back to browse the matches without an account stays possible.
 */
const WELCOMED_KEY = "winala-installed-welcomed";

export function InstalledFirstLaunch() {
  const { ready, session } = useAuth();
  const pathname = usePathname();
  const router = useRouter();

  useEffect(() => {
    if (!LIVE || !ready || session) return;
    if (pathname !== "/app" && pathname !== "/app/") return;
    if (!isInstalledApp()) return;
    try {
      if (window.localStorage.getItem(WELCOMED_KEY)) return;
      window.localStorage.setItem(WELCOMED_KEY, "1");
    } catch {
      return; // no storage: never risk a redirect loop
    }
    router.replace("/connexion?installe=1");
  }, [ready, session, pathname, router]);

  return null;
}
