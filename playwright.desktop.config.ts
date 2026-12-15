import { defineConfig } from "@playwright/test";

/**
 * Desktop shell E2E uses the real Electron main/server/renderer boundary. It is
 * separate from the browser suite because it needs the built desktop stage and
 * the Electron binary from `desktop/node_modules`.
 */
export default defineConfig({
  testDir: "tests/desktop",
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    actionTimeout: 15_000,
    trace: "off",
  },
});
