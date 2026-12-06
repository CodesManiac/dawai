#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-fresh}" # fresh|populated
PORT="${PGPORT:-55440}"
PG_BIN="${DAWAI_PG_BIN:-/Applications/Postgres.app/Contents/Versions/17/bin}"
PSQL="$PG_BIN/psql"
INITDB="$PG_BIN/initdb"
PGCTL="$PG_BIN/pg_ctl"
TMPD="${TMPDIR:-/tmp}/dawai-pgtap-${MODE}-$$"
DB_URL="postgresql://postgres@127.0.0.1:$PORT/postgres?host=$TMPD/run"
rm -rf "$TMPD/data" "$TMPD/run"; mkdir -p "$TMPD/run" "$TMPD/out"
"$INITDB" -D "$TMPD/data" -U postgres --no-locale --encoding=UTF8 >/tmp/pgtap-init.log 2>&1
"$PGCTL" -D "$TMPD/data" -l "$TMPD/postgres.log" -o "-p $PORT -h 127.0.0.1 -k $TMPD/run" start >/tmp/pgtap-start.log 2>&1
trap '"$PGCTL" -D "$TMPD/data" stop -m fast >/tmp/pgtap-stop.log 2>&1 || true' EXIT
sleep 1
"$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL' >/tmp/pgtap-setup.log 2>&1
create role anon noinherit; create role authenticated noinherit; create role service_role noinherit bypassrls;
create schema if not exists extensions; create schema if not exists auth; create schema if not exists storage;
create extension if not exists pgcrypto with schema extensions;
create table auth.users (id uuid primary key, instance_id uuid, aud text, role text, email text, encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now(), updated_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now(), updated_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
grant usage on schema public to anon, authenticated, service_role; grant usage on schema auth to anon, authenticated, service_role; grant usage on schema extensions to anon, authenticated, service_role; grant usage on schema storage to anon, authenticated, service_role;
alter table storage.objects enable row level security;
SQL
curl -sL --max-time 60 -o "$TMPD/pgtap.tar.gz" https://api.github.com/repos/theory/pgtap/tarball/v1.3.4 >/tmp/pgtap-dl.log 2>&1
mkdir -p "$TMPD/ex" && tar -xzf "$TMPD/pgtap.tar.gz" -C "$TMPD/ex"
P=$(find "$TMPD/ex" -name pgtap.sql.in | head -1)
sed -e "s,__OS__,darwin,g" -e "s,__VERSION__,1.3,g" "$P" > "$TMPD/pgtap.sql"
"$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$TMPD/pgtap.sql" >/tmp/pgtap-load.log 2>&1

if [ "$MODE" = "fresh" ]; then
  for f in "$ROOT"/supabase/migrations/*.sql; do "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" >/tmp/pgtap-mig.log 2>&1; done
elif [ "$MODE" = "populated" ]; then
  for f in "$ROOT"/supabase/migrations/2026110*.sql; do "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" >/tmp/pgtap-mig.log 2>&1; done
  "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL' >/tmp/pgtap-seed.log 2>&1
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','00000000-0000-0000-0000-000000000000','authenticated','authenticated','seed-a@example.test','',now(),'{}','{}',now(),now()),
       ('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','00000000-0000-0000-0000-000000000000','authenticated','authenticated','seed-b@example.test','',now(),'{}','{}',now(),now());
insert into public.courses (id, user_id, title, description) values ('10000000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','Course A','desc') on conflict do nothing;
insert into public.study_packs (id, user_id, course_id, title, description, status) values ('20000000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','10000000-0000-4000-8000-000000000001','Pack A','summary','active') on conflict do nothing;
insert into public.sources (id, user_id, study_pack_id, source_type, title, status, source_url, extracted_text, content_hash, word_count, content_version)
values ('30000000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','20000000-0000-4000-8000-000000000001','webpage','Page A','ready','https://example.com','hello world',repeat('a',64),2,1) on conflict do nothing;
SQL
  for f in "$ROOT"/supabase/migrations/20261202*.sql; do "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -f "$f" >/tmp/pgtap-mig2.log 2>&1; done
else
  echo "unknown mode $MODE" >&2; exit 2
fi

STATUS=0
for t in "$ROOT"/supabase/tests/learning_database.test.sql "$ROOT"/supabase/tests/ingestion_security.test.sql "$ROOT"/supabase/tests/ai_governance.test.sql; do
  name=$(basename "$t")
  sed "s/create extension if not exists pgtap with schema extensions;/-- pgtap preloaded/" "$t" > "$TMPD/$name"
  if "$PSQL" "$DB_URL" -v ON_ERROR_STOP=1 -At -q -f "$TMPD/$name" > "$TMPD/out/$name.out" 2>&1; then
    SQL_EXIT=0
  else
    SQL_EXIT=$?
  fi
  if node "$ROOT/scripts/validate-tap.mjs" "$TMPD/out/$name.out" > "$TMPD/out/$name.validate" 2>&1; then
    VAL_EXIT=0
  else
    VAL_EXIT=$?
  fi
  echo "SUITE=$name sql_exit=$SQL_EXIT tap_validate_exit=$VAL_EXIT $(cat "$TMPD/out/$name.validate")"
  if [ "$SQL_EXIT" -ne 0 ] || [ "$VAL_EXIT" -ne 0 ]; then STATUS=1; fi
done
exit $STATUS
