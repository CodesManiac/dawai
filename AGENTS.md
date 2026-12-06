# AGENTS.md — Dawai

This file is the operating manual for anyone (human or agent) changing this repository. Read it
before writing code. If a change requires breaking a rule here, update this file in the same change
and explain why.

## Project and current scope

Dawai is an AI-powered learning companion for documents, webpages, and educational video. The
target experience is source-grounded explanation, audio lessons, interactive tutoring, quizzes, and
personalized feedback. The intended portfolio release is a publicly accessible MVP that real users
can register for and use, not only a private learning tool or demonstration. Public-MVP release gates
are recorded below and in `README.md`; deferring one is not a claim that it is complete.

**Product philosophy:** "Don't just summarize what I'm supposed to learn. Teach me until I
understand it." This guides future learning features and educational quality evaluations; it does
not expand the current implementation scope.

**Current state: Task 004 merged at `94f92bd`; Task 005 Phases A–C accepted locally on
`feat/task-005-ai-infrastructure` (uncommitted, commit preparation). Phase D pending.**
Task 002 authentication and Task 003’s learning database remain the merged baseline: email/password
accounts, server-validated sessions, a protected dashboard, Supabase Auth flows, `profiles`,
`courses`, study packs, and sources with RLS, column-level grants, same-owner composite foreign keys,
and typed repositories.

Task 004 Phase 1 added the server-only parser layer for PDF, DOCX, TXT, and HTML, dependency
evaluation, and local adversarial and performance tests. Phase 2A hardened the forward-only ingestion
migrations with service-only abuse limits, protected RPCs, a durable cleanup ledger, pgTAP coverage,
a narrow server-only service-role RPC adapter, DOCX XML hardening, and a read-only existing-data
preflight. Phase 2B adds the authenticated study-pack workspace and server-only ingestion workflow:
pack create/list/view/delete, document/text/public-URL sources, signed direct-to-Storage uploads,
extraction, duplicate detection, replacement, retry, cancellation, deadline enforcement, download
authorization, bounded best-effort cleanup, and idempotent cleanup retries.

The three Task 004 ingestion migrations are applied to the hosted Dawai project and committed in
`94f92bd`. Live ingestion, cross-user isolation, the fixed Storage cleanup transport (exercised with
`runStorageCleanup()`), and the cleanup ledger were verified against the hosted project. The database
was returned to baseline: one original auth user, zero Storage objects, zero cleanup debt, and four
preserved terminal cleanup ledger entries. There is no production background cleanup worker, no
account-deletion draining path, and no authenticated study-pack E2E suite. The guest `/study-packs`
redirect is verified in an isolated browser test. The application runs on Next.js 16.4.6 after the
November 2026 security patch. Node.js 24 is the supported runtime: `engines` is `^24.15.0`, `.nvmrc`
selects Node 24, and Vercel is intended to select Node 24 from `engines` (actual deployment runtime,
region, and limits remain unverified). The repository also contains the Task 001 shell, design
tokens, shared primitives, contracts, tests, and documentation.

Task 005 Phase A (specification) is accepted and recorded in
[`docs/specs/task-005-ai-infrastructure.md`](docs/specs/task-005-ai-infrastructure.md). Phase B is
accepted (locally implemented): `ai@7.0.186` is pinned, and server-only provider-neutral contracts,
config gates, model-policy validation, governance contract/test double, Gateway adapter,
deterministic fake provider, invocation service, safe errors, bounds, timeout/cancellation, and tests
exist. Phase C is accepted (locally implemented and verified): durable AI governance schema/RLS/RPC
migrations, atomic reservation/begin/settle/release/uncertain/reconcile/expire-stale RPCs,
Postgres-backed durable governor adapter, validated pgTAP runner, fresh+populated pgTAP,
real-DB integration suite, deadlock regressions, and explicit financial regression closure on a
disposable local Postgres 17 harness. The three Phase C governance migrations are not applied to
hosted Supabase. No credential is configured or read, no live AI request is made, initial paid AI
budget is $0, and no production model is selected. Live AI execution remains unconditionally blocked
in `AiInvocationService` until separate Phase D approval. Phase D (controlled live-provider
evaluation) is pending. Task 006 (source-grounded lesson generation) is upcoming.

Not implemented, and **not to be added without explicit approval**:

- Course selection in the study-pack UI, search, advanced editing, or a broader learning UI
- Live AI provider calls, prompt/agent product features, or AI routes/UI
- Hosted AI governance migration application or hosted AI config changes
- Chunking, embeddings, retrieval, or `pgvector`
- Further hosted migration/Storage changes, new Storage policies, or deployment changes
- Production background cleanup workers or scheduled cleanup jobs
- OCR, quizzes, TTS/audio generation, tutoring, or analytics
- CI workflows or deployment configuration

Task 004 Phase 2B is merged and live-verified; its Phase A remediation, Next.js security upgrade, and
Batch B cleanup are included at `94f92bd`. Task 005 Phases A–C are accepted locally (uncommitted):
specification, provider-neutral server-only AI infrastructure, durable governance migrations/RPCs,
and a Postgres-backed governor adapter exist and are verified on a disposable local Postgres 17
harness. The three Phase C governance migrations are not applied to hosted Supabase. Live AI
execution remains unconditionally disabled, initial paid AI budget is $0, and no production model is
selected. Phase D (controlled live-provider evaluation) is pending; Task 006 (source-grounded lesson
generation) is upcoming. Further hosted writes, deployment changes, credential rotation, Phase D live
evaluation, and live AI calls require explicit approval. Do not “helpfully” implement the next phase
or task in advance.

## Commands

| Command                         | Purpose                                            |
| ------------------------------- | -------------------------------------------------- |
| `npm run dev`                   | Development server on `http://localhost:3000`.     |
| `npm run build`                 | Production build.                                  |
| `npm run start`                 | Serve the production build.                        |
| `npm run lint`                  | ESLint, including import-boundary rules.           |
| `npm run format`                | Prettier with Tailwind class sorting.              |
| `npm run format:check`          | Formatting verification.                           |
| `npm run typecheck`             | `tsc --noEmit`.                                    |
| `npm run test`                  | Vitest once.                                       |
| `npm run test:watch`            | Vitest watch mode.                                 |
| `npm run test:coverage`         | Vitest with V8 coverage.                           |
| `npm run test:e2e`              | Playwright; starts the dev server automatically.   |
| `npm run check`                 | Format check, lint, typecheck, unit tests.         |
| `npx supabase start`            | Start the local Supabase stack (requires Docker).  |
| `npx supabase db reset`         | Reset the **local** database and apply migrations. |
| `npx supabase db push --remote` | Apply reviewed migrations to the linked project.   |
| `npx supabase test db`          | Run pgTAP database tests locally.                  |

Supabase CLI commands are optional tooling, not npm dependencies. `npx supabase db push` changes the
linked hosted project: use it only after review and only with the approved Dawai project. Never run
`supabase db reset --linked`, `supabase db reset --db-url`, or any other destructive command against
the hosted project. If the CLI, Docker, or credentials are unavailable, do not claim the database was
applied or that RLS was verified live.

On macOS 13, Playwright 1.64 cannot download its current bundled Chromium. Use a previously cached
Playwright Chromium or a working Chrome installation via `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e`.
Chrome 156 aborted headless launches on the verification host, so record which browser actually ran.
Do not commit a machine-specific browser path.

## Architecture map

```text
src/app (routes, layouts, route handlers)
   │
   ├──► src/features/<feature> (vertical slice: UI + use cases + schemas)
   │          │
   │          └──► src/server (cross-feature server capabilities)
   │                   ├── ai/
   │                   ├── documents/
   │                   ├── db/
   │                   └── supabase/
   │
   └──► src/components/{ui,layout,brand} + src/lib (pure shared code)

src/proxy.ts (session refresh + coarse route protection) ──► src/lib + src/server/supabase

supabase/migrations (versioned schema/RLS) ──► local or approved hosted Postgres
supabase/tests (pgTAP behavior tests)       ──► disposable/local Postgres
```

### Allowed dependency directions

| From               | May import                         | Must not import                              |
| ------------------ | ---------------------------------- | -------------------------------------------- |
| `src/app`          | features, components, lib, server  | —                                            |
| `src/features/*`   | components/ui, lib, server, itself | `src/app`; another feature's internals       |
| `src/components/*` | lib, other shared components       | `src/server`, `src/features`, `src/app`      |
| `src/lib`          | other pure lib modules             | React UI with side effects, server, features |
| `src/server/*`     | lib, other server modules          | React, `src/app`, components, features       |
| `src/proxy.ts`     | lib, server                        | React, `src/app`, components, features       |

ESLint enforces these directions where practical. If you find a boundary that ESLint cannot express,
document it and enforce it in review. Do not weaken a rule to make an import compile.

### Layer responsibilities

- **`src/app`** — routing and composition. Page files should stay thin: fetch/validate at the edge,
  then render a feature or shared component. Route handlers belong here and delegate to server
  modules.
- **`src/features`** — one user capability end to end. It owns its UI, schemas, server actions, and
  domain types. Expose a small `index.ts`; no deep imports across features. `src/features/auth` is
  the reference implementation.
- **`src/server/supabase`** — cookie-bound Supabase clients and proxy session refresh. Never import
  React or expose the service-role key. Create a client per request; never cache one in module scope.
- **`src/server/ai`** — provider contracts and (later) vendor adapters. Features depend on
  `AiProvider`, never directly on a model SDK.
- **`src/server/documents`** — extraction, local ingestion orchestration, SSRF-protected public
  fetching, Storage coordination, citation locators, and future chunking. Keep page/timestamp
  provenance with every segment.
- **`src/server/db`** — repository contracts, zod input schemas, row-to-domain mapping, and
  Supabase-backed implementations. Accept a request-scoped client; never accept a user ID from a
  caller; never use a service-role client in this boundary. SQL migrations and RLS policies live in
  `supabase/migrations/`.
- **`supabase/`** — versioned SQL migrations and pgTAP integration tests. The migrations are the
  schema source of truth; review them before applying and never run a destructive reset against the
  hosted project.
- **`src/components/ui`** — feature-agnostic primitives. Promote a component here only when more
  than one feature shares the same semantics.
- **`src/lib`** — pure utilities, environment access, and static config. No React, no network, no
  database.
- **`src/proxy.ts`** — refreshes sessions and performs coarse redirects. It is an optimistic gate;
  layouts and pages must re-check identity on the server.

## Non-negotiable rules

1. **Do not fabricate functionality.** Never claim auth, persistence, AI, uploads, or retrieval
   work unless it is implemented and tested. Label concepts, mocks, and unverified live paths
   clearly.
2. **Do not hardcode secrets.** No API keys, tokens, service-role keys, or credentials in source,
   tests, fixtures, screenshots, or docs. Use `.env.local` and `.env.example` placeholders.
3. **Do not use `NEXT_PUBLIC_*` for secrets.** Anything public is shipped to the browser.
4. **Do not add dependencies casually.** Justify each addition against the platform, an existing
   dependency, or a small amount of local code. Remove unused packages in the same change.
5. **Do not use raw colors or one-off typography.** Use semantic tokens from `globals.css`. New
   palette values require design approval and contrast checks.
6. **Do not bypass the layer boundaries.** No Supabase/AI SDK calls in components. No data fetching
   in UI primitives. No route imports from features.
7. **Keep the scope of the current task.** No opportunistic schema, RAG, provider, or additional
   auth-provider work.
8. **TypeScript is strict.** Avoid `any`; use `unknown` plus validation or a narrow type. Prefer
   `satisfies` for object literals whose shape should be checked without widening.
9. **Server by default.** Add `"use client"` only to the leaf component that needs state, effects,
   or browser APIs. Keep client bundles small.
10. **Accessibility is part of done.** Labels, keyboard access, focus visibility, reduced motion,
    and contrast are not follow-up work.

## Implementation conventions

### TypeScript and React

- Use the App Router. Server Components are the default; client components are leaves.
- Use named exports for components and utilities. Next.js route files keep their reserved default
  exports.
- Use `import type` for type-only imports (enforced by ESLint).
- Prefer `type` aliases for props; use interfaces for extendable contracts.
- Use Server Actions for mutations. Do not create REST endpoints just to call them from the same
  app. Use route handlers for webhooks, uploads, streaming, third-party callbacks, and auth
  callbacks.
- Validate all external input at the boundary (request body, search params, form data, env). Add
  `zod` with the first real validation need; do not hand-roll complex validators.
- Return serializable data from server components/actions. Never pass class instances or clients to
  the browser.
- Handle loading, empty, error, and unauthorized states explicitly when a real flow is built.

### File and naming conventions

- Directories and component files: `kebab-case.tsx` (for example `hero-study-panel.tsx`).
- Components/types: `PascalCase`; functions/variables: `camelCase`; constants: `SCREAMING_SNAKE_CASE`
  only for true constants.
- Route-local components live in a private `_components/` folder inside the route segment.
- Colocate tests next to source: `button.test.tsx` beside `button.tsx`.
- Prefer one responsibility per file. Split a component when it owns unrelated state or markup.

### Styling

- Use Tailwind utilities and the semantic tokens generated from `src/app/globals.css`.
- Use `cn()` from `src/lib/utils.ts` for conditional/conflicting classes.
- Use `cva` for variant-rich primitives; keep variant names semantic, not visual.
- Do not add a `tailwind.config.ts`; Tailwind 4 is configured in CSS with `@theme inline`.
- Dark is the only theme. Do not add a theme toggle or a light palette without design approval.
- Use `font-sans` for product chrome and `.learning-content` / `font-serif` for long-form learning
  material.
- Avoid arbitrary values when a token exists. If a one-off is necessary, keep it local and explain
  it.
- Motion must be subtle and respect `prefers-reduced-motion`. Do not animate content that users
  need to read.

### Accessibility and contrast

- Use semantic landmarks (`header`, `nav`, `main`, `footer`) and exactly one `h1` per page.
- Every form control needs a visible label. Placeholders are hints, not labels.
- Do not use purple `#8E05C2` for small text on navy (2.72:1). It is a surface/graphic color.
- Use `#CCDEF6` or white for body text on navy. Check contrast on elevated surfaces, not just the
  canvas.
- Status must include text or an icon plus text; color alone is not sufficient.
- Keep the skip link, focus outline, and reduced-motion behavior intact.
- New interactive components require keyboard testing and an accessible name.

### Auth and sessions

- Authentication is server-authoritative. Resolve identity with `getCurrentUser()` or
  `requireUser()`; never accept a user ID, email, or role from a form or client component.
- Use `createSupabaseServerClient()` per request. Never cache a client in module scope or pass one to
  the browser. Session refresh belongs in `src/proxy.ts`; protected layouts must still re-check.
- Only publishable/legacy anon keys may be public. Reject `sb_secret_*` and `service_role` values in
  `NEXT_PUBLIC_*`. Do not add a service-role client without an approved, narrowly scoped need.
- Auth mutations go through Server Actions in `src/features/auth/server`. Validate input with zod
  and map provider error codes; never forward raw Supabase error messages or log credentials.
- Sanitize every post-auth destination with `sanitizeRedirectPath()`. Reject absolute URLs,
  protocol-relative URLs, backslashes, dot-segment normalization, encoded path separators, control
  characters, and auth screens.
- Keep Supabase imports out of presentation components. UI may import auth actions and client-safe
  components only.
- Recovery and resend responses must stay generic so they do not reveal whether an account exists.
- Password reset is recovery-only. Authorize it with `getRecoveryAuthorization()`: Supabase's signed
  JWT `amr` claim must contain a `recovery` entry with a timestamp no older than 60 minutes. Never
  trust a client flag, hidden field, or ordinary authenticated session for reset authorization.
- Authenticated password change is a separate flow. Require the current password before setting a
  new one; do not reuse the recovery reset action for signed-in users.
- A completed reset revokes every session, including the recovery session, and returns to sign-in.
  An authenticated password change revokes other sessions. Report partial revocation honestly.
- If a sign-out revocation call fails, clear local auth cookies with `clearSupabaseAuthCookies()` so
  stale cookies cannot keep rendering protected pages. Show a partial-result notice; do not claim
  every session was revoked.
- PKCE email links are browser-bound. Copy must tell users to open the link in the same browser.

### Learning data and repositories

- The learning schema is `profiles`, `courses`, study packs, and sources. A study pack may exist
  without a course; a source always belongs to one study pack.
- Access through `createLearningRepositories()` in `src/server/db` with a request-scoped
  `createSupabaseServerClient()`. Never pass a user ID to repository methods; `user_id` is filled by
  `auth.uid()` and enforced by RLS.
- Presentation components must not import Supabase clients or repository implementation. Features
  and routes compose server use cases/actions; map repository errors to safe UI messages.
- Keep ownership and system fields (`id`, `user_id`, timestamps) out of client-editable column
  grants. Do not "fix" a denial by widening grants or disabling RLS.
- Same-owner relationships are enforced by composite foreign keys as well as RLS. Do not replace
  them with client-side checks or an application-only invariant.
- Profile rows are provisioned by the `auth.users` trigger, with a minimal backfill. Do not make
  signup depend on the app inserting a profile, and do not require a service-role client.
- Store source provenance fields and processing state only. Extraction, chunking, embeddings,
  retrieval, and generated learning content remain future tasks.
- Every schema change needs a migration plus RLS/privilege review and pgTAP coverage. Apply it
  through the reviewed CLI flow; do not make ad hoc DDL changes in the dashboard.
- A migration is not verified just because it applies. Cross-user isolation, anonymous denial,
  ownership immutability, association rejection, CRUD, and cascade behavior must be tested against a
  real Postgres/Supabase instance.

### Ingestion (Task 004)

- Source extraction lives in `src/server/documents/parsers` and is server-only. Supported inputs are
  PDF, DOCX, strict UTF-8 TXT, and static HTML. There is no OCR, headless browser, JavaScript
  execution, or arbitrary URL fetching in the parser layer. Validate every boundary input and reject
  malformed files with a typed error.
- Approved product limits are 10 MiB per file and 100,000 extracted characters per source, without
  silent truncation. A study pack may hold at most 10 sources; a student may own at most 20 study
  packs. Count pending, processing, ready, and failed sources; deleting a source frees a slot.
- Duplicate detection is SHA-256 of normalized extracted text, scoped to one study pack. A
  replacement is staged and committed all-or-nothing while preserving the source ID and the previous
  ready content until commit.
- Protected processing, extraction, storage, and ownership fields are written only through narrow
  ownership-checked PostgreSQL functions called by a server-only service-role adapter. Resolve the
  actor from the validated session server-side; never accept an actor ID, state transition, or
  processing token from the browser. Never expose, log, or bundle the service-role key, signed URLs,
  or processing tokens. The authoritative live token is `source_ingestion_attempts.processing_token`;
  `sources` must not store a redundant token. Owner reads of attempt and cleanup rows are
  column-limited, and live `processing_token` and `delete_claim_token` values are service-role-only.
  Source repository reads use an explicit safe column list, never `select("*")`.
- The ingestion RPCs enforce ownership, attempt state, processing tokens, deadlines, duplicate
  handling, limits, and the cleanup ledger in PostgreSQL. Grant `execute` only to `service_role`;
  revoke it from `public`, `anon`, and `authenticated`. Re-authorize existence and ownership
  defensively inside each function.
- Storage is private. Use server-generated unique object paths, `x-upsert: false`, and revalidate
  downloaded size, SHA-256, and MIME type before finalize. Never use `upsert: true`; a signed upload
  token is replayable until expiry. Downloads use short-lived signed URLs after server-side
  ownership validation, a `${actorId}/${sourceId}/${attemptId}/original` path check, and a
  cross-check against the matching ready attempt row. Private Storage plus
  RLS-enabled `storage.objects` with zero client policies (default-deny) is sufficient: the server
  signs and reads every object with the service role (which bypasses RLS), and the browser only ever
  receives short-lived signed URLs. The normal migration role must not create a policy on
  `storage.objects`. `supabase/scripts/storage_source_files_policy.sql` is retained as optional
  defense-in-depth (a `RESTRICTIVE` deny policy applied later by the `storage.objects` owner or a
  member of that role, if desired). Run
  `supabase/scripts/verify_storage_source_files.sql` after the bucket is created to confirm it is
  private, limits and MIME allow-list match, RLS is enabled, and no client-access policy exists.
- Cleanup is recorded in the durable owner-scoped ledger before work starts. A claim issues a
  `delete_claim_token`; completion requires the matching token, a live lease, and a verified Storage
  `deleted`/`missing` outcome. `delete_not_before` is the signed-upload token expiry so cleanup cannot
  run while a late token could still recreate the object. Run a small, time-boxed best-effort cleanup
  after authenticated ingestion actions, bound deletion and explicit retry cleanup too, leave
  unfinished claims leased for a later retry, and keep explicit retry as the fallback. Do not add
  background workers or claim deletion succeeded before the ledger records it. Treat an
  already-missing object as success. Count only `delete_pending`/`deleting` as pending cleanup;
  `reserved`, `staged`, and `active` are live or staged uploads, not cleanup debt. Report the actual
  remaining ledger count after a bounded batch and distinguish rows waiting for `delete_not_before`
  from rows eligible now. Preserve ledger rows for reconciliation. If a database source deletion
  succeeds but cleanup cannot start or finish, report the deletion as successful with unconfirmed
  Storage cleanup, not as a deletion failure.
- Abuse limits live in the single service-only `ingestion_limits` row: 3 outstanding upload
  reservations per student, 1 active processing attempt per source, 10 processing starts per student
  per rolling hour, 3 processing starts per source per rolling hour, a 24-hour abandoned-reservation
  TTL, 100 MB of outstanding staged uploads per student, a 60-second processing lease, and bounded
  cleanup claims. Change them through a reviewed migration, not a second application-side copy.
- Parser dependencies are `pdfjs-dist` (legacy Node build), `mammoth`, and `cheerio/slim`. TXT uses
  strict native UTF-8 decoding; HTML uses bounded charset detection with native `TextDecoder`. Word
  counts use `Intl.Segmenter` with a documented fallback. Do not add a ZIP/OCR/browser dependency
  without evaluating it against the bounded custom DOCX validator and the approved scope.
- DOCX `.xml`, `.rels`, and `.vml` entries are validated before Mammoth: DOCTYPE/DTD/ENTITY
  declarations, unknown or unterminated entities, invalid numeric references, malformed markup,
  non-UTF-8 declarations, invalid XML characters, and excessive depth/element/attribute counts are
  rejected. Keep the adversarial fixtures and limits in sync with the validator.
- The local Phase 2B flow is split between the authenticated Server Actions and UI in
  `src/features/ingestion` and the server-only orchestration in
  `src/server/documents/ingestion`. Server Actions call `requireUser()`, create request-scoped
  repositories, and pass the verified actor ID to the ingestion service. Presentation components
  never import the service-role client or call Supabase directly.
- Public URL ingestion goes through `public-address.ts` and `public-html.ts`: HTTP/HTTPS on ports
  80/443 only; resolve all addresses and reject localhost, private, link-local, reserved,
  IPv4-mapped, and local-use NAT64 targets; pin the validated address; revalidate every redirect;
  reject HTTPS-to-HTTP downgrades; and bound content type, charset, response size, timeout, and
  non-identity content encodings. There is no JavaScript execution, authenticated-page fetch, OCR,
  headless browser, or arbitrary protocol.
- Document uploads use a browser helper that hashes and uploads bytes to a server-minted signed URL
  with `x-upsert: false`, real progress, cancellation, and a pre-hash size guard. The server
  re-downloads the object and verifies size, SHA-256, MIME type, and file signature before
  extraction. Never accept the browser's claimed hash or size as proof.
- The orchestration service enforces the 10 MiB file limit, 100,000 extracted-character limit,
  10-source and 20-pack limits, duplicate detection scoped to the pack, one active attempt per
  source, rolling-hour processing limits, a 60-second local operation budget, and the earlier of
  that budget and PostgreSQL's processing deadline. A failed replacement preserves the previous
  ready content and source ID.
- Study-pack routes are `/study-packs` and `/study-packs/[id]`. They expose create/list/view/delete,
  source add/preview/retry/replace/delete, status badges, word counts, and cleanup retry. Keep
  course selection, search, advanced editing, and broader learning UI out of scope until approved.
- The Phase 2A/2B migrations are applied to hosted Dawai and were live-verified; the Task 003 source
  repository and schemas are narrowed, pgTAP coverage exists, and the preflight script is in
  `supabase/scripts/preflight_ingestion_constraints.sql`. Hosted verification covered ingestion,
  cross-user isolation, the fixed Storage cleanup transport, and cleanup-ledger behavior. The
  authenticated study-pack browser flow, account-deletion draining, and the production background
  cleanup worker remain unverified or unimplemented. Do not re-apply the migrations or make further
  hosted changes without approval.
- The Vercel Node.js runtime supports long functions but its request-body limit is below the 10 MiB
  file limit. Direct-to-Storage signed uploads are required; deployment limits, function duration,
  region, and the selected runtime remain unverified.

### Server, AI, and data

- AI access goes through `AiProvider` (`src/server/ai/provider.ts`). Adapters may import vendor SDKs;
  features must not.
- Persist source provenance (page, timestamp, URL) with extracted segments so citations survive
  retrieval.
- Keep the service-role Supabase key server-only. Prefer the publishable/anon key plus RLS for
  user-scoped queries. Task 004 Phase 2B adds a narrow server-only transport in
  `src/server/supabase/service-role.ts`, an allow-listed RPC adapter, and a Storage adapter. They are
  called only by authenticated Server Actions after `requireUser()`; never export the privileged
  client, widen the allow-list, or wire it to the browser. Never expose the key, signed URLs,
  processing tokens, or user content to the browser or logs.
- Every user-owned table has RLS enabled and explicit per-operation policies for `authenticated`;
  `anon` has no table privileges or policies. Grants are column-scoped so clients cannot set
  ownership or system fields.
- Migrations live in `supabase/migrations/` and are applied through the reviewed CLI flow. Back up
  first; never use a destructive reset against a hosted project.
- Do not log prompts, source text, auth tokens, or user content by default. Redact secrets and
  personal data with `src/lib/security/redaction.ts`. Development logging must not forward browser
  console output to the terminal, log Server Action arguments, or include full fetch URLs; keep the
  auth callback out of incoming-request logs. Never log signed URLs, authorization headers, cookies,
  processing tokens, or URL query/fragment credentials.
- Add timeouts/cancellation and bounded retries to external calls. Fail visibly rather than silently
  returning fabricated content.

### Testing

- Test behavior, not implementation details. Avoid snapshot tests for UI.
- Unit-test pure logic and component contracts (variants, accessible names, state).
- Add Playwright coverage for each primary user flow and for regressions that unit tests cannot catch.
  Auth E2E must cover protected-route redirects, unsafe `next` values, live failure paths, and small
  viewports (320 px and up).
- Test failure paths where the product can fail: empty sources, invalid input, provider errors,
  insufficient permissions.
- Database behavior belongs in `supabase/tests/*.test.sql` (pgTAP). Cover cross-user reads and
  mutations, anonymous denial, ownership immutability, cross-user association rejection, valid CRUD,
  and FK/cascade behavior. Mocked repository tests are not proof of RLS.
- Run `npx supabase test db` against a disposable/local database. If Docker, credentials, or the CLI
  are unavailable, record that the live database paths remain unverified; do not substitute mocks
  for database proof.
- Do not mock the thing under test. Mock network boundaries with realistic fixtures. Automated tests
  must not create real users or send real confirmation/recovery email; verify those paths manually
  with a designated test account and record what remains unverified.
- No coverage threshold exists yet and CI is deferred. Add thresholds with the CI task; do not claim
  coverage is enforced.
- A test that only renders a component without asserting meaningful behavior is not sufficient
  coverage for a new feature.

### Documentation and git

- Update `README.md` when setup, commands, stack, or architecture changes.
- Update `src/server/db/README.md` when the schema, policies, repository boundary, or migration
  workflow changes.
- Update this file when a boundary or convention changes.
- Keep `.env.example` in sync with every new variable; never add real values.
- Use focused commits with conventional prefixes (`feat:`, `fix:`, `chore:`, `docs:`, `test:`,
  `refactor:`). Do not commit generated output (`.next`, coverage, Playwright artifacts).
- Do not rewrite or discard unrelated user changes.

## Definition of done

A change is complete only when:

- [ ] The implementation matches the approved task scope and this document.
- [ ] No secrets, fake integrations, or placeholder claims of functionality were introduced.
- [ ] `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm run test` pass.
- [ ] `npm run build` passes for route, layout, or server changes.
- [ ] `npm run test:e2e` passes for user-facing flows (or the reason it cannot run is recorded).
- [ ] Database changes include a reviewed migration and pgTAP coverage; RLS is verified against a
      disposable/local Postgres, or the unverified live path is stated explicitly.
- [ ] New behavior has tests, including at least one failure/edge case.
- [ ] Accessibility basics are verified: keyboard path, labels, focus, contrast, reduced motion.
- [ ] README/AGENTS/.env.example are updated if the change affects them.
- [ ] The completion report states what was verified and what remains unverified.

## Public MVP release gates

The public-release objective is real. Keep these tiers distinct in plans and reports.

**Before continuing feature development:** Task 004, its Phase A remediation, the Next.js security
upgrade, the Batch B cleanup, and the three ingestion migrations are merged at `94f92bd`. Targeted
credential remediation was completed through supported global sign-out and is documented in
`docs/security/credential-remediation.md`; residual forensic uncertainty remains because the original
artifact was unavailable and historical token exposure could not be conclusively classified. Do not
reopen the historical investigation or perform additional credential remediation. Keep the local
definition of done green. Task 005 Phases A–C are accepted locally (uncommitted); Phase D remains
pending controlled live-provider evaluation. Do not apply hosted AI governance migrations, make live
AI calls, configure/read real credentials, select a production model, or enable paid spend ($0
ceiling) without explicit approval. Task 006 (source-grounded lesson generation) is upcoming.

**Before public deployment:** authenticated end-to-end ingestion verification; production runtime,
region, request-body, and function-duration verification; production environment configuration;
automated Storage cleanup and abandoned-upload handling; account deletion with associated data and
Storage cleanup; AI usage limits and abuse protection; privacy disclosures and user controls;
production error and cost monitoring; and end-to-end verification of the core learning experience.
The Server Action request-body limit is below the 10 MiB file limit, so direct-to-Storage uploads
must remain the only document path.

**Deferred until commercial launch:** course selection, search, advanced editing, and broader
learning-library UX; collaboration, sharing, roles, and institution administration; billing and
usage analytics; additional AI vendors/models, media formats, and localization. Accessibility,
security, data ownership, and the gates above are not deferred.

## Roadmap (requires approval)

1. **Task 003 (merged):** Profiles and the initial learning schema with RLS, repository contracts,
   and integration tests.
2. **Task 004 (merged at `94f92bd`):** Study pack ingestion. Phase 1 added the parser layer,
   dependency evaluation, tests, and migrations. Phase 2A hardened the database/security foundation,
   added pgTAP coverage, the server-only RPC adapter, DOCX XML hardening, and the existing-data
   preflight. Phase 2B is merged: upload/processing workflow, minimal study-pack/source UI, Storage
   adapter, bounded best-effort cleanup, and idempotent cleanup retries. The migrations are applied
   to hosted Dawai and live ingestion, cross-user isolation, and the cleanup transport were verified.
   The authenticated study-pack E2E suite, account-deletion draining path, production background
   cleanup worker, and deployment limits remain outstanding and require approval.
3. **Task 005 Phase A (accepted):** AI infrastructure and usage-governance specification in
   `docs/specs/task-005-ai-infrastructure.md`.
4. **Task 005 Phase B (accepted, local):** Provider-neutral contracts, config and model-policy
   gates, Gateway adapter, deterministic fake provider, invocation service, governance
   contract/test double, safe errors, bounds, timeout/cancellation, and tests. No live calls.
5. **Task 005 Phase C (accepted, local):** Durable usage/cost governance schema/RLS/RPCs,
   reservations, settlement/reconciliation, de-identification primitives, and local
   Postgres-backed verification. Hosted migrations not applied; live execution remains hard-blocked.
6. **Task 005 Phase D (pending):** Controlled live-provider evaluation only after separate approval,
   real credentials/config, hosted governance migration application, $0-paid-spend gate preserved,
   and production model/limits decisions.
7. **Task 006 (upcoming):** Source-grounded lesson generation.
8. **Later:** Retrieval, tutoring, quizzes, feedback, audio lessons/TTS, progress model, CI,
   automated accessibility checks, deployment.

Stop after the approved task and report for review. Do not proceed to the next task automatically.
