-- Task 004: privileged Storage policy bootstrap for the private source-files bucket.
-- OPTIONAL: defense-in-depth hardening only.
--
-- The current default-deny design (private bucket + RLS-enabled storage.objects
-- with zero client policies + server-side service-role signing) does NOT require
-- this policy. It is retained as optional hardening against a future permissive
-- policy being added that would otherwise expose direct anon/authenticated access
-- to source-files. Do not execute it as part of the initial Task 004 migration.
--
-- WHY THIS IS SEPARATE
-- `storage.objects` is owned by `supabase_storage_admin` on hosted Supabase.
-- The normal migration role (`postgres`) is not the owner and is not a member of
-- that role, so a normal `supabase db push` cannot create a policy on
-- `storage.objects`. Keeping this DDL in the migration would fail after the
-- public-schema changes had already committed.
--
-- REQUIRED ROLE
-- Run this script as `supabase_storage_admin`, or as `supabase_admin` (the
-- Supabase superuser). Do not run it as `postgres`. The guard below refuses to
-- run unless the current role owns, or is a member of the owner of,
-- `storage.objects`.
--
-- PREREQUISITES
-- 1. The reviewed Task 004 migrations have been applied. They create the
--    private `source-files` bucket and its size/MIME limits.
-- 2. The operator has an approved, audited connection for the privileged role.
--    Do not put the password or connection string in this repository.
-- 3. The bucket has been verified as private with the read-only checks in
--    `verify_storage_source_files.sql`.
--
-- SECURITY NOTES
-- - This is a RESTRICTIVE policy. It is defense-in-depth: it denies direct
--   anon/authenticated access to `source-files` even if a future permissive
--   Storage policy is added for other buckets.
-- - It does not grant access to anyone. `service_role` bypasses RLS, and
--   server-minted signed URLs remain the only client access path.
-- - Do not replace this with a permissive policy, do not make the bucket
--   public, and do not run Storage DDL as the normal migration role.
--
-- VERIFICATION
-- Run `supabase/scripts/verify_storage_source_files.sql` after this script, then
-- verify the live Storage API denial and signed-URL paths described in
-- `supabase/README.md`.

begin;

do $$
declare
  v_owner oid;
begin
  select relowner
  into v_owner
  from pg_class
  where oid = 'storage.objects'::regclass;

  if v_owner is null then
    raise exception 'storage.objects is missing; confirm the Supabase Storage schema is installed';
  end if;

  if not pg_has_role(current_user, v_owner, 'member') then
    raise exception
      'insufficient role: run as the storage.objects owner or a member of that role, not as %',
      current_user;
  end if;

  if not exists (select 1 from storage.buckets where id = 'source-files') then
    raise exception 'source-files bucket is missing; apply the reviewed Task 004 migrations first';
  end if;
end;
$$;

drop policy if exists source_files_no_client_access on storage.objects;

create policy source_files_no_client_access
  on storage.objects
  as restrictive
  for all
  to anon, authenticated
  using (bucket_id <> 'source-files')
  with check (bucket_id <> 'source-files');

comment on policy source_files_no_client_access on storage.objects is
  'Deliberately denies direct anon/authenticated access to source-files; only server-minted signed URLs and the service role may access this bucket.';

commit;
