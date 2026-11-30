-- Task 004: read-only verification for the private source-files Storage boundary.
--
-- This adopts the default-deny architecture: a private `source-files` bucket plus
-- `storage.objects` with RLS enabled and zero client-access policies is sufficient
-- because the server performs every Storage operation with the service role
-- (which bypasses RLS), and the browser only ever receives short-lived signed
-- URLs. No custom deny policy on `storage.objects` is required for the initial
-- Task 004 migration.
--
-- A custom RESTRICTIVE policy remains available as optional defense-in-depth in
-- `supabase/scripts/storage_source_files_policy.sql`; it is not exercised here.
--
-- Safe to run as the normal `postgres` role or the read-only role. It only reads
-- catalogs and does not create, alter, or delete buckets, objects, policies, or
-- grants.
--
-- Usage:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/verify_storage_source_files.sql
--
-- This proves the catalog configuration only. It is not evidence that the live
-- Storage API denies direct clients or that signed upload/download works. Use
-- the live checks in supabase/README.md for that.

do $$
declare
  v_bucket record;
  v_objects_rls boolean;
  v_offenders text;
begin
  select id, public, file_size_limit, allowed_mime_types
  into v_bucket
  from storage.buckets
  where id = 'source-files';

  if not found then
    raise exception 'source-files bucket is missing';
  end if;

  if v_bucket.public then
    raise exception 'source-files bucket must be private';
  end if;

  if v_bucket.file_size_limit is distinct from 10485760 then
    raise exception 'source-files bucket file_size_limit must be 10485760 bytes';
  end if;

  if v_bucket.allowed_mime_types is distinct from array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'text/plain'
  ]::text[] then
    raise exception 'source-files bucket allowed_mime_types does not match the approved list';
  end if;

  select class.relrowsecurity
  into v_objects_rls
  from pg_class as class
  join pg_namespace as namespace on namespace.oid = class.relnamespace
  where namespace.nspname = 'storage'
    and class.relname = 'objects'
    and class.relkind = 'r';

  if not found or not coalesce(v_objects_rls, false) then
    raise exception 'storage.objects must have row level security enabled';
  end if;

  -- Detect PERMISSIVE policies on storage.objects that could grant anon or
  -- authenticated access, including through role inheritance and PUBLIC.
  -- A policy applies to a client role when:
  --   - its role list contains oid 0 (PUBLIC), or
  --   - any role in its list is the client role itself or a role that the
  --     client role is a member of (transitively).
  -- RESTRICTIVE policies cannot grant access and are therefore ignored.
  select string_agg(offenders.polname, ', ' order by offenders.polname)
  into v_offenders
  from (
    with recursive client_roles(roleid) as (
      select r.oid
      from pg_roles r
      where r.rolname in ('anon', 'authenticated')
      union
      select am.roleid
      from client_roles cr
      join pg_auth_members am on am.member = cr.roleid
    )
    select p.polname
    from pg_policy p
    join pg_class as class on class.oid = p.polrelid
    join pg_namespace as namespace on namespace.oid = class.relnamespace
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
      )
  ) offenders;

  if v_offenders is not null then
    raise exception
      'unexpected client-access Storage policies on storage.objects: %. '
      'The source-files bucket must only be reachable via server-minted signed URLs.',
      v_offenders;
  end if;

  raise notice
    'source-files Storage boundary verified: private bucket, approved size/MIME limits, storage.objects RLS enabled, no client-access policies (default-deny).';
end;
$$;
