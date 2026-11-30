-- Task 004 Phase 2A draft: RLS and least-privilege grants for ingestion.
--
-- Direct authenticated writes are limited to user-authored fields. Processing
-- state, upload paths, extraction results, and attempt records are written only
-- by the service-role RPC adapter in the next migration. RLS remains the final
-- boundary for reads.

alter table public.ingestion_limits enable row level security;
alter table public.source_ingestion_attempts enable row level security;
alter table public.storage_cleanup_ledger enable row level security;

-- The single config row is internal. No policy is intentionally created; the
-- security-definer ingestion owner reads it. Authenticated and anonymous
-- callers cannot inspect or change the configured abuse limits.
revoke all on table public.ingestion_limits from public, anon, authenticated;

comment on table public.ingestion_limits is
  'Service-only ingestion limits. RLS is enabled with no policies and no client grants.';

-- Attempts are owner-readable so the server can render honest processing and
-- retry state. They are not client-insertable or client-mutable.
create policy source_ingestion_attempts_select_own
  on public.source_ingestion_attempts
  for select
  to authenticated
  using (user_id = (select auth.uid()));

comment on policy source_ingestion_attempts_select_own on public.source_ingestion_attempts is
  'A user can read only attempts for their own sources.';

-- The ledger is owner-readable for diagnostics and explicit cleanup status.
-- Object creation, deletion, and retry leases are service-role operations.
create policy storage_cleanup_ledger_select_own
  on public.storage_cleanup_ledger
  for select
  to authenticated
  using (user_id = (select auth.uid()));

comment on policy storage_cleanup_ledger_select_own on public.storage_cleanup_ledger is
  'A user can read only their own Storage cleanup entries.';

revoke all on table public.source_ingestion_attempts from public, anon, authenticated;
revoke all on table public.storage_cleanup_ledger from public, anon, authenticated;

-- Owner-readable status without exposing live capabilities. Processing tokens
-- authorize finalize calls and cleanup claim tokens fence Storage deletion, so
-- they stay service-role-only even though the rest of the row is visible to the
-- owner for honest status and retry UI.
grant select (
  id,
  user_id,
  source_id,
  attempt_kind,
  status,
  storage_path,
  mime_type,
  byte_size,
  file_sha256,
  extracted_text,
  word_count,
  content_hash,
  page_count,
  processing_started_at,
  processing_deadline,
  requires_upload,
  upload_expires_at,
  uploaded_at,
  failure_code,
  failure_message,
  created_at,
  updated_at
) on table public.source_ingestion_attempts to authenticated;

grant select (
  id,
  user_id,
  source_id,
  attempt_id,
  bucket_id,
  object_path,
  state,
  byte_size,
  delete_requested_at,
  delete_not_before,
  deleted_at,
  delete_lease_until,
  delete_verified_at,
  delete_verification,
  retry_count,
  last_error,
  created_at,
  updated_at
) on table public.storage_cleanup_ledger to authenticated;

-- Replace the broad Task 003 source grants. A user may choose the pack, type,
-- title, metadata, and the locator they authored (URL or pasted text), but not
-- status, failure state, upload paths, extraction results, or ownership.
revoke all on table public.sources from public, anon, authenticated;

grant select, delete on table public.sources to authenticated;
grant insert (
  study_pack_id,
  source_type,
  title,
  metadata,
  source_url,
  text_content
) on table public.sources to authenticated;
grant update (title, metadata)
  on table public.sources to authenticated;

comment on table public.sources is
  'User-owned source records. Status, extraction, and Storage fields are written only by ingestion RPCs.';
comment on column public.sources.status is
  'Lifecycle state; authenticated clients can read it but cannot write it directly.';
comment on column public.sources.storage_path is
  'Private Storage path; only the service-role ingestion RPC may set it.';
comment on column public.sources.extracted_text is
  'Read-only extracted text for the owning user; written only by finalize RPC.';
comment on column public.sources.content_version is
  'Optimistic content version for replacement and stale-response rejection.';
comment on column public.sources.active_attempt_id is
  'Attempt that produced committed content; service-role managed.';

-- Anonymous callers have no table privileges and no policies on any learning
-- table. Authenticated callers still pass the owner-only RLS policies.
