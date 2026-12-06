-- Task 005 Phase C: RLS and least-privilege grants for AI usage governance.
--
-- All governance tables are service-only. There are deliberately no client
-- policies: mutation RPCs run as security definer and the owner summary is a
-- narrowly scoped read RPC that derives identity from auth.uid(). The
-- publishable/anon and authenticated roles cannot read or mutate counters,
-- prices, limits, operations, events, or reconciliation records directly.

alter table public.ai_usage_limits enable row level security;
alter table public.ai_accounting_subjects enable row level security;
alter table public.ai_entitlements enable row level security;
alter table public.ai_subject_entitlements enable row level security;
alter table public.ai_model_prices enable row level security;
alter table public.ai_operations enable row level security;
alter table public.ai_usage_counters enable row level security;
alter table public.ai_in_flight_counters enable row level security;
alter table public.ai_operation_events enable row level security;
alter table public.ai_reconciliation_cases enable row level security;

revoke all on table public.ai_usage_limits from public, anon, authenticated;
revoke all on table public.ai_accounting_subjects from public, anon, authenticated;
revoke all on table public.ai_entitlements from public, anon, authenticated;
revoke all on table public.ai_subject_entitlements from public, anon, authenticated;
revoke all on table public.ai_model_prices from public, anon, authenticated;
revoke all on table public.ai_operations from public, anon, authenticated;
revoke all on table public.ai_usage_counters from public, anon, authenticated;
revoke all on table public.ai_in_flight_counters from public, anon, authenticated;
revoke all on table public.ai_operation_events from public, anon, authenticated;
revoke all on table public.ai_reconciliation_cases from public, anon, authenticated;

comment on table public.ai_usage_limits is
  'Service-only AI limits. RLS enabled with no client policies and no client grants.';
comment on table public.ai_accounting_subjects is
  'Service-only accounting subjects. Actor associations are intentionally not exposed to clients.';
comment on table public.ai_entitlements is
  'Service-only entitlement definitions. No client grants or policies.';
comment on table public.ai_subject_entitlements is
  'Service-only entitlement assignments. No client grants or policies.';
comment on table public.ai_model_prices is
  'Service-only immutable price history. No client grants or policies.';
comment on table public.ai_operations is
  'Service-only operation ledger. No generation IDs, fingerprints, or execution tokens are client-readable.';
comment on table public.ai_usage_counters is
  'Service-only counters. No client grants or policies.';
comment on table public.ai_in_flight_counters is
  'Service-only concurrency counters. No client grants or policies.';
comment on table public.ai_operation_events is
  'Service-only append-only accounting events. No client grants or policies.';
comment on table public.ai_reconciliation_cases is
  'Service-only reconciliation records. No client grants or policies.';
