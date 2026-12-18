// UI tests run against an offline build with a mocked RPC and a mock
// Wallet Standard wallet, so they are deterministic and touch no real funds.
const { defineConfig, devices } = require("@playwright/test");

const PORT = 4174;
module.exports = defineConfig({
  testDir: "test/ui",
  timeout: 45000,
  fullyParallel: true,
  retries: 0,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: "retain-on-failure" },
  webServer: {
    command: "node scripts/build.js --offline && node scripts/serve.js",
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      OUT_DIR: "_site-test",
      PORT: String(PORT),
      STATE_FILE: "test/fixtures/scans.json",
      SITE_URL: `http://127.0.0.1:${PORT}`,
      PUBLIC_RPC_URL: "https://rpc.mock.test/",
      FEE_WALLET_ADDRESS: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
      FEE_BPS: "1500",
    },
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"], viewport: { width: 1366, height: 900 } } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
});
