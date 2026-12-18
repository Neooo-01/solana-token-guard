/* app.js: the live checker. Scoring rules live in core.js (window.TG). */
(function () {
  "use strict";
  const TG = window.TG;
  const CFG = Object.assign(
    { rpcUrl: "", fallbackRpcUrl: "https://solana-rpc.publicnode.com", feeBps: 1500, feeWallet: "", siteUrl: "" },
    window.TG_CONFIG || {}
  );
  const $ = (id) => document.getElementById(id);
  const esc = TG.escapeHtml;

  // ------------------------------------------------------------------ RPC
  const endpoints = [CFG.rpcUrl, CFG.fallbackRpcUrl].filter(Boolean);
  let rpcId = 0;

  async function rpcOnce(url, method, params, timeoutMs) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
        signal: controller.signal,
      });
      if (!res.ok) {
        const err = new Error(`HTTP ${res.status}`);
        // 403/404 and similar won't change on retry (e.g. a public RPC that blocks a method)
        err.final = res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429;
        throw err;
      }
      const json = await res.json();
      if (json.error) throw new Error(json.error.message || "RPC error");
      return json.result;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Tries each configured endpoint in turn; one retry per endpoint on failure. */
  async function rpc(method, params, { timeoutMs = 15000, only } = {}) {
    let lastErr = new Error("No Solana RPC endpoint configured");
    for (const url of only ? [only] : endpoints) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await rpcOnce(url, method, params, timeoutMs);
        } catch (err) {
          lastErr = err;
          if (err.final) break;
          if (attempt === 0) await new Promise((r) => setTimeout(r, 400));
        }
      }
    }
    throw lastErr;
  }

  async function fetchJson(url, timeoutMs = 12000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  // --------------------------------------------------------------- shared
  let toastTimer;
  function toast(message) {
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  async function copyText(text, message = "Copied") {
    try {
      await navigator.clipboard.writeText(text);
      toast(message);
    } catch {
      toast("Copy didn't work in this browser");
    }
  }

  const GLYPHS = {
    pass: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.2l2.3 2.3 4.7-5"/></svg>',
    info: '<svg viewBox="0 0 12 12" fill="currentColor"><circle cx="6" cy="3" r="1.2"/><rect x="5" y="5" width="2" height="5" rx="1"/></svg>',
    warn: '<svg viewBox="0 0 12 12" fill="currentColor"><rect x="5" y="2" width="2" height="5.5" rx="1"/><circle cx="6" cy="9.5" r="1.1"/></svg>',
    fail: '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3 3l6 6M9 3l-6 6"/></svg>',
    unknown: '<svg viewBox="0 0 12 12" fill="currentColor"><circle cx="3" cy="6" r="1.1"/><circle cx="6" cy="6" r="1.1"/><circle cx="9" cy="6" r="1.1"/></svg>',
  };
  const STATUS_TONE = { pass: "safe", info: "", warn: "caution", fail: "danger", unknown: "" };
  const LEVEL_TONE = { low: "safe", medium: "caution", high: "danger" };

  function ledgerHtml(checks) {
    return checks
      .map(
        (c, i) => `<li style="--i:${i}"><span class="glyph tone ${STATUS_TONE[c.status]}" ${c.status === "info" ? 'style="--c:var(--signal)"' : ""}>${GLYPHS[c.status] || ""}</span>
        <strong>${esc(c.title)}</strong><span class="d">${esc(c.detail)}</span></li>`
      )
      .join("");
  }

  function usd(n) {
    if (n === null || n === undefined) return "n/a";
    if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${n.toLocaleString()}`;
  }

  // ---------------------------------------------------------------- check
  const lensEl = $("lens");
  const lens = lensEl ? window.TGLens.mount(lensEl) : null;
  const form = $("probe");
  const input = $("mint");
  const btn = $("checkBtn");
  const bar = $("probeBar");
  const result = $("result");
  const errorEl = $("mintError");
  let checking = 0;

  async function inspect(mint) {
    const ticket = ++checking;
    errorEl.textContent = "";
    if (!TG.isValidAddress(mint)) {
      errorEl.textContent = mint ? "That isn't a Solana address. Mint addresses are 32 to 44 letters and numbers." : "Paste a token's mint address first.";
      input.focus();
      return;
    }
    btn.disabled = true;
    btn.textContent = "Checking…";
    bar.classList.add("busy");
    lens && lens.start();

    const started = performance.now();
    const [account, largest, pairs, stored] = await Promise.allSettled([
      rpc("getAccountInfo", [mint, { encoding: "jsonParsed", commitment: "confirmed" }]),
      rpc("getTokenLargestAccounts", [mint, { commitment: "confirmed" }], { timeoutMs: 10000 }),
      fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`),
      fetchJson(`data/token/${mint}.json`, 6000),
    ]);
    if (ticket !== checking) return;

    // Let the lens breathe for at least a moment so the result reads as an inspection.
    const wait = Math.max(0, 650 - (performance.now() - started));
    await new Promise((r) => setTimeout(r, wait));
    if (ticket !== checking) return;

    bar.classList.remove("busy");
    btn.disabled = false;
    btn.textContent = "Check token";

    if (account.status === "rejected") {
      lens && lens.idle("Couldn't reach Solana");
      showError("Couldn't reach Solana right now", "The network didn't answer. Wait a few seconds and check again.");
      return;
    }
    const storedRecord = stored.status === "fulfilled" ? stored.value : null;
    const scored = TG.scoreToken({
      mint,
      account: account.value?.value,
      largest: largest.status === "fulfilled" ? largest.value?.value : null,
      market: pairs.status === "fulfilled" ? TG.summarizeMarket(pairs.value, mint) : undefined,
      holderStats: storedRecord && storedRecord.topHolderPct !== null ? { topHolderPct: storedRecord.topHolderPct, top1Pct: storedRecord.top1Pct } : null,
    });

    if (scored.error) {
      lens && lens.idle("Not a token");
      const hint = scored.error === "not_mint" ? "This looks like a wallet or a token account. Paste the token's mint address, which you'll find on its DexScreener or Solscan page." : "Check you copied the whole address.";
      showError(scored.message, hint);
      return;
    }

    history.replaceState(null, "", `?mint=${encodeURIComponent(mint)}`);
    await (lens ? lens.reveal(scored.checks) : Promise.resolve());
    lens && lens.finish(scored.score, scored.level);
    render(scored, { hasPage: !!storedRecord, dexUrl: pairs.status === "fulfilled" ? TG.summarizeMarket(pairs.value, mint)?.url : null });
  }

  function showError(title, detail) {
    result.hidden = false;
    result.innerHTML = `<div class="alert tone danger" style="margin-top:24px"><strong>${esc(title)}</strong><br /><span class="muted">${esc(detail)}</span></div>`;
  }

  function render(s, { hasPage, dexUrl }) {
    const tone = LEVEL_TONE[s.level];
    const sameName = s.name && s.symbol && s.name.toLowerCase() === s.symbol.toLowerCase();
    const name = s.name ? `${esc(s.name)}${s.symbol && !sameName ? ` <span class="muted">${esc(s.symbol)}</span>` : ""}` : "Unnamed token";
    const shareText = `${s.symbol || TG.shortAddress(s.mint)} scored ${s.score}/100 on Token Guard (${s.label.toLowerCase()}).`;
    const pageUrl = location.href;
    const facts = [
      s.liquidityUsd !== null ? `Liquidity <b>${usd(s.liquidityUsd)}</b>` : null,
      s.topHolderPct !== null ? `Top 10 hold <b>${s.topHolderPct}%</b>` : null,
      `Program <b>${s.program === "token2022" ? "Token-2022" : "SPL Token"}</b>`,
      s.known ? `Issuer <b>${esc(s.known.issuer)}</b>` : null,
    ].filter(Boolean);

    result.hidden = false;
    result.innerHTML = `
      <div class="verdict">
        <div class="score-big tone ${tone}" style="color:var(--c)">${s.score}<small>/100</small></div>
        <div class="who">
          <h2>${name}</h2>
          <div class="addr"><span class="mono">${esc(s.mint)}</span><button class="copy" type="button" data-copy="${esc(s.mint)}">Copy</button></div>
        </div>
        <div class="pill-cell"><span class="pill tone ${tone}">${esc(s.label)}</span></div>
      </div>
      <ul class="ledger reveal">${ledgerHtml(s.checks)}</ul>
      <div class="facts">${facts.join("<span aria-hidden='true'></span>")}</div>
      <div class="actions">
        <button class="btn small ghost" type="button" data-copy="${esc(pageUrl)}" data-msg="Link copied">Copy link</button>
        <a class="btn small ghost" target="_blank" rel="noopener" href="https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(pageUrl)}">Share on X</a>
        ${hasPage ? `<a class="btn small ghost" href="token/${encodeURIComponent(s.mint)}/">Full report page</a>` : ""}
        ${dexUrl && /^https:\/\/dexscreener\.com\//.test(dexUrl) ? `<a class="btn small ghost" target="_blank" rel="noopener nofollow" href="${esc(dexUrl)}">Open chart</a>` : ""}
        <a class="btn small" href="#wallet">Clean my wallet</a>
      </div>
      ${s.partial ? `<p class="note">Some data couldn't be loaded, so those checks show as not checked and don't change the score. Check again in a minute for the full picture.</p>` : ""}
      <p class="note">Checked just now. A score counts red flags we can see; it can't prove a token is safe.</p>`;

    if (matchMedia("(max-width: 900px)").matches) result.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  if (form) {
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      inspect(input.value.trim());
    });
    input.addEventListener("input", () => (errorEl.textContent = ""));
    document.querySelectorAll(".chip[data-mint]").forEach((chip) =>
      chip.addEventListener("click", () => {
        input.value = chip.dataset.mint;
        inspect(chip.dataset.mint);
      })
    );
    document.addEventListener("click", (e) => {
      const t = e.target.closest("[data-copy]");
      if (t) copyText(t.dataset.copy, t.dataset.msg || "Address copied");
    });

    // A recently discovered token makes a good "try this" example.
    fetchJson("data/index.json", 6000)
      .then((idx) => {
        const fresh = (idx.tokens || []).filter((t) => t.pairCreatedAt && Date.now() - t.pairCreatedAt < 86400000);
        const pick = fresh.sort((a, b) => b.pairCreatedAt - a.pairCreatedAt)[0];
        const chip = $("newestChip");
        if (pick && chip && TG.isValidAddress(pick.mint)) {
          chip.hidden = false;
          chip.addEventListener("click", () => {
            input.value = pick.mint;
            inspect(pick.mint);
          });
        }
      })
      .catch(() => {});

    const deep = new URLSearchParams(location.search).get("mint");
    if (deep) {
      input.value = deep.trim().slice(0, 64);
      inspect(input.value);
    }
  }

  // Header gets a hairline once the page scrolls.
  const head = document.querySelector(".site-head");
  if (head) {
    const onScroll = () => head.classList.toggle("scrolled", window.scrollY > 8);
    addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }

  window.TGApp = { rpc, fetchJson, toast, copyText, CFG, usd };
})();
