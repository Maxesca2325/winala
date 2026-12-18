/**
 * Is Winala running as the installed application rather than in a browser
 * tab? Standalone/fullscreen display mode, or the home-screen flag some
 * phones set. Client-only: returns false during the static build.
 */
export function isInstalledApp(): boolean {
  if (typeof window === "undefined") return false;
  if (window.matchMedia("(display-mode: standalone)").matches) return true;
  if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
  return (navigator as { standalone?: boolean }).standalone === true;
}
