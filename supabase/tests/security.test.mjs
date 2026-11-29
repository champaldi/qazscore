// Database security tests. Runs the real migrations on PGlite (Postgres in WASM), no Docker needed.
//   npm run test:db
// The Supabase pieces (auth, storage, roles) come from shim.sql. Re-run the same migrations on the
// hosted project and spot-check the key cases there (see supabase/README.md).
import test, { before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";

const root = join(import.meta.dirname, "..");
const db = new PGlite();

// ---- helpers --------------------------------------------------------------------------------

/** Runs one statement in a transaction as `role`, with the JWT subject set to `uid`. */
async function run(as, sql, params = []) {
  const { role = "postgres", uid = null } = as;
  return db.transaction(async (tx) => {
    if (role !== "postgres") await tx.exec(`set local role ${role}`);
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [uid ?? ""]);
    return tx.query(sql, params);
  });
}
const rows = async (as, sql, params) => (await run(as, sql, params)).rows;

/** Asserts a statement fails with the given SQLSTATE and/or message fragment. */
async function fails(promise, { code, message }) {
  await assert.rejects(promise, (err) => {
    if (code) assert.equal(err.code, code, `expected SQLSTATE ${code}, got ${err.code}: ${err.message}`);
    if (message) assert.match(err.message, new RegExp(message), `unexpected message: ${err.message}`);
    return true;
  });
}

const U = {
  pending: "00000000-0000-0000-0000-0000000000a1",
  alice: "00000000-0000-0000-0000-0000000000a2",
  bob: "00000000-0000-0000-0000-0000000000a3",
  admin: "00000000-0000-0000-0000-0000000000a4",
  suspended: "00000000-0000-0000-0000-0000000000a5",
  expired: "00000000-0000-0000-0000-0000000000a6",
};
const as = (name) => ({ role: "authenticated", uid: U[name] });
const ANON = { role: "anon" };

const T = {
  readFull: "00000000-0000-0000-0000-0000000000b1", // reading, academic, full, 40 questions
  readPart: "00000000-0000-0000-0000-0000000000b2", // reading, part, 3 questions
  listenFull: "00000000-0000-0000-0000-0000000000b3", // listening, full, 40 questions
  draft: "00000000-0000-0000-0000-0000000000b4", // unpublished
  noKeys: "00000000-0000-0000-0000-0000000000b5", // published, no answer key
  readGen: "00000000-0000-0000-0000-0000000000b6", // reading, general, full
};

const keys40 = () => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i + 1), [`ans${i + 1}`]]));
/** First k answers right, the rest wrong. */
const answers40 = (k) => Object.fromEntries(Array.from({ length: 40 }, (_, i) => [String(i + 1), i < k ? `ans${i + 1}` : "wrong"]));

// ---- setup ----------------------------------------------------------------------------------

before(async () => {
  await db.exec(readFileSync(join(root, "tests", "shim.sql"), "utf8"));
  for (const f of readdirSync(join(root, "migrations")).sort()) {
    await db.exec(readFileSync(join(root, "migrations", f), "utf8"));
  }

  for (const [name, id] of Object.entries(U)) {
    await db.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)", [
      id,
      `${name}@example.com`,
      JSON.stringify({ full_name: name }),
    ]);
  }
  for (const name of ["alice", "bob", "suspended", "expired"]) await db.query("select private.admin_activate($1)", [`${name}@example.com`]);
  await db.query("select private.admin_suspend('suspended@example.com')");
  await db.query("select private.admin_activate('expired@example.com', current_date - 1)");
  await db.query("select private.admin_make_admin('admin@example.com')");

  const tests = [
    [T.readFull, "read-full", "reading", "academic", "full", 40, true],
    [T.readPart, "read-part", "reading", "academic", "part", 3, true],
    [T.listenFull, "listen-full", "listening", "any", "full", 40, true],
    [T.draft, "draft-test", "reading", "academic", "part", 3, false],
    [T.noKeys, "no-keys", "reading", "academic", "part", 3, true],
    [T.readGen, "read-general", "reading", "general", "full", 40, true],
  ];
  for (const [id, slug, skill, module, mode, n, published] of tests) {
    await db.query(
      "insert into public.tests (id, slug, skill, module, mode, title, duration_min, question_count, published) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [id, slug, skill, module, mode, slug, mode === "full" ? 60 : 20, n, published],
    );
  }
  for (const id of [T.readFull, T.listenFull, T.readGen]) {
    await db.query("insert into public.test_keys (test_id, answers, explanations) values ($1, $2, $3)", [id, JSON.stringify(keys40()), JSON.stringify({ 1: "because" })]);
  }
  const partKey = { 1: ["True"], 2: ["the big red bus", "big red bus"], 3: ["B"] };
  await db.query("insert into public.test_keys (test_id, answers) values ($1, $2), ($3, $2)", [T.readPart, JSON.stringify(partKey), T.draft]);

  await db.query("insert into public.audio_assets (test_id, section, path, duration_s, bytes) values ($1,1,'listen-full/s1.mp3',450,2700000), ($2,1,'draft-test/s1.mp3',450,2700000)", [T.listenFull, T.draft]);
  await db.query("insert into storage.buckets (id, name) values ('other','other') on conflict do nothing");
  await db.query("insert into storage.objects (bucket_id, name) values ('audio','listen-full/s1.mp3'), ('audio','draft-test/s1.mp3'), ('audio','orphan/s1.mp3'), ('other','listen-full/s1.mp3')");
});

// ---- structure: catches regressions in how functions and tables are declared ----------------

test("every public table has RLS enabled", async () => {
  const r = await rows({}, "select relname from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and not c.relrowsecurity");
  assert.deepEqual(r, []);
});

test("every SECURITY DEFINER function pins search_path to empty", async () => {
  const r = await rows({}, `select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and p.prosecdef and not coalesce(p.proconfig @> array['search_path=""'], false)`);
  assert.deepEqual(r, []);
});

test("anon and PUBLIC cannot execute any function in public or private", async () => {
  const r = await rows({}, `select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and (
      has_function_privilege('anon', p.oid, 'execute')
      or exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))`);
  assert.deepEqual(r, []);
});

test("authenticated can execute exactly the intended public functions and nothing in private", async () => {
  const r = await rows({}, `select n.nspname || '.' || p.proname as fn from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','private') and has_function_privilege('authenticated', p.oid, 'execute') order by 1`);
  assert.deepEqual(r.map((x) => x.fn), [
    "public.check_item", "public.get_attempt_review", "public.is_active", "public.is_admin",
    "public.save_draft", "public.start_attempt", "public.submit_attempt", "public.update_my_profile",
  ]);
});

test("band_tables seed matches the landing page tables for every raw score", async () => {
  const src = readFileSync(join(root, "..", "public", "script.js"), "utf8");
  const grab = (name) => new Function(`return [${src.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))[1]}]`)();
  const sets = [["listening", "any", "LISTENING_TABLE"], ["reading", "academic", "READING_ACADEMIC_TABLE"], ["reading", "general", "READING_GENERAL_TABLE"]];
  for (const [skill, module, name] of sets) {
    const table = grab(name);
    for (let raw = 0; raw <= 40; raw++) {
      const expected = table.find(([min]) => raw >= min)[1];
      const [{ band }] = await rows({}, "select band from public.band_tables where skill=$1 and module=$2 and min_raw <= $3 order by min_raw desc limit 1", [skill, module, raw]);
      assert.equal(Number(band), expected, `${name} raw ${raw}`);
    }
  }
});

// ---- anonymous visitors ----------------------------------------------------------------------

test("anon cannot read any table", async () => {
  for (const t of ["profiles", "tests", "test_keys", "audio_assets", "band_tables", "attempts", "feedback", "beta_requests", "item_responses"]) {
    await fails(run(ANON, `select * from public.${t}`), { code: "42501" });
  }
});

test("anon cannot call any RPC", async () => {
  await fails(run(ANON, "select public.start_attempt($1)", [T.readFull]), { code: "42501" });
  await fails(run(ANON, "select public.is_active()"), { code: "42501" });
  await fails(run(ANON, "select private.admin_activate('alice@example.com')"), { code: "42501" });
});

const goodRequest = (over = {}) => ({ name: "Test User", email: "new@example.com", exam: "Academic", band: "7.0", experience: "First time", lang: "kz", ...over });
const insertRequest = (r, tail = "") =>
  run(ANON, `insert into public.beta_requests (name,email,exam,band,experience,lang,hp) values ($1,$2,$3,$4,$5,$6,$7) ${tail}`,
    [r.name, r.email, r.exam, r.band, r.experience, r.lang ?? "ru", r.hp ?? null]);

test("anon can sign up for the beta but cannot read it back", async () => {
  await insertRequest(goodRequest());
  await fails(run(ANON, "select count(*) from public.beta_requests"), { code: "42501" });
  await fails(run(ANON, "insert into public.beta_requests (name,email,exam,band,experience) values ('Test User','x@example.com','Academic','7.0','First time') returning id"), { code: "42501" });
});

test("beta signup: duplicate email can be ignored, bad input and honeypot are rejected", async () => {
  // a plain insert (what the landing form sends) succeeds for a repeated email and stores nothing new
  const r = await insertRequest(goodRequest({ email: "NEW@example.com", name: "Second Try" }));
  assert.equal(r.affectedRows, 0);
  await insertRequest(goodRequest({ email: "new@example.com" }), "on conflict do nothing");
  const stored = await rows({}, "select name from public.beta_requests where lower(email)='new@example.com'");
  assert.deepEqual(stored, [{ name: "Test User" }]); // first signup kept, not overwritten
  await db.query("insert into public.beta_requests (name,email,exam,band,experience) values ('Owner Copy','DUP2@example.com','Academic','7.0','First time')");
  await insertRequest(goodRequest({ email: "dup2@example.com" })); // also skipped for rows the owner added
  assert.equal((await rows({}, "select count(*)::int as n from public.beta_requests where lower(email)='dup2@example.com'"))[0].n, 1);
  assert.ok((await rows({}, "select 1 from pg_indexes where indexname='beta_requests_email_key'")).length, "unique index must stay");
  await fails(insertRequest(goodRequest({ email: "not-an-email" })), { code: "23514" });
  await fails(insertRequest(goodRequest({ name: "A", email: "a1@example.com" })), { code: "23514" });
  await fails(insertRequest(goodRequest({ band: "9.0", email: "a2@example.com" })), { code: "23514" });
  await fails(insertRequest(goodRequest({ email: "bot@example.com", hp: "http://spam" })), { code: "23514" });
  await fails(run(ANON, "insert into public.beta_requests (name,email,exam,band,experience,id) values ('Test User','id@example.com','Academic','7.0','First time', gen_random_uuid())"), { code: "42501" }); // id column not granted
});

// ---- accounts and access control -------------------------------------------------------------

test("new auth users get a pending profile with trimmed name and language", async () => {
  const [p] = await rows({}, "select status, role, lang, full_name from public.profiles where id=$1", [U.pending]);
  assert.deepEqual(p, { status: "pending", role: "student", lang: "ru", full_name: "pending" });
});

test("pending, suspended and expired users: own profile visible, everything else denied", async () => {
  for (const who of ["pending", "suspended", "expired"]) {
    assert.equal((await rows(as(who), "select * from public.profiles")).length, 1, `${who} sees own profile only`);
    assert.equal((await rows(as(who), "select * from public.tests")).length, 0, `${who} tests`);
    assert.equal((await rows(as(who), "select * from public.audio_assets")).length, 0, `${who} audio_assets`);
    assert.equal((await rows(as(who), "select public.is_active() as a"))[0].a, false);
    await fails(run(as(who), "select public.start_attempt($1)", [T.readFull]), { code: "42501", message: "access_denied" });
    assert.equal((await rows(as(who), "select * from storage.objects")).length, 0, `${who} storage`);
  }
});

test("active student: sees published tests only, never keys or band tables", async () => {
  const slugs = (await rows(as("alice"), "select slug from public.tests order by slug")).map((r) => r.slug);
  assert.deepEqual(slugs, ["listen-full", "no-keys", "read-full", "read-general", "read-part"]);
  await fails(run(as("alice"), "select * from public.test_keys"), { code: "42501" });
  await fails(run(as("alice"), "select * from public.band_tables"), { code: "42501" });
  assert.equal((await rows(as("alice"), "select * from public.beta_requests")).length, 0); // grant exists, policy filters
});

test("student cannot escalate privileges through profiles", async () => {
  await fails(run(as("alice"), "update public.profiles set role='admin' where id=$1", [U.alice]), { code: "42501" });
  await fails(run(as("alice"), "update public.profiles set status='active', access_until=null where id=$1", [U.alice]), { code: "42501" });
  await fails(run(as("alice"), "insert into public.profiles (id) values (gen_random_uuid())"), { code: "42501" });
  await fails(run(as("alice"), "delete from public.profiles where id=$1", [U.alice]), { code: "42501" });
  await run(as("alice"), "select public.update_my_profile($1, 'kz')", ["  Alice A  "]);
  const [p] = await rows({}, "select full_name, lang, role, status from public.profiles where id=$1", [U.alice]);
  assert.deepEqual(p, { full_name: "Alice A", lang: "kz", role: "student", status: "active" });
  await fails(run(as("alice"), "select public.update_my_profile('', 'ru')"), { code: "22023" });
  await fails(run(as("alice"), "select public.update_my_profile('x', 'en')"), { code: "22023" });
  await fails(run(as("alice"), `select public.update_my_profile($1, 'ru')`, ["x".repeat(121)]), { code: "22023" });
  await fails(run(ANON, "select public.update_my_profile('x','ru')"), { code: "42501" });
});

test("admin helpers refuse end-user JWTs, even admins", async () => {
  await fails(run(as("admin"), "select private.admin_activate('alice@example.com')"), { code: "42501" });
  await fails(run({}, "select private.admin_activate('nobody@example.com')"), { code: "P0002", message: "user_not_found" });
  await fails(run({ role: "postgres", uid: U.admin }, "select private.admin_activate('alice@example.com')"), { code: "42501", message: "forbidden" });
});

test("admin sees all profiles and beta requests; students do not", async () => {
  assert.ok((await rows(as("admin"), "select * from public.profiles")).length >= 6);
  assert.ok((await rows(as("admin"), "select * from public.beta_requests")).length >= 1);
  assert.equal((await rows(as("alice"), "select * from public.beta_requests")).length, 0);
  assert.equal((await rows(as("alice"), "select * from public.profiles")).length, 1);
  assert.equal((await rows(as("admin"), "select count(*)::int as n from public.tests"))[0].n, 6); // incl. unpublished
});

// ---- attempts: start, draft, submit ---------------------------------------------------------

let attemptA; // alice, read-full
test("start_attempt creates one attempt with a server deadline and resumes it on the second call", async () => {
  const [{ r: first }] = await rows(as("alice"), "select public.start_attempt($1) as r", [T.readFull]);
  attemptA = first.attempt_id;
  assert.equal(first.version, 1);
  assert.deepEqual(first.answers, {});
  assert.equal(first.remaining_s, 3600);
  const [{ r: again }] = await rows(as("alice"), "select public.start_attempt($1) as r", [T.readFull]);
  assert.equal(again.attempt_id, attemptA);
  assert.equal((await rows({}, "select count(*)::int as n from public.attempts where user_id=$1 and test_id=$2", [U.alice, T.readFull]))[0].n, 1);
  const [{ d }] = await rows({}, "select extract(epoch from (deadline_at - started_at))::int as d from public.attempts where id=$1", [attemptA]);
  assert.equal(d, 3630); // 60 min + 30 s grace
});

test("start_attempt rejects unpublished, unknown and keyless tests", async () => {
  await fails(run(as("alice"), "select public.start_attempt($1)", [T.draft]), { code: "P0002", message: "test_not_found" });
  await fails(run(as("alice"), "select public.start_attempt(gen_random_uuid())"), { code: "P0002" });
  await fails(run(as("alice"), "select public.start_attempt($1)", [T.noKeys]), { code: "P0002", message: "test_not_ready" });
});

test("students cannot write attempts directly", async () => {
  await fails(run(as("alice"), "insert into public.attempts (user_id, test_id, deadline_at) values ($1,$2, now())", [U.alice, T.readPart]), { code: "42501" });
  await fails(run(as("alice"), "update public.attempts set raw=40, band=9.0 where id=$1", [attemptA]), { code: "42501" });
  await fails(run(as("alice"), "delete from public.attempts where id=$1", [attemptA]), { code: "42501" });
});

test("attempts are private to their owner", async () => {
  assert.equal((await rows(as("alice"), "select * from public.attempts")).length, 1);
  assert.equal((await rows(as("bob"), "select * from public.attempts")).length, 0);
  assert.equal((await rows(as("admin"), "select * from public.attempts")).length, 1);
  await fails(run(as("bob"), "select public.save_draft($1, '{}'::jsonb, '{}'::jsonb, 1)", [attemptA]), { code: "P0002", message: "attempt_not_found" });
  await fails(run(as("bob"), "select public.submit_attempt($1, '{}'::jsonb, '{}'::jsonb)", [attemptA]), { code: "P0002", message: "attempt_not_found" });
  await fails(run(as("bob"), "select public.get_attempt_review($1)", [attemptA]), { code: "P0002", message: "attempt_not_found" });
});

test("save_draft: versioning, conflicts and input validation", async () => {
  const save = (ans, v, who = "alice") => rows(as(who), "select public.save_draft($1, $2::jsonb, '{}'::jsonb, $3) as r", [attemptA, JSON.stringify(ans), v]);
  assert.equal((await save({ 1: "ans1" }, 1))[0].r.version, 2);
  assert.equal((await save({ 1: "ans1", 2: "ans2" }, 2))[0].r.version, 3);
  await fails(save({ 1: "x" }, 2), { code: "40001", message: "version_conflict" }); // stale tab
  await fails(save({ 1: "x" }, null), { code: "40001" }); // null version must not bypass the check
  await fails(save({ 99: "x" }, 3), { code: "22023", message: "invalid_answers" }); // unknown question
  await fails(save({ 1: 5 }, 3), { code: "22023" }); // non-string value
  await fails(save({ 1: null }, 3), { code: "22023" });
  await fails(save({ 1: "x".repeat(201) }, 3), { code: "22023" });
  await fails(rows(as("alice"), "select public.save_draft($1, '[]'::jsonb, '{}'::jsonb, 3)", [attemptA]), { code: "22023" });
  await fails(rows(as("alice"), "select public.save_draft($1, $2::jsonb, '{}'::jsonb, 3)", [attemptA, JSON.stringify({ 1: "x".repeat(25000) })]), { code: "22023", message: "answers_too_large" });
  const [{ answers, version }] = await rows({}, "select answers, version from public.attempts where id=$1", [attemptA]);
  assert.deepEqual(answers, { 1: "ans1", 2: "ans2" });
  assert.equal(version, 3);
});

test("save_draft is rejected after the deadline and for inactive users", async () => {
  await fails(run(as("suspended"), "select public.save_draft($1, '{}'::jsonb, '{}'::jsonb, 3)", [attemptA]), { code: "42501" });
  await db.query("update public.attempts set deadline_at = now() - interval '1 second' where id=$1", [attemptA]);
  await fails(run(as("alice"), "select public.save_draft($1, '{}'::jsonb, '{}'::jsonb, 3)", [attemptA]), { code: "55000", message: "deadline_passed" });
});

test("late submit scores the last saved draft and closes the attempt as expired", async () => {
  const [{ r }] = await rows(as("alice"), "select public.submit_attempt($1, $2::jsonb, '{}'::jsonb) as r", [attemptA, JSON.stringify(answers40(40))]);
  assert.equal(r.status, "expired");
  assert.equal(r.raw, 2); // the draft had 2 correct answers; the late payload is ignored
  assert.equal(r.total, 40);
  assert.equal(Number(r.band), 1.0); // academic reading, raw 2
});

let attemptB;
test("submit scores with normalisation and alternatives, and is idempotent", async () => {
  const [{ r: s }] = await rows(as("alice"), "select public.start_attempt($1) as r", [T.readPart]);
  attemptB = s.attempt_id;
  await fails(run(as("alice"), "select public.get_attempt_review($1)", [attemptB]), { code: "55000", message: "attempt_not_closed" }); // no key leak while open
  const given = { 1: "  TRUE ", 2: "Big   Red BUS", 3: "C" };
  const [{ r }] = await rows(as("alice"), "select public.submit_attempt($1, $2::jsonb, '{}'::jsonb) as r", [attemptB, JSON.stringify(given)]);
  assert.equal(r.status, "submitted");
  assert.equal(r.raw, 2);
  assert.equal(r.total, 3);
  assert.equal(r.band, null); // part tests have no band
  assert.deepEqual(r.review.map((q) => [q.id, q.correct]), [["1", true], ["2", true], ["3", false]]);
  assert.equal(r.answers_shown, false);
  assert.ok(r.review.every((q) => !("accepted" in q) && !("explanation" in q)), "submit must not reveal answers");
  const [{ r: again }] = await rows(as("alice"), "select public.submit_attempt($1, $2::jsonb, '{}'::jsonb) as r", [attemptB, JSON.stringify({ 1: "False", 2: "no", 3: "B" })]);
  assert.deepEqual(again, r); // second submit returns the stored result
  const [{ r: viaGet }] = await rows(as("alice"), "select public.get_attempt_review($1) as r", [attemptB]);
  assert.deepEqual(viaGet, r);
  await fails(run(as("alice"), "select public.save_draft($1, '{}'::jsonb, '{}'::jsonb, 2)", [attemptB]), { code: "55000", message: "attempt_closed" });
});

test("answers are revealed only by get_attempt_review, only when the test allows it", async () => {
  const [{ r: closed }] = await rows(as("alice"), "select public.get_attempt_review($1) as r", [attemptA]); // read-full, has explanations
  assert.equal(closed.answers_shown, false);
  assert.ok(!JSON.stringify(closed).includes("because") && closed.review.every((q) => !("accepted" in q)));
  await db.query("update public.tests set show_answers = true where id = any($1)", [[T.readFull, T.readPart]]);
  try {
    const [{ r: full }] = await rows(as("alice"), "select public.get_attempt_review($1) as r", [attemptA]);
    assert.equal(full.answers_shown, true);
    assert.deepEqual(full.review[0].accepted, ["ans1"]);
    assert.equal(full.review[0].explanation, "because");
    const [{ r: sub }] = await rows(as("alice"), "select public.submit_attempt($1, '{}'::jsonb, '{}'::jsonb) as r", [attemptB]);
    assert.ok(sub.review.every((q) => !("accepted" in q)), "submit stays closed even when reveal is on");
    assert.equal((await rows(as("alice"), "select public.get_attempt_review($1) as r", [attemptB]))[0].r.review[2].accepted[0], "B");
  } finally {
    await db.query("update public.tests set show_answers = false where id = any($1)", [[T.readFull, T.readPart]]);
  }
});

test("full tests need exactly questions 1..40 with valid keys; part tests are unaffected", async () => {
  const bad = {
    "00000000-0000-0000-0000-0000000000c1": (() => { const k = keys40(); delete k["40"]; return k; })(), // 39 keys
    "00000000-0000-0000-0000-0000000000c2": { ...keys40(), 41: ["x"] }, // 41 keys
    "00000000-0000-0000-0000-0000000000c3": (() => { const k = keys40(); delete k["40"]; return { ...k, 0: ["x"] }; })(), // 40 keys, wrong ids
    "00000000-0000-0000-0000-0000000000c4": { ...keys40(), 7: [] }, // empty accepted list
    "00000000-0000-0000-0000-0000000000c5": { ...keys40(), 7: ["  "] }, // blank answer
    "00000000-0000-0000-0000-0000000000c6": { ...keys40(), 7: "ans7" }, // not an array
  };
  for (const [id, key] of Object.entries(bad)) {
    await db.query("insert into public.tests (id, slug, skill, module, mode, title, duration_min, question_count, published) values ($1, $2, 'reading', 'academic', 'full', 'bad', 60, 40, true)", [id, `bad-key-${id.slice(-2)}`]);
    await db.query("insert into public.test_keys (test_id, answers) values ($1, $2)", [id, JSON.stringify(key)]);
    await fails(run(as("alice"), "select public.start_attempt($1)", [id]), { code: "P0002", message: "test_not_ready" });
  }

  // since 06 a key cannot be broken after the start: it is frozen once an attempt exists
  const id = "00000000-0000-0000-0000-0000000000c7";
  await db.query("insert into public.tests (id, slug, skill, module, mode, title, duration_min, question_count, published) values ($1, 'later-broken', 'reading', 'academic', 'full', 'x', 60, 40, true)", [id]);
  await db.query("insert into public.test_keys (test_id, answers) values ($1, $2)", [id, JSON.stringify(keys40())]);
  await rows(as("alice"), "select public.start_attempt($1) as r", [id]);
  await fails(db.query("update public.test_keys set answers = answers - '40' where test_id = $1", [id]), { code: "55000", message: "test_in_use" });

  // part test with an odd key still starts
  const part = "00000000-0000-0000-0000-0000000000c8";
  await db.query("insert into public.tests (id, slug, skill, module, mode, title, duration_min, question_count, published) values ($1, 'odd-part', 'reading', 'academic', 'part', 'x', 20, 2, true)", [part]);
  await db.query("insert into public.test_keys (test_id, answers) values ($1, $2)", [part, JSON.stringify({ 5: ["a"], 6: [] })]);
  assert.ok((await rows(as("alice"), "select public.start_attempt($1) as r", [part]))[0].r.attempt_id);
});

test("submit rejects invalid answers and leaves the attempt open", async () => {
  const [{ r: s }] = await rows(as("bob"), "select public.start_attempt($1) as r", [T.readPart]);
  await fails(run(as("bob"), "select public.submit_attempt($1, '{\"9\":\"x\"}'::jsonb, '{}'::jsonb)", [s.attempt_id]), { code: "22023" });
  assert.equal((await rows({}, "select status from public.attempts where id=$1", [s.attempt_id]))[0].status, "in_progress");
});

test("band mapping: full tests use the right table and raw 0..40 edge cases", async () => {
  const cases = [
    [T.readFull, 0, 0.0], [T.readFull, 30, 7.0], [T.readFull, 39, 9.0], [T.readFull, 40, 9.0],
    [T.listenFull, 32, 7.5], [T.listenFull, 35, 8.0],
    [T.readGen, 34, 7.0], [T.readGen, 39, 8.5], [T.readGen, 40, 9.0],
  ];
  for (const [testId, k, band] of cases) {
    await db.query("delete from public.attempts where user_id=$1 and test_id=$2", [U.bob, testId]);
    const [{ r: s }] = await rows(as("bob"), "select public.start_attempt($1) as r", [testId]);
    const [{ r }] = await rows(as("bob"), "select public.submit_attempt($1, $2::jsonb, '{}'::jsonb) as r", [s.attempt_id, JSON.stringify(answers40(k))]);
    assert.equal(r.raw, k);
    assert.equal(Number(r.band), band, `test ${testId.slice(-2)} raw ${k}`);
  }
});

test("an open attempt past its deadline is expired by start_attempt and replaced", async () => {
  await db.query("delete from public.attempts where user_id=$1 and test_id=$2", [U.bob, T.readPart]);
  const [{ r: first }] = await rows(as("bob"), "select public.start_attempt($1) as r", [T.readPart]);
  await rows(as("bob"), "select public.save_draft($1, '{\"1\":\"true\"}'::jsonb, '{}'::jsonb, 1)", [first.attempt_id]);
  await db.query("update public.attempts set deadline_at = now() - interval '1 minute' where id=$1", [first.attempt_id]);
  const [{ r: second }] = await rows(as("bob"), "select public.start_attempt($1) as r", [T.readPart]);
  assert.notEqual(second.attempt_id, first.attempt_id);
  assert.equal(second.version, 1);
  const [old] = await rows({}, "select status, raw from public.attempts where id=$1", [first.attempt_id]);
  assert.deepEqual(old, { status: "expired", raw: 1 });
});

test("suspended and expired users cannot read their old attempts or review them", async () => {
  await db.query("insert into public.attempts (user_id, test_id, status, deadline_at, raw) values ($1,$2,'submitted', now(), 1)", [U.suspended, T.readPart]);
  assert.equal((await rows(as("suspended"), "select * from public.attempts")).length, 0);
  await fails(run(as("suspended"), "select public.get_attempt_review((select id from public.attempts where user_id=$1 limit 1))", [U.suspended]), { code: "42501" });
});

// ---- feedback and storage --------------------------------------------------------------------

test("feedback: students insert only for themselves", async () => {
  await run(as("alice"), "insert into public.feedback (test_id, message) values ($1, 'typo in question 3')", [T.readPart]);
  await fails(run(as("alice"), "insert into public.feedback (user_id, message) values ($1, 'spoof')", [U.bob]), { code: "42501" }); // user_id not grantable
  await fails(run(as("pending"), "insert into public.feedback (message) values ('hi')"), { code: "42501" });
  await fails(run(as("alice"), "insert into public.feedback (message) values ('   ')"), { code: "23514" });
  await fails(run(as("alice"), "update public.feedback set message='x'"), { code: "42501" });
  assert.equal((await rows(as("bob"), "select * from public.feedback")).length, 0);
  assert.equal((await rows(as("alice"), "select * from public.feedback")).length, 1);
  assert.equal((await rows(as("admin"), "select * from public.feedback")).length, 1);
});

test("audio objects: only active students, only published tests, only the audio bucket", async () => {
  const names = (who) => rows(as(who), "select bucket_id, name from storage.objects order by name");
  assert.deepEqual(await names("alice"), [{ bucket_id: "audio", name: "listen-full/s1.mp3" }]);
  assert.deepEqual(await names("pending"), []);
  assert.deepEqual(await names("suspended"), []);
  assert.deepEqual(await names("expired"), []);
  assert.deepEqual(await rows(ANON, "select * from storage.objects"), []);
  await fails(run(as("alice"), "insert into storage.objects (bucket_id, name) values ('audio','x/y.mp3')"), { code: "42501" });
  await run(as("alice"), "delete from storage.objects"); // no delete policy: RLS hides every row, nothing is deleted
  assert.equal((await rows({}, "select count(*)::int as n from storage.objects"))[0].n, 4);
});

test("the audio bucket is private with size and type limits", async () => {
  const [b] = await rows({}, "select public, file_size_limit::int as lim, allowed_mime_types from storage.buckets where id='audio'");
  assert.equal(b.public, false);
  assert.equal(b.lim, 10485760);
  assert.deepEqual(b.allowed_mime_types, ["audio/mpeg", "audio/mp4", "audio/aac"]);
});

// ---- hardening ---------------------------------------------------------------------------------

test("search_path tricks do not change what the functions read", async () => {
  await db.exec(`create schema evil; create table evil.attempts (like public.attempts including all); create table evil.profiles (like public.profiles including all);
    insert into evil.profiles (id, status) select id, 'active' from public.profiles; grant usage on schema evil to authenticated; grant all on all tables in schema evil to authenticated;`);
  const { rows: r } = await db.transaction(async (tx) => {
    await tx.exec("set local role authenticated");
    await tx.query("select set_config('request.jwt.claim.sub', $1, true)", [U.pending]);
    await tx.exec("set local search_path = evil, public");
    return tx.query("select public.is_active() as a");
  });
  assert.equal(r[0].a, false); // pending user stays inactive although evil.profiles says 'active'
});

// ---- migration 06: Reading levels, evidence, item responses, Guided Training --------------------
// Content comes from the real loader output for the QA fixtures (scripts/load-reading.mjs --fixtures).

const S = {}; // slug -> test id
const fx = (name) => S[`qa-run-${name}`];
const check = (who, testId, item, answer, evidence, ms = null) =>
  rows(as(who), "select public.check_item($1, $2, $3, $4::jsonb, $5) as r", [testId, item, answer, JSON.stringify(evidence), ms]).then(([x]) => x.r);
const responses = (where, params) => rows({}, `select item_id, kind, try_no, answer, evidence, correct, evidence_ok, error_code, first_ever, elapsed_ms from public.item_responses where ${where} order by created_at, item_id`, params);

test("06 load: the loader's fixture SQL runs on the migrated schema, and fixtures cannot be published", async () => {
  const repo = join(root, "..");
  const files = readdirSync(join(repo, "content", "fixtures")).map((f) => join("content", "fixtures", f));
  const out = spawnSync(process.execPath, [join(repo, "scripts", "load-reading.mjs"), "--fixtures", ...files], { encoding: "utf8", cwd: repo });
  assert.equal(out.status, 0, out.stderr);
  await db.exec(out.stdout);
  const loaded = await rows({}, "select slug, level, pool, published from public.tests where slug like 'qa-fixture-%' order by slug");
  assert.deepEqual(loaded.map((r) => [r.slug, r.level, r.pool, r.published]), [
    ["qa-fixture-l1-tfng", 1, "main", false], ["qa-fixture-l1-transfer", 1, "transfer", false],
    ["qa-fixture-l2-ynng", 2, "main", false], ["qa-fixture-l3-practice", 3, "main", false],
  ]);
  await fails(db.query("update public.tests set published = true where slug = 'qa-fixture-l1-tfng'"), { code: "23514" });
  await db.exec(out.stdout); // re-running an unused set updates it in place

  // The same SQL under another slug prefix (transfer links included) can be published and served.
  await db.exec(out.stdout.replaceAll("qa-fixture-", "qa-run-"));
  await db.query("update public.tests set published = true where slug like 'qa-run-%'");
  for (const r of await rows({}, "select slug, id from public.tests where slug like 'qa-run-%'")) S[r.slug] = r.id;
  assert.equal(Object.keys(S).length, 4);
  for (const id of Object.values(S)) assert.equal((await rows({}, "select private.key_ready($1) as ok", [id]))[0].ok, true);
});

test("06 item_responses: nobody writes directly; anon reaches nothing", async () => {
  const insert = "insert into public.item_responses (user_id, test_id, item_id, kind, correct, first_ever) values ($1, $2, '1', 'guided', true, true)";
  await fails(run(as("alice"), insert, [U.alice, fx("l1-tfng")]), { code: "42501" });
  await fails(run(as("admin"), insert, [U.admin, fx("l1-tfng")]), { code: "42501" });
  await fails(run(as("alice"), "update public.item_responses set correct = true"), { code: "42501" });
  await fails(run(as("alice"), "delete from public.item_responses"), { code: "42501" });
  await fails(run(ANON, "select public.check_item($1, '1', 'TRUE', '[\"A1\"]'::jsonb, null)", [fx("l1-tfng")]), { code: "42501" });
});

test("06 start_attempt: Level 1 and transfer-pool sets are refused, Level 2 returns its evidence", async () => {
  await fails(run(as("alice"), "select public.start_attempt($1)", [fx("l1-tfng")]), { code: "22023", message: "use_check_item" });
  await fails(run(as("alice"), "select public.start_attempt($1)", [fx("l1-transfer")]), { code: "22023", message: "use_check_item" });
  const [{ r }] = await rows(as("alice"), "select public.start_attempt($1) as r", [fx("l2-ynng")]);
  assert.deepEqual(r.evidence, {});
  assert.equal(r.remaining_s, 180 * 60);
});

test("06 check_item: a wrong first try returns only the hint", async () => {
  const r = await check("alice", fx("l1-tfng"), "1", "TRUE", ["A1"], 4200);
  assert.deepEqual(Object.keys(r).sort(), ["correct", "done", "hint", "try"]);
  assert.deepEqual([r.try, r.correct, r.done], [1, false, false]);
  assert.match(r.hint, /qualifier/);
  assert.ok(!/FALSE|A2|ERR-|logic/.test(JSON.stringify(r)), "no answer, evidence, code or explanation");
  assert.deepEqual(await responses("user_id = $1 and test_id = $2", [U.alice, fx("l1-tfng")]), [
    { item_id: "1", kind: "guided", try_no: 1, answer: "TRUE", evidence: ["A1"], correct: false, evidence_ok: false, error_code: "ERR-SEM-SCOP", first_ever: true, elapsed_ms: 4200 },
  ]);
});

test("06 check_item: the second try reveals the key and offers the unseen transfer item; no third try", async () => {
  const r = await check("alice", fx("l1-tfng"), "1", " false ", ["A3", "A2"]);
  assert.deepEqual([r.try, r.correct, r.done, r.evidence_ok, r.error_code], [2, true, true, true, null]);
  assert.deepEqual(r.accepted, ["FALSE"]);
  assert.deepEqual(r.key_evidence, ["A2"]);
  assert.deepEqual(r.given_evidence, ["A3", "A2"]);
  assert.equal(r.explain.logic, "QA logic 1.");
  assert.deepEqual(r.transfer, { test_id: fx("l1-transfer"), slug: "qa-run-l1-transfer", item_id: "1" });
  const [, second] = await responses("user_id = $1 and test_id = $2", [U.alice, fx("l1-tfng")]);
  assert.deepEqual([second.try_no, second.first_ever, second.correct], [2, false, true]);
  await fails(check("alice", fx("l1-tfng"), "1", "FALSE", ["A2"]), { code: "55000", message: "item_done" });
});

test("06 check_item: refuses a try after a right first try, foreign items, other levels, inactive users and bad input", async () => {
  const ng = await check("alice", fx("l1-tfng"), "2", "not given", ["B2"]); // NOT GIVEN item, key evidence B1, B2
  assert.deepEqual([ng.try, ng.correct, ng.evidence_ok], [1, true, true]);
  assert.equal(ng.transfer, null); // item 2 has no transfer link
  await fails(check("alice", fx("l1-tfng"), "2", "NOT GIVEN", ["B2"]), { code: "55000", message: "item_done" });
  await fails(check("alice", fx("l1-tfng"), "9", "TRUE", ["A1"]), { code: "P0002", message: "item_not_found" }); // item of another test
  await fails(check("alice", fx("l2-ynng"), "1", "YES", ["A1"]), { code: "22023", message: "not_guided" });
  await fails(check("alice", fx("l3-practice"), "1", "TRUE", ["A1"]), { code: "22023", message: "not_guided" });
  const [{ id: unpublished }] = await rows({}, "select id from public.tests where slug = 'qa-fixture-l1-tfng'");
  await fails(check("alice", unpublished, "1", "TRUE", ["A1"]), { code: "P0002", message: "test_not_found" });
  for (const who of ["pending", "suspended", "expired"]) await fails(check(who, fx("l1-tfng"), "1", "TRUE", ["A1"]), { code: "42501" });
  for (const ev of [[], ["A1", "A2", "A3"], ["Z9"], ["A1", "A1"], [7], "A1"]) {
    await fails(check("bob", fx("l1-tfng"), "1", "TRUE", ev), { code: "22023", message: "invalid_evidence" });
  }
  await fails(check("bob", fx("l1-tfng"), "1", "  ", ["A1"]), { code: "22023", message: "invalid_answers" });
  await fails(check("bob", fx("l1-tfng"), "1", "TRUE", ["A1"], -5), { code: "22023", message: "invalid_elapsed" });
  assert.equal((await responses("user_id = $1 and test_id = $2", [U.bob, fx("l1-tfng")])).length, 0, "refused tries store nothing");
});

test("06 transfer: stored as transfer with its timing, and not offered once answered", async () => {
  const t = await check("bob", fx("l1-transfer"), "1", "TRUE", ["A1"], 9000);
  assert.deepEqual([t.try, t.correct], [1, false]);
  const r = await check("bob", fx("l1-tfng"), "1", "FALSE", ["A2"]);
  assert.deepEqual([r.correct, r.transfer], [true, null]); // bob already answered the transfer item
  const [tr] = await responses("user_id = $1 and test_id = $2", [U.bob, fx("l1-transfer")]);
  assert.deepEqual([tr.kind, tr.elapsed_ms, tr.error_code, tr.first_ever], ["transfer", 9000, "ERR-SEM-SCOP", true]);
});

test("06 students read only their own item_responses; admin reads all", async () => {
  const who = async (name) => (await rows(as(name), "select distinct user_id from public.item_responses order by 1")).map((r) => r.user_id);
  assert.deepEqual(await who("alice"), [U.alice]);
  assert.deepEqual(await who("bob"), [U.bob]);
  assert.deepEqual(await who("suspended"), []);
  assert.deepEqual(await who("admin"), [U.alice, U.bob]);
});

let l2Attempt;
test("06 submit: one response per item with error codes and evidence judgement; review only after close", async () => {
  const [{ r: s }] = await rows(as("alice"), "select public.start_attempt($1) as r", [fx("l2-ynng")]);
  l2Attempt = s.attempt_id;
  const answers = { 1: "YES", 2: "YES", 3: "NOT GIVEN" }; // 4 left blank
  const evidence = { 1: ["A1"], 2: ["A3"], 3: ["A3", "A4"] };
  const save = (ans, ev, v) => rows(as("alice"), "select public.save_draft($1, $2::jsonb, $3::jsonb, $4) as r", [l2Attempt, JSON.stringify(ans), JSON.stringify(ev), v]);
  for (const ev of [{ 1: ["A1", "A2", "A3"] }, { 1: ["Z1"] }, { 9: ["A1"] }, { 1: "A1" }, []]) await fails(save(answers, ev, 1), { code: "22023" });
  await fails(save(answers, { 1: ["A1"], pad: "x".repeat(11000) }, 1), { code: "22023", message: "evidence_too_large" });
  assert.equal((await save(answers, evidence, 1))[0].r.version, 2);
  assert.deepEqual((await rows(as("alice"), "select public.start_attempt($1) as r", [fx("l2-ynng")]))[0].r.evidence, evidence); // resume brings evidence back
  await fails(run(as("alice"), "select public.get_attempt_review($1)", [l2Attempt]), { code: "55000", message: "attempt_not_closed" });

  const [{ r }] = await rows(as("alice"), "select public.submit_attempt($1, $2::jsonb, $3::jsonb) as r", [l2Attempt, JSON.stringify(answers), JSON.stringify(evidence)]);
  assert.deepEqual([r.status, r.raw, r.total, r.band, r.answers_shown], ["submitted", 2, 4, null, true]);
  assert.deepEqual(r.review.map((q) => [q.id, q.correct, q.evidence_ok, q.error_code]), [
    ["1", true, true, null], ["2", false, false, "ERR-STN-SRC"], ["3", true, true, null], ["4", false, false, null],
  ]);
  assert.deepEqual([r.review[1].accepted, r.review[1].key_evidence, r.review[1].given_evidence, r.review[1].type], [["NO"], ["A2"], ["A3"], "ynng"]);
  assert.ok(r.review[1].explain.logic && r.review[1].explanation);
  assert.deepEqual((await rows(as("alice"), "select public.get_attempt_review($1) as r", [l2Attempt]))[0].r, r);

  const stored = await responses("attempt_id = $1", [l2Attempt]);
  assert.deepEqual(stored.map((x) => [x.item_id, x.kind, x.answer, x.error_code, x.first_ever]), [
    ["1", "set", "YES", null, true], ["2", "set", "YES", "ERR-STN-SRC", true], ["3", "set", "NOT GIVEN", null, true], ["4", "set", null, null, true],
  ]);
  await rows(as("alice"), "select public.submit_attempt($1, '{}'::jsonb, '{}'::jsonb)", [l2Attempt]); // idempotent
  assert.equal((await responses("attempt_id = $1", [l2Attempt])).length, 4);
});

test("06 Level 3 takes no evidence; its responses have no evidence judgement", async () => {
  const [{ r: s }] = await rows(as("bob"), "select public.start_attempt($1) as r", [fx("l3-practice")]);
  assert.equal(s.remaining_s, 20 * 60);
  await fails(run(as("bob"), "select public.save_draft($1, '{}'::jsonb, '{\"1\":[\"A1\"]}'::jsonb, 1)", [s.attempt_id]), { code: "22023", message: "invalid_evidence" });
  const [{ r }] = await rows(as("bob"), "select public.submit_attempt($1, $2::jsonb, '{}'::jsonb) as r", [s.attempt_id, JSON.stringify({ 1: "TRUE", 8: "vii", 9: "i" })]);
  assert.equal(r.raw, 1);
  const stored = await responses("attempt_id = $1", [s.attempt_id]);
  assert.equal(stored.length, 12);
  assert.ok(stored.every((x) => x.evidence_ok === null));
  assert.deepEqual(stored.filter((x) => ["8", "9"].includes(x.item_id)).map((x) => x.error_code), ["ERR-HDG-WORD", "ERR-NAV-SKIM"]); // own code, then default
});

test("06 Headings evidence: only sentences of the matched paragraph, judged against the key", async () => {
  // The Level 3 fixture's content at Level 2, so evidence is collected for its Headings items.
  const [{ id }] = await rows({}, `insert into public.tests (slug, skill, module, mode, level, title, duration_min, question_count, published, content)
    select 'qa-run-l2-headings', skill, module, mode, 2, title, 180, question_count, true, content from public.tests where id = $1 returning id`, [fx("l3-practice")]);
  await db.query("insert into public.test_keys (test_id, answers, explanations, meta) select $1, answers, explanations, meta from public.test_keys where test_id = $2", [id, fx("l3-practice")]);
  const [{ r: s }] = await rows(as("bob"), "select public.start_attempt($1) as r", [id]);
  const save = (ev) => rows(as("bob"), "select public.save_draft($1, '{}'::jsonb, $2::jsonb, 1)", [s.attempt_id, JSON.stringify(ev)]);
  await fails(save({ 8: ["C1"] }), { code: "22023", message: "invalid_evidence" }); // item 8 matches paragraph B
  const evidence = { 8: ["B2"], 9: ["C2", "C1"], 1: ["B1"] }; // TFNG item 1 may cite any sentence
  await save(evidence);
  const [{ r }] = await rows(as("bob"), "select public.submit_attempt($1, $2::jsonb, $3::jsonb) as r", [s.attempt_id, JSON.stringify({ 8: "ii", 9: "iii" }), JSON.stringify(evidence)]);
  const byId = Object.fromEntries(r.review.map((q) => [q.id, q]));
  assert.deepEqual([byId[8].correct, byId[8].evidence_ok], [true, false]); // key evidence B1
  assert.deepEqual([byId[9].correct, byId[9].evidence_ok], [true, true]);
  assert.deepEqual([byId[1].evidence_ok, byId[2].evidence_ok], [false, false]);
});

test("06 metrics: a retake after seeing the answers keeps the first-response figures", async () => {
  const metrics = async (who) => (await rows(as(who), `select count(*)::int as n, count(*) filter (where correct)::int as ok,
      count(*) filter (where evidence_ok is not null)::int as ev_n, count(*) filter (where evidence_ok)::int as ev_ok
    from public.item_responses where first_ever and test_id = $1`, [fx("l2-ynng")]))[0];
  const before = await metrics("alice");
  assert.deepEqual(before, { n: 4, ok: 2, ev_n: 4, ev_ok: 2 });
  const [{ r: s }] = await rows(as("alice"), "select public.start_attempt($1) as r", [fx("l2-ynng")]);
  assert.notEqual(s.attempt_id, l2Attempt);
  const all = { 1: "YES", 2: "NO", 3: "NOT GIVEN", 4: "YES" };
  const ev = { 1: ["A1"], 2: ["A2"], 3: ["A3"], 4: ["A4"] };
  const [{ r }] = await rows(as("alice"), "select public.submit_attempt($1, $2::jsonb, $3::jsonb) as r", [s.attempt_id, JSON.stringify(all), JSON.stringify(ev)]);
  assert.equal(r.raw, 4);
  assert.deepEqual(await metrics("alice"), before);
  assert.equal((await rows(as("alice"), "select count(*)::int as n from public.item_responses where test_id = $1", [fx("l2-ynng")]))[0].n, 8);
});

test("06 frozen content: a used test and its key cannot change, publishing still can", async () => {
  const id = fx("l2-ynng");
  await fails(db.query("update public.tests set title = 'changed' where id = $1", [id]), { code: "55000", message: "test_in_use" });
  await fails(db.query("update public.tests set content = '{}'::jsonb where id = $1", [id]), { code: "55000" });
  await fails(db.query("update public.test_keys set meta = '{}'::jsonb where test_id = $1", [id]), { code: "55000" });
  await fails(db.query("delete from public.test_keys where test_id = $1", [id]), { code: "55000" });
  await fails(db.query("update public.test_keys set explanations = '{}'::jsonb where test_id = $1", [fx("l1-tfng")]), { code: "55000" }); // used through check_item only
  await db.query("update public.tests set published = false where id = $1", [id]);
  await db.query("update public.tests set published = true, show_answers = true where id = $1", [id]);
  await db.query("update public.tests set title = 'still editable' where slug = 'qa-fixture-l2-ynng'"); // unused copy
});

test("06 readiness: leveled tests need meta with evidence for every item, and hints at Level 1", async () => {
  const add = async (slug, level, meta) => {
    const [{ id }] = await rows({}, `insert into public.tests (slug, skill, module, mode, level, title, duration_min, question_count, published)
      values ($1, 'reading', 'academic', 'part', $2, 'x', 180, 1, true) returning id`, [slug, level]);
    await db.query("insert into public.test_keys (test_id, answers, meta) values ($1, '{\"1\":[\"TRUE\"]}', $2)", [id, JSON.stringify(meta)]);
    return id;
  };
  const noHint = await add("ready-l1-nohint", 1, { 1: { evidence: ["A1"], hint: " " } });
  await fails(check("alice", noHint, "1", "TRUE", ["A1"]), { code: "P0002", message: "test_not_ready" });
  const noMeta = await add("ready-l2-nometa", 2, {});
  await fails(run(as("alice"), "select public.start_attempt($1)", [noMeta]), { code: "P0002", message: "test_not_ready" });
  const noEvidence = await add("ready-l2-noev", 2, { 1: { evidence: [] } });
  await fails(run(as("alice"), "select public.start_attempt($1)", [noEvidence]), { code: "P0002", message: "test_not_ready" });
  await fails(db.query("insert into public.tests (slug, skill, module, mode, level, pool, title, duration_min, question_count) values ('bad-pool', 'reading', 'academic', 'part', 2, 'transfer', 'x', 180, 1)"), { code: "23514" });
});
