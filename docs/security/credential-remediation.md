# Credential remediation procedure

Status: **open — Batch B documentation reconciliation, 30 November 2026.** A historical local
development-log exposure is confirmed at the level of an authentication fragment being written to a
generated log. The token type, affected identity, and current validity are not confirmed. No session
was revoked, no credential was rotated, no role was changed, and no artifact was deleted. The
historical artifact is not present in the current checkout.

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
- No revocation, rotation, or artifact deletion has been performed. Those actions require explicit
  authorization and confirmed scope.

### Expired temporary credentials

If the fragment was a Supabase access token or PKCE code, the short-lived value has probably expired.
That is an expectation, not proof: a refresh token or privileged key would not be made safe by time
alone. Do not treat expiry as revocation or as evidence that no further action is needed.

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
- Whether the historical token is still valid.
- Whether copies exist outside this checkout, including backups, other machines, editor history, or
  crash-reporting services.
- Whether any hosted Auth audit evidence exists for the exposure window.

No incident record, revocation timestamp, rotation record, or deletion timestamp exists beyond this
procedure.

### Actions requiring explicit authorization

1. **Classify a retained historical artifact, if one exists.** Authorize a read-only inspection that
   reports only the token type and a one-way fingerprint, never the value. Do not paste or print it.
2. **Review hosted Auth audit evidence, if no artifact exists.** Authorize read-only access to the
   Supabase Auth logs for the exposure window to identify the affected session or user. If a
   session is still active, revoke it. If a service-role or secret key is confirmed, rotate it and
   update the server environment.
3. **Delete a retained artifact only after classification.** The current generated log is clean and
   ignored, so deleting it is optional housekeeping and is not required to close this incident.
4. **Record closure.** Record the affected identity or key, the revocation/rotation action and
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
3. Record the user id and email in the incident record. Do not record the access token, refresh token,
   provider token, signed URL, or authorization header.

## 3. Revoke

Choose the narrowest action that removes the exposure:

- **Exposed user session:** revoke all sessions for that user with the Supabase Auth admin
  “sign out user” operation (Dashboard user action or the equivalent GoTrue admin endpoint). If the
  exact admin endpoint has not been verified for this project, use the Dashboard action and record
  that the API path remains unverified.
- **Exposed service-role or secret key:** rotate the key in Supabase, update the server environment,
  redeploy, and confirm the old key is rejected. Never place the new key in `NEXT_PUBLIC_*`.
- **Exposed publishable/anon key:** this is not a secret by itself; no rotation is required unless it
  was combined with a leaked privileged secret.
- **Exposed JWT signing secret:** rotation invalidates every JWT, including the publishable key and
  existing sessions. Coordinate the environment update and a full re-login before doing this.

If the account is a disposable test account and is no longer needed, delete the user instead of only
revoking sessions. Record the deletion and the resulting cascade in the incident record.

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

1. Confirm the old refresh token no longer works. Do the check with a script that reads the value from
   a protected local secret and prints only `revoked` or `still-valid`. Never echo the token.
2. Confirm the log path is absent.
3. Start `npm run dev` and repeat the signup/recovery flow with a designated test account.
4. Confirm the new browser-to-terminal logging configuration does not create a log containing
   `access_token`, `refresh_token`, `token=`, `code=`, `Authorization:`, or signed-URL signatures.
   Search for the pattern names only; do not print matching values.
5. Record what was verified and what remains unverified (for example, an admin API path that was not
   exercised).

## 6. Prevent recurrence

- `next.config.ts` disables browser-to-terminal log forwarding, Server Action argument logging, and
  full fetch URLs, and ignores the auth callback in incoming-request logs.
- `src/lib/security/redaction.ts` redacts credential parameters, bearer tokens, JWTs, Supabase keys,
  cookies, signed-URL signatures, and URL userinfo passwords.
- `src/instrumentation.ts` logs only a redacted error summary and a redacted request path; it never
  logs request headers or bodies.
- Generated `.next/` output, including development logs, remains excluded by `.gitignore`.

## 7. Close out

Record:

- the affected user or key,
- the revocation action and timestamp,
- the artifact removal timestamp,
- the verification result,
- any action that could not be verified without a hosted write, and
- the approval needed for that remaining action.
