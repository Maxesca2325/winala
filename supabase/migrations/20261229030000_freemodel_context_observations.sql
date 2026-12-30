-- Dixon + IA, observation only (Maxime, 2026-12-29). FreeModel reads
-- ESPN news context of upcoming matches and seals a structured
-- absence signal per match per day. No probability is stored here
-- and none is changed by it; an adjustment only exists if a later
-- backtest on sealed predictions proves a gain. service_role only,
-- RLS on, no anon or authenticated access, no UI surface.
create table public.freemodel_context_observations (
  id bigserial primary key,
  espn_event_id text not null,
  observed_day date not null,
  league text not null,
  espn_league_code text,
  kickoff_utc timestamptz not null,
  home_team_espn text not null,
  away_team_espn text not null,
  home_team_winala text,
  away_team_winala text,
  model text not null,
  signal jsonb not null,
  news_headlines jsonb,
  usage jsonb,
  collected_at timestamptz default now(),
  unique (espn_event_id, observed_day)
);
alter table public.freemodel_context_observations enable row level security;
revoke all on public.freemodel_context_observations from anon, authenticated;
grant select, insert on public.freemodel_context_observations to service_role;
