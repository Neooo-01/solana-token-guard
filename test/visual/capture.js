// Captures the motion moments (lens mid-inspection, result, wallet summary,
// done state) at desktop and mobile size for a visual review. Not a pass/fail test.
const { chromium } = require("@playwright/test");
const M = require("../ui/mocks");
const out = process.argv[2] || "test-results/visual";
const base = process.argv[3] || "http://127.0.0.1:4174";

(async () => {
  const browser = await chromium.launch();
  for (const [name, viewport] of [["desktop", { width: 1366, height: 900 }], ["mobile", { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport, reducedMotion: "no-preference", deviceScaleFactor: 1 });
    await M.installWallet(page);
    await M.mockNetwork(page);
    await page.goto(base + "/");
    await page.waitForTimeout(1800);
    await page.screenshot({ path: `${out}/${name}-1-hero.png` });
    await page.getByLabel("Token mint address").fill(M.RISKY);
    await page.getByRole("button", { name: "Check token" }).click();
    await page.waitForTimeout(450);
    await page.screenshot({ path: `${out}/${name}-2-inspecting.png` });
    await page.waitForTimeout(2400);
    await page.screenshot({ path: `${out}/${name}-3-scored.png` });
    await page.locator("#result").scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${out}/${name}-4-result.png` });
    await page.goto(base + "/#wallet");
    await page.getByRole("button", { name: "Mock Wallet" }).click();
    await page.waitForTimeout(800);
    await page.locator("#vault").screenshot({ path: `${out}/${name}-5-wallet.png` });
    await page.locator("#vault").getByRole("button", { name: /SOL to my wallet$/ }).click();
    await page.waitForTimeout(700);
    await page.locator("#vault").screenshot({ path: `${out}/${name}-6-done.png` });
    await page.close();
  }
  await browser.close();
})();
