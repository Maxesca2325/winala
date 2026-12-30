-- Dixon + IA, observation only (Maxime, 2026-12-29).
-- Confirmed ESPN lineups of finished matches, collected after the fact
-- so a later backtest can measure whether an absence adjustment would
-- have beaten Dixon alone on sealed predictions. Nothing here feeds a
-- published probability; the adjustment does not exist until that
-- backtest proves a gain. service_role only: no public read, no user
-- write, no UI surface.

create table public.espn_lineup_observations (
  id bigint generated always as identity primary key,
  espn_event_id text not null unique,
  league text not null,
  espn_league_code text,
  kickoff_utc timestamptz not null,
  home_team_espn text not null,
  away_team_espn text not null,
  home_team_winala text,
  away_team_winala text,
  home_formation text,
  away_formation text,
  home_starters jsonb not null,
  away_starters jsonb not null,
  home_bench jsonb not null default '[]'::jsonb,
  away_bench jsonb not null default '[]'::jsonb,
  home_goals integer,
  away_goals integer,
  collected_at timestamptz not null default now()
);
create index espn_lineup_observations_league_kickoff
  on public.espn_lineup_observations (league, kickoff_utc desc);
alter table public.espn_lineup_observations enable row level security;
revoke all on public.espn_lineup_observations from anon, authenticated;
grant select, insert on public.espn_lineup_observations to service_role;
