import type { Metadata } from "next";
import { OwnerSpace } from "@/components/owner-space";

// Unlisted owner page: no link anywhere in the app, never indexed. The
// address alone protects nothing -- every number comes from database
// functions that answer only to the owner's signed-in account.
export const metadata: Metadata = {
  title: "Winala",
  robots: { index: false, follow: false, nocache: true },
};

export default function OwnerPage() {
  return (
    <main className="mx-auto w-full max-w-2xl flex-1 px-4 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-[calc(env(safe-area-inset-bottom)+2.5rem)]">
      <OwnerSpace />
    </main>
  );
}
