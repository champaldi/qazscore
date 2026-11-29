// Checks QazScore theory pages (content/theory/{types,skills,traps}/*.md) against content/taxonomy.json and the
// Reading sets in content/sets/. Read-only: it changes nothing and never marks a page reviewed.
//   node scripts/check-theory.mjs                 -> problems (exit 1) and warnings (exit 0)
//   node scripts/check-theory.mjs --strict        -> warnings count as problems (release check)
//   node scripts/check-theory.mjs [--strict] <theory dir> <sets dir>   -> other folders (used by the tests)
// Rules: content/theory/README.md. Problems always fail; warnings are what a draft may still lack, plus
// technical terms to rephrase.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isFixture, taxonomy, validateSet, validateSets } from "./load-reading.mjs";

/** The seven sections of every page, in this order (README: "The seven sections"). */
export const SECTIONS = ["Цель", "Суть", "Как решать", "Пример", "Частые ошибки", "Потренируйся", "Как понять, что получается"];
/** Folder -> page kind. */
export const FOLDERS = { types: "type", skills: "skill", traps: "trap" };
/** Error codes used by these task types must each be taught by exactly one skill page. */
export const REQUIRED_COVERAGE = ["tfng"];

const LIST_KEYS = ["types", "covers", "related", "practice"];
const TEXT_KEYS = ["id", "kind", "code", "status", "title"];
// Internal codes in any case: SK-SCOPE, ERR-LOG-FNG, sk-scope, err-log-fng.
const INTERNAL = /(?<![\p{L}\p{N}])(?:sk|err)-[a-z]+(?:-[a-z]+)*(?![\p{L}\p{N}])/iu;
// Formal address (students are always "ты"): pronouns, common instruction imperatives, reflexive -йтесь/-итесь.
const FORMAL = new RegExp(`(?<!\\p{L})(?:${[
  "вы", "вас", "вам", "вами", "ваш", "ваша", "ваше", "ваши", "вашего", "вашей", "вашему", "вашим", "вашими", "ваших", "вашу",
  "попробуйте", "проверьте", "обратите", "выберите", "найдите", "прочитайте", "прочтите", "ответьте", "подумайте", "запомните",
  "сравните", "посмотрите", "напишите", "подождите", "отметьте", "используйте", "определите", "вспомните", "представьте",
  "сделайте", "начните", "нажмите", "повторите", "изучите", "помните", "учтите", "заметьте", "\\p{L}+[йи]тесь",
].join("|")})(?!\\p{L})`, "iu");
// Internal metrics and technical terms students should not meet unexplained.
const METRICS = /(?<![\p{L}\p{N}])(?:IA|EA|HR|DTA)(?![\p{L}\p{N}])/u;
const TERMS = /(?<![\p{L}\p{N}])(?:transfer|evidence|sub-?skills?|level\s*[123])(?![\p{L}\p{N}])/iu;
const CYRILLIC = /\p{Script=Cyrillic}/u;
const PLACEHOLDER = /<[^<>\n]{1,80}>/;
const ID = /^[a-z0-9-]{3,80}$/;

/** Splits a page into front matter (simple `key: value` / `key: [a, b]` lines) and body. */
export function parsePage(text, file) {
  const src = text.replace(/\r\n/g, "\n");
  const m = src.match(/^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/);
  if (!m) return { file, meta: {}, body: src, problems: ["front matter missing: the file must start with a --- line and close it with another --- line"] };
  const meta = {};
  const problems = [];
  m[1].split("\n").forEach((line, i) => {
    if (!line.trim() || line.trim().startsWith("#")) return; // blank lines and # notes
    const kv = line.match(/^([a-z_]+):[ \t]*(.*?)[ \t]*$/);
    if (!kv) return problems.push(`front matter line ${i + 2}: expected "key: value"`);
    const [, key, raw] = kv;
    if (Object.hasOwn(meta, key)) problems.push(`front matter: duplicate key ${key}`);
    if (LIST_KEYS.includes(key)) {
      const list = raw.match(/^\[(.*)\]$/);
      if (!list) {
        problems.push(`front matter: ${key} must be a list like [a, b] (empty: [])`);
        meta[key] = [];
      } else meta[key] = list[1].split(",").map((s) => s.trim()).filter(Boolean);
    } else if (TEXT_KEYS.includes(key)) meta[key] = raw;
    else problems.push(`front matter: unknown key ${key}`);
  });
  return { file, meta, body: m[2] ?? "", problems };
}

/** `## ` sections of a body (deeper headings stay inside their section). */
function sections(body) {
  const out = [];
  let cur = null;
  for (const line of body.split("\n")) {
    const h = line.match(/^## +(.*\S)\s*$/);
    if (h) out.push((cur = { name: h[1], text: "" }));
    else if (cur) cur.text += `${line}\n`;
  }
  return out;
}

const itemsOf = (set) => (set.groups ?? []).flatMap((g) => (g.items ?? []).map((it) => ({ ...it, type: g.type })));

/** Why a set cannot be practice for this page, or null when it can. */
function practiceProblem(set, meta, tx) {
  // Level and pool first: they give the clearest reason, and a set of the wrong level often fails validation too.
  if (isFixture(set)) return "QA fixtures are test data, not practice";
  if (set.level !== 1) return `practice sets are Level 1, this one is Level ${set.level}`;
  if (set.pool !== "main") return `practice sets are in the main pool, this one is in the ${set.pool} pool`;
  if (validateSet(set, set.slug ?? "set", tx).length) return "the set does not pass scripts/load-reading.mjs; fix the set first";
  const items = itemsOf(set).filter((it) => (meta.types ?? []).includes(it.type));
  if (!items.length) return `no item of type ${(meta.types ?? []).join("/") || "(none)"}`;
  if (meta.kind === "skill" && !items.some((it) => it.subskill === meta.code)) return `no item practises this page's skill ${meta.code}`;
  if (meta.kind === "trap" && !items.some((it) => Object.values(it.option_errors ?? {}).some((c) => (meta.covers ?? []).includes(c)))) {
    return "no item has a wrong option with one of this page's error codes";
  }
  return null;
}

/**
 * Checks pages together. `pageFiles` = [{ file: "skills/sk-scope.md", text }], `setEntries` = [{ file, set }].
 * Returns { errors, warnings }; with `strict`, warnings are moved into errors.
 */
export function checkTheory(pageFiles, setEntries = [], { strict = false, tx = taxonomy } = {}) {
  const errors = [];
  const warnings = [];
  const pages = pageFiles.map(({ file, text }) => parsePage(text, file));
  const byId = new Map();
  for (const p of pages) {
    if (!p.meta.id) continue;
    if (byId.has(p.meta.id)) errors.push(`${p.file}: id ${p.meta.id} is also used by ${byId.get(p.meta.id).file}`);
    else byId.set(p.meta.id, p);
  }
  const usable = setEntries.filter((e) => e.set && typeof e.set === "object");
  const setsBySlug = new Map(usable.map((e) => [e.set.slug, e]));
  // Cross-file transfer rules come from load-reading.mjs (target exists, Level 1 transfer pool, same type and
  // sub-skill, another set, a shared error code); only their "[transfer] <file> item <id>.transfer_to" lines are used.
  const crossFile = validateSets(usable, { allowFixtures: true, tx }).filter((e) => e.startsWith("[transfer] "));

  /** Why this practised item has no valid unseen transfer item, or null. */
  const transferProblem = (entry, item) => {
    if (typeof item.transfer_to !== "string" || !item.transfer_to.includes("#")) return "no transfer item (transfer_to)";
    const rule = crossFile.find((e) => e.startsWith(`[transfer] ${entry.file} item ${item.id}.transfer_to: `));
    if (rule) return rule.slice(rule.indexOf(".transfer_to: ") + ".transfer_to: ".length);
    const target = setsBySlug.get(item.transfer_to.slice(0, item.transfer_to.indexOf("#")))?.set;
    if (!target) return `no set with slug ${item.transfer_to.split("#")[0]}`;
    if (isFixture(target)) return "the transfer set is a QA fixture";
    if (validateSet(target, target.slug, tx).length) return `the transfer set ${target.slug} does not pass scripts/load-reading.mjs`;
    // load-reading only compares slugs; the passage text must differ too
    if (JSON.stringify(target.passage?.paragraphs) === JSON.stringify(entry.set.passage?.paragraphs)) return "the transfer item uses the same passage text";
    return null;
  };

  for (const p of pages) {
    const f = p.file;
    const m = p.meta;
    const err = (msg) => errors.push(`${f}: ${msg}`);
    const reviewed = m.status === "reviewed";
    const gap = (msg) => (reviewed ? errors : warnings).push(`${f}: ${msg}`); // what a draft may still lack
    p.problems.forEach(err);

    // Placeholders left from the template, in front matter values and in visible text.
    for (const [k, v] of Object.entries(m)) for (const x of [v].flat()) if (PLACEHOLDER.test(x)) err(`${k}: template placeholder left: ${x}`);
    const visible = p.body.replace(/<!--[\s\S]*?-->/g, "");
    if (PLACEHOLDER.test(visible)) err(`body: template placeholder left: ${visible.match(PLACEHOLDER)[0]}`);

    // Identity.
    if (!ID.test(m.id ?? "")) err("id: lowercase letters, digits and hyphens, 3-80 characters");
    else if (basename(f, ".md") !== m.id) err(`id ${m.id} must match the file name (${basename(f)})`);
    const folder = basename(dirname(f));
    if (!Object.values(FOLDERS).includes(m.kind)) err('kind must be "type", "skill" or "trap"');
    else if (FOLDERS[folder] !== m.kind) err(`a ${m.kind} page belongs in content/theory/${Object.keys(FOLDERS).find((k) => FOLDERS[k] === m.kind)}/`);
    if (!["draft", "reviewed"].includes(m.status)) err('status must be "draft" or "reviewed"');
    if (!m.title?.trim()) err("title missing");
    else if (INTERNAL.test(m.title)) err(`title is shown to students: remove the internal code ${m.title.match(INTERNAL)[0]}`);
    // Task types and taxonomy codes.
    const types = m.types ?? [];
    if (!types.length) err("types: list at least one of tfng, ynng, headings");
    for (const t of types) if (!tx.types[t]) err(`types: unknown task type ${t}`);
    for (const key of LIST_KEYS) {
      const seen = new Set();
      for (const x of m[key] ?? []) (seen.has(x) ? err(`${key}: ${x} is listed twice`) : seen.add(x));
    }
    if (m.kind === "skill") {
      const sk = tx.subskills[m.code];
      if (!sk) err(`code: ${JSON.stringify(m.code ?? "")} is not a sub-skill in content/taxonomy.json`);
      else for (const t of types) if (tx.types[t] && !sk.types.includes(t)) err(`types: ${m.code} is not used for ${t} (taxonomy: ${sk.types.join(", ")})`);
    } else if (m.code !== undefined) err("code: only skill pages carry a sub-skill code");

    const covers = m.covers ?? [];
    if (m.kind === "type" && covers.length) err("covers: type pages teach no error code; list it on its skill page");
    if (m.kind === "trap" && !covers.length) err("covers: a trap page names the error codes it untangles");
    for (const c of covers) {
      const e = tx.errors[c];
      if (!e) err(`covers: ${c} is not an error code in content/taxonomy.json`);
      else if (c === "ERR-UNCL") err("covers: ERR-UNCL marks unclassified traps and has no lesson");
      else if (!e.types.some((t) => types.includes(t))) err(`covers: ${c} is not used for ${types.join(", ") || "(no types)"} (taxonomy: ${e.types.join(", ")})`);
    }

    // References.
    for (const r of m.related ?? []) {
      if (r === m.id) err("related: a page cannot link to itself");
      else if (!byId.has(r)) gap(`related: no theory page with id ${r}`);
    }
    // Practice problems are content not ready yet: warnings in drafts, errors in reviewed pages.
    const validSets = [];
    for (const slug of m.practice ?? []) {
      const entry = setsBySlug.get(slug);
      if (!entry) {
        gap(`practice: no set with slug ${slug} in content/sets/`);
        continue;
      }
      const why = practiceProblem(entry.set, m, tx);
      if (why) gap(`practice ${slug}: ${why}`);
      else validSets.push(entry);
    }
    if (reviewed && validSets.length < 2) err(`practice: a reviewed page needs at least 2 valid Level 1 main-pool sets, found ${validSets.length}`);

    // Skill pages: at least one practised item leads on to a valid unseen transfer item.
    if (m.kind === "skill" && validSets.length) {
      const tries = validSets.flatMap((entry) =>
        itemsOf(entry.set).filter((it) => types.includes(it.type) && it.subskill === m.code).map((it) => ({ at: `${entry.set.slug}#${it.id}`, why: transferProblem(entry, it) })));
      if (!tries.some((t) => !t.why)) gap(`practice: no practised item has a valid unseen transfer item (${tries.map((t) => `${t.at}: ${t.why}`).join("; ")})`);
    }

    // Student-facing text. Codes: anywhere in the body, notes included (link targets such as (sk-scope) excepted).
    const prose = p.body.replace(/\]\([^)\n]*\)/g, "]");
    if (INTERNAL.test(prose)) err(`body: internal code ${prose.match(INTERNAL)[0]} in the page text; codes belong in the front matter only`);
    const shown = [m.title ?? "", ...visible.replace(/\]\([^)\n]*\)/g, "]").split("\n")];
    const formal = shown.map((l) => l.match(FORMAL)?.[0]).find(Boolean);
    if (formal) err(`text: formal address "${formal}"; speak to the student with "ты"`);
    // Terms: only Russian lines, so English passages and statements in the worked example are not flagged.
    const russian = shown.filter((l) => CYRILLIC.test(l));
    const term = russian.map((l) => l.match(METRICS)?.[0] ?? l.match(TERMS)?.[0]).find(Boolean);
    if (term) warnings.push(`${f}: text: technical term "${term}"; say it in plain Russian or explain it`);

    // The seven sections.
    const secs = sections(visible);
    const names = secs.map((s) => s.name);
    for (const n of names) if (!SECTIONS.includes(n)) err(`heading "## ${n}" is not one of the seven sections`);
    for (const n of new Set(names)) if (names.filter((x) => x === n).length > 1) err(`heading "## ${n}" appears twice`);
    const order = names.filter((n) => SECTIONS.includes(n)).map((n) => SECTIONS.indexOf(n));
    if (order.some((x, i) => i > 0 && x < order[i - 1])) err(`sections are out of order; the order is: ${SECTIONS.join(", ")}`);
    const missing = SECTIONS.filter((s) => !names.includes(s));
    const empty = SECTIONS.filter((s) => secs.some((x) => x.name === s && !x.text.trim()));
    if (missing.length) gap(`sections missing: ${missing.join(", ")}`);
    if (empty.length) gap(`sections empty: ${empty.join(", ")}`);
  }

  // Each error code is taught by exactly one skill page.
  const owners = new Map();
  for (const p of pages) {
    if (p.meta.kind !== "skill") continue;
    for (const c of new Set(p.meta.covers ?? [])) if (tx.errors[c] && c !== "ERR-UNCL") owners.set(c, [...(owners.get(c) ?? []), p.file]);
  }
  for (const [c, files] of owners) if (files.length > 1) errors.push(`[coverage] ${c} is taught by ${files.length} skill pages (${files.join(", ")}); keep it on exactly one`);
  for (const [c, e] of Object.entries(tx.errors)) {
    if (c !== "ERR-UNCL" && e.types.some((t) => REQUIRED_COVERAGE.includes(t)) && !owners.has(c)) {
      warnings.push(`[coverage] ${c} (${e.name}) is not covered by any skill page`);
    }
  }

  if (strict) errors.push(...warnings.splice(0).map((w) => `[strict] ${w}`));
  return { errors, warnings };
}

/** Pages of the three folders, as [{ file: "<folder>/<name>.md", text }]. */
export function loadPages(dir) {
  return Object.keys(FOLDERS).flatMap((folder) => {
    const d = join(dir, folder);
    if (!existsSync(d)) return [];
    return readdirSync(d).filter((n) => n.endsWith(".md")).sort().map((n) => ({ file: `${folder}/${n}`, text: readFileSync(join(d, n), "utf8") }));
  });
}

/** Reading sets as [{ file, set }]; unreadable files are reported, not thrown. */
export function loadSets(dir) {
  const entries = [];
  const problems = [];
  if (!existsSync(dir)) return { entries, problems };
  for (const n of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    try {
      entries.push({ file: n, set: JSON.parse(readFileSync(join(dir, n), "utf8")) });
    } catch (e) {
      problems.push(`content/sets/${n}: not valid JSON (${e.message}); practice links to it cannot be checked`);
    }
  }
  return { entries, problems };
}

function main(argv) {
  const strict = argv.includes("--strict");
  const dirs = argv.filter((a) => a !== "--strict");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const theoryDir = dirs[0] ?? join(root, "content", "theory");
  const setsDir = dirs[1] ?? join(root, "content", "sets");
  const pages = loadPages(theoryDir);
  const { entries, problems } = loadSets(setsDir);
  const { errors, warnings } = checkTheory(pages, entries, { strict });
  (strict ? errors : warnings).unshift(...problems);
  console.log(`${pages.length} theory page(s), ${entries.length} Reading set(s) read.`);
  if (errors.length) console.log(`\n${errors.length} problem(s):\n${errors.map((e) => `  ${e}`).join("\n")}`);
  if (warnings.length) console.log(`\n${warnings.length} warning(s) (allowed in drafts; --strict fails on them):\n${warnings.map((w) => `  ${w}`).join("\n")}`);
  if (!errors.length && !warnings.length) console.log("No problems.");
  return errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
