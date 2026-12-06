#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TMP="${TMPDIR:-/tmp}/dawai-ai-integration"
PORT="${DAWAI_AI_INTEGRATION_PGPORT:-55433}"
PG_BIN="${DAWAI_AI_INTEGRATION_PG_BIN:-/Applications/Postgres.app/Contents/Versions/17/bin}"
PSQL="$PG_BIN/psql"
INITDB="$PG_BIN/initdb"
PGCTL="$PG_BIN/pg_ctl"
PG_ISREADY="$PG_BIN/pg_isready"
DB_URL="postgresql://postgres@127.0.0.1:$PORT/postgres?host=$TMP/run"

rm -rf "$TMP/data" "$TMP/run"
mkdir -p "$TMP/run"
"$INITDB" -D "$TMP/data" -U postgres --no-locale --encoding=UTF8 >/tmp/dawai-ai-initdb.log 2>&1
"$PGCTL" -D "$TMP/data" -l "$TMP/postgres.log" -o "-p $PORT -h 127.0.0.1 -k $TMP/run" start >/tmp/dawai-ai-pg-start.log 2>&1
trap '"$PGCTL" -D "$TMP/data" stop -m fast >/tmp/dawai-ai-pg-stop.log 2>&1 || true' EXIT
sleep 1
"$PG_ISREADY" -h "$TMP/run" -p "$PORT" -U postgres

"$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
create role anon noinherit;
create role authenticated noinherit;
create role service_role noinherit bypassrls;
create schema if not exists extensions;
create schema if not exists auth;
create schema if not exists storage;
create extension if not exists pgcrypto with schema extensions;
create table auth.users (id uuid primary key, instance_id uuid, aud text, role text, email text, encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now(), updated_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now(), updated_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema auth to anon, authenticated, service_role;
grant usage on schema extensions to anon, authenticated, service_role;
grant usage on schema storage to anon, authenticated, service_role;
alter table storage.objects enable row level security;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','00000000-0000-0000-0000-000000000000','authenticated','authenticated','a@example.test','',now(),'{}','{}',now(),now());
SQL

for f in "$ROOT"/supabase/migrations/*.sql; do
  echo "==> $(basename "$f")"
  "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" >/tmp/dawai-ai-mig.log
done

# Enable synthetic limits/prices for integration test (local disposable DB only)
"$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
update public.ai_usage_limits
set enabled=true,
    global_daily_cost_limit_micros=100000,
    global_monthly_cost_limit_micros=500000,
    global_daily_operation_limit=100,
    global_monthly_operation_limit=1000,
    global_in_flight_limit=10,
    reservation_lease_seconds=900,
    execution_lease_seconds=300,
    uncertain_grace_seconds=3600,
    maintenance_batch_limit=50
where id=true;
insert into public.ai_accounting_subjects (id, actor_id)
values ('10000000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
on conflict do nothing;
insert into public.ai_entitlements (id,tier,enabled,daily_cost_limit_micros,monthly_cost_limit_micros,daily_operation_limit,monthly_operation_limit,in_flight_limit,per_operation_cost_limit_micros)
values ('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa','free_synthetic',true,100000,200000,100,1000,10,100000)
on conflict (id) do nothing;
insert into public.ai_subject_entitlements (subject_id, entitlement_id)
values ('10000000-0000-4000-8000-000000000001','11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
on conflict do nothing;
insert into public.ai_model_prices (id,provider_id,model_id,pricing_tier,price_version,input_micros_per_million_tokens,output_micros_per_million_tokens,cache_read_micros_per_million_tokens,cache_write_micros_per_million_tokens,reasoning_micros_per_million_tokens,effective_from)
values ('33333333-3333-4333-8333-333333333333','fake-provider','fake/model','standard','1.0.0',1000000,2000000,0,0,0,now()-interval '1 day')
on conflict (id) do nothing;
SQL

cd "$ROOT"
DAWAI_AI_INTEGRATION_DATABASE_URL="$DB_URL" DAWAI_AI_INTEGRATION_PSQL="$PSQL" npx vitest run src/server/ai/durable-governor.integration.test.ts
