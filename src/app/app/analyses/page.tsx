import type { Metadata } from "next";
import { MyAnalyses } from "@/components/my-analyses";

export const metadata: Metadata = { title: "Mes analyses" };

export default function AnalysesPage() {
  return <MyAnalyses />;
}
