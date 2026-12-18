import type { Metadata } from "next";
import { CombosView } from "@/components/combos-view";

export const metadata: Metadata = { title: "Combos" };

export default function CombosPage() {
  return <CombosView />;
}
