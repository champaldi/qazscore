// Theory pages (content/theory/{types,skills,traps}/*.md) for the app: parsing and lookups only. No React, no
// Supabase, so node:test can run it. Rules for the files: content/theory/README.md; scripts/check-theory.mjs checks them.
// Rendering rules from that README: the header is never shown (only `title`), <!-- --> notes never reach the
// browser, and raw HTML stays text (the screen renders these blocks as React text nodes, never as HTML).

export type PageMeta = { id: string; kind: "type" | "skill" | "trap"; code?: string; covers: string[]; related: string[]; practice: string[]; title: string };
export type Inline = { t: "text" | "b"; text: string } | { t: "link"; text: string; to: string };
export type Block =
  | { t: "h2" | "h3" | "p" | "quote"; text: string }
  | { t: "ul" | "ol"; items: string[] };
export type Page = PageMeta & { blocks: Block[] };

const LISTS = ["covers", "related", "practice"];
const PAGE_ID = /^[a-z0-9-]{3,80}$/;
/** Lesson order of TFNG Methodology v3.4 (lessons 1-6). */
const SKILL_ORDER = ["sk-loc", "sk-para", "sk-scope", "sk-rel", "sk-contra", "sk-silence"];

/** One page file -> meta + blocks. Returns null for a file without a valid header. */
export function parsePage(raw: string): Page | null {
  const m = raw.replace(/\r\n/g, "\n").match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return null;
  const meta: Record<string, string | string[]> = {};
  for (const line of m[1].split("\n")) {
    const kv = line.match(/^([a-z_]+):[ \t]*(.*?)[ \t]*$/);
    if (!kv || line.trim().startsWith("#")) continue;
    const list = kv[2].match(/^\[(.*)\]$/);
    meta[kv[1]] = LISTS.includes(kv[1]) ? (list ? list[1].split(",").map((s) => s.trim()).filter(Boolean) : []) : kv[2];
  }
  const id = String(meta.id ?? "");
  const kind = String(meta.kind ?? "");
  if (!PAGE_ID.test(id) || !["type", "skill", "trap"].includes(kind) || !meta.title) return null;
  return {
    id, kind: kind as PageMeta["kind"], code: meta.code ? String(meta.code) : undefined, title: String(meta.title),
    covers: (meta.covers as string[]) ?? [], related: (meta.related as string[]) ?? [], practice: (meta.practice as string[]) ?? [],
    blocks: toBlocks(m[2]),
  };
}

/** The Markdown subset the pages use: ##/### headings, paragraphs, - and 1. lists, > quotes. Notes are dropped. */
export function toBlocks(body: string): Block[] {
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ t: "p", text: para.join(" ") });
    para = [];
  };
  for (const line of body.replace(/<!--[\s\S]*?-->/g, "").split("\n")) {
    const s = line.trim();
    const h = s.match(/^(#{2,3}) +(.*)$/);
    const ul = s.match(/^- +(.*)$/);
    const ol = s.match(/^\d+\. +(.*)$/);
    const q = s.match(/^> ?(.*)$/);
    if (!s) { flush(); blocks.push({ t: "p", text: "" }); continue; } // a blank line ends lists and quotes
    if (!h && !ul && !ol && !q) { para.push(s); continue; }
    flush();
    const last = blocks[blocks.length - 1];
    if (h) blocks.push({ t: h[1] === "##" ? "h2" : "h3", text: h[2] });
    else if (ul || ol) {
      const t = ul ? "ul" : "ol";
      if (last?.t === t) last.items.push((ul ?? ol)![1]);
      else blocks.push({ t, items: [(ul ?? ol)![1]] });
    } else if (last?.t === "quote") last.text += ` ${q![1]}`;
    else blocks.push({ t: "quote", text: q![1] });
  }
  flush();
  return blocks.filter((b) => !("text" in b) || b.text !== ""); // drop the blank-line markers
}

/** **bold** and [text](page-id) inside a line; anything else stays plain text. */
export function inline(text: string): Inline[] {
  const out: Inline[] = [];
  const re = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let at = 0;
  for (let m; (m = re.exec(text)); at = re.lastIndex) {
    if (m.index > at) out.push({ t: "text", text: text.slice(at, m.index) });
    if (m[1] !== undefined) out.push({ t: "b", text: m[1] });
    else out.push(PAGE_ID.test(m[3]) ? { t: "link", text: m[2], to: m[3] } : { t: "text", text: m[2] });
  }
  if (at < text.length) out.push({ t: "text", text: text.slice(at) });
  return out;
}

/** Valid pages in reading order: the type page, skills in lesson order, then traps. */
export function loadPages(files: Record<string, string>): Page[] {
  const rank = (p: Page) => (p.kind === "type" ? 0 : p.kind === "skill" ? 1 + Math.max(0, SKILL_ORDER.indexOf(p.id)) : 10);
  return Object.values(files).map(parsePage).filter((p): p is Page => p !== null).sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

/** Pages that list a set as practice (theory for a practice set). */
export const pagesForSet = (pages: Page[], slug: string) => pages.filter((p) => p.practice.includes(slug));

/** The skill page that teaches an error code (README: each code belongs to exactly one skill page). */
export const pageForError = (pages: Page[], code: string | null | undefined) =>
  code ? pages.find((p) => p.kind === "skill" && p.covers.includes(code)) : undefined;

/** Every piece of text a student can see on a page, for checks on the rendered output. */
export function visibleText(p: Page): string[] {
  return [p.title, ...p.blocks.flatMap((b) => ("items" in b ? b.items : [b.text]))].flatMap((s) => inline(s).map((x) => x.text));
}
