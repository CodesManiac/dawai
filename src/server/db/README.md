# Database boundary

Task 003 adds the first application schema: `profiles`, `courses`, `study_packs`, and `sources`. The
SQL migrations in `supabase/migrations/` are the source of truth. The TypeScript types in this folder
are application contracts mapped from those rows; they are not generated Supabase client types yet.
Regenerate client types with the Supabase CLI when a linked database is available, then keep the
mappings in sync.

Task 004 Phase 2A adds the ingestion migrations in the same folder. They are applied to the hosted
Dawai project and committed in `94f92bd`. The Task 003 source repository and
schemas remain narrowed to the restricted grants: authenticated callers can create only user-authored
source fields and update only `title`/`metadata`. Processing, storage, extraction, and attempt state
are written by the server-only service-role RPC adapter. Phase 2B adds read-only attempt and cleanup
repository methods for the ingestion UI and service orchestration; it does not widen client writes.
See “Task 004 Phase 2A/2B migrations” below.

Task 005 Phase C is implemented locally (uncommitted). Governance migrations exist under `supabase/migrations/20261202090000/01/02_ai_governance_*` (schema, RLS/grants, service-only RPCs) with pgTAP coverage in `supabase/tests/ai_governance.test.sql`. The durable Postgres governor adapter is `src/server/ai/durable-governor.ts` and uses a narrow service-role RPC allow-list (`src/server/supabase/ai-governance-transport.ts`). No hosted AI migration has been applied and live provider execution remains blocked in `AiInvocationService`.
Task 005 is specification-only for live execution. Its proposed AI usage tables, price snapshots, governance RPCs, and
RLS policies in `docs/specs/task-005-ai-infrastructure.md` are not implemented; no AI migration
exists.

## Schema

| Table         | Ownership                 | Notes                                                                  |
| ------------- | ------------------------- | ---------------------------------------------------------------------- |
| `profiles`    | `id = auth.users.id`      | Display name and JSON learning preferences. No auth secrets or email.  |
| `courses`     | `user_id → auth.users.id` | Optional containers. Course code is unique per user, case-insensitive. |
| `study_packs` | `user_id → auth.users.id` | `course_id` is optional. A pack may exist without a course.            |
| `sources`     | `user_id → auth.users.id` | Always attached to one study pack via a same-owner composite FK.       |

- A study pack's `course_id` is optional and uses a composite foreign key to ensure the course
  belongs to the same user.
- A source's `study_pack_id` is required and uses a composite foreign key to ensure the pack belongs
  to the same user.
- Deleting a course detaches its packs (`ON DELETE SET NULL` for `course_id`). Deleting a pack
  cascades its sources. Deleting the auth user cascades every owned row.
- `sources` stores source type, provenance/locator fields, processing status, and an optional failure
  message. It does not store a processing token, chunks, embeddings, lessons, or generated content.
  The only live processing token is on `source_ingestion_attempts`.
- `created_at` and `updated_at` are server-managed. A trigger sets `updated_at` on every update.

## Ownership, grants, and RLS

- `user_id` defaults to `auth.uid()`; repository methods never accept a caller-supplied user ID.
- RLS is enabled on all four tables. Explicit `select`, `insert`, `update`, and `delete` policies only
  allow `authenticated` users to access their own rows.
- Anonymous callers have no table privileges and no policies.
- Table-level privileges are revoked, then `select`/`delete` and column-scoped `insert`/`update`
  access are granted. `id`, `user_id`, `created_at`, and `updated_at` cannot be written by an
  authenticated caller.
- Ownership columns are also checked by RLS on update, so a compromised or alternate client cannot
  reassign a row by editing `user_id`.
- Profile provisioning is an `auth.users` trigger with a minimal `insert ... on conflict do nothing`.
  It does not require a service-role key or an app-side registration step. The migration also
  backfills existing auth users.
- No service-role client exists in this boundary. User-scoped work uses
  `createSupabaseServerClient()` (publishable/anon key plus the user's cookies).

## Repository API

`createLearningRepositories(supabase)` returns:

- `profiles`: `get`, `update`
- `courses`: `list`, `getById`, `create`, `update`, `delete`
- `studyPacks`: `list`, `getById`, `create`, `update`, `delete`
- `sources`: `listByStudyPack`, `getById`, `create`, `update`, `delete`
- `sourceAttempts`: `getById`, `listBySourceIds` (read-only)
- `storageCleanup`: `listBySourceIds`, `listOpen` (read-only)

Attempt and cleanup writes are intentionally absent from this boundary. The ingestion service uses
the allow-listed service-role RPC adapter for reserve/upload/process/finalize/cleanup transitions.
Owner reads are column-limited: `source_ingestion_attempts.processing_token` and
`storage_cleanup_ledger.delete_claim_token` are not granted to authenticated callers. Source reads
use an explicit safe column list instead of `select("*")`, and `sources` has no processing-token
column at all.

Inputs are validated with zod before a request is sent. Database errors are mapped to
`RepositoryError` codes (`invalid_input`, `not_found`, `conflict`, `forbidden`, `unavailable`,
`unknown`) with safe messages; raw Postgres/PostgREST messages stay in the internal `cause`.

Rules:

- Create the Supabase client per request and pass it to `createLearningRepositories()`. Never cache
  the client or repositories in module scope.
- Do not add `userId` parameters. Identity comes from the verified JWT and `auth.uid()`.
- Do not import this implementation or Supabase clients into presentation components.
- An update returning `null`, or a delete returning `false`, may mean the row does not exist or is
  invisible under RLS. Callers must present that honestly rather than assuming success.
- The current row types are manually mapped because no linked CLI-generated `Database` type is
  committed. This is a known Task 003 limitation, not a claim that generated types are present.

## Task 004 Phase 2A/2B migrations (applied)

The ingestion migrations are:

1. `20261106090000_add_ingestion_schema.sql` — adds extraction/storage/processing metadata and the
   active attempt pointer to `sources`; creates `source_ingestion_attempts`, the durable
   `storage_cleanup_ledger`, and the service-only `ingestion_limits` row; adds same-owner foreign
   keys and indexes; queues cleanup on source or attempt deletion; and enforces the 10-source and
   20-pack limits with transaction-scoped advisory locks.
2. `20261106090100_ingestion_rls_and_grants.sql` — narrows `sources` grants to `select`/`delete`
   plus insert of the user-editable source fields and update of `title`/`metadata`; makes attempts
   and ledger rows owner-readable but not client-writable; keeps the limits row service-only; keeps
   service-role access for the protected RPCs.
3. `20261106090200_ingestion_rpc_and_storage.sql` — defines ownership-checked, `security definer`
   RPCs for reserve/upload/begin/finalize/fail/expire/cancel and cleanup claim/complete, grants
   execute only to `service_role`, and creates the private `source-files` bucket. It does not create
   a policy on `storage.objects`; hosted `postgres` does not own that table. The restrictive client
   policy is a separate privileged step in `supabase/scripts/storage_source_files_policy.sql`.
   Cleanup requires a claim token and a verified Storage `deleted`/`missing` outcome;
   `delete_not_before` is the signed-upload token expiry so late token replay cannot recreate an
   object after a successful `missing` verification.

Abuse limits are centralized in the service-only `ingestion_limits` row: 3 outstanding upload
reservations per student, 1 active processing attempt per source, 10 processing starts per student
per rolling hour, 3 processing starts per source per rolling hour, a 24-hour abandoned-reservation
TTL, 100 MB of outstanding staged uploads per student, and bounded cleanup claims. Change the row in
a reviewed migration; do not hard-code a second copy in application code.

The server-only adapter lives in `src/server/documents/ingestion/rpc-adapter.ts` and uses the narrow
transport in `src/server/supabase/service-role.ts`. It validates inputs and responses with zod, maps
database errors to stable codes, and never exports the privileged Supabase client. The caller must
resolve the actor from the validated session server-side and pass that id explicitly.

Phase 2B adds the server-only orchestration in `src/server/documents/ingestion/service.ts` and the
narrow Storage adapter in `storage-adapter.ts`. Authenticated Server Actions in
`src/features/ingestion/server` call the service with the verified actor ID; presentation components
only see serializable summaries. The service coordinates attempts, duplicate detection, replacement,
deadlines, signed uploads/downloads, and cleanup retries, but it is not a background worker. The
tested hosted ingestion paths were live-verified against Dawai.

Important limits of this implementation:

- The migrations are applied to hosted Dawai. They were also executed against a disposable embedded
  PostgreSQL 17 harness with pgTAP; the official `npx supabase test db` command, the authenticated
  study-pack browser flow, account-deletion draining, and a production background cleanup worker
  remain unverified or unimplemented.
- `sources.text_content` has a 100,000-character check and ready rows have an extracted-content
  check. Both are `NOT VALID` for legacy rows. PostgreSQL enforces them on new or updated rows. Run
  `supabase/scripts/preflight_ingestion_constraints.sql`, resolve every reported row without
  truncating or deleting data, then `VALIDATE CONSTRAINT`.
- The reserved-upload cleanup path records `delete_not_before` and requires a verified Storage
  outcome. Phase 2B implements the delete/revalidate flow, bounded best-effort cleanup after
  authenticated ingestion actions, and explicit idempotent retries in the service and Storage
  adapter. Best-effort work is capped at two claims and a two-second budget; source and pack
  deletion use a five-second budget, and an explicit retry uses a ten-second budget. Unfinished
  claims stay leased for a later retry. A database source deletion that succeeds while Storage
  cleanup cannot start returns `cleanup: null` and an honest pending message, not a false deletion
  error. The fixed hosted cleanup transport was live-verified; there is no production background
  worker, so cleanup remains action-triggered plus explicit retry.
- The parser layer is now wired into the local ingestion orchestration, not directly into routes or
  UI components. It remains independent of the migrations. DOCX XML is validated for DTD/entity
  rejection, entity-reference restrictions, nesting depth, element/attribute counts, and malformed
  markup before Mammoth sees it.
- Account deletion and cleanup-ledger draining are not implemented. A future account-deletion flow
  must drain the ledger before deleting the auth user; the current cleanup claim RPC rejects a
  deleted actor.

## Migrations and integration tests

The migration set is:

1. `20261102090000_create_learning_tables.sql` — tables, constraints, indexes, FKs, and update
   triggers.
2. `20261102090100_learning_rls_and_grants.sql` — RLS policies and column-level grants.
3. `20261102090200_provision_profiles.sql` — signup trigger and existing-user backfill.
4. `20261106090000_add_ingestion_schema.sql` — Task 004 ingestion schema, limits, attempts, ledger.
5. `20261106090100_ingestion_rls_and_grants.sql` — Task 004 RLS and least-privilege grants.
6. `20261106090200_ingestion_rpc_and_storage.sql` — Task 004 protected RPCs and private Storage
   bucket. The restrictive `storage.objects` policy is applied separately with a privileged role.

`supabase/tests/learning_database.test.sql` is a 41-assertion pgTAP suite for profile provisioning,
anonymous denial, cross-user reads and mutations, ownership reassignment, cross-user course/pack
association rejection, valid owner CRUD, constraints, course detachment, and cascades.

`supabase/tests/ingestion_security.test.sql` is a 97-assertion pgTAP suite for the Phase 2A
ingestion boundary: protected RPC execution, RLS/grants, cross-user rejection, attempt-token and
cleanup-claim-token denial, absence of a source processing token, upload reservation and staged-byte
quotas, source/pack limits, rolling-hour processing limits, one-active-attempt enforcement, processing
leases and timeouts, abandoned reservations, late-token timing, cleanup claim/completion fencing,
concurrent claims, repeated cleanup, retry failures, and account deletion.

`supabase/scripts/preflight_ingestion_constraints.sql` is a read-only preflight for legacy source
rows before `VALIDATE CONSTRAINT`. It reports every failing group, prints sample row IDs or IDs with
counts, and raises an exception instead of changing data. It also checks source/pack and pack/course
ownership mismatches, more than 10 sources in a pack, and more than 20 packs for a student.

Run locally:

```bash
npx supabase start
npx supabase db reset
npx supabase test db supabase/tests/learning_database.test.sql
npx supabase test db supabase/tests/ingestion_security.test.sql
```

`db reset` is a **local-only** reset. Do not use it against the hosted Dawai project. Applying
migrations to the linked project requires review, credentials, and explicit approval; the exact
command is documented in `README.md` and `supabase/README.md`.

## Known limitations

- The three Task 003 migrations are applied to the hosted Dawai project, and hosted RLS was verified
  with two dedicated users through Auth/PostgREST (68/68 checks). The test users and their rows were
  removed; cascade and orphan checks returned zero.
- The three Task 004 ingestion migrations are applied to hosted Dawai. Live ingestion, cross-user
  isolation, signed upload/download paths, the fixed Storage cleanup transport, and cleanup-ledger
  behavior were verified; the database was returned to baseline. The official `npx supabase test db`
  command, the authenticated study-pack browser flow, account-deletion draining, and a production
  background cleanup worker remain unverified or unimplemented. No CI database job exists yet.
- The TypeScript row mappings are hand-maintained because no generated `Database` type is committed.
- Phase 2B implements the study-pack UI, Server Actions, ingestion orchestration, SSRF protection,
  signed upload/download flow, bounded best-effort cleanup, and explicit cleanup retries. Chunking,
  embeddings, retrieval, generated learning content, and a production background cleanup worker
  remain outside scope. The unit/component tests and pgTAP suite are not a substitute for the hosted
  verification record. The only study-pack E2E coverage is the guest-redirect assertion; an
  authenticated local-Supabase strategy is proposed in `docs/testing/study-pack-e2e.md`.
