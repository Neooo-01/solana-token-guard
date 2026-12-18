"use strict";
const { test, expect } = require("@playwright/test");
const web3 = require("@solana/web3.js");
const TG = require("../../docs/assets/js/core.js");
const M = require("./mocks");

function watchErrors(page) {
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/Failed to load resource/.test(m.text()) && errors.push(m.text()));
  return errors;
}

async function noHorizontalOverflow(page) {
  const { sw, cw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth }));
  expect(sw, "page scrolls sideways").toBeLessThanOrEqual(cw + 1);
}

test("home renders the lens, nav and checker with no errors", async ({ page }) => {
  const errors = watchErrors(page);
  await M.mockNetwork(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Check a Solana token before you buy it.");
  await expect(page.locator("#lens svg [data-node]")).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Check token" })).toBeVisible();
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "http://127.0.0.1:4174/");
  await noHorizontalOverflow(page);
  expect(errors).toEqual([]);
});

test("a risky token lights the lens and lists every check", async ({ page }) => {
  const errors = watchErrors(page);
  await M.mockNetwork(page);
  await page.goto("/");
  await page.getByLabel("Token mint address").fill(M.RISKY);
  await page.getByRole("button", { name: "Check token" }).click();
  const result = page.locator("#result");
  // 100 - 30 mint authority - 15 holders (top 10 = 80%) - 15 thin liquidity - 10 under a day old
  await expect(result.locator(".score-big")).toContainText("30", { timeout: 15000 });
  await expect(result).toContainText("New tokens can still be minted");
  await expect(result).toContainText("Risky Cat");
  await expect(result).toContainText("High risk signals");
  await expect(result.locator(".ledger li")).toHaveCount(5);
  await expect(page.locator('#lens [data-node="supply"].lit')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`\\?mint=${M.RISKY}$`));
  await expect(page.locator("#lens .center-score")).toHaveText("30", { timeout: 5000 });
  expect(errors).toEqual([]);
});

test("invalid input is caught before any network call", async ({ page }) => {
  const calls = await M.mockNetwork(page);
  await page.goto("/");
  await page.getByLabel("Token mint address").fill("not-an-address");
  await page.getByRole("button", { name: "Check token" }).click();
  await expect(page.locator("#mintError")).toContainText("isn't a Solana address");
  expect(calls).toEqual([]);
});

test("script in a deep link is never executed", async ({ page }) => {
  await M.mockNetwork(page);
  await page.goto(`/?mint=${encodeURIComponent('<img src=x onerror="window.__xss=1">')}`);
  await expect(page.locator("#mintError")).toContainText("isn't a Solana address");
  expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  expect(await page.locator("#result img").count()).toBe(0);
});

test("a token account instead of a mint gets a clear explanation", async ({ page }) => {
  await M.mockNetwork(page);
  await page.goto(`/?mint=${M.WALLET_ACCT}`);
  await expect(page.locator("#result")).toContainText("not a token mint");
  await expect(page.locator("#result")).toContainText("Paste the token's mint address");
});

test("a method the RPC blocks is asked once, not retried, and the check still scores", async ({ page }) => {
  const calls = await M.mockNetwork(page, { block: ["getTokenLargestAccounts"] });
  await page.goto(`/?mint=${M.RISKY}`);
  await expect(page.locator("#result")).toContainText("Holder spread not checked", { timeout: 15000 });
  await expect(page.locator("#result .score-big")).toBeVisible();
  // tried once on the configured RPC, once on the fallback
  expect(calls.filter((m) => m === "getTokenLargestAccounts")).toHaveLength(2);
});

test("an RPC outage says so instead of scoring", async ({ page }) => {
  await M.mockNetwork(page, { rpcDown: true });
  await page.goto(`/?mint=${M.RISKY}`);
  await expect(page.locator("#result")).toContainText("Couldn't reach Solana", { timeout: 20000 });
  await expect(page.locator("#result .score-big")).toHaveCount(0);
});

test("wallet cleanup: summary, receipt and the exact transaction signed", async ({ page }) => {
  const errors = watchErrors(page);
  await M.installWallet(page);
  await M.mockNetwork(page);
  await page.goto("/#wallet");
  await page.getByRole("button", { name: "Mock Wallet" }).click();
  const vault = page.locator("#vault");
  await expect(vault.locator(".tally dd").first()).toHaveText("3");
  await expect(vault).toContainText("1 account can't be closed: frozen by the token's issuer");
  const rent = 3 * 2039280;
  const fee = TG.computeFee(rent, 1500);
  await expect(vault.locator(".receipt")).toContainText(`−${TG.lamportsToSol(fee)} SOL`);
  await expect(vault.locator(".receipt")).toContainText("Token Guard fee (15%)");

  await vault.getByRole("button", { name: /^Return .* SOL to my wallet$/ }).click();
  await expect(vault).toContainText("Back in your wallet", { timeout: 15000 });
  await expect(vault.locator('a[href^="https://solscan.io/tx/"]')).toHaveCount(1);

  const signed = await page.evaluate(() => window.__signed);
  expect(signed).toHaveLength(1);
  const tx = web3.Transaction.from(Buffer.from(signed[0]));
  expect(tx.feePayer.toBase58()).toBe(M.OWNER);
  const closes = tx.instructions.filter((i) => i.programId.toBase58() === TG.PROGRAMS.token);
  expect(closes.map((i) => i.keys[0].pubkey.toBase58()).sort()).toEqual([...M.EMPTY].sort());
  for (const c of closes) {
    expect(c.data[0]).toBe(9);
    expect(c.keys[1].pubkey.toBase58()).toBe(M.OWNER);
  }
  const transfer = tx.instructions.find((i) => i.programId.equals(web3.SystemProgram.programId));
  expect(transfer.keys[1].pubkey.toBase58()).toBe(M.FEE_WALLET);
  expect(Number(Buffer.from(transfer.data).readBigUInt64LE(4))).toBe(fee);
  expect(tx.instructions.some((i) => i.keys.some((k) => k.pubkey.toBase58() === M.FROZEN))).toBe(false);
  expect(tx.instructions.some((i) => i.keys.some((k) => k.pubkey.toBase58() === M.HOLDING))).toBe(false);
  expect(errors).toEqual([]);
});

test("burning needs an explicit confirmation and adds a burn instruction", async ({ page }) => {
  await M.installWallet(page);
  await M.mockNetwork(page);
  await page.goto("/#wallet");
  await page.getByRole("button", { name: "Mock Wallet" }).click();
  const vault = page.locator("#vault");
  await vault.getByText(/Burn tokens you don't want/).click();
  await vault.locator(`[data-burn="${M.HOLDING}"]`).check();
  const go = vault.getByRole("button", { name: /SOL to my wallet$/ });
  await expect(go).toBeDisabled();
  await vault.locator('[data-act="confirm-burn"]').check();
  await expect(go).toBeEnabled();
  await go.click();
  await expect(vault).toContainText("Back in your wallet", { timeout: 15000 });
  const signed = await page.evaluate(() => window.__signed);
  const tx = web3.Transaction.from(Buffer.from(signed[0]));
  const burn = tx.instructions.find((i) => i.data[0] === 15);
  expect(burn.keys[0].pubkey.toBase58()).toBe(M.HOLDING);
  expect(Number(Buffer.from(burn.data).readBigUInt64LE(1))).toBe(250);
});

test("declining in the wallet stops cleanly", async ({ page }) => {
  await M.installWallet(page, { reject: true });
  await M.mockNetwork(page);
  await page.goto("/#wallet");
  await page.getByRole("button", { name: "Mock Wallet" }).click();
  await page.locator("#vault").getByRole("button", { name: /SOL to my wallet$/ }).click();
  await expect(page.locator("#vault")).toContainText("You declined the transaction in your wallet.");
  await expect(page.locator("#vault")).toContainText("Nothing else was sent");
});

test("no wallet installed offers install links", async ({ page }) => {
  await M.mockNetwork(page);
  await page.goto("/#wallet");
  await expect(page.locator("#vault")).toContainText("No Solana wallet found");
});

test("token page, browse filter and 404", async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto("/browse/");
  const rows = page.locator("#rows tr:not([hidden])");
  const total = await rows.count();
  expect(total).toBeGreaterThan(10);
  await page.getByPlaceholder("Filter by name, symbol or address").fill("bonk");
  await expect(rows).toHaveCount(1);
  await rows.first().getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Is Bonk safe?");
  await expect(page.locator(".lens svg")).toBeVisible();
  await expect(page.getByRole("link", { name: "Re-check live" })).toHaveAttribute("href", /\?mint=DezX/);
  await noHorizontalOverflow(page);
  const res = await page.goto("/token/doesnotexist/");
  expect(res.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("This page doesn't exist.");
  expect(errors).toEqual([]);
});

test("embeddable badge renders a score in a shadow root", async ({ page }) => {
  await page.goto("/browse/");
  await page.setContent(`<div data-token-guard="DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"></div><div data-token-guard="${M.RISKY}"></div><script src="http://127.0.0.1:4174/badge.js"></script>`);
  const text = await page.waitForFunction(() => {
    const els = document.querySelectorAll("[data-token-guard]");
    const t = [...els].map((e) => e.shadowRoot && e.shadowRoot.textContent);
    return t.every(Boolean) ? t : null;
  });
  const [known, unknown] = await text.jsonValue();
  expect(known).toMatch(/Token Guard\d+\/100/);
  expect(unknown).toContain("Check on Token Guard");
});

test("dashboard reports setup state", async ({ page }) => {
  await page.goto("/dashboard.html");
  await expect(page.locator("#health")).toContainText("wallet cleanup is on");
  await expect(page.locator("#tokens")).not.toHaveText("n/a");
});
