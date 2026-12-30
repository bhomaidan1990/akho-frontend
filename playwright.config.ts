import { defineConfig } from "@playwright/test";
import { createArgosReporterOptions } from "@argos-ci/playwright/reporter";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./test-results",
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  workers: 1,
  timeout: 45_000,
  reporter: [
    ...(process.env.CI
      ? [["list"], ["github"], ["html", { outputFolder: "playwright-report", open: "never" }], ["json", { outputFile: "test-results/results.json" }]]
      : [["list"], ["html", { outputFolder: "playwright-report", open: "never" }]]),
    ["@argos-ci/playwright/reporter", createArgosReporterOptions({ uploadToArgos: process.env.CI === "true" && process.env.ARGOS_ENABLED === "true", ignoreUploadFailures: false })],
  ] as any,
  use: {
    baseURL: "http://127.0.0.1:4173",
    browserName: "chromium",
    headless: true,
    launchOptions: { args: ["--disable-lcd-text", "--font-render-hinting=none"] },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    video: "retain-on-failure",
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4173 --strictPort",
    cwd: import.meta.dirname,
    url: "http://127.0.0.1:4173",
    timeout: 120_000,
    reuseExistingServer: !process.env.CI,
  },
});
