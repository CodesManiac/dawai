-- Task 005 Phase C: durable AI usage-governance schema.
--
-- This migration is forward-only and has NOT been applied to the hosted Dawai
-- project. It creates the service-only accounting substrate for AI operations:
-- configurable limits, future entitlements, immutable price versions,
-- operations, UTC-window counters, in-flight concurrency counters, append-only
-- events, and reconciliation state.
--
-- No production monetary allowance, operation limit, model price, or approved
-- model policy is inserted here. The singleton limits row is disabled and all
-- financial/operation ceilings are zero. Synthetic limits and prices belong in
-- pgTAP tests and must never be treated as production configuration.

create table public.ai_usage_limits (
  id boolean primary key default true,
  enabled boolean not null default false,
  global_daily_cost_limit_micros bigint not null default 0
    check (global_daily_cost_limit_micros >= 0),
  global_monthly_cost_limit_micros bigint not null default 0
    check (global_monthly_cost_limit_micros >= 0),
  global_daily_operation_limit integer not null default 0
    check (global_daily_operation_limit >= 0),
  global_monthly_operation_limit integer not null default 0
    check (global_monthly_operation_limit >= 0),
  global_in_flight_limit integer not null default 0
    check (global_in_flight_limit >= 0),
  reservation_lease_seconds integer not null default 900
    check (reservation_lease_seconds between 1 and 86400),
  execution_lease_seconds integer not null default 300
    check (execution_lease_seconds between 1 and 86400),
  uncertain_grace_seconds integer not null default 86400
    check (uncertain_grace_seconds between 1 and 2592000),
  maintenance_batch_limit integer not null default 100
    check (maintenance_batch_limit between 1 and 1000),
  updated_at timestamptz not null default now(),
  constraint ai_usage_limits_singleton check (id)
);

insert into public.ai_usage_limits (id)
values (true)
on conflict (id) do nothing;

comment on table public.ai_usage_limits is
  'Service-only singleton AI governance limits. Disabled with zero production allowances by default.';
comment on column public.ai_usage_limits.enabled is
  'Must be true before any AI operation can be reserved. Hosted enablement requires separate approval.';

create table public.ai_accounting_subjects (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid unique references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  operations_blocked_at timestamptz,
  deidentified_at timestamptz,
  constraint ai_accounting_subjects_global_sentinel check (
    id <> '00000000-0000-0000-0000-000000000000'::uuid
    or actor_id is null
  )
);

insert into public.ai_accounting_subjects (id, actor_id)
values ('00000000-0000-0000-0000-000000000000', null)
on conflict (id) do nothing;

comment on table public.ai_accounting_subjects is
  'Separates retained financial accounting identity from personally identifying auth users.';
comment on column public.ai_accounting_subjects.actor_id is
  'Set to null on account deletion so financial totals remain valid without retaining the user association.';
comment on column public.ai_accounting_subjects.operations_blocked_at is
  'Set before account unlinking/deletion to prevent new AI reservations or executions for the subject.';
comment on column public.ai_accounting_subjects.deidentified_at is
  'Set when an account association is removed. Financial rows remain attached to the anonymous subject.';

create table public.ai_entitlements (
  id uuid primary key default gen_random_uuid(),
  tier text not null unique
    check (tier ~ '^[a-z][a-z0-9_-]{1,30}$'),
  enabled boolean not null default false,
  daily_cost_limit_micros bigint not null default 0
    check (daily_cost_limit_micros >= 0),
  monthly_cost_limit_micros bigint not null default 0
    check (monthly_cost_limit_micros >= 0),
  daily_operation_limit integer not null default 0
    check (daily_operation_limit >= 0),
  monthly_operation_limit integer not null default 0
    check (monthly_operation_limit >= 0),
  in_flight_limit integer not null default 0
    check (in_flight_limit >= 0),
  per_operation_cost_limit_micros bigint not null default 0
    check (per_operation_cost_limit_micros >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.ai_entitlements is
  'Future free/premium entitlement definitions. Empty and disabled by default; no subscription billing is implemented.';

create table public.ai_subject_entitlements (
  subject_id uuid primary key references public.ai_accounting_subjects (id) on delete cascade,
  entitlement_id uuid not null references public.ai_entitlements (id) on delete restrict,
  starts_at timestamptz not null default now(),
  ends_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ai_subject_entitlements_window check (ends_at is null or ends_at > starts_at)
);

create index ai_subject_entitlements_active_idx
  on public.ai_subject_entitlements (subject_id, starts_at desc);

comment on table public.ai_subject_entitlements is
  'Service-managed assignment of an entitlement to an accounting subject. No production rows are seeded.';

create table public.ai_model_prices (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null
    check (provider_id ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  model_id text not null
    check (model_id ~ '^[a-z0-9][a-z0-9._/-]{0,199}$'),
  pricing_tier text not null default 'standard'
    check (pricing_tier ~ '^[a-z][a-z0-9_-]{0,31}$'),
  price_version text not null
    check (price_version ~ '^[0-9]+[.][0-9]+[.][0-9]+$'),
  input_micros_per_million_tokens bigint not null
    check (input_micros_per_million_tokens >= 0),
  output_micros_per_million_tokens bigint not null
    check (output_micros_per_million_tokens >= 0),
  cache_read_micros_per_million_tokens bigint not null default 0
    check (cache_read_micros_per_million_tokens >= 0),
  cache_write_micros_per_million_tokens bigint not null default 0
    check (cache_write_micros_per_million_tokens >= 0),
  reasoning_micros_per_million_tokens bigint not null default 0
    check (reasoning_micros_per_million_tokens >= 0),
  effective_from timestamptz not null default now(),
  retired_at timestamptz,
  created_at timestamptz not null default now(),
  constraint ai_model_prices_unique_version
    unique (provider_id, model_id, pricing_tier, price_version),
  constraint ai_model_prices_positive_rates check (
    input_micros_per_million_tokens + output_micros_per_million_tokens > 0
  ),
  constraint ai_model_prices_retirement_window check (
    retired_at is null or retired_at >= effective_from
  )
);

create unique index ai_model_prices_one_active_route_idx
  on public.ai_model_prices (provider_id, model_id, pricing_tier)
  where retired_at is null;

create index ai_model_prices_lookup_idx
  on public.ai_model_prices (provider_id, model_id, pricing_tier, effective_from desc);

comment on table public.ai_model_prices is
  'Immutable model/provider/tier price versions in integer micro-USD. Updates may only retire a row.';
comment on column public.ai_model_prices.retired_at is
  'The only mutable field. Rates and identity are immutable; a price change inserts a new version.';

create table public.ai_operations (
  id uuid primary key default gen_random_uuid(),
  subject_id uuid not null references public.ai_accounting_subjects (id) on delete restrict,
  idempotency_key text not null check (length(idempotency_key) between 1 and 200),
  request_fingerprint text not null check (request_fingerprint ~ '^[0-9a-f]{64}$'),
  fingerprint_key_version text not null check (length(fingerprint_key_version) between 1 and 64),
  operation_type text not null check (length(operation_type) between 1 and 120),
  operation_version text not null check (length(operation_version) between 1 and 40),
  model_policy_id text not null check (length(model_policy_id) between 1 and 120),
  model_policy_version text not null check (length(model_policy_version) between 1 and 40),
  provider_id text not null check (length(provider_id) between 1 and 120),
  model_id text not null check (length(model_id) between 1 and 200),
  mode text not null check (mode in ('text', 'stream', 'object')),
  price_id uuid not null references public.ai_model_prices (id) on delete restrict,
  price_version text not null,
  pricing_tier text not null,
  input_micros_per_million_tokens bigint not null
    check (input_micros_per_million_tokens >= 0),
  output_micros_per_million_tokens bigint not null
    check (output_micros_per_million_tokens >= 0),
  cache_read_micros_per_million_tokens bigint not null
    check (cache_read_micros_per_million_tokens >= 0),
  cache_write_micros_per_million_tokens bigint not null
    check (cache_write_micros_per_million_tokens >= 0),
  reasoning_micros_per_million_tokens bigint not null
    check (reasoning_micros_per_million_tokens >= 0),
  estimated_input_tokens bigint not null check (estimated_input_tokens >= 0),
  max_input_tokens bigint not null check (max_input_tokens > 0),
  max_output_tokens bigint not null check (max_output_tokens > 0),
  max_output_characters integer not null check (max_output_characters > 0),
  timeout_ms integer not null check (timeout_ms between 1 and 300000),
  reserved_cost_micros bigint not null check (reserved_cost_micros >= 0),
  state text not null default 'reserved'
    check (state in ('reserved', 'running', 'settled', 'released', 'cancelled', 'uncertain', 'written_off')),
  settlement_outcome text
    check (settlement_outcome is null or settlement_outcome in ('completed', 'cancelled', 'failed')),
  settlement_fingerprint text check (
    settlement_fingerprint is null or settlement_fingerprint ~ '^[0-9a-f]{32}$'
  ),
  reservation_token uuid not null default gen_random_uuid(),
  execution_token uuid,
  attempt_count integer not null default 0 check (attempt_count between 0 and 100),
  lease_expires_at timestamptz not null,
  accounting_day date not null,
  accounting_month date not null
    check (accounting_month = date_trunc('month', accounting_month)::date),
  actual_input_tokens bigint check (actual_input_tokens is null or actual_input_tokens >= 0),
  actual_output_tokens bigint check (actual_output_tokens is null or actual_output_tokens >= 0),
  actual_total_tokens bigint check (actual_total_tokens is null or actual_total_tokens >= 0),
  actual_cache_read_tokens bigint check (actual_cache_read_tokens is null or actual_cache_read_tokens >= 0),
  actual_cache_write_tokens bigint check (actual_cache_write_tokens is null or actual_cache_write_tokens >= 0),
  actual_reasoning_tokens bigint check (actual_reasoning_tokens is null or actual_reasoning_tokens >= 0),
  reported_input_tokens bigint check (reported_input_tokens is null or reported_input_tokens >= 0),
  reported_output_tokens bigint check (reported_output_tokens is null or reported_output_tokens >= 0),
  reported_total_tokens bigint check (reported_total_tokens is null or reported_total_tokens >= 0),
  reported_cache_read_tokens bigint check (reported_cache_read_tokens is null or reported_cache_read_tokens >= 0),
  reported_cache_write_tokens bigint check (reported_cache_write_tokens is null or reported_cache_write_tokens >= 0),
  reported_reasoning_tokens bigint check (reported_reasoning_tokens is null or reported_reasoning_tokens >= 0),
  actual_cost_micros bigint check (actual_cost_micros is null or actual_cost_micros >= 0),
  cost_source text
    check (cost_source is null or cost_source in ('computed', 'gateway_generation', 'manual_review')),
  finish_reason text,
  gateway_generation_id text check (
    gateway_generation_id is null or length(gateway_generation_id) between 1 and 200
  ),
  overage_cost_micros bigint not null default 0 check (overage_cost_micros >= 0),
  review_required boolean not null default false,
  last_error_code text check (last_error_code is null or length(last_error_code) between 1 and 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  started_at timestamptz,
  settled_at timestamptz,
  constraint ai_operations_idempotency unique (subject_id, idempotency_key),
  constraint ai_operations_day_in_month check (
    accounting_day between accounting_month and (accounting_month + interval '1 month - 1 day')::date
  )
);

create index ai_operations_state_lease_idx
  on public.ai_operations (state, lease_expires_at);

create index ai_operations_subject_created_idx
  on public.ai_operations (subject_id, created_at desc);

create index ai_operations_reconciliation_idx
  on public.ai_operations (review_required, state)
  where review_required or state = 'uncertain';

comment on table public.ai_operations is
  'Durable AI operation ledger. Stores accounting metadata, pinned price/rates, and no prompt/source/output content.';
comment on column public.ai_operations.accounting_day is
  'UTC day of reservation. Late settlement adjusts this original period, not the current one.';
comment on column public.ai_operations.gateway_generation_id is
  'Internal reconciliation identifier. Never exposed to students or logs.';
comment on column public.ai_operations.request_fingerprint is
  'Keyed request fingerprint. Prompt/source text is never stored in governance records.';

create table public.ai_usage_counters (
  scope text not null check (scope in ('global', 'subject')),
  subject_id uuid not null references public.ai_accounting_subjects (id) on delete restrict,
  period_kind text not null check (period_kind in ('day', 'month')),
  period_start date not null,
  reserved_cost_micros bigint not null default 0 check (reserved_cost_micros >= 0),
  settled_cost_micros bigint not null default 0 check (settled_cost_micros >= 0),
  reserved_operation_count integer not null default 0 check (reserved_operation_count >= 0),
  settled_operation_count integer not null default 0 check (settled_operation_count >= 0),
  updated_at timestamptz not null default now(),
  primary key (scope, subject_id, period_kind, period_start),
  constraint ai_usage_counters_global_subject check (
    (scope = 'global' and subject_id = '00000000-0000-0000-0000-000000000000'::uuid)
    or (scope = 'subject' and subject_id <> '00000000-0000-0000-0000-000000000000'::uuid)
  )
);

create index ai_usage_counters_period_idx
  on public.ai_usage_counters (scope, period_kind, period_start);

comment on table public.ai_usage_counters is
  'Atomic UTC day/month cost and operation counters. Outstanding reservations remain counted across UTC rollover.';

create table public.ai_in_flight_counters (
  scope text not null check (scope in ('global', 'subject')),
  subject_id uuid not null references public.ai_accounting_subjects (id) on delete restrict,
  in_flight integer not null default 0 check (in_flight >= 0),
  updated_at timestamptz not null default now(),
  primary key (scope, subject_id),
  constraint ai_in_flight_counters_global_subject check (
    (scope = 'global' and subject_id = '00000000-0000-0000-0000-000000000000'::uuid)
    or (scope = 'subject' and subject_id <> '00000000-0000-0000-0000-000000000000'::uuid)
  )
);

insert into public.ai_in_flight_counters (scope, subject_id, in_flight)
values ('global', '00000000-0000-0000-0000-000000000000', 0)
on conflict (scope, subject_id) do nothing;

comment on table public.ai_in_flight_counters is
  'Global and per-subject in-flight operation counts, checked under the governance advisory lock.';

create table public.ai_operation_events (
  id bigint generated always as identity primary key,
  operation_id uuid not null references public.ai_operations (id) on delete restrict,
  subject_id uuid not null references public.ai_accounting_subjects (id) on delete restrict,
  event_type text not null
    check (event_type in (
      'reserved', 'begun', 'settled', 'released', 'cancelled', 'uncertain',
      'reconciled', 'overage', 'maintenance_released', 'maintenance_uncertain'
    )),
  state_from text,
  state_to text,
  amount_micros bigint check (amount_micros is null or amount_micros >= 0),
  reason_code text check (reason_code is null or length(reason_code) between 1 and 64),
  accounting_day date not null,
  accounting_month date not null,
  created_at timestamptz not null default now()
);

create index ai_operation_events_operation_idx
  on public.ai_operation_events (operation_id, created_at);

comment on table public.ai_operation_events is
  'Append-only transition ledger. It stores safe accounting fields only, never prompts, source text, output, or raw provider errors.';

create table public.ai_reconciliation_cases (
  operation_id uuid primary key references public.ai_operations (id) on delete restrict,
  subject_id uuid not null references public.ai_accounting_subjects (id) on delete restrict,
  state text not null default 'open'
    check (state in ('open', 'resolved', 'closed_no_charge')),
  reason_code text not null check (length(reason_code) between 1 and 64),
  evidence_source text
    check (evidence_source is null or evidence_source in ('gateway_generation', 'manual_review')),
  grace_until timestamptz not null,
  review_required boolean not null default true,
  opened_at timestamptz not null default now(),
  resolved_at timestamptz,
  updated_at timestamptz not null default now()
);

create index ai_reconciliation_open_idx
  on public.ai_reconciliation_cases (state, grace_until)
  where state = 'open';

comment on table public.ai_reconciliation_cases is
  'Uncertain-charge reconciliation state. No automatic write-offs and no raw provider payloads are stored.';

-- Immutability guards ------------------------------------------------------

create or replace function public.dawai_ai_guard_price_immutable()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = 'P0001', message = 'ai_price_immutable';
  end if;

  if tg_op = 'UPDATE' then
    if old.retired_at is not null and new.retired_at is distinct from old.retired_at then
      raise exception using errcode = 'P0001', message = 'ai_price_immutable';
    end if;

    if old.retired_at is null and new.retired_at is null then
      raise exception using errcode = 'P0001', message = 'ai_price_immutable';
    end if;

    if old.retired_at is null and new.retired_at is not null then
      if (to_jsonb(new) - 'retired_at') is distinct from (to_jsonb(old) - 'retired_at') then
        raise exception using errcode = 'P0001', message = 'ai_price_immutable';
      end if;
      return new;
    end if;
  end if;

  raise exception using errcode = 'P0001', message = 'ai_price_immutable';
end;
$$;

create trigger ai_model_prices_immutable
  before update or delete on public.ai_model_prices
  for each row execute function public.dawai_ai_guard_price_immutable();

create or replace function public.dawai_ai_guard_event_append_only()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  raise exception using errcode = 'P0001', message = 'ai_event_append_only';
end;
$$;

create trigger ai_operation_events_append_only
  before update or delete on public.ai_operation_events
  for each row execute function public.dawai_ai_guard_event_append_only();

create trigger ai_usage_limits_set_updated_at
  before update on public.ai_usage_limits
  for each row execute function public.dawai_set_updated_at();

create trigger ai_entitlements_set_updated_at
  before update on public.ai_entitlements
  for each row execute function public.dawai_set_updated_at();

create trigger ai_operations_set_updated_at
  before update on public.ai_operations
  for each row execute function public.dawai_set_updated_at();

create trigger ai_usage_counters_set_updated_at
  before update on public.ai_usage_counters
  for each row execute function public.dawai_set_updated_at();

create trigger ai_in_flight_counters_set_updated_at
  before update on public.ai_in_flight_counters
  for each row execute function public.dawai_set_updated_at();

create trigger ai_reconciliation_cases_set_updated_at
  before update on public.ai_reconciliation_cases
  for each row execute function public.dawai_set_updated_at();

-- Security boundary ---------------------------------------------------------
-- This migration is self-contained: RLS and privilege revocations are applied
-- here so no intermediate state leaves governance tables/functions externally
-- accessible if later migrations are delayed or fail. Migration 001 repeats
-- these controls idempotently as defense-in-depth.

alter table public.ai_usage_limits enable row level security;
alter table public.ai_accounting_subjects enable row level security;
alter table public.ai_entitlements enable row level security;
alter table public.ai_subject_entitlements enable row level security;
alter table public.ai_model_prices enable row level security;
alter table public.ai_operations enable row level security;
alter table public.ai_usage_counters enable row level security;
alter table public.ai_in_flight_counters enable row level security;
alter table public.ai_operation_events enable row level security;
alter table public.ai_reconciliation_cases enable row level security;

revoke all on table public.ai_usage_limits from public, anon, authenticated;
revoke all on table public.ai_accounting_subjects from public, anon, authenticated;
revoke all on table public.ai_entitlements from public, anon, authenticated;
revoke all on table public.ai_subject_entitlements from public, anon, authenticated;
revoke all on table public.ai_model_prices from public, anon, authenticated;
revoke all on table public.ai_operations from public, anon, authenticated;
revoke all on table public.ai_usage_counters from public, anon, authenticated;
revoke all on table public.ai_in_flight_counters from public, anon, authenticated;
revoke all on table public.ai_operation_events from public, anon, authenticated;
revoke all on table public.ai_reconciliation_cases from public, anon, authenticated;

revoke all on function public.dawai_ai_guard_price_immutable() from public, anon, authenticated;
revoke all on function public.dawai_ai_guard_event_append_only() from public, anon, authenticated;
