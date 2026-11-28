// Content validator, splitter and SQL generator tests (no network, no hosted database).
//   npm run test:content
// QA fixtures live in content/fixtures and are used ONLY here and in later PGlite tests.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { PGlite } from "@electric-sql/pglite";
import { taxonomy, validateSets, splitSet, assertNoPrivate, toSql, sqlText, sqlJson, isFixture, PRIVATE_FIELDS } from "./load-reading.mjs";

const root = join(import.meta.dirname, "..");
const fixtureDir = join(root, "content", "fixtures");
const fixtureFiles = readdirSync(fixtureDir).filter((f) => f.endsWith(".json")).sort();
const load = () => fixtureFiles.map((file) => ({ file, set: JSON.parse(readFileSync(join(fixtureDir, file), "utf8")) }));
const L1 = "qa-fixture-l1-tfng.json", TR = "qa-fixture-l1-transfer.json", L2 = "qa-fixture-l2-ynng.json", L3 = "qa-fixture-l3-practice.json";

/** Errors after changing one fixture (all fixtures validated together, fixtures allowed). */
function errorsAfter(file, mutate) {
  const entries = load();
  mutate(entries.find((e) => e.file === file).set, entries);
  return validateSets(entries, { allowFixtures: true });
}
/** Asserts at least one error carries `tag` and, optionally, mentions `text`. */
function expectError(errors, tag, text) {
  const hit = errors.find((e) => e.startsWith(`[${tag}]`) && (!text || e.includes(text)));
  assert.ok(hit, `expected a [${tag}] error${text ? ` mentioning ${text}` : ""}, got:\n${errors.join("\n") || "(none)"}`);
}
const items = (set, g = 0) => set.groups[g].items;

// ---- valid content ------------------------------------------------------------------------------

test("all QA fixtures are valid together, including the cross-file transfer link", () => {
  assert.deepEqual(validateSets(load(), { allowFixtures: true }), []);
});

test("QA fixtures are refused unless explicitly allowed for tests", () => {
  const errors = validateSets(load());
  assert.equal(errors.filter((e) => e.startsWith("[fixture]")).length, fixtureFiles.length);
  assert.ok(load().every(({ set }) => isFixture(set)));
});

test("evidence: the key may list up to 3 ids, separate from the 2-sentence student limit", () => {
  assert.equal(taxonomy.evidence.student_select_max, 2);
  assert.equal(taxonomy.evidence.key_ids_max, 3);
  assert.deepEqual(errorsAfter(L1, (s) => { items(s)[0].evidence = ["A1", "A2", "A3"]; }), []); // 3 > student max, still a valid key
  expectError(errorsAfter(L1, (s) => { items(s)[0].evidence = ["A1", "A2", "A3", "B1"]; }), "evidence", "1-3");
});

// ---- one failing case per validator check ----------------------------------------------------------

test("1. required set fields", () => {
  expectError(errorsAfter(L1, (s) => { s.schema = "qazscore.reading/0"; }), "required", "schema");
  expectError(errorsAfter(L1, (s) => { s.slug = "Bad Slug"; }), "required", "slug");
  expectError(errorsAfter(L1, (s) => { s.level = 4; }), "required", "level");
  expectError(errorsAfter(L1, (s) => { s.pool = "archive"; }), "required", "pool");
  expectError(errorsAfter(L1, (s) => { s.domain = "biology"; }), "required", "domain");
  expectError(errorsAfter(L1, (s) => { s.title = ""; }), "required", "title");
  expectError(errorsAfter(L3, (s) => { s.duration_min = 60; }), "required", "duration_min");
  expectError(errorsAfter(L1, (s) => { s.duration_min = 20; }), "required", "duration_min");
  expectError(errorsAfter(L1, (s) => { items(s)[0].evidance = ["A1"]; }), "required", "evidance");
});

test("2. item count per level", () => {
  expectError(errorsAfter(L2, (s) => { items(s).pop(); }), "item_count", "4-6");
  expectError(errorsAfter(L1, (s) => { for (const n of ["3", "4"]) items(s).push({ ...structuredClone(items(s)[1]), id: n }); }), "item_count", "1-3");
  expectError(errorsAfter(L3, (s) => { items(s, 1).pop(); }), "item_count", "12-14");
});

test("3. duplicate and unknown ids", () => {
  expectError(errorsAfter(L1, (s) => { items(s)[1].id = "1"; }), "ids", "duplicate item id");
  expectError(errorsAfter(L1, (s) => { s.passage.paragraphs[1].sentences[0].id = "A1"; }), "ids", "duplicate sentence id");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[0].paragraph = "Z"; }), "ids", "paragraph");
  expectError(errorsAfter(L2, (s, all) => { s.slug = all.find((e) => e.file === L1).set.slug; }), "ids", "also used by");
});

test("4. answer must be a valid option for the type", () => {
  expectError(errorsAfter(L1, (s) => { items(s)[0].answer = "YES"; }), "answer");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[0].answer = "ix"; }), "answer");
});

test("5. error codes on wrong options", () => {
  expectError(errorsAfter(L1, (s) => { delete items(s)[0].option_errors.TRUE; }), "option_errors", "missing a code for wrong option TRUE");
  expectError(errorsAfter(L1, (s) => { items(s)[0].option_errors.FALSE = "ERR-SEM-PARA"; }), "option_errors", "correct answer");
  expectError(errorsAfter(L1, (s) => { items(s)[0].option_errors.TRUE = "ERR-MADE-UP"; }), "option_errors", "unknown code");
  expectError(errorsAfter(L1, (s) => { items(s)[0].option_errors.TRUE = "ERR-NAV-SKIM"; }), "option_errors", "not used for tfng");
  expectError(errorsAfter(L3, (s) => { delete items(s, 1)[0].option_errors.default; }), "option_errors", "default");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[0].option_errors.ii = "ERR-HDG-ADJ"; }), "option_errors", "correct answer");
});

test("6. answer-key evidence", () => {
  expectError(errorsAfter(L1, (s) => { items(s)[0].evidence = []; }), "evidence", "1-3");
  expectError(errorsAfter(L1, (s) => { items(s)[0].evidence = ["Z9"]; }), "evidence", "unknown sentence id");
  expectError(errorsAfter(L1, (s) => { items(s)[0].evidence = ["A1", "A1"]; }), "evidence", "duplicate");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[0].evidence = ["C1"]; }), "evidence", "outside paragraph B");
});

test("7. sub-skill must exist and fit the type", () => {
  expectError(errorsAfter(L1, (s) => { items(s)[0].subskill = "SK-MADE-UP"; }), "subskill", "unknown");
  expectError(errorsAfter(L1, (s) => { items(s)[0].subskill = "SK-MAIN"; }), "subskill", "not used for tfng");
  expectError(errorsAfter(L1, (s) => { items(s)[0].subskill = "SK-STANCE"; }), "subskill", "not used for tfng");
});

test("8. hints: required at Level 1, never giving the answer or quoting evidence", () => {
  expectError(errorsAfter(L1, (s) => { delete items(s)[0].hint; }), "hint", "Level 1");
  expectError(errorsAfter(L1, (s) => { items(s)[0].hint = "QA hint: it is FALSE."; }), "hint", "names the answer FALSE");
  expectError(errorsAfter(L1, (s) => { items(s)[1].hint = "QA hint: NOT GIVEN here."; }), "hint", "NOT GIVEN");
  expectError(errorsAfter(L1, (s) => {
    s.passage.paragraphs[0].sentences[1].text = "Glaciers in the north retreated mainly because of warmer air.";
    items(s)[0].hint = "Read again: glaciers in the north retreated mainly because of it.";
  }), "hint", "quotes evidence sentence A2");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[0].hint = "Think of QA heading ii."; }), "hint", "repeats the correct heading");
  assert.deepEqual(errorsAfter(L2, (s) => { delete items(s)[0].hint; }), []); // Level 2 needs no hint
});

test("9. explanation", () => {
  expectError(errorsAfter(L1, (s) => { delete items(s)[0].explain.logic; }), "explain", "logic");
  expectError(errorsAfter(L1, (s) => { items(s)[0].explain.paraphrase = [["only one side"]]; }), "explain", "paraphrase");
});

test("10. matching headings groups", () => {
  expectError(errorsAfter(L3, (s) => { s.groups[1].headings = s.groups[1].headings.slice(0, 5); items(s, 1)[0].option_errors = { default: "ERR-NAV-SKIM" }; }), "headings", "more headings than items");
  expectError(errorsAfter(L3, (s) => { items(s, 1)[1].answer = "ii"; }), "headings", "already the answer");
  expectError(errorsAfter(L1, (s) => { s.groups[0].headings = []; }), "headings", "only Matching Headings");
});

test("11. transfer links are checked across all supplied files", () => {
  expectError(errorsAfter(L1, (s) => { items(s)[0].transfer_to = "qa-fixture-missing#1"; }), "transfer", "no supplied file");
  expectError(errorsAfter(L1, (s) => { items(s)[0].transfer_to = "qa-fixture-l1-transfer#9"; }), "transfer", "no item 9");
  expectError(errorsAfter(L1, (s) => { items(s)[0].transfer_to = "qa-fixture-l1-tfng#2"; }), "transfer", "different passage");
  expectError(errorsAfter(L1, (s) => { items(s)[0].transfer_to = "qa-fixture-l2-ynng#1"; }), "transfer", "transfer pool");
  expectError(errorsAfter(TR, (s) => { items(s)[0].subskill = "SK-LOC"; }), "transfer", "sub-skill");
  expectError(errorsAfter(TR, (s) => { items(s)[0].option_errors = { TRUE: "ERR-SEM-PARA", "NOT GIVEN": "ERR-LOG-INFR" }; }), "transfer", "shares no error code");
  expectError(errorsAfter(L2, (s) => { items(s)[0].transfer_to = "qa-fixture-l1-transfer#1"; }), "transfer", "only Level 1 main-pool");
  expectError(errorsAfter(TR, (s) => { s.level = 2; }), "transfer", "must be Level 1");
  // The transfer target exists only in another file: validating the source alone must fail.
  const alone = load().filter((e) => e.file === L1);
  expectError(validateSets(alone, { allowFixtures: true }), "transfer", "no supplied file");
});

test("12. rights", () => {
  expectError(errorsAfter(L1, (s) => { delete s.rights; }), "rights");
  expectError(errorsAfter(L1, (s) => { s.rights = { kind: "licensed", author: "QA fixture" }; }), "rights", "source");
});

test("13. no private field can reach public content", () => {
  for (const { set } of load()) {
    const { content } = splitSet(set);
    const json = JSON.stringify(content);
    for (const f of PRIVATE_FIELDS) assert.ok(!json.includes(`"${f}"`), `${set.slug}: content contains ${f}`);
    for (const g of content.groups) for (const it of g.items) assert.deepEqual(Object.keys(it).sort(), g.type === "headings" ? ["id", "paragraph"] : ["id", "stem"]);
  }
  assert.throws(() => assertNoPrivate({ groups: [{ items: [{ id: "1", hint: "x" }] }] }), /private_leak/);
});

test("passage and heading objects reject every unknown field (no silent stripping)", () => {
  expectError(errorsAfter(L1, (s) => { s.passage.paragraphs[0].sentences[0].note = "answer to item 1 is FALSE"; }), "unknown_field", "sentence A1.note");
  expectError(errorsAfter(L3, (s) => { s.groups[1].headings[0].correct = true; }), "unknown_field", "heading i.correct");
  expectError(errorsAfter(L1, (s) => { s.passage.paragraphs[0].teacher = "x"; }), "unknown_field", "paragraph A.teacher");
  expectError(errorsAfter(L1, (s) => { s.passage.source = "x"; }), "unknown_field", "passage.source");
  // Valid passages and headings still pass.
  assert.deepEqual(validateSets(load(), { allowFixtures: true }), []);
});

test("splitSet rebuilds public content from allow-lists even if validation was skipped", () => {
  const l1 = load().find((e) => e.file === L1).set;
  l1.passage.paragraphs[0].sentences[0].note = "answer to item 1 is FALSE";
  l1.passage.paragraphs[0].teacher = "secret";
  l1.passage.source = "secret";
  const l3 = load().find((e) => e.file === L3).set;
  l3.groups[1].headings[0].correct = true;
  for (const set of [l1, l3]) {
    const { content } = splitSet(set);
    const json = JSON.stringify(content);
    for (const leak of ["answer to item 1", "\"note\"", "\"teacher\"", "\"source\"", "\"correct\""]) assert.ok(!json.includes(leak), `${set.slug}: ${leak} leaked`);
    assert.deepEqual(Object.keys(content.passage).sort(), ["id", "paragraphs", "title"]);
    for (const para of content.passage.paragraphs) {
      assert.deepEqual(Object.keys(para).sort(), ["id", "sentences"]);
      for (const s of para.sentences) assert.deepEqual(Object.keys(s).sort(), ["id", "text"]);
    }
    for (const g of content.groups) for (const h of g.headings ?? []) assert.deepEqual(Object.keys(h).sort(), ["id", "text"]);
  }
});

test("placeholders and unsafe text are rejected", () => {
  const template = JSON.parse(readFileSync(join(root, "content", "template.json"), "utf8"));
  const errors = validateSets([{ file: "template.json", set: template }]);
  expectError(errors, "placeholder", "slug");
  expectError(errors, "placeholder", "WRONG OPTION 1");
  expectError(errorsAfter(L1, (s) => { items(s)[0].stem = "QA statement \u0000 with NUL."; }), "text", "NUL");
});

// ---- split and SQL ---------------------------------------------------------------------------------

test("split keeps today's answers shape and puts everything else in meta", () => {
  const set = load().find((e) => e.file === L1).set;
  const { answers, explanations, meta } = splitSet(set);
  assert.deepEqual(answers, { 1: ["FALSE"], 2: ["NOT GIVEN"] });
  assert.equal(explanations[1], "QA logic 1.");
  assert.deepEqual(Object.keys(meta[1]).sort(), ["evidence", "explain", "hint", "option_errors", "subskill", "transfer_to", "type"]);
  assert.equal(meta[1].transfer_to, "qa-fixture-l1-transfer#1");
  assert.equal(meta[2].transfer_to, null);
});

test("SQL literals escape quotes and serialize JSON safely", () => {
  assert.equal(sqlText("it's"), "'it''s'");
  assert.equal(sqlText("a\\b"), "'a\\b'"); // backslashes are literal with standard_conforming_strings
  assert.equal(sqlJson({ q: "it's \"x\"" }), `'{"q":"it''s \\"x\\""}'::jsonb`);
});

test("generated SQL round-trips every fixture through Postgres unchanged (PGlite, stub tables)", async () => {
  const db = new PGlite();
  // Stub of only the columns the generated SQL writes (migration 06 adds level, pool and meta for real).
  await db.exec(`
    create table public.tests (id uuid primary key default gen_random_uuid(), slug text unique not null, skill text, module text, mode text,
      level int, pool text, title text, duration_min int, question_count int, published boolean, content jsonb);
    create table public.test_keys (test_id uuid primary key references public.tests (id), answers jsonb, explanations jsonb, meta jsonb);`);
  const sets = load().map((e) => e.set);
  await db.exec(`begin;\n${sets.map((s) => toSql(s)).join("\n")}\ncommit;`);
  await db.exec(`begin;\n${sets.map((s) => toSql(s)).join("\n")}\ncommit;`); // re-running updates in place
  for (const set of sets) {
    const split = splitSet(set);
    const { rows } = await db.query(
      "select t.level, t.pool, t.mode, t.published, t.duration_min, t.question_count, t.content, k.answers, k.explanations, k.meta from public.tests t join public.test_keys k on k.test_id = t.id where t.slug = $1",
      [set.slug]);
    assert.equal(rows.length, 1, set.slug);
    const r = rows[0];
    assert.deepEqual([r.level, r.pool, r.mode, r.published], [set.level, set.pool, "part", false]);
    assert.equal(r.duration_min, set.level === 3 ? 20 : 180);
    assert.equal(r.question_count, set.groups.reduce((n, g) => n + g.items.length, 0));
    assert.deepEqual(r.content, split.content);
    assert.deepEqual(r.answers, split.answers);
    assert.deepEqual(r.explanations, split.explanations);
    assert.deepEqual(r.meta, split.meta);
  }
  const { rows: [{ text }] } = await db.query("select content #>> '{passage,paragraphs,0,sentences,1,text}' as text from public.tests where slug = 'qa-fixture-l1-tfng'");
  assert.equal(text, "QA sentence with an apostrophe: it's here and 'quoted'.");
  assert.equal((await db.query("select count(*)::int as n from public.tests")).rows[0].n, sets.length);
});

// ---- command line ----------------------------------------------------------------------------------

const cli = (...args) => spawnSync(process.execPath, [join(root, "scripts", "load-reading.mjs"), ...args], { encoding: "utf8", cwd: root });

test("CLI: fixtures print SQL only with --fixtures; the template is rejected", () => {
  const fixtures = fixtureFiles.map((f) => join("content", "fixtures", f));
  const ok = cli("--fixtures", ...fixtures);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /QA FIXTURES: for local PGlite tests only/);
  assert.match(ok.stdout, /^begin;$/m);
  const refused = cli(...fixtures);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /\[fixture\]/);
  assert.equal(refused.stdout, "");
  const template = cli(join("content", "template.json"));
  assert.equal(template.status, 1);
  assert.match(template.stderr, /\[placeholder\]/);
  assert.equal(template.stdout, "");
});
