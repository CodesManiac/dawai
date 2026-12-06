# Dawai

Dawai is an AI-powered learning companion for documents, webpages, and educational video. The
product direction is source-grounded explanation, audio lessons, interactive tutoring, quizzes, and
personalized feedback.

**Product philosophy:** "Don't just summarize what I'm supposed to learn. Teach me until I
understand it."

> **Current state: Task 004 merged at `94f92bd`; Task 005 Phases A–C accepted locally on
> `feat/task-005-ai-infrastructure` (uncommitted). Phase D remains pending.**
> Task 002 authentication and Task 003’s learning database remain the merged baseline: email/password
> accounts, server-validated sessions, a protected dashboard, Supabase Auth flows, and `profiles`,
> `courses`, study packs, and sources with database-enforced ownership and RLS. Task 004 Phase 1 added
> the server-only parser layer for PDF, DOCX, TXT, and HTML. Phase 2A hardened the ingestion database
> and security boundary: protected RPCs, service-role-only limits, pgTAP coverage, a narrow
> server-only RPC adapter, DOCX XML hardening, and a read-only existing-data preflight. Phase 2B adds
> the authenticated study-pack workspace and server-only ingestion workflow: create/list/view/delete
> packs; add PDF, DOCX, TXT, pasted text, or public static HTML; signed direct-to-Storage uploads;
> extraction, duplicate detection, replacement, retry, cancellation, a 60-second operation deadline,
> bounded best-effort cleanup, and idempotent cleanup retries.
>
> The three ingestion migrations are applied to hosted Dawai and committed in `94f92bd`. Live
> ingestion, cross-user isolation, the fixed Storage cleanup transport (exercised with
> `runStorageCleanup()`), and the cleanup ledger were verified against the hosted project. The
> database was returned to baseline: one original auth user, zero Storage objects, zero cleanup debt,
> and four preserved terminal cleanup ledger entries. There is no production background cleanup
> worker, no account-deletion draining path, and no authenticated study-pack E2E suite; deployment
> runtime limits remain unverified. The application runs on Next.js 16.4.6 after the November 2026
> security patch.
>
> Task 005 Phase A (specification) is accepted. Phase B (server-only provider-neutral AI
> infrastructure, fake provider, bounded invocation, config/policy gates, tests) is accepted. Phase C
> (durable governance schema/RLS/RPC migrations, atomic reservation/begin/settle/release/uncertain/
> reconcile/expire-stale RPCs, Postgres-backed durable governor, pgTAP/concurrency/integration
> verification on disposable local Postgres 17) is locally implemented, verified, and accepted.
> The three Phase C governance migrations are **not applied to hosted Supabase**. Live AI execution is
> **unconditionally disabled** (`AiInvocationService` hard block), initial paid AI budget is **$0**,
> and no production model is selected. Phase D (controlled live-provider evaluation) remains pending.
> Task 006 (source-grounded lesson generation) is upcoming.
>
> **Release objective:** Dawai is intended to become a publicly accessible MVP that real users can
> register for and use, not only a private learning tool or demonstration. The mandatory public-MVP
> release requirements are tracked below and are not considered complete merely because they are
> deferred.

## What is in place

- Email/password sign-up, sign-in, sign-out, email confirmation, password recovery/reset, and an
  authenticated password-change flow.
- Server-validated sessions with Supabase SSR, PKCE callback handling, and cookie refresh in
  `src/proxy.ts`.
- A protected `(app)` route group whose layout re-checks the authenticated user on the server,
  including `/account/password`.
- Safe post-login redirects: absolute URLs, protocol-relative URLs, backslash tricks, dot-segment
  normalization, single- and double-encoded path separators, control characters, and auth screens
  are rejected.
- Auth screens built from the Dawai design system with visible labels, keyboard-operable password
  visibility, focus styles, live error/success regions, and no horizontal overflow at 320 px.
- Versioned Supabase migrations for `profiles`, `courses`, `study_packs`, and `sources`.
- RLS on every learning table, deny-by-default anonymous access, column-level grants for
  user-editable fields, and same-owner composite foreign keys.
- A signup trigger that provisions a minimal profile without app-side registration logic or a
  service-role key, plus a backfill for existing auth users.
- Typed repository contracts and Supabase-backed implementations in `src/server/db` with zod
  validation and safe database-error mapping.
- A pgTAP database suite covering cross-user isolation, anonymous denial, ownership immutability,
  association rejection, valid CRUD, and cascade behavior.
- A server-only parser layer in `src/server/documents/parsers` for PDF, DOCX, strict UTF-8 TXT, and
  HTML, with bounded ZIP validation, charset handling, normalized hashing, word counts, typed errors,
  adversarial tests, and local performance benchmarks.
- An authenticated, server-backed study-pack workspace at `/study-packs`: create/list/view/delete packs,
  enforce the 20-pack limit, add sources by signed direct-to-Storage upload, pasted text, or public
  static URL, show Uploading/Processing/Ready/Failed states, preview extracted text and word counts,
  and retry, replace, delete, or retry pending cleanup.
- A server-only ingestion orchestration service with request-scoped repositories, the verified
  session actor, processing attempts, duplicate detection, staged replacement, retry/cancellation,
  the local and PostgreSQL deadlines, and idempotent cleanup.
- An SSRF-protected public HTML fetcher that allows only HTTP/HTTPS on ports 80/443, validates DNS
  and IPs, pins the validated address, revalidates every redirect, rejects private/reserved targets,
  and bounds content type, encoding, response size, and time.
- Forward-only ingestion migrations for attempt metadata, protected RPCs, a durable cleanup ledger,
  service-only abuse limits, concurrency-safe 10-source/20-pack limits, duplicate detection, and a
  private `source-files` Storage boundary. They are applied to hosted Dawai, were live-verified, and
  are committed in `94f92bd`.
- A narrow server-only service-role transport, ingestion RPC adapter, and Storage adapter with zod
  validation, stable error codes, path validation, and no exported privileged client. It is wired
  only to authenticated Server Actions.
- A 97-assertion pgTAP ingestion suite covering grants, RLS, limits, attempts, processing leases,
  token denial, cleanup fencing, late-token timing, and cross-user rejection, plus a read-only
  existing-data preflight script.
- Phase 2B unit/component coverage for orchestration, upload verification, SSRF, Storage retries,
  replacement failure preservation, deadlines, upload helpers, and source UI states.
- A Next.js 16 App Router shell with strict TypeScript and route groups.
- A dark-first design system with semantic tokens, Montserrat UI type, and Source Serif 4 for
  learning content.
- Shared, accessible UI primitives in the shadcn/ui style: button, badge, card, input, progress.
- Feature-oriented boundaries for UI, business logic, database access, AI services, and document
  processing.
- Vitest + Testing Library for unit/component tests and Playwright for end-to-end tests.
- ESLint (including import-boundary rules), Prettier, EditorConfig, and security headers.
- Environment template, setup docs, and architecture rules in `AGENTS.md`.

## Requirements

- **Node.js 24.15 or newer, below Node 25** (`engines` requires `^24.15.0`; `.nvmrc` selects the
  Node 24 line). The test environment (`jsdom` 30) requires 24.15+.
- **npm 11+** (the repository ships a `package-lock.json`; npm 12 was used for verification).
- A Supabase project with email authentication enabled for the auth flows.
- **Supabase CLI 3.x** for applying reviewed migrations and running pgTAP tests. It is invoked with
  `npx` and is not a committed npm dependency.
- **Docker** for `npx supabase start` and local database tests. Applying migrations to the linked
  hosted project does not require a local Docker stack, but it does require an authenticated CLI and
  database access.
- Network access on the first build so `next/font` can fetch and self-host the font files.

## Getting started

```bash
npm install
cp .env.example .env.local
npm run dev
```

Fill in `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` in `.env.local` before
using the auth screens. `NEXT_PUBLIC_APP_URL` falls back to `http://localhost:3000`; set it
explicitly in production so confirmation and recovery emails point at the right host.

Open [http://localhost:3000](http://localhost:3000). The auth entry points are `/sign-in`,
`/sign-up`, and `/forgot-password`. The design reference lives at
[http://localhost:3000/design-system](http://localhost:3000/design-system).

Without Supabase variables the public site still renders, but auth pages show a configuration
notice instead of forms. No credential is logged or rendered.

### Apply the learning migrations

Task 003 and Task 004 migrations are applied to the hosted Dawai project and committed in
`94f92bd`. A fresh checkout still needs the reviewed CLI flow before it can reproduce that state. Do
**not** re-apply migrations or push a changed migration history without review: the hosted schema is
the current source of truth. The Phase 2B UI and Server Actions are wired to the applied columns and
RPCs. The pgTAP suites and preflight passed locally; live ingestion,
cross-user isolation, and the cleanup transport were verified separately against hosted Dawai. To
inspect the migration history:

```bash
npx supabase login
npx supabase projects list
npx supabase link --project-ref <dawai-project-ref>
npx supabase migration list --remote
npx supabase db push --remote --dry-run
```

`npx supabase projects list` must show the existing Dawai project; `link` may prompt for the
database password locally. Do not pass passwords on the command line or paste tokens into chat. The
dry run should report no pending migrations. If it reports a Task 004 file, local and hosted history
have diverged: stop and investigate; do not push. A future migration still requires review, a
Dashboard backup or PITR recovery window, and explicit approval. Use the existing Dawai project, not a
different Supabase project, and do not run a destructive reset against it. The app itself uses only
the publishable key. Full preflight and live RLS steps are in `supabase/README.md`.

For a disposable local database (requires Docker):

```bash
npx supabase start
npx supabase db reset
npx supabase test db supabase/tests/learning_database.test.sql
```

`db reset` is local-only in these instructions. The pgTAP suite creates disposable users, exercises
RLS as `authenticated` and `anon`, and rolls back. Database proof is not implied by mocked repository
tests.

### Supabase dashboard setup

1. In **Project Settings → API**, copy the project URL and the **publishable** key
   (`sb_publishable_…`) into `.env.local`. Legacy anon JWTs also work. Never use a secret
   (`sb_secret_…`) or `service_role` JWT in a `NEXT_PUBLIC_*` variable.
2. In **Authentication → Providers → Email**, keep email enabled. Enable **Confirm email** for the
   confirmation flow. The app also handles projects where confirmation is disabled by signing the
   user in immediately after sign-up.
3. In **Authentication → URL Configuration**, set **Site URL** to `NEXT_PUBLIC_APP_URL` (for
   example `http://localhost:3000`) and add `${NEXT_PUBLIC_APP_URL}/auth/callback` to the redirect
   allow list. For local development, Supabase's suggested `http://localhost:3000/**` wildcard is
   also acceptable.
4. Review **Authentication → Rate Limits** and, for production, configure custom SMTP. Supabase's
   built-in email sender is intended for development and has strict limits.
5. Optional hardening: enable leaked-password protection and keep the minimum password length at 8.
   The app requires at least 8 characters and caps new passwords at 72 characters / 72 UTF-8 bytes
   (bcrypt's limit).

Confirmation and recovery links use the PKCE flow. They must be opened in the same browser that
started the flow, because the code verifier lives in that browser's cookies.

## Commands

| Command                         | Purpose                                                      |
| ------------------------------- | ------------------------------------------------------------ |
| `npm run dev`                   | Start the development server (Turbopack).                    |
| `npm run build`                 | Create a production build.                                   |
| `npm run start`                 | Serve the production build.                                  |
| `npm run lint`                  | Run ESLint across the repository.                            |
| `npm run lint:fix`              | Apply ESLint fixes.                                          |
| `npm run format`                | Format with Prettier, including Tailwind class sorting.      |
| `npm run format:check`          | Verify formatting without writing.                           |
| `npm run typecheck`             | Run `tsc --noEmit`.                                          |
| `npm run test`                  | Run Vitest once.                                             |
| `npm run test:watch`            | Run Vitest in watch mode.                                    |
| `npm run test:coverage`         | Run Vitest with V8 coverage.                                 |
| `npm run test:e2e`              | Run Playwright; starts the dev server automatically.         |
| `npm run test:e2e:ui`           | Open Playwright's UI mode.                                   |
| `npm run check`                 | Format check + lint + typecheck + unit tests (no build/e2e). |
| `npx supabase db push --remote` | Apply reviewed migrations to the linked project.             |
| `npx supabase test db`          | Run pgTAP tests against local Supabase.                      |

Before opening a pull request, run `npm run check` and `npm run build`. Run `npm run test:e2e` for
changes that affect routes, layout, auth, or interactive UI.

## Verified stack

Versions were checked against the npm registry and installed on **31 October 2026**; the Task 004
parser dependencies were checked and installed on **6 November 2026**. The Next.js security patch to
**16.4.6** was installed on **30 November 2026**. The important pins are intentional:

| Area       | Package                       | Version       | Notes                                                                      |
| ---------- | ----------------------------- | ------------- | -------------------------------------------------------------------------- |
| Framework  | `next`                        | 16.4.6        | App Router, Turbopack, `src/proxy.ts`; security patch.                     |
| UI runtime | `react`, `react-dom`          | 19.3.1        | Satisfies Next 16 peer range.                                              |
| Language   | `typescript`                  | 5.9.3         | Official create-next-app 16 uses `^5`; ESLint tooling supports `<6.1`.     |
| Styling    | `tailwindcss`                 | 4.3.3         | CSS-first config via `@theme inline`.                                      |
| Styling    | `@tailwindcss/postcss`        | 4.3.3         | Tailwind 4 PostCSS plugin.                                                 |
| Components | shadcn/ui conventions         | —             | `components.json` present; primitives hand-authored, no CLI run.           |
| Components | `@radix-ui/react-slot`        | 1.5.0         | `asChild` composition for Button.                                          |
| Components | `class-variance-authority`    | 0.7.1         | Variant API.                                                               |
| Components | `clsx`, `tailwind-merge`      | 2.1.1 / 3.7.0 | `cn()` class merging.                                                      |
| Icons      | `lucide-react`                | 1.66.0        | Icon set used by the design system.                                        |
| Auth       | `@supabase/supabase-js`       | 2.118.0       | Auth and data client.                                                      |
| Auth       | `@supabase/ssr`               | 0.12.7        | Cookie-based server/browser clients.                                       |
| Validation | `zod`                         | 4.6.7         | Auth and learning input validation.                                        |
| Documents  | `pdfjs-dist`                  | 6.5.438       | Apache-2.0; legacy Node build, text extraction only; no canvas import.     |
| Documents  | `mammoth`                     | 1.13.0        | BSD-2-Clause; raw-text DOCX extraction.                                    |
| Documents  | `cheerio`                     | 1.2.0         | MIT; `cheerio/slim` for static HTML parsing without browser fetch.         |
| Server     | `server-only`                 | 0.0.1         | Build-time guard for server modules.                                       |
| Linting    | `eslint`                      | 9.39.5        | Official create-next-app 16 uses `^9`; plugin peers do not all declare 10. |
| Linting    | `eslint-config-next`          | 16.4.6        | `core-web-vitals` + TypeScript flat configs.                               |
| Formatting | `prettier`                    | 3.9.10        | With `prettier-plugin-tailwindcss` 0.8.1.                                  |
| Unit tests | `vitest`                      | 5.0.5         | Vite 8.3.5, jsdom 30.1.3, Testing Library.                                 |
| Unit tests | `@testing-library/user-event` | 14.6.8        | Keyboard and form interaction tests.                                       |
| E2E tests  | `@playwright/test`            | 1.64.1        | Chromium project.                                                          |
| Runtime    | Node.js                       | 24.21.0       | Verified locally; `engines` requires `^24.15.0` (Node 24 only).            |

### Deliberately deferred dependencies

These versions were verified but **not installed**, because the current task has no live
integration for them and unused runtime dependencies would be dead weight:

| Area           | Package(s)      | Verified version                       |
| -------------- | --------------- | -------------------------------------- |
| AI SDK         | `ai`            | 7.0.186                                |
| AI React hooks | `@ai-sdk/react` | 4.0.191                                |
| Retrieval      | `pgvector`      | Postgres extension, not an npm package |

The AI SDK versions in this table were re-checked in Phase A on **30 November 2026** but are still
not installed. `ai@7.0.186` requires Node `>=22` and accepts Zod `^3.25.76 || ^4.1.8`; the repository
has Node 24 and Zod 4.6.7. `@ai-sdk/react` is not needed for the server-only provider layer.

OCR, a headless browser, and a separate ZIP library are intentionally not dependencies. The DOCX
proof of concept uses a bounded custom ZIP validator; PDF text extraction does not render pages.

The AI boundary currently uses framework-neutral contracts in `src/server/ai/provider.ts`. Task 005
Phase A proposes Vercel AI SDK 7 through AI Gateway behind that boundary, with a deterministic fake
and durable usage governance; see the specification. No adapter or dependency is installed.
`pgvector`, embeddings, retrieval, and adjacent AI dependencies remain deferred.

### Why not TypeScript 7 or ESLint 10?

They are the current `latest` releases, but the Next 16 / ESLint plugin ecosystem has not all
declared support yet. TypeScript 7 falls outside `typescript-eslint`'s peer range, and
`eslint-plugin-jsx-a11y` (shipped by `eslint-config-next`) does not declare ESLint 10. The official
create-next-app 16 source installs TypeScript `^5` and ESLint `^9`. Matching the supported line
keeps linting and type-aware tooling reliable.

## Project structure

```text
.
├── e2e/                          # Playwright end-to-end tests
├── src/
│   ├── app/                      # Routing only: layouts, pages, route handlers
│   │   ├── (site)/               # Public site shell (header + footer)
│   │   │   ├── _components/      # Route-local, non-routed components
│   │   │   ├── design-system/    # Design reference page
│   │   │   └── page.tsx          # Landing page
│   │   ├── (auth)/               # Guest-only auth screens
│   │   ├── (app)/                # Server-protected app shell + dashboard
│   │   ├── auth/callback/        # PKCE confirmation/recovery callback
│   │   ├── globals.css           # Design tokens + base/component styles
│   │   ├── icon.svg              # App icon
│   │   └── layout.tsx            # Root HTML, fonts, metadata
│   ├── components/
│   │   ├── brand/                # Brand mark and logo
│   │   ├── layout/               # Site header and footer
│   │   └── ui/                   # Shared, feature-agnostic primitives
│   ├── features/
│   │   └── auth/                 # Auth UI, schemas, actions, session helpers
│   ├── lib/                      # Pure shared utilities, env, route/redirect rules
│   │   ├── auth/                 # Auth route constants + redirect sanitization
│   │   └── supabase/             # Public config validation
│   ├── server/                   # Server-only capabilities and contracts
│   │   ├── ai/                   # Provider interface (no implementation yet)
│   │   ├── db/                   # Contracts, validation, Supabase repositories
│   │   ├── documents/            # Source/citation contracts (no pipeline yet)
│   │   └── supabase/             # Request-scoped server + proxy clients
│   ├── proxy.ts                  # Session refresh + coarse route protection
│   └── test/                     # Vitest setup
├── supabase/
│   ├── config.toml               # Local CLI configuration (no secrets)
│   ├── migrations/               # Versioned schema, RLS, and provisioning SQL
│   ├── seed.sql                  # Empty Task 003 seed
│   └── tests/                    # pgTAP behavior and isolation tests
├── AGENTS.md                     # Architecture rules and implementation conventions
├── components.json               # shadcn/ui CLI-compatible configuration
├── playwright.config.ts
└── vitest.config.ts
```

### Feature shape

Each feature is one vertical slice rather than a UI-only folder:

```text
src/features/<feature>/
├── components/   # UI scoped to the feature
├── server/       # Server actions, use cases, orchestration
├── schemas/      # Validation schemas
├── types.ts      # Domain types owned by the feature
└── index.ts      # Small public API; other features import only this
```

`src/features/auth` is the first concrete example. Routes compose features; features do not import
routes. Cross-feature imports go through the public `index.ts`. Shared primitives are promoted to
`src/components/ui` only when at least two features need the same semantics. See
`src/features/README.md` for details.

## Authentication architecture

| Route group      | Access                       | Responsibility                                                        |
| ---------------- | ---------------------------- | --------------------------------------------------------------------- |
| `(site)`         | Public                       | Landing page and design reference.                                    |
| `(auth)`         | Guests; reset needs recovery | Sign-in, sign-up, forgot password, reset, confirm email.              |
| `(app)`          | Authenticated only           | Protected shell, dashboard, study packs, and account password change. |
| `/auth/callback` | Public link endpoint         | Exchanges a PKCE code for a session, then redirects safely.           |

Request flow:

1. `src/proxy.ts` matches navigations, refreshes the Supabase session with `auth.getUser()`, writes
   refreshed cookies to the request and response, and performs coarse redirects. It is an optimistic
   gate, not the authorization boundary.
2. `src/app/(app)/layout.tsx` calls `requireUser()` on every protected render. The check uses
   Supabase Auth, never a client-supplied user ID.
3. Auth mutations are Server Actions in `src/features/auth/server/actions.ts`. They validate input
   with zod, call Supabase, map provider error codes to safe messages, and redirect only to sanitized
   paths.
4. Email links land on `/auth/callback`, which exchanges the PKCE code and redirects to a sanitized
   `next` path. Invalid or expired links return to `/sign-in` with a recoverable message.
5. Password reset requires a recent, server-verified recovery session. The action reads Supabase's
   signed JWT `amr` claim and requires a `recovery` entry with a timestamp no older than 60 minutes;
   a normal authenticated session cannot use `/reset-password`. A completed reset revokes every
   session, including the recovery session, and returns the user to sign-in.
6. Authenticated password change lives at `/account/password`. It re-authenticates with the current
   password before setting a new one, then revokes other sessions and keeps the current session.

Security properties:

- `getCurrentUser()` validates the access token with Supabase and treats outages as unauthenticated.
  It is wrapped in React `cache()` to deduplicate calls within one render.
- Recovery authorization is derived from Supabase's signed JWT `amr` claim, never from a client
  flag or a user ID. `getRecoveryAuthorization()` also calls `getUser()` first, so a revoked session
  cannot authorize a reset. String-only `amr` claims and stale recovery timestamps fail closed.
- Authenticated password change requires the current password. A normal signed-in session is not
  sufficient to set a new password without that re-authentication.
- Post-login destinations are same-origin paths only. Absolute URLs, protocol-relative URLs,
  backslashes, dot-segment normalization, encoded path separators, control characters, and auth
  screens are rejected.
- Recovery and resend responses stay generic so the UI does not disclose whether an account exists.
- The browser receives only the publishable/anon key, which is designed to be public. The Task 004
  service-role key is read only by a server-only transport that rejects publishable/anon keys and
  exposes allow-listed ingestion RPCs and Storage operations through closures. Authenticated Server
  Actions resolve the actor with `requireUser()` before calling the privileged path; the browser
  never receives the key, a signed download URL for another user, a processing token, or a generic
  privileged client. The migrations are applied to hosted Dawai; do not re-apply or widen the
  privileged path without review.
- Server-side Supabase Auth requests are bounded by a 10-second abort timeout. A stalled provider is
  treated as unauthenticated rather than hanging the render or proxy.
- Sign-out clears local Supabase auth cookies even when global revocation cannot be confirmed. The
  sign-in screen shows a partial-result notice instead of claiming every session was revoked.
- The browser Supabase client factory exists for future client-side reads/realtime. Auth writes go
  through Server Actions.
- Development logging does not forward browser console output to the terminal, does not log Server
  Action arguments, and does not include full fetch URLs. Request errors are logged through a
  redaction helper that removes auth parameters, bearer tokens, JWTs, cookies, Supabase keys, and
  signed-URL signatures. The credential-remediation procedure and its 17 November 2026 Phase A
  investigation are in `docs/security/credential-remediation.md`; the incident is not closed.

### Learning database architecture

Task 003 adds four application tables. Supabase Auth remains the identity source.

| Table         | Purpose                              | Relationship rules                                                                  |
| ------------- | ------------------------------------ | ----------------------------------------------------------------------------------- |
| `profiles`    | Display name and preferences         | One row per `auth.users` row; no password, email, or role duplication.              |
| `courses`     | Optional study-pack containers       | Owned by `user_id`; course code is unique per user when present, case-insensitive.  |
| `study_packs` | A learning unit                      | Owned by `user_id`; `course_id` is optional and must belong to the same user.       |
| `sources`     | Document/text/web/video source state | Owned by `user_id`; always belongs to a same-user pack via a composite foreign key. |

- UUID primary keys are generated by Postgres. `user_id` defaults to `auth.uid()`; no repository
  method accepts a user ID from the caller. `created_at` and `updated_at` are server-managed.
- A study pack can exist without a course. Deleting a course detaches its packs; deleting a pack
  cascades its sources; deleting the auth user cascades every owned row.
- Source types are `document`, `text`, `webpage`, and `video`. Database checks require the matching
  locator (`storage_path`, `text_content`, or `source_url`) and require a locator before a source can
  be `ready`. Phase 2B implements processing for document, text, and webpage sources; video remains
  unprocessed. Processing writes go through the protected ingestion RPCs, and the tested hosted
  ingestion paths were live-verified against Dawai.
- RLS is enabled on all four tables. Anonymous callers have no table grants or policies. Authenticated
  users get explicit per-operation policies scoped to their own rows.
- Table-level writes are revoked and column grants allow only user-editable fields. Ownership and
  timestamp columns cannot be written by authenticated callers; RLS also checks ownership on update.
- A database trigger on `auth.users` inserts a minimal profile after signup. The migration backfills
  existing users and uses `on conflict do nothing` for idempotence. No service-role client or
  app-side registration insert is required.
- `createLearningRepositories()` in `src/server/db` provides typed `profiles`, `courses`,
  `studyPacks`, `sources`, `sourceAttempts`, and `storageCleanup` repositories. It accepts a
  request-scoped client, validates inputs with zod, maps rows to domain objects, and converts
  database errors into safe `RepositoryError` codes. Presentation components never import Supabase
  clients.
- The SQL migrations are the schema source of truth. See `supabase/README.md` for the reviewed
  `db push` flow and `src/server/db/README.md` for the boundary rules. Do not reset a hosted project.
- `supabase/tests/learning_database.test.sql` is the 41-assertion pgTAP suite for anonymous denial,
  cross-user reads and mutations, ownership immutability, association rejection, valid CRUD, and
  cascades.

Current database status: all Task 003 and Task 004 migrations are applied to the hosted Dawai
project. A read-only schema review plus a two-user live pass against the hosted Auth/PostgREST path
verified profile provisioning, owner CRUD, anonymous denial, cross-user isolation in both directions,
ownership and association rejection, course detachment, pack/source cascades, and auth-user cascade
cleanup. Live Task 004 checks verified ingestion, cross-user isolation, the fixed Storage cleanup
transport (exercised with `runStorageCleanup()`), and cleanup-ledger behavior. The hosted database was
returned to baseline: one original auth user, zero Storage objects, zero cleanup debt, and four
preserved terminal cleanup ledger entries. The official pgTAP command still could not run because
Docker/local Postgres is unavailable; the Task 003 suite (41 assertions) and the Task 004 suite (97
assertions) passed in a disposable in-process PostgreSQL 17 harness. No service-role client or
privileged role was used as hosted RLS evidence. The authenticated study-pack browser flow,
account-deletion draining, and the production background cleanup worker remain unverified or
unimplemented.

## Study pack ingestion (Task 004 Phase 2B)

The study-pack workspace lives at `/study-packs` and `/study-packs/[id]`; the feature slice is
`src/features/ingestion`, and the server orchestration is
`src/server/documents/ingestion/service.ts`.

Flow:

1. A Server Action calls `requireUser()`, creates a request-scoped Supabase client and
   `createLearningRepositories()`, and constructs the ingestion service with the verified actor ID.
   The browser never supplies an actor ID, processing token, storage path, or state transition.
2. Pasted text is created as a `text` source and processed in the request. Public static HTML is
   fetched through the SSRF-protected fetcher and processed in the request. Document sources are
   created, then reserved for a unique private Storage object.
3. For documents, the server mints a short-lived signed upload URL and returns it to the browser.
   The browser hashes and uploads the bytes with `x-upsert: false` and reports real progress. The
   server then downloads the object and verifies byte size, SHA-256, MIME type, and file signature
   before extraction and finalize.
4. The orchestration service enforces the 10 MiB file limit, 100,000 extracted-character limit,
   10-source and 20-pack limits, duplicate detection scoped to the pack, one active attempt per
   source, rolling-hour processing limits, the 60-second local budget, and the earlier of that
   budget and PostgreSQL's processing deadline. A failed replacement leaves the previous ready
   content in place.
5. The UI shows Uploading, Processing, Ready, Failed, and cleanup-pending states, extracted-text
   previews, word counts, retry, replacement, deletion, and an explicit cleanup retry. Cleanup is
   recorded durably before work starts and is only marked complete after Storage reports `deleted`
   or `missing`; an interrupted or expired claim remains eligible for an idempotent retry. Only
   `delete_pending` and `deleting` rows count as pending; rows whose signed-upload token has not
   expired are shown separately with their earliest eligibility, and bounded batches report the
   actual remaining ledger count rather than assuming the batch emptied it. Authenticated ingestion
   actions also schedule a small, time-boxed best-effort cleanup after the response. Source and pack
   deletion use a five-second cleanup budget, and explicit retry uses ten seconds. If a source
   deletion commits but cleanup cannot start or finish, the UI reports the deletion as successful
   with unconfirmed Storage cleanup and keeps the ledger available for retry.
6. Downloads are 60-second signed URLs created only after the server verifies source ownership, the
   `${actorId}/${sourceId}/${attemptId}/original` path prefix, and the matching ready attempt
   record. The service-role key and signed URLs are never rendered to another user or logged.

Public URL fetches allow only HTTP/HTTPS on ports 80/443, resolve and validate every address,
reject localhost, private, link-local, reserved, IPv4-mapped, and NAT64 local-use targets, pin the
validated public address, revalidate every redirect, reject HTTPS-to-HTTP downgrades, and bound the
content type, charset, response size, and timeout. There is no JavaScript execution, authenticated
page fetching, OCR, headless browser, or arbitrary protocol support.

The hosted project has been exercised for ingestion, cross-user isolation, signed upload/download
paths, and the fixed cleanup transport; the database was returned to baseline afterward. The
authenticated study-pack browser flow has not been automated end to end, and no production background
cleanup worker exists. Cleanup remains action-triggered plus explicit retry.

## Architecture boundaries

```text
src/app (routes) ──► src/features (use cases) ──► src/server (ai · documents · db · supabase)
        │                    │
        └──────────► src/components/ui + src/lib ◄──┘
```

- **UI** renders props and calls Server Actions. It never imports database clients, provider SDKs,
  or secrets.
- **Features** own one capability end to end. They may compose shared UI, pure utilities, and server
  contracts; they may not import routes.
- **Server** contains cross-feature capabilities: Supabase clients, AI provider contracts/adapters,
  document extraction and citation logic, and repositories. It must not import React, routes,
  components, or features.
- **Shared UI and `src/lib`** stay pure and feature-agnostic. They must not import `src/server` or
  `src/features`.
- ESLint enforces the import directions that are enforceable today. See `AGENTS.md` for the full
  rules and the definition of done.

The AI module contains **contracts only**; no provider is called. The document module contains the
parser layer and the ingestion orchestration; the tested hosted ingestion paths were live-verified.
The learning schema and repositories exist; embeddings, retrieval, and generated learning content do
not.

## Design system

Tokens live in [`src/app/globals.css`](src/app/globals.css) and are exposed as Tailwind utilities.
Raw hex values stay in that file; application code uses semantic class names.

| Token                | Value     | Utility               | Role                                |
| -------------------- | --------- | --------------------- | ----------------------------------- |
| `--background`       | `#060D20` | `bg-background`       | Application canvas                  |
| `--surface`          | `#1B1B1B` | `bg-surface`          | Cards and panels                    |
| `--surface-elevated` | `#2C394B` | `bg-surface-elevated` | Nested layers, hover states         |
| `--ai`               | `#8E05C2` | `bg-ai` / `text-ai`   | Dawai AI accent; primary actions    |
| `--progress`         | `#6A68F6` | `bg-progress`         | Learning/progress and focus signals |
| `--danger`           | `#FFB4B4` | `text-danger`         | Error text and destructive notices  |
| `--ink-muted`        | `#CCDEF6` | `text-ink-muted`      | Secondary and long-form text        |
| `--foreground`       | `#FFFFFF` | `text-foreground`     | Primary text                        |

Typography: **Montserrat** for UI/navigation and **Source Serif 4** for learning content
(`.learning-content`). Both are loaded with `next/font` and self-hosted at build time.

Accessibility rules that matter for this palette:

- White on `#8E05C2` is 7.12:1 — safe for primary buttons.
- `#8E05C2` on the navy canvas is 2.72:1 — use purple for surfaces/graphics, **never small text**.
- `#CCDEF6` on the canvas is 14.13:1 — the default body color.
- `#6A68F6` on the canvas is 4.53:1 — acceptable for normal text on the canvas, not on elevated
  surfaces.
- `#FFB4B4` on `#1B1B1B` is 10.20:1 — used for error text on cards and elevated surfaces.

The reference page documents color, type, components, learning-content styles, radii, elevation,
and current accessibility gaps: `/design-system`.

## Environment variables

| Variable                                    | Scope       | Status                                                                        |
| ------------------------------------------- | ----------- | ----------------------------------------------------------------------------- |
| `NEXT_PUBLIC_APP_URL`                       | Public      | Read; defaults to `http://localhost:3000`. Set in production.                 |
| `NEXT_PUBLIC_SUPABASE_URL`                  | Public      | Required for auth and learning data. Validated as an absolute URL.            |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`      | Public      | Required for auth/data. Publishable or legacy anon key; secrets rejected.     |
| `SUPABASE_SERVICE_ROLE_KEY`                 | Server only | Read by the server-only ingestion RPC/Storage transport; never shipped.       |
| `AI_PROVIDER`                               | Server only | Task 005 provider selector (`fake` or `gateway`). No default.                 |
| `AI_ALLOW_FAKE_PROVIDER`                    | Server only | Must be `true` for fake mode; fake is forbidden in production.                |
| `AI_LIVE_EXECUTION_ENABLED`                 | Server only | Default `false`. Live execution remains blocked without Phase C/D gates.      |
| `AI_PAID_SPEND_CEILING_MICROS`              | Server only | Must be `0` for the currently approved live-evaluation gate.                  |
| `AI_FREE_CREDIT_EVALUATION_APPROVED`        | Server only | Separate verification gate; does not authorize paid spend.                    |
| `AI_FREE_CREDIT_PRIVACY_VERIFIED`           | Server only | Separate ZDR/no-training/privacy verification gate.                           |
| `AI_FREE_CREDIT_CHARGE_PROTECTION_VERIFIED` | Server only | Separate charge-protection gate.                                              |
| `AI_GATEWAY_API_KEY`                        | Server only | Server-only Gateway key. Never expose; not read by Phase B production wiring. |
| `AI_FINGERPRINT_SECRET`                     | Server only | Server-only HMAC secret for keyed AI request fingerprints.                    |
| `AI_FINGERPRINT_KEY_VERSION`                | Server only | Fingerprint key version for future rotation/de-identification.                |

Copy `.env.example` to `.env.local` and keep real credentials out of git. Do not add a secret to a
`NEXT_PUBLIC_*` variable. A malformed or missing Supabase configuration produces an actionable
setup notice; values are never logged. `NEXT_PUBLIC_*` values are inlined at build time, so rebuild
after changing them.

Task 004 Phase 2B uses a server-only transport that validates `SUPABASE_SERVICE_ROLE_KEY`, rejects
publishable/anon keys, and keeps the privileged Supabase client inside a closure. The ingestion
RPC/Storage adapter is wired only to authenticated Server Actions. Never expose the key, log it, or
import it into a client component. Provisioning, rotation, and the final deployment configuration
remain unverified and require approval.

## Testing

```bash
npm run test          # Vitest + Testing Library (jsdom)
npm run test:coverage # V8 coverage; report in ./coverage
npm run test:e2e      # Playwright; starts the dev server
npx vitest run src/server/documents src/features/ingestion  # Parsers, SSRF, Storage, service, upload, UI
npx supabase test db supabase/tests/learning_database.test.sql  # pgTAP, needs local Supabase
npx supabase test db supabase/tests/ingestion_security.test.sql  # ingestion pgTAP, needs local Supabase
bash scripts/run-pgtap-suites.sh fresh                          # validated pgTAP (disposable Postgres 17)
bash scripts/run-pgtap-suites.sh populated                      # validated pgTAP populated-upgrade path
bash scripts/ai-governance-integration.sh                       # real durable-governor integration (disposable Postgres 17)
node scripts/ai-governance-deadlock-regression.mjs              # concurrent deadlock regression
```

Auth E2E tests call the configured Supabase project for invalid-credential, invalid-link, and reset
form paths. The recovery test submits a reset request for a non-deliverable `example.invalid`
address, so run the suite only with approval or exclude that test. No test account is created by the
E2E suite.

### Parser and ingestion pipeline (Task 004 Phase 1/2B)

`src/server/documents/parsers` is server-only and is now called by the local ingestion orchestration
service, not directly by a route or UI component. It supports PDF through
`pdfjs-dist/legacy/build/pdf.mjs`, DOCX through `mammoth` after bounded ZIP validation, strict UTF-8
TXT, and static HTML through `cheerio/slim` with charset detection. It normalizes text (NFC, LF, NUL
removal, bounded blank lines), hashes normalized UTF-8 with SHA-256, and counts words with
`Intl.Segmenter` plus a deterministic fallback.

The local fixtures are checked in under `src/server/documents/parsers/__fixtures__` and can be
regenerated with `node scripts/generate-parser-fixtures.mjs`. Adversarial DOCX/ZIP and PDF fixtures
are built in tests rather than committed.

On 7 November 2026 the parser suite passed locally on Node 24.21.0. The final `npm run check` run
measured a 30-page PDF at ~0.6 s, a near-limit DOCX at ~0.15 s, a near-limit TXT file at ~0.03 s,
and markup-heavy HTML at ~0.14 s. Under concurrent verification load the PDF case rose to ~1.4 s.
These are local development measurements, not a serverless cold-start or worst-case guarantee.

Only the PDF parser has an internal 55-second abort. DOCX, HTML, and TXT rely on the 10 MiB input
limit, the custom DOCX ZIP bounds, and the orchestration deadline. Phase 2B enforces a 60-second
local operation budget and the earlier of that budget and PostgreSQL's processing deadline across
loading, extraction, and finalize. The target deployment runtime and its limits remain unverified.

Database-specific status for Task 004 Phase 2B: the three ingestion migrations are applied to hosted
Dawai. They were also executed against a disposable embedded PostgreSQL 17 instance with pgTAP;
`learning_database.test.sql` passes 41 assertions and `ingestion_security.test.sql` passes 97
assertions. The read-only preflight was verified to pass on clean data and to detect injected
oversized-content, ownership, 10-source, and 20-pack violations without changing data. The Task 003
source repository and schemas are narrowed to the restricted grants, and the server-only RPC/Storage
transport maps database errors to stable codes. Live ingestion, cross-user isolation, signed
upload/download paths, and the fixed cleanup transport were verified against the hosted project; the
database was returned to baseline afterward. The official `npx supabase test db` command, the
authenticated study-pack browser flow, account-deletion draining, and a production background cleanup
worker remain unverified or unimplemented. Do not treat the local orchestration tests or mocked
repository tests as a substitute for the live verification record.

The repository tests in `src/server/db/*.test.ts` verify validation, mapping, query construction, and
safe error handling against a fake client. They deliberately do **not** prove RLS. Database behavior
is covered by the pgTAP suite, which creates disposable auth users, switches to `anon`/`authenticated`,
and rolls back. The official pgTAP command has not been run against the hosted Dawai project; hosted
RLS was verified separately with dedicated users through Auth/PostgREST.

Coverage is collected but **no thresholds are enforced yet**. On 17 November 2026, the Phase A
`npm run test` run passed **556 tests across 44 files**; six consecutive normal runs and two shuffled
runs also passed. The suite includes orchestration, SSRF, Storage, upload, deadline, source UI, and
protected-route coverage. The last recorded full E2E run was on 3 November 2026, when all **16
tests** passed in one cached Chromium project against `http://localhost:3000`; the suite now contains
17 tests after adding the study-pack guest-redirect assertion. The full suite was not re-run in Phase
A because its failure paths reach the configured Supabase project.

The E2E suite covers:

- Guest redirects from `/dashboard`, `/account/password`, and `/study-packs`, including preservation
  of a safe `next` path.
- Rejection of an unsafe `next` parameter.
- Labelled fields, keyboard-operable password visibility, and focus behavior.
- Live Supabase failure paths: invalid credentials and an invalid callback code.
- The reset form being unavailable without a recovery session.
- Client-side sign-up password mismatch (no account is created).
- Generic password-recovery response for a missing account.
- No horizontal overflow on `/sign-in`, `/sign-up`, `/forgot-password`, `/reset-password`, and
  `/confirm-email` at 320, 390, 768, and 1440 px.

Phase 2B added only the guest-redirect assertion for `/study-packs`. The authenticated study-pack
flow is not automated: it needs a seeded session, the ingestion schema, the private Storage bucket,
and the service-role key, and running it against hosted Supabase would create users, packs, and
Storage objects. A local-Supabase strategy is proposed in `docs/testing/study-pack-e2e.md`. The
authenticated UI and client upload path are covered by unit/component tests, not by a browser flow.

**Live vs mocked:** On 2 November 2026, a manual live pass with one dedicated test account in the
Dawai development project verified registration and confirmation email delivery, the confirmation
callback, sign-in, dashboard persistence across refresh and a new tab, sign-out and protected-route
rejection, recovery email delivery, the recovery callback, the live recovery `amr` claim, password
reset, old-password rejection, login with the new password, authenticated password change with
current-password verification, and revocation of a second browser session. No credentials, tokens,
or private links are recorded here. The live `amr` claim contained a detailed object with
`method: "recovery"` and a numeric Unix-seconds timestamp.

The live pass found and fixed a callback bug: `/reset-password` was rejected by the post-auth
redirect sanitizer, so recovery links landed on `/dashboard`. The callback now permits only that one
recovery destination; ordinary post-login redirects still reject auth screens. Regression tests
cover the callback destination and the forgot-password link target.

Remaining unverified live paths: access-token refresh after JWT expiry (session persistence is
verified and the refresh path is unit-tested), sign-out during a Supabase outage, PKCE links opened
in a different browser, and global reset revocation across a second pre-existing session. The E2E
suite's failure paths reach the configured Supabase project; its success paths use mocks.

Database-specific status: the three migrations are applied to hosted Dawai, and a read-only schema
review confirmed tables, constraints, indexes, RLS, policies, grants, triggers, and functions. On
5 November 2026, a two-user live pass passed **68/68** checks against Auth/PostgREST: profile
provisioning, owner CRUD, anonymous denial, cross-user isolation in both directions, ownership and
association rejection, course detachment, and pack/source cascades. After the test auth users were
deleted through the Dashboard, cleanup checks returned zero test users, profiles, and orphan rows.
The official pgTAP command was not available because Docker/local Postgres was unavailable; the
41-assertion suite passed in a disposable in-process PostgreSQL 17 harness. No service-role client or
privileged role was used as RLS evidence.

### Manual live verification (requires approval)

Do not create accounts or send email in an automated test. Use a dedicated test account and a
controlled inbox, and record the date and Supabase project. Do not paste credentials or private
links into issues, logs, or screenshots.

1. **Register:** open `/sign-up`, use a unique test email and a strong password. Expect the
   confirmation screen, no authenticated dashboard, and `/dashboard` redirecting to sign-in.
2. **Confirm:** open the confirmation link in the same browser. Expect `/dashboard`; the dashboard
   is the success state. `?notice=welcome` is used when confirmation is disabled or the
   `/confirm-email` page is visited with a session. Refresh and open a new tab and confirm the
   session persists.
3. **Sign out:** use the header button. Expect `/sign-in?notice=signed-out`; `/dashboard` must
   redirect back with `next=%2Fdashboard`.
4. **Sign in:** use the confirmed account. Expect the dashboard; refresh and confirm the session is
   still valid.
5. **Request recovery:** sign out, open `/forgot-password`, and submit the test email. Expect the
   generic "if an account exists" message and one recovery email. Open the link in the same browser.
6. **Reset:** expect the reset form, set a new password, and submit. Expect
   `/sign-in?notice=password-updated`. The old password must fail and the new password must work.
   Reopening the same recovery link must show invalid/expired.
7. **Recovery isolation:** while signed in normally, open `/reset-password`. Expect the
   "Open the reset link from your email" notice, no reset form, and a link to account settings.
8. **Authenticated change:** open `/account/password`. A wrong current password must show a field
   error. A correct current password plus a new password must succeed, keep this session signed in,
   and sign out another browser session.
9. **Failure paths:** open `/auth/callback?code=not-a-real-code`; expect `/sign-in?error=invalid-link`.
   With DevTools offline or the Supabase host blocked, sign out. Expect
   `/sign-in?notice=signed-out-partial`; protected pages must not render from stale cookies. If the
   session still works, record the failure and the browser/network conditions.
10. **Session refresh:** with a short JWT expiry configured in Supabase, wait for expiry and refresh
    `/dashboard`. Expect the session to refresh without a visible sign-out. Restore the normal expiry
    afterward.

**Local browser caveat (macOS 13 + Playwright 1.64):** Playwright 1.64 cannot download its current
bundled Chromium on macOS 13, and Google Chrome 156 aborted headless launches on the verification
host. Turbopack's dev server also failed to start its FSEvent stream, so the suite ran against a
production build with a previously cached Playwright Chromium build. On a supported host, run
`npx playwright install chromium` and `npm run test:e2e`. The documented fallback for hosts with a
working Chrome installation remains:

```bash
PLAYWRIGHT_CHANNEL=chrome npm run test:e2e
```

CI should use the bundled browser after `npx playwright install chromium`. The Playwright config
builds and starts the production server when `CI` is set.

## Security and production notes

- Node.js 24 is the supported runtime. `package.json` sets `engines.node` to `^24.15.0`, and
  `.nvmrc` selects the Node 24 line. Vercel is intended to select Node 24 from `engines`; no
  `vercel.json` runtime override is committed, and the actual deployment runtime, region, and
  limits remain unverified.
- Security headers (`nosniff`, `DENY` framing, strict-origin referrer policy) are set in
  `next.config.ts`. A content security policy is deferred until asset and provider requirements are
  known; auth tokens live in cookies readable by the Supabase browser client, so XSS protection is
  important.
- `poweredByHeader` is disabled.
- Authentication and per-user learning-data authorization are implemented. RLS scopes rows to the
  authenticated owner, but there are no roles, teams, sharing, collaboration, or administrative
  permissions yet.
- Normal learning queries use the publishable key plus the user's session, and ownership is derived
  from `auth.uid()`. Task 004 Phase 2B adds a server-only `SUPABASE_SERVICE_ROLE_KEY` transport for
  allow-listed ingestion RPCs and Storage operations. Authenticated Server Actions call it after
  `requireUser()`; the browser never receives the key, processing tokens, or a generic privileged
  client. The key must never reach the client, logs, or a `NEXT_PUBLIC_*` variable.
- The learning schema is not exposed to anonymous callers. RLS policies and column grants are part of
  the migration review; changing either requires database tests.
- The Task 004 ingestion migrations are applied to hosted Dawai. They narrow source writes, add a
  private `source-files` bucket, and restrict protected RPC execution to `service_role`. The source
  repository and schemas are narrowed. Do not re-apply the migrations, change the bucket or its
  policies, or widen the privileged path without review and explicit approval.
- Abuse safeguards are enforced in PostgreSQL: 3 outstanding upload reservations per student, 1
  active processing attempt per source, rolling-hour processing-start limits, a 24-hour abandoned
  reservation TTL, and a 100 MB staged-upload quota. The tested paths were verified against hosted
  Dawai; exhaustive hosted abuse-limit coverage is not automated.
- Public URL ingestion is server-side only and SSRF-protected: HTTP/HTTPS on ports 80/443, DNS/IP
  validation, pinned addresses, redirect revalidation, private/reserved address rejection, and
  content-type/size/timeout bounds. JavaScript, authenticated pages, and arbitrary protocols are not
  supported.
- Document uploads use unique server-generated private paths, `x-upsert: false`, and server-side
  verification of size, SHA-256, MIME type, and file signature before extraction. Downloads are
  60-second signed URLs created only after ownership validation.
- Rate limiting is currently delegated to Supabase Auth. There is no application-level rate limiter
  or bot protection in front of the auth forms.
- PKCE email links are browser-bound. Opening a confirmation or recovery link in a different browser
  fails safely and asks for a new link.
- Password policy is length-only (at least 8 characters, at most 72 characters / 72 UTF-8 bytes)
  plus whatever Supabase enforces. There is no MFA, email-change flow, account deletion, or admin
  tooling.
- The publishable key is safe to ship; the service-role key must never reach the client or a
  `NEXT_PUBLIC_*` variable.

## Public MVP release requirements

Dawai's intended release is a publicly accessible MVP that real users can register for and use. The
three tiers below are deliberately separate: deferred work is not silently removed, and public
deployment is not treated as complete while any mandatory requirement is outstanding.

### Required before continuing feature development

- Task 004 checkpoint: complete. Task 004, its Phase A remediation, the Next.js security upgrade, the
  Batch B cleanup, and the three ingestion migrations are merged at `94f92bd`.
- Targeted credential remediation was completed through supported global sign-out and is documented in
  `docs/security/credential-remediation.md`. Residual forensic uncertainty remains because the
  original artifact was unavailable and historical token exposure could not be conclusively
  classified; do not reopen the historical investigation or perform additional credential
  remediation.
- Keep the local definition of done green: formatting, lint, typecheck, unit tests, production
  build, isolated guest E2E, and the reviewed database tests.
- Task 005 Phase A is authorized for documentation review only. Phase B-D, live AI calls, new
  dependencies, and AI migrations still require explicit approval.

### Required before public deployment

- Authenticated end-to-end ingestion verification, including a real session, signed upload,
  extraction, duplicate detection, replacement, retry, cancellation, and cleanup retry.
- Production runtime, region, request-body, and function-duration verification. The Server Action
  body limit is below the approved 10 MiB file limit, so direct-to-Storage uploads must remain the
  only document path.
- Production environment configuration, including Supabase URLs and keys, application URL, and
  secret handling outside source control.
- Automated Storage cleanup and abandoned-upload handling, including a production worker or an
  equivalent scheduled/leased path.
- Account deletion with associated database and Storage cleanup.
- AI usage limits and abuse protection for live providers.
- Privacy disclosures and appropriate user controls for learning data and generated content.
- Production error and cost monitoring, including redaction-safe logs and alerting.
- End-to-end verification of the core learning experience, not only ingestion.

### Enhancements deferred until commercial launch

- Course selection, search, advanced editing, and broader learning-library UX.
- Collaboration, sharing, roles, institution administration, and team controls.
- Billing, subscription management, usage analytics, and commercial reporting.
- Additional AI vendors/models, advanced media formats, localization, and other growth features.

Accessibility, security, data ownership, and the mandatory release checks above are not deferred.

## Scope and next steps

Intentionally **not** implemented in Task 004: course selection in the study-pack UI, search,
advanced editing, OCR, the production Storage background cleanup worker, account-deletion draining,
chunking, RAG/pgvector, live AI providers, quizzes, TTS, analytics, billing, and CI workflows. The
parser, ingestion orchestration, Storage adapter, and study-pack UI are implemented; the migrations
are applied to hosted Dawai, the tested live paths passed, and Task 004 is merged at `94f92bd`.

Task 003 is merged. Task 004 (study-pack ingestion) is merged and live-verified. Task 005 Phase A is
a documentation-only specification under owner review; no AI code, dependency, migration, or live
call exists. Do not re-apply hosted migrations, create or change hosted Storage resources, rotate
credentials, run additional hosted ingestion, deploy, begin Task 005 Phase B-D, or make live AI calls
without explicit authorization. Recommended order:

1. **Task 003 (merged):** Profiles and the initial learning schema with RLS, repository contracts,
   and integration tests.
2. **Task 004 (merged at `94f92bd`):** Parser layer, hardened ingestion migrations, pgTAP coverage,
   service-only RPC adapter, study-pack/source UI, Storage adapter, and idempotent cleanup retries.
   The authenticated study-pack E2E suite, account-deletion draining path, production background
   worker, and deployment limits remain outstanding.
3. **Task 005 Phase A (under review):** AI infrastructure and usage-governance specification. No
   implementation is authorized by this document. Phases B-D require owner approval.
4. **Task 005 Phase B-D (pending):** Provider-neutral adapter, deterministic test double, durable
   budgets/ledger, and controlled live evaluation.
5. **Task 006:** Retrieval, grounded tutoring, quizzes, and feedback.
6. **Later:** Audio lessons/TTS, progress model, CI, automated accessibility checks, deployment.

## License

Private portfolio project. No license has been granted.
