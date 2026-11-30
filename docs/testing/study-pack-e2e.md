# Study-pack E2E strategy (proposal)

Status: **proposed, not implemented**. No authenticated study-pack E2E test runs today. The only
study-pack browser coverage is the guest redirect assertion in `e2e/auth.spec.ts`.

## Current Playwright setup

- `playwright.config.ts` runs `npm run dev` locally (or `npm run build && npm run start` in CI),
  uses one Chromium project, and supports `PLAYWRIGHT_CHANNEL=chrome` for hosts that cannot download
  Playwright's bundled browser.
- `e2e/auth.spec.ts` mixes guest-only checks with failure paths that call the configured Supabase
  project. It has no seeded user, no storage state, and no local Supabase orchestration.
- There is no fixture for Storage, no database reset step, and no cleanup between tests.
- The Playwright web-server readiness probe targets `/sign-in`, the guest redirect target, so the
  auth screen is compiled before a route test starts.

## Why the authenticated flow is not run today

An authenticated study-pack test needs a real session, the Task 004 ingestion schema, the private
`source-files` bucket, and the service-role key. Running it against the hosted project would create
users, packs, sources, and Storage objects. That requires explicit approval. The authenticated suite
remains a mandatory public-MVP release requirement; it is not implemented by this batch.

## Proposed local-only strategy

1. **Isolate the database.** Run `npx supabase start` and apply the reviewed migrations with
   `npx supabase db reset`. Refuse to run if `NEXT_PUBLIC_SUPABASE_URL` points at the hosted project;
   gate the suite behind `E2E_SUPABASE_MODE=local` and fail closed when the variable is absent.
2. **Seed through the local admin API.** In a Playwright `globalSetup`, create one disposable local
   user with the local service-role key, confirm the email through the local admin API, and sign in
   through the UI or the local token endpoint. Save the browser storage state to a temporary file.
   Never send email and never use a real inbox.
3. **Keep fixtures small and deterministic.** Create packs through the UI with a unique prefix
   (`e2e-${runId}`), use a small TXT or text source for the fast path, and use a committed fixture for
   the document upload path. The server re-downloads and verifies the object, so the fixture must be
   a real PDF/DOCX/TXT, not a mock.
4. **Cover the primary flow and one failure.**
   - Create a pack, add a text source, wait for `Ready`, preview the extracted text, and download it.
   - Add a document through the signed upload path, wait for `Ready`, and delete it.
   - Delete the pack and retry cleanup if the banner appears.
   - Failure path: upload the same document twice and assert the duplicate message, or upload a file
     over 10 MiB and assert the client-side size guard.
5. **Clean up after the run.** Delete the test packs through the UI, then remove the disposable user
   and any remaining Storage objects through the local admin API. Assert zero `delete_pending` ledger
   rows at the end.
6. **Keep hosted out of the loop.** The test must not read `.env.local` if it points at hosted. Use a
   dedicated `.env.e2e.local` (gitignored) or explicit process environment, and assert the Supabase
   URL host is localhost before any write.

## Safe now

The guest redirect test for `/study-packs` is safe: it has no session, sends no writes, and does not
create users or email. The protected-route unit tests in `src/proxy.test.ts` cover the same redirect
and cache-header behavior without a browser.

## Guest test verification (30 November 2026)

The previously reported 30-second navigation timeout with `net::ERR_ABORTED` was not reproducible
after starting a fresh development server. The isolated test passed:

- bundled Playwright Chromium: 1 test, 3.7 seconds;
- `PLAYWRIGHT_CHANNEL=chrome`: 1 test, 3.9 seconds;
- bundled Chromium with `--repeat-each=3`: 3 tests, all passed.

The evidence points to development-server cold-start readiness rather than application redirect
behavior. The smallest correction is the `/sign-in` readiness probe in `playwright.config.ts`; no
navigation timeout was increased and no retry was added. The test still asserts the final URL,
preserved `next=%2Fstudy-packs` destination, and the visible sign-in heading.

## Remaining decisions

- Whether to add a local Supabase service to the Playwright `webServer` or require it to be started
  separately.
- Whether to keep the seeded user across runs or recreate it per run.
- Whether the failure path should be duplicate detection or the 10 MiB guard; duplicate detection
  exercises more server logic but needs a deterministic ready source.
