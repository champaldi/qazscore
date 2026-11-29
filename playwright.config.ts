import { defineConfig, devices } from "@playwright/test";

// Smoke tests against the dev-only mock backend (src/devMock.ts): no network, no real accounts.
export default defineConfig({
  testDir: "e2e",
  use: { baseURL: "http://localhost:5181" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "npx vite --port 5181 --strictPort",
    url: "http://localhost:5181/app/",
    env: { VITE_MOCK: "1" },
    reuseExistingServer: true,
  },
});
