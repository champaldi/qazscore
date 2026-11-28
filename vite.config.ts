import { resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

// Mirrors public/_redirects (`/app/*  /app/  200`; Cloudflare rejects `/app/index.html` as a loop) for the dev and preview servers.
function appSpaFallback(): Plugin {
  const rewrite = (req: { url?: string }) => {
    const path = (req.url ?? "").split("?")[0];
    const isAppRoute = path.startsWith("/app/") && !/\.[a-z0-9]+$/i.test(path);
    if (isAppRoute && path !== "/app/") req.url = "/app/index.html";
  };
  return {
    name: "app-spa-fallback",
    configureServer: (s) => void s.middlewares.use((req, _res, next) => (rewrite(req), next())),
    configurePreviewServer: (s) => void s.middlewares.use((req, _res, next) => (rewrite(req), next())),
  };
}

export default defineConfig({
  plugins: [react(), appSpaFallback()],
  appType: "mpa",
  build: {
    rollupOptions: {
      input: {
        landing: resolve(import.meta.dirname, "index.html"),
        app: resolve(import.meta.dirname, "app/index.html"),
      },
    },
  },
});
