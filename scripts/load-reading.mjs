// Validates QazScore Reading content sets (content/template.json format) and prints the SQL that
// loads them. Nothing is applied here.
//   node scripts/load-reading.mjs content/sets/*.json               -> SQL on stdout, exit 0; problems on stderr, exit 1
//   node scripts/load-reading.mjs --fixtures content/fixtures/*.json -> QA fixtures, for PGlite tests only
// The SQL targets migration 06 (tests.level, tests.pool, test_keys.meta), which does not exist yet.
// Rules: Closed-Beta Spec sections 1-3; lists and limits: content/taxonomy.json.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const taxonomy = JSON.parse(readFileSync(new URL("../content/taxonomy.json", import.meta.url), "utf8"));

/** Fields that reveal answers: they go to test_keys and must never reach public tests.content. */
export const PRIVATE_FIELDS = ["answer", "evidence", "subskill", "option_errors", "hint", "explain", "transfer_to"];

const SET_FIELDS = ["schema", "slug", "level", "pool", "title", "domain", "rights", "duration_min", "passage", "groups"];
const GROUP_FIELDS = ["type", "instructions", "headings", "items"];
const ITEM_FIELDS = ["id", "stem", "paragraph", ...PRIVATE_FIELDS];
// Public structures: only these fields may exist, and only these are copied into tests.content.
const PASSAGE_FIELDS = ["id", "title", "paragraphs"];
const PARAGRAPH_FIELDS = ["id", "sentences"];
const SENTENCE_FIELDS = ["id", "text"];
const HEADING_FIELDS = ["id", "text"];
const SLUG = /^[a-z0-9-]{3,80}$/;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isText = (v) => typeof v === "string" && v.trim().length > 0;
const words = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean);

/** QA fixtures are test data only: never loaded into a real database. */
export const isFixture = (set) => isObj(set) && (String(set.slug ?? "").startsWith("qa-fixture-") || set.rights?.author === "QA fixture");

/** Visits every object key and string value with its JSON path. */
function walk(v, path, onKey, onString) {
  if (typeof v === "string") onString(v, path);
  else if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, onKey, onString));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) { onKey(k, `${path}.${k}`); walk(x, `${path}.${k}`, onKey, onString); }
}

/** True when `hint` repeats 6 or more consecutive words of `sentence`. */
function quotes(hint, sentence, n = 6) {
  const h = ` ${words(hint).join(" ")} `;
  const s = words(sentence);
  for (let i = 0; i + n <= s.length; i++) if (h.includes(` ${s.slice(i, i + n).join(" ")} `)) return true;
  return false;
}

/** Checks one set on its own. Returns a list of "[check] file where: message" strings. */
export function validateSet(set, file = "set", tx = taxonomy) {
  const errors = [];
  const err = (tag, where, msg) => errors.push(`[${tag}] ${file}${where ? ` ${where}` : ""}: ${msg}`);
  if (!isObj(set)) {
    err("required", "", "the file must hold one JSON object");
    return errors;
  }

  // Leftover template placeholders and text Postgres cannot store.
  walk(set, "", (k, p) => { if (/<[^<>]{1,80}>/.test(k)) err("placeholder", p, `template placeholder left in a key: ${JSON.stringify(k)}`); },
    (s, p) => {
      if (/<[^<>]{1,80}>/.test(s)) err("placeholder", p, `template placeholder left: ${JSON.stringify(s.slice(0, 60))}`);
      if (s.includes("\u0000")) err("text", p, "contains a NUL character");
    });

  for (const k of Object.keys(set)) if (!SET_FIELDS.includes(k)) err("required", k, "unknown field");

  // 1. Set fields.
  if (set.schema !== "qazscore.reading/1") err("required", "schema", 'must be "qazscore.reading/1"');
  if (typeof set.slug !== "string" || !SLUG.test(set.slug)) err("required", "slug", "lowercase letters, digits and hyphens, 3-80 characters");
  const level = tx.levels[String(set.level)];
  if (!Number.isInteger(set.level) || !level) err("required", "level", "must be 1, 2 or 3");
  if (!["main", "transfer"].includes(set.pool)) err("required", "pool", 'must be "main" or "transfer"');
  if (!isText(set.title) || set.title.length > 200) err("required", "title", "1-200 characters");
  if (!tx.domains.includes(set.domain)) err("required", "domain", `must be one of ${tx.domains.join(", ")}`);
  if (set.level === 3 && set.duration_min !== 20) err("required", "duration_min", "Level 3 practice tests last 20 minutes");
  if (set.level !== 3 && set.duration_min !== undefined) err("required", "duration_min", "only Level 3 sets have a duration (Levels 1-2 are untimed)");
  if (set.pool === "transfer" && set.level !== 1) err("transfer", "pool", "transfer-pool sets must be Level 1");

  // 12. Rights.
  const r = set.rights;
  if (!isObj(r) || !["original", "licensed"].includes(r.kind) || !isText(r.author)) err("rights", "rights", 'needs kind "original" or "licensed" and an author');
  else if (r.kind === "licensed" && !isText(r.source)) err("rights", "rights.source", "licensed content needs its source");

  // Passage: paragraphs of numbered sentences.
  const sentencePara = new Map();
  const sentenceText = new Map();
  const paraIds = new Set();
  const p = set.passage;
  if (!isObj(p) || !isText(p.id) || !isText(p.title) || !Array.isArray(p.paragraphs) || p.paragraphs.length === 0) {
    err("required", "passage", "needs id, title and at least one paragraph");
  } else {
    for (const k of Object.keys(p)) if (!PASSAGE_FIELDS.includes(k)) err("unknown_field", `passage.${k}`, `passages only have ${PASSAGE_FIELDS.join(", ")}`);
    p.paragraphs.forEach((para, i) => {
      if (!isObj(para) || !isText(para.id) || !Array.isArray(para.sentences) || para.sentences.length === 0) {
        err("required", `passage.paragraphs[${i}]`, "needs an id and at least one sentence");
        return;
      }
      for (const k of Object.keys(para)) if (!PARAGRAPH_FIELDS.includes(k)) err("unknown_field", `paragraph ${para.id}.${k}`, `paragraphs only have ${PARAGRAPH_FIELDS.join(", ")}`);
      if (paraIds.has(para.id)) err("ids", `paragraph ${para.id}`, "duplicate paragraph id");
      paraIds.add(para.id);
      para.sentences.forEach((s, j) => {
        if (isObj(s)) for (const k of Object.keys(s)) if (!SENTENCE_FIELDS.includes(k)) err("unknown_field", `sentence ${s.id ?? `${i}.${j}`}.${k}`, `sentences only have ${SENTENCE_FIELDS.join(", ")}`);
        if (!isObj(s) || !isText(s.id) || !isText(s.text)) err("required", `passage.paragraphs[${i}].sentences[${j}]`, "needs id and text");
        else if (sentencePara.has(s.id)) err("ids", `sentence ${s.id}`, "duplicate sentence id");
        else { sentencePara.set(s.id, para.id); sentenceText.set(s.id, s.text); }
      });
    });
  }

  // Groups and items.
  const itemIds = new Set();
  let count = 0;
  if (!Array.isArray(set.groups) || set.groups.length === 0) err("required", "groups", "needs at least one group");
  for (const [gi, g] of (Array.isArray(set.groups) ? set.groups : []).entries()) {
    const gw = `groups[${gi}]`;
    if (!isObj(g)) { err("required", gw, "must be an object"); continue; }
    for (const k of Object.keys(g)) if (!GROUP_FIELDS.includes(k)) err("required", `${gw}.${k}`, "unknown field");
    const type = g.type;
    if (!tx.types[type]) { err("required", `${gw}.type`, 'must be "tfng", "ynng" or "headings"'); continue; }
    if (!isText(g.instructions)) err("required", `${gw}.instructions`, "missing");
    if (!Array.isArray(g.items) || g.items.length === 0) { err("required", `${gw}.items`, "needs at least one item"); continue; }

    // 10. Headings groups.
    let options = tx.types[type].options;
    const headingText = new Map();
    if (type === "headings") {
      if (!Array.isArray(g.headings)) { err("headings", `${gw}.headings`, "missing"); continue; }
      for (const h of g.headings) {
        if (isObj(h)) for (const k of Object.keys(h)) if (!HEADING_FIELDS.includes(k)) err("unknown_field", `${gw} heading ${h.id}.${k}`, `headings only have ${HEADING_FIELDS.join(", ")}`);
        if (!isObj(h) || !isText(h.id) || !isText(h.text)) err("headings", `${gw}.headings`, "each heading needs id and text");
        else if (headingText.has(h.id)) err("ids", `${gw} heading ${h.id}`, "duplicate heading id");
        else headingText.set(h.id, h.text);
      }
      options = [...headingText.keys()];
      if (options.length <= g.items.length) err("headings", `${gw}.headings`, "needs more headings than items");
    } else if (g.headings !== undefined) err("headings", `${gw}.headings`, "only Matching Headings groups have headings");

    const usedAnswers = new Set();
    for (const it of g.items) {
      count++;
      if (!isObj(it) || !isText(it.id)) { err("ids", gw, "every item needs a text id"); continue; }
      const iw = `item ${it.id}`;
      for (const k of Object.keys(it)) if (!ITEM_FIELDS.includes(k)) err("required", `${iw}.${k}`, "unknown field");
      // 3. Ids.
      if (itemIds.has(it.id)) err("ids", iw, "duplicate item id");
      itemIds.add(it.id);
      if (type === "headings") {
        if (!paraIds.has(it.paragraph)) err("ids", `${iw}.paragraph`, "must name a paragraph of the passage");
        if (it.stem !== undefined) err("required", `${iw}.stem`, "Matching Headings items have no stem");
      } else {
        if (!isText(it.stem)) err("required", `${iw}.stem`, "missing statement");
        if (it.paragraph !== undefined) err("required", `${iw}.paragraph`, "only Matching Headings items name a paragraph");
      }

      // 4. Answer.
      const answerOk = options.includes(it.answer);
      if (!answerOk) err("answer", `${iw}.answer`, `must be one of ${options.join(" / ")}`);
      if (type === "headings" && answerOk) {
        if (usedAnswers.has(it.answer)) err("headings", `${iw}.answer`, `heading ${it.answer} is already the answer of another item`);
        usedAnswers.add(it.answer);
      }

      // 6. Evidence in the KEY (1-3 ids). Separate rule: students may select at most
      //    taxonomy.evidence.student_select_max sentences, which the database enforces later.
      const { key_ids_min: emin, key_ids_max: emax } = tx.evidence;
      if (!Array.isArray(it.evidence) || it.evidence.length < emin || it.evidence.length > emax) {
        err("evidence", `${iw}.evidence`, `the key lists ${emin}-${emax} accepted sentence ids`);
      } else {
        if (new Set(it.evidence).size !== it.evidence.length) err("evidence", `${iw}.evidence`, "duplicate sentence id");
        for (const id of it.evidence) {
          if (!sentencePara.has(id)) err("evidence", `${iw}.evidence`, `unknown sentence id ${JSON.stringify(id)}`);
          else if (type === "headings" && sentencePara.get(id) !== it.paragraph) err("evidence", `${iw}.evidence`, `sentence ${id} is outside paragraph ${it.paragraph}`);
        }
      }

      // 7. Sub-skill.
      const sk = tx.subskills[it.subskill];
      if (!sk) err("subskill", `${iw}.subskill`, `unknown code ${JSON.stringify(it.subskill)}`);
      else if (!sk.types.includes(type)) err("subskill", `${iw}.subskill`, `${it.subskill} is not used for ${type}`);

      // 5. Error codes on wrong options.
      const oe = it.option_errors;
      if (!isObj(oe)) err("option_errors", `${iw}.option_errors`, "missing");
      else {
        const wrong = options.filter((o) => o !== it.answer);
        if (answerOk && Object.hasOwn(oe, it.answer)) err("option_errors", `${iw}.option_errors`, `the correct answer ${it.answer} cannot carry an error code`);
        if (type === "headings") {
          if (!Object.hasOwn(oe, "default")) err("option_errors", `${iw}.option_errors`, 'needs a "default" code for the remaining headings');
          for (const k of Object.keys(oe)) if (k !== "default" && !wrong.includes(k)) err("option_errors", `${iw}.option_errors`, `${JSON.stringify(k)} is not a wrong heading of this group`);
        } else {
          for (const o of wrong) if (!Object.hasOwn(oe, o)) err("option_errors", `${iw}.option_errors`, `missing a code for wrong option ${o}`);
          for (const k of Object.keys(oe)) if (!wrong.includes(k)) err("option_errors", `${iw}.option_errors`, `${JSON.stringify(k)} is not a wrong option`);
        }
        for (const [k, code] of Object.entries(oe)) {
          const e = tx.errors[code];
          if (!e) err("option_errors", `${iw}.option_errors.${k}`, `unknown code ${JSON.stringify(code)}`);
          else if (!e.types.includes(type)) err("option_errors", `${iw}.option_errors.${k}`, `${code} is not used for ${type}`);
        }
      }

      // 8. Hint: required at Level 1; never gives the answer or quotes the evidence.
      if (level?.hint_required && !isText(it.hint)) err("hint", `${iw}.hint`, "Level 1 items need a hint");
      if (it.hint !== undefined && it.hint !== null) {
        if (!isText(it.hint)) err("hint", `${iw}.hint`, "must be text");
        else {
          if (type !== "headings" && answerOk && new RegExp(`(^|[^A-Za-z])${it.answer}([^A-Za-z]|$)`).test(it.hint)) err("hint", `${iw}.hint`, `names the answer ${it.answer}`);
          if (type === "headings" && headingText.has(it.answer) && it.hint.toLowerCase().includes(headingText.get(it.answer).toLowerCase())) err("hint", `${iw}.hint`, "repeats the correct heading");
          for (const id of Array.isArray(it.evidence) ? it.evidence : []) if (sentenceText.has(id) && quotes(it.hint, sentenceText.get(id))) err("hint", `${iw}.hint`, `quotes evidence sentence ${id}`);
        }
      }

      // 9. Explanation.
      const ex = it.explain;
      if (!isObj(ex) || !isText(ex.logic)) err("explain", `${iw}.explain.logic`, "missing");
      else if (ex.paraphrase !== undefined && !(Array.isArray(ex.paraphrase) && ex.paraphrase.every((pair) => Array.isArray(pair) && pair.length === 2 && pair.every(isText)))) {
        err("explain", `${iw}.explain.paraphrase`, "must be a list of [statement words, passage words] pairs");
      }

      // 11. Transfer link shape (targets are checked across files in validateSets).
      if (it.transfer_to !== undefined && it.transfer_to !== null) {
        if (set.level !== 1 || set.pool !== "main") err("transfer", `${iw}.transfer_to`, "only Level 1 main-pool items link to a transfer item");
        else if (typeof it.transfer_to !== "string" || !/^[a-z0-9-]{3,80}#.+$/.test(it.transfer_to)) err("transfer", `${iw}.transfer_to`, 'must look like "slug#item-id"');
      }
    }
  }

  // 2. Item count for the level.
  if (level && (count < level.items[0] || count > level.items[1])) err("item_count", "groups", `Level ${set.level} sets have ${level.items[0]}-${level.items[1]} items, found ${count}`);

  return errors;
}

/** Every item of a set with its group type: Map("<item id>" -> { item, type }). */
const itemsOf = (set) => new Map((set.groups ?? []).flatMap((g) => (g.items ?? []).map((it) => [it.id, { item: it, type: g.type }])));

/**
 * Checks sets together: each alone, unique slugs, and every transfer_to against all supplied files.
 * `entries` = [{ file, set }]. QA fixtures are refused unless `allowFixtures` is set.
 */
export function validateSets(entries, { allowFixtures = false, tx = taxonomy } = {}) {
  const errors = entries.flatMap(({ file, set }) => validateSet(set, file, tx));
  const bySlug = new Map();
  for (const { file, set } of entries) {
    if (!isObj(set)) continue;
    if (isFixture(set) && !allowFixtures) errors.push(`[fixture] ${file}: QA fixtures are test-only and are never loaded into a real database`);
    if (bySlug.has(set.slug)) errors.push(`[ids] ${file} slug: ${set.slug} is also used by ${bySlug.get(set.slug).file}`);
    else bySlug.set(set.slug, { file, set });
  }

  for (const { file, set } of entries) {
    if (!isObj(set)) continue;
    for (const [id, { item, type }] of itemsOf(set)) {
      if (typeof item?.transfer_to !== "string" || !item.transfer_to.includes("#")) continue;
      const where = `${file} item ${id}.transfer_to`;
      const [slug, targetId] = [item.transfer_to.slice(0, item.transfer_to.indexOf("#")), item.transfer_to.slice(item.transfer_to.indexOf("#") + 1)];
      const target = bySlug.get(slug);
      if (!target) { errors.push(`[transfer] ${where}: no supplied file has slug ${slug}`); continue; }
      if (slug === set.slug) { errors.push(`[transfer] ${where}: the transfer item must use a different passage (another set)`); continue; }
      if (target.set.pool !== "transfer" || target.set.level !== 1) errors.push(`[transfer] ${where}: ${slug} must be a Level 1 set in the transfer pool`);
      const t = itemsOf(target.set).get(targetId);
      if (!t) { errors.push(`[transfer] ${where}: ${slug} has no item ${targetId}`); continue; }
      if (t.type !== type) errors.push(`[transfer] ${where}: task type ${t.type} differs from ${type}`);
      if (t.item.subskill !== item.subskill) errors.push(`[transfer] ${where}: sub-skill ${t.item.subskill} differs from ${item.subskill}`);
      const codes = new Set(Object.values(isObj(item.option_errors) ? item.option_errors : {}));
      if (!Object.values(isObj(t.item.option_errors) ? t.item.option_errors : {}).some((c) => codes.has(c))) {
        errors.push(`[transfer] ${where}: the transfer item shares no error code with the source item`);
      }
    }
  }
  return errors;
}

/** Throws when any private field name appears anywhere in `content`. */
export function assertNoPrivate(content, label = "content") {
  walk(content, label, (k, p) => { if (PRIVATE_FIELDS.includes(k)) throw new Error(`[private_leak] ${p} would expose a private field`); }, () => {});
}

/**
 * Splits a valid set into public tests.content and the private test_keys columns. Public content is
 * rebuilt field by field from allow-lists, so no author-supplied extra field can reach students even
 * if validation were skipped.
 */
export function splitSet(set) {
  const content = {
    domain: set.domain,
    passage: {
      id: set.passage.id,
      title: set.passage.title,
      paragraphs: set.passage.paragraphs.map((para) => ({
        id: para.id,
        sentences: para.sentences.map((s) => ({ id: s.id, text: s.text })),
      })),
    },
    groups: set.groups.map((g) => ({
      type: g.type,
      instructions: g.instructions,
      ...(g.type === "headings" ? { headings: g.headings.map((h) => ({ id: h.id, text: h.text })) } : {}),
      items: g.items.map((it) => (g.type === "headings" ? { id: it.id, paragraph: it.paragraph } : { id: it.id, stem: it.stem })),
    })),
  };
  assertNoPrivate(content);
  const answers = {};
  const explanations = {};
  const meta = {};
  for (const g of set.groups) {
    for (const it of g.items) {
      answers[it.id] = [it.answer]; // same shape as today, so score_attempt is unchanged
      explanations[it.id] = it.explain.logic;
      meta[it.id] = {
        type: g.type,
        evidence: it.evidence,
        subskill: it.subskill,
        option_errors: it.option_errors,
        hint: it.hint ?? null,
        explain: it.explain,
        transfer_to: it.transfer_to ?? null,
      };
    }
  }
  return { content, answers, explanations, meta };
}

/** SQL string literal (standard_conforming_strings is on in Postgres 9.1+, so only ' needs doubling). */
export const sqlText = (s) => `'${String(s).replaceAll("'", "''")}'`;
/** JSON value as a jsonb literal; JSON.stringify output is valid JSON, quotes are escaped by sqlText. */
export const sqlJson = (v) => `${sqlText(JSON.stringify(v))}::jsonb`;

/** Upsert of one set into tests + test_keys. New tests start unpublished; publishing stays a separate admin step. */
export function toSql(set, split = splitSet(set)) {
  const count = set.groups.reduce((n, g) => n + g.items.length, 0);
  const duration = taxonomy.levels[String(set.level)].duration_min;
  return `-- ${set.slug}
with t as (
  insert into public.tests (slug, skill, module, mode, level, pool, title, duration_min, question_count, published, content)
  values (${sqlText(set.slug)}, 'reading', 'academic', 'part', ${set.level}, ${sqlText(set.pool)}, ${sqlText(set.title)}, ${duration}, ${count}, false, ${sqlJson(split.content)})
  on conflict (slug) do update
    set level = excluded.level, pool = excluded.pool, title = excluded.title, duration_min = excluded.duration_min,
        question_count = excluded.question_count, content = excluded.content
  returning id
)
insert into public.test_keys (test_id, answers, explanations, meta)
select id, ${sqlJson(split.answers)}, ${sqlJson(split.explanations)}, ${sqlJson(split.meta)} from t
on conflict (test_id) do update
  set answers = excluded.answers, explanations = excluded.explanations, meta = excluded.meta;
`;
}

function main(argv) {
  const allowFixtures = argv.includes("--fixtures");
  const files = argv.filter((a) => a !== "--fixtures");
  if (files.length === 0) {
    console.error("usage: node scripts/load-reading.mjs [--fixtures] <set.json> [...]");
    return 2;
  }
  const entries = [];
  const errors = [];
  for (const file of files) {
    try {
      entries.push({ file, set: JSON.parse(readFileSync(file, "utf8")) });
    } catch (e) {
      errors.push(`[json] ${file}: ${e.message}`);
    }
  }
  errors.push(...validateSets(entries, { allowFixtures }));
  if (errors.length) {
    console.error(`${errors.length} problem(s), nothing generated:\n${errors.map((e) => `  ${e}`).join("\n")}`);
    return 1;
  }
  const header = [
    "-- Generated by scripts/load-reading.mjs. Requires migration 06 (tests.level, tests.pool, test_keys.meta).",
    "-- Re-running updates existing sets in place; changing items of a set students already answered changes their reviews.",
    ...(allowFixtures ? ["-- QA FIXTURES: for local PGlite tests only. Never apply to the hosted database."] : []),
  ].join("\n");
  process.stdout.write(`${header}\nbegin;\n\n${entries.map(({ set }) => toSql(set)).join("\n")}\ncommit;\n`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
