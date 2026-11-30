// Theory pages: parsing and the rendering rules of content/theory/README.md, on synthetic text and on the real pages.
//   npm run test:app
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { inline, loadPages, pageForError, pagesForSet, parsePage, toBlocks, visibleText } from "./theory.ts";

const page = (body, head = "id: sk-x\nkind: skill\ncode: SK-X\ntypes: [tfng]\ncovers: [ERR-A]\nrelated: [tfng]\npractice: [set-1]\nstatus: draft\ntitle: Заголовок") =>
  `---\n${head}\n---\n${body}`;

test("the header is parsed, never rendered; notes and raw HTML never become markup", () => {
  const p = parsePage(page("## Цель\n\n<!-- note for authors\nover two lines -->\nТекст <b>не жирный</b> и **жирный**.\n"));
  assert.equal(p.title, "Заголовок");
  assert.deepEqual([p.covers, p.related, p.practice], [["ERR-A"], ["tfng"], ["set-1"]]);
  assert.deepEqual(p.blocks.map((b) => b.t), ["h2", "p"]);
  assert.ok(!JSON.stringify(p.blocks).includes("note for authors"));
  assert.ok(!JSON.stringify(p.blocks).includes("SK-X"), "header values stay out of the blocks");
  assert.deepEqual(inline(p.blocks[1].text), [
    { t: "text", text: "Текст <b>не жирный</b> и " }, { t: "b", text: "жирный" }, { t: "text", text: "." },
  ]);
});

test("lists, quotes, subheadings and paragraphs", () => {
  assert.deepEqual(toBlocks("### A\n> one\n> two\n\n**S**\n\n1. a\n2. b\n\n- c\n- d\nlast line\njoined"), [
    { t: "h3", text: "A" }, { t: "quote", text: "one two" }, { t: "p", text: "**S**" },
    { t: "ol", items: ["a", "b"] }, { t: "ul", items: ["c", "d"] }, { t: "p", text: "last line joined" },
  ]);
});

test("links only to page ids; other targets stay plain text", () => {
  assert.deepEqual(inline("[см.](sk-scope) и [сайт](https://x.example)"), [
    { t: "link", text: "см.", to: "sk-scope" }, { t: "text", text: " и " }, { t: "text", text: "сайт" },
  ]);
});

test("a file without a valid header is skipped", () => {
  assert.equal(parsePage("## Цель\nтекст"), null);
  assert.equal(parsePage(page("x", "id: Bad Id\nkind: skill\ntitle: t")), null);
});

// The real pages: what students see must hold no internal codes, notes or formal address.
const dir = join(import.meta.dirname, "..", "content", "theory");
const files = Object.fromEntries(["types", "skills", "traps"].flatMap((k) =>
  readdirSync(join(dir, k)).filter((f) => f.endsWith(".md")).map((f) => [`${k}/${f}`, readFileSync(join(dir, k, f), "utf8")])));
const pages = loadPages(files);

test("all eight TFNG pages load in reading order", () => {
  assert.deepEqual(pages.map((p) => p.id), ["tfng", "sk-loc", "sk-para", "sk-scope", "sk-rel", "sk-contra", "sk-silence", "false-vs-not-given"]);
});

test("rendered text has no internal codes, metrics or notes", () => {
  for (const p of pages) {
    const text = visibleText(p).join("\n");
    assert.doesNotMatch(text, /(?<![\p{L}\p{N}])(?:sk|err)-[a-z]+/iu, p.id);
    assert.doesNotMatch(text, /<!--|-->/, p.id);
    assert.doesNotMatch(text, /(?<![\p{L}\p{N}])(?:IA|EA|HR|DTA)(?![\p{L}\p{N}])/u, p.id);
  }
});

test("each page has the seven sections in order", () => {
  const SECTIONS = ["Цель", "Суть", "Как решать", "Пример", "Частые ошибки", "Потренируйся", "Как понять, что получается"];
  for (const p of pages) assert.deepEqual(p.blocks.filter((b) => b.t === "h2").map((b) => b.text), SECTIONS, p.id);
});

test("Flying by Starlight leads to its theory, and every TFNG trap code to a skill page", () => {
  assert.deepEqual(pagesForSet(pages, "l1-tfng-0001").map((p) => p.id), ["tfng", "sk-loc", "sk-scope", "sk-silence", "false-vs-not-given"]);
  // content/sets is private (git-ignored), so check every TFNG trap code from the taxonomy instead of the set file.
  const tx = JSON.parse(readFileSync(join(import.meta.dirname, "..", "content", "taxonomy.json"), "utf8"));
  const codes = Object.entries(tx.errors).filter(([c, e]) => e.types.includes("tfng") && c !== "ERR-UNCL").map(([c]) => c);
  assert.equal(codes.length, 8);
  for (const c of codes) assert.ok(pageForError(pages, c), `no skill page teaches ${c}`);
  assert.equal(pageForError(pages, null), undefined);
});

test("page files hold no <!-- --> notes: the app bundles them as they are", () => {
  for (const [file, raw] of Object.entries(files)) assert.doesNotMatch(raw, /<!--/, file);
});
