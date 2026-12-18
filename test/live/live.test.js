"use strict";
/* Hits the real services: mainnet RPC (server-side) and DexScreener. Run with `npm run test:live`. */
const test = require("node:test");
const assert = require("node:assert/strict");
const TG = require("../../docs/assets/js/core.js");
const { discover } = require("../../scripts/discover");
const { scanMints, fetchMarkets } = require("../../scripts/scanner");
const { rpcClient } = require("../../scripts/lib/net");
const seed = require("../../data/seed.json");

const rpc = rpcClient(process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com");

test("every known issuer and every seed token is a real mint on mainnet", async () => {
  const mints = [...new Set([...Object.keys(TG.KNOWN), ...seed])];
  const res = await rpc("getMultipleAccounts", [mints, { encoding: "jsonParsed" }]);
  res.value.forEach((acc, i) => assert.equal(acc?.data?.parsed?.type, "mint", `${mints[i]} is not a mint`));
});

test("discovery returns valid Solana mints", async () => {
  const mints = await discover({ log: () => {} });
  assert.ok(mints.length > 0, "DexScreener returned nothing");
  assert.ok(mints.every(TG.isValidAddress));
});

test("market data is sane for liquid tokens", async () => {
  const markets = await fetchMarkets(["DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"], { log: () => {} });
  for (const m of markets.values()) {
    assert.ok(m.liquidityUsd > 50000 && m.liquidityUsd < 5e9, `liquidity ${m.liquidityUsd} out of range`);
    assert.ok(m.pairCreatedAt < Date.now() - 30 * 86400000);
  }
});

test("scanner scores real tokens end to end", async () => {
  const { results, failed, removed } = await scanMints({ rpc, mints: seed.slice(0, 4), log: () => {} });
  assert.deepEqual(removed, []);
  assert.equal(results.length + failed.length, 4);
  for (const r of results) {
    assert.ok(r.score >= 0 && r.score <= 100);
    assert.ok(r.checks.length >= 4);
    assert.ok(r.symbol, "symbol from market data");
  }
  const usdc = results.find((r) => r.mint === "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
  if (usdc) assert.equal(usdc.level, "low", "USDC must not be flagged high risk");
});
