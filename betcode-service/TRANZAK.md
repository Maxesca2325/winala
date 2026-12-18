# Paiements Winala : Tranzak / LakayPay

MonCash et NatCash, en HTG, pour les trois packs (100 / 250 / 500 HTG).
Aucun SQL nouveau : `create_payment()` et `confirm_payment()` existaient
déjà (schéma de base + étape 10), l'enum `pay_provider` vaut
MONCASH/NATCASH. La carte n'est pas offerte : elle demanderait une valeur
d'enum de plus et une décision produit.

## Flux
1. `GET /api/tranzak-create` dit seulement si les clés sont en place ; sans
   elles l'app affiche « paiement en cours d'activation », bouton désactivé.
2. `POST /api/tranzak-create` (JWT Supabase) : `create_payment()` avec le
   JWT de l'utilisateur gèle prix et crédits depuis `credit_packs` sur une
   ligne PENDING `WN-XXXXXX` (le navigateur n'envoie aucun prix), puis le
   serveur appelle `POST https://api.tranzak.co/api/gateway/v1/payments`,
   range le `transaction_id` Tranzak sur la ligne et renvoie `payment_url`.
3. `POST /api/tranzak-webhook` : corps brut, HMAC SHA256
   (`X-Tranzak-Signature`, comparaison à temps constant), 401 si invalide.
   `payment.success` ne crédite que si référence ou id Tranzak, montant
   EXACT, HTG et méthode correspondent à la ligne ; le crédit passe par
   `confirm_payment()` (service_role, idempotent). `payment.failed` ferme
   une ligne encore PENDING. Un succès incohérent reste PENDING pour un
   humain, jamais crédité ni effacé.
4. `POST /api/tranzak-verify` : secours au retour dans l'app (Tranzak
   revient sur `/app`). Ligne de l'utilisateur seulement, lecture Tranzak
   par référence puis par id, mêmes contrôles, même `confirm_payment()`.

Callback déclaré chez Tranzak :
`https://winala-betcode.vercel.app/api/tranzak-webhook`
Retour / annulation : `https://maxesca2325.github.io/winala/app`

## Variables Vercel (projet winala-betcode, Production)
Maxime les colle lui-même, jamais en chat, jamais dans le repo :
- `TRANZAK_API_KEY` : page Developer de Tranzak/LakayPay (clé API Live).
- `TRANZAK_WEBHOOK_SECRET` : même page, secret webhook `whsec_…`.
- `SUPABASE_SERVICE_ROLE_KEY` : Supabase, projet Winala, Settings → API
  Keys → clé `service_role` / secret. Jamais la publishable.
Après les trois : redéployer le projet (ou pousser un commit), puis
`GET /api/tranzak-create` doit répondre `{"enabled":true,…}`.

## Tests
`node --test tranzak.test.mjs` : webhook signé valide, doublon, signature
fausse, montant sous/sur, devise, méthode, id inconnu, échec, création
(prix de la base, clé jamais renvoyée), verify de secours, sans clés.
Aucun paiement réel n'a été fait par le code de test.

## Limites connues
- La doc Tranzak ne garantit sur le webhook que `data.transaction_id` et
  `data.amount` ; le reste est lu défensivement, et l'id rangé à la création
  suffit à retrouver la ligne. Le premier vrai paiement doit être surveillé
  dans les logs Vercel.
- Les statuts lus par verify couvrent success/completed/paid/… et
  failed/cancelled/expired/… ; un statut inconnu reste PENDING.
- Obtenir l'accord écrit de Tranzak pour le Live (activité, analyses
  sportives payantes, pas de prise de pari) reste recommandé avant d'ouvrir
  au public, avec frais, délais de reversement et remboursements écrits.
