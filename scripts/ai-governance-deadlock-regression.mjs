#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const PG_BIN = process.env.DAWAI_PG_BIN || "/Applications/Postgres.app/Contents/Versions/17/bin";
const PSQL = path.join(PG_BIN, "psql");
const INITDB = path.join(PG_BIN, "initdb");
const PGCTL = path.join(PG_BIN, "pg_ctl");
const PORT = Number(process.env.DAWAI_DEADLOCK_PGPORT || 55443);
const TMPD = path.join(process.env.TMPDIR || "/tmp", `dawai-deadlock-${process.pid}`);
const RUN = path.join(TMPD, "run");
const DATA = path.join(TMPD, "data");
const DB_ARGS = [
  "-h",
  RUN,
  "-p",
  String(PORT),
  "-U",
  "postgres",
  "-d",
  "postgres",
  "-v",
  "ON_ERROR_STOP=1",
  "-At",
  "-q",
];
const ITERATIONS = Number(process.env.DAWAI_DEADLOCK_ITERATIONS || 100);

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts });
}
function psql(sql, opts = {}) {
  return sh(PSQL, [...DB_ARGS, "-c", sql], opts).trim();
}

async function psqlAsync(sql) {
  return await new Promise((resolve) => {
    const child = spawn(PSQL, [...DB_ARGS, "-c", sql], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => {
      stdout += String(d);
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
    });
    child.on("close", (code) =>
      resolve({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() }),
    );
  });
}

function setupDb() {
  fs.rmSync(TMPD, { recursive: true, force: true });
  fs.mkdirSync(RUN, { recursive: true });
  sh(INITDB, ["-D", DATA, "-U", "postgres", "--no-locale", "--encoding=UTF8"]);
  sh(PGCTL, [
    "-D",
    DATA,
    "-l",
    path.join(TMPD, "postgres.log"),
    "-o",
    `-p ${PORT} -h 127.0.0.1 -k ${RUN}`,
    "start",
  ]);
  for (let i = 0; i < 20; i++) {
    try {
      sh(PSQL, [...DB_ARGS, "-c", "select 1"]);
      return;
    } catch {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
    }
  }
  throw new Error("postgres did not start");
}

function teardownDb() {
  try {
    sh(PGCTL, ["-D", DATA, "stop", "-m", "fast"]);
  } catch {}
}

function migrateAndSeed() {
  const setupSql = `
create role anon noinherit; create role authenticated noinherit; create role service_role noinherit bypassrls;
create schema if not exists extensions; create schema if not exists auth; create schema if not exists storage;
create extension if not exists pgcrypto with schema extensions;
create table auth.users (id uuid primary key, instance_id uuid, aud text, role text, email text, encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now(), updated_at timestamptz default now());
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid; $$;
create table storage.buckets (id text primary key, name text not null, public boolean not null default false, file_size_limit bigint, allowed_mime_types text[], created_at timestamptz default now(), updated_at timestamptz default now());
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid, created_at timestamptz default now(), updated_at timestamptz default now());
grant usage on schema public to anon, authenticated, service_role; grant usage on schema auth to anon, authenticated, service_role; grant usage on schema extensions to anon, authenticated, service_role; grant usage on schema storage to anon, authenticated, service_role;
alter table storage.objects enable row level security;
insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','00000000-0000-0000-0000-000000000000','authenticated','authenticated','a@example.test','',now(),'{}','{}',now(),now());
`;
  psql(setupSql);
  const migrations = fs
    .readdirSync(path.join(ROOT, "supabase/migrations"))
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const m of migrations) {
    sh(PSQL, [...DB_ARGS, "-f", path.join(ROOT, "supabase/migrations", m)]);
  }
  psql(`
update public.ai_usage_limits set enabled=true, global_daily_cost_limit_micros=100000000, global_monthly_cost_limit_micros=500000000, global_daily_operation_limit=100000, global_monthly_operation_limit=1000000, global_in_flight_limit=1000, reservation_lease_seconds=900, execution_lease_seconds=300, uncertain_grace_seconds=3600, maintenance_batch_limit=50 where id=true;
insert into public.ai_accounting_subjects (id, actor_id) values ('10000000-0000-4000-8000-000000000001','aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa') on conflict do nothing;
insert into public.ai_entitlements (id,tier,enabled,daily_cost_limit_micros,monthly_cost_limit_micros,daily_operation_limit,monthly_operation_limit,in_flight_limit,per_operation_cost_limit_micros) values ('11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa','free_synthetic',true,100000000,200000000,100000,1000000,1000,100000) on conflict (id) do nothing;
insert into public.ai_subject_entitlements (subject_id, entitlement_id) values ('10000000-0000-4000-8000-000000000001','11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa') on conflict do nothing;
insert into public.ai_model_prices (id,provider_id,model_id,pricing_tier,price_version,input_micros_per_million_tokens,output_micros_per_million_tokens,cache_read_micros_per_million_tokens,cache_write_micros_per_million_tokens,reasoning_micros_per_million_tokens,effective_from) values ('33333333-3333-4333-8333-333333333333','fake-provider','fake/model','standard','1.0.0',1000000,2000000,0,0,0,now()-interval '1 day') on conflict (id) do nothing;
`);
}

function resetOpState() {
  psql(`
set session_replication_role = replica;
delete from public.ai_operation_events;
delete from public.ai_reconciliation_cases;
delete from public.ai_operations;
delete from public.ai_usage_counters;
delete from public.ai_in_flight_counters;
set session_replication_role = default;
`);
}

async function runRace(iterations, name, fn) {
  let ok = 0;
  let deadlocks = 0;
  let otherErrors = 0;
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const r = await fn(i);
    if (r.deadlock) {
      deadlocks += 1;
      samples.push(r);
    } else if (r.error) {
      otherErrors += 1;
      samples.push(r);
    } else ok += 1;
  }
  return { name, iterations, ok, deadlocks, otherErrors, samples: samples.slice(0, 3) };
}

function hasDeadlock(res) {
  return (
    /deadlock detected|40P01/i.test(res.stderr || "") ||
    /deadlock detected|40P01/i.test(res.stdout || "")
  );
}
function isExpectedConflict(stderr) {
  return /ai_operation_conflict|ai_invalid_transition|ai_reconcile_conflict|ai_settlement_conflict|ai_execution_fence_conflict|ai_reservation_expired|ai_lease_expired|ai_subject_blocked/i.test(
    stderr || "",
  );
}

async function main() {
  setupDb();
  try {
    migrateAndSeed();

    const settleVsReconcile = await runRace(ITERATIONS, "settle_vs_reconcile", async (i) => {
      resetOpState();
      const key = `sr${i}`;
      // reserve+begin and make uncertain so reconcile is valid
      const out = psql(`
with r as (
  select * from public.dawai_ai_reserve_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${key}','${String(i).padStart(64, "0")}','v1','quiz.generate','1.0.0','policy.quiz.generate','1.0.0','fake-provider','fake/model','text',10,100,100,200,5000,10000)
), b as (
  select * from public.dawai_ai_begin_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',(select operation_id from r),(select reservation_token from r))
)
select (select operation_id from r) || '|' || (select execution_token from b);`);
      const [opId, exTok] = out.split("|");
      psql(
        `select public.dawai_ai_mark_uncertain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${opId}'::uuid,'${exTok}'::uuid,null,'provider_timeout',null,null,null,null,null,null,null,'fake-provider','fake/model');`,
      );

      const settleSql = `select public.dawai_ai_settle_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${opId}'::uuid,'${exTok}'::uuid,'completed',10,10,20,0,0,0,'stop','fake-provider','fake/model','gen-${i}');`;
      const reconcileSql = `select public.dawai_ai_reconcile_operation('${opId}'::uuid,'manual_review',10,10,20,0,0,0,30,'stop','gen-r-${i}','fake-provider','fake/model');`;
      const [a, b] = await Promise.all([psqlAsync(settleSql), psqlAsync(reconcileSql)]);
      const deadlock = hasDeadlock(a) || hasDeadlock(b);
      const error =
        !deadlock &&
        ((a.code !== 0 && !isExpectedConflict(a.stderr)) ||
          (b.code !== 0 && !isExpectedConflict(b.stderr)));
      // invariants
      const state = psql(`select state from public.ai_operations where id='${opId}'::uuid;`);
      const bad = psql(
        `select count(*) from public.ai_operations where id='${opId}'::uuid and state not in ('settled','uncertain');`,
      );
      const neg = psql(
        `select count(*) from public.ai_usage_counters where reserved_cost_micros < 0 or settled_cost_micros < 0 or reserved_operation_count < 0 or settled_operation_count < 0;`,
      );
      if (bad !== "0" || neg !== "0")
        return {
          deadlock,
          error: true,
          detail: `bad=${bad} neg=${neg} state=${state} a=${a.stderr} b=${b.stderr}`,
        };
      return { deadlock, error, detail: error ? `a=${a.stderr} b=${b.stderr}` : undefined };
    });

    const maintenanceVsBegin = await runRace(ITERATIONS, "maintenance_vs_begin", async (i) => {
      resetOpState();
      const key = `mb${i}`;
      // reserve only (never begun) so expire_stale can release it; also begin races it
      const reserve = psql(
        `select operation_id::text || '|' || reservation_token::text from public.dawai_ai_reserve_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${key}','${String(i + 100000).padStart(64, "0")}','v1','quiz.generate','1.0.0','policy.quiz.generate','1.0.0','fake-provider','fake/model','text',10,100,100,200,5000,10000);`,
      );
      const [opId, resTok] = reserve.split("|");
      // force lease expiry
      psql(
        `update public.ai_operations set lease_expires_at = now() - interval '1 second' where id='${opId}'::uuid;`,
      );
      const beginSql = `select * from public.dawai_ai_begin_operation('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','${opId}'::uuid,'${resTok}'::uuid);`;
      const maintSql = `select * from public.dawai_ai_expire_stale_operations(50);`;
      const [a, b] = await Promise.all([psqlAsync(beginSql), psqlAsync(maintSql)]);
      const deadlock = hasDeadlock(a) || hasDeadlock(b);
      // acceptable non-deadlock outcomes: begin succeeds and maintenance skips; OR begin fails lease expired/conflict and maintenance releases.
      const aOk = a.code === 0 || isExpectedConflict(a.stderr);
      const bOk = b.code === 0 || isExpectedConflict(b.stderr);
      const error = !deadlock && (!aOk || !bOk);
      const state = psql(`select state from public.ai_operations where id='${opId}'::uuid;`);
      const neg = psql(
        `select count(*) from public.ai_usage_counters where reserved_cost_micros < 0 or settled_cost_micros < 0 or reserved_operation_count < 0 or settled_operation_count < 0;`,
      );
      // running or released/expired is acceptable depending on who won
      if (neg !== "0")
        return {
          deadlock,
          error: true,
          detail: `neg=${neg} state=${state} a=${a.stderr} b=${b.stderr}`,
        };
      if (!["running", "released", "expired", "uncertain"].includes(state))
        return { deadlock, error: true, detail: `state=${state} a=${a.stderr} b=${b.stderr}` };
      return {
        deadlock,
        error,
        detail: error ? `state=${state} a=${a.stderr} b=${b.stderr}` : undefined,
      };
    });

    const summary = { iterations: ITERATIONS, settleVsReconcile, maintenanceVsBegin };
    console.log(JSON.stringify(summary, null, 2));
    if (
      settleVsReconcile.deadlocks ||
      settleVsReconcile.otherErrors ||
      maintenanceVsBegin.deadlocks ||
      maintenanceVsBegin.otherErrors
    )
      process.exit(1);
  } finally {
    teardownDb();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
