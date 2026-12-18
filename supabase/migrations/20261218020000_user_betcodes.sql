
-- ── Historique des betcodes générés (2026-12-17) ──
create table if not exists public.user_betcodes (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  code text not null check (code ~ '^[0-9]+$'),
  source text not null default 'personnel' check (source in ('personnel','combo')),
  legs jsonb not null check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) between 1 and 10),
  total_odds numeric(10,3) not null check (total_odds > 1),
  combined_probability numeric(5,4) not null check (combined_probability between 0 and 1),
  link text check (link is null or link like 'https://paryajlakay.com/%' or link like 'https://%.paryajlakay.com/%'),
  created_at timestamptz not null default now()
);
create index if not exists user_betcodes_user_idx on public.user_betcodes (user_id, created_at desc);
alter table public.user_betcodes enable row level security;
drop policy if exists "own betcodes" on public.user_betcodes;
create policy "own betcodes" on public.user_betcodes for select to authenticated using ((select auth.uid()) = user_id);
drop policy if exists "insert own betcodes" on public.user_betcodes;
create policy "insert own betcodes" on public.user_betcodes for insert to authenticated with check ((select auth.uid()) = user_id);
revoke all on public.user_betcodes from anon, authenticated;
grant select, insert on public.user_betcodes to authenticated;
