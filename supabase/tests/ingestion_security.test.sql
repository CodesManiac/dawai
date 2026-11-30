begin;

set search_path = public, extensions;
create extension if not exists pgtap with schema extensions;

select plan(97);

-- Disposable identities. The profile trigger must provision each profile.
insert into auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  raw_app_meta_data,
  raw_user_meta_data,
  created_at,
  updated_at
)
values
  (
    '11111111-1111-1111-1111-111111111111',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-a@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '22222222-2222-2222-2222-222222222222',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-b@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '33333333-3333-3333-3333-333333333333',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-c@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '44444444-4444-4444-4444-444444444444',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-d@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '55555555-5555-5555-5555-555555555555',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-e@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '66666666-6666-6666-6666-666666666666',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-f@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '77777777-7777-7777-7777-777777777777',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-g@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '88888888-8888-8888-8888-888888888888',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-h@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  ),
  (
    '99999999-9999-9999-9999-999999999999',
    '00000000-0000-0000-0000-000000000000',
    'authenticated',
    'authenticated',
    'ingestion-i@example.test',
    '',
    now(),
    '{"provider":"email","providers":["email"]}',
    '{}',
    now(),
    now()
  );

-- Run expected-denial statements with a caller-controlled SQLSTATE result.
create function public.ingestion_test_sqlstate(statement text)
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

grant execute on function public.ingestion_test_sqlstate(text) to anon, authenticated;

-- Fixtures are inserted as the test owner; RLS is exercised below as the users.
insert into public.study_packs (id, user_id, title)
values
  ('a1111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111', 'A ingestion'),
  ('a2222222-2222-2222-2222-222222222222', '22222222-2222-2222-2222-222222222222', 'B ingestion'),
  ('a3333333-3333-3333-3333-333333333333', '33333333-3333-3333-3333-333333333333', 'C upload limit'),
  ('a4444444-4444-4444-4444-444444444444', '44444444-4444-4444-4444-444444444444', 'D quota A'),
  ('a5555555-5555-5555-5555-555555555555', '44444444-4444-4444-4444-444444444444', 'D quota B'),
  ('a6666666-6666-6666-6666-666666666666', '55555555-5555-5555-5555-555555555555', 'E rate A'),
  ('a7777777-7777-7777-7777-777777777777', '55555555-5555-5555-5555-555555555555', 'E rate B'),
  ('a8888888-8888-8888-8888-888888888888', '77777777-7777-7777-7777-777777777777', 'G source rate'),
  ('a9999999-9999-9999-9999-999999999999', '88888888-8888-8888-8888-888888888888', 'H deletion');

insert into public.sources (id, user_id, study_pack_id, source_type, title, text_content)
values
  (
    'b1111111-1111-1111-1111-111111111111',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Alpha source',
    'Alpha content'
  ),
  (
    'b2222222-2222-2222-2222-222222222222',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Duplicate first',
    'Duplicate content'
  ),
  (
    'b3333333-3333-3333-3333-333333333333',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Duplicate second',
    'Duplicate content'
  ),
  (
    'b6666666-6666-6666-6666-666666666666',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Active processing',
    'Active processing content'
  ),
  (
    'b7777777-7777-7777-7777-777777777777',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Timeout processing',
    'Timeout processing content'
  ),
  (
    'b8888888-8888-8888-8888-888888888888',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'text',
    'Stale processing',
    'Stale processing content'
  ),
  (
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    '22222222-2222-2222-2222-222222222222',
    'a2222222-2222-2222-2222-222222222222',
    'text',
    'B source',
    'B content'
  );

insert into public.sources (id, user_id, study_pack_id, source_type, title)
values
  (
    'b4444444-4444-4444-4444-444444444444',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'document',
    'Upload replacement'
  ),
  (
    'b5555555-5555-5555-5555-555555555555',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'document',
    'Delete cleanup'
  ),
  (
    'b9999999-9999-9999-9999-999999999999',
    '11111111-1111-1111-1111-111111111111',
    'a1111111-1111-1111-1111-111111111111',
    'document',
    'Abandoned reservation'
  ),
  (
    'c1111111-1111-1111-1111-111111111111',
    '33333333-3333-3333-3333-333333333333',
    'a3333333-3333-3333-3333-333333333333',
    'document',
    'Upload limit 1'
  ),
  (
    'c2222222-2222-2222-2222-222222222222',
    '33333333-3333-3333-3333-333333333333',
    'a3333333-3333-3333-3333-333333333333',
    'document',
    'Upload limit 2'
  ),
  (
    'c3333333-3333-3333-3333-333333333333',
    '33333333-3333-3333-3333-333333333333',
    'a3333333-3333-3333-3333-333333333333',
    'document',
    'Upload limit 3'
  ),
  (
    'c4444444-4444-4444-4444-444444444444',
    '33333333-3333-3333-3333-333333333333',
    'a3333333-3333-3333-3333-333333333333',
    'document',
    'Upload limit 4'
  ),
  (
    'f9999999-9999-9999-9999-999999999999',
    '88888888-8888-8888-8888-888888888888',
    'a9999999-9999-9999-9999-999999999999',
    'document',
    'H deletion'
  );

insert into public.sources (id, user_id, study_pack_id, source_type, title, text_content)
values (
  'f1111111-1111-1111-1111-111111111111',
  '77777777-7777-7777-7777-777777777777',
  'a8888888-8888-8888-8888-888888888888',
  'text',
  'G source rate',
  'G content'
);

-- Ten document sources for the staged-byte quota and source-limit tests.
insert into public.sources (id, user_id, study_pack_id, source_type, title)
select
  ('d0000000-0000-0000-0000-0000000000' || lpad(value::text, 2, '0'))::uuid,
  '44444444-4444-4444-4444-444444444444',
  'a4444444-4444-4444-4444-444444444444',
  'document',
  'Quota source ' || value
from generate_series(1, 10) as value;

insert into public.sources (id, user_id, study_pack_id, source_type, title)
values (
  'd0000000-0000-0000-0000-000000000011',
  '44444444-4444-4444-4444-444444444444',
  'a5555555-5555-5555-5555-555555555555',
  'document',
  'Quota overflow'
);

-- Ten text sources for the per-user hourly processing-start limit.
insert into public.sources (id, user_id, study_pack_id, source_type, title, text_content)
select
  ('e0000000-0000-0000-0000-0000000000' || lpad(value::text, 2, '0'))::uuid,
  '55555555-5555-5555-5555-555555555555',
  'a6666666-6666-6666-6666-666666666666',
  'text',
  'Rate source ' || value,
  'Rate content ' || value
from generate_series(1, 10) as value;

insert into public.sources (id, user_id, study_pack_id, source_type, title, text_content)
values (
  'e0000000-0000-0000-0000-000000000011',
  '55555555-5555-5555-5555-555555555555',
  'a7777777-7777-7777-7777-777777777777',
  'text',
  'Rate overflow',
  'Rate overflow content'
);

-- Defaults are centralized and readable by the security-definer RPCs only.
select is(
  (select max_sources_per_study_pack from public.ingestion_limits),
  10,
  'source limit defaults to ten per study pack'
);
select is(
  (select max_study_packs_per_user from public.ingestion_limits),
  20,
  'pack limit defaults to twenty per student'
);
select is(
  (select max_outstanding_upload_reservations_per_user from public.ingestion_limits),
  3,
  'upload reservation limit defaults to three'
);
select is(
  (select max_outstanding_staged_bytes_per_user from public.ingestion_limits),
  104857600::bigint,
  'staged storage quota defaults to 100 MB'
);
select is(
  (select abandoned_reservation_ttl from public.ingestion_limits),
  interval '24 hours',
  'abandoned reservation TTL defaults to 24 hours'
);

-- Text extraction commit ----------------------------------------------------
set local role service_role;

select set_config(
  'test.alpha_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b1111111-1111-1111-1111-111111111111',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select set_config(
  'test.alpha_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.alpha_attempt')::uuid
  )->>'processing_token',
  true
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.alpha_attempt')::uuid,
    current_setting('test.alpha_token')::uuid,
    'Alpha content',
    2,
    encode(sha256('Alpha content'::bytea), 'hex'),
    octet_length('Alpha content'),
    'text/plain',
    null
  )->>'ok',
  'true',
  'a text source can be committed through the protected RPCs'
);

reset role;

select is(
  (select status from public.sources where id = 'b1111111-1111-1111-1111-111111111111'),
  'ready',
  'the committed text source is ready'
);
select is(
  (
    select extracted_text
    from public.sources
    where id = 'b1111111-1111-1111-1111-111111111111'
  ),
  'Alpha content',
  'the committed text source keeps extracted text'
);
select is(
  (
    select content_version
    from public.sources
    where id = 'b1111111-1111-1111-1111-111111111111'
  ),
  1,
  'the first commit increments content_version'
);

-- Duplicate content is rejected within a study pack -------------------------
set local role service_role;

select set_config(
  'test.duplicate_first',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b2222222-2222-2222-2222-222222222222',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select set_config(
  'test.duplicate_first_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.duplicate_first')::uuid
  )->>'processing_token',
  true
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.duplicate_first')::uuid,
    current_setting('test.duplicate_first_token')::uuid,
    'Duplicate content',
    2,
    encode(sha256('Duplicate content'::bytea), 'hex'),
    octet_length('Duplicate content'),
    'text/plain',
    null
  )->>'ok',
  'true',
  'the first duplicate candidate commits'
);

select set_config(
  'test.duplicate_second',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b3333333-3333-3333-3333-333333333333',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select set_config(
  'test.duplicate_second_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.duplicate_second')::uuid
  )->>'processing_token',
  true
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.duplicate_second')::uuid,
    current_setting('test.duplicate_second_token')::uuid,
    'Duplicate content',
    2,
    encode(sha256('Duplicate content'::bytea), 'hex'),
    octet_length('Duplicate content'),
    'text/plain',
    null
  )->>'code',
  'duplicate_content',
  'a duplicate hash is rejected inside the same study pack'
);

reset role;

select is(
  (
    select failure_code
    from public.source_ingestion_attempts
    where id = current_setting('test.duplicate_second')::uuid
  ),
  'duplicate_content',
  'the duplicate attempt records a stable failure code'
);
select is(
  (select status from public.sources where id = 'b3333333-3333-3333-3333-333333333333'),
  'failed',
  'the duplicate create attempt leaves the source failed'
);

-- The unique index is a second line of defence against concurrent commits.
select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (user_id, study_pack_id, source_type, title, content_hash) values (''22222222-2222-2222-2222-222222222222'', ''a2222222-2222-2222-2222-222222222222'', ''text'', ''duplicate hash one'', repeat(''a'', 64))'
  ),
  '00000',
  'a fixture hash can be inserted for the unique-index check'
);
select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (user_id, study_pack_id, source_type, title, content_hash) values (''22222222-2222-2222-2222-222222222222'', ''a2222222-2222-2222-2222-222222222222'', ''text'', ''duplicate hash two'', repeat(''a'', 64))'
  ),
  '23505',
  'the unique content-hash index rejects a concurrent duplicate'
);

-- Upload, replacement, and token-fenced cleanup -----------------------------
set local role service_role;

select set_config(
  'test.upload_first',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b4444444-4444-4444-4444-444444444444',
    'create',
    true,
    'application/pdf',
    100,
    repeat('a', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);
select is(
  public.dawai_ingestion_mark_upload_staged(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_first')::uuid,
    100,
    repeat('a', 64),
    'application/pdf'
  )->>'ok',
  'true',
  'a verified upload is marked staged'
);
select set_config(
  'test.upload_first_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_first')::uuid
  )->>'processing_token',
  true
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_first')::uuid,
    current_setting('test.upload_first_token')::uuid,
    'PDF content',
    2,
    encode(sha256('PDF content'::bytea), 'hex'),
    100,
    'application/pdf',
    1
  )->>'ok',
  'true',
  'a document source can be committed'
);

-- Replacement stages a second object and retires the first one.
select set_config(
  'test.upload_replace',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b4444444-4444-4444-4444-444444444444',
    'replace',
    true,
    'application/pdf',
    120,
    repeat('b', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);
select is(
  public.dawai_ingestion_mark_upload_staged(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_replace')::uuid,
    120,
    repeat('b', 64),
    'application/pdf'
  )->>'ok',
  'true',
  'a replacement upload is marked staged'
);
select set_config(
  'test.upload_replace_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_replace')::uuid
  )->>'processing_token',
  true
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.upload_replace')::uuid,
    current_setting('test.upload_replace_token')::uuid,
    'Replacement PDF content',
    3,
    encode(sha256('Replacement PDF content'::bytea), 'hex'),
    120,
    'application/pdf',
    1
  )->>'content_version',
  '2',
  'a replacement increments content_version'
);

reset role;

select is(
  (select content_version from public.sources where id = 'b4444444-4444-4444-4444-444444444444'),
  2,
  'the replacement keeps the source id and increments its version'
);
select is(
  (
    select count(*)::integer
    from public.storage_cleanup_ledger
    where source_id = 'b4444444-4444-4444-4444-444444444444'
      and state = 'delete_pending'
  ),
  1,
  'the previous Storage object is queued for deletion'
);
select is(
  (
    select count(*)::integer
    from public.storage_cleanup_ledger
    where source_id = 'b4444444-4444-4444-4444-444444444444'
      and state = 'active'
  ),
  1,
  'the replacement keeps exactly one active Storage object'
);

-- A late signed-upload token can still recreate the object, so cleanup must wait
-- until delete_not_before even when the row is already delete_pending.
insert into public.storage_cleanup_ledger (
  user_id,
  object_path,
  state,
  byte_size,
  delete_not_before
) values (
  '99999999-9999-9999-9999-999999999999',
  '99999999-9999-9999-9999-999999999999/late-token/original',
  'delete_pending',
  1,
  clock_timestamp() + interval '1 hour'
);

set local role service_role;

select is(
  (
    select count(*)::integer
    from public.dawai_ingestion_claim_storage_cleanup(
      '99999999-9999-9999-9999-999999999999',
      10
    )
  ),
  0,
  'cleanup cannot run while a late signed-upload token is still valid'
);

reset role;

update public.storage_cleanup_ledger
set
  created_at = clock_timestamp() - interval '2 seconds',
  delete_not_before = clock_timestamp() - interval '1 second'
where user_id = '99999999-9999-9999-9999-999999999999';

set local role service_role;

select is(
  (
    select count(*)::integer
    from public.dawai_ingestion_claim_storage_cleanup(
      '99999999-9999-9999-9999-999999999999',
      10
    )
  ),
  1,
  'cleanup can claim the object after the signed-upload token expires'
);

reset role;

-- Cleanup cannot run before the signed-upload token expires.
update public.storage_cleanup_ledger
set
  created_at = clock_timestamp() - interval '2 seconds',
  delete_not_before = clock_timestamp() - interval '1 second'
where source_id = 'b4444444-4444-4444-4444-444444444444'
  and state = 'delete_pending';

set local role service_role;

select
  set_config('test.cleanup_claim', claim_token::text, true),
  set_config('test.cleanup_ledger', ledger_id::text, true)
from public.dawai_ingestion_claim_storage_cleanup(
  '11111111-1111-1111-1111-111111111111',
  10
);

select is(
  (select count(*)::integer from public.dawai_ingestion_claim_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    10
  )),
  0,
  'an active cleanup lease prevents a concurrent claim'
);
select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.cleanup_ledger')::uuid,
    gen_random_uuid(),
    true,
    'deleted',
    null
  )->>'code',
  'cleanup_not_claimed',
  'a stale claim token cannot complete cleanup'
);
select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.cleanup_ledger')::uuid,
    current_setting('test.cleanup_claim')::uuid,
    false,
    null,
    'storage_unavailable'
  )->>'state',
  'delete_pending',
  'an unverified deletion is requeued instead of being marked complete'
);

reset role;

select is(
  (
    select state
    from public.storage_cleanup_ledger
    where id = current_setting('test.cleanup_ledger')::uuid
  ),
  'delete_pending',
  'the unverified cleanup record remains in the ledger'
);

set local role service_role;

select set_config(
  'test.cleanup_claim_two',
  claim_token::text,
  true
)
from public.dawai_ingestion_claim_storage_cleanup(
  '11111111-1111-1111-1111-111111111111',
  10
);
select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.cleanup_ledger')::uuid,
    current_setting('test.cleanup_claim_two')::uuid,
    true,
    'missing',
    null
  )->>'state',
  'deleted',
  'a verified missing object completes cleanup'
);
select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.cleanup_ledger')::uuid,
    current_setting('test.cleanup_claim_two')::uuid,
    true,
    'deleted',
    null
  )->>'code',
  'cleanup_not_claimed',
  'repeated cleanup completion is rejected'
);

reset role;

select is(
  (
    select delete_verification
    from public.storage_cleanup_ledger
    where id = current_setting('test.cleanup_ledger')::uuid
  ),
  'missing',
  'the ledger preserves the verified Storage outcome'
);

-- Source deletion keeps the cleanup record and fences an interrupted claim.
set local role service_role;

select set_config(
  'test.delete_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b5555555-5555-5555-5555-555555555555',
    'create',
    true,
    'application/pdf',
    80,
    repeat('c', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);
select public.dawai_ingestion_mark_upload_staged(
  '11111111-1111-1111-1111-111111111111',
  current_setting('test.delete_attempt')::uuid,
  80,
  repeat('c', 64),
  'application/pdf'
);
select set_config(
  'test.delete_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.delete_attempt')::uuid
  )->>'processing_token',
  true
);
select public.dawai_ingestion_finalize_processing(
  '11111111-1111-1111-1111-111111111111',
  current_setting('test.delete_attempt')::uuid,
  current_setting('test.delete_token')::uuid,
  'Delete cleanup content',
  3,
  encode(sha256('Delete cleanup content'::bytea), 'hex'),
  80,
  'application/pdf',
  1
);

reset role;

delete from public.sources where id = 'b5555555-5555-5555-5555-555555555555';

select is(
  (
    select count(*)::integer
    from public.storage_cleanup_ledger
    where user_id = '11111111-1111-1111-1111-111111111111'
      and object_path like '%/b5555555-5555-5555-5555-555555555555/%'
      and source_id is null
      and attempt_id is null
      and state = 'delete_pending'
  ),
  1,
  'deleting a source preserves a detached cleanup record'
);

update public.storage_cleanup_ledger
set
  created_at = clock_timestamp() - interval '2 seconds',
  delete_not_before = clock_timestamp() - interval '1 second'
where user_id = '11111111-1111-1111-1111-111111111111'
  and object_path like '%/b5555555-5555-5555-5555-555555555555/%';

set local role service_role;

select
  set_config('test.interrupted_claim', claim_token::text, true),
  set_config('test.interrupted_ledger', ledger_id::text, true)
from public.dawai_ingestion_claim_storage_cleanup(
  '11111111-1111-1111-1111-111111111111',
  10
);

reset role;

-- Simulate a worker that died after claiming but before deleting.
update public.storage_cleanup_ledger
set delete_lease_until = clock_timestamp() - interval '1 second'
where user_id = '11111111-1111-1111-1111-111111111111'
  and object_path like '%/b5555555-5555-5555-5555-555555555555/%';

set local role service_role;

select set_config(
  'test.interrupted_claim_two',
  claim_token::text,
  true
)
from public.dawai_ingestion_claim_storage_cleanup(
  '11111111-1111-1111-1111-111111111111',
  10
);
select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.interrupted_ledger')::uuid,
    current_setting('test.interrupted_claim')::uuid,
    true,
    'deleted',
    null
  )->>'code',
  'cleanup_not_claimed',
  'a stale worker cannot complete a reclaimed cleanup'
);

reset role;

select is(
  (
    select state
    from public.storage_cleanup_ledger
    where user_id = '11111111-1111-1111-1111-111111111111'
      and object_path like '%/b5555555-5555-5555-5555-555555555555/%'
  ),
  'deleting',
  'the reclaimed cleanup remains in the deleting state'
);

set local role service_role;

select is(
  public.dawai_ingestion_complete_storage_cleanup(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.interrupted_ledger')::uuid,
    current_setting('test.interrupted_claim_two')::uuid,
    true,
    'deleted',
    null
  )->>'state',
  'deleted',
  'the new claim token completes the reclaimed cleanup'
);

reset role;

-- Upload reservation limit -------------------------------------------------
set local role service_role;

select set_config(
  'test.upload_limit_one',
  public.dawai_ingestion_reserve_attempt(
    '33333333-3333-3333-3333-333333333333',
    'c1111111-1111-1111-1111-111111111111',
    'create',
    true,
    'application/pdf',
    10,
    repeat('d', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);
select public.dawai_ingestion_reserve_attempt(
  '33333333-3333-3333-3333-333333333333',
  'c2222222-2222-2222-2222-222222222222',
  'create',
  true,
  'application/pdf',
    10,
    repeat('e', 64),
    now() + interval '1 hour'
);
select public.dawai_ingestion_reserve_attempt(
  '33333333-3333-3333-3333-333333333333',
  'c3333333-3333-3333-3333-333333333333',
  'create',
  true,
  'application/pdf',
    10,
    repeat('f', 64),
    now() + interval '1 hour'
);

select throws_ok(
  $$select public.dawai_ingestion_reserve_attempt(
    '33333333-3333-3333-3333-333333333333',
    'c4444444-4444-4444-4444-444444444444',
    'create',
    true,
    'application/pdf',
    10,
    repeat('0', 64),
    now() + interval '1 hour'
  )$$,
  'P0001',
  'upload_reservation_limit_reached',
  'a fourth outstanding upload reservation is rejected'
);
select is(
  public.dawai_ingestion_cancel_attempt(
    '33333333-3333-3333-3333-333333333333',
    current_setting('test.upload_limit_one')::uuid
  )->>'ok',
  'true',
  'cancelling a reservation frees an upload slot'
);
select is(
  public.dawai_ingestion_reserve_attempt(
    '33333333-3333-3333-3333-333333333333',
    'c4444444-4444-4444-4444-444444444444',
    'create',
    true,
    'application/pdf',
    10,
    repeat('0', 64),
    now() + interval '1 hour'
  )->>'status',
  'reserved',
  'a new reservation succeeds after one is cancelled'
);

reset role;

-- Staged-byte quota --------------------------------------------------------
insert into public.source_ingestion_attempts (
  id,
  user_id,
  source_id,
  attempt_kind,
  status,
  storage_path,
  mime_type,
  byte_size,
  file_sha256,
  requires_upload,
  upload_expires_at,
  processing_token,
  processing_started_at,
  processing_deadline
)
select
  gen_random_uuid(),
  '44444444-4444-4444-4444-444444444444',
  source.id,
  'create',
  'processing',
  '44444444-4444-4444-4444-444444444444/' || source.id::text || '/quota/original',
  'application/pdf',
  10485760,
  repeat('1', 64),
  true,
  now() + interval '1 hour',
  gen_random_uuid(),
  now(),
  now() + interval '60 seconds'
from public.sources as source
where source.id in (
  'd0000000-0000-0000-0000-000000000001',
  'd0000000-0000-0000-0000-000000000002',
  'd0000000-0000-0000-0000-000000000003',
  'd0000000-0000-0000-0000-000000000004',
  'd0000000-0000-0000-0000-000000000005',
  'd0000000-0000-0000-0000-000000000006',
  'd0000000-0000-0000-0000-000000000007',
  'd0000000-0000-0000-0000-000000000008',
  'd0000000-0000-0000-0000-000000000009',
  'd0000000-0000-0000-0000-000000000010'
);

insert into public.storage_cleanup_ledger (
  user_id,
  source_id,
  attempt_id,
  object_path,
  state,
  byte_size,
  delete_not_before
)
select
  attempt.user_id,
  attempt.source_id,
  attempt.id,
  attempt.storage_path,
  'staged',
  attempt.byte_size,
  attempt.upload_expires_at
from public.source_ingestion_attempts as attempt
where attempt.user_id = '44444444-4444-4444-4444-444444444444'
  and attempt.status = 'processing';

set local role service_role;

select throws_ok(
  $$select public.dawai_ingestion_reserve_attempt(
    '44444444-4444-4444-4444-444444444444',
    'd0000000-0000-0000-0000-000000000011',
    'create',
    true,
    'application/pdf',
    1,
    repeat('2', 64),
    now() + interval '1 hour'
  )$$,
  'P0001',
  'staged_storage_limit_reached',
  'the 100 MB staged-storage quota is enforced'
);

reset role;

-- Source limit and slot release --------------------------------------------
select throws_ok(
  $$insert into public.sources (user_id, study_pack_id, source_type, title, text_content)
    values (
      '44444444-4444-4444-4444-444444444444',
      'a4444444-4444-4444-4444-444444444444',
      'text',
      'Over source limit',
      'over limit'
    )$$,
  'P0001',
  'source_limit_reached',
  'an eleventh source is rejected'
);

delete from public.sources where id = 'd0000000-0000-0000-0000-000000000001';

select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (user_id, study_pack_id, source_type, title, text_content) values (''44444444-4444-4444-4444-444444444444'', ''a4444444-4444-4444-4444-444444444444'', ''text'', ''Freed source slot'', ''freed slot'')'
  ),
  '00000',
  'deleting a source frees a source slot'
);

-- Twenty-pack limit --------------------------------------------------------
insert into public.study_packs (id, user_id, title)
select
  gen_random_uuid(),
  '66666666-6666-6666-6666-666666666666',
  'Limit pack ' || value
from generate_series(1, 20) as value;

select throws_ok(
  $$insert into public.study_packs (user_id, title)
    values ('66666666-6666-6666-6666-666666666666', 'Over pack limit')$$,
  'P0001',
  'study_pack_limit_reached',
  'a twenty-first study pack is rejected'
);

delete from public.study_packs
where user_id = '66666666-6666-6666-6666-666666666666'
  and title = 'Limit pack 1';

select is(
  public.ingestion_test_sqlstate(
    'insert into public.study_packs (user_id, title) values (''66666666-6666-6666-6666-666666666666'', ''Freed pack slot'')'
  ),
  '00000',
  'deleting a pack frees a pack slot'
);

-- Processing-start rate limits --------------------------------------------
insert into public.source_ingestion_attempts (
  user_id,
  source_id,
  attempt_kind,
  status,
  mime_type,
  byte_size,
  requires_upload,
  processing_started_at,
  failure_code,
  failure_message
)
select
  '55555555-5555-5555-5555-555555555555',
  source.id,
  'create',
  'failed',
  'text/plain',
  10,
  false,
  now() - interval '10 minutes',
  'test_failed',
  'Test failure history.'
from public.sources as source
where source.id in (
  'e0000000-0000-0000-0000-000000000001',
  'e0000000-0000-0000-0000-000000000002',
  'e0000000-0000-0000-0000-000000000003',
  'e0000000-0000-0000-0000-000000000004',
  'e0000000-0000-0000-0000-000000000005',
  'e0000000-0000-0000-0000-000000000006',
  'e0000000-0000-0000-0000-000000000007',
  'e0000000-0000-0000-0000-000000000008',
  'e0000000-0000-0000-0000-000000000009',
  'e0000000-0000-0000-0000-000000000010'
);

insert into public.source_ingestion_attempts (
  id,
  user_id,
  source_id,
  attempt_kind,
  status,
  mime_type,
  byte_size,
  requires_upload,
  uploaded_at
)
values (
  'ea000000-0000-0000-0000-000000000011',
  '55555555-5555-5555-5555-555555555555',
  'e0000000-0000-0000-0000-000000000011',
  'create',
  'uploaded',
  'text/plain',
  10,
  false,
  now()
);

set local role service_role;

select throws_ok(
  $$select public.dawai_ingestion_begin_processing(
    '55555555-5555-5555-5555-555555555555',
    'ea000000-0000-0000-0000-000000000011'
  )$$,
  'P0001',
  'processing_rate_limit_user',
  'the per-user hourly processing-start limit is enforced'
);

reset role;

insert into public.source_ingestion_attempts (
  user_id,
  source_id,
  attempt_kind,
  status,
  mime_type,
  byte_size,
  requires_upload,
  processing_started_at,
  failure_code,
  failure_message
)
select
  '77777777-7777-7777-7777-777777777777',
  'f1111111-1111-1111-1111-111111111111',
  'create',
  'failed',
  'text/plain',
  10,
  false,
  now() - interval '10 minutes',
  'test_failed',
  'Test failure history.'
from generate_series(1, 3);

insert into public.source_ingestion_attempts (
  id,
  user_id,
  source_id,
  attempt_kind,
  status,
  mime_type,
  byte_size,
  requires_upload,
  uploaded_at
)
values (
  'fa000000-0000-0000-0000-000000000004',
  '77777777-7777-7777-7777-777777777777',
  'f1111111-1111-1111-1111-111111111111',
  'create',
  'uploaded',
  'text/plain',
  10,
  false,
  now()
);

set local role service_role;

select throws_ok(
  $$select public.dawai_ingestion_begin_processing(
    '77777777-7777-7777-7777-777777777777',
    'fa000000-0000-0000-0000-000000000004'
  )$$,
  'P0001',
  'processing_rate_limit_source',
  'the per-source hourly processing-start limit is enforced'
);

reset role;

-- One active processing attempt per source and token fencing ----------------
set local role service_role;

select set_config(
  'test.active_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b6666666-6666-6666-6666-666666666666',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select set_config(
  'test.active_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.active_attempt')::uuid
  )->>'processing_token',
  true
);

select throws_ok(
  $$select public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b6666666-6666-6666-6666-666666666666',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )$$,
  'P0001',
  'processing_in_progress',
  'a second attempt cannot start while one is processing'
);

reset role;

select is(
  public.ingestion_test_sqlstate(
    format(
      'insert into public.source_ingestion_attempts (user_id, source_id, attempt_kind, status, mime_type, byte_size, requires_upload, uploaded_at) values (%L, %L, ''create'', ''uploaded'', ''text/plain'', 10, false, now())',
      '11111111-1111-1111-1111-111111111111',
      'b6666666-6666-6666-6666-666666666666'
    )
  ),
  '23505',
  'the unique open-attempt index rejects a second open attempt'
);

set local role service_role;

select throws_ok(
  format(
    'select public.dawai_ingestion_finalize_processing(%L, %L, %L, %L, 2, %L, %s, %L, null)',
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.active_attempt'),
    gen_random_uuid(),
    'Active processing content',
    encode(sha256('Active processing content'::bytea), 'hex'),
    octet_length('Active processing content'),
    'text/plain'
  ),
  'P0001',
  'invalid_processing_token',
  'a stale processing token cannot commit content'
);
select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.active_attempt')::uuid,
    current_setting('test.active_token')::uuid,
    'Active processing content',
    3,
    encode(sha256('Active processing content'::bytea), 'hex'),
    octet_length('Active processing content'),
    'text/plain',
    null
  )->>'ok',
  'true',
  'the current processing token commits content'
);
select throws_ok(
  format(
    'select public.dawai_ingestion_fail_processing(%L, %L, %L, %L, %L)',
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.active_attempt'),
    current_setting('test.active_token'),
    'test_failed',
    'Test failure.'
  ),
  'P0001',
  'invalid_processing_token',
  'a completed attempt cannot be failed with its old token'
);

reset role;

-- Processing timeout and stale expiration ---------------------------------
set local role service_role;

select set_config(
  'test.timeout_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b7777777-7777-7777-7777-777777777777',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select set_config(
  'test.timeout_token',
  public.dawai_ingestion_begin_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.timeout_attempt')::uuid
  )->>'processing_token',
  true
);

reset role;

update public.source_ingestion_attempts
set
  processing_started_at = now() - interval '120 seconds',
  processing_deadline = now() - interval '60 seconds'
where id = current_setting('test.timeout_attempt')::uuid;

update public.sources
set
  processing_started_at = now() - interval '120 seconds',
  processing_deadline = now() - interval '60 seconds'
where id = 'b7777777-7777-7777-7777-777777777777';

set local role service_role;

select is(
  public.dawai_ingestion_finalize_processing(
    '11111111-1111-1111-1111-111111111111',
    current_setting('test.timeout_attempt')::uuid,
    current_setting('test.timeout_token')::uuid,
    'Timeout processing content',
    3,
    encode(sha256('Timeout processing content'::bytea), 'hex'),
    octet_length('Timeout processing content'),
    'text/plain',
    null
  )->>'code',
  'processing_timeout',
  'a commit after the processing deadline is rejected'
);

reset role;

select is(
  (
    select failure_code
    from public.source_ingestion_attempts
    where id = current_setting('test.timeout_attempt')::uuid
  ),
  'processing_timeout',
  'the timed-out attempt records processing_timeout'
);

set local role service_role;

select set_config(
  'test.stale_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b8888888-8888-8888-8888-888888888888',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )->>'attempt_id',
  true
);
select public.dawai_ingestion_begin_processing(
  '11111111-1111-1111-1111-111111111111',
  current_setting('test.stale_attempt')::uuid
);

reset role;

update public.source_ingestion_attempts
set
  processing_started_at = now() - interval '180 seconds',
  processing_deadline = now() - interval '120 seconds'
where id = current_setting('test.stale_attempt')::uuid;

update public.sources
set
  processing_started_at = now() - interval '180 seconds',
  processing_deadline = now() - interval '120 seconds'
where id = 'b8888888-8888-8888-8888-888888888888';

set local role service_role;

select is(
  public.dawai_ingestion_expire_stale_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b8888888-8888-8888-8888-888888888888'
  )->>'code',
  'processing_stale',
  'the stale-processing threshold expires an abandoned claim'
);

reset role;

select is(
  (
    select failure_code
    from public.source_ingestion_attempts
    where id = current_setting('test.stale_attempt')::uuid
  ),
  'processing_stale',
  'the stale attempt records processing_stale'
);

-- Abandoned reservation expiry --------------------------------------------
set local role service_role;

select set_config(
  'test.abandoned_attempt',
  public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'b9999999-9999-9999-9999-999999999999',
    'create',
    true,
    'application/pdf',
    50,
    repeat('3', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);

reset role;

update public.source_ingestion_attempts
set
  created_at = now() - interval '25 hours',
  upload_expires_at = now() - interval '24 hours'
where id = current_setting('test.abandoned_attempt')::uuid;

update public.storage_cleanup_ledger
set
  created_at = now() - interval '25 hours',
  delete_not_before = now() - interval '24 hours'
where attempt_id = current_setting('test.abandoned_attempt')::uuid;

set local role service_role;

select is(
  public.dawai_ingestion_expire_abandoned_attempts(
    '11111111-1111-1111-1111-111111111111',
    10
  )->>'expired_count',
  '1',
  'the 24-hour abandoned-reservation sweep expires the reservation'
);

reset role;

select is(
  (
    select failure_code
    from public.source_ingestion_attempts
    where id = current_setting('test.abandoned_attempt')::uuid
  ),
  'reservation_expired',
  'the abandoned attempt records reservation_expired'
);
select is(
  (
    select state
    from public.storage_cleanup_ledger
    where attempt_id = current_setting('test.abandoned_attempt')::uuid
  ),
  'delete_pending',
  'the abandoned object remains in the cleanup ledger'
);

-- RLS and least-privilege grants -------------------------------------------
set local role authenticated;
select set_config(
  'request.jwt.claim.sub',
  '11111111-1111-1111-1111-111111111111',
  true
);
select set_config(
  'request.jwt.claims',
  '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}',
  true
);

select ok(
  (select count(id) from public.source_ingestion_attempts) > 0,
  'A can read their own attempts'
);
select is(
  (
    select count(id)::integer
    from public.source_ingestion_attempts
    where user_id = '22222222-2222-2222-2222-222222222222'
  ),
  0,
  'A cannot read B attempts'
);
select ok(
  (select count(id) from public.storage_cleanup_ledger) > 0,
  'A can read their own cleanup ledger'
);
select is(
  (
    select count(id)::integer
    from public.storage_cleanup_ledger
    where user_id = '22222222-2222-2222-2222-222222222222'
  ),
  0,
  'A cannot read B cleanup ledger'
);
select is(
  public.ingestion_test_sqlstate(
    'select processing_token from public.source_ingestion_attempts'
  ),
  '42501',
  'authenticated callers cannot read live processing tokens'
);
select is(
  (
    select count(*)::integer
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'sources'
      and column_name = 'processing_token'
  ),
  0,
  'sources no longer stores a redundant processing token'
);
select is(
  public.ingestion_test_sqlstate('select processing_token from public.sources'),
  '42703',
  'authenticated callers cannot select a source processing token'
);
select is(
  public.ingestion_test_sqlstate(
    'select delete_claim_token from public.storage_cleanup_ledger'
  ),
  '42501',
  'authenticated callers cannot read cleanup claim tokens'
);

select is(
  public.ingestion_test_sqlstate(
    'insert into public.source_ingestion_attempts (user_id, source_id, attempt_kind, status, mime_type, byte_size, requires_upload, uploaded_at) values (''11111111-1111-1111-1111-111111111111'', ''b1111111-1111-1111-1111-111111111111'', ''create'', ''uploaded'', ''text/plain'', 10, false, now())'
  ),
  '42501',
  'authenticated callers cannot insert attempts'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.source_ingestion_attempts set status = ''failed'' where user_id = ''11111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot update attempts'
);
select is(
  public.ingestion_test_sqlstate(
    'delete from public.source_ingestion_attempts where user_id = ''11111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot delete attempts'
);
select is(
  public.ingestion_test_sqlstate(
    'insert into public.storage_cleanup_ledger (user_id, object_path) values (''11111111-1111-1111-1111-111111111111'', ''manual/path'')'
  ),
  '42501',
  'authenticated callers cannot insert cleanup records'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.storage_cleanup_ledger set state = ''deleted'' where user_id = ''11111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot update cleanup records'
);
select is(
  public.ingestion_test_sqlstate(
    'delete from public.storage_cleanup_ledger where user_id = ''11111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot delete cleanup records'
);
select is(
  public.ingestion_test_sqlstate('select * from public.ingestion_limits'),
  '42501',
  'authenticated callers cannot read ingestion limits'
);

select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (study_pack_id, source_type, title, status) values (''a1111111-1111-1111-1111-111111111111'', ''text'', ''protected status'', ''ready'')'
  ),
  '42501',
  'authenticated callers cannot set source status'
);
select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (study_pack_id, source_type, title, storage_path) values (''a1111111-1111-1111-1111-111111111111'', ''document'', ''protected path'', ''user/path'')'
  ),
  '42501',
  'authenticated callers cannot set a source storage path'
);
select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (study_pack_id, source_type, title, extracted_text) values (''a1111111-1111-1111-1111-111111111111'', ''text'', ''protected text'', ''x'')'
  ),
  '42501',
  'authenticated callers cannot set extracted text'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.sources set status = ''ready'' where id = ''b1111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot update source status'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.sources set extracted_text = ''x'' where id = ''b1111111-1111-1111-1111-111111111111'''
  ),
  '42501',
  'authenticated callers cannot update extracted text'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.sources set storage_path = ''x'' where id = ''b4444444-4444-4444-4444-444444444444'''
  ),
  '42501',
  'authenticated callers cannot update a source storage path'
);
select is(
  public.ingestion_test_sqlstate(
    'insert into public.sources (study_pack_id, source_type, title, metadata, text_content) values (''a1111111-1111-1111-1111-111111111111'', ''text'', ''Allowed source'', ''{"language":"en"}'', ''Allowed content'')'
  ),
  '00000',
  'authenticated callers can insert a source with allowed columns'
);
select is(
  public.ingestion_test_sqlstate(
    'update public.sources set title = ''Allowed update'', metadata = ''{"language":"fr"}'' where id = ''b1111111-1111-1111-1111-111111111111'''
  ),
  '00000',
  'authenticated callers can update title and metadata'
);

select is(
  public.ingestion_test_sqlstate(
    'select public.dawai_ingestion_reserve_attempt(''11111111-1111-1111-1111-111111111111'', ''b1111111-1111-1111-1111-111111111111'', ''create'', false, ''text/plain'', null, null, null)'
  ),
  '42501',
  'authenticated callers cannot execute ingestion RPCs'
);

set local role anon;
select is(
  public.ingestion_test_sqlstate('select * from public.source_ingestion_attempts'),
  '42501',
  'anonymous callers cannot read attempts'
);
select is(
  public.ingestion_test_sqlstate('select * from public.storage_cleanup_ledger'),
  '42501',
  'anonymous callers cannot read cleanup records'
);
select is(
  public.ingestion_test_sqlstate('select * from public.ingestion_limits'),
  '42501',
  'anonymous callers cannot read ingestion limits'
);
select is(
  public.ingestion_test_sqlstate(
    'select public.dawai_ingestion_claim_storage_cleanup(''11111111-1111-1111-1111-111111111111'', 10)'
  ),
  '42501',
  'anonymous callers cannot execute cleanup RPCs'
);

reset role;

-- Cross-user RPC access and actor validation -------------------------------
set local role service_role;

select throws_ok(
  $$select public.dawai_ingestion_reserve_attempt(
    '11111111-1111-1111-1111-111111111111',
    'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )$$,
  'P0001',
  'source_not_found',
  'a server adapter cannot reserve an attempt for another user source'
);
select throws_ok(
  $$select public.dawai_ingestion_reserve_attempt(
    '00000000-0000-0000-0000-000000000000',
    'b1111111-1111-1111-1111-111111111111',
    'create',
    false,
    'text/plain',
    null,
    null,
    null
  )$$,
  '28000',
  'invalid_actor',
  'an unknown actor is rejected before any work starts'
);

reset role;

-- Account deletion leaves a detached ledger record for later draining. -----
set local role service_role;

select set_config(
  'test.account_attempt',
  public.dawai_ingestion_reserve_attempt(
    '88888888-8888-8888-8888-888888888888',
    'f9999999-9999-9999-9999-999999999999',
    'create',
    true,
    'application/pdf',
    60,
    repeat('4', 64),
    now() + interval '1 hour'
  )->>'attempt_id',
  true
);
select public.dawai_ingestion_mark_upload_staged(
  '88888888-8888-8888-8888-888888888888',
  current_setting('test.account_attempt')::uuid,
  60,
  repeat('4', 64),
  'application/pdf'
);

reset role;

delete from auth.users where id = '88888888-8888-8888-8888-888888888888';

select is(
  (
    select count(*)::integer
    from public.storage_cleanup_ledger
    where user_id = '88888888-8888-8888-8888-888888888888'
      and source_id is null
      and attempt_id is null
      and state = 'delete_pending'
  ),
  1,
  'account deletion leaves a detached cleanup record'
);

set local role service_role;

select throws_ok(
  $$select public.dawai_ingestion_claim_storage_cleanup(
    '88888888-8888-8888-8888-888888888888',
    10
  )$$,
  '28000',
  'invalid_actor',
  'cleanup for a deleted account requires a separate draining path'
);

reset role;

-- Storage bucket boundary --------------------------------------------------

-- The client-access policy detector, kept in sync with
-- supabase/scripts/verify_storage_source_files.sql. It flags PERMISSIVE
-- policies on storage.objects that anon or authenticated can reach: directly,
-- through inherited roles, or through PUBLIC (oid 0 in the policy role list).
-- RESTRICTIVE policies cannot grant access and are therefore ignored.
create temporary view _client_access_policies as
with recursive client_roles(roleid) as (
  select r.oid from pg_roles r where r.rolname in ('anon', 'authenticated')
  union
  select am.roleid
  from client_roles cr
  join pg_auth_members am on am.member = cr.roleid
)
select p.polname
from pg_policy p
join pg_class class on class.oid = p.polrelid
join pg_namespace namespace on namespace.oid = class.relnamespace
where namespace.nspname = 'storage'
  and class.relname = 'objects'
  and p.polpermissive
  and (
    0 = any (p.polroles)
    or exists (
      select 1
      from unnest(p.polroles) as polrole(roleid)
      where polrole.roleid in (select roleid from client_roles)
    )
  );

select is(
  (select public from storage.buckets where id = 'source-files'),
  false,
  'the source-files bucket is private'
);
select is(
  (select file_size_limit from storage.buckets where id = 'source-files'),
  10485760::bigint,
  'the source-files bucket enforces the 10 MiB file limit'
);
select is(
  (
    select allowed_mime_types = array[
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ]::text[]
    from storage.buckets where id = 'source-files'
  ),
  true,
  'the source-files bucket allow-list matches PDF, DOCX, and TXT'
);
select is(
  (
    select class.relrowsecurity
    from pg_class class
    join pg_namespace namespace on namespace.oid = class.relnamespace
    where namespace.nspname = 'storage'
      and class.relname = 'objects'
      and class.relkind = 'r'
  ),
  true,
  'storage.objects has row level security enabled'
);
select is(
  (select count(*)::int from _client_access_policies),
  0,
  'no client-access Storage policies exist (default-deny)'
);

-- Regression: an unexpected permissive client policy must be detected, and the
-- verification must raise. This exercises the ownership path on storage.objects;
-- in the embedded harness the bootstrap `postgres` role owns storage.objects.
create policy client_access_regression
  on storage.objects
  for select
  to authenticated
  using (bucket_id = 'source-files');

select is(
  (select count(*)::int from _client_access_policies),
  1,
  'regression: an introduced permissive client policy is detected'
);
select throws_ok(
  $test$
    do $block$
    declare
      v_offenders text;
    begin
      select string_agg(polname, ', ' order by polname)
      into v_offenders
      from _client_access_policies;
      if v_offenders is not null then
        raise exception 'unexpected client-access Storage policies: %', v_offenders;
      end if;
    end;
    $block$;
  $test$,
  null,
  'unexpected client-access Storage policies: client_access_regression',
  'regression: verification raises when a permissive client policy is introduced'
);
drop policy client_access_regression on storage.objects;

select is(
  (select count(*)::int from _client_access_policies),
  0,
  'regression: removing the permissive policy restores default-deny'
);

select * from finish();
rollback;
