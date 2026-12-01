// The Playwright run (task 10) on `make fork`. `pnpm --filter web e2e` runs e2e/prepare.mjs first (deploy
// on the fork, test build), then these tests against web/out served with the generated headers.
import { defineConfig, devices } from "@playwright/test";

const PORT = 4519;

export default defineConfig({
  testDir: "./e2e",
  timeout: 240_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node e2e/serve.mjs ${PORT}`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: false,
  },
});
