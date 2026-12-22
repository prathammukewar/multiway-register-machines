import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  timeout: 120_000,
  expect: { timeout: 12_000 },
  fullyParallel: true,
  workers: 4,
  retries: 1,
  reporter: [["list"]],
  use: { baseURL: "http://localhost:8321" },
  webServer: {
    command: "python3 -m http.server 8321 --directory ../dist",
    port: 8321,
    reuseExistingServer: true,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } },
    { name: "dark", use: { ...devices["Desktop Chrome"], viewport: { width: 1180, height: 800 }, colorScheme: "dark" } },
    { name: "phone", use: { ...devices["Pixel 7"] } },
    { name: "firefox", use: { ...devices["Desktop Firefox"], viewport: { width: 1440, height: 900 } } },
    { name: "safari", use: { ...devices["Desktop Safari"], viewport: { width: 1440, height: 900 } } },
  ],
});
