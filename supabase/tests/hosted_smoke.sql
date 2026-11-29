-- Read-only checks to run in the Supabase SQL editor after applying the migrations (01-07).
-- Every query in sections 1-3 and 8 must return ZERO rows. Section 4 must match the listed names exactly.

-- 1. Tables in public without row level security (expect 0 rows)
select c.relname as table_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;

-- 2. SECURITY DEFINER functions that do not pin search_path to empty (expect 0 rows)
select n.nspname || '.' || p.proname as function_without_pinned_search_path
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prosecdef
  and not coalesce(p.proconfig @> array['search_path=""'], false);

-- 3. Functions callable by anon or by PUBLIC (expect 0 rows)
select n.nspname || '.' || p.proname as callable_by_anon_or_public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private')
  and (has_function_privilege('anon', p.oid, 'execute')
       or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                  where a.grantee = 0 and a.privilege_type = 'EXECUTE'));

-- 4. Functions callable by signed-in students (expect exactly these 10 rows)
--    public.check_item, public.get_attempt_review, public.get_transfer_item, public.resume_transfer, public.is_active, public.is_admin, public.save_draft,
--    public.start_attempt, public.submit_attempt, public.update_my_profile
select n.nspname || '.' || p.proname as callable_by_authenticated
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and has_function_privilege('authenticated', p.oid, 'execute')
order by 1;

-- 5. Table privileges held by anon / authenticated (review by eye)
--    Expected: anon = INSERT on beta_requests only; authenticated = SELECT on profiles, tests,
--    audio_assets, attempts, feedback, beta_requests, item_responses, plus INSERT on feedback. No UPDATE/DELETE anywhere.
select grantee, table_name, string_agg(privilege_type, ', ' order by privilege_type) as privileges
from information_schema.role_table_grants
where table_schema = 'public' and grantee in ('anon', 'authenticated')
group by grantee, table_name
order by grantee, table_name;

-- 6. The audio bucket is private with limits (expect public = false, 10485760, three mime types)
select id, public, file_size_limit, allowed_mime_types from storage.buckets where id = 'audio';

-- 7. Band tables loaded (expect 48)
select count(*) as band_rows from public.band_tables;

-- After migration 05 ---------------------------------------------------------------------------

-- 8. Published full tests whose answer key would be refused (expect 0 rows; re-run after adding tests)
select t.slug as full_test_key_not_ready
from public.tests t
where t.mode = 'full' and t.published and not private.key_ready(t.id);

-- 9. Migration 05 objects present (expect: show_answers column, trigger, unique index = 3 rows)
select 'tests.show_answers' as object from information_schema.columns
  where table_schema = 'public' and table_name = 'tests' and column_name = 'show_answers'
union all
select 'trigger ' || tgname from pg_trigger where tgname = 'beta_requests_skip_duplicate'
union all
select 'index ' || indexname from pg_indexes where indexname = 'beta_requests_email_key';

-- After migration 06 ---------------------------------------------------------------------------

-- 10. Migration 06 objects present (expect 9 rows)
select 'column ' || table_name || '.' || column_name as object from information_schema.columns
  where table_schema = 'public' and (table_name, column_name) in
    (('tests', 'level'), ('tests', 'pool'), ('test_keys', 'meta'), ('attempts', 'evidence'))
union all
select 'table item_responses' from pg_tables where schemaname = 'public' and tablename = 'item_responses'
union all
select 'trigger ' || tgname from pg_trigger where tgname in ('tests_frozen_when_used', 'test_keys_frozen_when_used')
union all
select 'constraint ' || conname from pg_constraint where conname in ('tests_no_published_fixture', 'tests_transfer_is_level1');

-- 11. Published leveled tests whose key or meta would be refused (expect 0 rows; re-run after loading content)
select t.slug as leveled_test_not_ready
from public.tests t
where t.level is not null and t.published and not private.key_ready(t.id);

-- After migration 07 ---------------------------------------------------------------------------

-- 12. Students' tests policy is limited to the main pool, and the transfer functions exist (expect 3 rows)
select 'policy tests_select limits pool' as object from pg_policies
  where schemaname = 'public' and tablename = 'tests' and policyname = 'tests_select' and qual like '%pool%main%'
union all
select 'function ' || p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('get_transfer_item', 'resume_transfer');
