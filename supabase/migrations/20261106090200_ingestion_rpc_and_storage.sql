-- Task 004 Phase 2A draft: server-only ingestion RPCs and private Storage boundary.
--
-- These functions are security-definer endpoints for the trusted server adapter.
-- The adapter MUST resolve the authenticated user server-side and pass that
-- verified id as p_actor_id. Execute is granted only to service_role; the
-- publishable/anon and authenticated roles cannot call these functions directly.
-- The service-role key remains server-only and must never reach the browser,
-- logs, or client bundles.
--
-- Signed upload/download URLs are bearer tokens. Never log them, never use
-- x-upsert:true, and validate the downloaded object's size and SHA-256 before
-- calling mark_upload_staged/finalize.

create or replace function public.dawai_ingestion_assert_actor(p_actor_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_actor_id is null or not exists (
    select 1 from auth.users where id = p_actor_id
  ) then
    raise exception using
      errcode = '28000',
      message = 'invalid_actor';
  end if;
end;
$$;

-- Shared lock order for user-scoped limits: user advisory lock first, then the
-- source row, then the attempt row. This serializes reservation/quota checks and
-- processing-rate checks without deadlocking against finalize/fail/cancel.
create or replace function public.dawai_ingestion_lock_user_limits(p_actor_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(
    hashtextextended('dawai:user-limits:' || p_actor_id::text, 0)
  );
end;
$$;

create or replace function public.dawai_ingestion_queue_attempt_cleanup_internal(
  p_attempt_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.storage_cleanup_ledger
  set
    state = 'delete_pending',
    delete_requested_at = coalesce(delete_requested_at, now()),
    delete_lease_until = null,
    delete_claim_token = null,
    updated_at = now()
  where attempt_id = p_attempt_id
    and state in ('reserved', 'staged', 'active', 'deleting');
end;
$$;

create or replace function public.dawai_ingestion_fail_attempt_internal(
  p_attempt_id uuid,
  p_code text,
  p_message text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_code text := coalesce(nullif(btrim(p_code), ''), 'processing_failed');
  v_message text := coalesce(
    nullif(btrim(p_message), ''),
    'Source processing failed.'
  );
begin
  -- Keep processing_started_at: it is the immutable per-user/per-source hourly
  -- rate-limit history. Only the live token and deadline are cleared.
  update public.source_ingestion_attempts
  set
    status = 'failed',
    failure_code = left(v_code, 64),
    failure_message = left(v_message, 2000),
    processing_token = null,
    processing_deadline = null,
    updated_at = now()
  where id = p_attempt_id;

  update public.sources as source
  set
    status = 'failed',
    failure_message = left(v_message, 2000),
    processing_started_at = null,
    processing_deadline = null,
    updated_at = now()
  from public.source_ingestion_attempts as attempt
  where attempt.id = p_attempt_id
    and source.id = attempt.source_id
    and source.user_id = attempt.user_id
    and source.status in ('pending', 'processing');

  perform public.dawai_ingestion_queue_attempt_cleanup_internal(p_attempt_id);
end;
$$;

-- Reserve an attempt. File sources receive a server-generated private object
-- path, the signed-upload token expiry, and a reserved cleanup-ledger row. Text
-- and HTML sources skip upload and start at 'uploaded'.
create or replace function public.dawai_ingestion_reserve_attempt(
  p_actor_id uuid,
  p_source_id uuid,
  p_attempt_kind text,
  p_requires_upload boolean,
  p_mime_type text,
  p_byte_size bigint,
  p_file_sha256 text,
  p_upload_expires_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.sources%rowtype;
  v_open public.source_ingestion_attempts%rowtype;
  v_open_found boolean := false;
  v_limits public.ingestion_limits%rowtype;
  v_attempt_id uuid := gen_random_uuid();
  v_object_path text;
  v_attempt_status text;
  v_outstanding_uploads integer;
  v_staged_bytes bigint;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  if p_attempt_kind is null or p_attempt_kind not in ('create', 'replace') then
    raise exception using errcode = 'P0001', message = 'invalid_attempt_kind';
  end if;

  if p_requires_upload is null then
    raise exception using errcode = 'P0001', message = 'invalid_upload_mode';
  end if;

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  if p_requires_upload then
    if p_upload_expires_at is null
      or p_upload_expires_at <= now()
      or p_upload_expires_at > now() + v_limits.max_upload_token_ttl + interval '5 minutes'
    then
      raise exception using errcode = 'P0001', message = 'invalid_upload_expiry';
    end if;
  elsif p_upload_expires_at is not null then
    raise exception using errcode = 'P0001', message = 'invalid_upload_expiry';
  end if;

  -- User-level reservation/quota checks must serialize before the source row is
  -- locked. This is the same user-first order used by pack/source insert guards
  -- and begin_processing.
  perform public.dawai_ingestion_lock_user_limits(p_actor_id);

  select *
  into v_source
  from public.sources
  where id = p_source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_open
  from public.source_ingestion_attempts
  where source_id = p_source_id
    and status in ('reserved', 'uploaded', 'processing')
  for update;

  v_open_found := found;

  if v_open_found then
    if v_open.status = 'processing'
      and v_open.processing_started_at is not null
      and now() > v_open.processing_started_at + v_limits.stale_processing_threshold
    then
      perform public.dawai_ingestion_fail_attempt_internal(
        v_open.id,
        'processing_stale',
        'Processing did not finish within the stale threshold.'
      );

      v_open_found := false;

      select *
      into v_source
      from public.sources
      where id = p_source_id and user_id = p_actor_id
      for update;
    elsif v_open.status in ('reserved', 'uploaded')
      and now() > v_open.created_at + v_limits.abandoned_reservation_ttl
    then
      perform public.dawai_ingestion_fail_attempt_internal(
        v_open.id,
        'reservation_expired',
        'The upload reservation expired before processing started.'
      );

      v_open_found := false;

      select *
      into v_source
      from public.sources
      where id = p_source_id and user_id = p_actor_id
      for update;
    elsif v_open.status = 'processing' then
      raise exception using errcode = 'P0001', message = 'processing_in_progress';
    else
      raise exception using errcode = 'P0001', message = 'attempt_in_progress';
    end if;
  end if;

  -- A source marked processing with no open attempt is inconsistent. Recover it
  -- as failed rather than leaving the source permanently stuck.
  if v_source.status = 'processing' and not v_open_found then
    update public.sources
    set
      status = 'failed',
      failure_message = 'Processing was interrupted.',
      processing_started_at = null,
      processing_deadline = null,
      updated_at = now()
    where id = p_source_id;

    select *
    into v_source
    from public.sources
    where id = p_source_id and user_id = p_actor_id
    for update;
  end if;

  if p_attempt_kind = 'create' and v_source.status not in ('pending', 'failed') then
    raise exception using errcode = 'P0001', message = 'source_not_creatable';
  end if;

  if p_attempt_kind = 'replace' and v_source.status <> 'ready' then
    raise exception using errcode = 'P0001', message = 'source_not_replaceable';
  end if;

  if v_source.source_type not in ('document', 'text', 'webpage') then
    raise exception using errcode = 'P0001', message = 'unsupported_source_type';
  end if;

  if p_requires_upload and v_source.source_type <> 'document' then
    raise exception using errcode = 'P0001', message = 'upload_not_allowed';
  end if;

  if not p_requires_upload and v_source.source_type = 'document' then
    raise exception using errcode = 'P0001', message = 'upload_required';
  end if;

  if v_source.source_type = 'text'
    and (v_source.text_content is null or btrim(v_source.text_content) = '')
  then
    raise exception using errcode = 'P0001', message = 'source_locator_missing';
  end if;

  if v_source.source_type = 'webpage'
    and (v_source.source_url is null or btrim(v_source.source_url) = '')
  then
    raise exception using errcode = 'P0001', message = 'source_locator_missing';
  end if;

  if p_mime_type is null or char_length(btrim(p_mime_type)) not between 1 and 255 then
    raise exception using errcode = 'P0001', message = 'invalid_mime_type';
  end if;

  if v_source.source_type = 'document' then
    if p_mime_type not in (
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    ) then
      raise exception using errcode = 'P0001', message = 'unsupported_mime_type';
    end if;
  elsif v_source.source_type = 'text' then
    if p_mime_type <> 'text/plain' then
      raise exception using errcode = 'P0001', message = 'unsupported_mime_type';
    end if;
  elsif v_source.source_type = 'webpage' then
    if p_mime_type <> 'text/html' then
      raise exception using errcode = 'P0001', message = 'unsupported_mime_type';
    end if;
  end if;

  if p_requires_upload then
    if p_byte_size is null or p_byte_size < 1 or p_byte_size > 10485760 then
      raise exception using errcode = 'P0001', message = 'invalid_byte_size';
    end if;

    if p_file_sha256 is null or p_file_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = 'P0001', message = 'invalid_file_sha256';
    end if;

    select count(*)::integer
    into v_outstanding_uploads
    from public.source_ingestion_attempts
    where user_id = p_actor_id
      and requires_upload
      and status in ('reserved', 'uploaded');

    if v_outstanding_uploads >= v_limits.max_outstanding_upload_reservations_per_user then
      raise exception using errcode = 'P0001', message = 'upload_reservation_limit_reached';
    end if;

    select coalesce(sum(ledger.byte_size), 0)::bigint
    into v_staged_bytes
    from public.storage_cleanup_ledger as ledger
    where ledger.user_id = p_actor_id
      and ledger.state in ('reserved', 'staged')
      and ledger.byte_size is not null;

    if v_staged_bytes + p_byte_size > v_limits.max_outstanding_staged_bytes_per_user then
      raise exception using errcode = 'P0001', message = 'staged_storage_limit_reached';
    end if;

    v_object_path := p_actor_id::text || '/' || p_source_id::text || '/' ||
      v_attempt_id::text || '/original';
    v_attempt_status := 'reserved';
  else
    if p_byte_size is not null and (p_byte_size < 1 or p_byte_size > 10485760) then
      raise exception using errcode = 'P0001', message = 'invalid_byte_size';
    end if;

    if p_file_sha256 is not null and p_file_sha256 !~ '^[0-9a-f]{64}$' then
      raise exception using errcode = 'P0001', message = 'invalid_file_sha256';
    end if;

    v_attempt_status := 'uploaded';
  end if;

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
    uploaded_at
  ) values (
    v_attempt_id,
    p_actor_id,
    p_source_id,
    p_attempt_kind,
    v_attempt_status,
    v_object_path,
    p_mime_type,
    p_byte_size,
    p_file_sha256,
    p_requires_upload,
    p_upload_expires_at,
    case when p_requires_upload then null else now() end
  );

  if p_requires_upload then
    insert into public.storage_cleanup_ledger (
      user_id,
      source_id,
      attempt_id,
      object_path,
      state,
      byte_size,
      delete_not_before
    ) values (
      p_actor_id,
      p_source_id,
      v_attempt_id,
      v_object_path,
      'reserved',
      p_byte_size,
      p_upload_expires_at
    );
  end if;

  if v_source.status = 'failed' then
    update public.sources
    set
      status = 'pending',
      failure_message = null,
      updated_at = now()
    where id = p_source_id;
  end if;

  return jsonb_build_object(
    'attempt_id', v_attempt_id,
    'object_path', v_object_path,
    'status', v_attempt_status,
    'upload_expires_at', p_upload_expires_at,
    'delete_not_before', p_upload_expires_at
  );
end;
$$;

comment on function public.dawai_ingestion_reserve_attempt(uuid, uuid, text, boolean, text, bigint, text, timestamptz) is
  'Reserves one owner-scoped attempt under user/source locks, enforces upload and staged-byte limits, and records the upload token expiry.';

-- The server uploads directly to Storage with x-upsert:false, downloads the
-- object, and verifies these values before this call. A mismatch fails the
-- attempt and queues the object for deletion instead of trusting the client.
create or replace function public.dawai_ingestion_mark_upload_staged(
  p_actor_id uuid,
  p_attempt_id uuid,
  p_actual_byte_size bigint,
  p_actual_sha256 text,
  p_actual_mime_type text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.source_ingestion_attempts%rowtype;
  v_source public.sources%rowtype;
  v_limits public.ingestion_limits%rowtype;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  if p_actual_byte_size is null or p_actual_byte_size < 1 or p_actual_byte_size > 10485760 then
    raise exception using errcode = 'P0001', message = 'invalid_byte_size';
  end if;

  if p_actual_sha256 is null or p_actual_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'P0001', message = 'invalid_file_sha256';
  end if;

  if p_actual_mime_type is null
    or p_actual_mime_type not in (
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'text/plain'
    )
  then
    raise exception using errcode = 'P0001', message = 'unsupported_mime_type';
  end if;

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  -- Lock the source before the attempt so every ingestion RPC uses the same
  -- aggregate-root -> child lock order and cannot deadlock with finalize.
  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  select *
  into v_source
  from public.sources
  where id = v_attempt.source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  if v_attempt.status <> 'reserved'
    or not v_attempt.requires_upload
    or v_attempt.storage_path is null
  then
    raise exception using errcode = 'P0001', message = 'attempt_not_reserved_upload';
  end if;

  if now() > v_attempt.created_at + v_limits.abandoned_reservation_ttl then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'reservation_expired',
      'The upload reservation expired before the object was staged.'
    );
    return jsonb_build_object('ok', false, 'code', 'reservation_expired');
  end if;

  if v_attempt.byte_size is not null and p_actual_byte_size <> v_attempt.byte_size then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'upload_mismatch',
      'The uploaded file size did not match the reservation.'
    );
    return jsonb_build_object('ok', false, 'code', 'upload_mismatch');
  end if;

  if v_attempt.file_sha256 is not null and p_actual_sha256 <> v_attempt.file_sha256 then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'upload_mismatch',
      'The uploaded file hash did not match the reservation.'
    );
    return jsonb_build_object('ok', false, 'code', 'upload_mismatch');
  end if;

  if v_attempt.mime_type is not null and p_actual_mime_type <> v_attempt.mime_type then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'upload_mismatch',
      'The uploaded file type did not match the reservation.'
    );
    return jsonb_build_object('ok', false, 'code', 'upload_mismatch');
  end if;

  update public.source_ingestion_attempts
  set
    status = 'uploaded',
    byte_size = p_actual_byte_size,
    file_sha256 = p_actual_sha256,
    mime_type = p_actual_mime_type,
    uploaded_at = now(),
    updated_at = now()
  where id = p_attempt_id;

  update public.storage_cleanup_ledger
  set
    state = 'staged',
    byte_size = p_actual_byte_size,
    updated_at = now()
  where attempt_id = p_attempt_id and state = 'reserved';

  if not found then
    raise exception using errcode = 'P0001', message = 'cleanup_ledger_missing';
  end if;

  return jsonb_build_object('ok', true);
end;
$$;

comment on function public.dawai_ingestion_mark_upload_staged(uuid, uuid, bigint, text, text) is
  'Records verified uploaded-object metadata after the 24-hour reservation window; mismatches queue cleanup.';

create or replace function public.dawai_ingestion_begin_processing(
  p_actor_id uuid,
  p_attempt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.source_ingestion_attempts%rowtype;
  v_source public.sources%rowtype;
  v_limits public.ingestion_limits%rowtype;
  v_token uuid := gen_random_uuid();
  v_started_at timestamptz := now();
  v_deadline timestamptz;
  v_user_starts integer;
  v_source_starts integer;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  v_deadline := v_started_at + v_limits.processing_lease;

  -- Resolve the source before taking the user lock, then use the shared order:
  -- user lock -> source row -> attempt row. The user lock serializes the
  -- cross-source hourly rate check; the source row serializes the per-source
  -- check and the single-active-attempt invariant.
  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  perform public.dawai_ingestion_lock_user_limits(p_actor_id);

  select *
  into v_source
  from public.sources
  where id = v_attempt.source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  if v_attempt.status <> 'uploaded' then
    raise exception using errcode = 'P0001', message = 'attempt_not_uploaded';
  end if;

  if now() > v_attempt.created_at + v_limits.abandoned_reservation_ttl then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'reservation_expired',
      'The upload reservation expired before processing started.'
    );
    raise exception using errcode = 'P0001', message = 'reservation_expired';
  end if;

  if v_attempt.storage_path is not null and not exists (
    select 1
    from public.storage_cleanup_ledger
    where attempt_id = p_attempt_id and state = 'staged'
  ) then
    raise exception using errcode = 'P0001', message = 'upload_not_staged';
  end if;

  if v_source.status not in ('pending', 'failed', 'ready') then
    raise exception using errcode = 'P0001', message = 'invalid_source_state';
  end if;

  select count(*)::integer
  into v_user_starts
  from public.source_ingestion_attempts
  where user_id = p_actor_id
    and processing_started_at is not null
    and processing_started_at > now() - interval '1 hour';

  if v_user_starts >= v_limits.max_processing_starts_per_user_per_hour then
    raise exception using errcode = 'P0001', message = 'processing_rate_limit_user';
  end if;

  select count(*)::integer
  into v_source_starts
  from public.source_ingestion_attempts
  where source_id = v_source.id
    and processing_started_at is not null
    and processing_started_at > now() - interval '1 hour';

  if v_source_starts >= v_limits.max_processing_starts_per_source_per_hour then
    raise exception using errcode = 'P0001', message = 'processing_rate_limit_source';
  end if;

  update public.source_ingestion_attempts
  set
    status = 'processing',
    processing_token = v_token,
    processing_started_at = v_started_at,
    processing_deadline = v_deadline,
    updated_at = now()
  where id = p_attempt_id;

  if v_source.status <> 'ready' then
    update public.sources
    set
      status = 'processing',
      failure_message = null,
      processing_started_at = v_started_at,
      processing_deadline = v_deadline,
      updated_at = now()
    where id = v_source.id;
  end if;

  return jsonb_build_object(
    'processing_token', v_token,
    'processing_started_at', v_started_at,
    'processing_deadline', v_deadline
  );
end;
$$;

comment on function public.dawai_ingestion_begin_processing(uuid, uuid) is
  'Starts a configurable processing lease, enforces hourly user/source start limits, and leaves ready replacement content visible.';

create or replace function public.dawai_ingestion_finalize_processing(
  p_actor_id uuid,
  p_attempt_id uuid,
  p_processing_token uuid,
  p_extracted_text text,
  p_word_count integer,
  p_content_hash text,
  p_byte_size bigint,
  p_mime_type text,
  p_page_count integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.source_ingestion_attempts%rowtype;
  v_source public.sources%rowtype;
  v_content_version integer;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  -- Lock the source before the attempt so every ingestion RPC uses the same
  -- aggregate-root -> child lock order and cannot deadlock with reserve.
  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  select *
  into v_source
  from public.sources
  where id = v_attempt.source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  if v_attempt.status <> 'processing'
    or v_attempt.processing_token is distinct from p_processing_token
  then
    raise exception using errcode = 'P0001', message = 'invalid_processing_token';
  end if;

  if now() > v_attempt.processing_deadline then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'processing_timeout',
      'Source processing exceeded its deadline.'
    );
    return jsonb_build_object('ok', false, 'code', 'processing_timeout');
  end if;

  if v_attempt.attempt_kind = 'replace' and v_source.status <> 'ready' then
    raise exception using errcode = 'P0001', message = 'invalid_source_state';
  end if;

  if v_attempt.attempt_kind = 'create' and v_source.status <> 'processing' then
    raise exception using errcode = 'P0001', message = 'invalid_source_state';
  end if;

  if v_source.source_type = 'text'
    and (v_source.text_content is null or btrim(v_source.text_content) = '')
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The text source has no pasted content.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if v_source.source_type = 'webpage'
    and (v_source.source_url is null or btrim(v_source.source_url) = '')
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The web source has no URL.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if p_extracted_text is null
    or char_length(p_extracted_text) < 1
    or char_length(p_extracted_text) > 100000
    or char_length(btrim(p_extracted_text)) < 1
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The extracted text is empty or exceeds the character limit.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if p_word_count is null or p_word_count < 0 then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The word count is invalid.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if p_content_hash is null or p_content_hash !~ '^[0-9a-f]{64}$' then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The content hash is invalid.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if p_byte_size is null or p_byte_size < 1 or p_byte_size > 10485760 then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The source size is invalid.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if v_source.source_type not in ('document', 'text', 'webpage')
    or p_mime_type is null
    or (v_attempt.mime_type is not null and p_mime_type <> v_attempt.mime_type)
    or (
      v_source.source_type = 'document'
      and p_mime_type not in (
        'application/pdf',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'text/plain'
      )
    )
    or (v_source.source_type = 'text' and p_mime_type <> 'text/plain')
    or (v_source.source_type = 'webpage' and p_mime_type <> 'text/html')
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The source type or MIME type is invalid.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if p_mime_type = 'application/pdf' then
    if p_page_count is null or p_page_count < 1 or p_page_count > 500 then
      perform public.dawai_ingestion_fail_attempt_internal(
        p_attempt_id,
        'invalid_result',
        'The PDF page count is invalid.'
      );
      return jsonb_build_object('ok', false, 'code', 'invalid_result');
    end if;
  elsif p_page_count is not null then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'A page count is only valid for PDF sources.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if v_source.source_type = 'document' and v_attempt.storage_path is null then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'invalid_result',
      'The document has no staged Storage object.'
    );
    return jsonb_build_object('ok', false, 'code', 'invalid_result');
  end if;

  if v_attempt.storage_path is not null and not exists (
    select 1
    from public.storage_cleanup_ledger
    where attempt_id = p_attempt_id and state = 'staged'
  ) then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'cleanup_ledger_missing',
      'The staged Storage object is not tracked for cleanup.'
    );
    return jsonb_build_object('ok', false, 'code', 'cleanup_ledger_missing');
  end if;

  if exists (
    select 1
    from public.sources
    where study_pack_id = v_source.study_pack_id
      and content_hash = p_content_hash
      and id <> v_source.id
  ) then
    perform public.dawai_ingestion_fail_attempt_internal(
      p_attempt_id,
      'duplicate_content',
      'This study pack already contains the same extracted text.'
    );
    return jsonb_build_object('ok', false, 'code', 'duplicate_content');
  end if;

  begin
    update public.sources
    set
      status = 'ready',
      failure_message = null,
      extracted_text = p_extracted_text,
      word_count = p_word_count,
      content_hash = p_content_hash,
      mime_type = p_mime_type,
      byte_size = p_byte_size,
      page_count = p_page_count,
      storage_path = case
        when v_source.source_type = 'document' then v_attempt.storage_path
        else v_source.storage_path
      end,
      content_version = v_source.content_version + 1,
      active_attempt_id = p_attempt_id,
      processing_started_at = null,
      processing_deadline = null,
      updated_at = now()
    where id = v_source.id and user_id = p_actor_id
    returning content_version into v_content_version;
  exception
    when unique_violation then
      perform public.dawai_ingestion_fail_attempt_internal(
        p_attempt_id,
        'duplicate_content',
        'This study pack already contains the same extracted text.'
      );
      return jsonb_build_object('ok', false, 'code', 'duplicate_content');
    when check_violation then
      perform public.dawai_ingestion_fail_attempt_internal(
        p_attempt_id,
        'source_constraint',
        'The source failed a database constraint during commit.'
      );
      return jsonb_build_object('ok', false, 'code', 'source_constraint');
  end;

  update public.storage_cleanup_ledger
  set
    state = 'delete_pending',
    delete_requested_at = coalesce(delete_requested_at, now()),
    delete_lease_until = null,
    updated_at = now()
  where source_id = v_source.id
    and state = 'active'
    and attempt_id is distinct from p_attempt_id;

  update public.source_ingestion_attempts
  set
    status = 'ready',
    extracted_text = p_extracted_text,
    word_count = p_word_count,
    content_hash = p_content_hash,
    byte_size = p_byte_size,
    mime_type = p_mime_type,
    page_count = p_page_count,
    failure_code = null,
    failure_message = null,
    processing_token = null,
    processing_deadline = null,
    updated_at = now()
  where id = p_attempt_id;

  update public.storage_cleanup_ledger
  set
    state = 'active',
    byte_size = p_byte_size,
    updated_at = now()
  where attempt_id = p_attempt_id and state = 'staged';

  return jsonb_build_object(
    'ok', true,
    'content_version', v_content_version
  );
end;
$$;

comment on function public.dawai_ingestion_finalize_processing(uuid, uuid, uuid, text, integer, text, bigint, text, integer) is
  'Atomically commits one extracted result, enforces duplicate hashes, and retires the previous Storage object.';

create or replace function public.dawai_ingestion_fail_processing(
  p_actor_id uuid,
  p_attempt_id uuid,
  p_processing_token uuid,
  p_failure_code text,
  p_failure_message text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.source_ingestion_attempts%rowtype;
  v_source public.sources%rowtype;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  -- Lock the source before the attempt so every ingestion RPC uses the same
  -- aggregate-root -> child lock order and cannot deadlock with finalize.
  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  select *
  into v_source
  from public.sources
  where id = v_attempt.source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  if v_attempt.status <> 'processing'
    or v_attempt.processing_token is distinct from p_processing_token
  then
    raise exception using errcode = 'P0001', message = 'invalid_processing_token';
  end if;

  perform public.dawai_ingestion_fail_attempt_internal(
    p_attempt_id,
    p_failure_code,
    p_failure_message
  );

  return jsonb_build_object('ok', true);
end;
$$;

comment on function public.dawai_ingestion_fail_processing(uuid, uuid, uuid, text, text) is
  'Fails a processing attempt with a safe code/message and queues its staged object for deletion.';

create or replace function public.dawai_ingestion_expire_stale_attempt(
  p_actor_id uuid,
  p_source_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_source public.sources%rowtype;
  v_open public.source_ingestion_attempts%rowtype;
  v_limits public.ingestion_limits%rowtype;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  select *
  into v_source
  from public.sources
  where id = p_source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_open
  from public.source_ingestion_attempts
  where source_id = p_source_id
    and status in ('reserved', 'uploaded', 'processing')
  for update;

  if not found then
    return jsonb_build_object('ok', true, 'expired', false);
  end if;

  if v_open.status = 'processing'
    and v_open.processing_started_at is not null
    and now() > v_open.processing_started_at + v_limits.stale_processing_threshold
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      v_open.id,
      'processing_stale',
      'Processing did not finish within the stale threshold.'
    );
    return jsonb_build_object('ok', true, 'expired', true, 'code', 'processing_stale');
  end if;

  if v_open.status in ('reserved', 'uploaded')
    and now() > v_open.created_at + v_limits.abandoned_reservation_ttl
  then
    perform public.dawai_ingestion_fail_attempt_internal(
      v_open.id,
      'reservation_expired',
      'The upload reservation expired before processing started.'
    );
    return jsonb_build_object('ok', true, 'expired', true, 'code', 'reservation_expired');
  end if;

  return jsonb_build_object('ok', false, 'code', 'attempt_in_progress');
end;
$$;

comment on function public.dawai_ingestion_expire_stale_attempt(uuid, uuid) is
  'Explicitly expires one stale processing lease or one 24-hour abandoned upload reservation for a source.';

-- Explicitly expire a bounded batch of abandoned upload reservations for a
-- student. No background worker is used: the server adapter may call this before
-- creating a new reservation so abandoned reservations release their slots.
create or replace function public.dawai_ingestion_expire_abandoned_attempts(
  p_actor_id uuid,
  p_limit integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limits public.ingestion_limits%rowtype;
  v_candidate record;
  v_source public.sources%rowtype;
  v_attempt public.source_ingestion_attempts%rowtype;
  v_expired_ids uuid[] := array[]::uuid[];
  v_batch_limit integer;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  v_batch_limit := greatest(
    1,
    least(coalesce(p_limit, 10), v_limits.max_cleanup_batch)
  );

  perform public.dawai_ingestion_lock_user_limits(p_actor_id);

  for v_candidate in
    select attempt.id, attempt.source_id
    from public.source_ingestion_attempts as attempt
    where attempt.user_id = p_actor_id
      and attempt.status in ('reserved', 'uploaded')
      and attempt.created_at < now() - v_limits.abandoned_reservation_ttl
    order by attempt.source_id, attempt.created_at
    limit v_batch_limit
  loop
    select *
    into v_source
    from public.sources
    where id = v_candidate.source_id and user_id = p_actor_id
    for update;

    if found then
      select *
      into v_attempt
      from public.source_ingestion_attempts
      where id = v_candidate.id and user_id = p_actor_id
      for update;

      if found
        and v_attempt.status in ('reserved', 'uploaded')
        and v_attempt.created_at < now() - v_limits.abandoned_reservation_ttl
      then
        perform public.dawai_ingestion_fail_attempt_internal(
          v_attempt.id,
          'reservation_expired',
          'The upload reservation expired before processing started.'
        );
        v_expired_ids := array_append(v_expired_ids, v_attempt.id);
      end if;
    end if;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'expired_count', cardinality(v_expired_ids),
    'attempt_ids', to_jsonb(v_expired_ids)
  );
end;
$$;

comment on function public.dawai_ingestion_expire_abandoned_attempts(uuid, integer) is
  'Explicitly expires a bounded owner-scoped batch of 24-hour abandoned upload reservations under the user lock.';

create or replace function public.dawai_ingestion_cancel_attempt(
  p_actor_id uuid,
  p_attempt_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempt public.source_ingestion_attempts%rowtype;
  v_source public.sources%rowtype;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  -- Lock the source before the attempt so every ingestion RPC uses the same
  -- aggregate-root -> child lock order and cannot deadlock with finalize.
  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  select *
  into v_source
  from public.sources
  where id = v_attempt.source_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'source_not_found';
  end if;

  select *
  into v_attempt
  from public.source_ingestion_attempts
  where id = p_attempt_id and user_id = p_actor_id
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'attempt_not_found';
  end if;

  if v_attempt.status not in ('reserved', 'uploaded') then
    raise exception using errcode = 'P0001', message = 'attempt_not_cancellable';
  end if;

  update public.source_ingestion_attempts
  set
    status = 'cancelled',
    failure_code = 'cancelled',
    failure_message = 'The ingestion attempt was cancelled.',
    processing_token = null,
    processing_started_at = null,
    processing_deadline = null,
    updated_at = now()
  where id = p_attempt_id;

  perform public.dawai_ingestion_queue_attempt_cleanup_internal(p_attempt_id);

  return jsonb_build_object('ok', true);
end;
$$;

comment on function public.dawai_ingestion_cancel_attempt(uuid, uuid) is
  'Explicitly cancels a reserved or uploaded attempt; the 24-hour reservation TTL also expires abandoned attempts.';

create or replace function public.dawai_ingestion_claim_storage_cleanup(
  p_actor_id uuid,
  p_limit integer default 10
)
returns table (
  ledger_id uuid,
  bucket_id text,
  object_path text,
  attempt_id uuid,
  source_id uuid,
  claim_token uuid,
  delete_not_before timestamptz
)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limits public.ingestion_limits%rowtype;
  v_batch_limit integer;
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  select *
  into v_limits
  from public.ingestion_limits
  where singleton;

  if not found then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  v_batch_limit := greatest(
    1,
    least(coalesce(p_limit, 10), v_limits.max_cleanup_batch)
  );

  return query
  with candidates as (
    select ledger.id
    from public.storage_cleanup_ledger as ledger
    where ledger.user_id = p_actor_id
      and ledger.state in ('delete_pending', 'deleting')
      and ledger.delete_not_before <= clock_timestamp()
      and (
        ledger.delete_lease_until is null
        or ledger.delete_lease_until < clock_timestamp()
      )
    order by ledger.created_at
    for update skip locked
    limit v_batch_limit
  )
  update public.storage_cleanup_ledger as ledger
  set
    state = 'deleting',
    delete_requested_at = coalesce(ledger.delete_requested_at, clock_timestamp()),
    delete_lease_until = clock_timestamp() + v_limits.cleanup_lease,
    delete_claim_token = gen_random_uuid(),
    retry_count = ledger.retry_count + 1,
    last_error = null,
    delete_verified_at = null,
    delete_verification = null,
    updated_at = now()
  from candidates
  where ledger.id = candidates.id
  returning
    ledger.id as ledger_id,
    ledger.bucket_id,
    ledger.object_path,
    ledger.attempt_id,
    ledger.source_id,
    ledger.delete_claim_token,
    ledger.delete_not_before;
end;
$$;

comment on function public.dawai_ingestion_claim_storage_cleanup(uuid, integer) is
  'Claims a bounded, token-fenced batch of owner-scoped Storage deletions after the signed-upload token expires.';

create or replace function public.dawai_ingestion_complete_storage_cleanup(
  p_actor_id uuid,
  p_ledger_id uuid,
  p_claim_token uuid,
  p_verified boolean,
  p_outcome text,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.dawai_ingestion_assert_actor(p_actor_id);

  if p_claim_token is null then
    raise exception using errcode = 'P0001', message = 'invalid_cleanup_claim';
  end if;

  if p_verified is null then
    raise exception using errcode = 'P0001', message = 'invalid_cleanup_verification';
  end if;

  if p_verified then
    if p_outcome is null or p_outcome not in ('deleted', 'missing') then
      raise exception using errcode = 'P0001', message = 'invalid_cleanup_outcome';
    end if;

    update public.storage_cleanup_ledger
    set
      state = 'deleted',
      deleted_at = now(),
      delete_lease_until = null,
      delete_claim_token = null,
      delete_verified_at = now(),
      delete_verification = p_outcome,
      last_error = null,
      updated_at = now()
    where id = p_ledger_id
      and user_id = p_actor_id
      and state = 'deleting'
      and delete_claim_token = p_claim_token
      and delete_lease_until > clock_timestamp();

    if found then
      return jsonb_build_object(
        'ok', true,
        'state', 'deleted',
        'verification', p_outcome
      );
    end if;
  else
    update public.storage_cleanup_ledger
    set
      state = 'delete_pending',
      delete_lease_until = null,
      delete_claim_token = null,
      last_error = left(
        coalesce(nullif(btrim(p_error), ''), 'cleanup_not_verified'),
        2000
      ),
      updated_at = now()
    where id = p_ledger_id
      and user_id = p_actor_id
      and state = 'deleting'
      and delete_claim_token = p_claim_token
      and delete_lease_until > clock_timestamp();

    if found then
      return jsonb_build_object('ok', true, 'state', 'delete_pending');
    end if;
  end if;

  return jsonb_build_object('ok', false, 'code', 'cleanup_not_claimed');
end;
$$;

comment on function public.dawai_ingestion_complete_storage_cleanup(uuid, uuid, uuid, boolean, text, text) is
  'Marks a claimed Storage deletion complete only with a matching claim token and verified deleted/missing outcome; preserves ledger history.';

-- Private Storage boundary ---------------------------------------------------
-- The bucket is private and server-managed. The server mints short-lived signed
-- upload/download URLs only after resolving the authenticated actor and checking
-- source ownership.
--
-- The bucket row can be created by the normal migration role, which has INSERT
-- and UPDATE on storage.buckets. Do NOT create a policy on storage.objects in a
-- normal migration: that table is owned by supabase_storage_admin, and the
-- postgres migration role is not its owner or a member. Creating the policy
-- here makes `db push` fail after the public schema has already changed.
--
-- Apply the restrictive client-access policy with the separate, reviewed
-- privileged procedure in supabase/scripts/storage_source_files_policy.sql.
-- Until it is applied, the bucket remains private and Supabase's default-deny
-- Storage policies still block direct anon/authenticated access. The
-- restrictive policy is defense-in-depth and must be verified before the
-- ingestion flow is exposed to users.
insert into storage.buckets (
  id,
  name,
  public,
  file_size_limit,
  allowed_mime_types
) values (
  'source-files',
  'source-files',
  false,
  10485760,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]
)
on conflict (id) do update
set
  public = false,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Function privileges -------------------------------------------------------
revoke all on function public.dawai_ingestion_assert_actor(uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_lock_user_limits(uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_queue_attempt_cleanup_internal(uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_fail_attempt_internal(uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_reserve_attempt(uuid, uuid, text, boolean, text, bigint, text, timestamptz)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_mark_upload_staged(uuid, uuid, bigint, text, text)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_begin_processing(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_finalize_processing(uuid, uuid, uuid, text, integer, text, bigint, text, integer)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_fail_processing(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_expire_stale_attempt(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_expire_abandoned_attempts(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_cancel_attempt(uuid, uuid)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_claim_storage_cleanup(uuid, integer)
  from public, anon, authenticated;
revoke all on function public.dawai_ingestion_complete_storage_cleanup(uuid, uuid, uuid, boolean, text, text)
  from public, anon, authenticated;

grant execute on function public.dawai_ingestion_reserve_attempt(uuid, uuid, text, boolean, text, bigint, text, timestamptz)
  to service_role;
grant execute on function public.dawai_ingestion_mark_upload_staged(uuid, uuid, bigint, text, text)
  to service_role;
grant execute on function public.dawai_ingestion_begin_processing(uuid, uuid)
  to service_role;
grant execute on function public.dawai_ingestion_finalize_processing(uuid, uuid, uuid, text, integer, text, bigint, text, integer)
  to service_role;
grant execute on function public.dawai_ingestion_fail_processing(uuid, uuid, uuid, text, text)
  to service_role;
grant execute on function public.dawai_ingestion_expire_stale_attempt(uuid, uuid)
  to service_role;
grant execute on function public.dawai_ingestion_expire_abandoned_attempts(uuid, integer)
  to service_role;
grant execute on function public.dawai_ingestion_cancel_attempt(uuid, uuid)
  to service_role;
grant execute on function public.dawai_ingestion_claim_storage_cleanup(uuid, integer)
  to service_role;
grant execute on function public.dawai_ingestion_complete_storage_cleanup(uuid, uuid, uuid, boolean, text, text)
  to service_role;
