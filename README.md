# QazScore

Free beta platform for IELTS **Listening & Reading** (RU / KZ). The landing page is static HTML/CSS/JS; the platform shell is React + TypeScript on Vite.

## Run
```bash
npm install
npm run dev        # http://localhost:5173/  (landing)  and  /app/  (platform shell)
npm run build      # typecheck + build into dist/
npm run preview    # serve dist/ locally
```

## Layout
- `index.html` - landing; `public/` - its CSS/JS/i18n/images (served as-is) and `_redirects`.
- `app/index.html` + `src/` - React app (placeholder in Phase 1).
- `vite.config.ts` - multi-page build and `/app/*` dev fallback.

## Deploy (Cloudflare Pages)
Build command `npm run build`, output directory `dist`. No environment variables are needed in Phase 1.
