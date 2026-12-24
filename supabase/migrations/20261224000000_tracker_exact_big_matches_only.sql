-- Exact score only on big matches, public display included (Maxime,
-- 2026-12-24: exact scores were still shared for every match through the
-- public history, because rows sealed before the 2026-12-20 rule stayed
-- displayed and counted). The sealed rows themselves are never deleted
-- or rewritten; the two public RPCs simply stop returning and counting
-- a Score exact row whose match is outside the rule (Liga, Premier
-- League, Serie A, Ligue 1, one of the 14 teams, Monaco out, Marseille
-- kept). Team names below are every spelling seen in production
-- (Paryaj display names plus legacy canonical ones), same list as
-- src/lib/exact-score-core.ts BIG_MATCH_DISPLAY_TEAMS, keyed here by
-- matches.league_id. Idempotent: safe to re-run.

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
  where r.market <> 'Score exact'
     or (m.league_id = 'liga' and (m.home_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')
                                or m.away_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')))
     or (m.league_id = 'pl' and (m.home_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')
                              or m.away_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')))
     or (m.league_id = 'seriea' and (m.home_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')
                                  or m.away_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')))
     or (m.league_id = 'l1' and (m.home_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')
                              or m.away_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')))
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
    where r.market <> 'Score exact'
       or (m.league_id = 'liga' and (m.home_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')
                                  or m.away_team in ('Barcelona','FC Barcelone','Real Madrid','Atlético Madrid','Ath Madrid')))
       or (m.league_id = 'pl' and (m.home_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')
                                or m.away_team in ('Man City','Manchester City','Manchester City FC','Arsenal','Arsenal FC','Liverpool','Liverpool FC','Chelsea','Chelsea FC','Man United','Manchester United','Manchester United FC')))
       or (m.league_id = 'seriea' and (m.home_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')
                                    or m.away_team in ('Inter','Inter Milan','Milan','Milan AC','AC Milan','Juventus','Juventus Turin','Napoli','SSC Naples','Naples')))
       or (m.league_id = 'l1' and (m.home_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')
                                or m.away_team in ('Paris SG','Paris Saint-Germain','PSG','Marseille','Olympique de Marseille')))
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
