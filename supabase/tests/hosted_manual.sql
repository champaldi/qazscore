-- Manual checks on the hosted project, in the Supabase SQL editor. Run ONE block at a time.
-- Every block that acts as a student or visitor ends in ROLLBACK, so nothing is stored.
-- Before you start, replace the placeholders in each block:
--   STUDENT_EMAIL  an active student      PENDING_EMAIL  a user you have not activated
--   ADMIN_EMAIL    your admin account     PUBLISHED_TEST_SLUG / UNPUBLISHED_TEST_SLUG  (blocks F, G)
-- Supabase's auth.uid() reads the user id from request.jwt.claims; the blocks set it the same way
-- PostgREST does for a signed-in request.

-- A. The signup trigger made a profile for every auth user (expect 0 rows)
select u.email as user_without_profile
from auth.users u left join public.profiles p on p.id = u.id
where p.id is null;

-- B. Roles and status at a glance (expect your admin: admin / active / no access_until)
select u.email, p.role, p.status, p.access_until
from auth.users u join public.profiles p on p.id = u.id
order by p.role, u.email;

-- C. Active student: own profile only, published tests only, no beta requests
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'STUDENT_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select 'is_active' as check, public.is_active()::text as value                          -- expect true
union all select 'is_admin',        public.is_admin()::text                               -- expect false
union all select 'profiles seen',   count(*)::text from public.profiles                   -- expect 1
union all select 'unpublished seen', count(*)::text from public.tests where not published -- expect 0
union all select 'beta seen',       count(*)::text from public.beta_requests             -- expect 0
union all select 'others attempts', count(*)::text from public.attempts
                                    where user_id <> (select auth.uid());                 -- expect 0
rollback;

-- D. Student cannot read answer keys (expect ERROR: permission denied for table test_keys)
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'STUDENT_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select * from public.test_keys;
rollback;
-- Repeat D with public.band_tables (same error expected), then with private.key_ready(gen_random_uuid())
-- (expect ERROR: permission denied for schema private).

-- E. Pending user sees only their own profile and cannot start a test
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'PENDING_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select (select count(*) from public.profiles) as profiles_seen,   -- expect 1
       (select count(*) from public.tests)    as tests_seen,      -- expect 0
       public.is_active()                     as active;          -- expect false
rollback;

-- F. Admin sees everything through the API roles but cannot change it
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'ADMIN_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select public.is_admin() as admin,                                          -- expect true
       (select count(*) from public.profiles)      as profiles_seen,        -- expect all users
       (select count(*) from public.beta_requests) as beta_seen;            -- expect all requests
rollback;
-- Then, as admin, try `update public.profiles set role = 'admin';`
-- (expect ERROR: permission denied for table profiles).

-- G. Audio storage policy: active student sees audio of published tests only
--    Needs at least one uploaded file listed in public.audio_assets.
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'STUDENT_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select o.name from storage.objects o where o.bucket_id = 'audio';
-- expect only paths that belong to published tests; repeat with PENDING_EMAIL and expect 0 rows
rollback;

-- H. Repeated beta email is skipped quietly; bad input is still rejected
begin;
set local role anon;
insert into public.beta_requests (name, email, exam, band, experience)
  values ('Smoke Test', 'smoke-dup@example.com', 'Academic', '7.0', 'First time');   -- INSERT 0 1
insert into public.beta_requests (name, email, exam, band, experience)
  values ('Smoke Test', 'SMOKE-DUP@example.com', 'Academic', '7.0', 'First time');   -- INSERT 0 0, no error
rollback;
-- Then, in a new block, as anon insert with email 'not-an-email' (expect ERROR: violates check constraint).

-- Dashboard checks (no SQL):
--   Authentication -> Sign In / Providers: "Allow new users to sign up" is OFF.
--   Storage -> audio: shows "Private"; upload a 1 KB .txt file and expect it to be refused (MIME type).
--   Project Settings -> API: only the anon key will go into the frontend; the service_role key is
--   never copied into any file, chat or env variable that starts with VITE_.

-- L. After migration 07: transfer-pool tests are not readable as a student (what PostgREST runs)
--    Needs one published transfer-pool test. Also from a terminal, with the student's access token:
--      curl "$SUPABASE_URL/rest/v1/tests?pool=eq.transfer&select=id" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $STUDENT_TOKEN"
--    and expect [] (an empty list).
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'STUDENT_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select 'transfer tests seen' as check, count(*)::text as value from public.tests where pool = 'transfer'   -- expect 0
union all select 'non-main pools seen', count(*)::text from public.tests where pool <> 'main';           -- expect 0
rollback;
