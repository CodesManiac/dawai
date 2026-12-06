begin;

set search_path = public, extensions;
-- pgtap preloaded in disposable harness; Supabase CLI also supports extension creation.
create extension if not exists pgtap with schema extensions;

select plan(138);

-- Disposable identities.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values
  ('a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ai-a@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
  ('b2b2b2b2-bbbb-4bbb-8bbb-bbbbbbbbbbbb', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ai-b@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now()),
  ('c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'ai-c@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now());

create function public.ai_test_sqlstate(statement text)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
begin
  execute statement;
  return '00000';
exception when others then
  return SQLSTATE;
end;
$$;

grant execute on function public.ai_test_sqlstate(text) to anon, authenticated, service_role;

-- Synthetic config (disabled-by-default in migration; tests enable explicitly).
update public.ai_usage_limits
set
  enabled = true,
  global_daily_cost_limit_micros = 100000,
  global_monthly_cost_limit_micros = 500000,
  global_daily_operation_limit = 100,
  global_monthly_operation_limit = 1000,
  global_in_flight_limit = 10,
  reservation_lease_seconds = 900,
  execution_lease_seconds = 300,
  uncertain_grace_seconds = 3600,
  maintenance_batch_limit = 50
where id = true;

insert into public.ai_entitlements (
  id, tier, enabled,
  daily_cost_limit_micros, monthly_cost_limit_micros,
  daily_operation_limit, monthly_operation_limit,
  in_flight_limit, per_operation_cost_limit_micros
)
values
  ('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'free_synthetic', true, 20000, 100000, 10, 100, 2, 10000),
  ('22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'premium_synthetic', true, 50000, 200000, 20, 200, 5, 20000)
;

-- Subjects for users A/B/C.
insert into public.ai_accounting_subjects (id, actor_id)
values
  ('10000000-0000-4000-8000-0000000000a1', 'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('20000000-0000-4000-8000-0000000000b2', 'b2b2b2b2-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
  ('30000000-0000-4000-8000-0000000000c3', 'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc');

insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values
  ('10000000-0000-4000-8000-0000000000a1', '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('20000000-0000-4000-8000-0000000000b2', '22222222-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
  ('30000000-0000-4000-8000-0000000000c3', '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

insert into public.ai_model_prices (
  id, provider_id, model_id, pricing_tier, price_version,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  effective_from
)
values
  ('33333333-3333-4333-8333-333333333333', 'fake-provider', 'fake/model', 'standard', '1.0.0',
   1000000, 2000000, 0, 0, 0, now() - interval '1 day');

-- RLS/privileges ----------------------------------------------------------

select ok(
  (select relrowsecurity from pg_class where oid = 'public.ai_usage_limits'::regclass),
  'ai_usage_limits has RLS enabled'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.ai_operations'::regclass),
  'ai_operations has RLS enabled'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.ai_usage_counters'::regclass),
  'ai_usage_counters has RLS enabled'
);
select ok(
  (select relrowsecurity from pg_class where oid = 'public.ai_operation_events'::regclass),
  'ai_operation_events has RLS enabled'
);

select is(
  has_table_privilege('anon', 'public.ai_operations', 'select'),
  false,
  'anon cannot select ai_operations'
);
select is(
  has_table_privilege('anon', 'public.ai_usage_counters', 'insert'),
  false,
  'anon cannot insert ai_usage_counters'
);
select is(
  has_table_privilege('authenticated', 'public.ai_operations', 'insert'),
  false,
  'authenticated cannot insert ai_operations'
);
select is(
  has_table_privilege('authenticated', 'public.ai_model_prices', 'update'),
  false,
  'authenticated cannot update ai_model_prices'
);
select is(
  has_table_privilege('authenticated', 'public.ai_usage_limits', 'update'),
  false,
  'authenticated cannot update ai_usage_limits'
);
select is(
  has_table_privilege('service_role', 'public.ai_operations', 'select'),
  false,
  'service_role has no direct table grants on ai_operations'
);

-- RPC execute privileges
select is(
  has_function_privilege('anon', 'public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint)', 'execute'),
  false,
  'anon cannot execute reserve RPC'
);
select is(
  has_function_privilege('authenticated', 'public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint)', 'execute'),
  false,
  'authenticated cannot execute reserve RPC'
);
select is(
  has_function_privilege('service_role', 'public.dawai_ai_reserve_operation(uuid, text, text, text, text, text, text, text, text, text, text, bigint, bigint, bigint, integer, integer, bigint)', 'execute'),
  true,
  'service_role can execute reserve RPC'
);
select is(
  has_function_privilege('authenticated', 'public.dawai_ai_get_usage_summary()', 'execute'),
  true,
  'authenticated can execute owner summary RPC'
);
select is(
  has_function_privilege('anon', 'public.dawai_ai_get_usage_summary()', 'execute'),
  false,
  'anon cannot execute owner summary RPC'
);

-- Direct authenticated mutation denied.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true);

select is(
  public.ai_test_sqlstate($sql$
    insert into public.ai_operations (
      subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
      operation_type, operation_version, model_policy_id, model_policy_version,
      provider_id, model_id, mode, price_id, price_version, pricing_tier,
      input_micros_per_million_tokens, output_micros_per_million_tokens,
      cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
      reasoning_micros_per_million_tokens,
      estimated_input_tokens, max_input_tokens, max_output_tokens,
      max_output_characters, timeout_ms, reserved_cost_micros,
      lease_expires_at, accounting_day, accounting_month
    ) values (
      '10000000-0000-4000-8000-0000000000a1', 'x', repeat('a',64), 'v1',
      't','1.0.0','p','1.0.0','fake-provider','fake/model','text',
      '33333333-3333-4333-8333-333333333333','1.0.0','standard',
      1,1,0,0,0,1,10,10,100,1000,1,now(),current_date,date_trunc('month',now())::date
    )
  $sql$),
  '42501',
  'authenticated direct insert into ai_operations is denied'
);

select is(
  public.ai_test_sqlstate($sql$
    update public.ai_usage_limits set enabled = false where id = true
  $sql$),
  '42501',
  'authenticated direct update to ai_usage_limits is denied'
);

reset role;

-- Reserve / idempotency / limits ------------------------------------------

-- RPC behavior (run as postgres owner; execute privileges asserted above).
select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-1',
      repeat('a', 64),
      'v1',
      'lesson.generate',
      '1.0.0',
      'lesson.generate',
      '1.0.0',
      'fake-provider',
      'fake/model',
      'text',
      100,
      100,
      100,
      200,
      5000,
      10000
    )
  $sql$,
  'service role can reserve a synthetic operation'
);

select is(
  (select state from public.ai_operations where idempotency_key = 'idem-1'),
  'reserved',
  'reservation creates a reserved operation'
);

select is(
  (select reserved_cost_micros from public.ai_operations where idempotency_key = 'idem-1'),
  300::bigint,
  'reservation cost is computed from pinned price (100*1 + 100*2 = 300 micros)'
);

select is(
  (select count(*)::int from public.ai_operation_events where operation_id = (select id from public.ai_operations where idempotency_key='idem-1') and event_type='reserved'),
  1,
  'reservation writes one append-only event'
);

select is(
  (select reserved_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  300::bigint,
  'subject daily counter reflects reserved cost'
);

select is(
  (select reserved_operation_count from public.ai_usage_counters where scope='global' and subject_id='00000000-0000-0000-0000-000000000000' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  1,
  'global daily counter reflects reserved operation'
);

-- Idempotent repeat
select is(
  (
    select count(*)::int
    from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-1',
      repeat('a', 64),
      'v1',
      'lesson.generate',
      '1.0.0',
      'lesson.generate',
      '1.0.0',
      'fake-provider',
      'fake/model',
      'text',
      100,
      100,
      100,
      200,
      5000,
      10000
    )
  ),
  1,
  'idempotent reserve returns the existing reservation'
);

select is(
  (select count(*)::int from public.ai_operations where idempotency_key = 'idem-1'),
  1,
  'idempotent reserve does not create a second operation'
);

-- Conflicting fingerprint
select throws_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-1',
      repeat('b', 64),
      'v1',
      'lesson.generate',
      '1.0.0',
      'lesson.generate',
      '1.0.0',
      'fake-provider',
      'fake/model',
      'text',
      100,
      100,
      100,
      200,
      5000,
      10000
    )
  $sql$,
  'P0001',
  'ai_idempotency_conflict',
  'same idempotency key with different fingerprint is rejected'
);

-- Per-operation cap / budget rejection
select throws_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-too-expensive',
      repeat('c', 64),
      'v1',
      'lesson.generate',
      '1.0.0',
      'lesson.generate',
      '1.0.0',
      'fake-provider',
      'fake/model',
      'text',
      100000,
      100000,
      100000,
      200,
      5000,
      10000
    )
  $sql$,
  'P0001',
  'ai_cost_limit',
  'reservation above per-operation cap is rejected'
);

-- Begin / fencing ----------------------------------------------------------

select lives_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-1')
    )
  $sql$,
  'begin issues an execution token'
);

select is(
  (select state from public.ai_operations where idempotency_key='idem-1'),
  'running',
  'begin transitions operation to running'
);

select is(
  (select in_flight from public.ai_in_flight_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1'),
  1,
  'begin increments in-flight counter'
);

select throws_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-1')
    )
  $sql$,
  'P0001',
  'ai_execution_in_progress',
  'duplicate begin is rejected'
);

select throws_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      gen_random_uuid()
    )
  $sql$,
  'P0001',
  'ai_execution_fence_conflict',
  'begin with wrong reservation token is rejected'
);

-- Settlement ---------------------------------------------------------------

select lives_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      (select execution_token from public.ai_operations where idempotency_key='idem-1'),
      'completed',
      100, 50, 150, 0, 0, 0,
      'stop',
      'fake-provider',
      'fake/model',
      'gen-1'
    )
  $sql$,
  'settlement succeeds with complete usage'
);

select is(
  (select state from public.ai_operations where idempotency_key='idem-1'),
  'settled',
  'operation is settled'
);

select is(
  (select actual_cost_micros from public.ai_operations where idempotency_key='idem-1'),
  200::bigint,
  'actual cost is computed from pinned rates (100*1 + 50*2 = 200)'
);

select is(
  (select reserved_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  0::bigint,
  'reserved counter is decremented on settlement'
);

select is(
  (select settled_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  200::bigint,
  'settled counter reflects actual cost'
);

select is(
  (select in_flight from public.ai_in_flight_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1'),
  0,
  'in-flight counter is decremented on settlement'
);

-- Settlement idempotency / conflict
select lives_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      (select execution_token from public.ai_operations where idempotency_key='idem-1'),
      'completed',
      100, 50, 150, 0, 0, 0,
      'stop',
      'fake-provider',
      'fake/model',
      'gen-1'
    )
  $sql$,
  'identical repeated settlement is idempotent'
);

select throws_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-1'),
      (select execution_token from public.ai_operations where idempotency_key='idem-1'),
      'completed',
      999, 50, 150, 0, 0, 0,
      'stop',
      'fake-provider',
      'fake/model',
      'gen-1'
    )
  $sql$,
  'P0001',
  'ai_settlement_conflict',
  'conflicting settlement evidence is rejected'
);

-- Malformed usage / missing usage -----------------------------------------

select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-bad-usage',
      repeat('d', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'reserve operation for malformed usage case'
);
select lives_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-bad-usage'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-bad-usage')
    )
  $sql$,
  'begin operation for malformed usage case'
);
select throws_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-bad-usage'),
      (select execution_token from public.ai_operations where idempotency_key='idem-bad-usage'),
      'completed',
      null, 10, 10, 0, 0, 0,
      'stop', 'fake-provider', 'fake/model', 'gen-bad'
    )
  $sql$,
  'P0001',
  'ai_usage_invalid',
  'missing required usage is rejected (never treated as zero)'
);

-- Mark uncertain and prevent release --------------------------------------

select lives_ok(
  $sql$
    select public.dawai_ai_mark_uncertain(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-bad-usage'),
      (select execution_token from public.ai_operations where idempotency_key='idem-bad-usage'),
      null,
      'provider_timeout_after_send',
      null, null, null, null, null, null,
      'gen-bad', 'fake-provider', 'fake/model'
    )
  $sql$,
  'operation can be marked uncertain'
);

select is(
  (select state from public.ai_operations where idempotency_key='idem-bad-usage'),
  'uncertain',
  'uncertain state is recorded'
);

select is(
  (select in_flight from public.ai_in_flight_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1'),
  0,
  'mark uncertain decrements in-flight'
);

select is(
  (select reserved_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  300::bigint,
  'uncertain operation keeps reservation in counters'
);

select throws_ok(
  $sql$
    select public.dawai_ai_release_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-bad-usage'),
      null,
      (select execution_token from public.ai_operations where idempotency_key='idem-bad-usage'),
      'definitive_no_charge'
    )
  $sql$,
  'P0001',
  'ai_operation_conflict',
  'uncertain operation cannot be auto-released'
);

select is(
  (select state from public.ai_reconciliation_cases where operation_id = (select id from public.ai_operations where idempotency_key='idem-bad-usage')),
  'open',
  'uncertain operation creates open reconciliation case'
);

-- Reconciliation settles uncertain operation ------------------------------

select lives_ok(
  $sql$
    select public.dawai_ai_reconcile_operation(
      (select id from public.ai_operations where idempotency_key='idem-bad-usage'),
      'gateway_generation',
      100, 10, 110, 0, 0, 0,
      null,
      'stop',
      'gen-bad',
      'fake-provider',
      'fake/model'
    )
  $sql$,
  'evidence-based reconciliation settles uncertain operation'
);

select is(
  (select state from public.ai_operations where idempotency_key='idem-bad-usage'),
  'settled',
  'reconciled operation is settled'
);

select is(
  (select actual_cost_micros from public.ai_operations where idempotency_key='idem-bad-usage'),
  120::bigint,
  'reconciled cost is computed from pinned rates'
);

select is(
  (select state from public.ai_reconciliation_cases where operation_id = (select id from public.ai_operations where idempotency_key='idem-bad-usage')),
  'resolved',
  'reconciliation case is resolved'
);

-- Expired reservation / running stale maintenance -------------------------

select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-expired-res',
      repeat('e', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'reserve operation that will expire'
);

update public.ai_operations
set lease_expires_at = now() - interval '5 minutes'
where idempotency_key = 'idem-expired-res';

select throws_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-expired-res'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-expired-res')
    )
  $sql$,
  'P0001',
  'ai_reservation_expired',
  'expired reservation cannot begin'
);

select lives_ok(
  $sql$ select * from public.dawai_ai_expire_stale_operations(50) $sql$,
  'maintenance runs'
);

select is(
  (select state from public.ai_operations where idempotency_key='idem-expired-res'),
  'released',
  'never-begun expired reservation is released by maintenance'
);

-- Running expired -> uncertain
select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-running-expired',
      repeat('f', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'reserve operation that will become stale running'
);
select lives_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-running-expired'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-running-expired')
    )
  $sql$,
  'begin stale-running case'
);
update public.ai_operations
set lease_expires_at = now() - interval '5 minutes'
where idempotency_key = 'idem-running-expired';

select lives_ok(
  $sql$ select * from public.dawai_ai_expire_stale_operations(50) $sql$,
  'maintenance marks stale running uncertain'
);
select is(
  (select state from public.ai_operations where idempotency_key='idem-running-expired'),
  'uncertain',
  'expired running operation becomes uncertain (not auto-released)'
);

-- Overage / actual > reserved ---------------------------------------------

select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc',
      'idem-overage',
      repeat('1', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'reserve overage case'
);
select lives_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc',
      (select id from public.ai_operations where idempotency_key='idem-overage'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-overage')
    )
  $sql$,
  'begin overage case'
);
select lives_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc',
      (select id from public.ai_operations where idempotency_key='idem-overage'),
      (select execution_token from public.ai_operations where idempotency_key='idem-overage'),
      'completed',
      5000, 5000, 10000, 0, 0, 0,
      'stop', 'fake-provider', 'fake/model', 'gen-over'
    )
  $sql$,
  'settlement above reservation is recorded (not discarded)'
);
select ok(
  (select actual_cost_micros > reserved_cost_micros from public.ai_operations where idempotency_key='idem-overage'),
  'actual cost exceeds reservation for overage case'
);
select is(
  (select review_required from public.ai_operations where idempotency_key='idem-overage'),
  true,
  'overage is flagged for review'
);
select ok(
  (select overage_cost_micros > 0 from public.ai_operations where idempotency_key='idem-overage'),
  'overage amount is recorded'
);

-- Price immutability -------------------------------------------------------

select throws_ok(
  $sql$
    update public.ai_model_prices
    set input_micros_per_million_tokens = 999
    where id = '33333333-3333-4333-8333-333333333333'
  $sql$,
  'P0001',
  'ai_price_immutable',
  'historical price rows cannot be edited'
);

select throws_ok(
  $sql$
    delete from public.ai_model_prices
    where id = '33333333-3333-4333-8333-333333333333'
  $sql$,
  'P0001',
  'ai_price_immutable',
  'historical price rows cannot be deleted'
);

-- Late settlement preserves original accounting period (UTC rollover) -------

-- Create a reserved operation in a past period (simulates reservation before rollover).
insert into public.ai_operations (
  id, subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
  operation_type, operation_version, model_policy_id, model_policy_version,
  provider_id, model_id, mode, price_id, price_version, pricing_tier,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  estimated_input_tokens, max_input_tokens, max_output_tokens,
  max_output_characters, timeout_ms, reserved_cost_micros, state,
  reservation_token, execution_token, attempt_count, lease_expires_at,
  accounting_day, accounting_month, created_at, started_at
) values (
  '44444444-4444-4444-8444-444444444444',
  '10000000-0000-4000-8000-0000000000a1',
  'idem-rollover',
  repeat('9', 64), 'v1',
  'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
  'fake-provider', 'fake/model', 'text',
  '33333333-3333-4333-8333-333333333333', '1.0.0', 'standard',
  1000000, 2000000, 0, 0, 0,
  100, 100, 100, 200, 5000, 300, 'running',
  '55555555-5555-4555-8555-555555555555',
  '66666666-6666-4666-8666-666666666666',
  1, now() + interval '10 minutes',
  date '2026-11-30', date '2026-11-01',
  now() - interval '2 days', now() - interval '2 days'
);

insert into public.ai_usage_counters (scope, subject_id, period_kind, period_start, reserved_cost_micros, settled_cost_micros, reserved_operation_count, settled_operation_count)
values
  ('global','00000000-0000-0000-0000-000000000000','day',date '2026-11-30',300,0,1,0),
  ('global','00000000-0000-0000-0000-000000000000','month',date '2026-11-01',300,0,1,0),
  ('subject','10000000-0000-4000-8000-0000000000a1','day',date '2026-11-30',300,0,1,0),
  ('subject','10000000-0000-4000-8000-0000000000a1','month',date '2026-11-01',300,0,1,0)
on conflict (scope, subject_id, period_kind, period_start) do update
set reserved_cost_micros = public.ai_usage_counters.reserved_cost_micros + excluded.reserved_cost_micros,
    reserved_operation_count = public.ai_usage_counters.reserved_operation_count + excluded.reserved_operation_count;

insert into public.ai_in_flight_counters (scope, subject_id, in_flight)
values
  ('global','00000000-0000-0000-0000-000000000000',0),
  ('subject','10000000-0000-4000-8000-0000000000a1',0)
on conflict (scope, subject_id) do update set in_flight = public.ai_in_flight_counters.in_flight + 1;

select lives_ok(
  $sql$
    select public.dawai_ai_settle_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      '44444444-4444-4444-8444-444444444444',
      '66666666-6666-4666-8666-666666666666',
      'completed',
      100, 50, 150, 0, 0, 0,
      'stop', 'fake-provider', 'fake/model', 'gen-rollover'
    )
  $sql$,
  'late settlement succeeds'
);

select is(
  (select reserved_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='day' and period_start=date '2026-11-30'),
  0::bigint,
  'late settlement decrements reservation from original day period'
);

select is(
  (select settled_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='10000000-0000-4000-8000-0000000000a1' and period_kind='month' and period_start=date '2026-11-01'),
  200::bigint,
  'late settlement adds actual cost to original month period'
);

-- Deletion invariant -------------------------------------------------------

-- Subject can be de-identified while financial records remain.
update public.ai_accounting_subjects
set actor_id = null, deidentified_at = now()
where id = '20000000-0000-4000-8000-0000000000b2';

select is(
  (select actor_id is null from public.ai_accounting_subjects where id = '20000000-0000-4000-8000-0000000000b2'),
  true,
  'accounting subject can be de-identified (actor link nulled)'
);

insert into public.ai_operations (
  id, subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
  operation_type, operation_version, model_policy_id, model_policy_version,
  provider_id, model_id, mode, price_id, price_version, pricing_tier,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  estimated_input_tokens, max_input_tokens, max_output_tokens,
  max_output_characters, timeout_ms, reserved_cost_micros, state,
  reservation_token, lease_expires_at, accounting_day, accounting_month
) values (
  '77777777-7777-4777-8777-777777777777',
  '20000000-0000-4000-8000-0000000000b2',
  'deidentified-op', repeat('2',64), 'v1',
  'lesson.generate','1.0.0','lesson.generate','1.0.0',
  'fake-provider','fake/model','text',
  '33333333-3333-4333-8333-333333333333','1.0.0','standard',
  1000000,2000000,0,0,0,100,100,100,200,5000,300,'reserved',
  '88888888-8888-4888-8888-888888888888', now() + interval '10 minutes',
  (now() at time zone 'utc')::date, date_trunc('month', now() at time zone 'utc')::date
);

select is(
  (select subject_id from public.ai_operations where id='77777777-7777-4777-8777-777777777777'),
  '20000000-0000-4000-8000-0000000000b2'::uuid,
  'financial operation remains valid after subject de-identification'
);

-- Counter consistency: no negative balances -------------------------------

select is(
  (
    select count(*)::int
    from public.ai_usage_counters
    where reserved_cost_micros < 0
       or settled_cost_micros < 0
       or reserved_operation_count < 0
       or settled_operation_count < 0
  ),
  0,
  'no usage counter has negative balances'
);

select is(
  (
    select count(*)::int
    from public.ai_in_flight_counters
    where in_flight < 0
  ),
  0,
  'no in-flight counter is negative'
);

-- Reconcile cost mismatch (caller-supplied cost cannot override computed cost) ----

select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-cost-mismatch',
      repeat('7', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'reserve operation for reconcile cost mismatch case'
);
select lives_ok(
  $sql$
    select * from public.dawai_ai_begin_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-cost-mismatch'),
      (select reservation_token from public.ai_operations where idempotency_key='idem-cost-mismatch')
    )
  $sql$,
  'begin operation for reconcile cost mismatch case'
);
select lives_ok(
  $sql$
    select public.dawai_ai_mark_uncertain(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      (select id from public.ai_operations where idempotency_key='idem-cost-mismatch'),
      (select execution_token from public.ai_operations where idempotency_key='idem-cost-mismatch'),
      null,
      'provider_timeout_after_send',
      100, 50, 150, 0, 0, 0,
      'gen-mismatch', 'fake-provider', 'fake/model'
    )
  $sql$,
  'mark uncertain for reconcile cost mismatch case'
);
select throws_ok(
  $sql$
    select public.dawai_ai_reconcile_operation(
      (select id from public.ai_operations where idempotency_key='idem-cost-mismatch'),
      'gateway_generation',
      100, 50, 150, 0, 0, 0,
      1,
      'stop',
      'gen-mismatch',
      'fake-provider',
      'fake/model'
    )
  $sql$,
  'P0001',
  'ai_settlement_conflict',
  'reconciliation rejects caller-supplied cost that does not match DB-computed cost'
);

-- Blocked subject cannot reserve/begin new operations ----------------------

update public.ai_accounting_subjects
set operations_blocked_at = now()
where id = '10000000-0000-4000-8000-0000000000a1';

select throws_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      'idem-blocked',
      repeat('8', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'P0001',
  'ai_subject_blocked',
  'blocked subject cannot reserve new AI operations'
);

-- unblock for remaining assertions (test cleanup only)
update public.ai_accounting_subjects
set operations_blocked_at = null
where id = '10000000-0000-4000-8000-0000000000a1';

-- Owner summary / cross-user denial ---------------------------------------

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a1a1a1a1-aaaa-4aaa-8aaa-aaaaaaaaaaaa', true);
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"authenticated"}', true);

select ok(
  (select count(*) = 1 from public.dawai_ai_get_usage_summary()),
  'owner can read own usage summary'
);

select ok(
  (select daily_limit_micros = 20000 from public.dawai_ai_get_usage_summary()),
  'owner summary reflects own entitlement limit'
);

-- Cross-user: user B summary sees only B (B is de-identified but has no auth.uid now)
select set_config('request.jwt.claim.sub', 'b2b2b2b2-bbbb-4bbb-8bbb-bbbbbbbbbbbb', true);
select set_config('request.jwt.claims', '{"sub":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","role":"authenticated"}', true);

select is(
  (select count(*)::int from public.dawai_ai_get_usage_summary()),
  0,
  'de-identified subject is not exposed as a normal owner summary row'
);

-- User C (no subject) cannot read internal rows
select set_config('request.jwt.claim.sub', 'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc', true);
select set_config('request.jwt.claims', '{"sub":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","role":"authenticated"}', true);
select is(
  public.ai_test_sqlstate($sql$ select count(*)::int from public.ai_operations $sql$),
  '42501',
  'authenticated user cannot read ai_operations rows directly'
);

reset role;

-- ============================================================
-- FINANCIAL REGRESSION CLOSURE (explicit acceptance-matrix cases)
-- ============================================================

-- Req 1: DB computes reservation cost from pinned price/tokens; caller cannot
-- influence reserved cost (no caller cost argument; stored value is formula).
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f1000000-0000-4000-8000-0000000000f1', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f1@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
insert into public.ai_accounting_subjects (id, actor_id)
values ('71000000-0000-4000-8000-0000000000f1', 'f1000000-0000-4000-8000-0000000000f1');
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('71000000-0000-4000-8000-0000000000f1', '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

select lives_ok(
  $sql$
    select * from public.dawai_ai_reserve_operation(
      'f1000000-0000-4000-8000-0000000000f1',
      'idem-cost-proof',
      repeat('a', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$,
  'req1: reserve succeeds with DB-computed cost inputs only'
);

select is(
  (
    select reserved_cost_micros
    from public.ai_operations
    where idempotency_key = 'idem-cost-proof'
  ),
  (
    -- same formula as dawai_ai_ceil_cost: ceil(tokens/1000000 * micros_per_million)
    -- input 100 * 1000000/1M = 100, output 100 * 2000000/1M = 200, caches/reasoning 0
    300::bigint
  ),
  'req1: reserved_cost_micros equals DB formula from pinned price and max tokens'
);

select ok(
  (
    select
      o.price_id = '33333333-3333-4333-8333-333333333333'
      and o.input_micros_per_million_tokens = 1000000
      and o.output_micros_per_million_tokens = 2000000
      and o.max_input_tokens = 100
      and o.max_output_tokens = 100
      and o.reserved_cost_micros = 300
    from public.ai_operations as o
    where o.idempotency_key = 'idem-cost-proof'
  ),
  'req1: stored reservation uses pinned price snapshot fields; no caller-supplied cost field exists'
);

select is(
  (
    select count(*)::bigint
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'ai_operations'
      and column_name in ('caller_supplied_cost_micros', 'estimated_cost_micros', 'requested_cost_micros')
  ),
  0::bigint,
  'req1: ai_operations has no caller-supplied/estimated reservation cost column'
);

-- Req 2: Outstanding uncertain liability remains enforceable across UTC daily rollover.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f2000000-0000-4000-8000-0000000000f2', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f2@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
insert into public.ai_accounting_subjects (id, actor_id)
values ('72000000-0000-4000-8000-0000000000f2', 'f2000000-0000-4000-8000-0000000000f2');
insert into public.ai_entitlements (
  id, tier, enabled,
  daily_cost_limit_micros, monthly_cost_limit_micros,
  daily_operation_limit, monthly_operation_limit,
  in_flight_limit, per_operation_cost_limit_micros
)
values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2', 'rollover_daily', true,
  300, 100000, 10, 100, 2, 10000
);
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('72000000-0000-4000-8000-0000000000f2', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2');

-- Past-day uncertain operation (reserved yesterday, now uncertain). Counters are in yesterday.
insert into public.ai_operations (
  id, subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
  operation_type, operation_version, model_policy_id, model_policy_version,
  provider_id, model_id, mode, price_id, price_version, pricing_tier,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  estimated_input_tokens, max_input_tokens, max_output_tokens,
  max_output_characters, timeout_ms, reserved_cost_micros, state,
  reservation_token, execution_token, attempt_count, lease_expires_at,
  accounting_day, accounting_month, created_at, started_at, review_required, last_error_code
) values (
  'f2a00000-0000-4000-8000-0000000000f2',
  '72000000-0000-4000-8000-0000000000f2',
  'idem-rollover-day-uncertain',
  repeat('b', 64), 'v1',
  'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
  'fake-provider', 'fake/model', 'text',
  '33333333-3333-4333-8333-333333333333', '1.0.0', 'standard',
  1000000, 2000000, 0, 0, 0,
  100, 100, 100, 200, 5000, 300, 'uncertain',
  'f2a10000-0000-4000-8000-0000000000f2',
  'f2a20000-0000-4000-8000-0000000000f2',
  1, now() + interval '1 hour',
  ((now() at time zone 'utc')::date - interval '1 day')::date,
  date_trunc('month', now() at time zone 'utc')::date,
  now() - interval '2 days', now() - interval '2 days', true, 'timeout'
);
insert into public.ai_usage_counters (scope, subject_id, period_kind, period_start, reserved_cost_micros, settled_cost_micros, reserved_operation_count, settled_operation_count)
values
  ('global','00000000-0000-0000-0000-000000000000','day',((now() at time zone 'utc')::date - interval '1 day')::date,300,0,1,0),
  ('global','00000000-0000-0000-0000-000000000000','month',date_trunc('month', now() at time zone 'utc')::date,300,0,1,0),
  ('subject','72000000-0000-4000-8000-0000000000f2','day',((now() at time zone 'utc')::date - interval '1 day')::date,300,0,1,0),
  ('subject','72000000-0000-4000-8000-0000000000f2','month',date_trunc('month', now() at time zone 'utc')::date,300,0,1,0)
on conflict (scope, subject_id, period_kind, period_start) do update
set reserved_cost_micros = public.ai_usage_counters.reserved_cost_micros + excluded.reserved_cost_micros,
    reserved_operation_count = public.ai_usage_counters.reserved_operation_count + excluded.reserved_operation_count;
insert into public.ai_reconciliation_cases (operation_id, subject_id, state, reason_code, grace_until, review_required)
values ('f2a00000-0000-4000-8000-0000000000f2', '72000000-0000-4000-8000-0000000000f2', 'open', 'timeout', now() + interval '1 hour', true)
on conflict (operation_id) do nothing;

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'f2000000-0000-4000-8000-0000000000f2',
      'idem-rollover-day-new',
      repeat('c', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$),
  'P0001',
  'req2: new reservation is blocked across UTC daily rollover while uncertain liability remains outstanding'
);

select is(
  (select state from public.ai_operations where id = 'f2a00000-0000-4000-8000-0000000000f2'),
  'uncertain',
  'req2: prior-day uncertain operation remains uncertain (liability not erased by rollover)'
);

select is(
  (
    select reserved_cost_micros
    from public.ai_usage_counters
    where scope = 'subject'
      and subject_id = '72000000-0000-4000-8000-0000000000f2'
      and period_kind = 'day'
      and period_start = ((now() at time zone 'utc')::date - interval '1 day')::date
  ),
  300::bigint,
  'req2: prior-day reserved liability counter remains intact after rollover'
);

select is(
  (
    select count(*)::bigint
    from public.ai_operations
    where subject_id = '72000000-0000-4000-8000-0000000000f2'
      and idempotency_key = 'idem-rollover-day-new'
  ),
  0::bigint,
  'req2: blocked rollover reservation created no operation row'
);

-- Req 3: Outstanding uncertain liability remains enforceable across UTC monthly rollover.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f3000000-0000-4000-8000-0000000000f3', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f3@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
insert into public.ai_accounting_subjects (id, actor_id)
values ('73000000-0000-4000-8000-0000000000f3', 'f3000000-0000-4000-8000-0000000000f3');
insert into public.ai_entitlements (
  id, tier, enabled,
  daily_cost_limit_micros, monthly_cost_limit_micros,
  daily_operation_limit, monthly_operation_limit,
  in_flight_limit, per_operation_cost_limit_micros
)
values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3', 'rollover_monthly', true,
  10000, 300, 10, 100, 2, 10000
);
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('73000000-0000-4000-8000-0000000000f3', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee3');

insert into public.ai_operations (
  id, subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
  operation_type, operation_version, model_policy_id, model_policy_version,
  provider_id, model_id, mode, price_id, price_version, pricing_tier,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  estimated_input_tokens, max_input_tokens, max_output_tokens,
  max_output_characters, timeout_ms, reserved_cost_micros, state,
  reservation_token, execution_token, attempt_count, lease_expires_at,
  accounting_day, accounting_month, created_at, started_at, review_required, last_error_code
) values (
  'f3a00000-0000-4000-8000-0000000000f3',
  '73000000-0000-4000-8000-0000000000f3',
  'idem-rollover-month-uncertain',
  repeat('d', 64), 'v1',
  'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
  'fake-provider', 'fake/model', 'text',
  '33333333-3333-4333-8333-333333333333', '1.0.0', 'standard',
  1000000, 2000000, 0, 0, 0,
  100, 100, 100, 200, 5000, 300, 'uncertain',
  'f3a10000-0000-4000-8000-0000000000f3',
  'f3a20000-0000-4000-8000-0000000000f3',
  1, now() + interval '1 hour',
  ((date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date,
  (date_trunc('month', (date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date),
  now() - interval '40 days', now() - interval '40 days', true, 'timeout'
);
insert into public.ai_usage_counters (scope, subject_id, period_kind, period_start, reserved_cost_micros, settled_cost_micros, reserved_operation_count, settled_operation_count)
values
  ('global','00000000-0000-0000-0000-000000000000','day',((date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date,300,0,1,0),
  ('global','00000000-0000-0000-0000-000000000000','month',(date_trunc('month', (date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date),300,0,1,0),
  ('subject','73000000-0000-4000-8000-0000000000f3','day',((date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date,300,0,1,0),
  ('subject','73000000-0000-4000-8000-0000000000f3','month',(date_trunc('month', (date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date),300,0,1,0)
on conflict (scope, subject_id, period_kind, period_start) do update
set reserved_cost_micros = public.ai_usage_counters.reserved_cost_micros + excluded.reserved_cost_micros,
    reserved_operation_count = public.ai_usage_counters.reserved_operation_count + excluded.reserved_operation_count;
insert into public.ai_reconciliation_cases (operation_id, subject_id, state, reason_code, grace_until, review_required)
values ('f3a00000-0000-4000-8000-0000000000f3', '73000000-0000-4000-8000-0000000000f3', 'open', 'timeout', now() + interval '1 hour', true)
on conflict (operation_id) do nothing;

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'f3000000-0000-4000-8000-0000000000f3',
      'idem-rollover-month-new',
      repeat('e', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$),
  'P0001',
  'req3: new reservation is blocked across UTC monthly rollover while uncertain liability remains outstanding'
);

select is(
  (select state from public.ai_operations where id = 'f3a00000-0000-4000-8000-0000000000f3'),
  'uncertain',
  'req3: prior-month uncertain operation remains uncertain (liability not erased by monthly rollover)'
);

select is(
  (
    select reserved_cost_micros
    from public.ai_usage_counters
    where scope = 'subject'
      and subject_id = '73000000-0000-4000-8000-0000000000f3'
      and period_kind = 'month'
      and period_start = (date_trunc('month', (date_trunc('month', now() at time zone 'utc')::date - interval '1 day'))::date)
  ),
  300::bigint,
  'req3: prior-month reserved liability counter remains intact after monthly rollover'
);

select is(
  (
    select count(*)::bigint
    from public.ai_operations
    where subject_id = '73000000-0000-4000-8000-0000000000f3'
      and idempotency_key = 'idem-rollover-month-new'
  ),
  0::bigint,
  'req3: blocked monthly-rollover reservation created no operation row'
);

-- Req 4: Outstanding uncertain liabilities exhaust applicable financial limits => admission blocked.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f4000000-0000-4000-8000-0000000000f4', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f4@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
insert into public.ai_accounting_subjects (id, actor_id)
values ('74000000-0000-4000-8000-0000000000f4', 'f4000000-0000-4000-8000-0000000000f4');
insert into public.ai_entitlements (
  id, tier, enabled,
  daily_cost_limit_micros, monthly_cost_limit_micros,
  daily_operation_limit, monthly_operation_limit,
  in_flight_limit, per_operation_cost_limit_micros
)
values (
  'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4', 'uncertain_exhaust', true,
  300, 300, 10, 100, 2, 10000
);
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('74000000-0000-4000-8000-0000000000f4', 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee4');

insert into public.ai_operations (
  id, subject_id, idempotency_key, request_fingerprint, fingerprint_key_version,
  operation_type, operation_version, model_policy_id, model_policy_version,
  provider_id, model_id, mode, price_id, price_version, pricing_tier,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  estimated_input_tokens, max_input_tokens, max_output_tokens,
  max_output_characters, timeout_ms, reserved_cost_micros, state,
  reservation_token, execution_token, attempt_count, lease_expires_at,
  accounting_day, accounting_month, created_at, started_at, review_required, last_error_code
) values (
  'f4a00000-0000-4000-8000-0000000000f4',
  '74000000-0000-4000-8000-0000000000f4',
  'idem-uncertain-exhaust',
  repeat('f', 64), 'v1',
  'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
  'fake-provider', 'fake/model', 'text',
  '33333333-3333-4333-8333-333333333333', '1.0.0', 'standard',
  1000000, 2000000, 0, 0, 0,
  100, 100, 100, 200, 5000, 300, 'uncertain',
  'f4a10000-0000-4000-8000-0000000000f4',
  'f4a20000-0000-4000-8000-0000000000f4',
  1, now() + interval '1 hour',
  (now() at time zone 'utc')::date,
  date_trunc('month', now() at time zone 'utc')::date,
  now() - interval '1 hour', now() - interval '1 hour', true, 'timeout'
);
insert into public.ai_usage_counters (scope, subject_id, period_kind, period_start, reserved_cost_micros, settled_cost_micros, reserved_operation_count, settled_operation_count)
values
  ('subject','74000000-0000-4000-8000-0000000000f4','day',(now() at time zone 'utc')::date,300,0,1,0),
  ('subject','74000000-0000-4000-8000-0000000000f4','month',date_trunc('month', now() at time zone 'utc')::date,300,0,1,0)
on conflict (scope, subject_id, period_kind, period_start) do update
set reserved_cost_micros = public.ai_usage_counters.reserved_cost_micros + excluded.reserved_cost_micros,
    reserved_operation_count = public.ai_usage_counters.reserved_operation_count + excluded.reserved_operation_count;

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'f4000000-0000-4000-8000-0000000000f4',
      'idem-after-uncertain-exhaust',
      repeat('1', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$),
  'P0001',
  'req4: admission is blocked when outstanding uncertain liabilities exhaust financial limit'
);

select is(
  (select count(*)::bigint from public.ai_operations where subject_id='74000000-0000-4000-8000-0000000000f4' and idempotency_key='idem-after-uncertain-exhaust'),
  0::bigint,
  'req4: blocked admission creates no new operation row'
);

select is(
  (select state from public.ai_operations where id='f4a00000-0000-4000-8000-0000000000f4'),
  'uncertain',
  'req4: outstanding uncertain liability remains held after blocked admission'
);

select is(
  (select reserved_cost_micros from public.ai_usage_counters where scope='subject' and subject_id='74000000-0000-4000-8000-0000000000f4' and period_kind='day' and period_start=(now() at time zone 'utc')::date),
  300::bigint,
  'req4: reserved liability counter unchanged after blocked admission'
);

-- Req 5: Recorded actual-cost overage blocks further execution.
select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'c3c3c3c3-cccc-4ccc-8ccc-cccccccccccc',
      'idem-after-overage-blocked',
      repeat('2', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text',
      100, 100, 100, 200, 5000, 10000
    )
  $sql$),
  'P0001',
  'req5: subject with recorded actual-cost overage is blocked from further execution'
);

select is(
  (select count(*)::bigint from public.ai_operations where subject_id='30000000-0000-4000-8000-0000000000c3' and idempotency_key='idem-after-overage-blocked'),
  0::bigint,
  'req5: blocked post-overage admission creates no operation row'
);

select ok(
  (select overage_cost_micros > 0 and review_required from public.ai_operations where idempotency_key='idem-overage'),
  'req5: recorded overage remains persisted and flagged for review'
);

-- Req 6: Arithmetic overflow rejection without partial state/counter corruption.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f6000000-0000-4000-8000-0000000000f6', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f6@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);
insert into public.ai_accounting_subjects (id, actor_id)
values ('76000000-0000-4000-8000-0000000000f6', 'f6000000-0000-4000-8000-0000000000f6');
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('76000000-0000-4000-8000-0000000000f6', '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa');

insert into public.ai_model_prices (
  id, provider_id, model_id, pricing_tier, price_version,
  input_micros_per_million_tokens, output_micros_per_million_tokens,
  cache_read_micros_per_million_tokens, cache_write_micros_per_million_tokens,
  reasoning_micros_per_million_tokens,
  effective_from
)
values (
  'f6a00000-0000-4000-8000-0000000000f6', 'overflow-provider', 'overflow/model', 'standard', '99.0.0',
  4611686018427387904, 0, 4611686018427387904, 0, 0, now() - interval '1 day'
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'f6000000-0000-4000-8000-0000000000f6',
      'idem-overflow',
      repeat('3', 64), 'v1',
      'lesson.generate', '1.0.0', 'lesson.generate', '1.0.0',
      'overflow-provider', 'overflow/model', 'text',
      1000000, 1000000, 1000000, 200, 5000, 9223372036854775807
    )
  $sql$),
  '22003',
  'req6: arithmetic overflow is rejected (numeric_out_of_range)'
);

select is(
  (select count(*)::bigint from public.ai_operations where subject_id='76000000-0000-4000-8000-0000000000f6'),
  0::bigint,
  'req6: overflow creates no partial operation row'
);

select is(
  (select count(*)::bigint from public.ai_usage_counters where subject_id='76000000-0000-4000-8000-0000000000f6'),
  0::bigint,
  'req6: overflow creates/corrupts no usage counters'
);

select is(
  (select count(*)::bigint from public.ai_in_flight_counters where subject_id='76000000-0000-4000-8000-0000000000f6'),
  0::bigint,
  'req6: overflow creates no in-flight counter row'
);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'd4d4d4d4-dddd-4ddd-8ddd-dddddddddddd', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-d@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_prepare_subject_for_deletion('d4d4d4d4-dddd-4ddd-8ddd-dddddddddddd')
  $sql$),
  '00000',
  'prepare-subject-for-deletion creates/blocks a subject with no operations'
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'd4d4d4d4-dddd-4ddd-8ddd-dddddddddddd',
      'deid-blocked-1',
      '00000000000000000000000000000000000000000000000000000000000000d1',
      'v1', 'quiz.generate', '1.0.0', 'policy.quiz.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text', 10, 100, 100, 200, 5000, 10000
    )
  $sql$),
  'P0001',
  'blocked/deidentified subject cannot reserve new operations'
);

-- Subject E: reserved operation is released by prepare.
reset role;
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-e@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);

reset role;
insert into public.ai_accounting_subjects (actor_id)
values ('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee')
on conflict (actor_id) do nothing;
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
select s.id, '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
from public.ai_accounting_subjects s where s.actor_id = 'e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee'
on conflict do nothing;
select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_reserve_operation(
      'e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee',
      'deid-reserve-release-1',
      '00000000000000000000000000000000000000000000000000000000000000e1',
      'v1', 'quiz.generate', '1.0.0', 'policy.quiz.generate', '1.0.0',
      'fake-provider', 'fake/model', 'text', 10, 100, 100, 200, 5000, 10000
    )
  $sql$),
  '00000',
  'subject E can reserve before prepare'
);

select is(
  (
    select released_reservations
    from public.dawai_ai_prepare_subject_for_deletion('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee')
  ),
  1,
  'prepare releases never-begun reserved operation'
);

reset role;
select is(
  (select state from public.ai_operations where idempotency_key = 'deid-reserve-release-1'),
  'released',
  'never-begun reservation is marked released by prepare'
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_begin_operation(
      'e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee',
      (select id from public.ai_operations where idempotency_key = 'deid-reserve-release-1'),
      (select reservation_token from public.ai_operations where idempotency_key = 'deid-reserve-release-1')
    )
  $sql$),
  'P0001',
  'released-by-prepare reservation cannot begin (fenced)'
);

select is(
  (
    select (deidentified and retained_operation_count = 1)
    from public.dawai_ai_finalize_subject_deidentification('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee')
  ),
  true,
  'finalize succeeds when no unresolved operations remain'
);

select is(
  (
    select (blocked and reserved_operations = 0 and running_operations = 0 and uncertain_operations = 0)
    from public.dawai_ai_prepare_subject_for_deletion('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee')
  ),
  true,
  'prepare is idempotent/safe after finalize'
);

select is(
  (
    select deidentified
    from public.dawai_ai_finalize_subject_deidentification('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee')
  ),
  true,
  'finalize is idempotent after successful de-identification'
);

-- Subject F: running operation blocks finalize.
reset role;
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'f6f6f6f6-ffff-4fff-8fff-ffffffffffff', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-f@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);

reset role;
insert into public.ai_accounting_subjects (actor_id)
values ('f6f6f6f6-ffff-4fff-8fff-ffffffffffff')
on conflict (actor_id) do nothing;
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
select s.id, '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
from public.ai_accounting_subjects s where s.actor_id = 'f6f6f6f6-ffff-4fff-8fff-ffffffffffff'
on conflict do nothing;
select is(
  public.ai_test_sqlstate($sql$
    with r as (
      select * from public.dawai_ai_reserve_operation(
        'f6f6f6f6-ffff-4fff-8fff-ffffffffffff',
        'deid-running-1',
        '00000000000000000000000000000000000000000000000000000000000000f1',
        'v1', 'quiz.generate', '1.0.0', 'policy.quiz.generate', '1.0.0',
        'fake-provider', 'fake/model', 'text', 10, 100, 100, 200, 5000, 10000
      )
    )
    select * from public.dawai_ai_begin_operation(
      'f6f6f6f6-ffff-4fff-8fff-ffffffffffff',
      (select operation_id from r),
      (select reservation_token from r)
    )
  $sql$),
  '00000',
  'subject F can begin before prepare/finalize'
);

select is(
  (select running_operations from public.dawai_ai_prepare_subject_for_deletion('f6f6f6f6-ffff-4fff-8fff-ffffffffffff')),
  1,
  'prepare reports running operation'
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_finalize_subject_deidentification('f6f6f6f6-ffff-4fff-8fff-ffffffffffff')
  $sql$),
  'P0001',
  'finalize rejects subject with running operations'
);

-- Settle running operation, then finalize.
select is(
  public.ai_test_sqlstate($sql$
    select public.dawai_ai_settle_operation(
      'f6f6f6f6-ffff-4fff-8fff-ffffffffffff',
      (select id from public.ai_operations where idempotency_key = 'deid-running-1'),
      (select execution_token from public.ai_operations where idempotency_key = 'deid-running-1'),
      'completed', 10, 10, 20, 0, 0, 0, 'stop', 'fake-provider', 'fake/model', 'gen-deid-f'
    )
  $sql$),
  '00000',
  'running operation can be settled before finalize'
);

select is(
  (select deidentified from public.dawai_ai_finalize_subject_deidentification('f6f6f6f6-ffff-4fff-8fff-ffffffffffff')),
  true,
  'finalize succeeds after running operation is settled'
);

-- Subject G: uncertain operation blocks finalize until reconciled.
reset role;
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password,
  email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at
)
values (
  'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'ai-g@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now()
);

reset role;
insert into public.ai_accounting_subjects (actor_id)
values ('a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7')
on conflict (actor_id) do nothing;
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
select s.id, '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
from public.ai_accounting_subjects s where s.actor_id = 'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7'
on conflict do nothing;
select is(
  public.ai_test_sqlstate($sql$
    with r as (
      select * from public.dawai_ai_reserve_operation(
        'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
        'deid-uncertain-1',
        '00000000000000000000000000000000000000000000000000000000000000a7',
        'v1', 'quiz.generate', '1.0.0', 'policy.quiz.generate', '1.0.0',
        'fake-provider', 'fake/model', 'text', 10, 100, 100, 200, 5000, 10000
      )
    ), b as (
      select * from public.dawai_ai_begin_operation(
        'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
        (select operation_id from r),
        (select reservation_token from r)
      )
    )
    select public.dawai_ai_mark_uncertain(
      'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7',
      (select operation_id from b),
      (select execution_token from b),
      null,
      'provider_timeout', null, null, null, null, null, null, null, 'fake-provider', 'fake/model'
    )
  $sql$),
  '00000',
  'subject G can mark operation uncertain'
);

select is(
  (select uncertain_operations from public.dawai_ai_prepare_subject_for_deletion('a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7')),
  1,
  'prepare reports uncertain operation'
);

select is(
  public.ai_test_sqlstate($sql$
    select * from public.dawai_ai_finalize_subject_deidentification('a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7')
  $sql$),
  'P0001',
  'finalize rejects subject with uncertain operations'
);

select is(
  public.ai_test_sqlstate($sql$
    select public.dawai_ai_reconcile_operation(
      (select id from public.ai_operations where idempotency_key = 'deid-uncertain-1'),
      'manual_review', 10, 10, 20, 0, 0, 0, 30, 'stop', 'gen-deid-g', 'fake-provider', 'fake/model'
    )
  $sql$),
  '00000',
  'uncertain operation can be reconciled before finalize'
);

select is(
  (select deidentified from public.dawai_ai_finalize_subject_deidentification('a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7')),
  true,
  'finalize succeeds after uncertain operation reconciled'
);

-- Auth-user deletion after finalize preserves accounting history and global totals.
reset role;
select is(
  (select count(*)::int from public.ai_operations where idempotency_key in ('deid-reserve-release-1','deid-running-1','deid-uncertain-1')),
  3,
  'operations remain before auth-user deletion'
);

delete from auth.users where id in (
  'd4d4d4d4-dddd-4ddd-8ddd-dddddddddddd',
  'e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee',
  'f6f6f6f6-ffff-4fff-8fff-ffffffffffff',
  'a7a7a7a7-aaaa-4aaa-8aaa-aaaaaaaaaaa7'
);

select is(
  (select count(*)::int from public.ai_accounting_subjects where actor_id is null and deidentified_at is not null),
  4,
  'auth-user deletion nulls actor_id but preserves deidentified subjects (includes pre-existing deidentified subject)'
);

select is(
  (select count(*)::int from public.ai_operations where idempotency_key in ('deid-reserve-release-1','deid-running-1','deid-uncertain-1')),
  3,
  'accounting operations remain after auth-user deletion'
);

select ok(
  (select coalesce(sum(actual_cost_micros),0) > 0 from public.ai_operations),
  'global actual cost totals remain after auth-user deletion/de-identification'
);

-- Blocked actor cannot create replacement accounting subject (prepare created/blocked D; D deleted but E/F/G show deid preserved;
-- also D was prepared+blocked and then auth user deleted: actor_id null means no fresh subject can be linked to deleted auth user).
select is(
  public.ai_test_sqlstate($sql$
    select public.dawai_ai_assert_actor('d4d4d4d4-dddd-4ddd-8ddd-dddddddddddd')
  $sql$),
  '28000',
  'deleted auth user cannot be resolved as actor (no replacement subject creation)'
);

-- Anon/authenticated cannot call prepare/finalize.
set local role anon;
select is(public.ai_test_sqlstate($sql$ select * from public.dawai_ai_prepare_subject_for_deletion('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee') $sql$), '42501', 'anon cannot prepare subject for deletion');
select is(public.ai_test_sqlstate($sql$ select * from public.dawai_ai_finalize_subject_deidentification('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee') $sql$), '42501', 'anon cannot finalize subject de-identification');

set local role authenticated;
select is(public.ai_test_sqlstate($sql$ select * from public.dawai_ai_prepare_subject_for_deletion('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee') $sql$), '42501', 'authenticated cannot prepare subject for deletion');
select is(public.ai_test_sqlstate($sql$ select * from public.dawai_ai_finalize_subject_deidentification('e5e5e5e5-eeee-4eee-8eee-eeeeeeeeeeee') $sql$), '42501', 'authenticated cannot finalize subject de-identification');

reset role;

-- Migration security hardening regressions (Task 005 pre-apply)
select is(
  (
    select count(*)::int
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relname in (
        'ai_usage_limits','ai_accounting_subjects','ai_entitlements','ai_subject_entitlements',
        'ai_model_prices','ai_operations','ai_usage_counters','ai_in_flight_counters',
        'ai_operation_events','ai_reconciliation_cases'
      )
      and c.relrowsecurity
  ),
  10,
  'all 10 governance tables have RLS enabled (schema migration is security-self-contained)'
);

select is(
  (
    select count(*)::int
    from information_schema.role_routine_grants
    where routine_schema = 'public'
      and routine_name in ('dawai_ai_guard_price_immutable','dawai_ai_guard_event_append_only')
      and grantee in ('anon','authenticated','PUBLIC')
  ),
  0,
  'trigger helper functions are not executable by anon/authenticated/public'
);

select * from finish();
rollback;
