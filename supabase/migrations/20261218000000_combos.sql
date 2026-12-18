-- Winala step 8: paid combos. The person chooses 2 to 10 teams and a Haiti
-- day; Winala returns its best combo for that day. Price = teams + 1 credits
-- (2 teams = 3 credits ... 10 teams = 11 credits), decided by Maxime.
--
-- What "best" means here, exactly, nothing hidden:
-- * Pool: the step-4 ticket-factory rules (model/winala_model/tickets.py),
--   applied to the LOCKED Paryaj block already recorded in
--   model_predictions.content_json (app_analyses.py). A selection is eligible
--   only if 0.60 <= p <= 0.90, 1.12 <= odds <= 1.90 and
--   -0.08 <= p*odds - 1 <= +0.02. One selection per match: the least taxed
--   (best edge), never merely the highest probability. So no tiny inflated
--   odds (floor 1.12, p capped at 0.90), no heavily taxed selection, and no
--   "positive edge" mirage (above +2% against odds the model is 70% anchored
--   to, a stale price or a model error is likelier than free money).
-- * Combo of N: the N highest probabilities in that pool. For a fixed N this
--   IS the maximum combined probability (product of the legs, matches treated
--   as independent -- an approximation, stated, never inflated). Chosen over
--   "best total edge" on purpose: edge is already fenced into [-8%, +2%] per
--   leg, and maximising it would systematically pick the LEAST likely legs
--   (p near 0.60, edge near the suspect +2% end) and sell a combo that almost
--   never lands. The person who wants bigger odds chooses more teams; Winala
--   gives, for that size, the combo most likely to pass among honestly priced
--   selections. Honest wording for the UI: "le plus probable parmi les
--   sélections les moins taxées", NOT "le plus sûr possible" (a very likely
--   but heavily taxed selection is deliberately excluded) and never a gain
--   promise: expected_edge is returned and is normally negative (the
--   bookmaker margin, compounded per leg).
-- * Odds and probabilities are the ones RECORDED with the analysis
--   (odds_read_at travels in every leg); Paryaj Lakay may have moved since.
--
-- Window: one precise Haiti calendar day, p_day_offset 0..9 from Haiti today
-- (the pipeline reads Paryaj 10 days ahead). Only SCHEDULED matches kicking
-- off more than 10 minutes from now, so a bought combo is still placeable.
-- combo_availability() tells the UI, per day, ONLY how many matches are
-- eligible -- no name, no selection, no number from a locked analysis -- so a
-- thin day is visible before anyone pays. If fewer than N matches are
-- eligible: COMBO_NOT_ENOUGH and NO debit, ever. Nothing is forced.
--
-- Anti double-debit: unique (user_id, combo_day, teams) plus the profile row
-- lock, exactly like unlock_match. Re-viewing a bought combo is free forever,
-- including after its matches have started (legs are frozen at purchase,
-- started = true in the return). Consequence, deliberate: one combo per day
-- and size -- someone who bought the 5-team combo in the morning cannot buy a
-- fresh 5-team combo for the same day in the evening; another size or another
-- day is a new combo. No automatic refund if a leg is later postponed or
-- cancelled: that is a product decision still to take (unlocks are refunded
-- by the existing trigger, combos are not touched by it).
--
-- Security: same model as the core schema. RLS own-read on user_combos,
-- SECURITY DEFINER functions with search_path = '', EXECUTE revoked from
-- PUBLIC. The pool helper reads locked analyses and is executable by NOBODY
-- but the function owner. Ledger reason 'COMBO' added to the CHECK (clearer
-- audit than reusing UNLOCK; the old constraint is found by its definition,
-- not by an assumed name, so this also works if it was named differently).

-- ───────────────────────────── Table ─────────────────────────────
create table if not exists public.user_combos (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  combo_day date not null,                    -- Haiti local date of the matches
  teams integer not null check (teams between 2 and 10),
  legs jsonb not null check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) = teams),
  total_odds numeric(10,3) not null check (total_odds > 1),
  combined_probability numeric(5,4) not null check (combined_probability between 0 and 1),
  expected_edge numeric(6,4) not null,        -- normally negative: the margin
  credits_spent integer not null check (credits_spent = teams + 1),
  first_kickoff timestamptz not null,
  last_kickoff timestamptz not null,
  created_at timestamptz not null default now(),
  unique (user_id, combo_day, teams)
);
create index if not exists user_combos_user_idx on public.user_combos (user_id, combo_day desc);

alter table public.user_combos enable row level security;
drop policy if exists "own combos" on public.user_combos;
create policy "own combos" on public.user_combos for select to authenticated
  using ((select auth.uid()) = user_id);
revoke all on public.user_combos from anon, authenticated;
grant select on public.user_combos to authenticated;

-- Ledger: allow reason 'COMBO'. Find the existing reason CHECK by definition
-- (its generated name is not assumed); no-op shape if 'COMBO' is already in.
do $$
declare c text;
begin
  select conname into c from pg_constraint
  where conrelid = 'public.credit_ledger'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%SIGNUP%';
  if c is not null then
    execute format('alter table public.credit_ledger drop constraint %I', c);
  end if;
  alter table public.credit_ledger add constraint credit_ledger_reason_check
    check (reason in ('SIGNUP', 'UNLOCK', 'REFUND', 'PURCHASE', 'ADJUST', 'COMBO'));
end;
$$;

-- ───────────────────────────── Pool (private) ─────────────────────────────
-- One least-taxed eligible selection per SCHEDULED match of the Haiti day,
-- from the locked STANDARD analysis. Malformed JSON values are dropped, never
-- cast blindly (a single bad row must not break every combo of the day).
create or replace function public.combo_pool(p_day date)
returns table (
  match_id text, event_id bigint, selection_id bigint, sel_key text,
  label text, match_label text, kickoff_time timestamptz,
  odds numeric, probability numeric, edge numeric, odds_read_at text
)
language sql stable security definer set search_path = '' as $$
  with bounds as (
    select (p_day::timestamp at time zone 'America/Port-au-Prince') as day_start,
           ((p_day + 1)::timestamp at time zone 'America/Port-au-Prince') as day_end
  ),
  cands as (
    select m.id as match_id,
           case when (pr.content_json #>> '{paryaj,event_id}') ~ '^[0-9]+$'
                then (pr.content_json #>> '{paryaj,event_id}')::bigint end as event_id,
           case when (s.sel ->> 'selection_id') ~ '^[0-9]+$'
                then (s.sel ->> 'selection_id')::bigint end as selection_id,
           s.sel ->> 'key' as sel_key,
           s.sel ->> 'label' as label,
           m.home_team || ' – ' || m.away_team as match_label,
           m.kickoff_time,
           case when (s.sel ->> 'odds') ~ '^[0-9]+(\.[0-9]+)?$'
                then (s.sel ->> 'odds')::numeric end as odds,
           case when (s.sel ->> 'probability') ~ '^[0-9]+(\.[0-9]+)?$'
                then (s.sel ->> 'probability')::numeric end as probability,
           pr.content_json #>> '{paryaj,odds_read_at}' as odds_read_at
    from bounds b
    join public.matches m
      on m.status = 'SCHEDULED'
     and m.kickoff_time >= b.day_start and m.kickoff_time < b.day_end
     and m.kickoff_time > now() + interval '10 minutes'
    join public.model_predictions pr
      on pr.match_id = m.id and pr.analysis_type = 'STANDARD'
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(pr.content_json #> '{paryaj,selections}') = 'array'
           then pr.content_json #> '{paryaj,selections}' else '[]'::jsonb end) as s(sel)
  )
  select distinct on (c.match_id)
         c.match_id, c.event_id, c.selection_id, c.sel_key, c.label,
         c.match_label, c.kickoff_time, c.odds, c.probability,
         round(c.probability * c.odds - 1, 4) as edge, c.odds_read_at
  from cands c
  where c.event_id is not null and c.selection_id is not null
    and c.sel_key is not null and coalesce(c.label, '') <> ''
    and c.probability between 0.60 and 0.90
    and c.odds between 1.12 and 1.90
    and c.probability * c.odds - 1 between -0.08 and 0.02
  order by c.match_id, (c.probability * c.odds - 1) desc, c.probability desc, c.sel_key;
$$;
revoke execute on function public.combo_pool(date) from public, anon, authenticated;

-- ───────────────────────────── Availability (counts only) ─────────────────────────────
-- Per Haiti day: how many matches are eligible, nothing else. No team name,
-- no selection, no probability -- a locked analysis leaks nothing through a
-- count. Callable before login so the UI can show real sizes and prices.
create or replace function public.combo_availability(p_days integer default 10)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_days integer := least(greatest(coalesce(p_days, 10), 1), 10);
  v_out jsonb := '[]'::jsonb;
  v_off integer;
  v_day date;
  v_n integer;
begin
  for v_off in 0 .. v_days - 1 loop
    v_day := public.haiti_today() + v_off;
    select count(*) into v_n from public.combo_pool(v_day);
    v_out := v_out || jsonb_build_object(
      'day_offset', v_off,
      'day', v_day,
      'eligible_matches', v_n,
      'max_teams', case when v_n >= 2 then least(10, v_n) else 0 end);
  end loop;
  return jsonb_build_object('days', v_out);
end;
$$;

-- ───────────────────────────── Buy (atomic debit) ─────────────────────────────
create or replace function public.buy_combo(p_teams integer, p_day_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day date;
  v_bal integer;
  v_cost integer;
  v_charged integer := 0;
  v_eligible integer;
  v_combo public.user_combos%rowtype;
  v_legs jsonb;
  v_total numeric;
  v_prob numeric;
  v_first timestamptz;
  v_last timestamptz;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  if p_teams is null or p_teams not between 2 and 10 then
    raise exception 'COMBO_INVALID_TEAMS' using errcode = '22023';
  end if;
  if p_day_offset is null or p_day_offset not between 0 and 9 then
    raise exception 'COMBO_INVALID_DAY' using errcode = '22023';
  end if;
  v_day := public.haiti_today() + p_day_offset;
  v_cost := p_teams + 1;

  -- Same serialization as unlock_match: concurrent calls for this user queue
  -- on the profile row, so a double tap debits once. Unique constraint below
  -- is the backstop.
  select credits_balance into v_bal from public.profiles where id = v_uid for update;
  if not found then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;

  select * into v_combo from public.user_combos
  where user_id = v_uid and combo_day = v_day and teams = p_teams;

  if v_combo.id is null then
    -- Best combo of N: N highest probabilities of the least-taxed pool
    -- (= maximum combined probability for this size; see header). Ties are
    -- deterministic: better edge, then earlier kickoff, then match id.
    with pool as (select * from public.combo_pool(v_day)),
    picked as (
      select * from pool
      order by probability desc, edge desc, kickoff_time, match_id
      limit p_teams
    )
    select (select count(*) from pool),
           jsonb_agg(jsonb_build_object(
             'match_id', match_id,
             'event_id', event_id,
             'selection_id', selection_id,
             'key', sel_key,
             'label', label,
             'match_label', match_label,
             'kickoff_utc', to_char(kickoff_time at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'odds', odds,
             'probability', probability,
             'edge', edge,
             'odds_read_at', odds_read_at)
             order by kickoff_time, match_id),
           exp(sum(ln(odds))), exp(sum(ln(probability))),
           min(kickoff_time), max(kickoff_time)
      into v_eligible, v_legs, v_total, v_prob, v_first, v_last
    from picked;

    if coalesce(v_eligible, 0) < p_teams then
      raise exception 'COMBO_NOT_ENOUGH' using errcode = 'P0001',
        detail = format('eligible=%s requested=%s day=%s',
                        coalesce(v_eligible, 0), p_teams, v_day);
    end if;
    if v_bal < v_cost then
      raise exception 'INSUFFICIENT_CREDITS' using errcode = 'P0001',
        detail = format('balance=%s cost=%s', v_bal, v_cost);
    end if;

    update public.profiles set credits_balance = credits_balance - v_cost where id = v_uid;
    insert into public.user_combos
      (user_id, combo_day, teams, legs, total_odds, combined_probability,
       expected_edge, credits_spent, first_kickoff, last_kickoff)
    values
      (v_uid, v_day, p_teams, v_legs, round(v_total, 3), round(v_prob, 4),
       round(v_prob * v_total - 1, 4), v_cost, v_first, v_last)
    returning * into v_combo;
    insert into public.credit_ledger (user_id, delta, reason, ref)
    values (v_uid, -v_cost, 'COMBO', v_day::text || ':' || p_teams::text || ':' || v_combo.id::text);
    v_bal := v_bal - v_cost;
    v_charged := v_cost;
  end if;

  return jsonb_build_object(
    'id', v_combo.id,
    'combo_day', v_combo.combo_day,
    'day_offset', p_day_offset,
    'teams', v_combo.teams,
    'legs', v_combo.legs,
    'total_odds', v_combo.total_odds,
    'combined_probability', v_combo.combined_probability,
    'expected_edge', v_combo.expected_edge,
    'credits_spent', v_combo.credits_spent,
    'charged', v_charged,
    'balance', v_bal,
    'already_owned', v_charged = 0,
    'first_kickoff', to_char(v_combo.first_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'last_kickoff', to_char(v_combo.last_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'started', v_combo.first_kickoff <= now(),
    'created_at', v_combo.created_at);
end;
$$;

-- ───────────────────────────── Re-view ─────────────────────────────
-- The table is also directly readable under RLS (own rows); this RPC returns
-- the same shape as buy_combo, newest day first, for a simple UI.
create or replace function public.my_combos(p_limit integer default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', c.id, 'combo_day', c.combo_day, 'teams', c.teams,
             'legs', c.legs, 'total_odds', c.total_odds,
             'combined_probability', c.combined_probability,
             'expected_edge', c.expected_edge,
             'credits_spent', c.credits_spent,
             'first_kickoff', to_char(c.first_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'last_kickoff', to_char(c.last_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
             'started', c.first_kickoff <= now(),
             'created_at', c.created_at)
             order by c.combo_day desc, c.teams)
    from (select * from public.user_combos where user_id = v_uid
          order by combo_day desc, teams
          limit least(greatest(coalesce(p_limit, 30), 1), 100)) c),
    '[]'::jsonb);
end;
$$;

revoke execute on function public.combo_availability(integer) from public;
revoke execute on function public.buy_combo(integer, integer) from public, anon;
revoke execute on function public.my_combos(integer) from public, anon;
grant execute on function public.combo_availability(integer) to anon, authenticated;
grant execute on function public.buy_combo(integer, integer) to authenticated;
grant execute on function public.my_combos(integer) to authenticated;
