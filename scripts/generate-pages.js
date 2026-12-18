"use strict";
/*
 * Turns scan records into static, crawlable pages: one per token, a browse
 * page, a sitemap, robots.txt, small per-token JSON files for the badge and
 * the live checker, and the public config.js. Pure functions over data; the
 * only file writes are in writeSite(), and every token path is validated.
 */
const fs = require("fs");
const path = require("path");
const TG = require("../docs/assets/js/core.js");
const Lens = require("../docs/assets/js/lens.js");

const esc = TG.escapeHtml;
const PLACEHOLDER_URL = "https://your-username.github.io/solana-token-guard";
const LEVEL_TONE = { low: "safe", medium: "caution", high: "danger" };
const STATUS_TONE = { pass: "safe", info: "", warn: "caution", fail: "danger", unknown: "" };
const GLYPH = { pass: "✓", info: "i", warn: "!", fail: "×", unknown: "…" };

function extractShell(indexHtml) {
  const grab = (name) => {
    const m = indexHtml.match(new RegExp(`<!-- ${name} -->([\\s\\S]*?)<!-- /${name} -->`));
    if (!m) throw new Error(`index.html is missing the ${name} block`);
    return m[1].trim();
  };
  return { header: grab("site-head"), footer: grab("site-foot") };
}

function usd(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return null;
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
  if (n >= 1) return `$${n.toFixed(2)}`;
  return `$${n.toPrecision(3)}`;
}

function displayName(rec) {
  return rec.symbol || rec.name || TG.shortAddress(rec.mint);
}

/** CSP: only our own scripts; network only to our RPCs and DexScreener. */
function buildCsp(cfg = {}) {
  const origins = new Set(["https://api.dexscreener.com"]);
  for (const u of [cfg.publicRpcUrl, cfg.fallbackRpcUrl || "https://solana-rpc.publicnode.com"]) {
    try {
      if (u) origins.add(new URL(u).origin);
    } catch {}
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src 'self' ${[...origins].join(" ")}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

function cspMeta(cfg) {
  return `<meta http-equiv="Content-Security-Policy" content="${buildCsp(cfg).replace(/["<>]/g, "")}" />`;
}

function page({ shell, root, title, description, canonical, body, jsonLd, noindex = false, ogImage, scripts = "", csp = "" }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}" />
<meta name="theme-color" content="#0c0e14" />
${csp || ""}
${noindex ? '<meta name="robots" content="noindex" />' : `<link rel="canonical" href="${esc(canonical)}" />`}
<link rel="icon" href="${root}favicon.svg" type="image/svg+xml" />
<link rel="preload" href="${root}assets/fonts/bricolage.woff2" as="font" type="font/woff2" crossorigin />
<link rel="stylesheet" href="${root}assets/css/app.css" />
<meta property="og:type" content="website" />
<meta property="og:site_name" content="Token Guard" />
<meta property="og:title" content="${esc(title)}" />
<meta property="og:description" content="${esc(description)}" />
${canonical ? `<meta property="og:url" content="${esc(canonical)}" />` : ""}
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}" />\n<meta name="twitter:card" content="summary_large_image" />` : '<meta name="twitter:card" content="summary" />'}
${jsonLd ? `<script type="application/ld+json">${JSON.stringify(jsonLd).replace(/</g, "\\u003c")}</script>` : ""}
</head>
<body>
${shell.header.replace(/\{\{root\}\}/g, root)}
${body}
${shell.footer.replace(/\{\{root\}\}/g, root)}
${scripts}
</body>
</html>
`;
}

function ledger(checks) {
  return `<ul class="ledger">${checks
    .map(
      (c) => `<li><span class="glyph tone ${STATUS_TONE[c.status] || ""}"${c.status === "info" ? ' style="--c:var(--signal)"' : ""} aria-label="${esc(c.status)}"><b style="font-size:12px">${GLYPH[c.status] || ""}</b></span><strong>${esc(c.title)}</strong><span class="d">${esc(c.detail)}</span></li>`
    )
    .join("")}</ul>`;
}

function summarySentence(rec) {
  const fails = rec.checks.filter((c) => c.status === "fail").length;
  const warns = rec.checks.filter((c) => c.status === "warn").length;
  const parts = [];
  if (fails) parts.push(`${fails} red flag${fails === 1 ? "" : "s"}`);
  if (warns) parts.push(`${warns} caution${warns === 1 ? "" : "s"}`);
  const found = parts.length ? `We found ${parts.join(" and ")}` : "We found no red flags";
  const label = rec.name && rec.name.toLowerCase() !== displayName(rec).toLowerCase() ? `${rec.name} (${displayName(rec)})` : displayName(rec);
  return `${label} scores ${rec.score} out of 100: ${rec.label.toLowerCase()}. ${found} in its mint settings, holders and market at the last check.`;
}

function renderTokenPage(rec, { shell, siteUrl, related = [], csp = "" }) {
  if (!TG.isValidAddress(rec.mint)) throw new Error(`Refusing to render invalid mint: ${String(rec.mint).slice(0, 60)}`);
  const root = "../../";
  const name = displayName(rec);
  const canonical = `${siteUrl}/token/${rec.mint}/`;
  const title = `Is ${name} safe? ${rec.name && rec.name.toLowerCase() !== name.toLowerCase() ? `${rec.name} ` : ""}Solana token check, ${rec.score}/100 | Token Guard`;
  const description = summarySentence(rec).slice(0, 300);
  const tone = LEVEL_TONE[rec.level];
  const statuses = Lens.nodeStatuses(rec.checks);
  const checked = new Date(rec.checkedAt);
  const facts = [
    rec.priceUsd ? `Price <b>${esc(usd(rec.priceUsd))}</b>` : null,
    rec.liquidityUsd !== null && rec.liquidityUsd !== undefined ? `Liquidity <b>${esc(usd(rec.liquidityUsd))}</b>` : null,
    rec.volume24hUsd ? `24h volume <b>${esc(usd(rec.volume24hUsd))}</b>` : null,
    rec.topHolderPct !== null && rec.topHolderPct !== undefined ? `Top 10 hold <b>${rec.topHolderPct}%</b>` : null,
    rec.pairCreatedAt ? `Trading since <b>${esc(new Date(rec.pairCreatedAt).toISOString().slice(0, 10))}</b>` : null,
    `Program <b>${rec.program === "token2022" ? "Token-2022" : "SPL Token"}</b>`,
  ].filter(Boolean);

  const body = `<main class="wrap">
  <section class="token-hero">
    <div>
      <div class="crumbs"><a href="${root}">Token Guard</a> / <a href="${root}browse/">Browse</a> / ${esc(name)}</div>
      <h1 class="enter" style="--d:0">Is ${esc(name)} safe?</h1>
      <p class="lede enter" style="--d:1">${esc(summarySentence(rec))}</p>
      <div class="verdict" style="border-top:0;padding-bottom:0">
        <span class="pill tone ${tone}">${esc(rec.label)}</span>
      </div>
      <div class="addr muted" style="margin-top:14px;word-break:break-all"><span class="mono">${esc(rec.mint)}</span></div>
    </div>
    <div class="lens">${Lens.svg({ score: rec.score, level: rec.level, statuses })}</div>
  </section>
  ${ledger(rec.checks)}
  <div class="facts">${facts.join(" ")}</div>
  <div class="actions">
    <a class="btn" href="${root}?mint=${encodeURIComponent(rec.mint)}">Re-check live</a>
    <a class="btn ghost" href="${root}#wallet">Get SOL back from empty accounts</a>
    ${rec.dexUrl && /^https:\/\/dexscreener\.com\//.test(rec.dexUrl) ? `<a class="btn ghost" href="${esc(rec.dexUrl)}" rel="nofollow noopener" target="_blank">Open chart</a>` : ""}
  </div>
  <p class="note">Last checked <time datetime="${esc(checked.toISOString())}">${esc(checked.toUTCString().replace(" GMT", " UTC"))}</time>. On-chain settings and markets change, so re-check before you buy.${rec.partial ? " Some data couldn't be read at that check and isn't counted." : ""}</p>
  ${related.length
    ? `<section class="section" style="padding-top:72px"><h3>Other tokens we checked</h3><div class="related">${related
        .map((r) => `<a href="${root}token/${r.mint}/"><span>${esc(displayName(r))}</span><span class="pill tone ${LEVEL_TONE[r.level]}">${r.score}</span></a>`)
        .join("")}</div></section>`
    : ""}
</main>`;

  return page({
    shell,
    root,
    title,
    description,
    canonical,
    body,
    csp,
    ogImage: `${siteUrl}/og.png`,
    jsonLd: {
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebPage", name: title, description, url: canonical, dateModified: rec.checkedAt },
        {
          "@type": "BreadcrumbList",
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Token Guard", item: `${siteUrl}/` },
            { "@type": "ListItem", position: 2, name: "Browse", item: `${siteUrl}/browse/` },
            { "@type": "ListItem", position: 3, name, item: canonical },
          ],
        },
      ],
    },
  });
}

function renderBrowsePage(records, { shell, siteUrl, csp = "" }) {
  const root = "../";
  const rows = [...records]
    .sort((a, b) => new Date(b.checkedAt) - new Date(a.checkedAt))
    .map(
      (r) => `<tr data-q="${esc(`${r.symbol || ""} ${r.name || ""} ${r.mint}`.toLowerCase())}">
        <td><a href="${root}token/${r.mint}/">${esc(displayName(r))}</a>${r.name && r.name.toLowerCase() !== displayName(r).toLowerCase() ? ` <span class="muted">${esc(r.name)}</span>` : ""}</td>
        <td><span class="pill tone ${LEVEL_TONE[r.level]}">${r.score}</span></td>
        <td class="hide-sm">${esc(usd(r.liquidityUsd) || "None found")}</td>
        <td class="hide-sm">${r.topHolderPct === null || r.topHolderPct === undefined ? "n/a" : `${r.topHolderPct}%`}</td>
      </tr>`
    )
    .join("");
  const body = `<main class="wrap" style="padding-top:64px">
  <h1 class="enter" style="--d:0;font-size:clamp(36px,5vw,56px)">Solana tokens we've checked</h1>
  <p class="lede enter" style="--d:1">${records.length} tokens, rechecked through the day. Trending tokens are added as they appear on DexScreener.</p>
  <label class="visually-hidden" for="q">Filter tokens</label>
  <input class="search" id="q" type="search" placeholder="Filter by name, symbol or address" autocomplete="off" />
  <table class="table">
    <thead><tr><th>Token</th><th>Score</th><th class="hide-sm">Liquidity</th><th class="hide-sm">Top 10 hold</th></tr></thead>
    <tbody id="rows">${rows || '<tr><td colspan="4">No tokens yet. The first scheduled scan fills this in.</td></tr>'}</tbody>
  </table>
  <p class="muted" id="none" hidden>No tokens match that filter.</p>
</main>`;
  const script = `<script src="${root}assets/js/browse.js"></script>`;
  return page({
    shell,
    root,
    title: "Solana tokens we've checked: safety scores | Token Guard",
    description: `Safety scores for ${records.length} Solana tokens: mint and freeze authority, Token-2022 extensions, holder spread and liquidity.`,
    canonical: `${siteUrl}/browse/`,
    body,
    csp,
    scripts: script,
    ogImage: `${siteUrl}/og.png`,
  });
}

function renderNotFound({ shell, siteUrl, csp = "" }) {
  const root = new URL(siteUrl + "/").pathname; // absolute: 404 can be served at any depth
  return page({
    shell,
    root,
    title: "Page not found | Token Guard",
    description: "This page doesn't exist.",
    noindex: true,
    csp,
    body: `<main class="wrap" style="padding:96px 0"><h1>This page doesn't exist.</h1><p class="lede">If you followed a token link, that token may have dropped off our list. You can still check it live.</p><div class="actions"><a class="btn" href="${root}">Check a token</a><a class="btn ghost" href="${root}browse/">Browse tokens</a></div></main>`,
  });
}

function buildSitemap(siteUrl, records) {
  const urls = [
    { loc: `${siteUrl}/`, lastmod: null },
    { loc: `${siteUrl}/browse/`, lastmod: null },
    ...records.filter((r) => TG.isValidAddress(r.mint)).map((r) => ({ loc: `${siteUrl}/token/${r.mint}/`, lastmod: String(r.checkedAt).slice(0, 10) })),
  ];
  const body = urls.map((u) => `  <url><loc>${esc(u.loc)}</loc>${u.lastmod ? `<lastmod>${esc(u.lastmod)}</lastmod>` : ""}</url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

function buildRobots(siteUrl) {
  return `User-agent: *\nAllow: /\nDisallow: /dashboard.html\n\nSitemap: ${siteUrl}/sitemap.xml\n`;
}

function buildConfigJs(cfg) {
  const pub = {
    siteUrl: cfg.siteUrl,
    rpcUrl: cfg.publicRpcUrl || "",
    fallbackRpcUrl: cfg.fallbackRpcUrl || "https://solana-rpc.publicnode.com",
    feeWallet: TG.isValidAddress(cfg.feeWallet || "") ? cfg.feeWallet : "",
    feeBps: Number.isFinite(cfg.feeBps) ? cfg.feeBps : 1500,
    priorityMicroLamports: cfg.priorityMicroLamports || 20000,
    builtAt: cfg.builtAt,
  };
  return `window.TG_CONFIG = ${JSON.stringify(pub, null, 2).replace(/</g, "\\u003c")};\n`;
}

function tokenSummary(r) {
  return {
    mint: r.mint,
    name: r.name,
    symbol: r.symbol,
    score: r.score,
    level: r.level,
    label: r.label,
    liquidityUsd: r.liquidityUsd,
    topHolderPct: r.topHolderPct,
    top1Pct: r.top1Pct,
    pairCreatedAt: r.pairCreatedAt,
    checkedAt: r.checkedAt,
  };
}

function pickRelated(records, rec, n = 8) {
  return records
    .filter((r) => r.mint !== rec.mint)
    .sort((a, b) => (b.liquidityUsd || 0) - (a.liquidityUsd || 0))
    .slice(0, n);
}

/** Writes every generated file into outDir (a copy of docs/). */
function writeSite({ outDir, records, revenue, cfg }) {
  const indexPath = path.join(outDir, "index.html");
  const indexHtml = fs.readFileSync(indexPath, "utf8");
  const shell = extractShell(indexHtml);
  const siteUrl = cfg.siteUrl.replace(/\/$/, "");
  const valid = records.filter((r) => TG.isValidAddress(r.mint) && Number.isFinite(r.score));
  const csp = cspMeta(cfg);

  fs.writeFileSync(indexPath, indexHtml.split(PLACEHOLDER_URL).join(siteUrl).replace(/\{\{root\}\}/g, "./").replace("<!-- csp -->", csp));
  for (const extra of ["dashboard.html"]) {
    const p = path.join(outDir, extra);
    if (fs.existsSync(p)) fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace(/\{\{root\}\}/g, "./").replace("<!-- csp -->", csp));
  }
  const badge = path.join(outDir, "badge.js");
  if (fs.existsSync(badge)) fs.writeFileSync(badge, fs.readFileSync(badge, "utf8").split(PLACEHOLDER_URL).join(siteUrl));

  const tokenDir = path.join(outDir, "token");
  const dataTokenDir = path.join(outDir, "data", "token");
  fs.mkdirSync(dataTokenDir, { recursive: true });
  for (const rec of valid) {
    const dir = path.join(tokenDir, rec.mint);
    if (path.dirname(dir) !== tokenDir) throw new Error("Unsafe token path");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index.html"), renderTokenPage(rec, { shell, siteUrl, csp, related: pickRelated(valid, rec) }));
    fs.writeFileSync(path.join(dataTokenDir, `${rec.mint}.json`), JSON.stringify({ ...tokenSummary(rec), checks: rec.checks }));
  }
  fs.mkdirSync(path.join(outDir, "browse"), { recursive: true });
  fs.writeFileSync(path.join(outDir, "browse", "index.html"), renderBrowsePage(valid, { shell, siteUrl, csp }));
  fs.writeFileSync(path.join(outDir, "404.html"), renderNotFound({ shell, siteUrl, csp }));
  fs.writeFileSync(path.join(outDir, "sitemap.xml"), buildSitemap(siteUrl, valid));
  fs.writeFileSync(path.join(outDir, "robots.txt"), buildRobots(siteUrl));
  fs.writeFileSync(path.join(outDir, "config.js"), buildConfigJs({ ...cfg, siteUrl }));
  const updatedAt = new Date(cfg.builtAt || Date.now()).toISOString();
  fs.writeFileSync(path.join(outDir, "data", "scans.json"), JSON.stringify({ version: 2, updatedAt, scans: records }));
  fs.writeFileSync(path.join(outDir, "data", "index.json"), JSON.stringify({ updatedAt, tokens: valid.map(tokenSummary) }));
  if (revenue) fs.writeFileSync(path.join(outDir, "data", "revenue.json"), JSON.stringify(revenue));
  fs.writeFileSync(path.join(outDir, ".nojekyll"), "");
  return { pages: valid.length };
}

module.exports = {
  extractShell,
  renderTokenPage,
  renderBrowsePage,
  renderNotFound,
  buildSitemap,
  buildRobots,
  buildConfigJs,
  buildCsp,
  writeSite,
  summarySentence,
  PLACEHOLDER_URL,
};
