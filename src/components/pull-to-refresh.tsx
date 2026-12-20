"use client";

import { useEffect, useRef, useState } from "react";
import { isPullIntent, pullArmed, pullOffset } from "@/lib/pull-refresh-core";

/** Pull-to-refresh for the installed app: standalone mode gets no native
 * gesture from the phone, so pulling down did nothing at all.
 * Strict on purpose — touch only, page at the very top, clearly vertical,
 * never from a field or a zone that scrolls itself, one reload only.
 * On release the service worker is told this refresh is explicit, so it
 * waits for the network instead of serving the old cached page after 6 s. */

function blockedTarget(target: EventTarget | null): boolean {
  let el = target instanceof Element ? target : null;
  if (el?.closest('input, textarea, select, [contenteditable="true"]')) return true;
  while (el && el !== document.body) {
    const style = getComputedStyle(el);
    if (
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      el.scrollHeight > el.clientHeight
    ) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

export function PullToRefresh() {
  const [offset, setOffset] = useState(0);
  const [armed, setArmed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const gesture = useRef<{ x: number; y: number; active: boolean } | null>(null);
  const done = useRef(false);

  useEffect(() => {
    const reset = () => {
      gesture.current = null;
      setOffset(0);
      setArmed(false);
    };

    const onStart = (e: TouchEvent) => {
      if (done.current || e.touches.length !== 1 || window.scrollY > 0) return;
      if (blockedTarget(e.target)) return;
      gesture.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, active: false };
    };

    const onMove = (e: TouchEvent) => {
      const g = gesture.current;
      if (!g || done.current || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - g.x;
      const dy = e.touches[0].clientY - g.y;
      if (!g.active) {
        if (!isPullIntent(dx, dy, window.scrollY)) {
          if (dy < -12 || Math.abs(dx) > 24) gesture.current = null;
          return;
        }
        g.active = true;
      }
      // Intent is clear: own the gesture so the page does not bounce instead.
      e.preventDefault();
      setOffset(pullOffset(dy));
      setArmed(pullArmed(dy));
    };

    const onEnd = async (e: TouchEvent) => {
      const g = gesture.current;
      if (!g?.active || done.current) {
        reset();
        return;
      }
      const dy = (e.changedTouches[0]?.clientY ?? g.y) - g.y;
      gesture.current = null;
      if (!pullArmed(dy)) {
        reset();
        return;
      }
      done.current = true;
      setRefreshing(true);
      setOffset(52);
      try {
        navigator.serviceWorker?.controller?.postMessage({ type: "WINALA_EXPLICIT_REFRESH" });
        const reg = await navigator.serviceWorker?.getRegistration();
        if (reg) {
          await Promise.race([
            reg.update(),
            new Promise((r) => setTimeout(r, 1200)),
          ]);
        }
      } catch {
        /* the reload below is what matters */
      }
      window.location.reload();
    };

    document.addEventListener("touchstart", onStart, { passive: true });
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", reset);
    return () => {
      document.removeEventListener("touchstart", onStart);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", reset);
    };
  }, []);

  if (offset === 0 && !refreshing) return null;
  return (
    <div
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 flex justify-center"
      style={{ paddingTop: "env(safe-area-inset-top)" }}
    >
      <div
        className="mt-2 flex items-center gap-2 rounded-full border border-line bg-surface px-3.5 py-1.5 text-xs font-semibold text-text shadow-lg"
        style={{
          transform: `translateY(${offset - 44}px)`,
          transition: refreshing ? "transform 160ms ease" : undefined,
        }}
      >
        <span
          aria-hidden
          className={`inline-block h-3.5 w-3.5 rounded-full border-2 border-accent border-t-transparent ${refreshing ? "animate-spin" : ""}`}
          style={refreshing ? undefined : { transform: `rotate(${armed ? 180 : offset * 2}deg)` }}
        />
        {refreshing ? "Rafraîchissement…" : armed ? "Relâche pour rafraîchir" : "Tire pour rafraîchir"}
      </div>
    </div>
  );
}
