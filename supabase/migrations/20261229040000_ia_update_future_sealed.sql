-- IA update of sealed FUTURE matches (Maxime, 2026-12-29, validated).
-- 78+ matches were sealed Dixon-pure before the IA layer existed and
-- are not played yet. Waiting for them to pass would waste the beta.
-- Rule: a tracker pick may be superseded ONLY before kickoff and only
-- while unsettled. The old version is archived verbatim in
-- prediction_versions (measurement: Dixon pure vs final), the live
-- row gets version+1, a fresh salt and a fresh commitment, so the
-- public fingerprint changes transparently. At/after kickoff, or once
-- settled, the row is frozen forever exactly as before. History
-- therefore counts the final pre-kickoff version. Idempotent: an
-- unchanged pick/probability is a no-op, no archive row, no version.

create table if not exists public.prediction_versions (
  id bigint generated always as identity primary key,
  match_id text not null,
  market text not null,
  version integer not null,
  predicted_pick text not null,
  probability numeric(5, 4) not null,
  commitment text not null,
  salt text not null,
  published_at timestamptz not null,
  superseded_at timestamptz not null default now(),
  reason text not null default 'ia_update_pre_kickoff',
  unique (match_id, market, version)
);
alter table public.prediction_versions enable row level security;
revoke all on public.prediction_versions from anon, authenticated;
grant select, insert on public.prediction_versions to service_role;

alter table public.predictions_results
  add column if not exists version integer not null default 1,
  add column if not exists updated_at timestamptz;

-- Guard: settlement once as before; supersede only pre-kickoff,
-- unsettled, version exactly +1. Everything else stays immutable.
create or replace function public.tracker_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  kickoff timestamptz;
begin
  if tg_op = 'INSERT' then
    select kickoff_time into kickoff from public.matches where id = new.match_id;
    new.published_at := now();
    if kickoff is null or new.published_at >= kickoff then
      raise exception 'TRACKER_MUST_PRECEDE_KICKOFF' using errcode = 'P0001';
    end if;
    new.result := null;
    new.settled_at := null;
    new.version := coalesce(new.version, 1);
    new.commitment := encode(extensions.digest(
      new.match_id || '|' || new.market || '|' || new.predicted_pick || '|' || new.probability::text || '|' || new.salt,
      'sha256'), 'hex');
    return new;
  end if;
  if old.result is not null and new.result is distinct from old.result then
    raise exception 'TRACKER_ALREADY_SETTLED' using errcode = 'P0001';
  end if;
  if new.match_id <> old.match_id or new.market <> old.market
     or new.published_at <> old.published_at then
    raise exception 'TRACKER_IS_IMMUTABLE' using errcode = 'P0001';
  end if;
  if new.predicted_pick <> old.predicted_pick
     or new.probability <> old.probability
     or new.salt <> old.salt or new.commitment <> old.commitment then
    select kickoff_time into kickoff from public.matches where id = old.match_id;
    if old.result is not null or new.result is not null
       or kickoff is null or now() >= kickoff
       or new.version <> old.version + 1 then
      raise exception 'TRACKER_IS_IMMUTABLE' using errcode = 'P0001';
    end if;
    new.updated_at := now();
  elsif new.version <> old.version then
    raise exception 'TRACKER_IS_IMMUTABLE' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

-- Ingest: refresh analysis; tracker picks inserted on first sight,
-- superseded (archived) before kickoff when the IA-adjusted output
-- changes them, frozen at/after kickoff or once settled.
create or replace function public.ingest_prediction(p_match jsonb, p_type public.analysis_type, p_output jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  mid text := p_match ->> 'id';
  kickoff timestamptz := (p_match ->> 'kickoff_time')::timestamptz;
  is_new boolean;
  probs jsonb := p_output -> 'probabilities';
  top_side text;
  top_p numeric;
  desired record;
  existing public.predictions_results%rowtype;
  n_inserted integer := 0;
  n_updated integer := 0;
  n_unchanged integer := 0;
  new_salt text;
begin
  insert into public.matches (id, league_id, league_name, home_team, away_team, kickoff_time, status)
  values (mid, p_match ->> 'league_id', p_match ->> 'league_name', p_match ->> 'home_team',
          p_match ->> 'away_team', kickoff, coalesce((p_match ->> 'status')::public.match_status, 'SCHEDULED'))
  on conflict (id) do update set kickoff_time = excluded.kickoff_time;

  insert into public.model_predictions (match_id, analysis_type, content_json)
  values (mid, p_type, p_output)
  on conflict (match_id, analysis_type)
    do update set content_json = excluded.content_json, generated_at = now()
  returning (xmax = 0) into is_new;

  if p_type = 'STANDARD' and kickoff > now() then
    select key, value::numeric into top_side, top_p
    from jsonb_each_text(probs) order by value::numeric desc limit 1;
    for desired in
      select * from (values
        ('1X2', case top_side when 'home' then p_match ->> 'home_team'
                              when 'away' then p_match ->> 'away_team' else 'Nul' end, top_p),
        ('BTTS', p_output #>> '{markets,btts,prediction}',
                 (p_output #>> '{markets,btts,confidence}')::numeric),
        ('Plus/Moins 2,5', p_output #>> '{markets,over_under_2_5,prediction}',
                 (p_output #>> '{markets,over_under_2_5,confidence}')::numeric)
      ) as v(market, pick, probability)
      union all
      select 'Score exact', p_output #>> '{markets,correct_score,prediction}',
             (p_output #>> '{markets,correct_score,confidence}')::numeric
      where p_output #> '{markets,correct_score}' is not null
    loop
      if desired.pick is null or desired.probability is null then
        continue;
      end if;
      select * into existing from public.predictions_results
        where match_id = mid and market = desired.market;
      if not found then
        insert into public.predictions_results (match_id, market, predicted_pick, probability)
        values (mid, desired.market, desired.pick, desired.probability)
        on conflict (match_id, market) do nothing;
        n_inserted := n_inserted + 1;
      elsif existing.result is null
            and (existing.predicted_pick <> desired.pick
                 or abs(existing.probability - desired.probability) > 0.00005) then
        insert into public.prediction_versions
          (match_id, market, version, predicted_pick, probability,
           commitment, salt, published_at)
        values (existing.match_id, existing.market, existing.version,
                existing.predicted_pick, existing.probability,
                existing.commitment, existing.salt, existing.published_at)
        on conflict (match_id, market, version) do nothing;
        new_salt := encode(extensions.gen_random_bytes(12), 'hex');
        update public.predictions_results set
          predicted_pick = desired.pick,
          probability = desired.probability,
          salt = new_salt,
          commitment = encode(extensions.digest(
            mid || '|' || desired.market || '|' || desired.pick || '|' ||
            desired.probability::text || '|' || new_salt, 'sha256'), 'hex'),
          version = existing.version + 1
        where id = existing.id and result is null;
        n_updated := n_updated + 1;
      else
        n_unchanged := n_unchanged + 1;
      end if;
    end loop;
  end if;

  return jsonb_build_object('match_id', mid, 'stored', is_new,
    'tracker_inserted', n_inserted, 'tracker_updated', n_updated,
    'tracker_unchanged', n_unchanged);
end;
$$;

revoke execute on function public.ingest_prediction(jsonb, public.analysis_type, jsonb) from public, anon, authenticated;
grant execute on function public.ingest_prediction(jsonb, public.analysis_type, jsonb) to service_role;
