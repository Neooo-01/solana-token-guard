"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const TG = require("../../docs/assets/js/core.js");
const gen = require("../../scripts/generate-pages");
const { plan, merge, build } = require("../../scripts/build");
const { extractMints } = require("../../scripts/discover");
const { scanMints, trackRevenue } = require("../../scripts/scanner");
const { rpcClient } = require("../../scripts/lib/net");
const { KEYS, mintAccount } = require("../helpers");

const ROOT = path.join(__dirname, "..", "..");
const shell = gen.extractShell(fs.readFileSync(path.join(ROOT, "docs", "index.html"), "utf8"));

function record(mint, extra = {}) {
  const scored = TG.scoreToken({ mint, account: mintAccount(), largest: [{ uiAmount: 10 }], market: { liquidityUsd: 50000, pairCount: 1, pairCreatedAt: Date.now() - 9e9 } });
  return { ...scored, checkedAt: "2026-12-01T00:00:00.000Z", ...extra };
}

test("token page escapes names and embeds canonical, JSON-LD and the lens", () => {
  const html = gen.renderTokenPage(record(KEYS.a, { name: '<script>alert("x")</script>', symbol: "</title><b>" }), { shell, siteUrl: "https://ex.com/tg" });
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("</title><b>"));
  assert.match(html, /<link rel="canonical" href="https:\/\/ex.com\/tg\/token\/7xKX[^"]+\/" \/>/);
  assert.match(html, /application\/ld\+json/);
  assert.match(html, /Safety score 100 out of 100/);
  assert.ok(!html.includes("{{root}}"));
  const ld = html.match(/<script type="application\/ld\+json">(.*?)<\/script>/s)[1];
  assert.doesNotThrow(() => JSON.parse(ld));
});

test("token page refuses an invalid mint", () => {
  assert.throws(() => gen.renderTokenPage(record("../../evil", { mint: "../../evil" }), { shell, siteUrl: "https://ex.com" }), /invalid mint/);
});

test("summary sentence counts flags", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount({ mintAuthority: KEYS.b }), largest: [{ uiAmount: 900 }], market: null });
  assert.match(gen.summarySentence({ ...r, checkedAt: "x" }), /2 red flags and 1 caution/);
});

test("sitemap and robots", () => {
  const xml = gen.buildSitemap("https://ex.com", [record(KEYS.a), { mint: "bad/../x", checkedAt: "x" }]);
  assert.equal((xml.match(/<url>/g) || []).length, 3);
  assert.match(xml, /<lastmod>2026-12-01<\/lastmod>/);
  assert.match(gen.buildRobots("https://ex.com"), /Sitemap: https:\/\/ex.com\/sitemap.xml/);
});

test("config.js exposes only public settings", () => {
  const js = gen.buildConfigJs({ siteUrl: "https://ex.com", publicRpcUrl: "https://rpc.example/?api-key=public", serverRpcUrl: "https://secret.example/?api-key=SECRET", feeWallet: "bad", feeBps: 1500 });
  assert.ok(!js.includes("SECRET"));
  assert.match(js, /"feeWallet": ""/);
  const cfg = {};
  new Function("window", js)(cfg);
  assert.equal(cfg.TG_CONFIG.feeBps, 1500);
});

test("offline build writes a complete site, safely, without leaking the server RPC", async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "tg-site-"));
  const state = path.join(out, "..", `${path.basename(out)}-state.json`);
  fs.writeFileSync(state, JSON.stringify({ scans: [record(KEYS.a, { symbol: "AAA" }), record(KEYS.b, { symbol: "BBB" }), { ...record(KEYS.c1), mint: "../../pwned" }] }));
  const logs = [];
  const res = await build({
    offline: true,
    log: (m) => logs.push(m),
    env: { OUT_DIR: out, STATE_FILE: state, SITE_URL: "https://ex.com/tg/", SOLANA_RPC_URL: "https://secret.example/?api-key=SERVERSECRET", PUBLIC_RPC_URL: "https://pub.example/", FEE_WALLET_ADDRESS: KEYS.owner },
  });
  assert.equal(res.pages, 2);
  for (const f of ["index.html", "404.html", "robots.txt", "sitemap.xml", "config.js", "badge.js", "dashboard.html", ".nojekyll", "browse/index.html", "data/index.json", "data/scans.json", `token/${KEYS.a}/index.html`, `data/token/${KEYS.b}.json`]) {
    assert.ok(fs.existsSync(path.join(out, f)), `missing ${f}`);
  }
  assert.ok(!fs.existsSync(path.join(out, "..", "pwned")));
  const all = [];
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : all.push(path.join(d, e.name))));
  walk(out);
  for (const f of all.filter((f) => /\.(html|js|json|txt|xml)$/.test(f))) {
    const text = fs.readFileSync(f, "utf8");
    assert.ok(!text.includes("SERVERSECRET"), `server RPC leaked into ${f}`);
    assert.ok(!text.includes("{{root}}"), `template left in ${f}`);
    assert.ok(!text.includes("your-username.github.io"), `placeholder URL left in ${f}`);
    assert.ok(!text.includes("<!-- csp -->"), `CSP marker left in ${f}`);
    if (f.endsWith(".html")) {
      assert.match(text, /Content-Security-Policy" content="default-src 'self'; script-src 'self';/, `CSP missing in ${f}`);
      assert.ok(!/<script>(?!\s*$)/.test(text), `inline script in ${f} would be blocked by CSP`);
    }
  }
  assert.match(fs.readFileSync(path.join(out, "index.html"), "utf8"), /connect-src 'self' https:\/\/api.dexscreener.com https:\/\/pub.example https:\/\/solana-rpc.publicnode.com/);
  assert.match(fs.readFileSync(path.join(out, "index.html"), "utf8"), /href="https:\/\/ex.com\/tg\/"/);
  assert.match(fs.readFileSync(path.join(out, "badge.js"), "utf8"), /https:\/\/ex.com\/tg"/);
  assert.match(fs.readFileSync(path.join(out, "config.js"), "utf8"), /pub.example/);
  fs.rmSync(out, { recursive: true, force: true });
  fs.rmSync(state, { force: true });
});

test("plan: seed and new tokens first, then partial, then stalest; capped", () => {
  const prev = [
    { mint: KEYS.c1, checkedAt: "2026-12-10", liquidityUsd: 10 },
    { mint: KEYS.c2, checkedAt: "2026-12-01", liquidityUsd: 99 },
    { mint: KEYS.c3, checkedAt: "2026-12-12", partial: true, liquidityUsd: 5 },
    { mint: "junk", checkedAt: "2026-12-12" },
  ];
  const p = plan({ seed: [KEYS.a], discovered: [KEYS.b, KEYS.a, "bad"], previous: prev, maxTracked: 10, scanBudget: 4 });
  assert.deepEqual(p.kept, [KEYS.a, KEYS.b, KEYS.c2, KEYS.c1, KEYS.c3]);
  assert.deepEqual(p.toScan, [KEYS.a, KEYS.b, KEYS.c3, KEYS.c2]);
  const capped = plan({ seed: [KEYS.a], discovered: [KEYS.b], previous: prev, maxTracked: 2, scanBudget: 0 });
  assert.deepEqual(capped.kept, [KEYS.a, KEYS.b]);
  assert.deepEqual(capped.toScan, []);
});

test("merge keeps old data on failure, drops non-tokens, preserves firstSeen", () => {
  const prev = new Map([
    [KEYS.a, { mint: KEYS.a, score: 10, firstSeen: "2026-01-01" }],
    [KEYS.b, { mint: KEYS.b, score: 20 }],
  ]);
  const out = merge({ kept: [KEYS.a, KEYS.b, KEYS.c1, KEYS.c2], prev, results: [{ mint: KEYS.a, score: 90 }, { mint: KEYS.c1, score: 70 }], removed: [KEYS.c2], seedSet: new Set([KEYS.c1]), now: Date.parse("2026-12-18") });
  assert.deepEqual(out.map((r) => [r.mint, r.score]), [[KEYS.a, 90], [KEYS.b, 20], [KEYS.c1, 70]]);
  assert.equal(out[0].firstSeen, "2026-01-01");
  assert.equal(out[2].firstSeen, "2026-12-18T00:00:00.000Z");
  assert.equal(out[2].seed, true);
});

test("discover keeps only valid, unique Solana mints", () => {
  const mints = extractMints([
    [{ chainId: "solana", tokenAddress: KEYS.a }, { chainId: "base", tokenAddress: KEYS.b }, { chainId: "solana", tokenAddress: "../../x" }],
    [{ chainId: "solana", tokenAddress: KEYS.a }, { chainId: "solana", tokenAddress: KEYS.b }, null],
    { not: "an array" },
  ]);
  assert.deepEqual(mints, [KEYS.a, KEYS.b]);
});

function fakeRpc(handlers) {
  const calls = [];
  const rpc = async (method, params) => {
    calls.push(method);
    const h = handlers[method];
    if (!h) throw new Error(`unexpected ${method}`);
    return h(params);
  };
  rpc.calls = calls;
  return rpc;
}

test("scanner: unreadable tokens are failed (kept), non-mints removed, holder breaker trips", async (t) => {
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => [] });
  t.after(() => (global.fetch = realFetch));
  const mints = [KEYS.a, KEYS.b, KEYS.c1, KEYS.c2, KEYS.c3, KEYS.c4, KEYS.c5];
  const rpc = fakeRpc({
    getMultipleAccounts: ([group]) => ({ value: group.map((m) => (m === KEYS.b ? { owner: TG.PROGRAMS.token, data: { parsed: { type: "account", info: {} } } } : m === KEYS.c1 ? null : mintAccount())) }),
    getTokenLargestAccounts: () => {
      throw new Error("429");
    },
  });
  const res = await scanMints({ rpc, mints: [...mints, "bad"], log: () => {}, holderGapMs: 0 });
  assert.deepEqual(res.removed.sort(), [KEYS.b, KEYS.c1].sort());
  assert.deepEqual(res.failed, ["bad"]);
  assert.equal(res.results.length, 5);
  assert.ok(res.results.every((r) => r.partial && r.checks.find((c) => c.id === "holders").status === "unknown"));
  assert.ok(rpc.calls.filter((c) => c === "getTokenLargestAccounts").length <= 5, "breaker should stop holder calls");
});

test("scanner: RPC outage marks the batch failed, never scored 0", async (t) => {
  const realFetch = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => [] });
  t.after(() => (global.fetch = realFetch));
  const rpc = fakeRpc({
    getMultipleAccounts: () => {
      throw new Error("HTTP 503");
    },
  });
  const res = await scanMints({ rpc, mints: [KEYS.a, KEYS.b], log: () => {} });
  assert.deepEqual(res.results, []);
  assert.deepEqual(res.failed.sort(), [KEYS.a, KEYS.b].sort());
});

test("revenue: counts new signatures and only positive balance changes", async () => {
  let balance = 1_000_000;
  let sigs = [{ signature: "s2" }, { signature: "s1" }];
  const seenUntil = [];
  const rpc = fakeRpc({
    getBalance: () => ({ value: balance }),
    getSignaturesForAddress: ([, opts]) => {
      seenUntil.push(opts.until || null);
      return sigs;
    },
  });
  let r = await trackRevenue({ rpc, wallet: KEYS.owner, previous: null, now: 1 });
  assert.equal(r.txCount, 2);
  assert.equal(r.earnedLamports, 0);
  balance = 1_500_000;
  sigs = [{ signature: "s3" }];
  r = await trackRevenue({ rpc, wallet: KEYS.owner, previous: r, now: 2 });
  assert.equal(r.earnedLamports, 500_000);
  assert.equal(r.txCount, 3);
  balance = 100_000; // swept to cold storage
  sigs = [];
  r = await trackRevenue({ rpc, wallet: KEYS.owner, previous: r, now: 3 });
  assert.equal(r.earnedLamports, 500_000);
  assert.equal(r.lastSignature, "s3");
  assert.deepEqual(seenUntil, [null, "s2", "s3"]);
  assert.equal(await trackRevenue({ rpc, wallet: "", previous: null }), null);
});

test("rpcClient retries HTTP 429 and RPC-level rate limits, then succeeds", async (t) => {
  let hits = 0;
  const server = http.createServer((req, res) => {
    hits++;
    if (hits === 1) {
      res.writeHead(429);
      return res.end();
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (hits === 2) return res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: 429, message: "Too many requests" } }));
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: 42 }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const rpc = rpcClient(`http://127.0.0.1:${server.address().port}`, { baseDelayMs: 5 });
  assert.equal(await rpc("getSlot", []), 42);
  assert.equal(hits, 3);
});

test("rpcClient surfaces real RPC errors without endless retries", async (t) => {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Invalid param" } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const rpc = rpcClient(`http://127.0.0.1:${server.address().port}`, { baseDelayMs: 5 });
  await assert.rejects(rpc("getAccountInfo", ["x"]), /Invalid param/);
});
