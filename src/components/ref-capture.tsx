"use client";

import { useEffect } from "react";
import { applyPendingReferrer, captureRefFromUrl, useAuth } from "@/lib/backend";

/**
 * Step 10 referral, invisible: keep the ?ref= a visitor arrived with, then
 * attach it once a session exists (sign-up, Google, email link). Mounted in
 * the root layout because a shared link can land on any page. Renders
 * nothing, says nothing, blocks nothing — see lib/backend.
 */
export function RefCapture() {
  const { session } = useAuth();
  const userId = session?.user.id ?? null;

  useEffect(() => {
    captureRefFromUrl();
  }, []);

  useEffect(() => {
    if (userId) void applyPendingReferrer();
  }, [userId]);

  return null;
}
