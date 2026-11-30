-- Task 004 Phase 2A: read-only SELECT-based existing-data preflight for ingestion
-- constraints (no DO blocks, no writes).
--
-- This is the reporting equivalent of `preflight_ingestion_constraints.sql`. That
-- script drives the same checks through a DO block so it can raise an exception;
-- this version is a single WITH/SELECT so it can run through `supabase db query
-- --remote --read-only --file <this file>` (the CLI refuses DO blocks in read-only
-- mode) and through the Supabase read-only SQL editor.
--
-- Differences from the DO version:
--   - It reports violations as rows instead of raising an exception. A check with
--     `status = 'FAIL'` means validation of the constraint must not proceed until
--     the rows are resolved.
--   - Checks that depend on Task 004 ingestion columns are computed through
--     `to_jsonb(sources)` so the statement always parses, even before those
--     columns exist. Before ingestion, those checks report `status = 'SKIP'`
--     (violations/sample_ids are NULL).
--   - Sample IDs never include `user_id`. The per-student pack-count check reports
--     only the offending pack count, not the account id.
--
-- It is read-only: no INSERT, UPDATE, DELETE, TRUNCATE, CREATE, ALTER, DO, or
-- transactional writes appear. Run it without the service-role key and without a
-- superuser session; ordinary-user isolation is the thing being checked.
--
-- Usage:
--   npx supabase db query --remote --read-only --file supabase/scripts/preflight_ingestion_constraints_select.sql
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/preflight_ingestion_constraints_select.sql

with has as (
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'sources'
      and column_name = 'extracted_text'
  ) as present
),
sj as (
  select s.id, to_jsonb(s) as j
  from public.sources s
),
-- Non-ingestion checks (valid before the ingestion columns exist)
bad_text_content_over_100k as (
  select id from sj
  where j->>'text_content' is not null
    and char_length(j->>'text_content') > 100000
),
bad_text_content_blank as (
  select id from sj
  where j->>'text_content' is not null
    and char_length(btrim(j->>'text_content')) = 0
),
bad_storage_path_invalid as (
  select id from sj
  where j->>'storage_path' is not null
    and char_length(btrim(j->>'storage_path')) not between 1 and 1024
),
bad_source_url_invalid as (
  select id from sj
  where j->>'source_url' is not null
    and (
      char_length(j->>'source_url') not between 1 and 2048
      or j->>'source_url' !~* '^https?://[^[:space:]]+$'
    )
),
bad_source_owner_mismatch as (
  select
    source.id,
    source.study_pack_id
  from public.sources as source
  join public.study_packs as pack on pack.id = source.study_pack_id
  where source.user_id <> pack.user_id
),
bad_study_pack_owner_mismatch as (
  select
    pack.id,
    pack.course_id
  from public.study_packs as pack
  join public.courses as course on course.id = pack.course_id
  where pack.user_id <> course.user_id
),
bad_study_pack_over_10_sources as (
  select
    study_pack_id as id,
    count(*) as source_count
  from public.sources
  group by study_pack_id
  having count(*) > 10
),
bad_user_over_20_study_packs as (
  select
    user_id as id,
    count(*) as pack_count
  from public.study_packs
  group by user_id
  having count(*) > 20
),
-- Ingestion-dependent checks (computed via to_jsonb so they parse pre-migration)
bad_extracted_text_over_100k as (
  select id from sj
  where j->>'extracted_text' is not null
    and char_length(j->>'extracted_text') > 100000
),
bad_extracted_text_blank as (
  select id from sj
  where j->>'extracted_text' is not null
    and char_length(btrim(j->>'extracted_text')) = 0
),
bad_ready_without_extracted_text as (
  select id from sj
  where j->>'status' = 'ready'
    and j->>'extracted_text' is null
),
bad_extracted_text_missing_metadata as (
  select id from sj
  where j->>'extracted_text' is not null
    and (j->>'word_count' is null or j->>'content_hash' is null)
),
bad_content_hash_invalid as (
  select id from sj
  where j->>'content_hash' is not null
    and j->>'content_hash' !~ '^[0-9a-f]{64}$'
),
bad_mime_type_invalid as (
  select id from sj
  where j->>'mime_type' is not null
    and char_length(btrim(j->>'mime_type')) not between 1 and 255
),
bad_byte_size_invalid as (
  select id from sj
  where j->>'byte_size' is not null
    and (j->>'byte_size')::bigint not between 1 and 10485760
),
bad_page_count_invalid as (
  select id from sj
  where j->>'page_count' is not null
    and (j->>'page_count')::int not between 1 and 500
),
bad_word_count_invalid as (
  select id from sj
  where j->>'word_count' is not null
    and (j->>'word_count')::int < 0
),
bad_content_version_invalid as (
  select id from sj
  where (j->>'content_version')::int < 0
),
bad_duplicate_content_hash_in_pack as (
  select id
  from (
    select
      id,
      count(*) over (partition by (j->>'study_pack_id'), (j->>'content_hash')) as group_count
    from sj
    where j->>'content_hash' is not null
  ) grouped
  where group_count > 1
),
results as (
  select 'text_content_over_100k'::text as check_name, false as requires_ingestion,
    (select count(*) from bad_text_content_over_100k)::int as violations,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_text_content_over_100k order by id limit 20) x) as sample_ids
  union all
  select 'text_content_blank', false,
    (select count(*) from bad_text_content_blank)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_text_content_blank order by id limit 20) x)
  union all
  select 'storage_path_invalid', false,
    (select count(*) from bad_storage_path_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_storage_path_invalid order by id limit 20) x)
  union all
  select 'source_url_invalid', false,
    (select count(*) from bad_source_url_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_source_url_invalid order by id limit 20) x)
  union all
  select 'source_owner_mismatch', false,
    (select count(*) from bad_source_owner_mismatch)::int,
    (select string_agg(format('%s(pack=%s)', x.id, x.study_pack_id), ', ' order by x.id) from (select id, study_pack_id from bad_source_owner_mismatch order by id limit 20) x)
  union all
  select 'study_pack_owner_mismatch', false,
    (select count(*) from bad_study_pack_owner_mismatch)::int,
    (select string_agg(format('%s(course=%s)', x.id, x.course_id), ', ' order by x.id) from (select id, course_id from bad_study_pack_owner_mismatch order by id limit 20) x)
  union all
  select 'study_pack_over_10_sources', false,
    (select count(*) from bad_study_pack_over_10_sources)::int,
    (select string_agg(format('%s(%s sources)', x.id, x.source_count), ', ' order by x.id) from (select id, source_count from bad_study_pack_over_10_sources order by id limit 20) x)
  union all
  select 'user_over_20_study_packs', false,
    (select count(*) from bad_user_over_20_study_packs)::int,
    (select string_agg(format('%s packs', x.pack_count), ', ' order by x.pack_count desc) from (select pack_count from bad_user_over_20_study_packs order by pack_count desc limit 20) x)
  union all
  select 'extracted_text_over_100k', true,
    (select count(*) from bad_extracted_text_over_100k)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_extracted_text_over_100k order by id limit 20) x)
  union all
  select 'extracted_text_blank', true,
    (select count(*) from bad_extracted_text_blank)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_extracted_text_blank order by id limit 20) x)
  union all
  select 'ready_without_extracted_text', true,
    (select count(*) from bad_ready_without_extracted_text)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_ready_without_extracted_text order by id limit 20) x)
  union all
  select 'extracted_text_missing_metadata', true,
    (select count(*) from bad_extracted_text_missing_metadata)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_extracted_text_missing_metadata order by id limit 20) x)
  union all
  select 'content_hash_invalid', true,
    (select count(*) from bad_content_hash_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_content_hash_invalid order by id limit 20) x)
  union all
  select 'mime_type_invalid', true,
    (select count(*) from bad_mime_type_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_mime_type_invalid order by id limit 20) x)
  union all
  select 'byte_size_invalid', true,
    (select count(*) from bad_byte_size_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_byte_size_invalid order by id limit 20) x)
  union all
  select 'page_count_invalid', true,
    (select count(*) from bad_page_count_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_page_count_invalid order by id limit 20) x)
  union all
  select 'word_count_invalid', true,
    (select count(*) from bad_word_count_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_word_count_invalid order by id limit 20) x)
  union all
  select 'content_version_invalid', true,
    (select count(*) from bad_content_version_invalid)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_content_version_invalid order by id limit 20) x)
  union all
  select 'duplicate_content_hash_in_pack', true,
    (select count(*) from bad_duplicate_content_hash_in_pack)::int,
    (select string_agg(x.id::text, ', ' order by x.id) from (select id from bad_duplicate_content_hash_in_pack order by id limit 20) x)
)
select
  results.check_name,
  results.requires_ingestion,
  has.present as ingestion_columns_present,
  case when results.requires_ingestion and not has.present then null else results.violations end as violations,
  case when results.requires_ingestion and not has.present then null else results.sample_ids end as sample_ids,
  case
    when results.requires_ingestion and not has.present then 'SKIP'
    when results.violations > 0 then 'FAIL'
    else 'OK'
  end as status
from results, has
order by results.requires_ingestion, results.check_name;
