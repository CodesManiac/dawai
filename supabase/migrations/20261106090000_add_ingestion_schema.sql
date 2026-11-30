-- Task 004 Phase 2A draft: ingestion metadata, attempts, cleanup ledger, limits,
-- and guards.
--
-- This migration is intentionally NOT applied to the hosted project. It is
-- forward-only and assumes the Task 003 learning schema already exists. Apply it
-- only after review, the existing-data preflight, and the Phase 2B workflow are
-- ready.
--
-- The design keeps `sources.text_content` as the user-provided pasted-text field.
-- Extracted document, HTML, and pasted-text content lives in `extracted_text`.
-- Protected processing fields are written only by the service-role RPC adapter in
-- the later migration; authenticated callers keep narrowly scoped grants.

-- Centralized ingestion limits ----------------------------------------------
-- A single row keeps the abuse limits and leases easy to review and change
-- without editing every RPC. The table is not an API surface: it has RLS enabled
-- with no policies and no grants to public, anon, or authenticated. Security
-- definer ingestion functions read the row as the migration owner.
create table public.ingestion_limits (
  singleton boolean primary key default true,
  max_sources_per_study_pack integer not null default 10,
  max_study_packs_per_user integer not null default 20,
  max_outstanding_upload_reservations_per_user integer not null default 3,
  max_processing_starts_per_user_per_hour integer not null default 10,
  max_processing_starts_per_source_per_hour integer not null default 3,
  abandoned_reservation_ttl interval not null default interval '24 hours',
  max_outstanding_staged_bytes_per_user bigint not null default 104857600,
  processing_lease interval not null default interval '60 seconds',
  stale_processing_threshold interval not null default interval '120 seconds',
  cleanup_lease interval not null default interval '60 seconds',
  max_upload_token_ttl interval not null default interval '2 hours',
  max_cleanup_batch integer not null default 50,
  constraint ingestion_limits_singleton_check check (singleton),
  constraint ingestion_limits_positive_check
    check (
      max_sources_per_study_pack > 0
      and max_study_packs_per_user > 0
      and max_outstanding_upload_reservations_per_user > 0
      and max_processing_starts_per_user_per_hour > 0
      and max_processing_starts_per_source_per_hour > 0
      and abandoned_reservation_ttl > interval '0 seconds'
      and abandoned_reservation_ttl >= max_upload_token_ttl
      and max_outstanding_staged_bytes_per_user > 0
      and processing_lease > interval '0 seconds'
      and stale_processing_threshold > processing_lease
      and cleanup_lease > interval '0 seconds'
      and max_upload_token_ttl > interval '0 seconds'
      -- The attempt upload-mode check allows at most a three-hour token.
      and max_upload_token_ttl <= interval '2 hours 55 minutes'
      and max_cleanup_batch > 0
    )
);

insert into public.ingestion_limits default values;

comment on table public.ingestion_limits is
  'Single-row, service-only configuration for ingestion abuse limits and leases. No client access.';

-- Source ingestion metadata -------------------------------------------------
alter table public.sources
  add column mime_type text,
  add column byte_size bigint,
  add column page_count integer,
  add column word_count integer,
  add column content_hash text,
  add column extracted_text text,
  add column content_version integer not null default 0,
  add column active_attempt_id uuid,
  add column processing_started_at timestamptz,
  add column processing_deadline timestamptz;

-- Required as the parent key for same-owner attempt/active-attempt foreign keys.
alter table public.sources
  add constraint sources_id_user_id_key unique (id, user_id);

-- Pasted text now shares the 100,000-character product limit. Existing data may
-- exceed it, so the replacement constraint is added as NOT VALID. New and
-- updated rows are still checked; run a data preflight and VALIDATE CONSTRAINT
-- after cleanup.
alter table public.sources
  drop constraint if exists sources_location_lengths_check;

alter table public.sources
  add constraint sources_location_lengths_check
  check (
    (storage_path is null or char_length(btrim(storage_path)) between 1 and 1024)
    and (
      source_url is null
      or (
        char_length(source_url) between 1 and 2048
        and source_url ~* '^https?://[^[:space:]]+$'
      )
    )
    and (
      text_content is null
      or (
        char_length(text_content) between 1 and 100000
        and char_length(btrim(text_content)) >= 1
      )
    )
  ) not valid;

alter table public.sources
  add constraint sources_ingestion_file_check
  check (
    (mime_type is null or char_length(btrim(mime_type)) between 1 and 255)
    and (byte_size is null or (byte_size between 1 and 10485760))
    and (page_count is null or (page_count between 1 and 500))
    and (word_count is null or word_count >= 0)
    and (content_hash is null or content_hash ~ '^[0-9a-f]{64}$')
    and (content_version >= 0)
  );

-- The live processing token is stored only on source_ingestion_attempts. The
-- source row keeps the lease timestamps so status can be rendered without
-- duplicating a capability that authenticated callers can read.
alter table public.sources
  add constraint sources_ingestion_processing_check
  check (
    (
      processing_started_at is null
      and processing_deadline is null
    )
    or (
      processing_started_at is not null
      and processing_deadline is not null
      and processing_deadline > processing_started_at
    )
  );

-- Legacy Task 003 rows may be ready without extracted text. The constraint is
-- NOT VALID so the migration is forward-safe, but every new ready row is checked.
alter table public.sources
  add constraint sources_ingestion_content_check
  check (
    (
      extracted_text is null
      or (
        char_length(extracted_text) between 1 and 100000
        and char_length(btrim(extracted_text)) >= 1
        and word_count is not null
        and content_hash is not null
      )
    )
    and (status <> 'ready' or extracted_text is not null)
  ) not valid;

create unique index sources_study_pack_content_hash_unique_idx
  on public.sources (study_pack_id, content_hash)
  where content_hash is not null;

comment on column public.sources.mime_type is
  'Validated source MIME type; set only by ingestion RPCs.';
comment on column public.sources.byte_size is
  'Uploaded or fetched source size in bytes; at most 10 MiB.';
comment on column public.sources.page_count is
  'PDF page count when applicable.';
comment on column public.sources.word_count is
  'Word count from the shared Intl.Segmenter implementation.';
comment on column public.sources.content_hash is
  'Lowercase SHA-256 of normalized UTF-8 extracted text; duplicate key within a study pack.';
comment on column public.sources.extracted_text is
  'Normalized extracted text, never truncated; protected from direct client writes.';
comment on column public.sources.content_version is
  'Incremented on every successful content commit, including replacement.';
comment on column public.sources.active_attempt_id is
  'Attempt that produced the current committed content.';

-- Ingestion attempts --------------------------------------------------------
create table public.source_ingestion_attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid()
    references auth.users (id) on delete cascade,
  source_id uuid not null,
  attempt_kind text not null,
  status text not null default 'reserved',
  storage_path text,
  mime_type text,
  byte_size bigint,
  file_sha256 text,
  extracted_text text,
  word_count integer,
  content_hash text,
  page_count integer,
  processing_token uuid,
  processing_started_at timestamptz,
  processing_deadline timestamptz,
  requires_upload boolean not null default false,
  upload_expires_at timestamptz,
  uploaded_at timestamptz,
  failure_code text,
  failure_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint source_ingestion_attempts_kind_check
    check (attempt_kind in ('create', 'replace')),
  constraint source_ingestion_attempts_status_check
    check (status in ('reserved', 'uploaded', 'processing', 'ready', 'failed', 'cancelled')),
  constraint source_ingestion_attempts_source_owner_fkey
    foreign key (source_id, user_id)
    references public.sources (id, user_id)
    on delete cascade,
  constraint source_ingestion_attempts_id_user_id_key unique (id, user_id),
  constraint source_ingestion_attempts_path_check
    check (
      storage_path is null
      or (
        char_length(storage_path) between 1 and 1024
        and left(storage_path, 1) <> '/'
        and strpos(storage_path, E'\\') = 0
        and storage_path !~ '(^|/)\.\.(/|$)'
      )
    ),
  constraint source_ingestion_attempts_upload_mode_check
    check (
      (
        requires_upload
        and storage_path is not null
        and upload_expires_at is not null
        and upload_expires_at > created_at
        and upload_expires_at <= created_at + interval '3 hours'
        and byte_size is not null
      )
      or (
        not requires_upload
        and storage_path is null
        and upload_expires_at is null
      )
    ),
  constraint source_ingestion_attempts_file_check
    check (
      (mime_type is null or char_length(btrim(mime_type)) between 1 and 255)
      and (byte_size is null or (byte_size between 1 and 10485760))
      and (file_sha256 is null or file_sha256 ~ '^[0-9a-f]{64}$')
      and (word_count is null or word_count >= 0)
      and (content_hash is null or content_hash ~ '^[0-9a-f]{64}$')
      and (page_count is null or (page_count between 1 and 500))
    ),
  constraint source_ingestion_attempts_extracted_check
    check (
      extracted_text is null
      or (
        char_length(extracted_text) between 1 and 100000
        and char_length(btrim(extracted_text)) >= 1
      )
    ),
  -- processing_started_at is an immutable processing-start history used by the
  -- per-user and per-source hourly rate limits. It remains set after a terminal
  -- status; only the live token and deadline are cleared.
  constraint source_ingestion_attempts_processing_check
    check (
      (
        status = 'processing'
        and processing_token is not null
        and processing_started_at is not null
        and processing_deadline is not null
        and processing_deadline > processing_started_at
      )
      or (
        status <> 'processing'
        and processing_token is null
        and processing_deadline is null
        and (
          status not in ('reserved', 'uploaded')
          or processing_started_at is null
        )
      )
    ),
  constraint source_ingestion_attempts_failure_check
    check (
      (
        status in ('failed', 'cancelled')
        and failure_code is not null
        and failure_message is not null
        and char_length(btrim(failure_code)) between 1 and 64
        and char_length(btrim(failure_message)) between 1 and 2000
      )
      or (
        status not in ('failed', 'cancelled')
        and failure_code is null
        and failure_message is null
      )
    ),
  constraint source_ingestion_attempts_ready_check
    check (
      status <> 'ready'
      or (
        extracted_text is not null
        and word_count is not null
        and content_hash is not null
        and content_hash ~ '^[0-9a-f]{64}$'
      )
    )
);

create unique index source_ingestion_attempts_storage_path_unique_idx
  on public.source_ingestion_attempts (storage_path)
  where storage_path is not null;

-- One non-terminal attempt per source. A processing attempt becomes terminal
-- after the two-minute stale threshold or an explicit failure/cancellation.
create unique index source_ingestion_attempts_one_open_idx
  on public.source_ingestion_attempts (source_id)
  where status in ('reserved', 'uploaded', 'processing');

create index source_ingestion_attempts_source_created_at_idx
  on public.source_ingestion_attempts (source_id, created_at desc);

create index source_ingestion_attempts_user_status_idx
  on public.source_ingestion_attempts (user_id, status, created_at desc);

create index source_ingestion_attempts_user_open_upload_idx
  on public.source_ingestion_attempts (user_id, created_at)
  where requires_upload and status in ('reserved', 'uploaded');

create index source_ingestion_attempts_user_processing_start_idx
  on public.source_ingestion_attempts (user_id, processing_started_at)
  where processing_started_at is not null;

create index source_ingestion_attempts_source_processing_start_idx
  on public.source_ingestion_attempts (source_id, processing_started_at)
  where processing_started_at is not null;

create index source_ingestion_attempts_abandoned_reservation_idx
  on public.source_ingestion_attempts (user_id, created_at)
  where status in ('reserved', 'uploaded');

alter table public.sources
  add constraint sources_active_attempt_owner_fkey
  foreign key (active_attempt_id, user_id)
  references public.source_ingestion_attempts (id, user_id)
  on delete set null (active_attempt_id);

create index sources_active_attempt_id_idx
  on public.sources (active_attempt_id)
  where active_attempt_id is not null;

comment on table public.source_ingestion_attempts is
  'Staged, service-role-only ingestion attempts. Existing committed content is never overwritten in place.';
comment on column public.source_ingestion_attempts.file_sha256 is
  'SHA-256 of the uploaded bytes, compared with the reservation before processing.';
comment on column public.source_ingestion_attempts.processing_started_at is
  'Immutable processing-start history used by hourly rate limits; terminal attempts keep it.';
comment on column public.source_ingestion_attempts.processing_deadline is
  'Live processing lease; the stale threshold is configured to exceed this deadline.';
comment on column public.source_ingestion_attempts.requires_upload is
  'True only for document attempts that own a private Storage object.';
comment on column public.source_ingestion_attempts.upload_expires_at is
  'Expiry of the server-minted signed upload token; cleanup may not run before it.';
comment on column public.source_ingestion_attempts.uploaded_at is
  'When the server verified and staged the uploaded object.';

-- Durable Storage cleanup ledger --------------------------------------------
-- `user_id` intentionally has no auth.users foreign key. If an auth user is
-- removed, the ledger survives so objects can still be deleted by the service
-- role; a future account-deletion flow must drain it first.
create table public.storage_cleanup_ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  source_id uuid,
  attempt_id uuid,
  bucket_id text not null default 'source-files',
  object_path text not null,
  state text not null default 'reserved',
  byte_size bigint,
  delete_requested_at timestamptz,
  delete_not_before timestamptz not null default now(),
  deleted_at timestamptz,
  delete_lease_until timestamptz,
  delete_claim_token uuid,
  delete_verified_at timestamptz,
  delete_verification text,
  retry_count integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint storage_cleanup_ledger_bucket_check
    check (bucket_id = 'source-files'),
  constraint storage_cleanup_ledger_state_check
    check (state in ('reserved', 'staged', 'active', 'delete_pending', 'deleting', 'deleted')),
  constraint storage_cleanup_ledger_path_check
    check (
      char_length(object_path) between 1 and 1024
      and left(object_path, 1) <> '/'
      and strpos(object_path, E'\\') = 0
      and object_path !~ '(^|/)\.\.(/|$)'
    ),
  -- delete_not_before is the signed-upload token expiry. Cleanup cannot run
  -- before it, so a late token replay cannot recreate an object after a
  -- successful "missing" verification.
  constraint storage_cleanup_ledger_delete_not_before_check
    check (delete_not_before >= created_at),
  constraint storage_cleanup_ledger_timing_check
    check (
      (
        state = 'deleted'
        and deleted_at is not null
        and delete_lease_until is null
        and delete_claim_token is null
        and delete_verified_at is not null
        and delete_verification in ('deleted', 'missing')
      )
      or (
        state = 'deleting'
        and deleted_at is null
        and delete_lease_until is not null
        and delete_claim_token is not null
        and delete_verified_at is null
        and delete_verification is null
      )
      or (
        state not in ('deleted', 'deleting')
        and deleted_at is null
        and delete_lease_until is null
        and delete_claim_token is null
        and delete_verified_at is null
        and delete_verification is null
      )
    ),
  constraint storage_cleanup_ledger_byte_size_check
    check (byte_size is null or (byte_size between 1 and 10485760)),
  constraint storage_cleanup_ledger_retry_check
    check (retry_count >= 0),
  constraint storage_cleanup_ledger_object_path_key unique (object_path),
  constraint storage_cleanup_ledger_source_owner_fkey
    foreign key (source_id, user_id)
    references public.sources (id, user_id)
    on delete set null (source_id),
  constraint storage_cleanup_ledger_attempt_owner_fkey
    foreign key (attempt_id, user_id)
    references public.source_ingestion_attempts (id, user_id)
    on delete set null (attempt_id)
);

create unique index storage_cleanup_ledger_one_active_source_idx
  on public.storage_cleanup_ledger (source_id)
  where state = 'active' and source_id is not null;

create index storage_cleanup_ledger_claim_idx
  on public.storage_cleanup_ledger (
    user_id,
    state,
    delete_not_before,
    delete_lease_until,
    created_at
  );

create index storage_cleanup_ledger_source_id_idx
  on public.storage_cleanup_ledger (source_id)
  where source_id is not null;

create index storage_cleanup_ledger_attempt_id_idx
  on public.storage_cleanup_ledger (attempt_id)
  where attempt_id is not null;

create index storage_cleanup_ledger_verification_idx
  on public.storage_cleanup_ledger (user_id, delete_verified_at)
  where delete_verified_at is not null;

comment on table public.storage_cleanup_ledger is
  'Owner-scoped durable cleanup queue for private Storage objects. Rows survive source deletion and retain verification history.';
comment on column public.storage_cleanup_ledger.user_id is
  'Actor that owned the object; intentionally not FK-bound so cleanup survives auth-user deletion.';
comment on column public.storage_cleanup_ledger.state is
  'reserved -> staged -> active; deletion moves through delete_pending and deleting to deleted.';
comment on column public.storage_cleanup_ledger.delete_not_before is
  'Signed-upload token expiry; a claimed deletion may not run before this instant.';
comment on column public.storage_cleanup_ledger.delete_claim_token is
  'Fencing token for one cleanup claim; a stale or concurrent completion cannot mark deleted.';
comment on column public.storage_cleanup_ledger.delete_verified_at is
  'Set only after the server verifies Storage deletion or an already-missing object.';
comment on column public.storage_cleanup_ledger.delete_verification is
  'Server-verified cleanup outcome: deleted or missing.';

-- Updated-at triggers -------------------------------------------------------
create trigger source_ingestion_attempts_set_updated_at
  before update on public.source_ingestion_attempts
  for each row execute function public.dawai_set_updated_at();

create trigger storage_cleanup_ledger_set_updated_at
  before update on public.storage_cleanup_ledger
  for each row execute function public.dawai_set_updated_at();

-- Count/limit guards --------------------------------------------------------
create or replace function public.dawai_enforce_study_pack_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer;
begin
  select max_study_packs_per_user
  into v_limit
  from public.ingestion_limits
  where singleton;

  if v_limit is null then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  -- Both ingestion limit triggers take the per-user lock first, then the
  -- per-pack lock, so pack and source inserts cannot deadlock each other.
  perform pg_advisory_xact_lock(
    hashtextextended('dawai:user-limits:' || new.user_id::text, 0)
  );

  if (select count(*) from public.study_packs where user_id = new.user_id) >= v_limit then
    raise exception using
      errcode = 'P0001',
      message = 'study_pack_limit_reached';
  end if;

  return new;
end;
$$;

comment on function public.dawai_enforce_study_pack_limit() is
  'Concurrency-safe per-user study-pack limit from ingestion_limits using a user advisory lock.';

create or replace function public.dawai_enforce_source_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_limit integer;
begin
  select max_sources_per_study_pack
  into v_limit
  from public.ingestion_limits
  where singleton;

  if v_limit is null then
    raise exception using errcode = 'P0001', message = 'ingestion_limits_missing';
  end if;

  if not exists (
    select 1
    from public.study_packs
    where id = new.study_pack_id and user_id = new.user_id
  ) then
    raise exception using
      errcode = 'P0001',
      message = 'invalid_study_pack';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended('dawai:user-limits:' || new.user_id::text, 0)
  );

  perform pg_advisory_xact_lock(
    hashtextextended('dawai:sources:' || new.study_pack_id::text, 0)
  );

  if (select count(*) from public.sources where study_pack_id = new.study_pack_id) >= v_limit then
    raise exception using
      errcode = 'P0001',
      message = 'source_limit_reached';
  end if;

  return new;
end;
$$;

comment on function public.dawai_enforce_source_limit() is
  'Counts pending, processing, ready, and failed sources toward the per-pack limit from ingestion_limits using user-first advisory locks.';

create trigger study_packs_enforce_limit
  before insert on public.study_packs
  for each row execute function public.dawai_enforce_study_pack_limit();

create trigger sources_enforce_limit
  before insert on public.sources
  for each row execute function public.dawai_enforce_source_limit();

-- Durable deletion tracking -------------------------------------------------
create or replace function public.dawai_mark_storage_cleanup_for_source()
returns trigger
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
  where source_id = old.id
    and state in ('reserved', 'staged', 'active', 'deleting');

  return old;
end;
$$;

create or replace function public.dawai_mark_storage_cleanup_for_attempt()
returns trigger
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
  where attempt_id = old.id
    and state in ('reserved', 'staged', 'active', 'deleting');

  return old;
end;
$$;

comment on function public.dawai_mark_storage_cleanup_for_source() is
  'Marks all live Storage objects for a deleted source as pending cleanup before cascades run.';
comment on function public.dawai_mark_storage_cleanup_for_attempt() is
  'Marks a deleted attempt object for cleanup so no object becomes untracked.';

create trigger sources_mark_storage_cleanup
  before delete on public.sources
  for each row execute function public.dawai_mark_storage_cleanup_for_source();

create trigger source_ingestion_attempts_mark_storage_cleanup
  before delete on public.source_ingestion_attempts
  for each row execute function public.dawai_mark_storage_cleanup_for_attempt();

-- Trigger and guard functions are not API endpoints.
revoke all on function public.dawai_enforce_study_pack_limit() from public, anon, authenticated;
revoke all on function public.dawai_enforce_source_limit() from public, anon, authenticated;
revoke all on function public.dawai_mark_storage_cleanup_for_source() from public, anon, authenticated;
revoke all on function public.dawai_mark_storage_cleanup_for_attempt() from public, anon, authenticated;
