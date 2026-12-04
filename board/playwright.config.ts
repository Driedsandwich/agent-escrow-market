import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./test",
  testMatch: "smoke.spec.ts",
  outputDir: "./node_modules/.cache/playwright-results",
  use: { ...devices["Desktop Chrome"], baseURL, viewport: { width: 1280, height: 720 } },
  webServer: {
    command: "pnpm build && pnpm preview --host 127.0.0.1 --port 4173 --strictPort",
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
