# Credential remediation procedure

Status: **targeted session remediation completed with residual uncertainties, 30 November 2026.**
A historical local development-log exposure is confirmed at the level of an authentication fragment
being written to a generated log. The token type, affected identity, and current validity are not
confirmed. The owner performed an authenticated global sign-out through the application at
`2026-11-30T20:53:04Z`; the app returned `?notice=signed-out`. Under Supabase's documented global
logout semantics, that revokes the user's sessions and refresh tokens. The historical artifact
remains unavailable, so rejection of that particular historical token was not independently
verified. No credential was rotated, no role was changed, and no artifact was deleted. Already
issued access tokens may remain valid until their `exp`. This record is not a claim of absolute
forensic certainty.

Do not paste, print, copy, or commit the exposed values. Treat any retained copy of the log as a
credential artifact until it has been classified, revoked if necessary, and removed.

## Evidence classification

### Confirmed historical exposure

- Earlier local signup/recovery testing caused an authentication fragment to be recorded in the
  generated Next.js development log. That exposure is the reason this procedure exists.
- The value was not retained in this checkout, so the exact token type and value are not available
  for classification.
- No development log is tracked in Git. `.next/` is ignored, and no historical log has been found
  in the current working tree.

### Previously completed remediation

- `next.config.ts` disables browser-to-terminal forwarding, Server Action argument logging, and full
  fetch URLs, and ignores `/auth/callback` in incoming-request logs.
- `src/lib/security/redaction.ts` redacts credential parameters, bearer tokens, JWTs, Supabase keys,
  cookies, signed-URL signatures, and URL userinfo passwords.
- `src/instrumentation.ts` logs only a redacted error summary and request path; it never logs request
  headers or bodies.
- `.next/` remains ignored by `.gitignore`.
- Targeted session revocation was authorized and completed by the owner on 30 November 2026; see the
  session revocation review below. No credential rotation or artifact deletion was performed.

### Expired temporary credentials

If the fragment was a Supabase access token or PKCE code, the short-lived value has probably expired.
That is an expectation, not proof: a refresh token or privileged key would not be made safe by time
alone. Do not treat expiry as revocation or as evidence that no further action is needed.

### Historical CLI database-login evidence

Earlier Dawai migration reports from 11 November 2026 documented temporary CLI credential exposure
and a subsequent verification that the temporary role had expired. The later trace review covered
16–21 November 2026 and found no Dawai `/cli/login-role` calls in that window. That later-window
absence does not disprove the earlier incident. No additional database-role operations were performed
in this batch, and the earlier expiry report was not independently re-verified here. KimabuPilot CLI
credentials found in local shell history are a separate exposure outside this Dawai procedure.

### Session revocation review (30 November 2026)

The linked project was confirmed as Dawai. A read-only Auth admin listing found exactly one Auth user
and one matching profile row. The user is not banned, was created on 2 November 2026, and last signed
in on 2 November 2026. Identity details are intentionally withheld from this record.

The documented mechanisms have these limits:

- `supabase.auth.admin.signOut(jwt, scope)` requires a valid, logged-in **user access token**.
  `scope: "global"` revokes every refresh token for that user. The method has no user-ID parameter,
  and a service-role client does not substitute for the user's JWT.
- The GoTrue `/logout` endpoint requires user authentication. The Auth API has no documented
  admin revoke-all-by-user-ID route.
- The Supabase Studio user panel reviewed on 30 November 2026 exposes ban, unban, delete, MFA
  removal, magic-link, and OTP actions, but no sign-out action. The former reference in this document
  to a Dashboard “sign out user” action was incorrect.
- Directly deleting `auth.sessions` rows, forging a JWT, creating a temporary database login role, or
  creating a temporary user/session solely to claim historical revocation would be outside the
  authorized scope.

**Result: the owner completed the supported self-service path.** At `2026-11-30T20:53:04Z` the owner
signed in to the Dawai app and used the normal Sign out control. The app redirected to
`http://localhost:3000/sign-in?notice=signed-out`; no `signed-out-partial` notice or error was
reported. This exercises the application's `supabase.auth.signOut()` call with the default `global`
scope, which deletes the user's sessions and revokes their refresh tokens under Supabase's documented
semantics. The operation does not delete or modify the Auth user or profile. Aggregate session counts
and the historical token's rejection were not independently verified.

### Current log inspection (30 November 2026)

This is a point-in-time snapshot, not a permanent measurement. The generated development log at
`.next/dev/logs/next-development.log` was 530 bytes with mtime 2026-11-30 19:21:52 local time. It
contained zero matches for `access_token`, `refresh_token`, `token=`, `code=`, `Authorization`,
`signature=`, `sb_secret`, `service_role`, or `sb_publishable`. No other `*.log` file was found
outside the ignored `.next/` tree. The file is generated and remains ignored.

The Phase A snapshot below is historical and has been superseded by this inspection. The current
clean result is not evidence of revocation and does not identify whether the historical artifact
contained a live token.

### Remaining uncertainties

- Whether the earlier artifact contained a live session token, a refresh token, a PKCE code, a
  privileged key, or a non-secret value.
- Which identity or session was affected.
- Whether the historical fragment was an access token or a refresh token. If it was a refresh token,
  the owner's global sign-out revoked it under the documented semantics. If it was an access token,
  it may remain usable until its `exp`. The artifact is unavailable, so rejection of that specific
  token was not independently verified.
- The number of sessions that existed before the global sign-out and the exact refresh-token state.
  The documented admin API does not expose an aggregate session count without session metadata or a
  direct Auth-table query.
- The project's current access-token lifetime, which bounds how long an already issued JWT remains
  usable after global logout. The setting was not read in this batch.
- Whether copies exist outside this checkout, including backups, other machines, editor history, or
  crash-reporting services.
- Whether any hosted Auth audit evidence exists for the exposure window.

A targeted session remediation record now exists: the owner-authenticated global sign-out completed
at `2026-11-30T20:53:04Z` with the ordinary signed-out notice. No rotation record or deletion record
exists.

### Actions requiring explicit authorization

1. **Classify a retained historical artifact, if one exists.** Authorize a read-only inspection that
   reports only the token type and a one-way fingerprint, never the value. Do not paste or print it.
2. **Revoke the user's sessions through an owner-authenticated session — completed.** The owner
   signed in to the Dawai app and used the normal Sign out control at `2026-11-30T20:53:04Z`; the
   server action called `supabase.auth.signOut()` with the default `global` scope. The app returned
   the ordinary signed-out notice. This revokes all refresh tokens for the user without deleting or
   modifying the account or profile. If a service-role or secret key is separately confirmed, rotate
   that key and update the server environment.
3. **Review hosted Auth audit evidence, if available.** Authorize read-only access to the Supabase
   Auth logs for the exposure window to look for the logout event and any earlier session activity.
   Do not create a temporary database role to query Auth tables.
4. **Delete a retained artifact only after classification.** The current generated log is clean and
   ignored, so deleting it is optional housekeeping and is not required to close this incident.
5. **Record closure.** Record the affected identity or key, the revocation/rotation action and
   timestamp, artifact removal, and the verification result. Do not declare the incident closed
   without that evidence.

## Phase A investigation (17 November 2026, historical snapshot)

Read-only checks, with no token values printed:

- The historical log file is not present in this checkout. `.next/dev/logs/next-development.log`
  existed at the time of this check (8 lines, 1,342 bytes, mtime 2026-11-15 14:58:07) and contained
  zero matches for `access_token`, `refresh_token`, `token=`, `code=`, `Authorization`,
  `signature=`, `sb_secret`, `service_role`, or `sb_publishable`. That was a statement about the
  generated file at that time, not about the earlier artifact.
- `.next/` was ignored by `.gitignore`; no development log was tracked in git.
- The recurrence controls listed above were present in configuration.
- No incident record, revocation timestamp, rotation record, or deletion timestamp existed beyond
  this procedure.

**Proven at that time:** the generated log was ignored and contained none of the searched credential
markers; the recurrence controls were present in configuration; no token value was recorded here.

**Uncertain at that time:** whether the earlier artifact contained a live session token, a PKCE code,
or a non-secret value; which identity or session was affected; whether that token was still valid;
and whether other copies existed outside this checkout.

**Requires approval:** reading a retained historical artifact to classify the token type without
printing values; revoking the affected session or rotating a key; deleting a retained artifact; and
recording closure. The clean pattern search is not evidence of revocation.

## 1. Contain

1. Stop local development servers that can still write `.next/dev/logs`.
2. Restrict access to the repository checkout to the people who need it.
3. Do not open the log in an editor that syncs history, crash reports, or telemetry.
4. Do not attach the log to an issue, chat, or review. Share only the redacted fact that the file
   contained an authentication fragment.

## 2. Identify the affected identity without exposing the token

1. Use the Supabase Dashboard or a read-only admin query to list the test account(s) used during the
   signup/recovery flow on the day the log was written.
2. Match by timestamp and action (`signup` or `recovery`), not by copying token values.
3. Record a non-secret identity reference only if it is needed for closure. Do not record the access
   token, refresh token, provider token, signed URL, authorization header, or session identifier.

## 3. Revoke

Choose the narrowest action that removes the exposure.

### Exposed user session

There is no documented service-role or Dashboard operation that revokes sessions by user ID.
`supabase.auth.admin.signOut(jwt, "global")` is supported, but it needs a valid user access token. The
same operation is reached through the app's normal Sign out control.

Completed owner procedure:

1. Sign in to the Dawai app with the sole account's existing credentials. This necessarily creates
   one fresh session; that session is the authenticated channel used to revoke all sessions, not
   evidence that the historical sessions were revoked.
2. Use the app's Sign out control. `signOutAction` calls `supabase.auth.signOut()` without a scope;
   Supabase defaults that to `global`, which deletes the user's sessions and invalidates their
   refresh tokens, then clears the local auth cookies.
3. Confirm the sign-in page shows the ordinary signed-out notice, not the partial sign-out notice. A
   partial result means the server-side global revocation call failed; retry after connectivity is
   restored. Clearing local cookies alone does not revoke other sessions.
4. Record the UTC completion time and, if available, the Auth audit logout event. This operation
   does not delete or modify the Auth user or profile.
5. Do not test verification by creating another session. Existing access JWTs remain valid until
   their `exp`; only refresh-token reuse is revoked immediately. Without the historical tokens,
   proving that a particular old refresh token is rejected is not possible.

Completion record: the owner performed the sign-in and global sign-out at
`2026-11-30T20:53:04Z`. The app redirected to
`http://localhost:3000/sign-in?notice=signed-out`; no partial notice or error was reported. No
session count was independently obtained.

If the owner cannot sign in, contact Supabase support for an assisted token-free revocation. Do not
delete `auth.sessions` rows directly, forge a JWT, create a temporary database login role, or delete
the account merely to force session cleanup.

### Exposed service-role or secret key

Rotate the key in Supabase, update the server environment, redeploy, and confirm the old key is
rejected. Never place the new key in `NEXT_PUBLIC_*`.

### Exposed publishable or anon key

This is not a secret by itself; no rotation is required unless it was combined with a leaked
privileged secret.

### Exposed JWT signing secret

Rotation invalidates every JWT, including the publishable key and existing sessions. Coordinate the
environment update and a full re-login before doing this.

### Why project-wide rotation was not performed

The confirmed exposure is an unclassified authentication fragment, not a confirmed service-role key,
JWT signing secret, or database password. Rotating API keys or database passwords would be broad,
disruptive, and unsupported by the evidence. Targeted session revocation is the proportionate
remediation. If a retained artifact is later classified as a privileged key, rotate that specific key
and update the environment.

## 4. Remove the artifact

1. Confirm the path is generated and ignored by Git:
   `git check-ignore -v .next/dev/logs/next-development.log`
2. Delete the file without displaying it:
   `rm -f .next/dev/logs/next-development.log`
3. Search for other local copies by filename only, never by printing matches:
   `rg -l --hidden --glob '!node_modules/**' 'access_token=|refresh_token=' .next`
4. Delete any other generated log files that match. Do not delete source files, fixtures, or the
   user’s unrelated work.
5. If the checkout was copied to a backup or another machine, remove the copy there too.

## 5. Verify

1. If the historical refresh token is still available, confirm it no longer refreshes. Do the check
   with a script that reads the value from a protected local secret and prints only `revoked` or
   `still-valid`. Never echo the token. If the token is unavailable, record that verification
   limitation instead of creating a session to simulate it.
2. After an owner global sign-out, check the app's signed-out notice. `signed-out` indicates the
   global request succeeded; `signed-out-partial` indicates it failed and other sessions may remain.
3. If hosted Auth audit logs are available, look for the logout event and the user's prior session
   activity without printing tokens or session identifiers.
4. Confirm read-only that the Auth user and profile still exist and were not modified by the sign-out.
5. Record that access JWTs issued before logout can remain usable until `exp`; global sign-out revokes
   refresh tokens, not already issued access tokens.
6. Confirm the log path is absent.
7. Start `npm run dev` and repeat the signup/recovery flow with a designated test account.
8. Confirm the new browser-to-terminal logging configuration does not create a log containing
   `access_token`, `refresh_token`, `token=`, `code=`, `Authorization:`, or signed-URL signatures.
   Search for the pattern names only; do not print matching values.
9. Record what was verified and what remains unverified, including the aggregate session count and any
   token-free revocation path that was not available.

Completion verification: the owner reported the ordinary `signed-out` notice at
`2026-11-30T20:53:04Z`, so the application's global logout request completed without the partial-result
notice. No historical token was available to test refresh rejection, and no aggregate session count
was independently obtained. Access tokens issued before logout may remain valid until `exp`.

## 6. Prevent recurrence

- `next.config.ts` disables browser-to-terminal log forwarding, Server Action argument logging, and
  full fetch URLs, and ignores the auth callback in incoming-request logs.
- `src/lib/security/redaction.ts` redacts credential parameters, bearer tokens, JWTs, Supabase keys,
  cookies, signed-URL signatures, and URL userinfo passwords.
- `src/instrumentation.ts` logs only a redacted error summary and a redacted request path; it never
  logs request headers or bodies.
- Generated `.next/` output, including development logs, remains excluded by `.gitignore`.

## 7. Close out

Current disposition: **targeted session remediation completed; residual uncertainties retained.**
The owner performed an authenticated global sign-out at `2026-11-30T20:53:04Z`, and the app returned
the ordinary signed-out notice. Under Supabase's documented semantics that revokes the user's
sessions and refresh tokens. The historical artifact remains unavailable, so rejection of that
particular historical token was not independently verified. No session count was obtained.

Recorded outcome:

- the affected identity is recorded only as the sole Dawai Auth user, without session identifiers,
- the revocation action is the owner-authenticated global sign-out at `2026-11-30T20:53:04Z`,
- the app returned `http://localhost:3000/sign-in?notice=signed-out`, with no partial notice or error,
- no Auth audit evidence was collected in this documentation-only batch,
- the sign-out path does not delete or modify the Auth user or profile, and
- already issued access JWTs may remain usable until `exp`; global sign-out revokes refresh tokens,
  not already issued access tokens.

Do not describe this as full forensic closure while the historical artifact remains unavailable and
rejection of that token was not independently verified. Do not weaken the residual-risk record or
claim an independently verified session count.
