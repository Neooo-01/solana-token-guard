"use strict";
/*
 * Scores a batch of mints with the same rules the live checker uses
 * (docs/assets/js/core.js), plus reads the fee wallet for the operator
 * dashboard. Read-only: no key, nothing here can sign or move funds.
 *
 * Failure rule: a token we couldn't read is reported as `failed`, never
 * scored. The build keeps that token's previous result instead.
 */
const TG = require("../docs/assets/js/core.js");
const { fetchJson, mapLimit, chunk } = require("./lib/net");

/**
 * DexScreener's token-pairs endpoint returns up to 30 pools per token (the
 * batch /tokens endpoint returns only one, often not the biggest). Limit is
 * 300 requests/minute; we stay near 4/second.
 */
async function fetchMarkets(mints, { log = console.log, gapMs = 220 } = {}) {
  const markets = new Map();
  let failures = 0;
  await mapLimit(mints, 2, gapMs, async (mint) => {
    try {
      const pairs = await fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`, {}, { retries: 3 });
      markets.set(mint, TG.summarizeMarket(pairs, mint));
    } catch {
      failures++; // left unset: scoreToken treats undefined as "not checked", not as "no pool"
    }
  });
  if (failures) log(`scan: market data failed for ${failures} token(s)`);
  return markets;
}

/**
 * @returns {Promise<{results: object[], failed: string[], removed: string[]}>}
 *   results: scored records; failed: RPC trouble, keep old data;
 *   removed: not a token at all, drop from the watchlist.
 */
async function scanMints({ rpc, mints, now = Date.now(), log = console.log, holderGapMs = 350 }) {
  const valid = mints.filter(TG.isValidAddress);
  const accounts = new Map();
  const failed = new Set(mints.filter((m) => !TG.isValidAddress(m)));

  for (const group of chunk(valid, 100)) {
    try {
      const res = await rpc("getMultipleAccounts", [group, { encoding: "jsonParsed", commitment: "confirmed" }]);
      group.forEach((mint, i) => accounts.set(mint, res.value[i]));
    } catch (err) {
      log(`scan: account read failed for ${group.length} token(s): ${err.message}`);
      group.forEach((m) => failed.add(m));
    }
  }

  const readable = valid.filter((m) => accounts.has(m));
  const markets = await fetchMarkets(readable, { log });

  const removed = [];
  const results = [];
  const mintsToScore = readable.filter((m) => {
    const acc = accounts.get(m);
    if (!acc || acc.data?.parsed?.type !== "mint") {
      removed.push(m);
      return false;
    }
    return true;
  });

  // Circuit breaker: the free public RPC rate-limits this method hard. After
  // a few failures in a row, stop asking this run instead of burning minutes
  // on retries; those tokens are marked partial and retried first next run.
  let streak = 0;
  let skipped = 0;
  const holders = await mapLimit(mintsToScore, 2, holderGapMs, async (mint) => {
    if (streak >= 4) {
      skipped++;
      return null;
    }
    try {
      const res = await rpc("getTokenLargestAccounts", [mint, { commitment: "confirmed" }], { retries: 2 });
      streak = 0;
      return res.value;
    } catch {
      streak++;
      return null; // scored without holder data and marked partial
    }
  });
  if (skipped) log(`scan: holder lookups paused after repeated rate limits (${skipped} skipped); set SOLANA_RPC_URL to a keyed RPC`);

  mintsToScore.forEach((mint, i) => {
    const scored = TG.scoreToken({ mint, account: accounts.get(mint), largest: holders[i], market: markets.get(mint), now });
    if (scored.error) {
      removed.push(mint);
      return;
    }
    const market = markets.get(mint);
    results.push({
      ...scored,
      checks: scored.checks.map(({ id, status, title, detail }) => ({ id, status, title, detail })),
      priceUsd: market?.priceUsd ?? null,
      volume24hUsd: market?.volume24hUsd ?? null,
      pairCreatedAt: market?.pairCreatedAt ?? null,
      dexUrl: market?.url ?? null,
      checkedAt: new Date(now).toISOString(),
    });
  });

  log(`scan: ${results.length} scored, ${failed.size} failed (kept old data), ${removed.length} not tokens`);
  return { results, failed: [...failed], removed };
}

/**
 * Fee-wallet tracking. Counts new incoming signatures since the last run and
 * records the balance; "earned" in the dashboard is the sum of balance
 * increases, so sweeping the wallet out doesn't erase history.
 */
async function trackRevenue({ rpc, wallet, previous, now = Date.now() }) {
  if (!wallet || !TG.isValidAddress(wallet)) return previous || null;
  const prev = previous && previous.wallet === wallet ? previous : { wallet, history: [], earnedLamports: 0, txCount: 0, lastSignature: null };
  const balance = await rpc("getBalance", [wallet, { commitment: "confirmed" }]);
  const opts = { limit: 1000 };
  if (prev.lastSignature) opts.until = prev.lastSignature;
  const sigs = await rpc("getSignaturesForAddress", [wallet, opts]);

  const lamports = balance.value;
  const last = prev.history.at(-1);
  const delta = last ? lamports - last.lamports : 0;
  const history = [...prev.history, { at: new Date(now).toISOString(), lamports, newTx: sigs.length }].slice(-2000);
  return {
    wallet,
    updatedAt: new Date(now).toISOString(),
    lamports,
    earnedLamports: prev.earnedLamports + Math.max(0, delta),
    txCount: prev.txCount + sigs.length,
    lastSignature: sigs[0]?.signature || prev.lastSignature,
    history,
  };
}

module.exports = { scanMints, fetchMarkets, trackRevenue };
