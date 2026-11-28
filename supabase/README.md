# Supabase backend (Phase 2)

Plain Postgres migrations, RLS policies and SQL functions. No Edge Functions, no custom server.

## Files
| File | Purpose |
|---|---|
| `migrations/..._01_schema.sql` | tables, constraints, indexes |
| `migrations/..._02_band_seed.sql` | band tables, generated from `public/script.js` by `scripts/gen-band-seed.mjs` |
| `migrations/..._03_functions.sql` | `is_active`, `is_admin`, signup trigger, attempt RPCs, admin helpers |
| `migrations/..._04_rls_grants.sql` | revoke defaults, RLS policies, grants, private `audio` bucket |
| `migrations/..._05_review_keys_beta.sql` | answers hidden unless `tests.show_answers`, full tests need a 40-question key, repeated beta emails skipped |
| `tests/security.test.mjs` | 33 security and behaviour tests (`npm run test:db`), run on PGlite, no Docker |
| `tests/shim.sql` | local stand-in for Supabase roles, `auth`, `storage` (tests only, never applied to Supabase) |
| `tests/hosted_smoke.sql` | read-only checks to run in the hosted SQL editor |
| `tests/hosted_manual.sql` | role-by-role checks (student, pending, admin, anon, storage) that roll back, plus dashboard checks |

## Run the tests locally
```bash
npm install
npm run test:db
```

## Set up the hosted project (you do this; it needs your Supabase account)
1. Create a project on the Free plan (no card). Region close to Kazakhstan, e.g. Frankfurt. Save the database password in your password manager, do not share it.
2. Authentication -> Sign In / Providers: turn **off** "Allow new users to sign up". Keep Email enabled. Optionally turn off "Confirm email" if you create users with a password yourself.
3. SQL Editor: paste and run the migration files **in order** (01 to 05). Each runs once; a project that already has 01-04 only needs 05.
4. SQL Editor: run `tests/hosted_smoke.sql` and compare with the expectations written in the file, then go through `tests/hosted_manual.sql` one block at a time.
5. Project Settings -> API: copy the **Project URL** and the **anon public** key (safe to expose, protected by RLS). Never copy or share the `service_role` key.
6. Create the first admin: Authentication -> Users -> Add user (your email, password, auto-confirm), then in the SQL editor: `select private.admin_make_admin('you@example.com');`

## Managing students (SQL editor, role `postgres`)
```sql
-- after creating the user in Authentication -> Users -> Add user (auto-confirm, temporary password)
select private.admin_activate('student@example.com', date '2027-03-01');   -- access until that date (UTC); omit for no expiry
select private.admin_suspend('student@example.com');
```
New users start as `pending` and can sign in but see nothing until activated.

## Contract for the app (used from Phase 3)
- `start_attempt(test_id)` -> `{attempt_id, version, answers, deadline_at, remaining_s}`
- `save_draft(attempt_id, answers, expected_version)` -> `{version, remaining_s}`; errors: `version_conflict` (SQLSTATE 40001), `deadline_passed` / `attempt_closed` (55000), `invalid_answers` (22023)
- `start_attempt` / `submit_attempt` raise `test_not_ready` (P0002) when a full test's key is not exactly questions 1..40 with non-empty accepted answers.
- `submit_attempt(attempt_id, answers)` and `get_attempt_review(attempt_id)` -> `{attempt_id, status, raw, total, band, answers_shown, review: [{id, given, correct}]}`; `band` is null for partial tests. `submit_attempt` never includes answers. `get_attempt_review` adds `accepted` and `explanation` to each item only when the test has `show_answers = true` (`answers_shown` says which). To open a test's answers: `update public.tests set show_answers = true where slug = '...';`
- `update_my_profile(full_name, lang)`
- Students read `profiles`, `tests`, `audio_assets`, `attempts` directly (RLS-filtered) and insert `feedback(test_id, message)`.
- The landing form inserts into `beta_requests` with the anon key: plain `POST /rest/v1/beta_requests` with `Prefer: return=minimal`. A repeated email (any case) answers 201 and stores nothing, so it is neither an error nor revealed. Treat a rare 409 (two identical signups in the same instant) as success too.
- Answers are `{ "<question number>": "<text>" }`, at most 40 keys, values up to 200 characters. Matching ignores case and extra spaces.

## Known limits of the local tests
PGlite is real Postgres but not Supabase. Step 4 above is the check that the hosted project matches. Items to confirm there: JWT claim handling by `auth.uid()`, the default privileges Supabase applies to new tables, and `storage.objects` policy evaluation.
