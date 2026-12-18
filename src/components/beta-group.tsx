"use client";

import { MessagesSquare } from "lucide-react";
import { BETA_GROUP_URL } from "@/lib/features";
import { markBetaGroupJoined } from "@/lib/notifications";

/**
 * Compact testers-group strip for the Matchs screen (Maxime, 2026-12-17:
 * the group must be where people actually pass, not only on Credits). One
 * line, one tap to WhatsApp, small enough not to crush the matches. Same
 * BETA_GROUP_URL constant: null at launch removes it everywhere.
 */
export function BetaGroupStrip() {
  if (!BETA_GROUP_URL) return null;
  return (
    <a
      href={BETA_GROUP_URL}
      target="_blank"
      rel="noopener noreferrer"
      onClick={markBetaGroupJoined}
      className="mb-3 flex items-center gap-3 rounded-card border border-line bg-surface px-3.5 py-2.5"
    >
      <MessagesSquare size={18} className="shrink-0 text-accent-ink" aria-hidden="true" />
      <span className="min-w-0 flex-1 text-sm leading-snug">
        <strong>Groupe des testeurs</strong>
        <span className="block text-xs text-text-2">Bêta en cours, cadeau au lancement</span>
      </span>
      <span className="flex h-10 shrink-0 items-center rounded-full bg-accent px-4 text-sm font-semibold text-on-accent">
        Rejoindre
      </span>
    </a>
  );
}
