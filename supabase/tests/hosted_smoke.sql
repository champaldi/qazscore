-- Read-only checks to run in the Supabase SQL editor after applying the migrations (01-07).
-- Every query in sections 1-3 and 8 must return ZERO rows. Section 4 must match the listed names exactly.
-- Before applying 06/07, run the "Preflight" section at the end of this file first (P11-P14).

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

-- 4. Functions callable by signed-in students. The count depends on how far the rollout is:
--    7 before 06 (no check_item, get_transfer_item, resume_transfer), 8 after 06 (adds check_item),
--    and after 07 exactly these 10 rows:
--    public.check_item, public.get_attempt_review, public.get_transfer_item, public.resume_transfer, public.is_active, public.is_admin, public.save_draft,
--    public.start_attempt, public.submit_attempt, public.update_my_profile
select n.nspname || '.' || p.proname as callable_by_authenticated
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and has_function_privilege('authenticated', p.oid, 'execute')
order by 1;

-- 5. Table-level privileges held by anon / authenticated (review by eye)
--    Expected: no anon row; authenticated = SELECT on profiles, tests, audio_assets, attempts, feedback,
--    beta_requests and (after 06) item_responses. No INSERT/UPDATE/DELETE here: the two write grants are
--    column-level and do not appear in this view. Check them with P14 below.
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

-- Preflight before applying 06 and 07 (read-only) ------------------------------------------------
-- Scope: only the objects migrations 06 and 07 alter, replace, drop or depend on. Supabase keeps its own
-- objects (extensions, auth, storage, realtime) under other owners such as supabase_admin; they are not
-- checked here on purpose. "can_alter" / "can_replace" = the role running the SQL editor owns the object
-- or is a member of its owner, which is what ALTER TABLE, ALTER POLICY, CREATE TRIGGER and
-- CREATE OR REPLACE / DROP FUNCTION require. Any false or missing value: stop.

-- P11a. Every policy on public.tests, for every command (expect exactly 1 row before AND after 07:
--       tests_select | SELECT | PERMISSIVE | authenticated)
--       How other policies would interact with 07 (PostgreSQL combines policies per command):
--       * another PERMISSIVE policy for SELECT or ALL that applies to authenticated or PUBLIC is OR-ed
--         with tests_select: if its USING lacks pool = 'main', transfer-pool rows become readable again.
--         07 only narrows tests_select, so such a policy bypasses it. Stop.
--       * a RESTRICTIVE policy for SELECT or ALL is AND-ed: it cannot expose transfer rows, but it can hide
--         main-pool tests and break the app. Stop and review.
--       * policies only for anon: no effect today (anon has no SELECT grant on tests), but review.
--       * INSERT / UPDATE / DELETE policies do not affect reads; students hold no write grants on tests.
select p.polname as policy,
       case p.polcmd when 'r' then 'SELECT' when 'a' then 'INSERT' when 'w' then 'UPDATE'
                     when 'd' then 'DELETE' when '*' then 'ALL' end as command,
       case when p.polpermissive then 'PERMISSIVE' else 'RESTRICTIVE' end as kind,
       case when p.polroles = '{0}' then 'PUBLIC (every role)'
            else (select string_agg(r.rolname, ', ' order by r.rolname) from pg_roles r where r.oid = any (p.polroles)) end as roles,
       pg_get_expr(p.polqual, p.polrelid) as using_expr
from pg_policy p
where p.polrelid = 'public.tests'::regclass
order by 1;

-- P11b. RLS state and ownership of the tables 06/07 alter or rely on
--       (expect rls_enabled = true, rls_forced = false, can_alter = true on all 4 rows;
--        after 06 also public.item_responses)
--       rls_forced = true would make the SECURITY DEFINER functions obey the student policies and fail.
select c.oid::regclass as table_name, c.relrowsecurity as rls_enabled, c.relforcerowsecurity as rls_forced,
       pg_get_userbyid(c.relowner) as owner, pg_has_role(current_user, c.relowner, 'MEMBER') as can_alter
from pg_class c
where c.oid in ('public.tests'::regclass, 'public.test_keys'::regclass, 'public.attempts'::regclass, 'public.profiles'::regclass)
   or c.oid = to_regclass('public.item_responses')
order by 1;

-- P11c. Views or materialized views that read public.tests (expect 0 rows). A view runs with its owner's
--       rights unless it is security_invoker, so it could show transfer rows despite 07.
select distinct v.oid::regclass as view_name, v.relkind, coalesce(array_to_string(v.reloptions, ', '), '') as options
from pg_depend d
join pg_rewrite r on r.oid = d.objid
join pg_class v on v.oid = r.ev_class
where d.refobjid = 'public.tests'::regclass and v.oid <> 'public.tests'::regclass;

-- P12. Functions 06/07 replace, drop or call, and the schemas they create objects in
--      (before 06: expect every row exists = true and can_replace = true; schemas: both true)
select x.fn, p.oid is not null as exists, pg_get_userbyid(p.proowner) as owner,
       pg_has_role(current_user, p.proowner, 'MEMBER') as can_replace
from (values ('public.save_draft(uuid,jsonb,integer)'), ('public.submit_attempt(uuid,jsonb)'),
             ('public.start_attempt(uuid)'), ('public.get_attempt_review(uuid)'),
             ('private.score_attempt(uuid,jsonb,text)'), ('private.build_review(uuid,boolean)'),
             ('private.key_ready(uuid)'), ('private.validate_answers(uuid,jsonb)'), ('private.norm(text)'),
             ('public.is_active()'), ('public.is_admin()')) as x (fn)
left join pg_proc p on p.oid = to_regprocedure(x.fn)
order by 1;

select has_schema_privilege('public', 'CREATE') as can_create_in_public,
       has_schema_privilege('private', 'CREATE') as can_create_in_private;

-- P13. Data API settings stored on the authenticator role (expect no row, or a row whose pgrst.db_schemas
--      does not list private). Also check the dashboard: Project Settings -> Data API -> Exposed schemas
--      lists public (and graphql_public) only.
select coalesce(d.datname, 'all databases') as database, s.setconfig
from pg_db_role_setting s
left join pg_database d on d.oid = s.setdatabase
where s.setrole = (select oid from pg_roles where rolname = 'authenticator');

-- P14. Column-level write grants, which check 5 cannot show (expect exactly 2 rows):
--      anon INSERT on beta_requests (band, email, exam, exam_date, experience, hp, lang, name, notes)
--      authenticated INSERT on feedback (message, test_id)
select grantee, table_name, privilege_type, string_agg(column_name, ', ' order by column_name) as columns
from information_schema.column_privileges
where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('INSERT', 'UPDATE')
group by 1, 2, 3
order by 1, 2, 3;
