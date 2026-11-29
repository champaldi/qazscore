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
--    Proves most once a published transfer-pool test exists; before that both counts are 0 anyway.
--    The same reads over real HTTP are in block M.
begin;
select set_config('request.jwt.claims',
  json_build_object('sub', (select id from auth.users where email = 'STUDENT_EMAIL'), 'role', 'authenticated')::text, true);
set local role authenticated;
select 'transfer tests seen' as check, count(*)::text as value from public.tests where pool = 'transfer'   -- expect 0
union all select 'non-main pools seen', count(*)::text from public.tests where pool <> 'main';           -- expect 0
rollback;

-- M. Real HTTP checks through the Data API (PowerShell on your machine, not the SQL editor).
--    Run after 07 and after `notify pgrst, 'reload schema';`. Use a TEST student account, never a real
--    student's. Nothing here writes data: every call below is refused or read-only.
--
--    $SUPABASE_URL = "https://<project-ref>.supabase.co"
--    $ANON = "<anon public key>"
--    $cred = Get-Credential -Message "Test student account"
--    $login = Invoke-RestMethod -Method Post -Uri "$SUPABASE_URL/auth/v1/token?grant_type=password" -Headers @{ apikey = $ANON } -ContentType "application/json" -Body (@{ email = $cred.UserName; password = $cred.GetNetworkCredential().Password } | ConvertTo-Json)
--    $H = @{ apikey = $ANON; Authorization = "Bearer $($login.access_token)" }
--    function Invoke-Api($Method, $Path, $Body, $Headers = $H) {
--      try { $r = Invoke-WebRequest -UseBasicParsing -Method $Method -Uri "$SUPABASE_URL$Path" -Headers $Headers -ContentType "application/json" -Body $Body; "$($r.StatusCode) $($r.Content)" }
--      catch { "$([int]$_.Exception.Response.StatusCode) $($_.ErrorDetails.Message)" }
--    }
--
--    Call                                                                                 Expect
--    Invoke-Api GET "/rest/v1/tests?pool=eq.transfer&select=id"                           200 []
--    Invoke-Api GET "/rest/v1/tests?select=pool"                                          200, every row "main"
--    Invoke-Api GET "/rest/v1/item_responses?select=user_id"                              200, own rows only
--    Invoke-Api POST "/rest/v1/rpc/get_transfer_item" '{"p_test_id":"00000000-0000-0000-0000-000000000000","p_item_id":"1"}'
--                                                                                         500, message transfer_not_available
--    Invoke-Api POST "/rest/v1/rpc/resume_transfer" '{"p_test_id":"00000000-0000-0000-0000-000000000000"}'
--                                                                                         200 null
--    Invoke-Api POST "/rest/v1/rpc/save_draft" '{"p_attempt_id":"00000000-0000-0000-0000-000000000000","p_answers":{},"p_expected_version":1}'
--                                                                                         404 PGRST202 (old 06 signature is gone)
--    Invoke-Api POST "/rest/v1/rpc/save_draft" '{"p_attempt_id":"00000000-0000-0000-0000-000000000000","p_answers":{},"p_evidence":{},"p_expected_version":1}'
--                                                                                         500, message attempt_not_found (new signature is live)
--    Invoke-Api POST "/rest/v1/rpc/transfer_unlocked" '{}'                                404 PGRST202 (private schema not exposed)
--    Invoke-Api POST "/rest/v1/rpc/check_item" '{"p_test_id":"00000000-0000-0000-0000-000000000000","p_item_id":"1","p_answer":"TRUE","p_evidence":["A1"],"p_elapsed_ms":null}' @{ apikey = $ANON }
--                                                                                         401 (no signed-in user)
--
--    Reading the results: our functions raise SQLSTATE P0002 / 55000 for expected refusals, which the Data
--    API returns as HTTP 500 with our message; that is a correct refusal, not an outage. A 404 PGRST202 on a
--    function that should exist means the API schema cache is stale: run `notify pgrst, 'reload schema';`
--    (or `select pg_notification_queue_usage();`) in the SQL editor and repeat.
