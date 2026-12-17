import { tmpdir } from "node:os";
import path from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * End-to-end journeys (`pnpm test:e2e`): the built app on embedded PGlite, with a fresh
 * database per run and an SMTP sink standing in for Mailpit. Needs `pnpm build` first and
 * a Playwright browser (`pnpm exec playwright install chromium`).
 */
const PORT = 3100;
const SMTP_PORT = 12525;
const dataDir = path.resolve(".e2e-data");
const fixture = path.join(tmpdir(), "ooohm-e2e-fixture.json");

process.env.E2E_FIXTURE = fixture;
process.env.E2E_SMTP_PORT = String(SMTP_PORT);
process.env.E2E_BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "tests/e2e",
  testMatch: "**/*.spec.ts",
  // One server and one embedded database: journeys run one after another.
  workers: 1,
  fullyParallel: false,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://localhost:${PORT}`, trace: "retain-on-failure" },
  webServer: {
    command: `node_modules/.bin/tsx --conditions=react-server tests/e2e/prepare.mts && node_modules/.bin/next start -p ${PORT}`,
    url: `http://localhost:${PORT}/sign-in`,
    timeout: 120_000,
    reuseExistingServer: false,
    env: {
      OOOHM_DB: "embedded",
      OOOHM_DATA_DIR: dataDir,
      E2E_FIXTURE: fixture,
      BETTER_AUTH_SECRET: "e2e-secret-e2e-secret-e2e-secret-e2e-secret",
      BETTER_AUTH_URL: `http://localhost:${PORT}`,
      WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"),
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: String(SMTP_PORT),
      SMTP_SECURE: "false",
      SMTP_REQUIRE_TLS: "false",
      MAIL_FROM: "OOOhm <no-reply@example.com>",
      OOOHM_TAINT_PROBE: "1",
      LOG_LEVEL: "warn",
    },
  },
});
