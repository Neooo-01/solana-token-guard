#!/usr/bin/env node
"use strict";
/* Renders docs/og.png (1200x630 social card) with Playwright. Dev-only; run after changing the brand. */
const path = require("path");
const fs = require("fs");
const { chromium } = require("@playwright/test");
const Lens = require("../docs/assets/js/lens.js");

const css = fs.readFileSync(path.join(__dirname, "..", "docs/assets/css/app.css"), "utf8").replace(
  'url("../fonts/bricolage.woff2")',
  `url("data:font/woff2;base64,${fs.readFileSync(path.join(__dirname, "..", "docs/assets/fonts/bricolage.woff2")).toString("base64")}")`
);
const html = `<!DOCTYPE html><html><head><style>${css}
body{width:1200px;height:630px;overflow:hidden;background:radial-gradient(90% 120% at 100% 0%,rgba(139,124,255,.22),transparent 60%),var(--ink)}
.card{display:grid;grid-template-columns:1fr 470px;align-items:center;height:100%;padding:0 72px;gap:24px}
h1{font-size:76px;line-height:1.02}
.lens{max-width:470px}
.brand{font-size:26px;margin-bottom:40px}.brand svg{width:38px;height:38px}
p{font-size:26px;color:var(--muted);margin:28px 0 0;max-width:22ch}
</style></head><body><div class="card"><div>
<div class="brand"><svg viewBox="0 0 32 32"><circle cx="16" cy="16" r="12.5" fill="none" stroke="#eeebe4" stroke-width="2.4"/><path d="M16 3.5a12.5 12.5 0 0 1 12.5 12.5" fill="none" stroke="#8b7cff" stroke-width="2.4" stroke-linecap="round"/><circle cx="16" cy="16" r="4.4" fill="#8b7cff"/></svg>Token Guard</div>
<h1>Is this Solana token safe?</h1><p>Free checks, read live from the chain.</p></div>
<div class="lens">${Lens.svg({ score: 82, level: "low", statuses: { supply: "pass", freeze: "pass", extensions: "pass", holders: "warn", liquidity: "pass", age: "pass" } })}</div></div></body></html>`;

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, reducedMotion: "reduce" });
  await page.setContent(html, { waitUntil: "load" });
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(__dirname, "..", "docs", "og.png") });
  await browser.close();
  console.log("wrote docs/og.png");
})();
