-- Winala, 2026-12-17 (Maxime): buying the same size again the same day gives
-- a DIFFERENT combo, built from matches never used in that size that day,
-- or a clean refusal without debit. Same price, teams + 1.
do $$
declare c text;
begin
  select conname into c from pg_constraint
  where conrelid = 'public.user_combos'::regclass and contype = 'u';
  if c is not null then
    execute format('alter table public.user_combos drop constraint %I', c);
  end if;
end;
$$;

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
  v_owned integer := 0;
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

  -- Double tap / lost answer within seconds: return the combo just made,
  -- never charge twice for one gesture. A deliberate new purchase later
  -- builds a DIFFERENT combo (Maxime, 2026-12-17).
  select * into v_combo from public.user_combos
  where user_id = v_uid and combo_day = v_day and teams = p_teams
    and created_at > now() - interval '10 seconds'
  order by created_at desc limit 1;
  select count(*) into v_owned from public.user_combos
  where user_id = v_uid and combo_day = v_day and teams = p_teams;

  if v_combo.id is null then
    -- Best combo of N: N highest probabilities of the least-taxed pool
    -- (= maximum combined probability for this size; see step 8). Ties are
    -- deterministic: better edge, then earlier kickoff, then match id.
    with used as (
      -- Every match already sold to this user in a combo of this day and
      -- size is out: the next combo is other matches entirely, never the
      -- same set, never 9 of 10 dressed as new.
      select distinct l.leg ->> 'match_id' as match_id
      from public.user_combos c
      cross join lateral jsonb_array_elements(c.legs) as l(leg)
      where c.user_id = v_uid and c.combo_day = v_day and c.teams = p_teams
    ),
    pool as (select * from public.combo_pool(v_day)
             where match_id not in (select match_id from used)),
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
      if v_owned > 0 then
        raise exception 'COMBO_NO_DIFFERENT' using errcode = 'P0001',
          detail = format('remaining=%s requested=%s day=%s',
                          coalesce(v_eligible, 0), p_teams, v_day);
      end if;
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
