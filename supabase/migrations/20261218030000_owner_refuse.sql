-- Winala, espace propriétaire : refuser un paiement en cours (2026-12-17).
-- Pendant de winala_owner_confirm, appliquée à la main par Maxime dans
-- Supabase comme le reste de l'espace propriétaire. Réversible :
-- drop function public.winala_owner_refuse(text);
--
-- PENDING -> FAILED, rien d'autre : aucun crédit, aucun ledger, la ligne
-- reste dans l'historique avec sa référence. Le service Tranzak refuse de
-- créditer une transaction FAILED avant même d'appeler confirm_payment,
-- donc un webhook tardif ne rouvre pas un paiement refusé. Idempotent :
-- une transaction déjà fermée (FAILED ou COMPLETED) est rendue telle
-- quelle, jamais touchée. Seul le propriétaire, vérifié en base.

create or replace function public.winala_owner_refuse(p_reference text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare tx public.transactions%rowtype;
begin
  if not public.winala_is_owner() then
    raise exception 'NOT_OWNER' using errcode = '42501';
  end if;
  select * into tx from public.transactions where reference = trim(p_reference) for update;
  if not found then
    raise exception 'TX_NOT_FOUND' using errcode = 'P0002';
  end if;
  if tx.status <> 'PENDING' then
    return jsonb_build_object('status', tx.status, 'reference', tx.reference, 'changed', false);
  end if;
  update public.transactions set status = 'FAILED'
  where id = tx.id and status = 'PENDING';
  return jsonb_build_object('status', 'FAILED', 'reference', tx.reference, 'changed', true);
end;
$$;

revoke all on function public.winala_owner_refuse(text) from public, anon;
grant execute on function public.winala_owner_refuse(text) to authenticated;
