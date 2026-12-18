#!/usr/bin/env node
"use strict";
/*
 * build.js: one run of the whole pipeline, as GitHub Actions does it every
 * 30 minutes.
 *
 *   1. copy docs/ to _site/
 *   2. load the previous state from the live site (no commits needed)
 *   3. discover trending tokens, pick what to (re)scan within the budget
 *   4. scan, keeping old results for anything that failed to read
 *   5. read the fee wallet, write pages, sitemap, data and config
 *
 * `--offline` skips every network call and builds from STATE_FILE (or an
 * empty state): used by the UI tests and for local preview.
 *
 * Environment (all optional):
 *   SITE_URL              https://<user>.github.io/<repo>
 *   SOLANA_RPC_URL        server-side RPC for the scanner (secret)
 *   PUBLIC_RPC_URL        browser RPC, domain-locked key (public, goes in config.js)
 *   FEE_WALLET_ADDRESS    public address that receives the cleanup fee
 *   FEE_BPS               fee in basis points of reclaimed rent (default 1500 = 15%)
 *   SCAN_BUDGET           tokens to (re)scan per run (default 120)
 *   MAX_TRACKED           tokens kept on the site (default 600)
 *   STATE_FILE            local scans.json to start from instead of the live site
 *   OUT_DIR               output folder (default _site)
 */
const fs = require("fs");
const path = require("path");
const TG = require("../docs/assets/js/core.js");
const { discover } = require("./discover");
const { scanMints, trackRevenue } = require("./scanner");
const { writeSite, PLACEHOLDER_URL } = require("./generate-pages");
const { fetchJson, rpcClient } = require("./lib/net");

const ROOT = path.join(__dirname, "..");

function config(env = process.env) {
  const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);
  const siteUrl = (env.SITE_URL || PLACEHOLDER_URL).trim().replace(/\/$/, "");
  return {
    siteUrl,
    serverRpcUrl: env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
    publicRpcUrl: env.PUBLIC_RPC_URL || "",
    feeWallet: (env.FEE_WALLET_ADDRESS || "").trim(),
    feeBps: Math.max(0, Math.min(5000, int(env.FEE_BPS, 1500))),
    scanBudget: int(env.SCAN_BUDGET, 120),
    maxTracked: int(env.MAX_TRACKED, 600),
    stateFile: env.STATE_FILE || "",
    outDir: path.resolve(ROOT, env.OUT_DIR || "_site"),
    builtAt: Date.now(),
  };
}

function readJsonFile(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

async function loadPrevious(cfg, { offline, log }) {
  if (cfg.stateFile) {
    return { scans: readJsonFile(cfg.stateFile, { scans: [] }).scans || [], revenue: null, source: cfg.stateFile };
  }
  if (offline || cfg.siteUrl === PLACEHOLDER_URL) return { scans: [], revenue: null, source: "empty" };
  const bust = `?t=${Date.now()}`;
  const [scans, revenue] = await Promise.all([
    fetchJson(`${cfg.siteUrl}/data/scans.json${bust}`, {}, { retries: 2 }).catch(() => null),
    fetchJson(`${cfg.siteUrl}/data/revenue.json${bust}`, {}, { retries: 2 }).catch(() => null),
  ]);
  if (!scans) log("state: no previous scans on the live site (first deploy?); starting fresh");
  return { scans: (scans && Array.isArray(scans.scans) && scans.scans) || [], revenue, source: scans ? "live site" : "empty" };
}

/**
 * Pure: decides which tokens stay on the site and which get scanned this run.
 * New tokens first, then ones missing data, then the stalest.
 */
function plan({ seed, discovered, previous, maxTracked, scanBudget }) {
  const prev = new Map(previous.filter((r) => r && TG.isValidAddress(r.mint)).map((r) => [r.mint, r]));
  const tracked = [];
  const seen = new Set();
  const push = (m) => {
    if (TG.isValidAddress(m) && !seen.has(m)) {
      seen.add(m);
      tracked.push(m);
    }
  };
  seed.forEach(push);
  discovered.forEach(push);
  [...prev.values()].sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0)).forEach((r) => push(r.mint));
  const kept = tracked.slice(0, Math.max(seed.length, maxTracked));

  const fresh = kept.filter((m) => !prev.has(m));
  const partial = kept.filter((m) => prev.has(m) && prev.get(m).partial);
  const stale = kept
    .filter((m) => prev.has(m) && !prev.get(m).partial)
    .sort((a, b) => new Date(prev.get(a).checkedAt) - new Date(prev.get(b).checkedAt));
  const toScan = [...new Set([...fresh, ...partial, ...stale])].slice(0, Math.max(0, scanBudget));
  return { kept, toScan, prev };
}

/** Pure: merges this run's scan into the previous records. */
function merge({ kept, prev, results, removed, seedSet, now }) {
  const byMint = new Map(results.map((r) => [r.mint, r]));
  const drop = new Set(removed);
  const out = [];
  for (const mint of kept) {
    if (drop.has(mint)) continue;
    const old = prev.get(mint);
    const neu = byMint.get(mint);
    if (neu) out.push({ ...neu, firstSeen: old?.firstSeen || new Date(now).toISOString(), seed: seedSet.has(mint) || undefined });
    else if (old) out.push(old);
  }
  return out;
}

function copyDir(src, dest) {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true });
}

async function build({ offline = false, env = process.env, log = console.log } = {}) {
  const cfg = config(env);
  const t0 = Date.now();
  copyDir(path.join(ROOT, "docs"), cfg.outDir);

  const seed = readJsonFile(path.join(ROOT, "data", "seed.json"), []).filter(TG.isValidAddress);
  const previous = await loadPrevious(cfg, { offline, log });
  log(`state: ${previous.scans.length} previous record(s) from ${previous.source}`);

  let records = previous.scans.filter((r) => r && TG.isValidAddress(r.mint));
  let revenue = previous.revenue;

  if (!offline) {
    const discovered = await discover({ log });
    const { kept, toScan, prev } = plan({ seed, discovered, previous: records, maxTracked: cfg.maxTracked, scanBudget: cfg.scanBudget });
    log(`plan: tracking ${kept.length}, scanning ${toScan.length} this run`);
    const rpc = rpcClient(cfg.serverRpcUrl);
    const { results, removed } = await scanMints({ rpc, mints: toScan, now: cfg.builtAt, log });
    records = merge({ kept, prev, results, removed, seedSet: new Set(seed), now: cfg.builtAt });
    try {
      revenue = await trackRevenue({ rpc, wallet: cfg.feeWallet, previous: previous.revenue, now: cfg.builtAt });
    } catch (err) {
      log(`revenue: read failed (${err.message}); keeping previous`);
    }
  }

  const { pages } = writeSite({ outDir: cfg.outDir, records, revenue, cfg });
  log(`build: ${pages} token page(s) written to ${path.relative(ROOT, cfg.outDir)} in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  if (!cfg.publicRpcUrl) log("note: PUBLIC_RPC_URL is not set, so wallet cleanup is switched off on the site");
  if (!TG.isValidAddress(cfg.feeWallet)) log("note: FEE_WALLET_ADDRESS is not set or invalid, so cleanups charge no fee");
  return { cfg, records, revenue, pages };
}

module.exports = { build, plan, merge, config };

if (require.main === module) {
  build({ offline: process.argv.includes("--offline") }).catch((err) => {
    console.error("build failed:", err);
    process.exit(1);
  });
}
