-- Sealed until settled (Maxime, 2026-12-19).
-- Before: get_public_tracker revealed pick, probability and salt as soon
-- as kickoff passed, so anyone could take the paid analysis free in live
-- play. Now the public RPC returns the content only once the row is
-- settled (result is not null). Before and during the match: markets,
-- commitment hash and timestamps only. Idempotent: safe to re-run.

create or replace function public.get_public_tracker(p_limit integer default 200)
returns table (
  id text, match_id text, market text, predicted_pick text, probability numeric,
  result public.pick_result, published_at timestamptz, settled_at timestamptz,
  commitment text, salt text, home_team text, away_team text, league_name text, kickoff_time timestamptz
)
language sql stable security definer set search_path = '' as $$
  select
    r.id::text, r.match_id, r.market,
    case when r.result is not null then r.predicted_pick end,
    case when r.result is not null then r.probability end,
    r.result, r.published_at, r.settled_at, r.commitment,
    case when r.result is not null then r.salt end,
    m.home_team, m.away_team, m.league_name, m.kickoff_time
  from public.predictions_results r
  join public.matches m on m.id = r.match_id
  order by m.kickoff_time desc, r.id
  limit least(greatest(p_limit, 1), 1000);
$$;

revoke execute on function public.get_public_tracker(integer) from public;
grant execute on function public.get_public_tracker(integer) to anon, authenticated;
