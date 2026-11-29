# Reading content

One JSON file holds one set: one passage and its items at one level. The rules come from the
Closed-Beta Spec (sections 1–4); the lists and limits live in `taxonomy.json`.

## Files
| File | Purpose |
|---|---|
| `taxonomy.json` | Provisional sub-skills, error codes (with student-facing titles), domains, item ranges per level, evidence limits |
| `template.json` | Copy this to start a set. Every `"<…>"` placeholder must be replaced; the validator rejects leftovers |
| `fixtures/` | Synthetic QA sets for automated tests only. They are refused by the loader without `--fixtures` and are never loaded into a real database |

## Author and check a set
1. Copy `template.json` to `content/sets/<slug>.json` and fill it in (Russian or English explanations, plain student language, no codes in hints).
2. Validate every set together, so transfer links between files are checked:
   ```bash
   node scripts/load-reading.mjs content/sets/*.json > load.sql
   ```
   Problems are listed on stderr with the failing check, for example `[option_errors]` or `[transfer]`, and nothing is generated.
3. `load.sql` needs migration 06 (`supabase/migrations/..._06_reading_beta.sql`). New sets are created unpublished. Once students have answered a set it is frozen: re-running the loader on it fails with `test_in_use`; publish a fix under a new slug (`...-v2`) and unpublish the old one. Never reuse an item id within a slug.

## Two evidence limits
- **Answer key (`evidence`)**: 1–3 accepted sentence ids per item (`taxonomy.evidence.key_ids_min/max`).
- **Student selection**: at most 2 sentences (`taxonomy.evidence.student_select_max`). The database enforces this when students answer (migration 06); it is not a content rule.

Evidence is valid when a selected sentence is in the key. NOT GIVEN: list the sentence(s) a careful reader must check. Headings: list the topic and/or closing sentence of that paragraph (only sentences of that paragraph are allowed).

## Status
The taxonomy is a provisional working list for the beta, not validated. Error codes describe the trap an option was written to catch, not a confirmed diagnosis of a student.
