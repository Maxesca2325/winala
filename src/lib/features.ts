/**
 * Interrupteurs produit, un seul endroit.
 *
 * Parrainage : mis en pause par Maxime le 2026-12-17 (« pour le moment
 * mets indisponible le mode parrainage »). Rien n'est supprimé : les tables
 * et fonctions Supabase restent en place, les crédits de parrainage déjà
 * gagnés restent visibles et dépensables. Tant que c'est false, la carte
 * parrainage affiche « bientôt disponible », aucun lien n'est proposé et
 * un code ?ref= dans une URL ne lie personne.
 * Pour le rallumer : passer REFERRAL_ENABLED à true et déployer. C'est tout.
 */
export const REFERRAL_ENABLED = false;

/**
 * Groupe WhatsApp des testeurs, lien donné par Maxime le 2026-12-17.
 * Visible pendant la bêta seulement : au lancement, passer à null et le
 * bouton disparaît partout. C'est le seul endroit où le lien vit.
 */
export const BETA_GROUP_URL: string | null =
  "https://chat.whatsapp.com/Chg2DLIGPa0FOaQolZfAzs?s=cl&p=i&iam=2";
