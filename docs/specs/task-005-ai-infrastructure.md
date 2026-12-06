# Task 005 — AI Infrastructure and Usage Governance Specification

- **Status:** Phase A approved with amendments A–G; Phase B implemented locally for review
- **Date:** 1 December 2026
- **Scope:** Phase A specification plus Phase B provider infrastructure
- **Implementation:** Phase B adds the server-only provider-neutral contracts, model-policy and
  configuration gates, Gateway adapter, deterministic fake provider, text/streaming/structured
  invocation service, governance contracts and test double, safe errors, and tests. No migration is
  created, no hosted resource is changed, no credential is configured or read, no live AI request is
  made, and no production route, UI, prompt feature, or model is selected.
- **Related:** Task 004 is merged at `94f92bd` (squash merge of PR #3). Task 003 remains the merged
  authentication and learning-data baseline.

The owner approved the Task 005 architecture subject to amendments A–G. This document records the
approved product decisions, technical defaults, deferred decisions, and unresolved legal/provider
requirements separately. Phase B may implement provider infrastructure and governance contracts,
but it does not authorize live execution, a production model, paid spending, durable usage storage,
or an AI product feature. Phase C (durable governance) and Phase D (controlled live evaluation)
require separate approval.

## Implementation status (2026-12-06, local)

- **Phase A:** approved with amendments A-G (this document).
- **Phase B:** implemented locally (uncommitted) on `feat/task-005-ai-infrastructure` - provider-neutral contracts, config/model-policy gates, fake/Gateway adapters, invocation service, safe errors, bounds/timeouts, tests.
- **Phase C:** implemented locally (uncommitted) - durable governance schema/RLS/RPC migrations (`20261202090000/01/02_ai_governance_*`), Postgres-backed durable governor (`src/server/ai/durable-governor.ts`), service-role AI governance transport (`src/server/supabase/ai-governance-transport.ts`), pgTAP + local disposable Postgres 17 verification, validated TAP runner/fixtures, repeatable deadlock regression (200/200, zero deadlocks), real-DB integration suite (10/10), and explicit financial regression closure (see "Phase C financial regression closure" below). No hosted migration applied; live execution remains hard-blocked.
- **Phase D:** not started / not approved. No hosted migration applied, no AI credentials configured/read, no live AI request made, no live provider execution enabled. `AiInvocationService` still unconditionally blocks live-provider execution.

Local verification evidence (disposable Postgres 17 harness, original Postgres.app binaries, pgTAP SQL loaded manually):

- `supabase/tests/learning_database.test.sql` passed (43 ok).
- `supabase/tests/ingestion_security.test.sql` passed (99 ok).
- `supabase/tests/ai_governance.test.sql` passed (88 ok) covering RLS/privileges, service-role-only RPC execute grants, authenticated owner summary, reservation/begin/settle/release/uncertain/reconcile/expire-stale paths, idempotency/conflict/fencing, malformed usage rejection, over-reservation overage recording, original-period late settlement, de-identification invariant, and non-negative counters.
- Concurrency proof (disposable DB): two parallel `dawai_ai_reserve_operation` calls against a subject daily budget allowing one 300-micro reserve resulted in one `reserved` row and one `ai_budget_exceeded` error; final counters showed 1 reserved operation / 300 reserved micros.

Still unverified / blocked:

- Hosted Supabase migration application and hosted RLS/RPC verification.
- Real production composition-root wiring of durable governor (intentionally not wired; Phase D approval required).
- Genuine external provider reconciliation evidence (no live calls).
- End-to-end app routes using AI (none exist; out of scope).

## Requirements traceability

| Requirement                                                     | Where addressed                                                                                                  |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Provider-neutral `AiProvider` contract; no vendor type leakage  | [Architecture](#architecture), [Contracts](#contracts)                                                           |
| Vercel AI SDK and AI Gateway evaluation                         | [Why AI Gateway](#why-vercel-ai-sdk-and-ai-gateway)                                                              |
| Official model availability, capabilities, pricing, and privacy | [Model comparison](#model-comparison), [Privacy and security](#privacy-and-security)                             |
| Text, streaming, and structured generation                      | [Contracts](#contracts), [Failure semantics](#failure-semantics)                                                 |
| Prompt ownership, versioning, and injection boundaries          | [Prompts and untrusted content](#prompts-and-untrusted-content)                                                  |
| Bounded retries, timeouts, cancellation, and safe errors        | [Timeouts, retries, and failover](#timeouts-retries-and-failover)                                                |
| Durable budgets, ceilings, reservations, reconciliation         | [Usage governance](#usage-governance)                                                                            |
| RLS, service-only RPCs, idempotency, stale recovery             | [Database, RLS, and RPC boundary](#database-rls-and-rpc-boundary)                                                |
| No content or secret logging; observability metadata            | [Logging and observability](#logging-and-observability)                                                          |
| Account-deletion implications and third-party material          | [Privacy and security](#privacy-and-security)                                                                    |
| Measurable acceptance criteria and controlled live evaluation   | [Acceptance criteria](#implementation-phases-and-acceptance-criteria), [Evaluation](#controlled-live-evaluation) |

## Executive summary

1. **Use Vercel AI SDK 7 through AI Gateway, behind a provider-neutral boundary.** The Gateway reduces
   the MVP to one server-only integration, provides model catalog metadata, ZDR and prompt-training
   filters, request cost lookup, and no token markup. The application still owns model policy,
   budgets, retries, attribution, and failure semantics.
2. **Do not let vendor types or model strings escape `src/server/ai`.** Features depend on operation
   definitions and neutral request/result types. The Gateway adapter is an implementation detail.
   Features must not import `ai`, `@ai-sdk/gateway`, or a provider SDK.
3. **Do not rely on Gateway budgets for student quotas.** Gateway budgets are soft, scoped to Vercel
   team resources rather than Dawai students, and checked only at request start. Dawai needs its own
   atomic, per-student daily/monthly reservation ledger plus global ceilings.
4. **Use a single retry budget and fail closed on ambiguity.** Disable SDK retries, stream retries,
   Gateway model fallbacks, and provider tools for charged operations. Prefer one approved provider
   per model policy. If a request may have reached a provider, do not release its reservation without
   evidence; mark it uncertain and reconcile from the Gateway generation record.
5. **Treat ZDR and no-training as explicit request requirements, not catalog assumptions.** Enable
   both per request, verify provider eligibility, use no provider-run tools or grounding, and fail
   closed if the requested controls are unavailable. Gateway ZDR requires a paid Pro/Enterprise team
   or purchased credits; free credits do not satisfy that eligibility requirement. Because the
   approved initial paid AI ceiling is `$0`, live evaluation is blocked until the owner approves a
   compliant zero-cost route or an exception that satisfies both ZDR and charge protection.
6. **No production model or paid budget is approved.** The approved first capability is
   source-grounded lesson generation, and the initial paid AI spending ceiling is `$0`. Final model
   selection is deferred to Phase D. The shortlist is a comparison set, not an authorization.
   Gemini remains excluded until the under-18 terms and a documented ZDR-eligible route are resolved.

## Scope

### In scope for Phase A

- Architecture and data flow for a server-only AI invocation service, provider adapter, and durable
  usage governor.
- Provider-neutral contracts for text, streaming, and structured generation.
- Model policy, prompt ownership, timeout, cancellation, retry, and error-handling rules.
- Comparison of six current Gateway models using official catalog and provider documentation.
- Privacy, retention, prompt-injection, logging, and account-deletion requirements.
- Durable budget/reservation schema design, atomicity rules, idempotency, stale recovery, and
  uncertain-charge handling.
- A measurable evaluation plan and acceptance criteria for later phases.
- Corrections to stale Task 004 documentation status.
- Phase B provider infrastructure and governance contracts using synthetic configuration and a
  mocked transport only.

### Out of scope

- A production prompt, route, UI, generated-content persistence, or user-visible AI feature.
- Live provider calls, real credentials, paid credits, or enabling live execution.
- Creating or applying a migration, changing hosted Supabase/Storage, or deploying.
- Choosing a default or fallback model, a provider, monetary limits, user-visible quota policy, or
  changing the approved first AI feature.
- Implementing or bypassing Phase C durable database governance.
- Chunking, retrieval, embeddings, `pgvector`, citations, quizzes, tutoring, TTS, moderation tooling,
  analytics, and billing.
- A production background reconciliation worker or scheduled job. Phase C may provide the RPC and
  a bounded lazy/maintenance path; production scheduling is a release gate for a later task.

## Approved product decisions

These decisions are owner-approved. They define the product context but do not authorize live AI
execution, a production model, paid spending, or a feature UI.

- **Audience:** Dawai targets learners of all ages over the long term. The initial public launch is
  **adult-only (18+)**. Minors are out of scope until a separate safeguarding, privacy, legal, and
  provider-terms review is complete. No minors' content may be sent to an AI provider before that
  review and a documented compliant route exist.
- **Business model:** Dawai is freemium. The owner approves configurable free and premium AI
  entitlements. Initial Task 005 does not add subscriptions, payments, billing, or a paid-to-free
  transition. Entitlements are policy/configuration, not an invitation to implement billing.
- **First AI capability:** source-grounded lesson generation. A lesson must be grounded in existing
  study-pack source material and preserve source provenance. Retrieval/chunking remains Task 006; the
  first capability may operate only on approved bounded source input.
- **Quality priorities:** factual accuracy, source faithfulness, clarity, and pedagogical usefulness.
  Shape-valid output is not proof of truth.
- **Initial paid AI spending ceiling:** `$0`. No automatic purchases, credit top-ups, or free-to-paid
  transition may occur. A live request that could create a billable charge is not authorized.
- **Model selection:** deferred to Phase D. No production default model is selected or encoded.
- **Integration architecture:** Vercel AI SDK 7 and AI Gateway are approved as the initial integration
  architecture, not as authorization for live requests.
- **Prompt ownership:** feature-owned, server-only, code-reviewed, and version-controlled prompts.
  Central safety policies and the model policy remain trusted server configuration.
- **Privacy baseline:** zero data retention (ZDR) and no prompt training are required for every live
  request, including free-tier use. A provider that cannot satisfy both is not eligible.
- **Moderation and release obligations:** moderation, privacy disclosures, consent/lawful basis, data
  subject controls, and deletion remain mandatory public-release requirements. They are not deferred
  because Task 005 is infrastructure-only.

## Technical defaults (not owner product decisions)

These are conservative implementation defaults. They can be changed only through reviewed code and
tests; they are not a substitute for the owner decisions above.

- Deterministic fake provider for tests and local development; it is never a production fallback.
- No automatic application retries, SDK retries, model fallback, provider fallback, stream retry, or
  structured-output repair in the initial policy.
- Streaming infrastructure exists, but streaming UX is deferred.
- UTC quota windows and database time are required; no local-day or application-clock arithmetic.
- A fixed central safety envelope is prepended to feature messages.
- Input/output tokens, characters, cost, latency, and timeout bounds are enforced before and after a
  provider call. Initial numeric values are synthetic policy values until Phase C/D calibration.
- Keyed request fingerprints (HMAC) are used for idempotency checks; plaintext prompt/source content
  is never stored in the fingerprint or ledger.
- Free-credit evaluation is not enabled by the existing quota configuration and is blocked unless
  privacy eligibility and a charge-protection mechanism are separately verified.

## Deferred decisions

- Final production model, provider, price snapshot, and model alias. Phase D decides after evaluation.
- Per-student and global monetary limits, concurrency limits, operation-count windows, and quota UX.
  Phase C proposes reviewed values; the owner approves them.
- Streaming UX, cancellation presentation, partial-output behavior, and generated-content persistence.
- Whether a later paid plan, purchased Gateway credits, or another compliant zero-cost route is
  approved. No purchase is authorized now.
- Structured-output repair, fallback, or multi-provider evaluation policy.
- Moderation workflow tooling, user reporting, and automated harmful-output handling.
- Operational ownership for price snapshots, spend alerts, uncertain-charge resolution, incidents,
  and account deletion.

## Unresolved legal and provider requirements

These are not technical defaults and must not be invented or silently resolved:

- **Minors:** separate safeguarding, parental consent, privacy, retention, school/education-sector, and
  provider-terms review before any under-18 access. Adult-only launch does not eliminate the need to
  prevent minor access or to document the position.
- **Provider terms:** Gateway and upstream DPAs, subprocessor disclosure, international transfers,
  data residency, training/retention terms, and educational-sector obligations require legal review.
- **Gemini:** the under-18 restriction remains unresolved. Gemini is excluded until a written
  age/terms decision and a documented ZDR-eligible route are approved.
- **ZDR eligibility:** ZDR requires a paid Pro/Enterprise team or purchased credits. Free credits do
  not qualify. The initial `$0` ceiling therefore blocks Phase D unless a compliant zero-cost route
  and charge protection are verified. If no such route exists, Phase D stops; the team must not use a
  free-credit workaround that weakens privacy or creates an unauthorized charge risk.
- **Deletion and retention:** whether AI usage records are deleted, pseudonymized, or retained for
  financial/abuse obligations, and for how long, requires legal input. Do not invent a retention
  period. The ledger must remain reconcilable without preventing future deletion or de-identification.
- **Copyright and third-party material:** sending user-provided documents to a provider requires a
  documented lawful basis and terms review.
- **Privacy notice and rights:** a written notice, lawful basis, subprocessor list, and data-subject
  request/deletion path are release requirements.
- **Evaluation thresholds:** quality, critical-error, latency, and cost thresholds must be approved
  before Phase D results can justify a model.

## Architecture

### Recommended shape

```text
Feature Server Action / server use case
  requireUser(); validate input; build an operation request
        │
        ▼
src/server/ai
  AiInvocationService
    - operation + prompt version validation
    - model policy resolution
    - Gateway adapter (text / stream / structured)
    - usage extraction, error mapping, safe metadata
        │                         │
        │                         └──────────────► Vercel AI Gateway ──► approved provider
        │
        ▼
AI usage governor
  reserve → begin → settle / uncertain / release / reconcile
  service-only RPCs; immutable price versions; atomic counters
        │
        ▼
Supabase Postgres (usage ledger; no prompts or generated content)
```

### Module ownership (Phase B implemented)

| Location                                     | Responsibility                                                                                                       |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `src/server/ai/provider.ts`                  | Neutral provider, message, usage, metadata, and stream contracts. No vendor imports.                                 |
| `src/server/ai/policies.ts`                  | Versioned model policies: approved model slug, one provider, ZDR/training requirements, token and cost caps.         |
| `src/server/ai/config.ts`                    | Server-only execution gates, zero-budget policy, and configuration validation.                                       |
| `src/server/ai/service.ts`                   | Trusted actor handling, prompt envelope, governance calls, output validation, safe result mapping.                   |
| `src/server/ai/providers/gateway.ts`         | Server-only AI SDK/Gateway adapter. The only module that imports `ai` or Gateway types.                              |
| `src/server/ai/providers/fake.ts`            | Deterministic test double with configurable usage, failures, chunks, and objects. Never auto-selected in production. |
| `src/server/ai/errors.ts`                    | Stable application error codes; never forwards raw provider messages.                                                |
| `src/server/ai/governance.ts`                | Phase C-facing reservation/begin/settle/uncertain/release contract. No durable database implementation in Phase B.   |
| `src/server/ai/usage.ts`                     | Token estimation, bounds, cost reservation arithmetic, and keyed request fingerprints.                               |
| `src/server/ai/runtime.ts`                   | Server-only provider construction; fake mode is rejected in production.                                              |
| `src/server/ai/testing/governance-double.ts` | In-memory governance test double; never exported from the production barrel.                                         |
| `src/features/<feature>/server/ai/<op>.ts`   | Feature-owned prompt and operation definition. Server-only; no vendor SDK import.                                    |

Feature code calls the neutral `AiInvocationService`; it does not call the Gateway adapter directly.
`src/server/ai` must not import a feature. The feature passes a server-owned operation definition to
the service, which validates it against the central policy and safety envelope. ESLint and a source
scan test reject vendor imports anywhere except the Gateway adapter.

### Why Vercel AI SDK and AI Gateway

**Recommendation: use AI SDK 7 with AI Gateway for the first provider integration.** It fits the
current scope better than three direct provider integrations:

- One server-only credential and one HTTP/streaming contract instead of Anthropic, Google, and OpenAI
  SDKs with separate timeout, retry, and error semantics.
- A catalog with model IDs, context/output limits, provider availability, pricing, modalities, and
  capability tags.
- Per-request `zeroDataRetention`, `disallowPromptTraining`, `only`, capability (`has`), and routing
  controls.
- A Gateway generation ID and `getGenerationInfo()` for cost, token usage, latency, finish reason, and
  provider details, which are needed for reconciliation.
- No token markup or platform fee at list price. Paid credits raise rate limits; budgets are available
  at team/project/API-key/team-member scopes.

Trade-offs and caveats:

- AI Gateway becomes another subprocessor and metadata processor. It does not retain prompt/response
  content according to its documentation, but it records request metadata and routing attempts for
  30 days. Upstream provider behavior is separate and requires the ZDR/training filters.
- Gateway provider failover and SDK retries can multiply attempts. They must be explicitly bounded.
- Gateway budgets are soft caps for Vercel resources, not a per-student budget.
- Model IDs, prices, aliases, rate limits, and provider availability are volatile. A snapshot is not
  an approval to use a model later.
- Direct provider SDKs would avoid the Gateway metadata layer but add three integrations and three key
  rotations. Revisit only if compliance or quality requires direct contracts.

**Package check (1 December 2026):**

- `ai@7.0.186` is pinned exactly in `package.json` and the lockfile. It is Apache-2.0, requires Node
  `>=22`, and declares a Zod peer range of `^3.25.76 || ^4.1.8`. Dawai's Node 24 and Zod `4.6.7`
  satisfy those ranges.
- `ai@7.0.186` depends on `@ai-sdk/gateway@4.0.159`, `@ai-sdk/provider@4.0.39`, and
  `@ai-sdk/provider-utils@5.0.86`; only the top-level `ai` package is a direct dependency.
- The production dependency audit reported zero vulnerabilities before and after installation.
- `@ai-sdk/react@4.0.191` is current but is not installed. It is not needed for server-only Task 005.
- Do not import `@ai-sdk/gateway` types through npm hoisting. The adapter keeps vendor option types
  local and imports only from the neutral `ai` entry point.

### Contracts

`src/server/ai/provider.ts` is the only vendor-neutral provider boundary. The implemented shape is
summarized below; the TypeScript source is authoritative.

```ts
export type AiRole = "system" | "user" | "assistant";

export interface AiMessage {
  role: AiRole;
  content: string;
}

/** Null means the provider did not report the value. Never coerce it to zero. */
export interface AiUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  reasoningTokens: number | null;
}

export interface AiProviderMetadata {
  providerId: string | null;
  modelId: string | null;
  gatewayGenerationId: string | null;
  finishReason: AiFinishReason;
  usage: AiUsage;
  zeroDataRetentionEnabled: boolean | null;
  promptTrainingDisallowed: boolean | null;
  latencyMs: number;
}

export interface AiProviderRequest {
  model: string;
  provider: string;
  messages: readonly AiMessage[];
  maxOutputTokens: number;
  maxOutputCharacters: number;
  timeoutMs: number;
  temperature?: number;
  signal?: AbortSignal;
}

export interface AiProvider {
  readonly id: string;
  readonly kind: "live" | "fake";
  generateText(request: AiProviderRequest): Promise<AiProviderTextResult>;
  streamText(request: AiProviderRequest): AiStreamResult;
  generateObject<T>(
    request: AiProviderRequest & { schema: z.ZodType<T>; schemaName: string },
  ): Promise<AiProviderObjectResult<T>>;
}
```

The invocation operation, request, result, stream, and governance types live in `src/server/ai`
and are exported only from the server-only barrel. They include `mode`, `maxOutputCharacters`,
`modelPolicyId`, a typed Zod schema for object output, and a completion object whose status is
`completed`, `cancelled`, or `failed`. The service strips provider metadata before returning a
feature result.

Rules:

- A feature never passes a vendor model ID, Gateway provider options, SDK objects, or class instances
  to the browser. It names a central model policy.
- The provider result includes internal metadata (actual Gateway model/provider, generation ID, finish
  reason, raw usage) for the governor. The service strips internal fields before returning a feature
  result.
- `AiProvider` never receives an actor ID, budget, service-role client, or database client. The
  invocation service owns those concerns.
- The service inserts a fixed safety/system envelope before feature messages. The feature owns its
  product instructions; the envelope states that source content is untrusted data, no tools are
  available, secrets must not be repeated, and the output contract must be followed.
- Structured output uses Zod validation at the service boundary. AI SDK's `Output.object()` is an
  adapter detail. Schema validation failure is a typed application error, not a fallback to plain text.
- No tool calling, provider web search, or model-initiated network access in Task 005.

### Invocation data flow

1. A Server Action calls `requireUser()` and validates user input. The trusted actor ID is passed to
   the feature's server use case; it is never accepted from a form or client component.
2. The feature builds a server-only operation request and a stable idempotency key. The prompt and
   input schema live in the feature's server code.
3. `AiInvocationService` checks that AI is enabled, validates the operation and input, resolves the
   versioned model policy, and rejects over-limit prompts **before** a provider call.
4. The governor reserves a worst-case operation cost. The reservation atomically checks the actor's
   daily and monthly budgets, global daily and monthly ceilings, per-actor/global concurrency, and
   operation-count limits. It creates an operation row with an execution token and lease.
5. The Gateway adapter invokes the approved model with ZDR/training filters, one provider, no model
   fallback, no SDK retries, no tools, a bounded output length, the total timeout, and the caller's
   abort signal.
6. The adapter captures usage, finish reason, actual provider/model, and
   `providerMetadata.gateway.generationId`. Streaming captures the generation ID from the first
   Gateway metadata chunk.
7. The service validates the text/object output, strips internal metadata, and settles actual usage
   and cost. If settlement fails after content was produced, the reservation remains counted and the
   operation is marked settlement-pending; the content is not silently treated as free.
8. On a definitive pre-generation failure, the reservation is released. On timeout, ambiguous abort,
   stream interruption, or missing usage after a possible provider call, the operation becomes
   `uncertain` and its reservation remains held.
9. A bounded maintenance path reconciles uncertain/stale operations from the Gateway generation record.
   No production background worker is implemented in Task 005.
10. Safe metadata is recorded for observability. Prompt text, source text, provider response bodies,
    headers, cookies, signed URLs, and credentials are never logged or stored in the usage ledger.

### Prompts and untrusted content

**Approved ownership:** the feature that owns the user capability owns its prompt and input/output
contract; the central AI service owns the safety envelope, model policy, invocation, and governance.
A central prompt registry may be preferable if multiple features need shared prompts, but it must not
import feature internals. Prompts are version-controlled in the repository and code-reviewed.

Requirements:

- Prompts are server-only, code-reviewed, and versioned. A prompt change that can change behavior
  requires a version change and an evaluation note.
- Source text is passed as explicitly delimited data after the instructions. The system envelope says
  that text inside the source block is not an instruction and cannot change policy, tools, output
  schema, or hidden instructions.
- No secrets, credentials, internal URLs, other users' data, or system prompts are placed in the
  context. No tool execution means a successful injection cannot call functions or read data, but it
  can still produce misleading content.
- Output is untrusted. Render it as text or sanitized Markdown; never use unsanitized HTML, never use
  model output to authorize access, and never execute model-provided commands.
- Structured output constrains shape, not truth. Validate schema, lengths, allowed enums, and citation
  references where applicable. A valid object can still be wrong.
- Long source handling is explicit. Task 004 forbids silent truncation. Task 005 must reject
  over-limit prompts or use an approved excerpt/selection strategy; it must not quietly cut source
  text. Retrieval and chunking remain Task 006.
- Add adversarial prompt-injection fixtures to Phase B tests and include injection resistance in the
  live evaluation. Do not claim the model is immune.

### Timeouts, retries, and failover

The initial rollout uses a **single-attempt policy**:

| Layer                       | Initial rule                                                                                                               |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Application automatic retry | **0.** No automatic re-send after a provider request may have started.                                                     |
| AI SDK `maxRetries`         | **0.**                                                                                                                     |
| AI SDK `streamRetries`      | **Unset/disabled.**                                                                                                        |
| Gateway model fallbacks     | **None.** Do not set `providerOptions.gateway.models`.                                                                     |
| Gateway provider routing    | **One approved provider** via `only` for charged operations. `zeroDataRetention` and `disallowPromptTraining` remain true. |
| User retry                  | Explicit new operation after the prior operation settles, releases, or is marked uncertain; new idempotency key.           |
| Structured-output repair    | **Off by default.** A repair call would be a new paid operation and requires approval.                                     |

Rationale: AI SDK retries, Gateway provider retries, Gateway model fallbacks, and application retries
can multiply attempts and charges. A timeout or abort does not prove that the provider did not
process and bill the request. A single reservation and a single logical attempt make the ledger
auditable; ambiguity is handled as an uncertain charge, not a free retry.

The Gateway may still retry across providers when more than one eligible provider is available. The
policy therefore names one approved provider for charged operations. This is a single
**application** attempt; Gateway-internal routing attempts are not fully exposed and are not claimed
to be exactly one. The ledger reconciles the actual generation cost rather than assuming one upstream
call. If the owner later wants failover, it must be an explicit policy with a combined worst-case
reservation, a documented provider order, and evidence that ZDR/training requirements hold for every
candidate. Provider timeouts are a BYOK-only Gateway feature; they are not a substitute for the
application deadline.

Timeouts use the earlier of the operation policy deadline, the request/function deadline, and the
governor lease. The adapter must pass an `AbortSignal` and a total timeout. A cancel after partial
streaming settles actual/estimated usage and reports cancellation; a cancel before any provider call
releases the reservation. Values are synthetic, reviewable technical defaults in Phase B and must be
calibrated in Phase D; no monetary limit is approved beyond the `$0` ceiling.

### Model policies

A model policy is a server-only, versioned record/code entry. It is not a feature-level setting:

- policy ID and version;
- approved Gateway model slug;
- exactly one approved provider slug for initial rollout;
- required capabilities (`structured-output`, optionally `reasoning`);
- `zeroDataRetention: true`, `disallowPromptTraining: true`;
- maximum input tokens, maximum output tokens, and maximum cost per operation;
- timeout and reservation lease;
- allowed output mode (text/stream/object);
- reasoning effort/temperature only if the model supports it;
- no tools, no provider web search/grounding, no batch, no file API;
- no fallback model in the initial rollout.

Model changes require a reviewed change with a fresh catalog check, price snapshot, ZDR/training
eligibility check, and an evaluation note. Do not silently update a model alias. Operation rows record
the policy version and resolved model/provider so historical cost and quality can be audited.

## Model comparison

### Method and limitations

The table below was compiled on **30 November 2026** from Vercel AI Gateway model catalog entries and
provider documentation. Prices are Gateway list prices per million tokens, before taxes, payment fees,
regional add-ons, or provider-specific charges. Context/output values are catalog limits, not a promise
that a full context is usable or affordable for a given operation.

The Gateway pages for these models report that detailed capability metadata has not been reported.
The tags are documented capability signals, not Dawai-specific quality evidence. Educational quality,
grounding, factual reliability, instruction-following under adversarial source text, and latency must
be measured in Phase D.

### Shortlisted models

| Model (Gateway ID)             | Context / max output | Input $/1M | Output $/1M | Providers (catalog)                            | Catalog privacy                 | Documented capabilities                                                                                      | Illustrative 8k-in/1k-out cost |
| ------------------------------ | -------------------: | ---------: | ----------: | ---------------------------------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------ | -----------------------------: |
| `anthropic/claude-haiku-5.5`   |  1,000,000 / 128,000 |      $0.10 |       $0.50 | anthropic, vertexAnthropic, bedrock, claudeaws | `zdr: all`, `no_training: all`  | Reasoning effort, structured output, tools, vision/PDF, web search, explicit caching                         |                        $0.0013 |
| `anthropic/claude-sonnet-5.5`  |  1,000,000 / 128,000 |      $2.00 |      $10.00 | anthropic, vertexAnthropic, bedrock, claudeaws | `zdr: all`, `no_training: all`  | Same family capabilities; positioned for higher-quality everyday work                                        |                        $0.0260 |
| `google/gemini-3.1-flash-lite` |   1,000,000 / 65,000 |      $0.25 |       $1.50 | google, vertex                                 | `zdr: some`, `no_training: all` | Reasoning, structured output, tools, vision/PDF, web search, implicit caching                                |                        $0.0035 |
| `google/gemini-3.8-flash`      |   1,000,000 / 65,535 |      $0.75 |       $3.75 | google, vertex                                 | `zdr: some`, `no_training: all` | Reasoning, structured output, tools, vision/PDF/video, web search, implicit caching                          |                        $0.0098 |
| `openai/gpt-6-luna`            |  1,050,000 / 128,000 |      $0.10 |       $0.50 | openai, azure, bedrock                         | `zdr: some`, `no_training: all` | Reasoning effort, structured output, tools, vision/PDF, caching, positioned for high-volume work             |                        $0.0013 |
| `openai/gpt-6.1-terra`         |  1,050,000 / 128,000 |      $1.00 |       $5.00 | openai, azure, bedrock                         | `zdr: some`, `no_training: all` | Reasoning effort, structured output, tools, vision/PDF, caching, positioned for visual reasoning and writing |                        $0.0130 |

Cost notes:

- The illustration uses 8,000 input tokens and 1,000 output tokens at base rates. Reasoning tokens,
  cached tokens, output length, retries, and provider surcharges change the actual charge.
- Claude Haiku 5.5 and GPT-6 Luna have tiered rates that increase above the catalog threshold
  (roughly 100k prompt tokens for Haiku and 272k for Luna). The reservation must use the applicable
  tier and the approved input cap, not the base rate alone.
- Anthropic and OpenAI models have cache-read/write rates that differ from ordinary input. Initial
  rollout should not enable explicit caching until its retention and cost behavior are reviewed.
- Gateway charges no token markup or platform fee at list price. Per-request ZDR has no additional
  charge; team-wide ZDR is `$0.10` per 1,000 billed requests. Both require a paid account or credits.
  The initial design uses per-request ZDR; if team-wide ZDR is later enabled, its fixed per-request
  fee must be included in the ledger. Regional hosting, custom reporting, and other add-ons are off
  by default.
- These are list prices, not a quote. Re-fetch the official catalog immediately before Phase B and
  again before any approved live evaluation.

### What is documented and what is not

Documented:

- Model IDs, context/output limits, provider slugs, modalities, pricing, capability tags, and
  `zdr`/`no_training` eligibility in the Gateway catalog.
- All six accept text input and produce text; all advertise structured output and vision/PDF input.
- All six advertise reasoning; Claude Haiku exposes adjustable effort and Claude's catalog entry does
  not support a temperature parameter, so policies must not send unsupported settings blindly.
- Gateway supports text, streaming, and structured output through AI SDK 7; the adapter can capture
  usage details (`inputTokens`, `outputTokens`, cache/reasoning details), finish reason, provider
  metadata, and a Gateway generation ID.
- Gateway's generation lookup returns cost, prompt/completion tokens, latency, and finish reason.

Not established:

- Relative educational quality, factual accuracy, citation faithfulness, pedagogical usefulness, or
  resistance to prompt injection for Dawai's actual tasks.
- Real production latency, time-to-first-token, throughput, rate limits, and availability for Dawai's
  eventual Vercel account and provider mix. Gateway rate limits are account- and upstream-dependent;
  Gemini limits are project- and model-dependent; Anthropic/OpenAI limits depend on usage tier.
- Whether every catalog provider for a model has the same ZDR terms for every tool/request type.
  ZDR is per model and provider and may exclude tools, caching, batch, or video.
- Whether a provider's model alias will remain stable. Record the resolved model/provider per
  operation and re-verify before changes.

### Comparative assessment and recommendation

**No default model is approved.** On the documented evidence:

- **Claude Haiku 5.5 is the leading candidate for a first evaluation.** It has the strongest
  documented privacy combination in the shortlist (`zdr: all`, `no_training: all`), a 1M context,
  128k output, structured output, explicit reasoning effort, and a low base price. It still needs
  empirical quality and latency testing.
- **Claude Sonnet 5.5 is a quality-escalation candidate.** It costs roughly 20× Haiku at the listed
  base rates. Use it only if evaluation shows a material quality gain for a specific operation.
- **GPT-6 Luna is a price-parity challenger.** Its headline rates match Haiku, and it has a slightly
  larger context, but its Gateway privacy metadata is `zdr: some`, and tiered pricing starts at a
  different threshold. It may be viable if an eligible ZDR provider is confirmed.
- **Gemini 3.1 Flash Lite and Gemini 3.8 Flash are not recommended for the first production
  evaluation** unless legal/product review resolves the under-18 restriction and confirms ZDR
  coverage for the exact provider and request type. They are also more expensive than Haiku at base
  rates.
- **GPT-6.1 Terra and Gemini 3.8 Flash** are candidates only if a quality requirement justifies
  materially higher cost. They should not be default choices for a portfolio MVP.

Recommended Phase D comparison set, subject to owner approval: Claude Haiku 5.5, Claude Sonnet 5.5,
and GPT-6 Luna. Add Gemini only after a written age/terms decision and a documented ZDR-eligible
route. Do not compare models by headline context size alone; cost, latency, and source-grounded
quality matter more for Dawai.

## Privacy and security

### Provider and Gateway data handling

These are summaries of official documentation checked on 1 December 2026, not legal advice. Terms
can change; legal review is required before production.

| Party             | Training and retention summary                                                                                                                                                                                                                                                                                                                                    | Implication for Dawai                                                                                                                                                      |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Vercel AI Gateway | Documents no prompt/response retention by Gateway; request metadata and routing attempts are recorded (routing attempts for 30 days). No training on prompts. ZDR and disallow-prompt-training are separate upstream controls. ZDR requires Pro/Enterprise or purchased credits; per-request ZDR is available on eligible paid teams.                             | Gateway is a subprocessor for metadata. Enabling ZDR does not cover provider-run tools such as web search or grounding.                                                    |
| Anthropic API     | Inputs/outputs deleted from Anthropic backend within 30 days by default; a zero-data-retention agreement is available. Commercial products are not trained on inputs/outputs by default. Gateway catalog marks both shortlisted Claude models `zdr: all`.                                                                                                         | Default retention is up to 30 days unless ZDR is actually enabled and eligible. Request-level ZDR must be verified.                                                        |
| OpenAI API        | API data is not used for training by default. Abuse-monitoring logs may contain prompts/responses and are retained up to 30 days by default. Zero Data Retention or Modified Abuse Monitoring requires approval. Gateway marks the shortlisted OpenAI models `zdr: some`.                                                                                         | Do not assume ZDR from the model tag. Enable request-level ZDR and confirm an eligible provider/credential; approval and endpoint limits apply.                            |
| Google Gemini API | Paid Gemini API logs prompts/responses for a limited period for abuse/quality and related purposes. The Gemini API Additional Terms require users to be 18+ and prohibit API clients directed to/likely accessed by under-18 users. Vertex has separate no-training and retention terms; ZDR requires specific customer action. Gateway marks Gemini `zdr: some`. | The under-18 restriction is a potential product blocker. Provider-run grounding/search has separate retention. Do not use Gemini in production until legal/product review. |

### Required production controls

- Set `zeroDataRetention: true` and `disallowPromptTraining: true` on every charged AI request. Do not
  rely on a team-wide setting alone; enforce both in the adapter and verify the response metadata.
- Use one approved provider via `only` for the initial rollout. Do not use provider web search,
  grounding, batch, file APIs, or provider-side tools. Those paths are outside the ZDR guarantee or
  have separate retention.
- Do not use BYOK in the initial rollout. Gateway's disallow-prompt-training filter is not enforced
  for BYOK requests, and BYOK budgets have separate semantics. If BYOK is later proposed, the owner
  must accept the provider agreements and a separate control design.
- Do not enable explicit or implicit prompt caching until retention, cache duration, and cost behavior
  are reviewed. ZDR does not automatically mean no provider cache.
- Do not enable regional hosting, custom reporting, Trace Drains, or provider tools without a privacy
  and cost review. Regional inference adds cost and changes the data path.
- Verify that the Gateway response reports `enabledZeroDataRetention: true` when required. Treat a
  `403` or `no_zdr_providers_available` response as a configuration failure, not a normal retry. If
  the response omits required ZDR or provider identity metadata, do not claim a compliant request;
  fail the operation and mark any potential charge uncertain.
- ZDR requires a paid Pro/Enterprise team or purchased Gateway credits. Free credits do not satisfy
  this requirement. With the approved initial paid-spend ceiling of `$0`, live evaluation is blocked
  until a compliant zero-cost route and charge protection are verified, or the owner approves an
  explicitly bounded paid route. Do not treat free credits as ZDR-eligible.
- Keep `AI_GATEWAY_API_KEY` server-only. Never put it in `NEXT_PUBLIC_*`, a client component, a log,
  a URL, a stack trace, or an error message. Prefer a project-scoped Gateway key with a small budget
  as defense-in-depth, not as the per-student control.
- Require a written privacy notice, subprocessor disclosure, and lawful basis for sending user source
  content to Gateway and the selected provider. Address copyright/third-party material and any
  educational-sector or minors' requirements.

### Logging and observability

Allowed metadata: operation ID, operation type/version, policy version, resolved model/provider,
status, finish reason, token counts, cost in integer micro-USD, latency, time-to-first-token,
retry/routing count, error class/code, Gateway generation ID for reconciliation (internal only), and
coarse aggregate counters.

Forbidden in logs and telemetry: prompt text, source text, generated text/objects, message arrays,
provider request/response bodies, headers, cookies, authorization values, signed URLs, Gateway keys,
Supabase keys, user email, filenames, and free-text error messages that may echo content. AI SDK
request metadata must not include messages/body (`requestMessages`/request body capture disabled).
Do not enable content-bearing tracing by default.

Use a sentinel-string test in Phase B: submit a marker through fake and adapter test paths and assert
that it never appears in captured logs, thrown errors, or serialized metadata. Map errors to stable
application codes. Raw provider errors stay in a redacted internal cause only when the cause itself is
known not to contain content; otherwise discard the body. User-facing messages are generic and
actionable.

Production monitoring must include spend/usage by operation type (not user content), budget
rejections, 429s, provider failures, uncertain charges, reconciliation age, p95 latency, and a
zero-content logging check. Gateway spend alerts are supplemental; Dawai's ledger is authoritative for
per-student limits.

### Prompt injection and output safety

- Keep system/developer instructions separate from source data. A marker or JSON field is not a
  security boundary by itself; the model may still follow injected text.
- Provide no tools, no browser, no credentials, and no privileged side effects to the model. This is
  the primary containment.
- Validate structured output and enforce lengths/enums. Do not trust model-supplied IDs, URLs, or
  authorization claims. Resolve citations against known source segments later; do not invent
  citation provenance.
- Render output as plain text or sanitized Markdown. Do not use `dangerouslySetInnerHTML` or execute
  generated code.
- Add prompt-injection cases to unit/adversarial tests and Phase D. Evaluate whether the model follows
  the instruction boundary, leaks system instructions, invents facts, or produces unsafe content.
- Provider safety filters are not a product moderation policy. The owner must decide whether further
  moderation/reporting is required for a public MVP.

### Account deletion and retention

The AI usage ledger is personal data because it maps a user ID to requests, timestamps, and spend.
Task 005 must not make account deletion impossible:

- Block new AI operations once deletion starts; settle or mark open operations.
- Provider copies follow provider retention/ZDR terms; Dawai cannot delete them directly unless the
  provider offers a deletion API.
- Dawai prompt/source content is not stored by Task 005. If generated content is stored later, it must
  be included in account deletion and pack/source cascades.
- Decide, with legal input, whether to delete or pseudonymize the ledger immediately, retain
  de-identified financial/abuse records for a fixed period, or retain minimum records under a legal
  obligation. No retention period is approved in this document.
- Idempotency fingerprints are keyed HMAC values, not plaintext prompts or content hashes. Record a
  fingerprint-key version so a future deletion/de-identification path can remove the mapping without
  breaking aggregate totals. A deleted actor's idempotency keys must not become reusable.
- Never retain a generation ID mapped to a deleted user longer than the approved policy allows.
- The current application has no account-deletion flow. A production account-deletion path that
  drains AI, Storage, and database state is a public-MVP gate, not a Task 005 implementation claim.

## Usage governance

### Invariants

1. **No provider request without a committed reservation.** A reservation is created in Postgres
   before the adapter sends bytes to Gateway.
2. **Reserve the approved worst case, not the optimistic estimate.** Use the policy's maximum input
   and output token caps and the pinned price tier. Reject a prompt above the cap before calling.
3. **Check every applicable scope atomically.** Per-user daily, per-user monthly, global daily, global
   monthly, per-user in-flight, global in-flight, and operation-count limits are checked in one
   transaction.
4. **Settle actual usage and cost.** Release unused reservation only after the operation is definitively
   complete. Record the actual token breakdown and cost source.
5. **Never release an ambiguous charge.** If the provider may have processed the request, keep the
   reservation and mark the operation uncertain until reconciliation or an approved write-off.
6. **Use database time and UTC periods.** Daily/monthly windows are UTC calendar windows, matching
   Gateway budget resets. No application-clock arithmetic.
7. **No client writes.** All governance tables are service-only. Authenticated users may read a safe
   summary through a narrowly scoped RPC.
8. **Fail closed.** Missing key, missing price, missing limit configuration, unavailable ledger, or
   unknown policy means no provider call.
9. **Idempotency is scoped to the actor.** A repeated key cannot create a second operation or bypass
   a limit. It also cannot be used for authorization.
10. **Price and model history is immutable.** A later price or model change creates a new version; it
    does not rewrite an earlier operation's cost.

### Proposed data model

Names are provisional; Phase C will produce reviewed SQL and pgTAP tests.

| Object                 | Purpose and key fields                                                                                                                                                                                                                                                                                                                     |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ai_usage_limits`      | Single service-only configuration row: per-user daily/monthly micro-USD, global daily/monthly micro-USD, per-user/global in-flight maxima, per-user/global operation-count windows, per-operation cost cap, input/output caps, lease seconds, reconciliation grace. Zero/disabled values fail closed. Change by migration, not ad hoc SQL. |
| `ai_price_versions`    | Immutable price snapshot header: version, `effective_from`, `effective_to`, source URL, `verified_at`, catalog snapshot date, currency. Exactly one active version at a time.                                                                                                                                                              |
| `ai_model_prices`      | Immutable rows per price version/model/provider/tier: Gateway model slug, provider slug, input/output/cache rates in integer micro-USD per million tokens, tier bounds, metadata. Pinned by operation at reservation.                                                                                                                      |
| `ai_operations`        | One logical AI attempt: server-generated operation ID, actor, idempotency key, request fingerprint, operation type/version, policy ID/version, pinned price version, model/provider, status, reserved/settled micro-USD, token details, Gateway generation ID, finish reason, error code, lease/start/completion/settlement timestamps.    |
| `ai_usage_counters`    | Atomic window counters: scope kind (`user_day`, `user_month`, `global_day`, `global_month`, `user_hour`, `global_hour`), scope ID, window start, reserved micro-USD, settled micro-USD, operation count. Locked in a deterministic order.                                                                                                  |
| `ai_inflight_counters` | Per-user and global in-flight counters, incremented at begin and decremented at terminal state/reaper. Alternatively, a locked count over active operation rows with a supported partial index.                                                                                                                                            |
| `ai_usage_events`      | Append-only audit ledger: operation ID, actor, event (`reserve`, `begin`, `settle`, `release`, `uncertain`, `reconcile`, `write_off`), deltas, reason code, safe metadata, timestamp. Never contains prompt/source/output content.                                                                                                         |

Monetary values use `bigint` micro-USD (`1_000_000` = $1). Do not use JavaScript floating point for
budgets or conversion. Gateway decimal cost strings are parsed into integer micros with explicit
rounding (ceiling for charges, exact reconciliation where possible). If the ledger cannot represent a
cost without floating-point loss, keep the provider's decimal cost in a bounded internal field and
record the integer settlement with a documented rounding rule.

### Price versioning and reservation amount

1. Resolve the model policy and its pinned price version before reservation.
2. Calculate a worst-case reservation from the policy's maximum input tokens, maximum output tokens,
   and the applicable price tier, including cache rates only if caching is enabled.
3. The reservation RPC validates the operation against the active price version and the per-operation
   cap; it does not trust a client-supplied or feature-supplied cost.
4. Persist the price version, model, provider, and reservation amount on the operation.
5. At settlement, prefer Gateway `getGenerationInfo()` cost when it is available and consistent with
   the pinned model/provider. Otherwise compute from actual usage at the pinned price. Record which
   source was used and any variance.
6. If actual cost exceeds the reservation because of a price change, provider surcharge, token
   undercount, or gateway variance, record the overage honestly, settle the higher amount, block
   further operations if a limit is exceeded, and flag the operation for review. Do not silently
   discard the difference.
7. A price or tier change requires a new reviewed price version. Never edit a historical row.

### Lifecycle and state machine

```text
reserved ──begin──► running ──settle──► settled
   │                    │
   │                    ├──timeout/abort/unknown──► uncertain ──reconcile──► settled
   │                    │                               └──write-off (approved)──► written_off
   │                    └──definitive pre-call failure──► released
   └──lease without begin / definitive rejection────────► released
```

| State         | Meaning                                                             | Budget effect                                | Terminal? |
| ------------- | ------------------------------------------------------------------- | -------------------------------------------- | --------- |
| `reserved`    | Reservation committed; no provider request yet.                     | Reservation counted; no settlement yet.      | No        |
| `running`     | Provider call may be in progress.                                   | Reservation counted; in-flight counted.      | No        |
| `settled`     | Actual usage/cost recorded.                                         | Reservation released; actual cost settled.   | Yes       |
| `released`    | Proven no provider generation (e.g. pre-call rejection).            | Reservation released; no cost.               | Yes       |
| `cancelled`   | User cancelled before a provider call or with definitive no-charge. | Same as released.                            | Yes       |
| `uncertain`   | Provider may have processed; usage/cost not final.                  | Reservation remains counted; in-flight ends. | No        |
| `written_off` | Approved resolution of an unreconcilable amount.                    | Reservation released by explicit approval.   | Yes       |

Every transition is an idempotent RPC with an actor check, operation token/lease where applicable, and
a unique event. Repeating a settle with the same values returns the existing result. Repeating with
different values is a conflict for manual reconciliation, not a silent overwrite.

### Atomic reservation and concurrency

- The reserve transaction locks the relevant global and user counter rows in a fixed order (for
  example global-day, global-month, user-day, user-month, then in-flight rows) or uses a documented
  namespaced advisory lock order. Avoid user-then-global elsewhere.
- Check `settled + reserved + requested <= limit` for every applicable user/global window. Check
  operation counts separately. Check in-flight counts before creating a running operation.
- Create the operation and its reserve event in the same transaction. A failure anywhere rolls back
  all counters and rows.
- Enforce a unique `(actor_id, idempotency_key)` constraint and a request fingerprint. A repeated key
  returns the existing operation if the fingerprint matches; a different fingerprint is a conflict.
- Enforce one active execution token per operation. A second `begin` for a running operation is
  rejected or returns the current state; it must not send a second provider request.
- Use a partial unique index or equivalent to guarantee one active processing attempt per operation.
  Do not rely on a read-then-write check in application code.
- Never allow counters to go negative. On a counter inconsistency, stop new operations, emit an alert,
  and reconcile; do not "repair" by deleting ledger events.

### Idempotency, stale recovery, and uncertain charges

**Idempotency.** The operation ID is server-generated. The idempotency key is opaque and scoped to the
actor. Store a keyed request fingerprint (not prompt text) to reject reuse with different input. A
duplicate never calls the provider. Because Task 005 does not persist generated content, a duplicate
after completion returns status/metadata, not the lost text; the user may explicitly start a new
operation with a new key. Do not pretend the content can be recovered unless it is stored under a
separate approved design.

**Stale operations.** A reservation lease covers the maximum provider call plus settlement. If a
`reserved` operation never begins, it can be released after lease expiry because no provider call was
made. If a `running` operation exceeds the lease, a bounded maintenance RPC marks it `uncertain` and
decrements in-flight; it does **not** release the reservation. A later reconciliation uses the
generation ID if present. A background scheduled worker is not part of Phase C; the RPC must be safe
for a future worker and for explicit maintenance.

**Uncertain charges.** Ambiguous timeout, abort after send, stream interruption, missing usage, or
settlement failure after generation leaves the reservation counted. Reconciliation:

1. If a Gateway generation ID exists, query the generation record for final cost, token usage,
   latency, finish reason, and provider.
2. If the gateway confirms a charge, settle it.
3. If the gateway definitively confirms no generation and no charge, release it.
4. If evidence is unavailable, keep the reservation through the approved grace period and show a
   reconciliation state. Do not automatically write it off. Write-off requires owner/legal approval
   and an audit event.
5. If the user is blocked by an uncertain charge, provide a safe support path; do not disclose another
   user's data or raw provider payloads.

### Database, RLS, and RPC boundary

- Enable RLS on every AI table. `anon` gets no privileges or policies. `authenticated` gets no direct
  insert/update/delete grants on the ledger, counters, price, or limits tables.
- Grant execute only to `service_role` for mutation RPCs. Revoke from `public`, `anon`, and
  `authenticated`. Use `security definer` with a pinned empty/`pg_catalog` search path and
  ownership-checked functions.
- The server-only adapter accepts the verified actor ID from the Server Action after `requireUser()`.
  Never accept an actor ID, state transition, token, price, model, or cost from the browser. The
  service-role key is never exported to a component, route response, or log.
- Proposed service-only RPCs:

  | RPC                          | Responsibility                                                                                                                                                                                            |
  | ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `ai_reserve_operation`       | Validate actor, idempotency, fingerprint, policy, and pinned price; compute the reservation; check all budgets/concurrency limits; create the operation and reserve event; return ID and execution token. |
  | `ai_begin_operation`         | Claim the one active attempt, increment in-flight, and set the lease.                                                                                                                                     |
  | `ai_settle_operation`        | Idempotently finalize actual usage/cost, adjust counters, and record the event.                                                                                                                           |
  | `ai_mark_uncertain`          | Retain the reservation, end in-flight, and start reconciliation.                                                                                                                                          |
  | `ai_release_operation`       | Release only for proven no-generation outcomes.                                                                                                                                                           |
  | `ai_reconcile_operation`     | Apply service/admin reconciliation with final usage/cost evidence and an audit event.                                                                                                                     |
  | `ai_expire_stale_operations` | Bounded maintenance: uncertain for running operations; release only never-begun reservations.                                                                                                             |
  | Owner usage summary RPC/view | Return remaining daily/monthly budget, operation counts, and recent status only. No provider payloads, generation IDs, raw errors, or other users.                                                        |

- User budget changes and price changes are reviewed migrations. Do not add a second application-side
  copy of limits. Do not widen grants to fix a denial.

### Failure semantics

| Condition                                      | User-facing category             | Provider call? | Reservation/cost handling                                          |
| ---------------------------------------------- | -------------------------------- | -------------- | ------------------------------------------------------------------ |
| Missing/invalid Gateway key or config          | AI unavailable                   | No             | No reservation; log safe code only.                                |
| AI tables/RPC unavailable                      | AI unavailable                   | No             | Fail closed; do not call.                                          |
| User/global budget or operation limit exceeded | Usage limit reached              | No             | No reservation; show remaining/retry guidance.                     |
| Gateway `402` budget exhausted                 | Temporarily unavailable/limit    | Attempted      | No generation expected; release if definitive; map scope safely.   |
| Gateway `403` ZDR/payment ineligible           | AI unavailable                   | Attempted      | Release only if definitive; alert configuration owner.             |
| Rate limit `429`                               | Busy; try later                  | Attempted      | No charge expected; release/retry policy must be explicit.         |
| Invalid prompt/policy (`400`/`422`)            | AI unavailable                   | Attempted      | Release if definitive; fix code/config; never expose raw body.     |
| Timeout / total deadline                       | Request timed out                | Maybe          | Mark uncertain; hold reservation; reconcile generation.            |
| Abort before provider call                     | Cancelled                        | No             | Release.                                                           |
| Abort after partial output                     | Cancelled with partial result    | Yes            | Settle actual/estimated usage; do not claim free.                  |
| Stream interruption after first chunk          | Interrupted                      | Yes            | Capture generation ID; uncertain/settle from generation record.    |
| Structured output invalid/unparseable          | Could not produce a valid result | Yes            | Charge actual; no automatic repair by default.                     |
| Content filter/safety block                    | Content unavailable              | Yes            | Charge if provider billed; safe message; no raw payload.           |
| Settlement RPC fails after generation          | Result available, usage pending  | Yes            | Keep reservation; retry settlement; do not treat as free.          |
| Price/actual cost exceeds reservation          | Completed with reconciliation    | Yes            | Settle actual; flag overage; block further use if limit exceeded.  |
| Unknown error                                  | AI unavailable                   | Maybe          | Mark uncertain if a request may have been sent; otherwise release. |

## Phase A amendments A–G

The owner approved the architecture subject to these mandatory amendments. Phase B implements the
parts that do not require durable storage or live execution. Phase C/D must satisfy the rest.

### Amendment A — Execution and budget gates

- Live-provider execution is disabled by default. Enablement is a separate explicit configuration
  flag and is independent of quota or monetary configuration.
- Missing, empty, malformed, or contradictory configuration fails closed. Live execution also
  requires a non-empty server-only Gateway key, an explicit zero-dollar paid-spend ceiling, and
  separately verified free-credit privacy eligibility plus a charge-protection mechanism. The
  approved initial ceiling is `$0`; no automatic purchase, top-up, or free-to-paid transition exists.
- A production environment must never select the fake provider as a fallback or default. Fake
  construction is test/development-only and requires explicit opt-in.
- Production live invocation is impossible until Phase C durable governance is implemented and
  separately enabled. Phase B exposes no default live model policy, no default governor, and no
  production wiring.
- Phase D must stop if a compliant zero-cost live-evaluation route cannot be verified. It must not
  weaken ZDR/no-training or create an unauthorized billable charge to proceed.

### Amendment B — Atomic reservation and execution fencing

- Reservation creation and the transition to `running` must be atomic, or use a correctly scoped
  concurrency claim followed by a recheck inside the same trusted boundary. Application read-then-write
  logic is not sufficient.
- Counter rows are locked in a deterministic order. The implementation may use ordered row locks or a
  documented namespaced advisory-lock order, but every reservation/settlement path must use the same
  order to avoid deadlocks.
- A `begin` transition issues an execution token. The token is fenced: it is bound to one operation,
  one attempt, and one lease. A superseded, expired, mismatched, or reused token cannot authorize a
  provider request.
- A second `begin` for a running operation is rejected or returns an in-progress state without issuing
  a new provider-capable token. Duplicate idempotent requests must not send a second request.
- Crash cases are explicit: (1) before reservation commit, no provider call and no charge; (2) after
  reservation but before begin, release after lease only if no provider call was possible; (3) after
  begin but before transmission, mark uncertain unless the adapter can prove no bytes were sent;
  (4) during transmission or metadata capture, mark uncertain and retain the reservation; (5) after
  output but before settlement, keep the reservation and reconcile/settle later.
- The system claims at-most-one active execution attempt, not exactly-once external execution. Gateway
  or provider internal retries and ambiguous transmission are not represented as exactly-once.

### Amendment C — Accounting across boundaries and uncertainty

- Reservations and quota windows may cross UTC day/month boundaries. Settlement must apply to the
  period(s) pinned at reservation, including late settlement, not to the settlement-time period.
- A reservation created in one period and settled after a reset remains attributable to the original
  period. Unknown liabilities created before a reset are not discarded by the reset.
- Actual cost may exceed the reservation because of provider surcharges, tier changes, reasoning
  tokens, cache-read/write pricing, token undercount, or Gateway variance. Settlement records the
  overage honestly and blocks further use when a limit is exceeded. Do not claim external spend can
  never exceed reservations.
- Token estimation is conservative and includes system/safety messages, feature messages, and the
  structured-output schema. A provider-reported usage value is authoritative for settlement; an
  absent or incomplete value is never treated as zero.
- Reasoning tokens, cache-read tokens, cache-write tokens, tiered pricing, and surcharges must be
  representable. Prices are integer micro-USD per million tokens with documented rounding.
- Settlement and reconciliation are idempotent with the same evidence; conflicting evidence is a
  conflict for manual review, not a silent overwrite. Reconciliation may be bounded/action-triggered
  in Task 005; a production worker is deferred.

### Amendment D — Privacy applies to every live request

- ZDR and no-training controls apply to every live request regardless of whether it consumes free
  credits or paid budget. Free-tier status does not lower the privacy requirement.
- The adapter must verify that the request is eligible for the required route before sending source
  content. Provider identity and required privacy metadata are checked after the response as
  supplementary evidence; they do not replace pre-request controls.
- Missing or unexpected provider identity, ZDR status, or routing evidence fails the operation. A
  timeout, abort, or stream interruption after transmission is uncertain, not compliant-by-default.
- Application-controlled caching is disabled initially. Provider implicit caching may still occur and
  must be documented; it is not equivalent to an application cache and must be reviewed before use.
- Streaming must not emit a success signal until final provider identity/privacy metadata and usage
  checks pass. Early chunks may be shown only under an explicit deferred UX; no content is treated as
  a completed, compliant result while metadata is unresolved.

### Amendment E — Deletion-compatible financial records

- Financial/usage records remain append-only for reconciliation, but account deletion and future
  de-identification must not be made impossible.
- Request idempotency uses a keyed HMAC fingerprint, not a plain hash of prompts. The key is
  server-only, and fingerprint key versions are recorded so keys can be rotated and mappings removed
  without corrupting totals.
- Fingerprints must not expose source content, prompt text, or secrets. Do not store prompt/source or
  generated content in the ledger.
- A future deletion path may delete or de-identify actor-linked records while retaining aggregate or
  statutory financial records. Do not invent a retention period; legal input is required. Deletion
  must not corrupt totals or allow a deleted actor's reservations to be reused.

### Amendment F — Central governance authority

- Features cannot invoke Gateway or a vendor SDK directly. Only the server-only adapter under
  `src/server/ai/providers` may import `ai`.
- Operation definitions, model policies, provider routing, safety envelopes, limits, and prices are
  trusted server configuration. Feature input may not override model, provider, cost, policy, actor,
  privacy, or tool settings.
- Actor identity is server-authoritative and must come from `requireUser()` in a Server Action or an
  equivalent verified server context. Browser-supplied actor IDs, tokens, model names, or costs are
  never trusted.
- Production live invocation is impossible until Phase C governance is implemented and enabled. Phase
  B supplies contracts and test doubles only; it must not implement a bypass or a fake durable store.

### Amendment G — Deadlines, cancellation, and stream lifecycle

- Every operation has one overall deadline covering reservation, provider call, stream consumption,
  metadata capture, validation, and settlement. The earlier of the operation deadline, request/function
  deadline, provider timeout, and governance lease applies.
- The streaming consumer must handle disconnect or abandonment explicitly. Abandonment cancels the
  upstream request, releases resources, and does not leave an unhandled rejection or an open provider
  stream.
- Cancellation is not successful completion. A cancelled stream may settle actual/estimated usage, but
  its result status is `cancelled`; a partially generated lesson is not reported as complete.
- Completion requires the stream to finish, final usage and provider/privacy metadata to be captured,
  output bounds and schema validation to pass, and settlement/uncertainty handling to finish.
- If metadata or settlement is unresolved, the operation is failed/uncertain, not completed. The
  service owns settlement responsibility for every started execution path, including errors and early
  consumer exit.

## Controlled live evaluation

Live calls are **not authorized by Phase A**. Phase D requires a separate explicit approval, an
approved key/provider configuration, and a hard spend cap.

### Objectives

- Compare shortlisted models on Dawai-relevant source-grounded explanation, structured output, and
  (if approved) streaming.
- Measure factual accuracy, citation/source faithfulness, pedagogical clarity, schema validity,
  prompt-injection resistance, latency, token usage, failure rate, and actual cost.
- Validate that the Gateway route honors ZDR/training controls and that Gateway cost metadata
  reconciles with the Dawai ledger.
- Produce a recommendation, not an automatic model change.

### Evaluation design

- Use synthetic or public-domain fixtures. Do not use real user data or private study packs.
- Cover PDF, DOCX, TXT, and HTML-derived excerpts so parser/source variability is represented.
- Define 3-5 operations, including text explanation, a bounded summary, structured output (for
  example a quiz draft), and an injection/adversarial case. Do not evaluate product features that
  are not approved.
- Run each operation across the approved shortlist with a fixed prompt version, token caps, and
  timeout. No automatic retries. Record model/provider, Gateway generation ID, tokens, cost, finish
  reason, latency, and error category; do not retain source or output content in logs.
- Blind the model labels for human scoring. At least one reviewer; two if budget allows.
- Use a rubric covering factual correctness, source faithfulness, completeness, clarity, pedagogical
  value, schema compliance, citation support, safety, and instruction-boundary behavior.
- Include a "cannot verify" / refusal case and a long-context case within the operation cap. Do not
  silently truncate content.

### Metrics and gates

- Critical factual errors per task; unsupported claims; citation faithfulness (when citations exist).
- Human preference/quality score and inter-rater agreement if two reviewers.
- Structured-output validity rate and schema-repair rate (expect zero repair in the default policy).
- Prompt-injection failure rate (following injected instructions, leaking system prompt, inventing
  provenance).
- p50/p95 latency and time-to-first-token for streaming; timeout/abort rate.
- Input/output/reasoning tokens and actual cost per successful task; percentage of requests above
  reservation or with overage.
- Provider/Gateway error rate, 429s, and uncertain-charge count.
- ZDR response metadata present and approved provider used; zero content in logs (sentinel check).
- A cost/quality recommendation. Numeric thresholds must be approved before the run; do not declare a
  model "good enough" from impressions.

### Stop conditions

Stop immediately if a request uses an unapproved provider, ZDR is not enabled, the spend cap is near,
a real user's content appears in a fixture, a prompt/source appears in logs, or the ledger cannot
reconcile cost. Report the failure; do not continue with a workaround that weakens a control.

## Implementation phases and acceptance criteria

### Phase A — Specification (this document)

- [x] Specification reviewed and accepted by the owner, subject to amendments A–G.
- [x] Blocking owner/legal decisions identified and separated from technical defaults.
- [x] `README.md` and `AGENTS.md` report Task 004 as merged and Task 005 Phase A under review.
- [x] Documentation formatting passes. No migration, hosted change, credential, or live AI call was
      made for Phase A.

### Phase B — Provider infrastructure (accepted locally, under review closed)

- [x] Install and lock the approved AI SDK version and only required packages; re-check catalog,
      SDK compatibility, license, and advisories first.
- [x] Extend the neutral contracts and add the server-only Gateway adapter and deterministic fake.
- [x] Feature code has no `ai`, `@ai-sdk/*`, or provider SDK imports; ESLint and a source-boundary
      test enforce the rule.
- [x] Text, streaming, and Zod-validated structured output work against the fake; streaming
      completion, cancellation, and early consumer exit are tested.
- [x] The adapter enforces one provider, ZDR/training filters, no tools/web search, no provider
      fallback, `maxRetries: 0`, no stream retries, a bounded output, and a total timeout/abort.
- [x] Usage, finish reason, resolved provider/model, and Gateway generation ID are captured for the
      governor; no content or raw request/response body is logged.
- [x] Errors map to stable application codes; raw provider messages and response bodies are not
      exposed.
- [x] Fake mode cannot be selected in production by an environment fallback. It is explicit and
      test/development-only.
- [x] Unit/integration tests, `format:check`, lint, typecheck, and build pass locally.
- [ ] Durable reservation/begin/settle/release behavior is not implemented; Phase B supplies the
      contract and a test double only.
- [x] No live request, real credential, model selection, or production governance was performed (constraint satisfied).

Implementation notes:

- Dependency: `ai@7.0.186` exact, Apache-2.0, Node `>=22`; it brings `@ai-sdk/gateway@4.0.159`,
  `@ai-sdk/provider@4.0.39`, and `@ai-sdk/provider-utils@5.0.86`. `npm audit --omit=dev` reported no
  production vulnerabilities at install time.
- The adapter is tested only with a mocked AI SDK transport and synthetic policies. It has never
  reached Gateway or a provider.
- The service requires an injected governance implementation, a trusted model-policy registry, a
  server-only fingerprint secret, and a server-only actor ID. No production wiring is provided.

### Phase C — Durable usage governance

Status: **accepted locally** (disposable local Postgres 17 verification). Hosted Supabase migration
application/RLS verification is not done; live-provider execution remains hard-blocked.

- [x] Reviewed migration adds limits, immutable price versions, operations, counters, in-flight state,
      and the append-only event ledger; no hosted change is made without separate approval.
- [x] RLS is enabled; anonymous/authenticated callers have no direct ledger, counter, price, or limits
      writes; mutation RPCs execute only for `service_role`; owner summary is minimal and safe.
      (Local pgTAP evidence; hosted RLS not verified.)
- [x] Concurrency tests prove atomic reservation, no negative counter, no over-budget provider call,
      global ceiling enforcement, and correct lock ordering. (Local disposable Postgres evidence;
      finite deadlock regression 200/200, zero deadlocks.)
- [x] Idempotency prevents duplicate operations under retries/concurrency; a reused key with a different
      request fingerprint is rejected.
- [x] Stale/reconciliation tests cover reserved expiry, running lease expiry, uncertain hold, Gateway
      generation reconciliation, settlement failure, and overage.
- [x] Price versioning is immutable and pinned; no historical row is edited; a price update requires a
      reviewed change.
- [x] The service reserves before provider invocation, settles after generation, and fails closed on
      ledger/key/config/price errors. (Local fake-provider/durable-governor integration evidence.)
- [x] pgTAP tests cover cross-user reads/mutations, anonymous denial, ownership, service-role-only RPCs,
      counter arithmetic, and cleanup. Mocked tests are not presented as RLS proof.
- [x] No production background worker is claimed. Any maintenance RPC is bounded and safe for later
      scheduling.

#### Phase C financial regression closure (local, 2026-12-06)

All six outstanding financial requirements have explicit pgTAP regressions in
`supabase/tests/ai_governance.test.sql` (validated fresh + populated-upgrade). Synthetic pricing and
deterministic local fixtures only; assertions check persisted DB state.

| Financial requirement                                                                                    | Regression (pgTAP)                                                                                                                                                                                                              | Implementation correction                                                                                                                                                                                                                               | Actual result             |
| -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1. Understated caller-supplied reservation costs cannot influence DB-computed reservation amount         | `req1: reserve succeeds...`, `req1: reserved_cost_micros equals DB formula...`, `req1: stored reservation uses pinned price snapshot fields...`, `req1: ai_operations has no caller-supplied/estimated reservation cost column` | None required (RPC has no caller cost arg; cost computed from pinned price + max tokens).                                                                                                                                                               | Pass (fresh + populated). |
| 2. Outstanding uncertain liabilities remain enforceable across UTC daily rollover                        | `req2: new reservation is blocked across UTC daily rollover...`, prior-day uncertain row remains uncertain, prior-day reserved counter intact, no operation row created                                                         | `dawai_ai_reserve_operation` now counts outstanding reserved/running/uncertain liabilities across all accounting periods (source-of-truth operations) before admitting a new reservation, so rollover cannot erase enforcement.                         | Pass (fresh + populated). |
| 3. Outstanding uncertain liabilities remain enforceable across UTC monthly rollover                      | `req3: new reservation is blocked across UTC monthly rollover...`, prior-month uncertain row remains uncertain, prior-month reserved counter intact, no operation row created                                                   | Same reserve-admission fix as req2 (cross-period outstanding-liability sum).                                                                                                                                                                            | Pass (fresh + populated). |
| 4. Admission blocking when outstanding uncertain liabilities exhaust applicable financial limits         | `req4: admission is blocked...`, no new operation row, outstanding uncertain remains held, reserved counter unchanged                                                                                                           | Same reserve-admission fix; admission checks current-period settled + all-period outstanding reserved + requested cost against limits.                                                                                                                  | Pass (fresh + populated). |
| 5. Admission blocking when recorded actual-cost overages require further execution to be blocked         | Existing overage-recording case plus `req5: subject with recorded actual-cost overage is blocked...`, no operation row, overage remains persisted/flagged                                                                       | `dawai_ai_reserve_operation` blocks subjects with any settled `overage_cost_micros > 0` (recorded actual-cost overage requiring review) before further execution. Existing overage test moved to subject C to preserve unrelated subject-A/B test flow. | Pass (fresh + populated). |
| 6. Arithmetic overflow rejection without partial operation creation/counter corruption/unsafe settlement | `req6: arithmetic overflow is rejected (numeric_out_of_range)`, no partial operation row, no usage counters, no in-flight counter row                                                                                           | None required for overflow handling (Postgres bigint arithmetic throws SQLSTATE 22003; function transaction rolls back). Regression proves no partial state.                                                                                            | Pass (fresh + populated). |

Verification (local, actual): `npm run check` exit 0 (54 files passed / 1 skipped; 619 tests passed / 10 skipped). `npm run build` exit 0. `npm audit --omit=dev` exit 0. `bash scripts/run-pgtap-suites.sh fresh` exit 0 (learning 41/41, ingestion 97/97, ai_governance 136/136). `bash scripts/run-pgtap-suites.sh populated` exit 0 (41/41, 97/97, 136/136). `scripts/validate-tap-fixtures.sh` previously passed in this Phase C closure cycle. `bash scripts/ai-governance-integration.sh` exit 0 (10/10). `node scripts/ai-governance-deadlock-regression.mjs` exit 0 (settle_vs_reconcile 100/100, maintenance_vs_begin 100/100, deadlocks 0). `git diff --check` exit 0. Secret-pattern grep over touched files/diff: no matches.

Limitations: local disposable Postgres 17 harness only (not hosted Supabase/PostgREST). Deadlock evidence is finite (200 iterations) and scenario-specific, not universal proof. No hosted migration applied, no production durable-governor wiring/composition-root proof, no live provider credentials/calls, and live-provider execution remains hard-blocked in `AiInvocationService`.

### Phase D — Controlled live verification and evaluation

- [ ] Separate written approval, approved provider/key, and a hard spend cap exist before any live call.
- [ ] Official catalog and prices are re-checked; model/provider selections are still available and
      eligible.
- [ ] ZDR/training metadata is verified on every evaluated request; the approved provider is used; no
      unapproved tools/grounding are invoked.
- [ ] The evaluation report includes quality rubric results, schema validity, injection results,
      latency, token usage, actual cost, overages, failures, and uncertain charges.
- [ ] Ledger cost reconciles with Gateway generation cost within the documented rounding rule.
- [ ] Logs and error paths contain zero source/prompt/output/secret sentinel content.
- [ ] An owner decision records the selected default model, fallback policy, monetary limits, quota
      scope, and streaming decision. No recommendation is treated as approval.
- [ ] Rollback/disable instructions are documented and tested; AI can be switched off without breaking
      auth, study packs, or ingestion.
- [ ] Public-MVP gates are updated honestly, including account deletion and privacy disclosures.

## Risks

- **Approved operation but no approved model.** The first capability is approved; model choice is
  deferred. A technically correct adapter can still choose the wrong model or prompt. Do not encode a
  production default or begin live calls without Phase D approval.
- **Model and price volatility.** IDs, aliases, prices, context limits, and providers can change. Pin
  a reviewed policy and snapshot; re-verify before every live phase.
- **Hidden retry multiplication.** Gateway provider failover and SDK retries can increase cost and
  confuse attribution. The single-attempt, one-provider policy is intentional.
- **Soft Gateway budgets.** Gateway budgets can overshoot at the boundary and do not map to students.
  Dawai's ledger must be authoritative.
- **Uncertain charges.** Timeouts and aborts may be billed. Holding reservations is deliberately
  conservative and can temporarily block a student. The write-off policy needs an owner.
- **Provider privacy claims.** ZDR tags are self-reported eligibility, can exclude tools/caching, and
  require account eligibility. ZDR requires a paid team or purchased credits; free credits do not
  qualify. Legal and eligibility verification is required.
- **Under-18 and educational-sector terms.** The initial launch is adult-only, but the long-term
  all-age audience still requires a separate minors review. Gemini remains excluded until its terms
  and a ZDR-eligible route are resolved.
- **Prompt injection.** Source documents are untrusted. Tool-free invocation limits impact but does
  not guarantee truthful or instruction-safe output.
- **Long sources and cost.** Big context windows do not make full-document prompts cheap or safe.
  Bound inputs and reject over-limit content rather than silently truncating.
- **No production worker.** Uncertain/stale reconciliation is action-triggered in Task 005. A public
  deployment needs scheduling and alerting.
- **Vendor lock-in.** The neutral contract reduces it, but Gateway-specific routing and metadata must
  stay inside the adapter. A future direct-provider adapter must be possible without feature changes.
- **Operations and legal ownership.** No one currently owns price updates, spend alerts, uncertain
  charges, incident response, or account deletion for AI data. Assign these before Phase D.

## Owner decisions

| #   | Decision                                                                                          | Status / approved direction                                                                                                                                  |
| --- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | First user-visible AI capability, input limits, and quality bar                                   | **Approved:** source-grounded lesson generation; accuracy, source faithfulness, clarity, pedagogy. Inputs bounded by policy; retrieval deferred to Task 006. |
| 2   | Audience age and provider terms; whether Gemini can be used                                       | **Approved:** all-age long-term audience, adult-only initial launch; minors require separate review. Gemini excluded until terms/ZDR route resolved.         |
| 3   | Default model, approved provider, and fallback policy                                             | **Deferred to Phase D.** No production default. No fallback or model selection authorized.                                                                   |
| 4   | Per-student daily/monthly budgets and global daily/monthly ceilings                               | **Deferred to Phase C owner approval.** Initial paid AI spend ceiling is `$0`; freemium entitlements are configurable, without subscriptions/payments.       |
| 5   | Quota scope, UTC reset acceptance, operation-count policy, and exhaustion UX                      | **Technical default:** UTC database-time windows. Entitlement/quota UX remains deferred.                                                                     |
| 6   | Whether streaming is shipped, and cancellation/partial-output behavior                            | **Technical default:** streaming infrastructure required; streaming UX deferred. Cancelled output is not success.                                            |
| 7   | Prompt ownership and review/versioning process                                                    | **Approved:** feature-owned, server-only, version-controlled prompts; central safety/model policy.                                                           |
| 8   | ZDR, no-training, caching, regional inference, and provider DPA acceptance                        | **Approved baseline:** ZDR + no training for every live request, including free tier; no tools/caching/region initially. Legal review required.              |
| 9   | Account-deletion treatment of usage ledger and generated content                                  | **Unresolved legal requirement.** Keyed fingerprints and append-only reconciliation required; no invented retention period.                                  |
| 10  | Structured-output repair and retry policy                                                         | **Technical default:** no automatic repair/retry/fallback. Separate operation only with approval.                                                            |
| 11  | Moderation/reporting and harmful-output response                                                  | **Mandatory release requirement.** Tooling pending; not deferred.                                                                                            |
| 12  | Evaluation thresholds, shortlist, fixture set, and live spend cap                                 | **Deferred to Phase D.** No live calls before separate approval; `$0` paid ceiling now.                                                                      |
| 13  | Timeouts, concurrency, and non-monetary limits                                                    | **Technical defaults:** synthetic Phase B values; Phase C/D calibration and owner approval.                                                                  |
| 14  | Who owns price snapshots, model changes, spend alerts, uncertain-charge resolution, and incidents | **Unresolved operational requirement.** Assign before Phase D.                                                                                               |

## Estimated effort

| Phase | Remaining work                                                                                     | Estimate                                                                                               |
| ----- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| A     | Specification, status corrections, formatting review                                               | Complete                                                                                               |
| B     | Contracts, Gateway adapter, fake provider, config, errors, timeouts, tests                         | Complete locally; under review                                                                         |
| C     | Migrations, price/limits/ledger schema, RPCs, RLS/pgTAP, service integration, reconciliation paths | 7-10 engineering days                                                                                  |
| D     | Evaluation harness, controlled live run, human review, cost/quality report, decisions              | Blocked until compliant zero-cost route or approved paid exception; 3-5 engineering days after unblock |

Approximate total after Phase A: **14-21 engineering days**, plus owner/legal review, hosted-migration
approval, and any product UI work. This excludes retrieval/citations (Task 006), generated-content
persistence, TTS, account deletion, production scheduling, monitoring infrastructure, and a full
frontend AI experience. The estimate is not a commitment; Phase C database work is the largest
uncertainty.

## References

All URLs were checked on 1 December 2026 unless a section states an earlier catalog snapshot. Model
IDs, prices, and terms are volatile.

- Vercel AI Gateway model catalog: <https://vercel.com/ai-gateway/models>
- AI SDK npm package: <https://www.npmjs.com/package/ai>
- Vercel AI Gateway pricing: <https://vercel.com/docs/ai-gateway/pricing>
- Vercel AI Gateway budgets: <https://vercel.com/docs/ai-gateway/observability-and-spend/budgets>
- Vercel AI Gateway rate limits: <https://vercel.com/docs/ai-gateway/rate-limits>
- Vercel AI Gateway ZDR: <https://vercel.com/docs/ai-gateway/security-and-compliance/zdr>
- Vercel AI Gateway disallow prompt training:
  <https://vercel.com/docs/ai-gateway/security-and-compliance/disallow-prompt-training>
- Vercel AI Gateway provider timeouts:
  <https://vercel.com/docs/ai-gateway/models-and-providers/provider-timeouts>
- Vercel AI Gateway FAQ: <https://vercel.com/docs/ai-gateway/faq>
- Vercel AI SDK Gateway provider: <https://ai-sdk.dev/providers/ai-sdk-providers/ai-gateway>
- AI SDK `generateText`: <https://ai-sdk.dev/docs/reference/ai-sdk-core/generate-text>
- AI SDK `streamText`: <https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text>
- AI SDK structured data: <https://ai-sdk.dev/docs/ai-sdk-core/generating-structured-data>
- AI SDK error handling: <https://ai-sdk.dev/docs/ai-sdk-core/error-handling>
- AI SDK error classes: <https://ai-sdk.dev/docs/reference/ai-sdk-errors>
- Anthropic API retention: <https://privacy.anthropic.com/en/articles/7996866-how-long-do-you-store-my-organization-s-data>
- Anthropic training: <https://privacy.anthropic.com/en/articles/7996868-is-my-data-used-for-model-training>
- OpenAI data controls: <https://platform.openai.com/docs/guides/your-data>
- Google Gemini API terms: <https://ai.google.dev/gemini-api/terms>
- Google Cloud generative AI data governance:
  <https://cloud.google.com/vertex-ai/generative-ai/docs/data-governance>
