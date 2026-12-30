-- One match, one history row (Maxime, 2026-12-29). Two pipeline
-- generations sealed the same match: old SportScore (ss-, "Benfica")
-- and Paryaj (paryaj-, "Benfica Lisbonne"). SportScore sealing is now
-- disabled in code; here the public RPCs stop returning and counting
-- an ss- row that has a paryaj- twin (same league, same kickoff, same
-- market, shared significant name token home AND away, so different
-- matches at the same hour never merge). Sealed rows are never deleted
-- or rewritten; unique ss- rows with no twin stay counted. Totals
-- therefore recalculate on the clean base. Idempotent: safe to re-run.

create or replace function public.winala_team_tokens(p_name text)
returns text[]
language sql immutable set search_path = '' as $$
  select coalesce(array_agg(t), '{}')
  from unnest(regexp_split_to_array(
    translate(lower(coalesce(p_name, '')),
      'àáâäèéêëìíîïòóôöùúûüçñÿ', 'aaaaeeeeiiiioooouuuucny'),
    '[^a-z0-9]+')) as t
  where length(t) >= 3
    and t not in ('fc','cf','sc','ac','rc','cs','cd','ud','sd','club',
                  'de','la','le','the','and','st');
$$;

-- True when this ss- match/market has a paryaj- twin.
create or replace function public.winala_is_ss_duplicate(
  p_match_id text, p_league_id text, p_home text, p_away text,
  p_kickoff timestamptz, p_market text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select p_match_id like 'ss-%' and exists (
    select 1
    from public.matches pm
    join public.predictions_results pr on pr.match_id = pm.id
    where pm.id like 'paryaj-%'
      and pm.league_id = p_league_id
      and pm.kickoff_time = p_kickoff
      and (p_market is null or pr.market = p_market)
      and public.winala_team_tokens(pm.home_team)
            && public.winala_team_tokens(p_home)
      and public.winala_team_tokens(pm.away_team)
            && public.winala_team_tokens(p_away)
  );
$$;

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
  where not public.winala_is_ss_duplicate(r.match_id, m.league_id,
          m.home_team, m.away_team, m.kickoff_time, r.market)
    and (r.market <> 'Score exact'
     or (m.league_id = 'liga' and (m.home_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')
                                or m.away_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')))
     or (m.league_id = 'pl' and (m.home_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')
                              or m.away_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')))
     or (m.league_id = 'seriea' and (m.home_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')
                                  or m.away_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')))
     or (m.league_id = 'l1' and (m.home_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')
                              or m.away_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille'))))
  order by m.kickoff_time desc, r.id
  limit least(greatest(p_limit, 1), 1000);
$$;

revoke execute on function public.get_public_tracker(integer) from public;
grant execute on function public.get_public_tracker(integer) to anon, authenticated;

create or replace function public.get_public_tracker_summary()
returns table (
  market text, settled bigint, wins bigint,
  expected numeric, brier numeric, published bigint
)
language sql stable security definer set search_path = '' as $$
  with base as (
    select r.market, r.result, r.probability
    from public.predictions_results r
    join public.matches m on m.id = r.match_id
    where not public.winala_is_ss_duplicate(r.match_id, m.league_id,
            m.home_team, m.away_team, m.kickoff_time, r.market)
      and (r.market <> 'Score exact'
       or (m.league_id = 'liga' and (m.home_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')
                                  or m.away_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')))
       or (m.league_id = 'pl' and (m.home_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')
                                or m.away_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')))
       or (m.league_id = 'seriea' and (m.home_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')
                                    or m.away_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')))
       or (m.league_id = 'l1' and (m.home_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')
                                or m.away_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille'))))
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

create or replace function public.match_cards(p_from timestamptz, p_to timestamptz)
returns table (
  id text, league_id text, league_name text, home_team text, away_team text,
  kickoff_time timestamptz, status public.match_status,
  confidence text, has_value_bet boolean, is_free boolean, unlocked public.analysis_type
)
language sql stable security definer set search_path = '' as $$
  select m.id, m.league_id, m.league_name, m.home_team, m.away_team, m.kickoff_time, m.status,
         public.confidence_label(p.content_json),
         coalesce(l.calibrated and (p.content_json #>> '{value_bet,edge_percent}')::numeric > 0, false),
         exists (select 1 from public.daily_free_match f where f.match_id = m.id and f.day = public.haiti_today()),
         (select u.analysis_type from public.user_unlocks u where u.user_id = auth.uid() and u.match_id = m.id)
  from public.matches m
  join public.leagues l on l.id = m.league_id
  left join public.model_predictions p on p.match_id = m.id and p.analysis_type = 'STANDARD'
  where m.kickoff_time >= p_from and m.kickoff_time < p_to
    and not public.winala_is_ss_duplicate(m.id, m.league_id,
          m.home_team, m.away_team, m.kickoff_time, null)
  order by m.kickoff_time, m.id
  limit 300;
$$;

revoke execute on function public.match_cards(timestamptz, timestamptz) from public;
grant execute on function public.match_cards(timestamptz, timestamptz) to anon, authenticated;

create or replace function public.search_matches(p_query text)
returns table (
  id text, league_id text, league_name text, home_team text, away_team text,
  kickoff_time timestamptz, status public.match_status,
  confidence text, has_value_bet boolean, is_free boolean, unlocked public.analysis_type
)
language sql stable security definer set search_path = '' as $$
  select m.id, m.league_id, m.league_name, m.home_team, m.away_team, m.kickoff_time, m.status,
         public.confidence_label(p.content_json),
         coalesce(l.calibrated and (p.content_json #>> '{value_bet,edge_percent}')::numeric > 0, false),
         exists (select 1 from public.daily_free_match f where f.match_id = m.id and f.day = public.haiti_today()),
         (select u.analysis_type from public.user_unlocks u where u.user_id = auth.uid() and u.match_id = m.id)
  from public.matches m
  join public.leagues l on l.id = m.league_id
  join public.model_predictions p on p.match_id = m.id and p.analysis_type = 'STANDARD'
  where m.status = 'SCHEDULED' and m.kickoff_time > now()
    and length(btrim(p_query)) >= 2
    and (m.home_team ilike '%' || btrim(p_query) || '%' or m.away_team ilike '%' || btrim(p_query) || '%'
         or m.league_name ilike '%' || btrim(p_query) || '%')
    and not public.winala_is_ss_duplicate(m.id, m.league_id,
          m.home_team, m.away_team, m.kickoff_time, null)
  order by m.kickoff_time, m.id
  limit 40;
$$;

revoke execute on function public.search_matches(text) from public;
grant execute on function public.search_matches(text) to anon, authenticated;
