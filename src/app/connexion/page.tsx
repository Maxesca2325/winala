import type { Metadata } from "next";
import Link from "next/link";
import { Logo } from "@/components/logo";
import { SignUp } from "@/components/sign-up";

export const metadata: Metadata = { title: "Inscription", robots: { index: false } };

export default function ConnexionPage() {
  return (
    <main className="mx-auto flex w-full max-w-sm flex-1 flex-col px-4 pt-[calc(env(safe-area-inset-top)+2rem)] pb-[calc(env(safe-area-inset-bottom)+2rem)]">
      <Link href="/" className="self-start rounded-md" aria-label="Accueil">
        <Logo />
      </Link>
      {/* The title lives in SignUp: creating an account and signing in are
          two clearly different screens (Maxime, 2026-12-17). */}
      <div className="mt-10">
        <SignUp />
      </div>
      <p className="mt-auto pt-10 text-xs text-text-3">
        18 ans et plus. Un seul compte par personne : les crédits du jour expirent à minuit, heure d&apos;Haïti, et reviennent le lendemain.
      </p>
    </main>
  );
}
