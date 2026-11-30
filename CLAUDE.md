# CLAUDE.md — QazScore Project Context

## Product
Free beta for **IELTS Listening & Reading only** (owner does not coach Writing/Speaking). Audience: first-time test takers, UI in **RU / KZ**. Content: guides, lifehacks, partial + full practice (practice engine not built yet).

## Tech Stack & Folder Structure
- **Stack**: Vite 8 + React 19 + TypeScript (platform shell, Phase 1 placeholder) and the original vanilla landing (HTML/CSS/JS, no framework). Vite multi-page build: `index.html` = landing, `app/index.html` = React SPA. Target backend (not built yet): Supabase Free + Cloudflare Pages Free. The approved plan lives in `~/.claude/plans/` (phases 1-6, one phase at a time, wait for approval between phases).
- **Files**:
  - `index.html` - landing page (single page): `#overview`, `#author`, `#instruments`, `#guides`, `#modules`, `#how-it-works`, `#join`, `#faq`, `#diagnosticModal`. Byte-identical to the build output.
  - `public/` - served as-is: `styles.css` (design tokens + components; keep overrides in the last "Beta update" block), `script.js` (landing logic), `i18n.js` (`window.I18N`, `ru`/`kz`, KZ is a draft needing native review), `proof/` (redacted score reports), `_redirects` (`/app/*  /app/  200`; never target `/index.html`, Cloudflare rejects it as an infinite loop).
  - `app/index.html` + `src/` - React SPA (Phase 3): `App.tsx` (auth state, History API routing, login / blocked / dashboard / Reading + Listening placeholders), `guard.ts` (pure route guard, key check, login errors; tested by `guard.test.mjs`), `supabase.ts` (client from `VITE_SUPABASE_URL` + `VITE_SUPABASE_ANON_KEY` in `.env.local`, refuses service_role/secret keys), `app.css`, `ReadingScreens.tsx` (step 5: Reading list `/app/reading`, runner `/app/reading/<test id>` for Levels 2-3 with evidence, autosave and the 20-min server-deadline timer, review `/app/reading/review/<attempt id>`), `GuidedScreen.tsx` (step 6: Level 1 Guided Training `/app/reading/guided/<test id>`, one item at a time through `check_item`: hint after a wrong first try, explanation, near-transfer item, set summary; ReadingScreens exports the shared Passage, AnswerInput, ItemFeedback), `ProgressScreen.tsx` (step 7: `/app/progress`, totals, accuracy by question type, evidence, top traps and the last closed attempts, computed in the browser by `progressStats` from the student's own first answers; no RPC), `reading.ts` (pure helpers, tested by `reading.test.mjs`), `Link.tsx`, `devMock.ts` (dev-only fake backend with the QA fixtures: launch config `app-mock` / `VITE_MOCK=1`; must stay free of top-level side effects so `vite build` drops it). Login only: sign-ups are disabled, users are created in the Supabase dashboard. Loads the landing's `/styles.css` for shared tokens.
  - `vite.config.ts` - MPA inputs + dev/preview fallback for `/app/*` deep links.
  - Hosting: Cloudflare Worker, static assets only (not Pages). `wrangler.jsonc` sets `not_found_handling: "404-page"` (`public/404.html`); `public/_headers` holds security headers (CSP enforced after a clean report-only run), `noindex` for `/app/*` and long caching for `/assets/*`. A push to `master` deploys.
  - Student copy: Russian, informal "ты", no internal terms (see the Closed-Beta Spec, section 8). `/app/feedback` writes to the `feedback` table; the admin reads it in the Supabase Table Editor until the admin page exists.
  - `content/` - Reading content format (Closed-Beta Spec sections 1-4): `taxonomy.json` (provisional sub-skills, error codes with student titles, domains, level ranges, evidence limits), `template.json`, `fixtures/` (synthetic QA sets: tests only, never loaded into a real database). `scripts/load-reading.mjs` validates sets and prints SQL for migration 06; `npm run test:content`.
  - `supabase/` - Phase 2 backend: `migrations/` (schema, band seed, functions, RLS/grants/storage, 05 audit fixes, 06 Reading beta: levels, evidence, `item_responses`, `check_item`, frozen content; 07 transfer access: students read main-pool tests only, offered transfer items come from `get_transfer_item` and are found again after a reload with `resume_transfer`; 01-07 are applied to the hosted project (verified 2026-11-30); never edit an applied migration, add a new one), `tests/` (PGlite security tests, hosted smoke SQL), `README.md` (hosted setup, admin commands, RPC contract). Students write attempts only through RPCs; `test_keys` and `band_tables` are unreachable except via SECURITY DEFINER functions. Regenerate the band seed with `node scripts/gen-band-seed.mjs` after changing tables in `public/script.js`.

## i18n conventions
- Text: `data-i18n="key"`; placeholder: `data-i18n-ph`; aria-label: `data-i18n-label`; meta content: `data-i18n-content`. Russian text stays in the HTML as fallback.
- Dynamic strings use `fmt(key, {vars})` with `{name}` placeholders. Language persists in `localStorage` (`qazscore_lang`); `<html lang>` is `ru`/`kk`; default RU, KZ if browser is kk.
- Add every new key to both dictionaries (`public/i18n.js`).

## Color Theme ("Alabaster, Deep Forest & Warm Ochre")
`--bg-page #faf8f4`, `--bg-alt #f1ede4`, `--bg-dark #0b2920`, `--accent #0f3d2e`, `--accent-warm #c86d3b`, `--text-primary #181a18`, `--text-secondary #5c615d`.
Keep `[hidden] { display: none !important; }` in `styles.css`.

## State & Data
- Closure state in `script.js` (`currentLang`, `readingMode`, `lastSignup`).
- Beta signup posts JSON to `BETA_ENDPOINT` (top of `script.js`). **Empty = saved only in localStorage (`qazscore_beta`) on the tester's device; owner receives nothing.** Set it before sharing the link.
- IELTS math: overall band = `Math.round(avg * 2) / 2`; Listening/Reading use `LISTENING_TABLE`, `READING_ACADEMIC_TABLE`, `READING_GENERAL_TABLE`.

## Content / legal
Do not host Cambridge or leaked exam material publicly. Practice engine should read tests from JSON files containing content the owner has rights to.

## Next Steps
1. Practice engine (`practice.html`, `tests/*.json`): timed Reading + Listening (no audio seek), partial/full, scoring via the tables above.
2. Backend (Supabase): accounts, attempts, feedback; set `BETA_ENDPOINT` or replace it.
3. Native review of KZ/RU copy; add `og:image` + absolute URLs after deploy.
4. Playwright tests (signup validation, language switch, calculator rounding, modal focus).
5. Deploy to a public static host (Netlify / Vercel / GitHub Pages).

## CLI Commands
- Install: `npm install`; dev server: `npm run dev`; production build: `npm run build` (typecheck + `dist/`); serve the build: `npm run preview`.
- App env: copy `.env.example` to `.env.local` (anon/publishable key only). App tests (mocked auth, no network): `npm run test:app`.
- JS checks: `node --check public/script.js && node --check public/i18n.js`; types: `npm run typecheck`; database tests: `npm run test:db`.
- Browser smoke test (Playwright, Chromium, against the `app-mock` server on port 5181, local only): `npm run test:e2e`; first run `npx playwright install chromium`.
- `.github/workflows/keepalive.yml` pings the hosted project daily (needs the repo secrets `SUPABASE_URL`, `SUPABASE_ANON_KEY`; see `supabase/README.md`).

## Token & Model Optimization
- **Model Routing**: Use Haiku subagents for code search (`Grep`/`Glob`), reading large sections, and syntax checks. Switch to planning mode (Opus) only for architectural TODO items (e.g. adding a new language or the backend/webhook integration). Stay on Sonnet for targeted layout and JS edits.
- **Targeted File Reading**: `index.html`, `styles.css` and `script.js` are monolithic, so do not read them in full unless necessary. First locate the selector, section ID or function with `Grep`, then read only that range (`offset`/`limit`).
- **Fast Verification**: Do not run heavy checks or start a background server unless it is truly needed. `node --check script.js` is enough for JS (add `i18n.js` when it changed).
