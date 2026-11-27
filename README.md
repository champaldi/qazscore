# QazScore — Precision IELTS Exam Preparation

A static, zero-dependency IELTS preparation landing page and interactive booking studio featuring an **Alabaster, Deep Forest & Warm Ochre** editorial design system.

## Features
- **Hero & Telemetry Preview (`#overview`)**: Diagnostic Report showcase card and 2-minute Mini-Diagnostic modal launcher.
- **Curriculum Bento Grid (`#modules`)**: Four-skill breakdown (Writing, Speaking, Reading, Listening).
- **How It Works (`#how-it-works`)**: 3-step progression (`01 Baseline Diagnostic` → `02 Adaptive Practice` → `03 Calibrated Feedback`).
- **Bilingual Instruments (`#instruments`)**: `EN` / `RU` switcher with:
  - Overall IELTS Band Calculator (official half-band rounding + CEFR mapping)
  - Listening Score Converter (`0–40` correct answers → Band `0.0–9.0`)
  - Reading Score Converter (`0–40` correct answers for **Academic** and **General Training**)
- **Faculty & Outcomes (`#coaches`, `#methodology`, `#results`)**: Former examiner profiles, key metrics, and before/after student band deltas.
- **Study Plans & Booking Configurator (`#plans`, `#book`)**: 3-tier plans synced to the live reservation summary, `localStorage` persistence (`qazscore_bookings`), and downloadable `.ics` calendar invites.
- **FAQ Accordion (`#faq`)**: Single-open accordion covering test sources, `+1.0` guarantee, Academic/General Training, and payment methods.

## Quick Start

### Option 1: Open Directly
Open `index.html` in any modern browser.

### Option 2: Run Local Dev Server
```bash
python -m http.server 4173
```
Then visit `http://localhost:4173/`.

## Verification
```bash
node --check script.js
```
