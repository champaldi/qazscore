# Theory pages

Theory teaches students how to think through a Reading task, step by step. It does not collect exam tips.
Pages are Markdown files with a short header. They are only for signed-in students, and there is no screen for
them yet: this folder fixes the structure and the authoring format first.

`content/taxonomy.json` is the single source of truth for task types, sub-skills and error codes. Theory pages
point at it; they never add, rename or change a code.

## Three kinds of page
| Folder | Kind | What it teaches | Codes in the header |
|---|---|---|---|
| `types/` | `type` | The logic of one task type (for example TRUE / FALSE / NOT GIVEN) and one decision process for it | none |
| `skills/` | `skill` | One reading ability. **Skill pages are the main learning units.** | exactly one sub-skill (`code`) and the error codes it teaches (`covers`) |
| `traps/` | `trap` | One recurring difficulty that mixes skills (for example FALSE vs NOT GIVEN) | the error codes it untangles (`covers`) |

- One skill page per sub-skill code. A page never merges two codes; for example "scope" and "contradiction"
  are two pages.
- Choosing the proof sentence has no code of its own (the spec measures it separately). Teach it on the page for
  locating the text.
- Not every error code gets a trap page. Write one only for a difficulty that keeps coming back.

## Header
```
---
id: sk-scope
kind: skill
code: SK-SCOPE
types: [tfng, ynng]
covers: [ERR-SEM-SCOP]
related: [tfng, sk-contra, false-vs-not-given]
practice: [l1-tfng-0003, l1-tfng-0007]
status: draft
title: Слова-ограничители: all, some, usually
---
```
Only `key: value` and `key: [a, b]` lines; lines starting with `#` are author notes.

| Field | Rule |
|---|---|
| `id` | Lowercase letters, digits, hyphens; the same as the file name without `.md` |
| `kind` | `type`, `skill` or `trap`, and the file sits in the matching folder |
| `code` | Skill pages only: one sub-skill code from the taxonomy. Every type in `types` must be allowed for it |
| `types` | One or more of `tfng`, `ynng`, `headings` |
| `covers` | Skill pages: error codes this page teaches. Each error code belongs to **exactly one** skill page. Trap pages: at least one code. Type pages: empty. Every code must be allowed for one of the page's types. `ERR-UNCL` has no lesson |
| `related` | Ids of other theory pages |
| `practice` | Slugs of Level 1, main-pool sets in `content/sets/` (see below) |
| `status` | `draft` or `reviewed` |
| `title` | Shown to students: Russian, no codes |

## The seven sections
Every page has these `##` headings, in this order. `###` subheadings inside a section are fine; other `##`
headings are not.

| Heading | Element |
|---|---|
| `## Цель` | Learning objective |
| `## Суть` | Short conceptual explanation |
| `## Как решать` | Step-by-step solving strategy |
| `## Пример` | Worked example on original content |
| `## Частые ошибки` | Common mistakes |
| `## Потренируйся` | Targeted practice |
| `## Как понять, что получается` | Independent application criterion |

**Worked example.** The passage excerpt as a `>` quote, the statement in bold, then the numbered steps from
"Как решать" applied one by one, then the answer and one sentence why. Repeating the same steps is what
teaches the method.

**Independent application criterion.** A self-check the student applies alone. The app does not calculate it:
mastery thresholds are not part of the beta.

## Student-facing text
- Simple, natural Russian with informal "ты". IELTS answer labels stay in English (TRUE, FALSE, NOT GIVEN, YES,
  NO, heading numbers).
- Internal codes (`SK-…`, `ERR-…`, in any letter case) appear **only in the header**. Never in the title, the
  text, or `<!-- -->` notes. Markdown link targets such as `(sk-scope)` are allowed; the link text is not.
- Original or licensed text only; never Cambridge or leaked exam material.

What the checker enforces on the title and the visible text:
| Check | Result |
|---|---|
| Internal codes in any case | problem |
| Formal address: "Вы" and its forms, "Ваш…", instruction verbs such as "Попробуйте", "Проверьте", "Найдите", and any "-йтесь/-итесь" form | problem |
| Internal metrics IA, EA, HR, DTA and the words transfer, evidence, sub-skill, Level 1/2/3 | warning: say it in plain Russian or explain it |

Terms are looked for only in lines that contain Russian, so English passage excerpts and statements in the
worked example are not flagged. The checker cannot judge whether Russian sounds natural; the second-person
review does.

## Rendering requirements (future theory screen)
The screen that shows theory to students does not exist yet. Its acceptance criteria must include:
- `<!-- -->` notes are removed before rendering and never reach the browser.
- The header is never shown; only `title` is.
- Raw HTML in a page is not rendered as HTML.
- No internal code appears on the rendered page (checked on the rendered output, not only in the files).

## Practice and transfer
Exercises are not written into pages. `practice` lists Level 1 sets that already go through the Guided Training
screen (hint, second try, explanation). A practice set must:
- pass `node scripts/load-reading.mjs`, be Level 1 and in the `main` pool, and not be a QA fixture;
- contain at least one item of the page's types that practises the page: for a skill page an item whose
  `subskill` is the page's `code`; for a trap page an item with a wrong option coded with one of `covers`;
  for a type page any item of that type.

The unseen transfer question comes from those items' own `transfer_to`, so no extra field is needed.

**Transfer (skill pages).** At least one practised item (an item of the page's types whose `subskill` is the
page's `code`, in a valid practice set) must lead to a valid transfer item. The cross-file rules are the ones
`scripts/load-reading.mjs` applies: the target set exists, is Level 1 in the `transfer` pool, the target item
has the same type and sub-skill, it is in another set, and it shares an error code with the source item. The
checker adds: the target set passes the content checks, is not a QA fixture, and its passage text differs from
the source passage. "Unseen" for a particular student is decided by the app at run time (`check_item` offers
the transfer item only if the student never answered it).

## Draft and reviewed
| | `draft` | `reviewed` |
|---|---|---|
| Sections | may be missing or empty (warning) | all seven, none empty |
| `related` | may name pages not written yet (warning) | every id must exist |
| `practice` | may be empty; missing or unsuitable sets are warnings | at least 2 valid sets; every slug must exist and fit |
| Transfer (skill pages) | missing or invalid: warning | at least one practised item with a valid transfer item |
| Technical terms | warning | warning (`--strict` fails on it) |
| Always enforced | header syntax, ids, kinds, codes and types against the taxonomy, each error code on one skill page, no codes or formal address in student text, no leftover `<...>`, no unknown or repeated `##` headings, section order | same |

A page becomes `reviewed` only when a person edits the header after a second-person review. The checker never
changes a file.

## Error code to skill mapping (TFNG)
Confirmed on 29 Nov 2026. This table is the only written copy of the mapping: `scripts/check-theory.test.mjs`
reads it from here and checks it against `content/taxonomy.json`. Skill pages must use the same `covers`.
Every TFNG error code (except `ERR-UNCL`) sits on exactly one skill page:

| Skill page (`code`) | `covers` |
|---|---|
| `SK-PARA` Recognising paraphrase | `ERR-SEM-PARA`, `ERR-SEM-MISS` |
| `SK-SCOPE` Checking scope and qualifiers | `ERR-SEM-SCOP` |
| `SK-REL` Checking relationships | `ERR-SEM-REL` |
| `SK-CONTRA` Detecting contradiction | `ERR-SEM-NEG`, `ERR-LOG-NGF` |
| `SK-SILENCE` Judging absence | `ERR-LOG-FNG`, `ERR-LOG-INFR` |

`SK-LOC` (locating the text, including choosing the proof sentence) teaches no error code of its own.
A trap page such as FALSE vs NOT GIVEN may also list `ERR-LOG-FNG` and `ERR-LOG-NGF`; trap pages do not count
as owners.

Suggested order: pilot `types/tfng.md`, `skills/sk-loc.md`, `skills/sk-silence.md`,
`traps/false-vs-not-given.md`; then `sk-para`, `sk-scope`, `sk-contra`, `sk-rel`.

## Check
```bash
node scripts/check-theory.mjs            # problems fail (exit 1); warnings are listed (exit 0)
node scripts/check-theory.mjs --strict   # warnings fail too: use before marking pages reviewed or releasing
node --test scripts/check-theory.test.mjs
```
Uncovered TFNG error codes are warnings until the module is complete; a code on two skill pages is always a
problem.
