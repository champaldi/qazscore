// Theory checker: node --test scripts/check-theory.test.mjs
// Uses the real content/taxonomy.json (read only) and synthetic pages and sets built here.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { SECTIONS, checkTheory, parsePage } from "./check-theory.mjs";
import { taxonomy } from "./load-reading.mjs";

const root = join(import.meta.dirname, "..");

/** Page text from front matter fields and a body. */
const page = (fm, body = FULL) =>
  `---\n${Object.entries(fm).map(([k, v]) => `${k}: ${Array.isArray(v) ? `[${v.join(", ")}]` : v}`).join("\n")}\n---\n${body}`;
const FULL = SECTIONS.map((s) => `## ${s}\n\nТекст раздела.\n`).join("\n");
const skill = (id, code, covers, over = {}) => ({
  file: `skills/${id}.md`,
  text: page({ id, kind: "skill", code, types: ["tfng"], covers, related: [], practice: [], status: "draft", title: "Навык", ...over.fm }, over.body),
});
const typePage = { file: "types/tfng.md", text: page({ id: "tfng", kind: "type", types: ["tfng"], related: [], practice: [], status: "draft", title: "TRUE / FALSE / NOT GIVEN" }) };

// Practice sets: the Level 1 QA fixtures under real-looking slugs and author (fixtures themselves are refused).
// Item 1 (SK-SCOPE) of every practice set links to item 1 of the transfer set, which is on another passage.
const read = (name) => JSON.parse(readFileSync(join(root, "content", "fixtures", name), "utf8"));
const fixture = read("qa-fixture-l1-tfng.json");
const realLooking = (src, slug, over) => ({ ...structuredClone(src), slug, title: "Practice", rights: { kind: "original", author: "Test author" }, ...over });
const practiceSet = (slug, over = {}) => {
  const set = realLooking(fixture, slug, over);
  for (const it of set.groups?.[0]?.items ?? []) if (it.transfer_to) it.transfer_to = "l1-transfer-a#1";
  return { file: `${slug}.json`, set };
};
const TRANSFER = { file: "l1-transfer-a.json", set: realLooking(read("qa-fixture-l1-transfer.json"), "l1-transfer-a") };
const SETS = [practiceSet("l1-scope-a"), practiceSet("l1-scope-b"), TRANSFER];
const scopePage = (status) =>
  skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { fm: { status, related: ["tfng"], practice: ["l1-scope-a", "l1-scope-b"] } });

/** The confirmed TFNG error-code -> skill mapping, read from its only written copy in content/theory/README.md. */
const readme = readFileSync(join(root, "content", "theory", "README.md"), "utf8");
const mappingSection = readme.slice(readme.indexOf("## Error code to skill mapping"), readme.indexOf("\n## ", readme.indexOf("## Error code to skill mapping") + 5));
const CONFIRMED_TFNG = Object.fromEntries(
  [...mappingSection.matchAll(/^\| `(SK-[A-Z]+)`[^|]*\| (.+) \|$/gm)].map((m) => [m[1], [...m[2].matchAll(/`(ERR-[A-Z-]+)`/g)].map((x) => x[1])]));
const proposedPages = () => Object.entries(CONFIRMED_TFNG).map(([code, covers]) => skill(code.toLowerCase(), code, covers));
const coverage = (r) => [...r.errors, ...r.warnings].filter((x) => x.startsWith("[coverage]"));
const has = (list, re) => assert.ok(list.some((x) => re.test(x)), `expected ${re} in:\n  ${list.join("\n  ")}`);

// ---- taxonomy ---------------------------------------------------------------------------------------

test("the confirmed TFNG mapping in the README matches content/taxonomy.json and covers every TFNG code once", () => {
  const tfngCodes = Object.entries(taxonomy.errors).filter(([c, e]) => c !== "ERR-UNCL" && e.types.includes("tfng")).map(([c]) => c).sort();
  assert.deepEqual(Object.values(CONFIRMED_TFNG).flat().sort(), tfngCodes);
  // the three mappings confirmed explicitly on 29 Nov 2026
  assert.ok(CONFIRMED_TFNG["SK-PARA"].includes("ERR-SEM-PARA"));
  assert.ok(CONFIRMED_TFNG["SK-CONTRA"].includes("ERR-LOG-NGF"));
  assert.ok(CONFIRMED_TFNG["SK-SILENCE"].includes("ERR-LOG-FNG"));
  for (const [sk, codes] of Object.entries(CONFIRMED_TFNG)) {
    assert.ok(taxonomy.subskills[sk]?.types.includes("tfng"), sk);
    for (const c of codes) assert.ok(taxonomy.errors[c].types.includes("tfng"), c);
  }
  const r = checkTheory(proposedPages());
  assert.deepEqual(r.errors, []);
  assert.deepEqual(coverage(r), []);
});

// ---- valid pages ------------------------------------------------------------------------------------

test("a draft may be incomplete: empty practice, missing sections and unwritten related pages are warnings", () => {
  const draft = skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { fm: { related: ["sk-contra"] }, body: "## Цель\n\nНаучиться замечать слова-ограничители.\n" });
  const r = checkTheory([draft]);
  assert.deepEqual(r.errors, []);
  has(r.warnings, /sections missing: Суть, Как решать/);
  has(r.warnings, /related: no theory page with id sk-contra/);
});

test("a reviewed page with all sections, valid links and two Level 1 practice sets passes", () => {
  const r = checkTheory([scopePage("reviewed"), typePage], SETS);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings.filter((w) => !w.startsWith("[coverage]")), []);
});

test("trap pages need covered codes and practice items that carry one of them", () => {
  const trap = (practice) => ({ file: "traps/false-vs-not-given.md", text: page({ id: "false-vs-not-given", kind: "trap", types: ["tfng"], covers: ["ERR-LOG-FNG", "ERR-LOG-NGF"], related: [], practice, status: "reviewed", title: "FALSE или NOT GIVEN" }) });
  assert.deepEqual(checkTheory([trap(["l1-scope-a", "l1-scope-b"])], SETS).errors, []); // fixture item 1 has ERR-LOG-NGF
  const noTrap = practiceSet("l1-other");
  noTrap.set.groups[0].items.forEach((it) => (it.option_errors = it.answer === "FALSE" ? { TRUE: "ERR-SEM-SCOP", "NOT GIVEN": "ERR-SEM-MISS" } : { TRUE: "ERR-LOG-INFR", FALSE: "ERR-SEM-SCOP" }));
  has(checkTheory([trap(["l1-scope-a", "l1-other"])], [...SETS, noTrap]).errors, /practice l1-other: no item has a wrong option with one of this page's error codes/);
  has(checkTheory([{ file: "traps/t.md", text: page({ id: "t", kind: "trap", types: ["tfng"], covers: [], related: [], practice: [], status: "draft", title: "Ловушка" }) }]).errors, /covers: a trap page names/);
});

// ---- reviewed requirements ----------------------------------------------------------------------------

test("reviewed pages: every section, valid related links and at least two practice sets are required", () => {
  const body = FULL.replace("## Пример\n\nТекст раздела.\n", "").replace("## Суть\n\nТекст раздела.\n", "## Суть\n\n");
  const r = checkTheory([skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { fm: { status: "reviewed", related: ["nope"], practice: ["l1-scope-a"] }, body })], SETS);
  has(r.errors, /sections missing: Пример/);
  has(r.errors, /sections empty: Суть/);
  has(r.errors, /related: no theory page with id nope/);
  has(r.errors, /needs at least 2 valid Level 1 main-pool sets, found 1/);
});

// ---- mappings -------------------------------------------------------------------------------------------

test("missing mappings are reported for each uncovered TFNG code, and fail with --strict", () => {
  const pages = proposedPages().filter((p) => !p.file.includes("sk-rel"));
  const r = checkTheory(pages);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(coverage(r), ["[coverage] ERR-SEM-REL (Relationship misread) is not covered by any skill page"]);
  has(checkTheory(pages, [], { strict: true }).errors, /\[strict\] \[coverage\] ERR-SEM-REL/);
  assert.equal(coverage(checkTheory([])).length, 8); // nothing written yet: all eight TFNG codes
});

test("duplicate mappings are an error naming both pages; trap pages do not count as owners", () => {
  const pages = [...proposedPages(), skill("sk-loc", "SK-LOC", ["ERR-SEM-PARA"])];
  has(checkTheory(pages).errors, /\[coverage\] ERR-SEM-PARA is taught by 2 skill pages \(skills\/sk-para\.md, skills\/sk-loc\.md\)/);
  const trap = { file: "traps/fvng.md", text: page({ id: "fvng", kind: "trap", types: ["tfng"], covers: ["ERR-LOG-FNG"], related: [], practice: [], status: "draft", title: "FALSE или NOT GIVEN" }) };
  assert.deepEqual(checkTheory([...proposedPages(), trap]).errors, []);
});

// ---- references -----------------------------------------------------------------------------------------

test("invalid practice references: missing, wrong level, wrong pool, wrong skill, fixture, invalid set", () => {
  const sets = [
    ...SETS,
    practiceSet("l2-set", { level: 2 }),
    practiceSet("l1-transfer-set", { pool: "transfer" }),
    { file: "f.json", set: { ...structuredClone(fixture) } }, // the QA fixture itself
    practiceSet("l1-broken", { groups: [] }),
  ];
  const pageWith = (practice, status = "draft") => skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { fm: { practice, status } });
  const all =["missing-set", "l2-set", "l1-transfer-set", "qa-fixture-l1-tfng", "l1-broken"];
  const expected = [
    /practice: no set with slug missing-set/,
    /practice l2-set: practice sets are Level 1, this one is Level 2/,
    /practice l1-transfer-set: practice sets are in the main pool/,
    /practice qa-fixture-l1-tfng: QA fixtures are test data/,
    /practice l1-broken: the set does not pass scripts\/load-reading\.mjs/,
  ];
  const draft = checkTheory([pageWith(all)], sets);
  assert.deepEqual(draft.errors, []); // a draft is not blocked by practice that is not ready
  for (const re of expected) has(draft.warnings, re);
  const reviewed = checkTheory([pageWith(all, "reviewed")], sets);
  for (const re of expected) has(reviewed.errors, re);
  const rel = (status) => skill("sk-rel", "SK-REL", ["ERR-SEM-REL"], { fm: { practice: ["l1-scope-a"], status } }); // fixture items test SK-SCOPE and SK-SILENCE
  has(checkTheory([rel("draft")], SETS).warnings, /practice l1-scope-a: no item practises this page's skill SK-REL/);
  has(checkTheory([rel("reviewed")], SETS).errors, /practice l1-scope-a: no item practises this page's skill SK-REL/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { related: ["sk-scope"] } })]).errors, /related: a page cannot link to itself/);
});

// ---- transfer -------------------------------------------------------------------------------------------

test("transfer: a reviewed skill page needs a practised item with a valid transfer item; a draft only warns", () => {
  const withSets = (edit) => {
    const a = practiceSet("l1-scope-a");
    const b = practiceSet("l1-scope-b");
    const t = structuredClone(TRANSFER);
    edit({ a: a.set, b: b.set, t: t.set });
    return [a, b, t];
  };
  const cases = [
    [({ a, b }) => [a, b].forEach((x) => delete x.groups[0].items[0].transfer_to), /l1-scope-a#1: no transfer item/],
    [({ a, b }) => [a, b].forEach((x) => (x.groups[0].items[0].transfer_to = "nowhere#1")), /no supplied file has slug nowhere/],
    [({ t }) => (t.pool = "main"), /must be a Level 1 set in the transfer pool/],
    [({ t }) => (t.groups[0].items[0].subskill = "SK-CONTRA"), /sub-skill SK-CONTRA differs from SK-SCOPE/],
    [({ t }) => (t.groups[0].items[0].option_errors = { TRUE: "ERR-SEM-NEG", "NOT GIVEN": "ERR-LOG-INFR" }), /shares no error code/],
    [({ a, t }) => (t.passage = structuredClone(a.passage)), /uses the same passage text/], // another slug, same text
    [({ t }) => (t.rights.author = "QA fixture"), /the transfer set is a QA fixture/],
    [({ t }) => delete t.groups[0].items[0].hint, /the transfer set l1-transfer-a does not pass/],
  ];
  for (const [edit, re] of cases) {
    const sets = withSets(edit);
    has(checkTheory([scopePage("reviewed"), typePage], sets).errors, re);
    const draft = checkTheory([scopePage("draft"), typePage], sets);
    assert.deepEqual(draft.errors, [], `a draft must not fail on transfer (${re})`);
    has(draft.warnings, re);
  }
  // one valid transfer among the practised items is enough
  const one = withSets(({ b }) => delete b.groups[0].items[0].transfer_to);
  assert.deepEqual(checkTheory([scopePage("reviewed"), typePage], one).errors, []);
});

// ---- types and codes --------------------------------------------------------------------------------------

test("invalid types and codes are checked against the taxonomy", () => {
  has(checkTheory([skill("sk-stance", "SK-STANCE", [])]).errors, /types: SK-STANCE is not used for tfng \(taxonomy: ynng\)/);
  has(checkTheory([skill("sk-x", "SK-SCOPE", [], { fm: { types: ["mcq"] } })]).errors, /types: unknown task type mcq/);
  has(checkTheory([skill("sk-x", "SK-NOPE", [])]).errors, /code: "SK-NOPE" is not a sub-skill/);
  has(checkTheory([skill("sk-x", "SK-SCOPE", ["ERR-STN-SRC"])]).errors, /covers: ERR-STN-SRC is not used for tfng \(taxonomy: ynng\)/);
  has(checkTheory([skill("sk-x", "SK-SCOPE", ["ERR-NOPE"])]).errors, /covers: ERR-NOPE is not an error code/);
  has(checkTheory([skill("sk-x", "SK-SCOPE", ["ERR-UNCL"])]).errors, /ERR-UNCL marks unclassified traps/);
  has(checkTheory([skill("sk-x", "SK-SCOPE", [], { fm: { types: [] } })]).errors, /types: list at least one/);
  const typeWithCode = { file: "types/tfng.md", text: page({ id: "tfng", kind: "type", code: "SK-LOC", types: ["tfng"], covers: ["ERR-SEM-PARA"], related: [], practice: [], status: "draft", title: "TFNG" }) };
  const r = checkTheory([typeWithCode]);
  has(r.errors, /code: only skill pages carry a sub-skill code/);
  has(r.errors, /covers: type pages teach no error code/);
});

test("ids, kinds, folders and front matter syntax", () => {
  has(checkTheory([{ file: "skills/other-name.md", text: skill("sk-scope", "SK-SCOPE", []).text }]).errors, /id sk-scope must match the file name/);
  has(checkTheory([{ file: "traps/sk-scope.md", text: skill("sk-scope", "SK-SCOPE", []).text }]).errors, /a skill page belongs in content\/theory\/skills\//);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { status: "done" } })]).errors, /status must be "draft" or "reviewed"/);
  has(checkTheory([{ file: "skills/x.md", text: "## Цель\n" }]).errors, /front matter missing/);
  has(checkTheory([{ file: "skills/sk-a.md", text: "---\nid: sk-a\nid: sk-a\nfoo: 1\ntypes: tfng\n---\n" }]).errors, /duplicate key id/);
  has(checkTheory([{ file: "skills/sk-a.md", text: "---\nid: sk-a\nfoo: 1\n---\n" }]).errors, /unknown key foo/);
  has(checkTheory([{ file: "skills/sk-a.md", text: "---\nid: sk-a\ntypes: tfng\n---\n" }]).errors, /types must be a list/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", []), { file: "traps/sk-scope.md", text: "---\nid: sk-scope\n---\n" }]).errors, /id sk-scope is also used by skills\/sk-scope\.md/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP", "ERR-SEM-SCOP"])]).errors, /covers: ERR-SEM-SCOP is listed twice/);
});

// ---- headings ----------------------------------------------------------------------------------------------

test("headings: missing ones, unknown ones, duplicates and wrong order", () => {
  const without = FULL.replace("## Частые ошибки\n\nТекст раздела.\n", "");
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: without })]).warnings, /sections missing: Частые ошибки/); // draft: a warning
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { status: "reviewed" }, body: without })]).errors, /sections missing: Частые ошибки/); // reviewed: an error
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: `${FULL}\n## Советы\n\nx\n` })]).errors, /heading "## Советы" is not one of the seven sections/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: `${FULL}\n## Цель\n\nx\n` })]).errors, /heading "## Цель" appears twice/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: "## Суть\n\nx\n\n## Цель\n\nx\n" })]).errors, /sections are out of order/);
  assert.deepEqual(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Текст.\n\n### Подзаголовок\n\nЕщё текст.") })]).errors, []); // ### stays inside
});

// ---- student-facing text -------------------------------------------------------------------------------------

test("internal codes may appear only in the front matter, never in the body or the title", () => {
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Это навык SK-SCOPE.") })]).errors, /body: internal code SK-SCOPE/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Ловушка ERR-LOG-FNG.") })]).errors, /body: internal code ERR-LOG-FNG/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "<!-- note: SK-SCOPE -->Текст.") })]).errors, /body: internal code SK-SCOPE/); // notes too
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { title: "Навык SK-SCOPE" } })]).errors, /title is shown to students/);
  assert.deepEqual(checkTheory([skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { body: FULL.replace("Текст раздела.", "Слова all, some и SKIP-это-не-код.") })]).errors, []);
});

test("formal address is rejected in the title and the text; informal text passes", () => {
  const withText = (t) => skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", t) });
  for (const t of ["Вы видите слово all.", "Попробуйте ещё раз.", "Проверьте ограничители.", "Найдите предложение.", "Это ваш ответ.", "Убедитесь, что слова совпадают."]) {
    has(checkTheory([withText(t)]).errors, /formal address/);
  }
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { title: "Проверьте слова" } })]).errors, /formal address "Проверьте"/);
  assert.deepEqual(checkTheory([withText("Попробуй ещё раз. Найди предложение и проверь ограничители.")]).errors, []);
});

test("technical terms and internal metrics are warnings, only in Russian lines", () => {
  for (const t of ["Твой IA вырос.", "Это transfer-вопрос.", "Найди evidence в тексте.", "Задание Level 2.", "Это sub-skill."]) {
    const r = checkTheory([skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { body: FULL.replace("Текст раздела.", t) })]);
    assert.deepEqual(r.errors, [], t);
    has(r.warnings, /technical term/);
  }
  const english = FULL.replace("Текст раздела.", "> There is little evidence that the transfer of heat is fast.\n\n**The evidence is clear.**\n\nРазбор на русском.");
  assert.ok(!checkTheory([skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { body: english })]).warnings.some((w) => /technical term/.test(w)));
});

test("internal codes in any letter case are rejected; link targets to page ids are allowed", () => {
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Смотри навык sk-scope.") })]).errors, /internal code sk-scope/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Ловушка err-log-fng.") })]).errors, /internal code err-log-fng/);
  has(checkTheory([skill("sk-scope", "SK-SCOPE", [], { fm: { title: "Навык Sk-Scope" } })]).errors, /title is shown to students/);
  assert.deepEqual(checkTheory([skill("sk-scope", "SK-SCOPE", [], { body: FULL.replace("Текст раздела.", "Подробнее в [разделе про ограничители](sk-scope). Слова risk-free и desk-top — не коды.") })]).errors, []);
});

// ---- template and command line ---------------------------------------------------------------------------------

test("the template has the seven sections in order, known keys only, and placeholders the checker refuses", () => {
  const text = readFileSync(join(root, "content", "theory", "template.md"), "utf8");
  const parsed = parsePage(text, "skills/template.md");
  assert.deepEqual(parsed.problems, []);
  assert.deepEqual([...parsed.body.matchAll(/^## +(.*\S)\s*$/gm)].map((m) => m[1]), SECTIONS);
  const r = checkTheory([{ file: "skills/template.md", text }]);
  has(r.errors, /template placeholder left/);
  assert.ok(!r.errors.some((e) => /body: internal code/.test(e)), "the template body must not contain codes");
});

test("CLI: warnings exit 0, --strict and problems exit 1; nothing is written", () => {
  const dir = mkdtempSync(join(tmpdir(), "qz-theory-"));
  try {
    for (const f of ["types", "skills", "traps", "sets"]) mkdirSync(join(dir, f));
    const cli = (...args) => spawnSync(process.execPath, [join(root, "scripts", "check-theory.mjs"), ...args, dir, join(dir, "sets")], { encoding: "utf8" });
    writeFileSync(join(dir, "skills", "sk-scope.md"), skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"]).text);
    const ok = cli();
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /1 theory page\(s\), 0 Reading set\(s\) read/);
    assert.match(ok.stdout, /7 warning\(s\)/); // seven TFNG codes still uncovered
    assert.equal(cli("--strict").status, 1);
    writeFileSync(join(dir, "skills", "sk-scope.md"), skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { body: "SK-SCOPE" }).text);
    const bad = cli();
    assert.equal(bad.status, 1);
    assert.match(bad.stdout, /internal code SK-SCOPE/);
    assert.equal(readFileSync(join(dir, "skills", "sk-scope.md"), "utf8"), skill("sk-scope", "SK-SCOPE", ["ERR-SEM-SCOP"], { body: "SK-SCOPE" }).text);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
