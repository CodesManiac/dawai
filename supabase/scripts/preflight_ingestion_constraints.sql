-- Task 004 Phase 2A: read-only existing-data preflight for ingestion constraints.
--
-- Run this before `VALIDATE CONSTRAINT sources_location_lengths_check` and
-- `VALIDATE CONSTRAINT sources_ingestion_content_check`. It does not update,
-- delete, truncate, or rewrite any row. It reports every failing check and
-- raises an exception if any group has violations so a validation step cannot
-- run accidentally against unresolved data.
--
-- The script works before or after the ingestion columns exist. Checks marked
-- `requires_ingestion` are skipped until `sources.extracted_text` is present.
-- Ownership mismatches, more than 10 sources in one pack, and more than 20
-- packs for one student are checked even before the ingestion columns exist.
--
-- Usage (local or disposable database):
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/scripts/preflight_ingestion_constraints.sql
--
-- For the hosted project, run the same statements in the read-only SQL editor
-- after review. Do not use the service-role key or a database superuser session
-- as evidence that ordinary users are isolated.

do $$
declare
  v_has_ingestion boolean;
  v_check record;
  v_count bigint;
  v_samples text;
  v_failures text[] := '{}';
begin
  select exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'sources'
      and column_name = 'extracted_text'
  )
  into v_has_ingestion;

  raise notice 'Ingestion preflight: ingestion columns present = %', v_has_ingestion;

  for v_check in
    select *
    from (
      values
        (
          'text_content_over_100k',
          false,
          $check$
            with bad as (
              select id
              from public.sources
              where text_content is not null
                and char_length(text_content) > 100000
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'text_content_blank',
          false,
          $check$
            with bad as (
              select id
              from public.sources
              where text_content is not null
                and char_length(btrim(text_content)) = 0
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'storage_path_invalid',
          false,
          $check$
            with bad as (
              select id
              from public.sources
              where storage_path is not null
                and char_length(btrim(storage_path)) not between 1 and 1024
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'source_url_invalid',
          false,
          $check$
            with bad as (
              select id
              from public.sources
              where source_url is not null
                and (
                  char_length(source_url) not between 1 and 2048
                  or source_url !~* '^https?://[^[:space:]]+$'
                )
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'source_owner_mismatch',
          false,
          $check$
            with bad as (
              select
                source.id,
                source.study_pack_id
              from public.sources as source
              join public.study_packs as pack on pack.id = source.study_pack_id
              where source.user_id <> pack.user_id
            )
            select
              (select count(*) from bad),
              (
                select string_agg(
                  format('%s(pack=%s)', id, study_pack_id),
                  ', '
                )
                from (select id, study_pack_id from bad order by id limit 20) sample
              )
          $check$
        ),
        (
          'study_pack_owner_mismatch',
          false,
          $check$
            with bad as (
              select
                pack.id,
                pack.course_id
              from public.study_packs as pack
              join public.courses as course on course.id = pack.course_id
              where pack.user_id <> course.user_id
            )
            select
              (select count(*) from bad),
              (
                select string_agg(
                  format('%s(course=%s)', id, course_id),
                  ', '
                )
                from (select id, course_id from bad order by id limit 20) sample
              )
          $check$
        ),
        (
          'study_pack_over_10_sources',
          false,
          $check$
            with bad as (
              select
                study_pack_id as id,
                count(*) as source_count
              from public.sources
              group by study_pack_id
              having count(*) > 10
            )
            select
              (select count(*) from bad),
              (
                select string_agg(
                  format('%s(%s sources)', id, source_count),
                  ', '
                )
                from (select id, source_count from bad order by id limit 20) sample
              )
          $check$
        ),
        (
          'user_over_20_study_packs',
          false,
          $check$
            with bad as (
              select
                user_id as id,
                count(*) as pack_count
              from public.study_packs
              group by user_id
              having count(*) > 20
            )
            select
              (select count(*) from bad),
              (
                select string_agg(
                  format('%s(%s packs)', id, pack_count),
                  ', '
                )
                from (select id, pack_count from bad order by id limit 20) sample
              )
          $check$
        ),
        (
          'extracted_text_over_100k',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where extracted_text is not null
                and char_length(extracted_text) > 100000
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'extracted_text_blank',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where extracted_text is not null
                and char_length(btrim(extracted_text)) = 0
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'ready_without_extracted_text',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where status = 'ready'
                and extracted_text is null
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'extracted_text_missing_metadata',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where extracted_text is not null
                and (word_count is null or content_hash is null)
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'content_hash_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where content_hash is not null
                and content_hash !~ '^[0-9a-f]{64}$'
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'mime_type_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where mime_type is not null
                and char_length(btrim(mime_type)) not between 1 and 255
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'byte_size_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where byte_size is not null
                and byte_size not between 1 and 10485760
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'page_count_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where page_count is not null
                and page_count not between 1 and 500
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'word_count_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where word_count is not null
                and word_count < 0
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'content_version_invalid',
          true,
          $check$
            with bad as (
              select id
              from public.sources
              where content_version < 0
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        ),
        (
          'duplicate_content_hash_in_pack',
          true,
          $check$
            with bad as (
              select id
              from (
                select
                  id,
                  count(*) over (partition by study_pack_id, content_hash) as group_count
                from public.sources
                where content_hash is not null
              ) grouped
              where group_count > 1
            )
            select
              (select count(*) from bad),
              (select string_agg(id::text, ', ') from (select id from bad order by id limit 20) sample)
          $check$
        )
    ) as checks(name, requires_ingestion, sql)
    where not checks.requires_ingestion or v_has_ingestion
  loop
    execute v_check.sql into v_count, v_samples;

    if v_count > 0 then
      v_failures := array_append(v_failures, format('%s=%s', v_check.name, v_count));
      raise notice 'PREFLIGHT FAIL %: % row(s); sample ids: %',
        v_check.name,
        v_count,
        coalesce(v_samples, '(none)');
    else
      raise notice 'PREFLIGHT OK %', v_check.name;
    end if;
  end loop;

  if cardinality(v_failures) > 0 then
    raise exception
      'Ingestion preflight found % issue group(s): %. No data was changed. Resolve the rows above before validating the constraints.',
      cardinality(v_failures),
      array_to_string(v_failures, ', ');
  end if;

  raise notice 'Ingestion preflight passed. No data was changed.';
end;
$$;
