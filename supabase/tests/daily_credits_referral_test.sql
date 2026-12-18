-- Behaviour tests for step 10: daily credits, new packs, referral.
-- Run after local_stubs.sql + ALL migrations (combos included), on a plain
-- Postgres 15+. Self-contained (own users/matches), so it also runs after
-- winala_test.sql. Every block raises on failure; ends with
-- 'ALL DAILY/REFERRAL TESTS PASSED'.
--
-- Not covered here, because it needs a database from BEFORE the migration:
-- the backfill of old unlocks/combos as permanent (apply migrations up to
-- combos, seed a paid unlock, apply 20261218020000, check
-- permanent_credits_spent = credits_spent). Concurrency (double tap,
-- mutual-referral deadlock) is by row lock, not exercised by one session.
\set ON_ERROR_STOP on
set client_min_messages = notice;

create or replace function pg_temp.check(cond boolean, label text) returns void language plpgsql as $$
begin
  if not coalesce(cond, false) then raise exception 'FAILED: %', label; end if;
  raise notice 'ok: %', label;
end $$;

create or replace function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u::text, false);
$$;

-- A SCHEDULED match with a STANDARD analysis; p_combo adds an eligible
-- Paryaj selection (p 0.75, odds 1.27, edge -4.75%: inside the pool fences).
create or replace function pg_temp.make_match(p_id text, p_kickoff timestamptz, p_combo boolean default false)
returns void language plpgsql as $$
begin
  insert into public.matches (id, league_id, league_name, home_team, away_team, kickoff_time)
  values (p_id, 'pl', 'Premier League', 'Home ' || p_id, 'Away ' || p_id, p_kickoff);
  insert into public.model_predictions (match_id, analysis_type, content_json) values (
    p_id, 'STANDARD',
    jsonb_build_object(
      'probabilities', jsonb_build_object('home', 0.58, 'draw', 0.23, 'away', 0.19),
      'value_bet', null)
    || case when p_combo then jsonb_build_object('paryaj', jsonb_build_object(
         'event_id', abs(hashtext(p_id))::bigint + 1000,
         'odds_read_at', '2026-12-18T00:00:00Z',
         'selections', jsonb_build_array(jsonb_build_object(
           'selection_id', abs(hashtext(p_id))::bigint + 5000,
           'key', 'home', 'label', 'Victoire domicile',
           'odds', 1.27, 'probability', 0.75))))
       else '{}'::jsonb end);
end $$;

-- Users: one per scenario, so balances never leak between checks.
-- Sign-up gives each 3 permanent credits; scenarios then set what they need.
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'd1@example.com'),  -- reset
  ('00000000-0000-0000-0000-0000000000d2', 'd2@example.com'),  -- daily-first unlock + same-day refund
  ('00000000-0000-0000-0000-0000000000d3', 'd3@example.com'),  -- insufficient
  ('00000000-0000-0000-0000-0000000000d4', 'd4@example.com'),  -- combo split
  ('00000000-0000-0000-0000-0000000000d5', 'd5@example.com'),  -- past-day refund
  ('00000000-0000-0000-0000-0000000000d6', 'd6@example.com'),  -- referrer
  ('00000000-0000-0000-0000-0000000000d7', 'd7@example.com'),  -- referee
  ('00000000-0000-0000-0000-0000000000d8', 'd8@example.com'),  -- already purchased
  ('00000000-0000-0000-0000-0000000000d9', 'd9@example.com');  -- upgrade across days

select pg_temp.make_match('dc-m1', now() + interval '2 days');
select pg_temp.make_match('dc-m2', now() + interval '2 days');
select pg_temp.make_match('dc-m3', now() + interval '2 days');
select pg_temp.make_match('dc-m4', now() + interval '2 days');
-- Combo pool for Haiti TOMORROW (offset 1), midday: never fragile near midnight.
select pg_temp.make_match('dc-c' || g,
  (((public.haiti_today() + 1)::timestamp + interval '12 hours' + (g || ' hours')::interval)
     at time zone 'America/Port-au-Prince'), true)
from generate_series(1, 5) g;

-- Packs ---------------------------------------------------------------------
select pg_temp.check((select bool_and((id, credits, price_htg, active) in
    (('decouverte', 60, 100::numeric, true), ('weekend', 180, 250::numeric, true),
     ('pro', 420, 500::numeric, true)))
  and count(*) = 3 from public.credit_packs where id in ('decouverte','weekend','pro')),
  'packs are 60/100, 180/250, 420/500');

-- Lazy reset ------------------------------------------------------------------
do $$
declare v jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
  v := public.my_balance();
  perform pg_temp.check(v = jsonb_build_object('daily', 3, 'referral', 0, 'referral_valid_until', null, 'permanent', 3, 'total', 6,
      'day', public.haiti_today(), 'daily_allowance', 3),
    'first call grants 3 daily (sign-up 3 permanent still there): ' || v::text);
  -- Spent today: a second read must NOT top it back up.
  update public.profiles set daily_credits = 1 where id = '00000000-0000-0000-0000-0000000000d1';
  perform pg_temp.check((public.my_balance() ->> 'daily')::int = 1, 'same Haiti day: no second grant');
  -- Yesterday's leftovers expire, they never accumulate: 1 left -> 3, not 4.
  update public.profiles set daily_credits_day = public.haiti_today() - 1
  where id = '00000000-0000-0000-0000-0000000000d1';
  v := public.my_balance();
  perform pg_temp.check((v ->> 'daily')::int = 3 and (v ->> 'day')::date = public.haiti_today(),
    'new Haiti day: daily back to exactly 3');
end $$;

-- Daily first, then permanent (unlock) + same-day refund ---------------------
do $$
declare v jsonb;
begin
  update public.profiles set credits_balance = 5, daily_credits = 1,
         daily_credits_day = public.haiti_today()
  where id = '00000000-0000-0000-0000-0000000000d2';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d2');
  v := public.unlock_match('dc-m1', 'DEEP');  -- costs 2: 1 daily + 1 permanent
  perform pg_temp.check((v ->> 'charged')::int = 2 and (v ->> 'daily_charged')::int = 1
    and (v ->> 'permanent_charged')::int = 1 and (v ->> 'balance')::int = 4
    and (v ->> 'daily_balance')::int = 0 and (v ->> 'permanent_balance')::int = 4,
    'DEEP spends the daily credit first, balance = total: ' || v::text);
  perform pg_temp.check((select permanent_credits_spent = 1 and daily_credits_spent = 1
      and daily_day = public.haiti_today() and credits_spent = 2
    from public.user_unlocks where user_id = '00000000-0000-0000-0000-0000000000d2' and match_id = 'dc-m1'),
    'unlock split recorded');
  v := public.unlock_match('dc-m1', 'DEEP');
  perform pg_temp.check((v ->> 'charged')::int = 0 and (v ->> 'balance')::int = 4,
    'already owned still free');
  -- Postponed the same Haiti day: both parts come back, each to its own pot.
  perform public.refund_match('dc-m1');
  perform pg_temp.check((select credits_balance = 5 and daily_credits = 1 from public.profiles
    where id = '00000000-0000-0000-0000-0000000000d2'),
    'same-day refund: permanent back, daily back as daily');
  perform pg_temp.check((select delta = 2 from public.credit_ledger
    where user_id = '00000000-0000-0000-0000-0000000000d2' and reason = 'REFUND' and ref = 'dc-m1'),
    'refund ledger row = amount actually returned');
  perform public.refund_match('dc-m1');
  perform pg_temp.check((select credits_balance = 5 and daily_credits = 1 from public.profiles
    where id = '00000000-0000-0000-0000-0000000000d2'), 'refund still idempotent');
end $$;

-- Insufficient = total below cost, nothing debited ----------------------------
do $$
begin
  update public.profiles set credits_balance = 0, daily_credits = 1,
         daily_credits_day = public.haiti_today()
  where id = '00000000-0000-0000-0000-0000000000d3';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d3');
  begin
    perform public.unlock_match('dc-m2', 'DEEP');  -- total 1 < 2
    raise exception 'FAILED: DEEP sold for 1 total credit';
  exception when others then
    if sqlerrm <> 'INSUFFICIENT_CREDITS' then raise; end if;
  end;
  perform pg_temp.check((select credits_balance = 0 and daily_credits = 1 from public.profiles
      where id = '00000000-0000-0000-0000-0000000000d3')
    and not exists (select 1 from public.user_unlocks
      where user_id = '00000000-0000-0000-0000-0000000000d3'),
    'insufficient total refused, no debit, no unlock');
  -- But 1 daily credit alone buys a STANDARD analysis (1 credit = 1 analysis).
  perform pg_temp.check((public.unlock_match('dc-m2', 'STANDARD') ->> 'daily_charged')::int = 1,
    'one free daily credit buys one analysis');
end $$;

-- Combo split: 4 teams = 5 credits, 3 daily + 2 permanent -------------------
do $$
declare v jsonb;
begin
  update public.profiles set credits_balance = 2, daily_credits = 0, daily_credits_day = null
  where id = '00000000-0000-0000-0000-0000000000d4';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d4');
  v := public.buy_combo(4, 1);
  perform pg_temp.check((v ->> 'charged')::int = 5 and (v ->> 'daily_charged')::int = 3
    and (v ->> 'permanent_charged')::int = 2 and (v ->> 'balance')::int = 0
    and (v ->> 'daily_balance')::int = 0 and (v ->> 'permanent_balance')::int = 0,
    'combo teams+1, daily first, lazy reset inside the purchase');
  perform pg_temp.check((select permanent_credits_spent = 2 and daily_credits_spent = 3
      and daily_day = public.haiti_today()
    from public.user_combos where user_id = '00000000-0000-0000-0000-0000000000d4'),
    'combo split recorded (no automatic combo refund)');
  v := public.buy_combo(4, 1);
  perform pg_temp.check((v ->> 'charged')::int = 0 and (v ->> 'already_owned')::boolean,
    'combo re-view free even at 0 balance');
  begin
    perform public.buy_combo(5, 1);
    raise exception 'FAILED: combo sold at 0 balance';
  exception when others then
    if sqlerrm <> 'INSUFFICIENT_CREDITS' then raise; end if;
  end;
  raise notice 'ok: combo insufficient refused';
end $$;

-- Past-day refund: daily part lost, never resurrected as permanent -----------
do $$
begin
  update public.profiles set credits_balance = 5, daily_credits = 1,
         daily_credits_day = public.haiti_today()
  where id = '00000000-0000-0000-0000-0000000000d5';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d5');
  perform public.unlock_match('dc-m3', 'DEEP');  -- 1 daily + 1 permanent
  -- Simulate the postponement landing a Haiti day later: the daily credit
  -- was spent yesterday, today's allowance is already partly used (1 left).
  update public.user_unlocks set daily_day = public.haiti_today() - 1
  where user_id = '00000000-0000-0000-0000-0000000000d5' and match_id = 'dc-m3';
  update public.profiles set daily_credits = 1
  where id = '00000000-0000-0000-0000-0000000000d5';
  perform public.refund_match('dc-m3');
  perform pg_temp.check((select credits_balance = 5 and daily_credits = 1 from public.profiles
    where id = '00000000-0000-0000-0000-0000000000d5'),
    'past-day refund: permanent back, expired daily lost (not daily, not permanent)');
  perform pg_temp.check((select delta = 1 from public.credit_ledger
    where user_id = '00000000-0000-0000-0000-0000000000d5' and reason = 'REFUND' and ref = 'dc-m3'),
    'past-day refund ledger = 1, the part really returned');
end $$;

-- Upgrade across days: only the latest daily part stays refundable -----------
do $$
begin
  update public.profiles set credits_balance = 0, daily_credits = 3,
         daily_credits_day = public.haiti_today()
  where id = '00000000-0000-0000-0000-0000000000d9';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d9');
  perform public.unlock_match('dc-m4', 'STANDARD');  -- 1 daily today
  update public.user_unlocks set daily_day = public.haiti_today() - 1
  where user_id = '00000000-0000-0000-0000-0000000000d9' and match_id = 'dc-m4';
  perform public.unlock_match('dc-m4', 'DEEP');      -- upgrade: 1 daily today
  perform pg_temp.check((select credits_spent = 2 and daily_credits_spent = 1
      and daily_day = public.haiti_today() and permanent_credits_spent = 0
    from public.user_unlocks where user_id = '00000000-0000-0000-0000-0000000000d9' and match_id = 'dc-m4'),
    'cross-day upgrade keeps only today''s daily part refundable');
end $$;

-- Referral ---------------------------------------------------------------------
do $$
declare
  v_code text; v jsonb; v_ref text; v_before integer;
begin
  select referral_code, credits_balance into v_code, v_before from public.profiles
  where id = '00000000-0000-0000-0000-0000000000d6';

  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d6');
  perform pg_temp.check(public.set_referrer(v_code) ->> 'status' = 'SELF_REFERRAL',
    'self-referral refused');
  perform pg_temp.check(public.set_referrer('NOPE1234') ->> 'status' = 'UNKNOWN_CODE',
    'unknown code is a clean status');
  perform pg_temp.check(public.set_referrer('  ') ->> 'status' = 'UNKNOWN_CODE', 'empty code too');

  -- Link (lowercase, padded: a code pasted from a message), nothing paid yet.
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d7');
  perform pg_temp.check(public.set_referrer(' ' || lower(v_code) || ' ') ->> 'status' = 'OK',
    'referee linked, code normalized');
  perform pg_temp.check(public.set_referrer(v_code) ->> 'status' = 'ALREADY_HAS_REFERRER',
    'one referrer per account');
  perform pg_temp.check((select credits_balance from public.profiles
    where id = '00000000-0000-0000-0000-0000000000d6') = v_before,
    'nothing at sign-up or linking');

  -- First purchase: 60 credits -> 12 bonus, permanent, journaled.
  select reference into v_ref from public.create_payment('decouverte', 'MONCASH');
  v := public.confirm_payment(v_ref, 'MONCASH', 'MC-DC-1', 100);
  perform pg_temp.check(v ->> 'status' = 'COMPLETED' and (v ->> 'credits_added')::int = 60
    and (v ->> 'referral_bonus')::int = 12, '60 bought -> 12 referral credits: ' || v::text);
  perform pg_temp.check((select credits_balance = v_before from public.profiles
      where id = '00000000-0000-0000-0000-0000000000d6')
    and (select credits_balance = 3 + 60 from public.profiles
      where id = '00000000-0000-0000-0000-0000000000d7')
    and (select credits_earned = 12 from public.referrals
      where referee_id = '00000000-0000-0000-0000-0000000000d7')
    and (select credits = 12 and extract(dow from payable_on) = 0 and payable_on > public.haiti_today()
      from public.referral_pending where tx_reference = v_ref),
    'bonus pending until Sunday, not credited at once');

  -- Webhook retry / verify poll: same reference + provider id, no second bonus.
  v := public.confirm_payment(v_ref, 'MONCASH', 'MC-DC-1', 100);
  perform pg_temp.check(v ->> 'status' = 'ALREADY_PROCESSED'
    and (select credits_balance = v_before from public.profiles
      where id = '00000000-0000-0000-0000-0000000000d6')
    and (select count(*) = 1 from public.referral_pending
      where referrer_id = '00000000-0000-0000-0000-0000000000d6'),
    'double confirm: no double bonus');

  -- Second purchase: 20% of 60 = 12, capped to 3 (15 per referee in total).
  select reference into v_ref from public.create_payment('decouverte', 'MONCASH');
  v := public.confirm_payment(v_ref, 'MONCASH', 'MC-DC-2', 100);
  perform pg_temp.check((v ->> 'referral_bonus')::int = 3
    and (select credits_earned = 15 from public.referrals
      where referee_id = '00000000-0000-0000-0000-0000000000d7'),
    'cap 15 per referee: second bonus is 3, not 12');
  -- Third, bigger purchase: cap reached, bonus 0, buyer still fully credited.
  select reference into v_ref from public.create_payment('pro', 'MONCASH');
  v := public.confirm_payment(v_ref, 'MONCASH', 'MC-DC-3', 500);
  perform pg_temp.check((v ->> 'referral_bonus')::int = 0 and (v ->> 'credits_added')::int = 420
    and (select credits_balance = v_before from public.profiles
      where id = '00000000-0000-0000-0000-0000000000d6'),
    'cap reached: no more bonus, buyer credited in full');

  -- A paying account cannot be adopted afterwards.
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d8');
  select reference into v_ref from public.create_payment('weekend', 'MONCASH');
  v := public.confirm_payment(v_ref, 'MONCASH', 'MC-DC-4', 250);
  perform pg_temp.check((v ->> 'credits_added')::int = 180 and (v ->> 'referral_bonus')::int = 0,
    'no referrer: 180 credits, no bonus');
  perform pg_temp.check(public.set_referrer(v_code) ->> 'status' = 'ALREADY_PURCHASED',
    'code cannot be attached after the first completed purchase');

  -- The referrer's view: amounts only, no identity.
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d6');
  v := public.my_referral();
  perform pg_temp.check(v ->> 'code' = v_code and (v ->> 'referees')::int = 1
    and (v ->> 'credits_earned')::int = 15 and (v ->> 'cap_per_referee')::int = 15
    and (v ->> 'percent')::int = 20
    and jsonb_array_length(v -> 'details') = 1
    and (v #>> '{details,0,credits_earned}')::int = 15
    and (v #>> '{details,0,cap_reached}')::boolean
    and (v #> '{details,0}') ? 'since'
    and not ((v #> '{details,0}') ?| array['referee_id', 'email', 'phone_or_email', 'id']),
    'my_referral: code, counts, capped detail, no referee identity');
  perform pg_temp.check((v ->> 'pending')::int = 15 and (v ->> 'available')::int = 0,
    '15 pending, nothing available before Sunday');
  -- Simulate Sunday: due batch pays on first read, valid 7 days, then expires.
  update public.referral_pending set payable_on = public.haiti_today()
   where referrer_id = '00000000-0000-0000-0000-0000000000d6' and paid_at is null;
  v := public.my_balance();
  perform pg_temp.check((v ->> 'referral')::int = 15
    and (v ->> 'referral_valid_until')::date = public.haiti_today() + 7,
    'Sunday payout: 15 referral credits, 7 days');
  perform pg_temp.check((public.my_balance() ->> 'referral')::int = 15, 'payout exactly once');
  update public.profiles set referral_valid_until = public.haiti_today()
   where id = '00000000-0000-0000-0000-0000000000d6';
  perform pg_temp.check((public.my_balance() ->> 'referral')::int = 0, 'expired at next Sunday');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000d8');
  perform pg_temp.check((public.my_referral() ->> 'referees')::int = 0
    and public.my_referral() -> 'details' = '[]'::jsonb, 'my_referral empty is clean');
end $$;

-- Privileges -------------------------------------------------------------------
select pg_temp.check(
  not has_table_privilege('authenticated', 'public.referrals', 'select')
  and not has_table_privilege('anon', 'public.referrals', 'select')
  and not has_function_privilege('anon', 'public.my_balance()', 'execute')
  and not has_function_privilege('anon', 'public.set_referrer(text)', 'execute')
  and not has_function_privilege('anon', 'public.my_referral()', 'execute')
  and not has_function_privilege('authenticated', 'public.winala_refresh_daily(uuid)', 'execute')
  and not has_function_privilege('authenticated',
        'public.confirm_payment(text, public.pay_provider, text, numeric)', 'execute')
  and has_function_privilege('authenticated', 'public.my_balance()', 'execute')
  and has_function_privilege('authenticated', 'public.set_referrer(text)', 'execute')
  and has_function_privilege('authenticated', 'public.my_referral()', 'execute'),
  'referrals RPC-only, helper private, confirm service-only');

select 'ALL DAILY/REFERRAL TESTS PASSED' as result;
