# Supabase

This directory contains the Task 003 learning schema, its database tests, and the applied Task 004
Phase 2A/2B ingestion migrations.

```
supabase/
├── config.toml                    # Local CLI configuration; no secrets
├── migrations/
│   ├── 20261102090000_create_learning_tables.sql
│   ├── 20261102090100_learning_rls_and_grants.sql
│   ├── 20261102090200_provision_profiles.sql
│   ├── 20261106090000_add_ingestion_schema.sql          # Task 004 ingestion schema (applied)
│   ├── 20261106090100_ingestion_rls_and_grants.sql      # Task 004 RLS and grants (applied)
│   └── 20261106090200_ingestion_rpc_and_storage.sql     # Task 004 RPC and Storage (applied)
├── scripts/
│   ├── preflight_ingestion_constraints.sql        # read-only legacy-data preflight
│   ├── preflight_ingestion_constraints_select.sql  # SELECT-only preflight (no DO blocks)
│   ├── storage_source_files_policy.sql     # optional privileged deny policy (defense-in-depth)
│   └── verify_storage_source_files.sql     # read-only Storage boundary verification
├── seed.sql                       # Intentionally empty
└── tests/
    ├── learning_database.test.sql # Task 003 pgTAP integration suite
    └── ingestion_security.test.sql # Task 004 Phase 2A pgTAP suite
```

The Task 003 migrations create `profiles`, `courses`, `study_packs`, and `sources`, enable RLS, apply
column-level grants, add the same-owner foreign keys, and provision profiles from `auth.users`. The
Task 004 files add ingestion metadata, protected RPCs, and private Storage. They are applied to the
hosted Dawai project and committed in `94f92bd`. Task 005 Phase C adds local-only governance migrations (`20261202090000/01/02_ai_governance_*`) and pgTAP coverage (`supabase/tests/ai_governance.test.sql`) verified on a disposable local Postgres 17 harness; no hosted AI migration has been applied. Task 005 Phase A is specification-only; no AI usage
table, price snapshot, governance RPC, or AI migration exists.

## Task 003 migrations

Status: all three migrations are applied to the hosted Dawai project (`romuwmzgwcdqxoeskrkh`). They
are forward-only; do not edit an applied migration. Future schema changes need a new migration.

1. `20261102090000_create_learning_tables.sql` — creates the four tables, checks, indexes,
   `updated_at` triggers, course detachment, and same-owner composite foreign keys.
2. `20261102090100_learning_rls_and_grants.sql` — enables RLS, adds per-operation ownership policies,
   revokes anonymous/default table access, and grants only user-editable columns to authenticated
   callers.
3. `20261102090200_provision_profiles.sql` — creates the signup trigger, removes API-role execution
   from the security-definer trigger function, and backfills profiles for existing auth users.

## Task 004 ingestion migrations — applied

Status: **applied and live-verified.** These files are applied to the hosted Dawai project. They were
also executed against a disposable embedded PostgreSQL 17 instance with pgTAP (see “Local database and
tests”). Do not edit an applied migration or include it in a new `db push`; the hosted schema is the
current source of truth. The Phase 2B UI and Server Actions are wired to the applied columns and
RPCs. Live ingestion, cross-user isolation, the fixed Storage cleanup transport (exercised with
`runStorageCleanup()`), and cleanup-ledger behavior were verified against the hosted project.

1. `20261106090000_add_ingestion_schema.sql` — adds source extraction/storage/processing metadata,
   `source_ingestion_attempts`, the durable `storage_cleanup_ledger`, the service-only
   `ingestion_limits` row, related foreign keys and indexes, cleanup queueing triggers, and
   concurrency-safe source/pack limits.
2. `20261106090100_ingestion_rls_and_grants.sql` — narrows `sources` grants so authenticated callers
   cannot write protected processing, extraction, storage, or ownership fields; exposes attempts and
   ledger rows read-only to their owner; keeps `ingestion_limits` service-only.
3. `20261106090200_ingestion_rpc_and_storage.sql` — defines narrow ownership-checked
   `security definer` RPCs for reserve, upload staging, processing, finalize, failure, stale expiry,
   abandoned-reservation expiry, cancellation, and cleanup claim/complete. Execute is granted only
   to `service_role`. It also creates the private `source-files` bucket. It deliberately does **not**
   create a policy on `storage.objects`; that table is owned by `supabase_storage_admin`, so the
   restrictive client-access policy is a separate privileged operation described below.

Abuse limits are stored in the single service-only `ingestion_limits` row: 3 outstanding upload
reservations per student, 1 active processing attempt per source, 10 processing starts per student
per rolling hour, 3 processing starts per source per rolling hour, a 24-hour abandoned-reservation
TTL, 100 MB of outstanding staged uploads per student, a 60-second processing lease, a 60-second
cleanup lease, and a 50-row cleanup claim batch. Change them through a reviewed migration.

Key constraints:

- The service-role key is server-only. `src/server/supabase/service-role.ts` validates it and keeps
  the privileged Supabase client inside a closure; the ingestion RPC and Storage adapters expose only
  allow-listed operations. Authenticated Server Actions resolve the user with `requireUser()` before
  calling them. No browser-supplied actor ID, processing token, storage path, or state is trusted.
  Never log signed URLs, processing tokens, or the key.
- `sources.text_content` is tightened to 100,000 characters and ready rows gain an extracted-content
  check as `NOT VALID`. PostgreSQL enforces both on new or updated rows. Run
  `supabase/scripts/preflight_ingestion_constraints.sql` and resolve every reported row without
  truncating or deleting data before `VALIDATE CONSTRAINT`.
- The Task 003 source repository and schemas are narrowed: create writes only user-authored fields,
  update writes only `title`/`metadata`, and protected fields are rejected rather than dropped.
  Attempts and cleanup rows are read-only through the user-scoped repository; transitions use the
  service-role RPC adapter. `sources` no longer has a `processing_token` column: the only live token
  is `source_ingestion_attempts.processing_token`, and authenticated select grants omit it and
  `delete_claim_token`. Source repository reads use explicit safe columns rather than `select("*")`,
  so a future protected column is not exposed accidentally.
- Cleanup records `delete_not_before` at the signed-upload token expiry and requires a claim token
  plus a verified Storage `deleted`/`missing` outcome before marking the ledger row deleted. Phase 2B
  implements the local Storage delete/revalidate flow, bounded best-effort cleanup after authenticated
  ingestion actions, and explicit idempotent retries, closing the known late-token replay race in the
  database boundary. Best-effort cleanup claims at most two rows and has a two-second budget; source
  and pack deletion use five seconds, and explicit retry uses ten seconds. It leaves unfinished
  claims leased for a later retry and never reports an unverified delete as success. Source deletion
  reports unconfirmed Storage cleanup instead of turning an already-committed database deletion into
  a false action error. The fixed hosted cleanup transport was live-verified; there is no production
  background worker, so cleanup remains action-triggered plus explicit retry.
- The 20-pack limit and 10-source limit are enforced by security-definer triggers with per-user
  advisory locks. The local suite covers the limit paths, but concurrency has not been stress-tested
  against hosted Postgres.
- A signed upload remains replayable for its token lifetime. Phase 2B uses `x-upsert: false`, unique
  server-generated paths, a short-lived signed URL, and server-side revalidation of the downloaded
  size, SHA-256, MIME type, and file signature before finalize.
- Public URL ingestion is SSRF-protected: HTTP/HTTPS on ports 80/443, DNS/IP validation, pinned
  addresses, redirect revalidation, private/reserved address rejection, and content-type/size/timeout
  bounds. Hosted fetch behavior and network policy remain unverified.
- Account deletion and cleanup-ledger draining are not implemented. A future account-deletion flow
  must drain the ledger before deleting the auth user; the current cleanup claim RPC rejects a
  deleted actor.

## Apply to the linked project

The Dawai project is the only approved hosted target. All Task 003 and Task 004 migrations are
applied. Do not push again without a reviewed new migration and explicit approval. The dry run should
report no pending migrations. If it lists a Task 004 file, local and hosted history have diverged:
stop and investigate; do not push.

```bash
# Authenticate in your own terminal. Do not paste tokens or passwords into chat.
npx supabase login
npx supabase projects list
npx supabase link --project-ref <dawai-project-ref>
npx supabase migration list --remote
npx supabase db push --remote --dry-run
# STOP: inspect the output and obtain explicit approval before running:
npx supabase db push --remote
```

- `npx supabase projects list` must show the existing **Dawai** project and its ref must match the
  project used by `NEXT_PUBLIC_SUPABASE_URL`. Do not run the next command until that is confirmed.
- `npx supabase link` may prompt for the database password. Enter it only in the CLI prompt; do not
  pass it with `--password` on the command line or paste it into chat. The CLI may offer browser-based
  login; that is the preferred authentication path.
- `npx supabase migration list --remote` is read-only. Compare the remote history with the applied
  Task 003 and Task 004 files. Do not use `--include-all` unless the history has been reviewed, and
  stop if any migration would be re-applied.
- Before a push, use read-only SQL in the project SQL editor to inspect the current schema, migration
  history, and server version:

  ```sql
  select current_setting('server_version');
  select version, name from supabase_migrations.schema_migrations order by version;
  select table_name from information_schema.tables
    where table_schema = 'public' order by table_name;
  ```

  PostgreSQL 15 or newer is required because the course composite foreign key uses
  `ON DELETE SET NULL (course_id)`. Confirm this before applying.

- Check the project's Dashboard backups or PITR recovery window. If no recoverable backup exists,
  take and verify a logical dump before the push. Keep any dump outside the repository.
- `--dry-run` only prints the migrations that would be applied. Inspect it against
  `supabase/migrations/` and the migration history.
- Do not run `npx supabase db reset --remote`, `npx supabase db reset --linked`, or any other
  destructive reset against the hosted project.
- The app does not need a service-role key for these migrations. Do not paste database passwords,
  access tokens, or keys into source, docs, screenshots, or tests.
- If the CLI/credentials are unavailable, do not claim a new migration was applied or that hosted
  RLS was verified.

These migrations are forward-only and are not designed to be re-run manually. A failed or partial
application must be investigated through the migration history; do not repair it by rerunning
`create table`, `create policy`, or `grant` statements blindly.

## Storage boundary and optional hardening policy

The Task 004 migration creates the private `source-files` bucket but deliberately does **not** create
a policy on `storage.objects`. On hosted Supabase that table is owned by `supabase_storage_admin`; the
normal `postgres` migration role is neither its owner nor a member of it, so a `CREATE POLICY` there
would fail (and is also unnecessary).

The current design relies on default-deny instead of a custom deny policy:

- `storage.objects` ships with RLS enabled and zero policies, so `anon` and `authenticated` are
  denied every operation by default.
- The server performs every Storage operation (minting signed upload/download URLs, re-downloading
  for validation, cleanup deletes) with the service-role key, which bypasses RLS.
- The browser only ever receives short-lived signed URLs/tokens; it never talks to Storage with a
  user JWT. So no client access policy on `storage.objects` is required for the initial migration.

`supabase/scripts/storage_source_files_policy.sql` is retained as **optional defense-in-depth**: a
`RESTRICTIVE` policy that denies direct `anon`/`authenticated` access to `source-files` even if a
future permissive policy is added for another bucket. It is not required before the initial Task 004
migration and must only be applied, if desired, with a privileged connection (`supabase_storage_admin`
or `supabase_admin`), never with the normal `postgres` migration role. Do not make the bucket public,
do not replace the policy with a permissive one, and do not move `storage.objects` policy DDL back
into the normal migration flow.

### Post-migration verification (required)

After the migrations create the bucket, run the read-only verification:

```bash
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/scripts/verify_storage_source_files.sql
```

It asserts: the bucket exists and is private; the file-size limit is 10 MiB; the MIME allow-list
matches PDF, DOCX, and TXT; `storage.objects` has RLS enabled; and there are no client-access
Storage policies (a permissive policy reachable by `anon`/`authenticated`, directly, through inherited
roles, or through `PUBLIC`). It does not require the optional restrictive policy.

### Optional hardening (deferred)

Only if forward-looking defense-in-depth is desired, run the restrictive deny policy with an approved
privileged connection after the bucket is verified:

```bash
psql "$SUPABASE_STORAGE_ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f supabase/scripts/storage_source_files_policy.sql
```

The script refuses to run under an insufficient role.

### Live boundary

Direct anonymous/authenticated Storage requests for a `source-files` object must be denied; a
server-minted signed upload/download must work; deletion must be verified through the ledger. The
tested hosted paths passed, including the fixed cleanup transport. Re-run these checks after any
Storage policy or bucket change.

## Local database and tests

Requires Docker and the Supabase CLI:

```bash
npx supabase start
npx supabase db reset
npx supabase test db supabase/tests/learning_database.test.sql
npx supabase test db supabase/tests/ingestion_security.test.sql
```

`db reset` here is local only and reapplies all migrations plus the empty seed file. The pgTAP
suites create disposable auth users, exercise RLS as `authenticated` and `anon`, and roll everything
back. `learning_database.test.sql` covers:

- Profile provisioning for new auth users
- Anonymous denial
- Cross-user reads and mutations
- Ownership reassignment denial
- Cross-user course/pack and pack/source association rejection
- Valid owner CRUD
- Course deletion detaching packs, pack deletion cascading sources, and auth-user cascade deletion
- Constraint checks for duplicate course codes, source types, ready-source locators, and blank text

`ingestion_security.test.sql` adds coverage for:

- Protected RPC execution grants and cross-user RPC rejection
- Authenticated/anon denial on `sources`, attempts, ledger, and `ingestion_limits`
- Upload reservation limits, staged-byte quota, abandoned reservations, and late-token timing
- 10-source and 20-pack limits
- Rolling-hour processing starts per student and per source
- One active processing attempt per source, leases, deadlines, and stale expiry
- Cleanup claim tokens, lease fencing, verified outcomes, repeated cleanup, and interrupted cleanup
- Expired reservations, late signed-upload tokens, concurrent cleanup claims, and retry failures
- Authenticated denial on attempt processing tokens and cleanup claim tokens
- Account deletion cascade behavior for attempts and ledger rows
- Private `source-files` bucket, approved size/MIME limits, RLS enabled on `storage.objects`, and
  the absence of any client-access (permissive) Storage policy
- A regression that introduces a permissive client policy and asserts the default-deny detection and
  the verification failure path

`db reset` does **not** apply `storage_source_files_policy.sql`, because the local `postgres` role
cannot stand in for hosted `supabase_storage_admin` in the normal migration flow, and the policy is
not required: private Storage plus default-deny RLS plus server-side service-role authorization is
sufficient. The optional restrictive deny policy remains available as forward-looking
defense-in-depth and is applied later, if desired, with a privileged role.

Mocked repository tests in `src/server/db/` verify the TypeScript boundary; they are **not** a
substitute for the database suite. Do not target the shared hosted project with the pgTAP suite: it
creates disposable auth users and relies on transaction rollback. Use the local stack or a dedicated
disposable project.

### Existing-data preflight

`supabase/scripts/preflight_ingestion_constraints.sql` is read-only. It reports text-content length,
blank text, locator, extraction metadata, checksum, duplicate-hash, ownership, and limit violations,
prints up to 20 sample IDs (or IDs with counts) per failing group, and raises an exception so a
`VALIDATE CONSTRAINT` step cannot run against unresolved data. The ownership checks detect sources
whose owner differs from their pack and packs whose owner differs from their course. The limit checks
detect more than 10 sources in one pack and more than 20 packs for one student, even before the
ingestion columns exist. It never truncates, updates, or deletes rows. Run it in the SQL editor (or a
disposable database) before validating the `NOT VALID` source constraints.

For hosts where the DO block cannot run in read-only mode (for example
`supabase db query --remote --read-only`, which refuses `DO`),
`supabase/scripts/preflight_ingestion_constraints_select.sql` is the SELECT-only equivalent. It is a
single `WITH`/`SELECT`, so it runs under the CLI's read-only guard and the read-only SQL editor. It
reports the same checks as rows (`status` is `OK`, `FAIL`, or `SKIP`); ingestion-dependent checks
report `SKIP` until `sources.extracted_text` exists. It never prints a `user_id` in a sample. Run it
with:

```bash
npx supabase db query --remote --read-only --file supabase/scripts/preflight_ingestion_constraints_select.sql
```

## Live two-user RLS verification

Use two dedicated test accounts and the publishable key. Never use the service-role key, a database
superuser session, or SQL-editor `postgres` access as evidence that ordinary users are isolated. The
pgTAP suite is useful CI-style coverage; this live procedure proves the deployed HTTP/PostgREST path.

1. Create two dedicated users through the approved app flow or test setup. Use a controlled test
   inbox, not a personal address. Record each user's UUID from the signed-in user response.
2. Create an anonymous client with only the project URL and publishable key.
3. Create user A and user B clients by signing in with their passwords. Do not log the passwords or
   return tokens in terminal output.
4. As A, update the profile, create one course, one pack with the course, one pack without a course,
   and a source in each pack. Confirm owner reads and updates work.
5. As B, attempt to select, update, and delete A's profile and learning rows by ID. Expect zero rows
   or a denied error, not A's data.
6. With the anonymous client, attempt select, insert, update, and delete on all four tables. Expect
   permission denial and no rows.
7. As A, attempt to set `user_id` to B on insert and update, set a profile `id` to B, and use B's
   course or pack ID for an association. Expect permission denial or a foreign-key rejection.
8. Create a new user, sign in as that user, and read the profile row created by the trigger. Confirm
   the profile ID equals the auth user ID.
9. Sign in as an existing pre-migration test account and confirm its profile is readable. For a
   complete count of backfilled rows, use a separate operational check; do not treat an admin count
   as RLS proof.
10. As A, delete one source, delete a course that has a pack, and confirm the pack remains with
    `course_id = null`; then delete the pack and confirm its remaining sources are gone. Confirm B's
    rows are unchanged.
11. As a final cleanup check, delete test auth users through the approved admin/dashboard path and
    verify their rows cascade. This privileged cleanup check verifies FK/cascade behavior only; it
    is not evidence that RLS permits ordinary users to perform the deletion.

Use unique titles and IDs so cross-user assertions cannot pass accidentally. Record expected counts
before and after each mutation. Do not leave test credentials, tokens, or private links in the repo.

## Current verification status

As of 5 November 2026:

- All three migrations are applied to hosted Dawai. Read-only Dashboard checks confirmed the four
  tables, checks, indexes, RLS, 16 per-operation policies, column grants, same-owner foreign keys,
  auth trigger, update triggers, and function privileges.
- A two-user live pass using the publishable key and real Auth/PostgREST sessions passed **68/68**
  checks: profile provisioning, owner CRUD, anonymous denial, cross-user isolation in both
  directions, ownership spoof/reassignment denial, cross-user association rejection, course
  detachment, and pack/source cascades.
- The test auth users were deleted through the Dashboard. Post-deletion checks returned zero test
  users, profiles, and orphan rows.
- `npx supabase test db` could not run in this workspace because Docker/local Postgres is
  unavailable. The Task 003 suite (41 assertions) passed in a disposable embedded PostgreSQL 17
  harness with simulated `auth.users`/`auth.uid()` roles. That is supporting evidence, not a
  substitute for the official pgTAP command or CI.

Task 004 Phase 2B status (recorded 17 November 2026 from the project owner's live verification
report): the three ingestion migrations are applied to hosted Dawai. Live ingestion, cross-user
isolation, signed upload/download paths, the fixed Storage cleanup transport (exercised with
`runStorageCleanup()`), and cleanup-ledger behavior passed. The hosted database was returned to
baseline: one original auth user, zero Storage objects, zero cleanup debt, and four preserved
terminal cleanup ledger entries. The migrations were also executed against a disposable embedded
PostgreSQL 17 instance with pgTAP:

- `learning_database.test.sql` passes with 41 assertions.
- `ingestion_security.test.sql` passes with 97 assertions.
- The read-only preflight was verified to pass on clean data and to detect injected ownership,
  10-source, and 20-pack violations without changing data.

The unit/component suite covers orchestration, upload verification, SSRF, bounded Storage cleanup and
retries, replacements, deadlines, token permissions, protected routes, and source UI. The official
`npx supabase test db` command, the authenticated study-pack browser flow, account-deletion draining,
and a production background cleanup worker remain unverified or unimplemented. The parser and local
ingestion tests are not a substitute for the hosted verification record.
