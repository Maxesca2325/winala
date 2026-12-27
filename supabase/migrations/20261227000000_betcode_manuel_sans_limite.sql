-- Winala, 2026-12-27 (décision de Maxime) : le betcode manuel, équipes
-- choisies par la personne elle-même, n'a aucune limite de sélections.
-- La limite de 10 reste celle du combo acheté (buy_combo, inchangé).
-- Ici on retire seulement le plafond de 10 sur l'historique des betcodes
-- générés (user_betcodes.legs), pour qu'un betcode manuel de plus de
-- 10 sélections puisse aussi être enregistré dans l'historique.
-- Idempotent : peut être collé plusieurs fois sans erreur.

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.user_betcodes'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%jsonb_array_length(legs)%'
  loop
    execute format('alter table public.user_betcodes drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.user_betcodes
  add constraint user_betcodes_legs_check
  check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) >= 1);
