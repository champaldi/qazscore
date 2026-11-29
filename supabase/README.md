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
| `migrations/..._06_reading_beta.sql` | Reading levels and pools, `item_responses`, evidence, `check_item` (Guided Training), new `save_draft` / `submit_attempt` signatures, reveal after close, frozen content once used, fixture publish guard |
| `migrations/..._07_transfer_access.sql` | Students read published main-pool tests only; `get_transfer_item` returns a transfer item once `check_item` offered it; `resume_transfer` finds it again after a reload; `check_item` refuses transfer items that were not offered |
| `tests/security.test.mjs` | 54 security and behaviour tests (`npm run test:db`), run on PGlite, no Docker |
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
3. SQL Editor: paste and run the migration files **in order** (01 to 07). Each runs once. A project that already has 01-05 follows "Rolling out 06 and 07" below instead (backup, preflight, one transaction per file, verification).
4. SQL Editor: run `tests/hosted_smoke.sql` and compare with the expectations written in the file, then go through `tests/hosted_manual.sql` one block at a time.
5. Project Settings -> API: copy the **Project URL** and the **anon public** key (safe to expose, protected by RLS). Never copy or share the `service_role` key.
6. Create the first admin: Authentication -> Users -> Add user (your email, password, auto-confirm), then in the SQL editor: `select private.admin_make_admin('you@example.com');`

## Keepalive (Free plan)
A Free project pauses after 7 days without activity. `.github/workflows/keepalive.yml` makes one read-only request a day: anon asks for `beta_requests`, and Postgres refuses with `42501`. That answer proves the database was reached, and nothing is read or written. Setup: GitHub -> Settings -> Secrets and variables -> Actions -> add `SUPABASE_URL` and `SUPABASE_ANON_KEY` (the anon or publishable key, never service_role), then Actions -> keepalive -> Run workflow once. GitHub turns off scheduled workflows after 60 days without a commit, so push something at least every two months or re-enable it in the Actions tab.

## Backups (Free plan)
The Free plan has no automatic backups ([docs](https://supabase.com/docs/guides/platform/backups)). Take a logical backup with the Supabase CLI before every migration ([docs](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore)):
- Needs Docker Desktop running (the CLI runs `pg_dump` in a container) and a CLI that accepts `--remote=<url>` (`--db-url` is deprecated).
- Use the **Session pooler** connection string (dashboard -> Connect -> Session pooler). The direct connection is IPv6-only on Free.
- Store the files **outside this repository**: `data.sql` contains `auth.users`, including password hashes.

```powershell
$env:SUPABASE_DB_URL = Read-Host -Prompt "Session pooler connection string"
$dir = "$HOME\qazscore-backups\$(Get-Date -Format yyyy-MM-dd)"; New-Item -ItemType Directory -Force $dir
npx supabase db dump --remote="$env:SUPABASE_DB_URL" -f "$dir\roles.sql" --role-only
npx supabase db dump --remote="$env:SUPABASE_DB_URL" -f "$dir\schema.sql"
npx supabase db dump --remote="$env:SUPABASE_DB_URL" -f "$dir\data.sql" --use-copy --data-only -x "storage.buckets_vectors" -x "storage.vector_indexes"
Select-String -Path "$dir\data.sql" -Pattern '^COPY "?(public|auth)"?\.' | Select-Object -ExpandProperty Line
```
The last line should list `public.tests`, `public.attempts`, `auth.users` and the other tables. Not included: files in Storage (download any audio from the dashboard) and custom role passwords. Without Docker, use `pg_dump` from a PostgreSQL client of at least the server's major version.

## Rolling out 06 and 07 (project that already has 01-05)
1. **Backup** as above.
2. **Preflight**, read-only, in the SQL editor: the "Preflight" section of `tests/hosted_smoke.sql` (P11-P14), plus checks 1, 2, 3, 5, 7, 9 for a baseline (check 4 shows 7 functions before 06). Stop on any unexpected result.
3. **Apply 06** in one transaction. Paste the whole file, unchanged, between these lines and run it at once:
   ```sql
   begin;
   set local lock_timeout = '5s';
   set local statement_timeout = '120s';
   -- contents of migrations/20261201000006_reading_beta.sql
   commit;
   ```
   On any error run `rollback;` and check that no 06 object exists (smoke check 10 returns 0 rows). Then refresh the Data API schema cache in a separate query: `notify pgrst, 'reload schema';`.
4. **Verify 06**: smoke checks 1, 2, 3 (0 rows), 4 (8 functions), 5 and P14, 10 (9 rows), 11 (0 rows), P11 (`item_responses` now listed in P11b).
5. **Apply 07** the same way, then `notify pgrst, 'reload schema';`.
6. **Verify 07**: smoke checks 1, 2, 3, 4 (10 functions), 10, 11, 12 (3 rows), P11a (still exactly `tests_select`, now with `pool`), then `tests/hosted_manual.sql` blocks C, D, E, L and the HTTP block M.
7. Only then push the app.

`lock_timeout` makes a migration fail fast instead of waiting behind live traffic; `ALTER TABLE` takes an exclusive lock on `tests`, `test_keys` and `attempts`. Migrations run in the SQL editor are not recorded in `supabase_migrations.schema_migrations`; before switching to `supabase db push`, run `supabase migration repair`.

## Data API: schema cache and HTTP statuses
After creating or changing a function, refresh the cache: `notify pgrst, 'reload schema';` ([docs](https://supabase.com/kb/troubleshooting/refresh-postgrest-schema)). A stale cache shows as `404 PGRST202` for a function that exists.

| Raised by our functions | SQLSTATE | HTTP status |
|---|---|---|
| `test_not_found`, `attempt_not_found`, `item_not_found`, `test_not_ready`, `transfer_not_available` | P0002 | 500 |
| `attempt_closed`, `deadline_passed`, `item_done`, `test_in_use` | 55000 | 500 |
| `invalid_answers`, `invalid_evidence`, `use_check_item`, `not_guided` | 22023 | not in the documented table; confirm during block M |
| `access_denied` | 42501 | 403 (signed in), 401 (no user) |
| `not_authenticated` | 28000 | 403 |
| Function missing or cache stale | PGRST202 | 404 |

Status mapping: [PostgREST error codes](https://supabase.com/docs/guides/api/rest/postgrest-error-codes). A 500 carrying one of our messages is an expected refusal, not an outage; the app reads the message, not the status.

## Managing students (SQL editor, role `postgres`)
```sql
-- after creating the user in Authentication -> Users -> Add user (auto-confirm, temporary password)
select private.admin_activate('student@example.com', date '2027-03-01');   -- access until that date (UTC); omit for no expiry
select private.admin_suspend('student@example.com');
```
New users start as `pending` and can sign in but see nothing until activated.

## Contract for the app (used from Phase 3)
- `start_attempt(test_id)` -> `{attempt_id, version, answers, evidence, deadline_at, remaining_s}`. Refuses Level 1 and transfer-pool tests with `use_check_item` (22023).
- `save_draft(attempt_id, answers, evidence, expected_version)` -> `{version, remaining_s}`; errors: `version_conflict` (SQLSTATE 40001), `deadline_passed` / `attempt_closed` (55000), `invalid_answers` / `invalid_evidence` (22023)
- `start_attempt` / `submit_attempt` raise `test_not_ready` (P0002) when a full test's key is not exactly questions 1..40 with non-empty accepted answers.
- `submit_attempt(attempt_id, answers, evidence)` and `get_attempt_review(attempt_id)` -> `{attempt_id, status, raw, total, band, answers_shown, review: [{id, given, given_evidence, correct, ...}]}`; `band` is null for partial tests. Submitting writes one `item_responses` row per item.
  - Leveled tests (`tests.level` set, the Reading beta): both reveal after close: each item adds `accepted`, `explanation`, `type`, `key_evidence`, `explain`, `evidence_ok`, `error_code`.
  - Older tests (`level` null): `submit_attempt` never includes answers; `get_attempt_review` adds `accepted` and `explanation` only when `show_answers = true`.
- `check_item(test_id, item_id, answer, evidence, elapsed_ms)` (Level 1, main or transfer pool): try 1 wrong -> `{try, correct: false, done: false, hint}` only; try 1 right or try 2 -> `{try, correct, done: true, accepted, given_evidence, key_evidence, evidence_ok, error_code, explain, transfer}`, where `transfer` is `{test_id, slug, item_id}` of the near-transfer item if never answered, else null. Errors: `item_done` (55000) after a right try or a second try, `not_guided` (22023) for other levels, `item_not_found` (P0002), `invalid_evidence` / `invalid_answers` / `invalid_elapsed` (22023). Since 07 a transfer-pool item is refused with `transfer_not_available` (P0002) until it was offered.
- `get_transfer_item(test_id, item_id)` (07) -> `{test_id, title, content: {passage, groups: [one group with only that item]}}`: the public content of an offered transfer item, rebuilt field by field (passage: id, title, paragraphs of {id, sentences of {id, text}}; group: type, instructions, headings of {id, text}; item: id, stem or paragraph). Nothing is read from `test_keys`.
- `resume_transfer(test_id)` (07) -> `{test_id, item_id, tries}` or null: for one published Level 1 main-pool set, the transfer item the caller was offered (a finished source item of that set) and has not finished yet, so the Level 1 screen can show it again after a reload. At most one item; ids only; null for any other set. "Offered" = the student finished (a right answer or two tries) a Level 1 main-pool item whose key links to it. Every refusal is `transfer_not_available` (P0002), so a reply never confirms that a transfer exists.
- Evidence: `{ "<item id>": ["<sentence id>", ...] }`. Levels 1-2: up to 2 distinct sentence ids of the passage per item (`check_item` needs at least 1); Headings items only from their own paragraph. Level 3 and older tests take none (`{}`). Evidence is valid when one selected sentence is in the key.
- Metrics count only `item_responses` rows with `first_ever = true`, so retakes do not change them. Since 07 the `tests` policy shows students published `pool = 'main'` tests only; transfer sets are reached only through `check_item` and `get_transfer_item`.
- Once a test has attempts or responses, its row (except `published`, `show_answers`) and its key cannot change (`test_in_use`, 55000). Publish a corrected copy under a new slug (e.g. `...-v2`) and unpublish the old one. Slugs starting with `qa-fixture-` can never be published.
- `update_my_profile(full_name, lang)`
- Students read `profiles`, `tests`, `audio_assets`, `attempts`, `item_responses` (own rows) directly (RLS-filtered) and insert `feedback(test_id, message)`.
- The landing form inserts into `beta_requests` with the anon key: plain `POST /rest/v1/beta_requests` with `Prefer: return=minimal`. A repeated email (any case) answers 201 and stores nothing, so it is neither an error nor revealed. Treat a rare 409 (two identical signups in the same instant) as success too.
- Answers are `{ "<question number>": "<text>" }`, at most 40 keys, values up to 200 characters. Matching ignores case and extra spaces.

## Known limits of the local tests
PGlite is real Postgres but not Supabase. Step 4 above is the check that the hosted project matches. Items to confirm there: JWT claim handling by `auth.uid()`, the default privileges Supabase applies to new tables, and `storage.objects` policy evaluation.
