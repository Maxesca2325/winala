-- Tracker totals computed in the database (2026-12-19).
-- get_public_tracker returns at most 1000 recent rows for the cards, so
-- totals summed in the browser went BACKWARDS as Winala grew (564 real,
-- 560 shown). This RPC counts every row, per market plus 'Tous'.
-- Settled = WIN/LOSS only, exactly like the front summary it replaces.
-- No pick content: counts only, safe before and during matches.
-- Idempotent: safe to re-run.

create or replace function public.get_public_tracker_summary()
returns table (
  market text, settled bigint, wins bigint,
  expected numeric, brier numeric, published bigint
)
language sql stable security definer set search_path = '' as $$
  with base as (
    select r.market, r.result, r.probability
    from public.predictions_results r
  ), grouped as (
    select market from base group by market
    union select 'Tous'
  )
  select
    g.market,
    count(b.market) filter (where b.result in ('WIN', 'LOSS')),
    count(b.market) filter (where b.result = 'WIN'),
    coalesce(sum(b.probability) filter (where b.result in ('WIN', 'LOSS')), 0),
    avg(power(b.probability - case when b.result = 'WIN' then 1 else 0 end, 2))
      filter (where b.result in ('WIN', 'LOSS')),
    count(b.market)
  from grouped g
  left join base b on g.market = 'Tous' or b.market = g.market
  group by g.market;
$$;

revoke execute on function public.get_public_tracker_summary() from public;
grant execute on function public.get_public_tracker_summary() to anon, authenticated;
