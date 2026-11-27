# CLAUDE.md — QazScore Project Context

## Tech Stack & Folder Structure
- **Stack**: Pure static HTML5, CSS3 (custom properties, CSS Grid/Flexbox, `IntersectionObserver`), and vanilla ES6+ JavaScript. Zero build tools, zero npm dependencies, zero external image/CDN dependencies.
- **Files**:
  - `index.html` — Semantic single-page application containing all sections and `#diagnosticModal`.
  - `styles.css` — Design tokens (`:root`), responsive layout rules (`900px` and `680px` breakpoints), and component styles.
  - `script.js` — Scroll reveal, bilingual `#instruments` (`EN`/`RU`), official IELTS conversion tables, booking configurator, `localStorage` persistence, `.ics` generator, FAQ accordion, and 5-question Mini-Diagnostic modal.
  - `README.md` — Setup and run instructions.
  - `.gitignore` — Excludes `.env`, secrets, `node_modules`, and OS/editor artifacts.

## Key Components (`index.html`)
1. `#overview` — Hero with `Book a Diagnostic`, `2-Min Mini Diagnostic` (`#openDiagnosticBtn`), and glass Band `8.5` telemetry card.
2. `#modules` — 4-skill Bento grid (`Writing`, `Speaking`, `Reading`, dark `Listening` card).
3. `#how-it-works` — 3-step flow (`01 Baseline Diagnostic`, `02 Adaptive Practice`, `03 Calibrated Feedback`).
4. `#instruments` — 3-card launcher (`#panelOverall`, `#panelListening`, `#panelReading`) with `EN` / `RU` language toggle (`.lang-btn`).
5. `#coaches` — 3-column faculty cards (`Dr. Eleanor Vance`, `Marcus Holloway`, `Sophia Lin`) with SVG/initials avatars.
6. `#methodology` — Dark Deep Forest metrics section (`94%`, `1.5+`, `24h`).
7. `#results` — 3 student testimonial cards with before/after band delta badges (`5.5 → 7.0`, `6.0 → 7.5`, `6.5 → 8.0`).
8. `#plans` — 3-tier pricing (`Sprint $190`, `Standard $420`, `Intensive $760`) synced via `.select-plan-btn`.
9. `#book` — Booking configurator (`#bookingForm`), sticky summary (`.booking-summary`), confirmation card (`#bookingConfirmation`) with `.ics` download (`#downloadIcsBtn`), and `#savedReservations`.
10. `#faq` — 4-item single-open accordion (`.faq-trigger`).
11. `#diagnosticModal` — 5-question Academic/Grammar baseline check that populates `#notes` in `#book`.

## Architectural Decisions & Conventions
- **Color Theme ("Alabaster, Deep Forest & Warm Ochre")**:
  - `--bg-page: #faf8f4` (Alabaster)
  - `--bg-alt: #f1ede4` (Warm Linen)
  - `--bg-dark: #0b2920` / `--bg-card-dark: #12362b` (Deep Forest)
  - `--accent: #0f3d2e` / `--accent-hover: #165440` (Primary Forest)
  - `--accent-warm: #c86d3b` (Warm Ochre)
  - `--text-primary: #181a18` / `--text-secondary: #5c615d`
  - **Rule**: Keep `[hidden] { display: none !important; }` in `styles.css` so grid/flex containers respect the HTML `hidden` attribute.
- **State Management**:
  - All state lives in `script.js` closures (`currentLang`, `readingMode`, `selectedPlanName`, `selectedPlanPrice`, `lastConfirmedBooking`).
  - Reservations persist client-side in `localStorage` under `qazscore_bookings` with `QAZ-` reference IDs.
  - Bilingual `i18n` dictionary currently covers `#instruments` (`data-i18n` attributes).
- **IELTS Math**:
  - Overall Band uses official half-band rounding: `Math.round(avg * 2) / 2`.
  - Listening & Reading (Academic vs. General Training) use explicit 40-question threshold lookup tables (`LISTENING_TABLE`, `READING_ACADEMIC_TABLE`, `READING_GENERAL_TABLE`).

## Current State & Prioritized Next Steps (TODO)
- **Implemented**: Full static pilot site, bilingual `#instruments` (`EN`/`RU`), 5-question Mini-Diagnostic modal, `localStorage` booking persistence, `.ics` export, FAQ accordion, and editorial color theme.
- **Next Steps**:
  1. **Site-Wide Localization (`EN` / `RU` / `KZ`)**: Extend `data-i18n` beyond `#instruments` to cover the entire page and add Kazakh (`KZ`) support.
  2. **Backend / Webhook Integration**: Replace `localStorage`-only booking submission with a real API endpoint (e.g., Supabase, Formspree, or FastAPI/Express) + automated email/WhatsApp/Telegram notifications.
  3. **Real Audio & Reading Practice Modules**: Expand `#modules` into interactive timed mini-tests (e.g., audio player with disabled seek for Listening).
  4. **Accessibility & E2E Tests**: Add Playwright tests for booking validation, `.ics` download, calculator rounding, and keyboard/modal focus trapping.

## CLI Commands
- **Dev Server**:
  ```bash
  python -m http.server 4173
  ```
- **Build**: None required (static HTML/CSS/JS).
- **Syntax / Lint Check**:
  ```bash
  node --check script.js
  ```
- **Smoke Test**:
  Start the server and verify HTTP 200 for `/`, `/styles.css`, and `/script.js`:
  ```bash
  curl -s -o /dev/null -w "%{http_code}\n" http://localhost:4173/
  ```
