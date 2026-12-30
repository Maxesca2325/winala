import type { Metadata } from "next";
import { SiteFooter, SiteHeader } from "@/components/site-header";
import { BottomNav } from "@/components/app-chrome";
import { TrackerBody } from "@/components/tracker-body";

export const metadata: Metadata = {
  title: "Historique public",
  description:
    "Tous les pronostics Winala, horodatés avant le coup d'envoi et réglés après le match. Taux de réussite cumulé, visible sans compte.",
};

export default function TrackerPage() {
  return (
    <div className="flex min-h-dvh flex-col pb-[calc(3.5rem+env(safe-area-inset-bottom))]">
      <SiteHeader />
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-8 md:py-12">
        <h1 className="font-display text-5xl leading-none">Historique public</h1>
        <p className="mt-4 text-lg text-text-2">
          Chaque pronostic est publié et horodaté <strong className="text-text">avant</strong> le coup d&apos;envoi, puis réglé après le
          match. Rien n&apos;est effacé, les pertes restent visibles.
        </p>
        <TrackerBody />

        <section className="mt-12 space-y-3 text-text-2">
          <h2 className="text-lg font-semibold text-text">Comment lire ces chiffres</h2>
          <p>
            <strong className="text-text">Réussite</strong> : part des pronostics gagnés parmi ceux réglés (les matchs reportés ou annulés
            ne comptent pas).
          </p>
          <p>
            <strong className="text-text">Attendu</strong> : nombre de pronostics qu&apos;on aurait dû gagner si les probabilités annoncées
            étaient parfaitement justes. Si on gagne beaucoup moins que l&apos;attendu, le modèle est trop optimiste.
          </p>
          <p>
            <strong className="text-text">Haute confiance</strong> : la même histoire, mais seulement les pronostics réglés
            où le modèle annonçait au moins 60 %, sur la fenêtre récente affichée, avec leur nombre, leur période et leur
            confiance moyenne. Elle se lit à côté du taux complet, qui couvre aussi les matchs serrés.
          </p>
          <p>
            <strong className="text-text">Empreinte</strong> : avant le coup d&apos;envoi, le pronostic est scellé. On publie seulement
            son empreinte (SHA-256). Après le match, le pronostic et le code de vérification apparaissent : chacun peut recalculer
            l&apos;empreinte et vérifier qu&apos;on n&apos;a rien changé.
          </p>
          <p>
            <strong className="text-text">Score exact</strong> : il n&apos;existe que sur les grands matchs de Liga, Premier
            League, Serie A et Ligue 1 quand une grande équipe joue, avec le score le plus probable et son vrai pourcentage.
            Les anciennes lignes score exact hors grands matchs ne sont plus affichées. Même le score le plus probable
            n&apos;arrive souvent qu&apos;environ 1 fois sur 8,
            donc son taux de réussite est naturellement bas.
          </p>
        </section>
      </main>
      <SiteFooter />
      <BottomNav />
    </div>
  );
}
