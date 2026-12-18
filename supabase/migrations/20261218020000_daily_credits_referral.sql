-- Winala step 10 (database): 3 free credits every Haiti day, new pack
-- sizes, and referral. Decisions taken by Maxime:
-- * Packs: 100 HTG = 60 credits, 250 HTG = 180, 500 HTG = 420.
--   1 credit = 1 analysis (STANDARD); combos stay teams + 1 credits.
-- * 3 free credits per Haiti day (America/Port-au-Prince), gone at Haiti
--   midnight, spent BEFORE bought credits. Bought credits never expire.
-- * Referral: the referrer earns 20% of the credits the referee BUYS,
--   capped at 15 credits per referee in total. Nothing at sign-up, no
--   self-referral, one referrer per account, every bonus in the ledger.
--
-- PREREQUISITE: 20261218000000_combos.sql must already be applied (this
-- migration recreates buy_combo and extends user_combos), on top of the
-- core schema. It is written to be re-runnable as far as that is possible
-- (add column if not exists, create or replace, on conflict updates); the
-- backfill below only touches rows whose split is still all zero.
--
-- How the daily credits work, exactly:
-- * profiles.credits_balance stays the PERMANENT balance (bought, referral,
--   sign-up). profiles.daily_credits + profiles.daily_credits_day hold the
--   free ones. Lazy reset: the first balance read or spend of a new Haiti
--   day sets daily = 3, in the same transaction, under the profile row
--   lock -- no cron, no double grant, and an unused day never accumulates.
-- * unlock_match and buy_combo debit daily first, then permanent, and
--   refuse only when the TOTAL is below the cost. 'balance' in their
--   returns is now the total remaining; daily_balance / permanent_balance
--   (and the charged split) are added. Everything else is unchanged:
--   already-owned is free, today's free match is free, DEEP still costs 2
--   (upgrade pays the difference), combo price and pool are untouched.
-- * The split actually spent is recorded per unlock / combo
--   (permanent_credits_spent, daily_credits_spent, daily_day), because a
--   refund must not turn an expired free credit into a permanent one:
--   refund_match always returns the permanent part; the daily part comes
--   back as daily credits ONLY if it was spent today (Haiti), capped so
--   the daily balance never exceeds the 3 allowance, and is otherwise
--   lost. Combos still have NO automatic refund (product decision open
--   since step 8); their split is recorded so one can be built honestly.
-- * One subtlety: an unlock row is unique per match, so a STANDARD bought
--   with a daily credit on day A and upgraded with a daily credit on day B
--   keeps only day B's daily part as refundable (day A's had already
--   expired for refund purposes). credits_spent keeps the full history.
-- * Unlocks/combos from before this migration: credits_spent is treated as
--   permanent (that is what was debited then).
-- * The ledger records spends, purchases, refunds (the amount actually
--   returned) and referral bonuses. The daily grant/expiry itself is NOT
--   ledgered (3 rows a day per active account, no audit value: the reset
--   is deterministic), so sum(ledger) no longer equals a balance.
-- * Unchanged on purpose, flagged for a product decision: the sign-up
--   gift of 3 PERMANENT credits (once per identity) and the daily free
--   match both still exist, so a new account has 3 + 3 on its first day.
--
-- Referral rules, exactly:
-- * profiles.referral_code already exists (unique). set_referrer(code)
--   links the caller to that code's owner, once, and only before the
--   caller's first COMPLETED purchase -- so a code cannot be attached
--   retroactively to money already spent, and an existing paying account
--   cannot be "adopted". Clean statuses, no exception: OK, UNKNOWN_CODE,
--   SELF_REFERRAL, ALREADY_HAS_REFERRER, ALREADY_PURCHASED,
--   NOT_AUTHENTICATED.
-- * confirm_payment, after crediting the buyer, pays the referrer
--   floor(20% of credits bought), capped at 15 minus what that referee
--   already earned them (60 credits -> 12, the next purchase adds at
--   most 3). Bonus credits are permanent. The existing idempotence
--   (reference + provider external_ref) covers the bonus too: it is paid
--   inside the one transaction that flips the payment to COMPLETED, so a
--   webhook retry or a verify poll can never pay it twice.
-- * my_referral() shows the caller's code, counts and per-referee earned
--   amounts only -- never a referee's id, email or phone.
-- * Known limits: multi-account abuse is bounded, not eliminated (a fake
--   referee must really buy, and 15 credits is a quarter of the smallest
--   pack); two accounts referring each other and buying in the same
--   instant can deadlock, Postgres aborts one payment confirmation and
--   the idempotent retry succeeds.
--
-- Security: same model as the core schema. referrals has RLS and NO client
-- policy or grant (RPC only); SECURITY DEFINER functions with
-- search_path = '', EXECUTE revoked from PUBLIC and granted explicitly.
-- The daily-reset helper is executable by nobody but the function owner.

-- ───────────────────────────── Columns ─────────────────────────────
alter table public.profiles
  add column if not exists daily_credits integer not null default 0
    check (daily_credits >= 0),
  add column if not exists daily_credits_day date,  -- Haiti day daily_credits belongs to; null = never granted yet
  -- Referral bucket (Maxime, 2026-12-17 evening): paid only on Sunday,
  -- valid 7 days (until the next Sunday midnight, Haiti, exclusive).
  add column if not exists referral_credits integer not null default 0
    check (referral_credits >= 0),
  add column if not exists referral_valid_until date;

alter table public.user_unlocks
  add column if not exists permanent_credits_spent integer not null default 0
    check (permanent_credits_spent >= 0),
  add column if not exists daily_credits_spent integer not null default 0
    check (daily_credits_spent >= 0),
  add column if not exists daily_day date,  -- Haiti day the refundable daily part was spent
  add column if not exists referral_credits_spent integer not null default 0
    check (referral_credits_spent >= 0),
  add column if not exists referral_valid_until date;

alter table public.user_combos
  add column if not exists permanent_credits_spent integer not null default 0
    check (permanent_credits_spent >= 0),
  add column if not exists daily_credits_spent integer not null default 0
    check (daily_credits_spent >= 0),
  add column if not exists daily_day date,
  add column if not exists referral_credits_spent integer not null default 0
    check (referral_credits_spent >= 0),
  add column if not exists referral_valid_until date;

-- Before this migration every debit was permanent. Only rows whose split
-- was never recorded are touched, so re-running cannot rewrite a real split
-- (a paid row always has permanent + daily > 0; a free row spent 0).
update public.user_unlocks set permanent_credits_spent = credits_spent
where credits_spent > 0 and permanent_credits_spent = 0 and daily_credits_spent = 0;
update public.user_combos set permanent_credits_spent = credits_spent
where credits_spent > 0 and permanent_credits_spent = 0 and daily_credits_spent = 0;

-- ───────────────────────────── Packs ─────────────────────────────
-- New sizes. A PENDING transaction created before this keeps the credits
-- and amount frozen on its own row; only new purchases see these.
insert into public.credit_packs (id, name, credits, price_htg, active) values
  ('decouverte', 'Découverte', 60, 100, true),
  ('weekend', 'Week-end', 180, 250, true),
  ('pro', 'Pro', 420, 500, true)
on conflict (id) do update
  set name = excluded.name, credits = excluded.credits,
      price_htg = excluded.price_htg, active = true;

-- Ledger: allow reason 'REFERRAL', same robust method as the combos
-- migration (find the reason CHECK by definition, not by an assumed name).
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
    check (reason in ('SIGNUP', 'UNLOCK', 'REFUND', 'PURCHASE', 'ADJUST', 'COMBO', 'REFERRAL'));
end;
$$;

-- ───────────────────────────── Referrals table ─────────────────────────────
-- referee_id is the primary key: one referrer per account, by construction.
create table if not exists public.referrals (
  referrer_id uuid not null references public.profiles (id) on delete cascade,
  referee_id uuid primary key references public.profiles (id) on delete cascade,
  credits_earned integer not null default 0 check (credits_earned between 0 and 15),
  created_at timestamptz not null default now(),
  check (referrer_id <> referee_id)
);
create index if not exists referrals_referrer_idx on public.referrals (referrer_id, created_at);

alter table public.referrals enable row level security;
-- No policy at all: clients reach this table only through the RPCs below,
-- which never expose another account's identity.
revoke all on public.referrals from anon, authenticated;

-- Pending referral gains: a purchase never credits the referrer at once.
-- payable_on is the Sunday (Haiti) the gain is paid; it then lives 7 days.
create table if not exists public.referral_pending (
  id bigint generated always as identity primary key,
  referrer_id uuid not null references public.profiles (id) on delete cascade,
  referee_id uuid not null references public.profiles (id) on delete cascade,
  credits integer not null check (credits > 0),
  payable_on date not null,
  tx_reference text not null unique,
  paid_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists referral_pending_due_idx
  on public.referral_pending (referrer_id, payable_on) where paid_at is null;
alter table public.referral_pending enable row level security;
revoke all on public.referral_pending from anon, authenticated;

-- Next Sunday strictly after a Haiti day (a Sunday purchase pays the
-- following Sunday: the week closes Saturday).
create or replace function public.winala_next_sunday(p_day date)
returns date language sql immutable set search_path = '' as $$
  select p_day + case when extract(dow from p_day)::integer = 0 then 7
                      else 7 - extract(dow from p_day)::integer end;
$$;
revoke execute on function public.winala_next_sunday(date) from public, anon, authenticated;

-- ───────────────────────────── Daily reset (private) ─────────────────────────────
-- Locks the profile row and applies the lazy reset atomically: if the
-- stored day is not Haiti today (including null, first ever call), the
-- daily credits become 3 -- yesterday's leftovers are gone, never added.
-- Returns the fresh profile row, still locked by the caller's transaction,
-- or null when the profile does not exist. This is the one serialization
-- point every spend already used (the profile row lock), so concurrent
-- calls queue here and the reset can never run twice for one day.
create or replace function public.winala_refresh_daily(p_uid uuid)
returns public.profiles language plpgsql security definer set search_path = '' as $$
declare
  v_prof public.profiles%rowtype;
  v_today date := public.haiti_today();
  v_due integer;
  v_until date;
begin
  select * into v_prof from public.profiles where id = p_uid for update;
  if not found then
    return null;
  end if;
  if v_prof.daily_credits_day is distinct from v_today then
    update public.profiles
    set daily_credits = 3, daily_credits_day = v_today
    where id = p_uid
    returning * into v_prof;
  end if;
  -- Referral expiry: the Sunday batch is gone at the next Sunday midnight,
  -- opened or not. Then lazy Sunday payout (chosen over the pipeline: no
  -- cron can be late or down, the profile row lock makes it exactly-once,
  -- and the balance is right at the first read or spend from Sunday on).
  if v_prof.referral_valid_until is not null and v_prof.referral_valid_until <= v_today then
    update public.profiles set referral_credits = 0, referral_valid_until = null
    where id = p_uid returning * into v_prof;
  end if;
  with due as (
    update public.referral_pending set paid_at = now()
    where referrer_id = p_uid and paid_at is null and payable_on <= v_today
    returning credits, payable_on
  )
  select coalesce(sum(credits) filter (where payable_on + 7 > v_today), 0),
         max(payable_on + 7) filter (where payable_on + 7 > v_today)
    into v_due, v_until from due;
  if v_due > 0 then
    update public.profiles
    set referral_credits = referral_credits + v_due, referral_valid_until = v_until
    where id = p_uid returning * into v_prof;
    insert into public.credit_ledger (user_id, delta, reason, ref)
    values (p_uid, v_due, 'REFERRAL', 'sunday:' || (v_until - 7)::text);
  end if;
  return v_prof;
end;
$$;
revoke execute on function public.winala_refresh_daily(uuid) from public, anon, authenticated;

-- ───────────────────────────── Balance ─────────────────────────────
create or replace function public.my_balance()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_prof public.profiles%rowtype;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  v_prof := public.winala_refresh_daily(v_uid);
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'daily', v_prof.daily_credits,
    'referral', v_prof.referral_credits,
    'referral_valid_until', v_prof.referral_valid_until,
    'permanent', v_prof.credits_balance,
    'total', v_prof.daily_credits + v_prof.referral_credits + v_prof.credits_balance,
    'day', v_prof.daily_credits_day,
    'daily_allowance', 3);
end;
$$;

-- ───────────────────────────── Unlock (daily first) ─────────────────────────────
-- The core function, unchanged except: the profile is read through the
-- daily reset, insufficiency is judged on the total, the debit spends
-- daily credits first and records the split, and the return adds the two
-- balances and the charged split ('balance' = total remaining).
create or replace function public.unlock_match(p_match_id text, p_type public.analysis_type default 'STANDARD')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  uid uuid := auth.uid();
  m public.matches%rowtype;
  calibrated boolean;
  v_prof public.profiles%rowtype;
  v_daily integer;
  v_perm integer;
  v_daily_spent integer := 0;
  v_ref_spent integer := 0;
  v_perm_spent integer := 0;
  v_referral integer := 0;
  owned public.user_unlocks%rowtype;
  is_free boolean;
  target public.analysis_type := p_type;
  cost integer;
  pred public.model_predictions%rowtype;
begin
  if uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;

  select * into m from public.matches where id = p_match_id;
  if not found then
    raise exception 'MATCH_NOT_FOUND' using errcode = 'P0002';
  end if;
  select l.calibrated into calibrated from public.leagues l where l.id = m.league_id;

  -- Row lock + lazy daily reset, one step.
  v_prof := public.winala_refresh_daily(uid);
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;
  v_daily := v_prof.daily_credits;
  v_referral := v_prof.referral_credits;
  v_perm := v_prof.credits_balance;

  select * into owned from public.user_unlocks where user_id = uid and match_id = p_match_id;

  -- Already owned (same or higher tier): show it, charge nothing. Works after kickoff too.
  if owned.id is not null and (owned.analysis_type = 'DEEP' or owned.analysis_type = p_type) then
    target := owned.analysis_type;
    cost := 0;
  else
    if m.status <> 'SCHEDULED' or m.kickoff_time <= now() then
      raise exception 'MATCH_NOT_AVAILABLE' using errcode = 'P0001';
    end if;

    is_free := exists (
      select 1 from public.daily_free_match f where f.match_id = p_match_id and f.day = public.haiti_today()
    );
    if is_free then
      target := 'DEEP';
      cost := 0;
    else
      cost := public.analysis_cost(p_type) - coalesce(public.analysis_cost(owned.analysis_type), 0);
    end if;

    if v_daily + v_referral + v_perm < cost then
      raise exception 'INSUFFICIENT_CREDITS' using errcode = 'P0001';
    end if;
  end if;

  -- DEEP falls back to the STANDARD output when no separate deep report exists.
  select * into pred from public.model_predictions
  where match_id = p_match_id and analysis_type in ('STANDARD', target)
  order by (analysis_type = target) desc limit 1;
  if not found then
    raise exception 'ANALYSIS_NOT_READY' using errcode = 'P0001';
  end if;

  if cost > 0 or owned.id is null or owned.analysis_type <> target then
    -- Free credits of the day first: they expire tonight, bought ones do not.
    -- Spend order: daily (tonight), referral (<= 7 days), bought (never).
    v_daily_spent := least(v_daily, cost);
    v_ref_spent := least(v_referral, cost - v_daily_spent);
    v_perm_spent := cost - v_daily_spent - v_ref_spent;
    update public.profiles
    set daily_credits = daily_credits - v_daily_spent,
        referral_credits = referral_credits - v_ref_spent,
        credits_balance = credits_balance - v_perm_spent
    where id = uid;
    v_daily := v_daily - v_daily_spent;
    v_referral := v_referral - v_ref_spent;
    v_perm := v_perm - v_perm_spent;
    insert into public.user_unlocks
      (user_id, match_id, analysis_type, credits_spent,
       permanent_credits_spent, daily_credits_spent, daily_day,
       referral_credits_spent, referral_valid_until)
    values (uid, p_match_id, target, cost, v_perm_spent, v_daily_spent,
            case when v_daily_spent > 0 then v_prof.daily_credits_day end,
            v_ref_spent, case when v_ref_spent > 0 then v_prof.referral_valid_until end)
    on conflict (user_id, match_id) do update
      set analysis_type = excluded.analysis_type,
          credits_spent = public.user_unlocks.credits_spent + excluded.credits_spent,
          permanent_credits_spent = public.user_unlocks.permanent_credits_spent
                                    + excluded.permanent_credits_spent,
          -- Refundable daily part: same Haiti day accumulates; a new day
          -- replaces the old part (already expired for refunds); a purely
          -- permanent upgrade leaves the recorded daily part alone.
          daily_credits_spent = case
            when excluded.daily_credits_spent = 0 then public.user_unlocks.daily_credits_spent
            when public.user_unlocks.daily_day = excluded.daily_day
              then public.user_unlocks.daily_credits_spent + excluded.daily_credits_spent
            else excluded.daily_credits_spent end,
          daily_day = case
            when excluded.daily_credits_spent = 0 then public.user_unlocks.daily_day
            else excluded.daily_day end,
          referral_credits_spent = case
            when excluded.referral_credits_spent = 0 then public.user_unlocks.referral_credits_spent
            when public.user_unlocks.referral_valid_until = excluded.referral_valid_until
              then public.user_unlocks.referral_credits_spent + excluded.referral_credits_spent
            else excluded.referral_credits_spent end,
          referral_valid_until = case
            when excluded.referral_credits_spent = 0 then public.user_unlocks.referral_valid_until
            else excluded.referral_valid_until end;
    if cost > 0 then
      insert into public.credit_ledger (user_id, delta, reason, ref) values (uid, -cost, 'UNLOCK', p_match_id);
    end if;
  end if;

  return jsonb_build_object(
    'match_id', p_match_id,
    'analysis_type', target,
    'charged', cost,
    'daily_charged', v_daily_spent,
    'referral_charged', v_ref_spent,
    'permanent_charged', v_perm_spent,
    'balance', v_daily + v_referral + v_perm,
    'daily_balance', v_daily,
    'permanent_balance', v_perm,
    'is_lineup_updated', pred.is_lineup_updated,
    'content', public.visible_content(pred.content_json, target, coalesce(calibrated, false))
  );
end;
$$;

-- ───────────────────────────── Buy combo (daily first) ─────────────────────────────
-- The step-8 function, unchanged except the same daily-first debit, split
-- recording and added balances as unlock_match. Pool, price, window,
-- COMBO_NOT_ENOUGH before any debit, free re-view: all untouched.
create or replace function public.buy_combo(p_teams integer, p_day_offset integer default 0)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_day date;
  v_prof public.profiles%rowtype;
  v_daily integer;
  v_perm integer;
  v_daily_spent integer := 0;
  v_ref_spent integer := 0;
  v_perm_spent integer := 0;
  v_referral integer := 0;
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

  -- Same serialization as unlock_match (profile row lock), plus the lazy
  -- daily reset: concurrent calls for this user queue here, so a double
  -- tap debits once. Unique constraint below is the backstop.
  v_prof := public.winala_refresh_daily(v_uid);
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;
  v_daily := v_prof.daily_credits;
  v_referral := v_prof.referral_credits;
  v_perm := v_prof.credits_balance;

  select * into v_combo from public.user_combos
  where user_id = v_uid and combo_day = v_day and teams = p_teams;

  if v_combo.id is null then
    -- Best combo of N: N highest probabilities of the least-taxed pool
    -- (= maximum combined probability for this size; see step 8). Ties are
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
    if v_daily + v_referral + v_perm < v_cost then
      raise exception 'INSUFFICIENT_CREDITS' using errcode = 'P0001',
        detail = format('balance=%s cost=%s', v_daily + v_referral + v_perm, v_cost);
    end if;

    -- Spend order: daily (tonight), referral (<= 7 days), bought (never).
    v_daily_spent := least(v_daily, v_cost);
    v_ref_spent := least(v_referral, v_cost - v_daily_spent);
    v_perm_spent := v_cost - v_daily_spent - v_ref_spent;
    update public.profiles
    set daily_credits = daily_credits - v_daily_spent,
        referral_credits = referral_credits - v_ref_spent,
        credits_balance = credits_balance - v_perm_spent
    where id = v_uid;
    v_daily := v_daily - v_daily_spent;
    v_referral := v_referral - v_ref_spent;
    v_perm := v_perm - v_perm_spent;
    insert into public.user_combos
      (user_id, combo_day, teams, legs, total_odds, combined_probability,
       expected_edge, credits_spent, first_kickoff, last_kickoff,
       permanent_credits_spent, daily_credits_spent, daily_day,
       referral_credits_spent, referral_valid_until)
    values
      (v_uid, v_day, p_teams, v_legs, round(v_total, 3), round(v_prob, 4),
       round(v_prob * v_total - 1, 4), v_cost, v_first, v_last,
       v_perm_spent, v_daily_spent,
       case when v_daily_spent > 0 then v_prof.daily_credits_day end,
       v_ref_spent, case when v_ref_spent > 0 then v_prof.referral_valid_until end)
    returning * into v_combo;
    insert into public.credit_ledger (user_id, delta, reason, ref)
    values (v_uid, -v_cost, 'COMBO', v_day::text || ':' || p_teams::text || ':' || v_combo.id::text);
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
    'daily_charged', v_daily_spent,
    'referral_charged', v_ref_spent,
    'permanent_charged', v_perm_spent,
    'balance', v_daily + v_referral + v_perm,
    'daily_balance', v_daily,
    'permanent_balance', v_perm,
    'already_owned', v_charged = 0,
    'first_kickoff', to_char(v_combo.first_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'last_kickoff', to_char(v_combo.last_kickoff at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
    'started', v_combo.first_kickoff <= now(),
    'created_at', v_combo.created_at);
end;
$$;

-- ───────────────────────────── Refund (split-aware) ─────────────────────────────
-- Permanent part: always back. Daily part: back as daily credits only if
-- it was spent today (Haiti), and never above the 3 allowance; a daily
-- credit from a past day expired at midnight and is never resurrected,
-- least of all as permanent. The ledger row is the amount actually
-- returned. Idempotent through refunded_at, as before.
create or replace function public.refund_match(p_match_id text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  r record;
  n integer := 0;
  v_prof public.profiles%rowtype;
  v_daily_back integer;
  v_ref_back integer;
begin
  -- Lock unrefunded unlocks; refunded_at makes a second call a no-op (idempotent).
  for r in
    select id, user_id, credits_spent, permanent_credits_spent,
           daily_credits_spent, daily_day, referral_credits_spent, referral_valid_until
    from public.user_unlocks
    where match_id = p_match_id and refunded_at is null
    for update
  loop
    -- Refresh first: a stale daily balance becomes today's 3 before any
    -- cap arithmetic, so a past day's credit cannot slip back in.
    v_prof := public.winala_refresh_daily(r.user_id);
    v_daily_back := case
      when r.daily_day = public.haiti_today()
        then least(r.daily_credits_spent, greatest(0, 3 - v_prof.daily_credits))
      else 0 end;
    v_ref_back := case
      when r.referral_valid_until is not null
       and r.referral_valid_until > public.haiti_today()
       and v_prof.referral_valid_until = r.referral_valid_until
        then r.referral_credits_spent else 0 end;
    if r.permanent_credits_spent > 0 or v_daily_back > 0 or v_ref_back > 0 then
      update public.profiles
      set credits_balance = credits_balance + r.permanent_credits_spent,
          daily_credits = daily_credits + v_daily_back,
          referral_credits = referral_credits + v_ref_back
      where id = r.user_id;
      insert into public.credit_ledger (user_id, delta, reason, ref)
      values (r.user_id, r.permanent_credits_spent + v_daily_back + v_ref_back, 'REFUND', p_match_id);
    end if;
    update public.user_unlocks set refunded_at = now() where id = r.id;
    n := n + 1;
  end loop;
  update public.predictions_results set result = 'VOID', settled_at = now()
  where match_id = p_match_id and result is null;
  return n;
end;
$$;

-- ───────────────────────────── Referral: link ─────────────────────────────
-- Statuses (the front codes against these): OK, UNKNOWN_CODE,
-- SELF_REFERRAL, ALREADY_HAS_REFERRER, ALREADY_PURCHASED,
-- NOT_AUTHENTICATED. No exception for a normal refusal.
create or replace function public.set_referrer(p_code text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_referrer uuid;
begin
  if v_uid is null then
    return jsonb_build_object('status', 'NOT_AUTHENTICATED');
  end if;
  if v_code = '' then
    return jsonb_build_object('status', 'UNKNOWN_CODE');
  end if;
  select id into v_referrer from public.profiles where referral_code = v_code;
  if v_referrer is null then
    return jsonb_build_object('status', 'UNKNOWN_CODE');
  end if;
  if v_referrer = v_uid then
    return jsonb_build_object('status', 'SELF_REFERRAL');
  end if;
  -- Lock the caller's profile: serializes against a payment confirmation
  -- crediting this same account, so the COMPLETED check below is not read
  -- across a half-finished first purchase.
  perform 1 from public.profiles where id = v_uid for update;
  if not found then
    return jsonb_build_object('status', 'NOT_AUTHENTICATED');
  end if;
  if exists (select 1 from public.referrals where referee_id = v_uid) then
    return jsonb_build_object('status', 'ALREADY_HAS_REFERRER');
  end if;
  if exists (select 1 from public.transactions
             where user_id = v_uid and status = 'COMPLETED') then
    return jsonb_build_object('status', 'ALREADY_PURCHASED');
  end if;
  insert into public.referrals (referrer_id, referee_id) values (v_referrer, v_uid)
  on conflict (referee_id) do nothing;
  if not found then  -- lost a concurrent race: a referrer now exists
    return jsonb_build_object('status', 'ALREADY_HAS_REFERRER');
  end if;
  return jsonb_build_object('status', 'OK');
end;
$$;

-- ───────────────────────────── Referral: my numbers ─────────────────────────────
create or replace function public.my_referral()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_code text;
  v_prof public.profiles%rowtype;
begin
  if v_uid is null then
    raise exception 'NOT_AUTHENTICATED' using errcode = '28000';
  end if;
  v_prof := public.winala_refresh_daily(v_uid);
  if v_prof.id is null then
    raise exception 'PROFILE_NOT_FOUND' using errcode = 'P0002';
  end if;
  v_code := v_prof.referral_code;
  return jsonb_build_object(
    'code', v_code,
    'referees', (select count(*) from public.referrals where referrer_id = v_uid),
    'credits_earned', coalesce((select sum(credits_earned) from public.referrals
                                 where referrer_id = v_uid), 0),
    'cap_per_referee', 15,
    'max_earning_referees', 10,
    'earning_referees', (select count(*) from public.referrals
                          where referrer_id = v_uid and credits_earned > 0),
    'percent', 20,
    'pending', coalesce((select sum(credits) from public.referral_pending
                          where referrer_id = v_uid and paid_at is null), 0),
    'next_payout', (select min(payable_on) from public.referral_pending
                     where referrer_id = v_uid and paid_at is null),
    'available', v_prof.referral_credits,
    'valid_until', v_prof.referral_valid_until,
    -- Amounts and dates only: no referee id, email or phone ever leaves.
    'details', coalesce((
      select jsonb_agg(jsonb_build_object(
               'credits_earned', r.credits_earned,
               'cap_reached', r.credits_earned >= 15,
               'since', r.created_at)
             order by r.created_at, r.referee_id)
      from public.referrals r where r.referrer_id = v_uid), '[]'::jsonb));
end;
$$;

-- ───────────────────────────── Payments (+ referral bonus) ─────────────────────────────
-- The core function verbatim until the buyer is credited; then the bonus.
-- Idempotence is inherited, not re-invented: every early return above
-- (ALREADY_PROCESSED on the reference or on the provider id, mismatches)
-- happens before any credit, and the bonus is paid in the same transaction
-- as the single flip to COMPLETED, so it can never be paid twice.
create or replace function public.confirm_payment(
  p_reference text, p_provider public.pay_provider, p_external_ref text, p_amount numeric
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  tx public.transactions%rowtype;
  v_ref public.referrals%rowtype;
  v_bonus integer := 0;
begin
  if p_external_ref is null or length(p_external_ref) = 0 then
    raise exception 'EXTERNAL_REF_REQUIRED' using errcode = '22023';
  end if;

  -- Same provider payment already used (possibly for another reference): never credit again.
  if exists (select 1 from public.transactions
             where provider = p_provider and external_ref = p_external_ref and status = 'COMPLETED') then
    return jsonb_build_object('status', 'ALREADY_PROCESSED');
  end if;

  select * into tx from public.transactions where reference = p_reference for update;
  if not found then
    return jsonb_build_object('status', 'UNKNOWN_REFERENCE');
  end if;
  if tx.status = 'COMPLETED' then
    return jsonb_build_object('status', 'ALREADY_PROCESSED');
  end if;
  if tx.provider <> p_provider then
    return jsonb_build_object('status', 'PROVIDER_MISMATCH');
  end if;
  if p_amount < tx.amount then
    update public.transactions set status = 'FAILED', external_ref = p_external_ref where id = tx.id;
    return jsonb_build_object('status', 'AMOUNT_MISMATCH', 'expected', tx.amount, 'received', p_amount);
  end if;

  update public.transactions
  set status = 'COMPLETED', external_ref = p_external_ref, completed_at = now()
  where id = tx.id;
  -- Bought credits are permanent: daily_credits is never touched here.
  -- This update also locks the buyer's profile, so two purchases by the
  -- same referee cannot race the referral cap below.
  update public.profiles set credits_balance = credits_balance + tx.credits_added where id = tx.user_id;
  insert into public.credit_ledger (user_id, delta, reason, ref) values (tx.user_id, tx.credits_added, 'PURCHASE', tx.reference);

  select * into v_ref from public.referrals where referee_id = tx.user_id for update;
  if found then
    -- floor(20% of credits bought), capped at 15 per referee in total.
    -- Integer arithmetic: 60 -> 12, 180 -> 36 capped to 15, 420 -> 15.
    -- Maxime: 10 earning referees at most. Later friends may still sign
    -- up with the link, they simply earn the referrer nothing. Lock the
    -- referrer profile so two first purchases cannot both take slot 10.
    perform 1 from public.profiles where id = v_ref.referrer_id for update;
    if v_ref.credits_earned = 0 and (select count(*) from public.referrals
        where referrer_id = v_ref.referrer_id and credits_earned > 0) >= 10 then
      v_bonus := 0;
    else
      v_bonus := least(tx.credits_added * 20 / 100, 15 - v_ref.credits_earned);
    end if;
    if v_bonus > 0 then
      -- NOT credited now: pending until Sunday (Haiti), then valid 7 days.
      -- tx_reference unique = a purchase can never queue the bonus twice.
      insert into public.referral_pending
        (referrer_id, referee_id, credits, payable_on, tx_reference)
      values (v_ref.referrer_id, tx.user_id, v_bonus,
              public.winala_next_sunday(public.haiti_today()), tx.reference);
      update public.referrals set credits_earned = credits_earned + v_bonus
      where referee_id = tx.user_id;
    else
      v_bonus := 0;
    end if;
  end if;

  return jsonb_build_object('status', 'COMPLETED', 'credits_added', tx.credits_added,
                            'referral_bonus', v_bonus);
end;
$$;

-- ───────────────────────────── Privileges ─────────────────────────────
revoke execute on function public.my_balance() from public, anon;
revoke execute on function public.set_referrer(text) from public, anon;
revoke execute on function public.my_referral() from public, anon;
grant execute on function public.my_balance() to authenticated;
grant execute on function public.set_referrer(text) to authenticated;
grant execute on function public.my_referral() to authenticated;

-- Recreated functions keep their ACL under create or replace; restated so
-- this file alone shows who may call what.
revoke execute on function public.unlock_match(text, public.analysis_type) from public, anon;
revoke execute on function public.buy_combo(integer, integer) from public, anon;
revoke execute on function public.confirm_payment(text, public.pay_provider, text, numeric)
  from public, anon, authenticated;
revoke execute on function public.refund_match(text) from public, anon, authenticated;
grant execute on function public.unlock_match(text, public.analysis_type) to authenticated;
grant execute on function public.buy_combo(integer, integer) to authenticated;
grant execute on function public.confirm_payment(text, public.pay_provider, text, numeric) to service_role;
grant execute on function public.refund_match(text) to service_role;
