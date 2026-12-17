-- Winala step 6: Paryaj Lakay tickets, sealed before kickoff.
-- Same integrity rules as predictions_results: written before the first
-- kickoff, hash commitment, never editable, settled once, never deleted,
-- complete history public (wins AND losses). One ticket per Haiti day and
-- target odds, so re-running the daily pipeline can never create a double.
-- Writes are service_role only (the GitHub Actions pipeline); clients only
-- read the public view.

create table public.paryaj_tickets (
  id bigint generated always as identity primary key,
  ticket_day date not null,                 -- Haiti local date of publication
  target_odds numeric(4,2) not null,        -- 2.00 or 3.00
  betcode text not null unique,
  share_link text not null,
  total_odds numeric(8,3) not null check (total_odds > 1),
  combined_probability numeric(5,4) not null check (combined_probability between 0 and 1),
  legs jsonb not null check (jsonb_typeof(legs) = 'array' and jsonb_array_length(legs) between 2 and 4),
  first_kickoff timestamptz not null,
  last_kickoff timestamptz not null,
  published_at timestamptz not null default now(),
  salt text not null default encode(extensions.gen_random_bytes(12), 'hex'),
  commitment text not null default '',
  result public.pick_result,                -- WIN / LOSS / VOID, set once
  settled_at timestamptz,
  settlement jsonb,                         -- real scores used, leg by leg
  unique (ticket_day, target_odds)
);
create index paryaj_tickets_day_idx on public.paryaj_tickets (ticket_day desc);

alter table public.paryaj_tickets enable row level security;
-- No client policy: the public view below is the only window.
revoke all on public.paryaj_tickets from anon, authenticated;

create function public.paryaj_ticket_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    new.published_at := now();
    if new.published_at >= new.first_kickoff then
      raise exception 'TICKET_MUST_PRECEDE_KICKOFF' using errcode = 'P0001';
    end if;
    new.result := null;
    new.settled_at := null;
    new.settlement := null;
    new.commitment := encode(extensions.digest(
      new.ticket_day::text || '|' || new.target_odds::text || '|' || new.betcode
      || '|' || new.total_odds::text || '|' || new.combined_probability::text
      || '|' || new.legs::text || '|' || new.salt, 'sha256'), 'hex');
    return new;
  end if;
  -- UPDATE: the sealed ticket is frozen; only the result can be set, once.
  if new.ticket_day <> old.ticket_day or new.target_odds <> old.target_odds
     or new.betcode <> old.betcode or new.share_link <> old.share_link
     or new.total_odds <> old.total_odds
     or new.combined_probability <> old.combined_probability
     or new.legs <> old.legs or new.first_kickoff <> old.first_kickoff
     or new.last_kickoff <> old.last_kickoff
     or new.published_at <> old.published_at
     or new.salt <> old.salt or new.commitment <> old.commitment then
    raise exception 'TICKET_IS_IMMUTABLE' using errcode = 'P0001';
  end if;
  if old.result is not null
     and (new.result is distinct from old.result
          or new.settlement is distinct from old.settlement) then
    raise exception 'TICKET_ALREADY_SETTLED' using errcode = 'P0001';
  end if;
  return new;
end;
$$;

create trigger paryaj_ticket_guard
  before insert or update on public.paryaj_tickets
  for each row execute function public.paryaj_ticket_guard();

create function public.paryaj_ticket_no_delete()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'TICKET_IS_APPEND_ONLY' using errcode = 'P0001';
end;
$$;

create trigger paryaj_ticket_no_delete
  before delete on public.paryaj_tickets
  for each row execute function public.paryaj_ticket_no_delete();

-- Idempotent sealing: if today's ticket for this target already exists,
-- nothing is written and the existing row is reported.
create function public.seal_paryaj_ticket(p_ticket jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  row_id bigint;
  was_inserted boolean := false;
begin
  insert into public.paryaj_tickets
    (ticket_day, target_odds, betcode, share_link, total_odds,
     combined_probability, legs, first_kickoff, last_kickoff)
  values
    ((p_ticket ->> 'ticket_day')::date, (p_ticket ->> 'target_odds')::numeric,
     p_ticket ->> 'betcode', p_ticket ->> 'share_link',
     (p_ticket ->> 'total_odds')::numeric,
     (p_ticket ->> 'combined_probability')::numeric, p_ticket -> 'legs',
     (p_ticket ->> 'first_kickoff')::timestamptz,
     (p_ticket ->> 'last_kickoff')::timestamptz)
  on conflict (ticket_day, target_odds) do nothing
  returning id into row_id;
  was_inserted := row_id is not null;
  if row_id is null then
    select id into row_id from public.paryaj_tickets
    where ticket_day = (p_ticket ->> 'ticket_day')::date
      and target_odds = (p_ticket ->> 'target_odds')::numeric;
  end if;
  return jsonb_build_object('id', row_id, 'sealed', was_inserted);
end;
$$;

create function public.settle_paryaj_ticket(p_id bigint, p_result public.pick_result, p_settlement jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.paryaj_tickets
  set result = p_result, settled_at = now(), settlement = p_settlement
  where id = p_id and result is null;
  return found;
end;
$$;

-- Complete public history, wins and losses, nothing hidden. Tickets are
-- public products; if a paid tier ever hides a code before kickoff, this
-- view is the single place to change.
create view public.public_paryaj_tickets
with (security_barrier = true) as
select id, ticket_day, target_odds, betcode, share_link, total_odds,
       combined_probability, legs, first_kickoff, last_kickoff,
       published_at, commitment, salt, result, settled_at, settlement
from public.paryaj_tickets;
revoke all on public.public_paryaj_tickets from anon, authenticated;
grant select on public.public_paryaj_tickets to anon, authenticated;

revoke execute on function public.seal_paryaj_ticket(jsonb) from public, anon, authenticated;
revoke execute on function public.settle_paryaj_ticket(bigint, public.pick_result, jsonb) from public, anon, authenticated;
grant execute on function public.seal_paryaj_ticket(jsonb) to service_role;
grant execute on function public.settle_paryaj_ticket(bigint, public.pick_result, jsonb) to service_role;
