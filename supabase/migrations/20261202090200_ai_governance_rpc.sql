-- Task 005 Phase C: service-only AI governance RPCs.
--
-- All mutation RPCs are security-definer endpoints for the trusted server
-- adapter. The adapter resolves the authenticated actor server-side and passes
-- that verified id. Execute is granted only to service_role and revoked from
-- public, anon, and authenticated.
--
-- Concurrency: every mutation takes a global advisory transaction lock and,
-- when the operation is subject-scoped, a subject advisory lock in that fixed
-- order. Counter rows and operation rows are then updated inside the same
-- transaction. This conservative Phase C serialization keeps global and user
-- admission checks atomic and prevents deadlocks. A future phase may replace it
-- with ordered row locks after load testing, but must preserve the same order.
--
-- Money: all values are integer micro-USD. Costs are computed from the pinned
-- price version and rounded up per component. A missing usage value is never
-- treated as zero when a non-zero rate depends on it.

create or replace function public.dawai_ai_assert_actor(p_actor_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
begin
  if p_actor_id is null or not exists (
    select 1 from auth.users where id = p_actor_id
  ) then
    raise exception using errcode = '28000', message = 'invalid_actor';
  end if;

  insert into public.ai_accounting_subjects (actor_id)
  values (p_actor_id)
  on conflict (actor_id) do update set actor_id = excluded.actor_id
  returning id into v_subject_id;

  return v_subject_id;
end;
$$;

create or replace function public.dawai_ai_assert_subject_admissible(p_subject_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_blocked_at timestamptz;
  v_deidentified_at timestamptz;
begin
  select operations_blocked_at, deidentified_at
  into v_blocked_at, v_deidentified_at
  from public.ai_accounting_subjects
  where id = p_subject_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  if v_blocked_at is not null or v_deidentified_at is not null then
    raise exception using errcode = 'P0001', message = 'ai_subject_blocked';
  end if;
end;
$$;

create or replace function public.dawai_ai_lock_governance(p_subject_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('dawai:ai:governance:global', 0)
  );

  if p_subject_id is not null then
    perform pg_advisory_xact_lock(
      hashtextextended('dawai:ai:governance:subject:' || p_subject_id::text, 0)
    );
  end if;
end;
$$;

create or replace function public.dawai_ai_ceil_cost(
  p_tokens bigint,
  p_micros_per_million_tokens bigint
)
returns bigint
language plpgsql
immutable
strict
set search_path = ''
as $$
declare
  v_result numeric;
begin
  if p_tokens < 0 or p_micros_per_million_tokens < 0 then
    raise exception using errcode = 'P0001', message = 'ai_invalid_cost';
  end if;

  v_result := ceil(
    (p_tokens::numeric * p_micros_per_million_tokens::numeric) / 1000000::numeric
  );

  if v_result > 9223372036854775807::numeric then
    raise exception using errcode = 'P0001', message = 'ai_cost_overflow';
  end if;

  return v_result::bigint;
end;
$$;

create or replace function public.dawai_ai_ensure_counter(
  p_scope text,
  p_subject_id uuid,
  p_period_kind text,
  p_period_start date
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.ai_usage_counters (scope, subject_id, period_kind, period_start)
  values (p_scope, p_subject_id, p_period_kind, p_period_start)
  on conflict (scope, subject_id, period_kind, period_start) do nothing;
end;
$$;

create or replace function public.dawai_ai_adjust_counter(
  p_scope text,
  p_subject_id uuid,
  p_period_kind text,
  p_period_start date,
  p_reserved_cost_delta bigint,
  p_settled_cost_delta bigint,
  p_reserved_operation_delta integer,
  p_settled_operation_delta integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.dawai_ai_ensure_counter(
    p_scope, p_subject_id, p_period_kind, p_period_start
  );

  update public.ai_usage_counters
  set
    reserved_cost_micros = reserved_cost_micros + p_reserved_cost_delta,
    settled_cost_micros = settled_cost_micros + p_settled_cost_delta,
    reserved_operation_count = reserved_operation_count + p_reserved_operation_delta,
    settled_operation_count = settled_operation_count + p_settled_operation_delta
  where scope = p_scope
    and subject_id = p_subject_id
    and period_kind = p_period_kind
    and period_start = p_period_start;
end;
$$;

create or replace function public.dawai_ai_ensure_in_flight(
  p_scope text,
  p_subject_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.ai_in_flight_counters (scope, subject_id, in_flight)
  values (p_scope, p_subject_id, 0)
  on conflict (scope, subject_id) do nothing;
end;
$$;

create or replace function public.dawai_ai_adjust_in_flight(
  p_scope text,
  p_subject_id uuid,
  p_delta integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.dawai_ai_ensure_in_flight(p_scope, p_subject_id);

  update public.ai_in_flight_counters
  set in_flight = in_flight + p_delta
  where scope = p_scope and subject_id = p_subject_id;
end;
$$;

create or replace function public.dawai_ai_record_event(
  p_operation public.ai_operations,
  p_event_type text,
  p_state_from text,
  p_state_to text,
  p_amount_micros bigint,
  p_reason_code text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.ai_operation_events (
    operation_id,
    subject_id,
    event_type,
    state_from,
    state_to,
    amount_micros,
    reason_code,
    accounting_day,
    accounting_month
  )
  values (
    p_operation.id,
    p_operation.subject_id,
    p_event_type,
    p_state_from,
    p_state_to,
    p_amount_micros,
    p_reason_code,
    p_operation.accounting_day,
    p_operation.accounting_month
  );
end;
$$;

create or replace function public.dawai_ai_settlement_fingerprint(
  p_outcome text,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_total_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_reasoning_tokens bigint,
  p_finish_reason text,
  p_provider_id text,
  p_model_id text,
  p_generation_id text,
  p_actual_cost_micros bigint
)
returns text
language plpgsql
immutable
strict
set search_path = ''
as $$
begin
  return md5(
    concat_ws(
      '|',
      p_outcome,
      p_input_tokens::text,
      p_output_tokens::text,
      coalesce(p_total_tokens::text, 'null'),
      coalesce(p_cache_read_tokens::text, 'null'),
      coalesce(p_cache_write_tokens::text, 'null'),
      coalesce(p_reasoning_tokens::text, 'null'),
      coalesce(p_finish_reason, 'null'),
      coalesce(p_provider_id, 'null'),
      coalesce(p_model_id, 'null'),
      coalesce(p_generation_id, 'null'),
      p_actual_cost_micros::text
    )
  );
end;
$$;

create or replace function public.dawai_ai_compute_usage_cost(
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_reasoning_tokens bigint,
  p_input_rate bigint,
  p_output_rate bigint,
  p_cache_read_rate bigint,
  p_cache_write_rate bigint,
  p_reasoning_rate bigint
)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_total bigint;
begin
  if p_input_tokens is null or p_output_tokens is null then
    raise exception using errcode = 'P0001', message = 'ai_usage_incomplete';
  end if;

  if p_cache_read_rate > 0 and p_cache_read_tokens is null then
    raise exception using errcode = 'P0001', message = 'ai_usage_incomplete';
  end if;

  if p_cache_write_rate > 0 and p_cache_write_tokens is null then
    raise exception using errcode = 'P0001', message = 'ai_usage_incomplete';
  end if;

  if p_reasoning_rate > 0 and p_reasoning_tokens is null then
    raise exception using errcode = 'P0001', message = 'ai_usage_incomplete';
  end if;

  v_total :=
    public.dawai_ai_ceil_cost(p_input_tokens, p_input_rate)
    + public.dawai_ai_ceil_cost(p_output_tokens, p_output_rate)
    + public.dawai_ai_ceil_cost(coalesce(p_cache_read_tokens, 0), p_cache_read_rate)
    + public.dawai_ai_ceil_cost(coalesce(p_cache_write_tokens, 0), p_cache_write_rate)
    + public.dawai_ai_ceil_cost(coalesce(p_reasoning_tokens, 0), p_reasoning_rate);

  return v_total;
end;
$$;

create or replace function public.dawai_ai_reserve_operation(
  p_actor_id uuid,
  p_idempotency_key text,
  p_request_fingerprint text,
  p_fingerprint_key_version text,
  p_operation_type text,
  p_operation_version text,
  p_model_policy_id text,
  p_model_policy_version text,
  p_provider_id text,
  p_model_id text,
  p_mode text,
  p_estimated_input_tokens bigint,
  p_max_input_tokens bigint,
  p_max_output_tokens bigint,
  p_max_output_characters integer,
  p_timeout_ms integer,
  p_policy_max_cost_micros bigint
)
returns table (
  operation_id uuid,
  reservation_token uuid,
  state text,
  reserved_cost_micros bigint,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_limits public.ai_usage_limits%rowtype;
  v_entitlement public.ai_entitlements%rowtype;
  v_price public.ai_model_prices%rowtype;
  v_existing public.ai_operations%rowtype;
  v_global_day public.ai_usage_counters%rowtype;
  v_global_month public.ai_usage_counters%rowtype;
  v_subject_day public.ai_usage_counters%rowtype;
  v_subject_month public.ai_usage_counters%rowtype;
  v_accounting_day date;
  v_accounting_month date;
  v_reserved_cost bigint;
  v_input_cost bigint;
  v_output_cost bigint;
  v_cache_read_cost bigint;
  v_cache_write_cost bigint;
  v_reasoning_cost bigint;
  v_reservation_token uuid := gen_random_uuid();
  v_lease_expires_at timestamptz;
  v_operation_id uuid;
  v_effective_operation_cap bigint;
  v_subject_outstanding_reserved_cost bigint;
  v_global_outstanding_reserved_cost bigint;
  v_subject_has_settled_overage boolean;
  v_global_has_settled_overage boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));
  perform public.dawai_ai_assert_subject_admissible(v_subject_id);

  select * into v_limits from public.ai_usage_limits where id = true;
  if not found or not v_limits.enabled then
    raise exception using errcode = 'P0001', message = 'ai_limits_disabled';
  end if;

  select entitlement.*
  into v_entitlement
  from public.ai_subject_entitlements as assignment
  join public.ai_entitlements as entitlement
    on entitlement.id = assignment.entitlement_id
  where assignment.subject_id = v_subject_id
    and entitlement.enabled
    and assignment.starts_at <= now()
    and (assignment.ends_at is null or assignment.ends_at > now())
  order by assignment.starts_at desc
  limit 1;

  if not found then
    raise exception using errcode = 'P0001', message = 'ai_entitlement_missing';
  end if;

  if p_idempotency_key is null
    or length(p_idempotency_key) < 1
    or length(p_idempotency_key) > 200
  then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  if p_request_fingerprint is null
    or p_request_fingerprint !~ '^[0-9a-f]{64}$'
    or p_fingerprint_key_version is null
    or length(p_fingerprint_key_version) < 1
    or length(p_fingerprint_key_version) > 64
  then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  if p_mode is null or p_mode not in ('text', 'stream', 'object') then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  if p_estimated_input_tokens is null or p_estimated_input_tokens < 0
    or p_max_input_tokens is null or p_max_input_tokens <= 0
    or p_max_output_tokens is null or p_max_output_tokens <= 0
    or p_max_output_characters is null or p_max_output_characters <= 0
    or p_timeout_ms is null or p_timeout_ms < 1 or p_timeout_ms > 300000
    or p_policy_max_cost_micros is null or p_policy_max_cost_micros < 0
  then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  select *
  into v_existing
  from public.ai_operations
  where subject_id = v_subject_id
    and idempotency_key = p_idempotency_key;

  if found then
    if v_existing.request_fingerprint is distinct from p_request_fingerprint
      or v_existing.fingerprint_key_version is distinct from p_fingerprint_key_version
      or v_existing.operation_type is distinct from p_operation_type
      or v_existing.operation_version is distinct from p_operation_version
      or v_existing.model_policy_id is distinct from p_model_policy_id
      or v_existing.model_policy_version is distinct from p_model_policy_version
      or v_existing.provider_id is distinct from p_provider_id
      or v_existing.model_id is distinct from p_model_id
      or v_existing.mode is distinct from p_mode
    then
      raise exception using errcode = 'P0001', message = 'ai_idempotency_conflict';
    end if;

    return query
      select
        v_existing.id,
        v_existing.reservation_token,
        v_existing.state,
        v_existing.reserved_cost_micros,
        v_existing.lease_expires_at;
    return;
  end if;

  select *
  into v_price
  from public.ai_model_prices
  where provider_id = p_provider_id
    and model_id = p_model_id
    and pricing_tier = 'standard'
    and retired_at is null
    and effective_from <= now()
  order by effective_from desc
  limit 1;

  if not found then
    raise exception using errcode = 'P0001', message = 'ai_price_missing';
  end if;

  v_input_cost := public.dawai_ai_ceil_cost(
    p_max_input_tokens, v_price.input_micros_per_million_tokens
  );
  v_output_cost := public.dawai_ai_ceil_cost(
    p_max_output_tokens, v_price.output_micros_per_million_tokens
  );
  v_cache_read_cost := public.dawai_ai_ceil_cost(
    p_max_input_tokens, v_price.cache_read_micros_per_million_tokens
  );
  v_cache_write_cost := public.dawai_ai_ceil_cost(
    p_max_input_tokens, v_price.cache_write_micros_per_million_tokens
  );
  v_reasoning_cost := public.dawai_ai_ceil_cost(
    p_max_output_tokens, v_price.reasoning_micros_per_million_tokens
  );
  v_reserved_cost :=
    v_input_cost + v_output_cost + v_cache_read_cost + v_cache_write_cost + v_reasoning_cost;

  v_effective_operation_cap := least(
    v_entitlement.per_operation_cost_limit_micros,
    p_policy_max_cost_micros
  );

  if v_effective_operation_cap = 0
    or v_reserved_cost > v_effective_operation_cap
  then
    raise exception using errcode = 'P0001', message = 'ai_cost_limit';
  end if;

  v_accounting_day := (now() at time zone 'utc')::date;
  v_accounting_month := date_trunc('month', now() at time zone 'utc')::date;
  v_lease_expires_at := now() + make_interval(secs => v_limits.reservation_lease_seconds);

  perform public.dawai_ai_ensure_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_accounting_day
  );
  perform public.dawai_ai_ensure_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_accounting_month
  );
  perform public.dawai_ai_ensure_counter('subject', v_subject_id, 'day', v_accounting_day);
  perform public.dawai_ai_ensure_counter('subject', v_subject_id, 'month', v_accounting_month);

  select * into v_global_day
  from public.ai_usage_counters
  where scope = 'global'
    and subject_id = '00000000-0000-0000-0000-000000000000'::uuid
    and period_kind = 'day'
    and period_start = v_accounting_day;

  select * into v_global_month
  from public.ai_usage_counters
  where scope = 'global'
    and subject_id = '00000000-0000-0000-0000-000000000000'::uuid
    and period_kind = 'month'
    and period_start = v_accounting_month;

  select * into v_subject_day
  from public.ai_usage_counters
  where scope = 'subject'
    and subject_id = v_subject_id
    and period_kind = 'day'
    and period_start = v_accounting_day;

  select * into v_subject_month
  from public.ai_usage_counters
  where scope = 'subject'
    and subject_id = v_subject_id
    and period_kind = 'month'
    and period_start = v_accounting_month;

  -- Include outstanding reserved/uncertain liabilities across all accounting
  -- periods so rollover cannot erase enforcement. Use operations as the source
  -- of truth under the global advisory lock.
  select coalesce(sum(o.reserved_cost_micros), 0)
  into v_subject_outstanding_reserved_cost
  from public.ai_operations as o
  where o.subject_id = v_subject_id
    and o.state in ('reserved', 'running', 'uncertain');

  select coalesce(sum(o.reserved_cost_micros), 0)
  into v_global_outstanding_reserved_cost
  from public.ai_operations as o
  where o.state in ('reserved', 'running', 'uncertain');

  -- Block when this subject has a recorded actual-cost overage (actual > reserved).
  -- Overages indicate reservation underestimation and require explicit review before
  -- further execution; the subject is blocked until the overage is resolved.
  select exists (
    select 1
    from public.ai_operations as o
    where o.subject_id = v_subject_id
      and o.state = 'settled'
      and o.overage_cost_micros > 0
  ) into v_subject_has_settled_overage;

  -- Global overage/capacity is enforced by global counters/limits below. Also block
  -- when any global settled counter exceeds its configured limit (recorded overage
  -- pushed spending past the cap).
  select exists (
    select 1
    from public.ai_usage_counters as c
    where c.scope = 'global'
      and c.subject_id = '00000000-0000-0000-0000-000000000000'::uuid
      and (
        (c.period_kind = 'day' and c.settled_cost_micros > v_limits.global_daily_cost_limit_micros)
        or (c.period_kind = 'month' and c.settled_cost_micros > v_limits.global_monthly_cost_limit_micros)
      )
  ) into v_global_has_settled_overage;

  if v_subject_has_settled_overage
    or v_global_has_settled_overage
    or v_global_day.settled_cost_micros + v_global_outstanding_reserved_cost + v_reserved_cost
      > v_limits.global_daily_cost_limit_micros
    or v_global_month.settled_cost_micros + v_global_outstanding_reserved_cost + v_reserved_cost
      > v_limits.global_monthly_cost_limit_micros
    or v_subject_day.settled_cost_micros + v_subject_outstanding_reserved_cost + v_reserved_cost
      > v_entitlement.daily_cost_limit_micros
    or v_subject_month.settled_cost_micros + v_subject_outstanding_reserved_cost + v_reserved_cost
      > v_entitlement.monthly_cost_limit_micros
  then
    raise exception using errcode = 'P0001', message = 'ai_budget_exceeded';
  end if;

  if v_global_day.reserved_operation_count + v_global_day.settled_operation_count + 1
      > v_limits.global_daily_operation_limit
    or v_global_month.reserved_operation_count + v_global_month.settled_operation_count + 1
      > v_limits.global_monthly_operation_limit
    or v_subject_day.reserved_operation_count + v_subject_day.settled_operation_count + 1
      > v_entitlement.daily_operation_limit
    or v_subject_month.reserved_operation_count + v_subject_month.settled_operation_count + 1
      > v_entitlement.monthly_operation_limit
  then
    raise exception using errcode = 'P0001', message = 'ai_operation_limit';
  end if;

  insert into public.ai_operations (
    subject_id,
    idempotency_key,
    request_fingerprint,
    fingerprint_key_version,
    operation_type,
    operation_version,
    model_policy_id,
    model_policy_version,
    provider_id,
    model_id,
    mode,
    price_id,
    price_version,
    pricing_tier,
    input_micros_per_million_tokens,
    output_micros_per_million_tokens,
    cache_read_micros_per_million_tokens,
    cache_write_micros_per_million_tokens,
    reasoning_micros_per_million_tokens,
    estimated_input_tokens,
    max_input_tokens,
    max_output_tokens,
    max_output_characters,
    timeout_ms,
    reserved_cost_micros,
    reservation_token,
    lease_expires_at,
    accounting_day,
    accounting_month
  )
  values (
    v_subject_id,
    p_idempotency_key,
    p_request_fingerprint,
    p_fingerprint_key_version,
    p_operation_type,
    p_operation_version,
    p_model_policy_id,
    p_model_policy_version,
    p_provider_id,
    p_model_id,
    p_mode,
    v_price.id,
    v_price.price_version,
    v_price.pricing_tier,
    v_price.input_micros_per_million_tokens,
    v_price.output_micros_per_million_tokens,
    v_price.cache_read_micros_per_million_tokens,
    v_price.cache_write_micros_per_million_tokens,
    v_price.reasoning_micros_per_million_tokens,
    p_estimated_input_tokens,
    p_max_input_tokens,
    p_max_output_tokens,
    p_max_output_characters,
    p_timeout_ms,
    v_reserved_cost,
    v_reservation_token,
    v_lease_expires_at,
    v_accounting_day,
    v_accounting_month
  )
  returning id into v_operation_id;

  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_accounting_day,
    v_reserved_cost, 0, 1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_accounting_month,
    v_reserved_cost, 0, 1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'day', v_accounting_day,
    v_reserved_cost, 0, 1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'month', v_accounting_month,
    v_reserved_cost, 0, 1, 0
  );

  insert into public.ai_operation_events (
    operation_id, subject_id, event_type, state_from, state_to,
    amount_micros, reason_code, accounting_day, accounting_month
  )
  values (
    v_operation_id, v_subject_id, 'reserved', null, 'reserved',
    v_reserved_cost, null, v_accounting_day, v_accounting_month
  );

  return query
    select
      v_operation_id,
      v_reservation_token,
      'reserved'::text,
      v_reserved_cost,
      v_lease_expires_at;
end;
$$;

create or replace function public.dawai_ai_begin_operation(
  p_actor_id uuid,
  p_operation_id uuid,
  p_reservation_token uuid
)
returns table (
  operation_id uuid,
  execution_token uuid,
  lease_expires_at timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_operation public.ai_operations%rowtype;
  v_limits public.ai_usage_limits%rowtype;
  v_entitlement public.ai_entitlements%rowtype;
  v_global_in_flight integer;
  v_subject_in_flight integer;
  v_execution_token uuid := gen_random_uuid();
  v_lease_expires_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));
  perform public.dawai_ai_assert_subject_admissible(v_subject_id);

  select * into v_operation
  from public.ai_operations
  where id = p_operation_id
  for update;

  if not found or v_operation.subject_id <> v_subject_id then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  if v_operation.reservation_token <> p_reservation_token then
    raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
  end if;

  if v_operation.state = 'running' then
    raise exception using errcode = 'P0001', message = 'ai_execution_in_progress';
  end if;

  if v_operation.state <> 'reserved' then
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  if v_operation.lease_expires_at <= now() then
    raise exception using errcode = 'P0001', message = 'ai_reservation_expired';
  end if;

  select * into v_limits from public.ai_usage_limits where id = true;

  select entitlement.*
  into v_entitlement
  from public.ai_subject_entitlements as assignment
  join public.ai_entitlements as entitlement
    on entitlement.id = assignment.entitlement_id
  where assignment.subject_id = v_subject_id
    and entitlement.enabled
    and assignment.starts_at <= now()
    and (assignment.ends_at is null or assignment.ends_at > now())
  order by assignment.starts_at desc
  limit 1;

  perform public.dawai_ai_ensure_in_flight(
    'global', '00000000-0000-0000-0000-000000000000'::uuid
  );
  perform public.dawai_ai_ensure_in_flight('subject', v_subject_id);

  select in_flight into v_global_in_flight
  from public.ai_in_flight_counters
  where scope = 'global' and subject_id = '00000000-0000-0000-0000-000000000000'::uuid;

  select in_flight into v_subject_in_flight
  from public.ai_in_flight_counters
  where scope = 'subject' and subject_id = v_subject_id;

  if v_global_in_flight >= v_limits.global_in_flight_limit
    or v_subject_in_flight >= v_entitlement.in_flight_limit
  then
    raise exception using errcode = 'P0001', message = 'ai_concurrency_limit';
  end if;

  perform public.dawai_ai_adjust_in_flight(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 1
  );
  perform public.dawai_ai_adjust_in_flight('subject', v_subject_id, 1);

  v_lease_expires_at := now() + make_interval(secs => v_limits.execution_lease_seconds);

  update public.ai_operations
  set
    state = 'running',
    execution_token = v_execution_token,
    attempt_count = attempt_count + 1,
    lease_expires_at = v_lease_expires_at,
    started_at = now(),
    last_error_code = null
  where id = v_operation.id;

  perform public.dawai_ai_record_event(
    v_operation, 'begun', 'reserved', 'running', null, null
  );

  return query select v_operation.id, v_execution_token, v_lease_expires_at;
end;
$$;

create or replace function public.dawai_ai_settle_operation(
  p_actor_id uuid,
  p_operation_id uuid,
  p_execution_token uuid,
  p_outcome text,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_total_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_reasoning_tokens bigint,
  p_finish_reason text,
  p_provider_id text,
  p_model_id text,
  p_generation_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_operation public.ai_operations%rowtype;
  v_actual_cost bigint;
  v_overage bigint;
  v_fingerprint text;
  v_new_state text := 'settled';
begin
  if p_outcome is null or p_outcome not in ('completed', 'cancelled', 'failed') then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  if p_input_tokens is null or p_input_tokens < 0
    or p_output_tokens is null or p_output_tokens < 0
    or (p_total_tokens is not null and p_total_tokens < 0)
    or (p_cache_read_tokens is not null and p_cache_read_tokens < 0)
    or (p_cache_write_tokens is not null and p_cache_write_tokens < 0)
    or (p_reasoning_tokens is not null and p_reasoning_tokens < 0)
  then
    raise exception using errcode = 'P0001', message = 'ai_usage_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));

  select * into v_operation
  from public.ai_operations
  where id = p_operation_id
  for update;

  if not found or v_operation.subject_id <> v_subject_id then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  if v_operation.execution_token is null
    or v_operation.execution_token <> p_execution_token
  then
    raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
  end if;

  v_actual_cost := public.dawai_ai_compute_usage_cost(
    p_input_tokens,
    p_output_tokens,
    p_cache_read_tokens,
    p_cache_write_tokens,
    p_reasoning_tokens,
    v_operation.input_micros_per_million_tokens,
    v_operation.output_micros_per_million_tokens,
    v_operation.cache_read_micros_per_million_tokens,
    v_operation.cache_write_micros_per_million_tokens,
    v_operation.reasoning_micros_per_million_tokens
  );

  v_fingerprint := public.dawai_ai_settlement_fingerprint(
    p_outcome,
    p_input_tokens,
    p_output_tokens,
    p_total_tokens,
    p_cache_read_tokens,
    p_cache_write_tokens,
    p_reasoning_tokens,
    p_finish_reason,
    p_provider_id,
    p_model_id,
    p_generation_id,
    v_actual_cost
  );

  if v_operation.state = 'settled' then
    if v_operation.settlement_fingerprint = v_fingerprint then
      return;
    end if;
    raise exception using errcode = 'P0001', message = 'ai_settlement_conflict';
  end if;

  if v_operation.state not in ('running', 'uncertain') then
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  if v_operation.state = 'running' then
    perform public.dawai_ai_adjust_in_flight(
      'global', '00000000-0000-0000-0000-000000000000'::uuid, -1
    );
    perform public.dawai_ai_adjust_in_flight('subject', v_subject_id, -1);
  end if;

  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );

  v_overage := greatest(v_actual_cost - v_operation.reserved_cost_micros, 0);

  update public.ai_operations
  set
    state = v_new_state,
    settlement_outcome = p_outcome,
    settlement_fingerprint = v_fingerprint,
    actual_input_tokens = p_input_tokens,
    actual_output_tokens = p_output_tokens,
    actual_total_tokens = p_total_tokens,
    actual_cache_read_tokens = p_cache_read_tokens,
    actual_cache_write_tokens = p_cache_write_tokens,
    actual_reasoning_tokens = p_reasoning_tokens,
    actual_cost_micros = v_actual_cost,
    cost_source = 'computed',
    finish_reason = p_finish_reason,
    gateway_generation_id = coalesce(p_generation_id, gateway_generation_id),
    overage_cost_micros = v_overage,
    review_required = v_overage > 0,
    settled_at = now(),
    last_error_code = null
  where id = v_operation.id;

  update public.ai_reconciliation_cases
  set
    state = 'resolved',
    evidence_source = case
      when p_generation_id is not null then 'gateway_generation'
      else 'manual_review'
    end,
    resolved_at = now(),
    review_required = v_overage > 0
  where operation_id = v_operation.id
    and state = 'open';

  perform public.dawai_ai_record_event(
    v_operation,
    'settled',
    v_operation.state,
    v_new_state,
    v_actual_cost,
    p_outcome
  );

  if v_overage > 0 then
    perform public.dawai_ai_record_event(
      v_operation,
      'overage',
      v_new_state,
      v_new_state,
      v_overage,
      'actual_cost_exceeded_reservation'
    );
  end if;
end;
$$;

create or replace function public.dawai_ai_release_operation(
  p_actor_id uuid,
  p_operation_id uuid,
  p_reservation_token uuid,
  p_execution_token uuid,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_operation public.ai_operations%rowtype;
  v_new_state text;
begin
  if p_reason is null
    or p_reason not in ('before_begin', 'definitive_no_charge', 'cancelled_before_provider')
  then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));

  select * into v_operation
  from public.ai_operations
  where id = p_operation_id
  for update;

  if not found or v_operation.subject_id <> v_subject_id then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  if v_operation.state in ('released', 'cancelled') then
    return;
  end if;

  if v_operation.state in ('settled', 'uncertain', 'written_off') then
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  if v_operation.state = 'running' then
    if p_execution_token is null or v_operation.execution_token <> p_execution_token then
      raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
    end if;
  elsif v_operation.state = 'reserved' then
    if p_reservation_token is null or v_operation.reservation_token <> p_reservation_token then
      raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
    end if;
  else
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  if v_operation.state = 'running' then
    perform public.dawai_ai_adjust_in_flight(
      'global', '00000000-0000-0000-0000-000000000000'::uuid, -1
    );
    perform public.dawai_ai_adjust_in_flight('subject', v_subject_id, -1);
  end if;

  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, 0, -1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, 0, -1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, 0, -1, 0
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, 0, -1, 0
  );

  v_new_state := case
    when p_reason = 'cancelled_before_provider' then 'cancelled'
    else 'released'
  end;

  update public.ai_operations
  set
    state = v_new_state,
    last_error_code = p_reason,
    lease_expires_at = now()
  where id = v_operation.id;

  perform public.dawai_ai_record_event(
    v_operation,
    case when v_new_state = 'cancelled' then 'cancelled' else 'released' end,
    v_operation.state,
    v_new_state,
    0,
    p_reason
  );
end;
$$;

create or replace function public.dawai_ai_mark_uncertain(
  p_actor_id uuid,
  p_operation_id uuid,
  p_execution_token uuid,
  p_reservation_token uuid,
  p_reason_code text,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_total_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_reasoning_tokens bigint,
  p_generation_id text,
  p_provider_id text,
  p_model_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_operation public.ai_operations%rowtype;
  v_limits public.ai_usage_limits%rowtype;
  v_reason text := coalesce(nullif(btrim(p_reason_code), ''), 'unknown');
begin
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));

  select * into v_operation
  from public.ai_operations
  where id = p_operation_id
  for update;

  if not found or v_operation.subject_id <> v_subject_id then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  if v_operation.state = 'uncertain' then
    return;
  end if;

  if v_operation.state in ('settled', 'released', 'cancelled', 'written_off') then
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  if p_execution_token is not null and v_operation.execution_token is distinct from p_execution_token then
    raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
  end if;

  if p_reservation_token is not null and v_operation.reservation_token <> p_reservation_token then
    raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
  end if;

  if p_execution_token is null and p_reservation_token is null then
    raise exception using errcode = 'P0001', message = 'ai_execution_fence_conflict';
  end if;

  if v_operation.state = 'running' then
    perform public.dawai_ai_adjust_in_flight(
      'global', '00000000-0000-0000-0000-000000000000'::uuid, -1
    );
    perform public.dawai_ai_adjust_in_flight('subject', v_subject_id, -1);
  end if;

  select * into v_limits from public.ai_usage_limits where id = true;

  update public.ai_operations
  set
    state = 'uncertain',
    reported_input_tokens = p_input_tokens,
    reported_output_tokens = p_output_tokens,
    reported_total_tokens = p_total_tokens,
    reported_cache_read_tokens = p_cache_read_tokens,
    reported_cache_write_tokens = p_cache_write_tokens,
    reported_reasoning_tokens = p_reasoning_tokens,
    gateway_generation_id = coalesce(p_generation_id, gateway_generation_id),
    provider_id = coalesce(p_provider_id, provider_id),
    model_id = coalesce(p_model_id, model_id),
    last_error_code = left(v_reason, 64),
    review_required = true
  where id = v_operation.id;

  insert into public.ai_reconciliation_cases (
    operation_id,
    subject_id,
    state,
    reason_code,
    grace_until,
    review_required
  )
  values (
    v_operation.id,
    v_subject_id,
    'open',
    left(v_reason, 64),
    now() + make_interval(secs => v_limits.uncertain_grace_seconds),
    true
  )
  on conflict (operation_id) do update
  set
    state = 'open',
    reason_code = excluded.reason_code,
    grace_until = greatest(public.ai_reconciliation_cases.grace_until, excluded.grace_until),
    review_required = true,
    resolved_at = null,
    updated_at = now()
  where public.ai_reconciliation_cases.state = 'open';

  perform public.dawai_ai_record_event(
    v_operation, 'uncertain', v_operation.state, 'uncertain', null, left(v_reason, 64)
  );
end;
$$;

create or replace function public.dawai_ai_reconcile_operation(
  p_operation_id uuid,
  p_evidence_source text,
  p_input_tokens bigint,
  p_output_tokens bigint,
  p_total_tokens bigint,
  p_cache_read_tokens bigint,
  p_cache_write_tokens bigint,
  p_reasoning_tokens bigint,
  p_actual_cost_micros bigint,
  p_finish_reason text,
  p_generation_id text,
  p_provider_id text,
  p_model_id text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_operation public.ai_operations%rowtype;
  v_actual_cost bigint;
  v_overage bigint;
  v_fingerprint text;
  v_subject_id uuid;
begin
  if p_evidence_source is null
    or p_evidence_source not in ('gateway_generation', 'manual_review')
  then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));

  select * into v_operation from public.ai_operations where id = p_operation_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'ai_operation_not_found';
  end if;

  v_subject_id := v_operation.subject_id;
  perform pg_advisory_xact_lock(
    hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0)
  );

  select * into v_operation
  from public.ai_operations
  where id = p_operation_id
  for update;

  if p_input_tokens is null or p_input_tokens < 0
    or p_output_tokens is null or p_output_tokens < 0
    or (p_total_tokens is not null and p_total_tokens < 0)
    or (p_cache_read_tokens is not null and p_cache_read_tokens < 0)
    or (p_cache_write_tokens is not null and p_cache_write_tokens < 0)
    or (p_reasoning_tokens is not null and p_reasoning_tokens < 0)
    or (p_actual_cost_micros is not null and p_actual_cost_micros < 0)
  then
    raise exception using errcode = 'P0001', message = 'ai_usage_invalid';
  end if;

  v_actual_cost := public.dawai_ai_compute_usage_cost(
    p_input_tokens,
    p_output_tokens,
    p_cache_read_tokens,
    p_cache_write_tokens,
    p_reasoning_tokens,
    v_operation.input_micros_per_million_tokens,
    v_operation.output_micros_per_million_tokens,
    v_operation.cache_read_micros_per_million_tokens,
    v_operation.cache_write_micros_per_million_tokens,
    v_operation.reasoning_micros_per_million_tokens
  );

  if p_actual_cost_micros is not null and p_actual_cost_micros <> v_actual_cost then
    raise exception using errcode = 'P0001', message = 'ai_settlement_conflict';
  end if;

  v_fingerprint := public.dawai_ai_settlement_fingerprint(
    'completed',
    p_input_tokens,
    p_output_tokens,
    p_total_tokens,
    p_cache_read_tokens,
    p_cache_write_tokens,
    p_reasoning_tokens,
    p_finish_reason,
    p_provider_id,
    p_model_id,
    p_generation_id,
    v_actual_cost
  );

  if v_operation.state = 'settled' then
    if v_operation.settlement_fingerprint = v_fingerprint then
      return;
    end if;
    raise exception using errcode = 'P0001', message = 'ai_settlement_conflict';
  end if;

  if v_operation.state <> 'uncertain' then
    raise exception using errcode = 'P0001', message = 'ai_operation_conflict';
  end if;

  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'day', v_operation.accounting_day,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );
  perform public.dawai_ai_adjust_counter(
    'subject', v_subject_id, 'month', v_operation.accounting_month,
    -v_operation.reserved_cost_micros, v_actual_cost, -1, 1
  );

  v_overage := greatest(v_actual_cost - v_operation.reserved_cost_micros, 0);

  update public.ai_operations
  set
    state = 'settled',
    settlement_outcome = 'completed',
    settlement_fingerprint = v_fingerprint,
    actual_input_tokens = p_input_tokens,
    actual_output_tokens = p_output_tokens,
    actual_total_tokens = p_total_tokens,
    actual_cache_read_tokens = p_cache_read_tokens,
    actual_cache_write_tokens = p_cache_write_tokens,
    actual_reasoning_tokens = p_reasoning_tokens,
    actual_cost_micros = v_actual_cost,
    cost_source = p_evidence_source,
    finish_reason = p_finish_reason,
    gateway_generation_id = coalesce(p_generation_id, gateway_generation_id),
    provider_id = coalesce(p_provider_id, provider_id),
    model_id = coalesce(p_model_id, model_id),
    overage_cost_micros = v_overage,
    review_required = v_overage > 0,
    settled_at = now(),
    last_error_code = null
  where id = v_operation.id;

  update public.ai_reconciliation_cases
  set
    state = 'resolved',
    evidence_source = p_evidence_source,
    resolved_at = now(),
    review_required = v_overage > 0
  where operation_id = v_operation.id
    and state = 'open';

  perform public.dawai_ai_record_event(
    v_operation, 'reconciled', 'uncertain', 'settled', v_actual_cost, p_evidence_source
  );

  if v_overage > 0 then
    perform public.dawai_ai_record_event(
      v_operation,
      'overage',
      'settled',
      'settled',
      v_overage,
      'actual_cost_exceeded_reservation'
    );
  end if;
end;
$$;

create or replace function public.dawai_ai_expire_stale_operations(
  p_limit integer default 100
)
returns table (released_count integer, uncertain_count integer)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limits public.ai_usage_limits%rowtype;
  v_limit integer;
  v_operation public.ai_operations%rowtype;
  v_released integer := 0;
  v_uncertain integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 1000 then
    raise exception using errcode = 'P0001', message = 'ai_invalid_request';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('dawai:ai:governance:global', 0)
  );

  select * into v_limits from public.ai_usage_limits where id = true;
  v_limit := least(p_limit, coalesce(v_limits.maintenance_batch_limit, p_limit));

  for v_operation in
    select *
    from public.ai_operations
    where state in ('reserved', 'running')
      and lease_expires_at <= now()
    order by lease_expires_at
    limit v_limit
    for update skip locked
  loop
    if v_operation.state = 'reserved' then
      perform public.dawai_ai_adjust_counter(
        'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_operation.accounting_day,
        -v_operation.reserved_cost_micros, 0, -1, 0
      );
      perform public.dawai_ai_adjust_counter(
        'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_operation.accounting_month,
        -v_operation.reserved_cost_micros, 0, -1, 0
      );
      perform public.dawai_ai_adjust_counter(
        'subject', v_operation.subject_id, 'day', v_operation.accounting_day,
        -v_operation.reserved_cost_micros, 0, -1, 0
      );
      perform public.dawai_ai_adjust_counter(
        'subject', v_operation.subject_id, 'month', v_operation.accounting_month,
        -v_operation.reserved_cost_micros, 0, -1, 0
      );

      update public.ai_operations
      set state = 'released', last_error_code = 'reservation_expired', lease_expires_at = now()
      where id = v_operation.id;

      perform public.dawai_ai_record_event(
        v_operation,
        'maintenance_released',
        'reserved',
        'released',
        0,
        'reservation_expired'
      );
      v_released := v_released + 1;
    else
      perform public.dawai_ai_adjust_in_flight(
        'global', '00000000-0000-0000-0000-000000000000'::uuid, -1
      );
      perform public.dawai_ai_adjust_in_flight('subject', v_operation.subject_id, -1);

      update public.ai_operations
      set state = 'uncertain', review_required = true, last_error_code = 'lease_expired'
      where id = v_operation.id;

      insert into public.ai_reconciliation_cases (
        operation_id, subject_id, state, reason_code, grace_until, review_required
      )
      values (
        v_operation.id,
        v_operation.subject_id,
        'open',
        'lease_expired',
        now() + make_interval(secs => v_limits.uncertain_grace_seconds),
        true
      )
      on conflict (operation_id) do update
      set
        state = 'open',
        reason_code = excluded.reason_code,
        grace_until = greatest(public.ai_reconciliation_cases.grace_until, excluded.grace_until),
        review_required = true,
        resolved_at = null,
        updated_at = now()
      where public.ai_reconciliation_cases.state = 'open';

      perform public.dawai_ai_record_event(
        v_operation,
        'maintenance_uncertain',
        'running',
        'uncertain',
        null,
        'lease_expired'
      );
      v_uncertain := v_uncertain + 1;
    end if;
  end loop;

  return query select v_released, v_uncertain;
end;
$$;

create or replace function public.dawai_ai_get_usage_summary()
returns table (
  daily_used_micros bigint,
  daily_limit_micros bigint,
  daily_reserved_operations integer,
  daily_settled_operations integer,
  daily_operation_limit integer,
  monthly_used_micros bigint,
  monthly_limit_micros bigint,
  monthly_reserved_operations integer,
  monthly_settled_operations integer,
  monthly_operation_limit integer,
  in_flight integer,
  uncertain_operations integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor_id uuid := auth.uid();
  v_subject_id uuid;
  v_entitlement public.ai_entitlements%rowtype;
  v_day date := (now() at time zone 'utc')::date;
  v_month date := date_trunc('month', now() at time zone 'utc')::date;
  v_day_counter public.ai_usage_counters%rowtype;
  v_month_counter public.ai_usage_counters%rowtype;
  v_in_flight integer := 0;
begin
  if v_actor_id is null then
    raise exception using errcode = '28000', message = 'invalid_actor';
  end if;

  select id into v_subject_id
  from public.ai_accounting_subjects
  where actor_id = v_actor_id;

  if not found then
    return;
  end if;

  select entitlement.*
  into v_entitlement
  from public.ai_subject_entitlements as assignment
  join public.ai_entitlements as entitlement
    on entitlement.id = assignment.entitlement_id
  where assignment.subject_id = v_subject_id
    and entitlement.enabled
    and assignment.starts_at <= now()
    and (assignment.ends_at is null or assignment.ends_at > now())
  order by assignment.starts_at desc
  limit 1;

  select * into v_day_counter
  from public.ai_usage_counters
  where scope = 'subject'
    and subject_id = v_subject_id
    and period_kind = 'day'
    and period_start = v_day;

  select * into v_month_counter
  from public.ai_usage_counters
  where scope = 'subject'
    and subject_id = v_subject_id
    and period_kind = 'month'
    and period_start = v_month;

  select coalesce(counters.in_flight, 0) into v_in_flight
  from public.ai_in_flight_counters as counters
  where counters.scope = 'subject' and counters.subject_id = v_subject_id;

  return query
    select
      coalesce(v_day_counter.settled_cost_micros + v_day_counter.reserved_cost_micros, 0),
      coalesce(v_entitlement.daily_cost_limit_micros, 0),
      coalesce(v_day_counter.reserved_operation_count, 0),
      coalesce(v_day_counter.settled_operation_count, 0),
      coalesce(v_entitlement.daily_operation_limit, 0),
      coalesce(v_month_counter.settled_cost_micros + v_month_counter.reserved_cost_micros, 0),
      coalesce(v_entitlement.monthly_cost_limit_micros, 0),
      coalesce(v_month_counter.reserved_operation_count, 0),
      coalesce(v_month_counter.settled_operation_count, 0),
      coalesce(v_entitlement.monthly_operation_limit, 0),
      coalesce(v_in_flight, 0),
      (
        select count(*)::integer
        from public.ai_operations
        where subject_id = v_subject_id
          and state = 'uncertain'
      );
end;
$$;

-- Function privileges: helpers are never callable by API roles, mutations are
-- service-role only, and the owner summary is the only authenticated endpoint.
revoke all on function public.dawai_ai_assert_actor(uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_assert_subject_admissible(uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_lock_governance(uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_ceil_cost(bigint, bigint) from public, anon, authenticated;
revoke all on function public.dawai_ai_ensure_counter(text, uuid, text, date) from public, anon, authenticated;
revoke all on function public.dawai_ai_adjust_counter(text, uuid, text, date, bigint, bigint, integer, integer) from public, anon, authenticated;
revoke all on function public.dawai_ai_ensure_in_flight(text, uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_adjust_in_flight(text, uuid, integer) from public, anon, authenticated;
revoke all on function public.dawai_ai_record_event(public.ai_operations, text, text, text, bigint, text) from public, anon, authenticated;
revoke all on function public.dawai_ai_settlement_fingerprint(text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text, bigint) from public, anon, authenticated;
revoke all on function public.dawai_ai_compute_usage_cost(bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint) from public, anon, authenticated;

revoke all on function public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint) from public, anon, authenticated;
revoke all on function public.dawai_ai_begin_operation(uuid, uuid, uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_settle_operation(uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public.dawai_ai_release_operation(uuid, uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.dawai_ai_mark_uncertain(uuid, uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text) from public, anon, authenticated;
revoke all on function public.dawai_ai_reconcile_operation(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) from public, anon, authenticated;
revoke all on function public.dawai_ai_expire_stale_operations(integer) from public, anon, authenticated;
revoke all on function public.dawai_ai_get_usage_summary() from public, anon, authenticated;


create or replace function public.dawai_ai_prepare_subject_for_deletion(
  p_actor_id uuid
)
returns table (
  subject_id uuid,
  blocked boolean,
  reserved_operations integer,
  running_operations integer,
  uncertain_operations integer,
  released_reservations integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_operation public.ai_operations%rowtype;
  v_reserved integer := 0;
  v_running integer := 0;
  v_uncertain integer := 0;
  v_released integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));

  update public.ai_accounting_subjects
  set operations_blocked_at = coalesce(operations_blocked_at, now())
  where id = v_subject_id;

  for v_operation in
    select op.*
    from public.ai_operations as op
    where op.subject_id = v_subject_id
      and op.state = 'reserved'
    order by op.created_at
    for update
  loop
    -- Never-begun reservations can be released only when execution is fenced.
    -- A reserved row has no execution token; begin requires the reservation
    -- token and reserved state, so marking released here prevents later begin.
    perform public.dawai_ai_adjust_counter(
      'global', '00000000-0000-0000-0000-000000000000'::uuid, 'day', v_operation.accounting_day,
      -v_operation.reserved_cost_micros, 0, -1, 0
    );
    perform public.dawai_ai_adjust_counter(
      'global', '00000000-0000-0000-0000-000000000000'::uuid, 'month', v_operation.accounting_month,
      -v_operation.reserved_cost_micros, 0, -1, 0
    );
    perform public.dawai_ai_adjust_counter(
      'subject', v_subject_id, 'day', v_operation.accounting_day,
      -v_operation.reserved_cost_micros, 0, -1, 0
    );
    perform public.dawai_ai_adjust_counter(
      'subject', v_subject_id, 'month', v_operation.accounting_month,
      -v_operation.reserved_cost_micros, 0, -1, 0
    );

    update public.ai_operations
    set state = 'released',
        last_error_code = 'account_deletion_prepare',
        lease_expires_at = now()
    where id = v_operation.id;

    perform public.dawai_ai_record_event(
      v_operation, 'released', 'reserved', 'released', 0, 'account_deletion_prepare'
    );
    v_released := v_released + 1;
  end loop;

  select
    count(*) filter (where op.state = 'reserved')::integer,
    count(*) filter (where op.state = 'running')::integer,
    count(*) filter (where op.state = 'uncertain')::integer
  into v_reserved, v_running, v_uncertain
  from public.ai_operations as op
  where op.subject_id = v_subject_id;

  return query select v_subject_id, true, v_reserved, v_running, v_uncertain, v_released;
end;
$$;

create or replace function public.dawai_ai_finalize_subject_deidentification(
  p_actor_id uuid
)
returns table (
  subject_id uuid,
  deidentified boolean,
  retained_operation_count integer
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_subject_id uuid;
  v_blocked_at timestamptz;
  v_reserved integer := 0;
  v_running integer := 0;
  v_uncertain integer := 0;
  v_retained integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:global', 0));
  v_subject_id := public.dawai_ai_assert_actor(p_actor_id);
  perform pg_advisory_xact_lock(hashtextextended('dawai:ai:governance:subject:' || v_subject_id::text, 0));

  select operations_blocked_at
  into v_blocked_at
  from public.ai_accounting_subjects
  where id = v_subject_id
  for update;

  if v_blocked_at is null then
    raise exception using errcode = 'P0001', message = 'ai_subject_not_prepared';
  end if;

  select
    count(*) filter (where op.state = 'reserved')::integer,
    count(*) filter (where op.state = 'running')::integer,
    count(*) filter (where op.state = 'uncertain')::integer,
    count(*)::integer
  into v_reserved, v_running, v_uncertain, v_retained
  from public.ai_operations as op
  where op.subject_id = v_subject_id;

  if v_reserved > 0 or v_running > 0 or v_uncertain > 0 then
    raise exception using errcode = 'P0001', message = 'ai_subject_has_active_operations';
  end if;

  -- Keep actor_id linked while the auth user still exists to prevent a fresh
  -- accounting subject bypass. The future account-deletion flow must delete the
  -- auth user (which nulls actor_id via FK) only after this check passes.
  update public.ai_accounting_subjects
  set deidentified_at = coalesce(deidentified_at, now())
  where id = v_subject_id;

  return query select v_subject_id, true, v_retained;
end;
$$;
revoke all on function public.dawai_ai_prepare_subject_for_deletion(uuid) from public, anon, authenticated;
revoke all on function public.dawai_ai_finalize_subject_deidentification(uuid) from public, anon, authenticated;

grant execute on function public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint) to service_role;
grant execute on function public.dawai_ai_begin_operation(uuid, uuid, uuid) to service_role;
grant execute on function public.dawai_ai_settle_operation(uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) to service_role;
grant execute on function public.dawai_ai_release_operation(uuid, uuid, uuid, uuid, text) to service_role;
grant execute on function public.dawai_ai_mark_uncertain(uuid, uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text) to service_role;
grant execute on function public.dawai_ai_reconcile_operation(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) to service_role;
grant execute on function public.dawai_ai_expire_stale_operations(integer) to service_role;
grant execute on function public.dawai_ai_prepare_subject_for_deletion(uuid) to service_role;
grant execute on function public.dawai_ai_finalize_subject_deidentification(uuid) to service_role;
grant execute on function public.dawai_ai_get_usage_summary() to authenticated;

comment on function public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint) is
  'Service-only atomic reservation: locks governance, validates entitlement/price/limits, writes counters, operation, and event.';
comment on function public.dawai_ai_begin_operation(uuid, uuid, uuid) is
  'Service-only fenced begin: validates reservation lease and issues one execution token while incrementing in-flight counters.';
comment on function public.dawai_ai_settle_operation(uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) is
  'Service-only idempotent settlement from pinned rates. Missing required usage is rejected; overages are recorded, not discarded.';
comment on function public.dawai_ai_release_operation(uuid, uuid, uuid, uuid, text) is
  'Service-only release for proven no-generation outcomes. Uncertain operations cannot be released.';
comment on function public.dawai_ai_mark_uncertain(uuid, uuid, uuid, uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text) is
  'Service-only uncertain transition. Keeps the reservation and opens a reconciliation case.';
comment on function public.dawai_ai_reconcile_operation(uuid, text, bigint, bigint, bigint, bigint, bigint, bigint, bigint, text, text, text, text) is
  'Service-only evidence-based reconciliation. No write-off path exists in Phase C.';
comment on function public.dawai_ai_expire_stale_operations(integer) is
  'Bounded maintenance: releases never-begun expired reservations and marks expired running operations uncertain. Safe for a future scheduler.';
comment on function public.dawai_ai_get_usage_summary() is
  'Authenticated owner summary. Derives identity from auth.uid(); exposes no generation IDs, fingerprints, tokens, or provider payloads.';
