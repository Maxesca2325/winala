-- Step 9: the model learns from its own errors.
-- Parameters live here, not in the repo: GitHub Actions runs with
-- contents:read and cannot commit a file back. model_learning_log is the
-- journal and the rollback path (params_before of every run).
-- service_role only: no public read, no user write.

create table public.model_learning_state (
  id integer primary key check (id = 1),
  params jsonb not null,
  report jsonb,
  learned_at timestamptz not null default now()
);
alter table public.model_learning_state enable row level security;
revoke all on public.model_learning_state from anon, authenticated;
grant select, insert, update on public.model_learning_state to service_role;

create table public.model_learning_log (
  id bigint generated always as identity primary key,
  learned_at timestamptz not null default now(),
  params_before jsonb not null,
  params_after jsonb not null,
  journal jsonb not null,
  report jsonb
);
alter table public.model_learning_log enable row level security;
revoke all on public.model_learning_log from anon, authenticated;
grant select, insert on public.model_learning_log to service_role;
