/*
 * wallet.js: connect any Wallet Standard wallet (Phantom, Solflare, Backpack,
 * ...), find empty token accounts, and close them so the rent returns to the
 * owner. Transactions are built by core.js; the wallet shows every
 * instruction before the user signs. Nothing here ever holds a key.
 */
(function () {
  "use strict";
  const TG = window.TG;
  const app = window.TGApp;
  const CFG = app.CFG;
  const vault = document.getElementById("vault");
  if (!vault) return;
  const esc = TG.escapeHtml;
  const CHAIN = "solana:mainnet";
  const SAS = "solana:signAndSendTransaction";
  const ST = "solana:signTransaction";

  // ------------------------------------------------------------------ state
  const state = {
    view: "init", // stays "init" until the first render, so early wallet registrations don't draw over "switched off"
    wallet: null,
    account: null,
    owner: null,
    closable: [],
    holding: [],
    blocked: [],
    selected: new Set(),
    burn: new Set(),
    market: new Map(),
    scores: new Map(),
    burnConfirmed: false,
    burnOpen: false,
  };
  // ------------------------------------------------- Wallet Standard (app side)
  const wallets = [];
  function register(...list) {
    for (const w of list) {
      const f = w && w.features ? w.features : {};
      const solana = (w.chains || []).some((c) => c.startsWith("solana:"));
      if (solana && f["standard:connect"] && (f[SAS] || f[ST]) && !wallets.includes(w)) wallets.push(w);
    }
    if (state.view === "connect") renderConnect();
    return () => {};
  }
  const api = Object.freeze({ register });
  window.addEventListener("wallet-standard:register-wallet", (e) => {
    try {
      e.detail(api);
    } catch {}
  });
  try {
    window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: api }));
  } catch {}

  const enabled = !!CFG.rpcUrl;
  const rpc = (m, p, o) => app.rpc(m, p, { ...(o || {}), only: CFG.rpcUrl });

  function sol(lamports, d = 4) {
    return TG.lamportsToSol(lamports, d);
  }

  // ----------------------------------------------------------------- views
  function renderDisabled() {
    state.view = "disabled";
    vault.innerHTML = `<h3>Wallet cleanup is switched off on this copy of the site.</h3>
      <p class="muted" style="max-width:56ch">It needs a private Solana RPC endpoint to read wallets, and none is configured yet. The token checker above works without one.</p>`;
  }

  function mobileLinks() {
    const url = location.href.split("#")[0] + "#wallet";
    const ref = location.origin;
    return `<a class="btn ghost" href="https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}">Open in Phantom</a>
      <a class="btn ghost" href="https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(ref)}">Open in Solflare</a>`;
  }

  function renderConnect(message) {
    state.view = "connect";
    const list = wallets
      .map(
        (w, i) => `<button class="wallet-btn" type="button" data-wallet="${i}">
          ${w.icon && /^data:image\//.test(w.icon) ? `<img src="${esc(w.icon)}" alt="" />` : ""}${esc(w.name)}</button>`
      )
      .join("");
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    vault.innerHTML = `
      <h3>${wallets.length ? "Connect a wallet to see what you can reclaim." : "No Solana wallet found in this browser."}</h3>
      <p class="muted" style="max-width:58ch;margin-bottom:0">Connecting only shares your public address. Nothing is sent until you approve a transaction in your wallet.</p>
      ${message ? `<p class="field-error">${esc(message)}</p>` : ""}
      <div class="wallet-list">${list || (isMobile ? mobileLinks() : `<a class="btn ghost" href="https://phantom.com/download" target="_blank" rel="noopener">Get Phantom</a><a class="btn ghost" href="https://solflare.com/download" target="_blank" rel="noopener">Get Solflare</a>`)}</div>`;
  }

  function renderScanning() {
    state.view = "scanning";
    vault.innerHTML = `<h3>Reading your token accounts…</h3><ul class="steps"><li class="active">Listing SPL Token and Token-2022 accounts for ${esc(TG.shortAddress(state.owner))}</li></ul>`;
  }

  function selectedItems() {
    const pick = [];
    for (const a of state.closable) if (state.selected.has(a.pubkey)) pick.push({ ...a });
    for (const a of state.holding) if (state.burn.has(a.pubkey)) pick.push({ ...a, burnAmount: a.amount });
    return pick;
  }

  function estimate(items) {
    const reclaim = items.reduce((s, a) => s + a.lamports, 0);
    const fee = TG.computeFee(reclaim, CFG.feeBps);
    // ~5,000 lamports base fee + a small priority fee per transaction, at most ~20 accounts per tx
    const txs = Math.max(1, Math.ceil(items.filter((i) => !i.burnAmount).length / 20) + Math.ceil(items.filter((i) => i.burnAmount).length / 9));
    const network = items.length ? txs * 9000 : 0;
    return { reclaim, fee, network, net: Math.max(0, reclaim - fee - network), txs };
  }

  function holdingRow(a) {
    const m = state.market.get(a.mint);
    const name = m?.symbol || m?.name || TG.shortAddress(a.mint);
    const value = m?.priceUsd ? m.priceUsd * a.uiAmount : null;
    const score = state.scores.get(a.mint);
    const valueText = value === null ? "No market price found" : `Worth about ${app.usd(Number(value.toFixed(2)))}`;
    return `<li><label><input type="checkbox" data-burn="${esc(a.pubkey)}" ${state.burn.has(a.pubkey) ? "checked" : ""} />
      <span><strong>${esc(name)}</strong> <span class="meta">${esc(a.uiAmount.toLocaleString())} tokens</span><br />
      <span class="${value !== null && value >= 1 ? "warn" : "meta"}">${valueText}${value !== null && value >= 1 ? ". Burning destroys it." : ""}</span></span>
      <span class="meta">${score !== undefined ? `Score ${score}` : `<a href="?mint=${encodeURIComponent(a.mint)}#top">Check</a>`}</span></label></li>`;
  }

  function renderSummary() {
    state.view = "summary";
    const items = selectedItems();
    const est = estimate(items);
    const burnCount = items.filter((i) => i.burnAmount).length;
    const canGo = items.length > 0 && (burnCount === 0 || state.burnConfirmed);
    const pct = (CFG.feeBps / 100).toFixed(0);
    const sortedHolding = [...state.holding].sort((a, b) => holdingValue(a) - holdingValue(b));

    vault.innerHTML = `
      <div style="display:flex;justify-content:space-between;gap:16px;align-items:center;flex-wrap:wrap;margin-bottom:18px">
        <span class="muted">Connected to ${esc(state.wallet.name)}: <span class="mono">${esc(TG.shortAddress(state.owner))}</span></span>
        <button class="btn small ghost" type="button" data-act="disconnect">Disconnect</button>
      </div>
      <dl class="tally">
        <div><dt>Empty accounts</dt><dd data-count="${state.closable.length}">${state.closable.length}</dd></div>
        <div><dt>Rent locked in them</dt><dd>${sol(state.closable.reduce((s, a) => s + a.lamports, 0))} SOL</dd></div>
        <div><dt>Back to you after fees</dt><dd class="big">${sol(est.net)} SOL</dd></div>
      </dl>
      ${state.closable.length
        ? `<ul class="acct-list">${state.closable
            .map(
              (a) => `<li><label><input type="checkbox" data-close="${esc(a.pubkey)}" ${state.selected.has(a.pubkey) ? "checked" : ""} />
              <span><span class="mono">${esc(TG.shortAddress(a.pubkey))}</span> <span class="meta">${esc(state.market.get(a.mint)?.symbol || TG.shortAddress(a.mint))}${a.programId === TG.PROGRAMS.token2022 ? ", Token-2022" : ""}</span></span>
              <span class="meta">${sol(a.lamports)} SOL</span></label></li>`
            )
            .join("")}</ul>`
        : `<p class="muted">No empty token accounts. Your wallet is already clean${state.holding.length ? ", though you can burn unwanted tokens below" : ""}.</p>`}
      ${state.blocked.length ? `<p class="note">${state.blocked.length} account${state.blocked.length === 1 ? " can't" : "s can't"} be closed: ${esc([...new Set(state.blocked.map((b) => b.reason.toLowerCase()))].join("; "))}.</p>` : ""}
      ${state.holding.length
        ? `<details class="burn" ${state.burnOpen || state.burn.size ? "open" : ""}><summary>Burn tokens you don't want (${state.holding.length})</summary>
            <p class="muted" style="margin-top:0">Burning destroys the tokens for good, then closes the account so its rent comes back. Only pick tokens you're sure are worthless.</p>
            <ul class="acct-list">${sortedHolding.map(holdingRow).join("")}</ul>
            ${burnCount ? `<label class="confirm"><input type="checkbox" data-act="confirm-burn" ${state.burnConfirmed ? "checked" : ""} /> I understand burning ${burnCount} token${burnCount === 1 ? "" : "s"} is permanent and can't be undone.</label>` : ""}
          </details>`
        : ""}
      ${items.length
        ? `<div class="receipt">
            <span>Rent returned from ${items.length} account${items.length === 1 ? "" : "s"}</span><span>${sol(est.reclaim)} SOL</span>
            <span>Token Guard fee (${pct}%)</span><span>−${sol(est.fee)} SOL</span>
            <span>Network fees, about ${est.txs} transaction${est.txs === 1 ? "" : "s"}</span><span>−${sol(est.network, 5)} SOL</span>
            <span class="total">You receive about</span><span class="total">${sol(est.net)} SOL</span>
          </div>`
        : ""}
      <button class="btn" type="button" data-act="clean" ${canGo ? "" : "disabled"}>${items.length ? `Return ${sol(est.net)} SOL to my wallet` : "Pick accounts to close"}</button>
      <p class="note">Your wallet will ask you to approve each transaction and shows every instruction in it. Rent goes to your own address; the fee is a separate transfer you can see.</p>`;
  }

  function holdingValue(a) {
    const m = state.market.get(a.mint);
    return m?.priceUsd ? m.priceUsd * a.uiAmount : 0;
  }

  function renderRunning(txs, current, statusByTx, errorText) {
    state.view = "running";
    vault.innerHTML = `<h3>${errorText ? "Stopped." : "Approve each transaction in your wallet."}</h3>
      <ul class="steps">${txs
        .map((t, i) => {
          const s = statusByTx[i];
          const cls = s === "ok" ? "ok" : s === "bad" ? "bad" : i === current ? "active" : "";
          const verb = s === "ok" ? "Confirmed" : s === "bad" ? "Failed" : i === current ? "Waiting for you to approve" : "Queued";
          return `<li class="${cls}">Transaction ${i + 1} of ${txs.length}: ${verb}, ${t.items.length} account${t.items.length === 1 ? "" : "s"}, ${sol(t.netLamports)} SOL to you</li>`;
        })
        .join("")}</ul>
      ${errorText ? `<p class="field-error">${esc(errorText)}</p><p class="note">Anything already confirmed stays done. Nothing else was sent.</p><button class="btn ghost" type="button" data-act="rescan" style="margin-top:12px">Scan my wallet again</button>` : ""}`;
  }

  function renderDone(netLamports, sigs) {
    state.view = "done";
    vault.innerHTML = `<div class="coin-burst" aria-hidden="true"></div>
      <p class="muted" style="margin:0">Back in your wallet</p>
      <p style="font-size:clamp(48px,8vw,84px);font-weight:700;letter-spacing:-0.05em;line-height:1;margin:8px 0 20px" id="soldone">0.0000 SOL</p>
      <ul class="steps">${sigs.map((s, i) => `<li class="ok">Transaction ${i + 1}: <a href="https://solscan.io/tx/${encodeURIComponent(s)}" target="_blank" rel="noopener">view on Solscan</a></li>`).join("")}</ul>
      <div class="actions"><button class="btn ghost" type="button" data-act="rescan">Scan my wallet again</button>
      <a class="btn ghost" target="_blank" rel="noopener" href="https://x.com/intent/post?text=${encodeURIComponent(`Got ${sol(netLamports)} SOL back from dead token accounts with Token Guard.`)}&url=${encodeURIComponent(location.origin + location.pathname)}">Share on X</a></div>`;
    countUp(document.getElementById("soldone"), netLamports);
    burst(vault.querySelector(".coin-burst"));
  }

  function countUp(el, lamports) {
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      el.textContent = `${sol(lamports)} SOL`;
      return;
    }
    const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / 1400);
      el.textContent = `${sol(lamports * (1 - Math.pow(1 - p, 3)))} SOL`;
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  function burst(el) {
    if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    for (let i = 0; i < 18; i++) {
      const dot = document.createElement("i");
      const a = (Math.PI * 2 * i) / 18;
      dot.style.left = "50%";
      dot.style.top = "40%";
      dot.style.setProperty("--dx", `${Math.cos(a) * (120 + Math.random() * 80)}px`);
      dot.style.setProperty("--dy", `${Math.sin(a) * (90 + Math.random() * 60)}px`);
      dot.style.animationDelay = `${Math.random() * 120}ms`;
      if (i % 3 === 0) dot.style.background = "var(--paper)";
      el.appendChild(dot);
    }
  }

  // ---------------------------------------------------------------- actions
  async function connect(wallet) {
    try {
      const res = await wallet.features["standard:connect"].connect();
      const account = (res?.accounts || wallet.accounts || [])[0];
      if (!account || !TG.isValidAddress(account.address)) throw new Error("The wallet didn't share an account.");
      state.wallet = wallet;
      state.account = account;
      state.owner = account.address;
      await scan();
    } catch (err) {
      renderConnect(/reject|denied|cancel/i.test(err?.message || "") ? "Connection cancelled in the wallet." : `Couldn't connect: ${err?.message || err}`);
    }
  }

  async function scan() {
    renderScanning();
    let accounts;
    try {
      const [classic, t22] = await Promise.all([
        rpc("getTokenAccountsByOwner", [state.owner, { programId: TG.PROGRAMS.token }, { encoding: "jsonParsed", commitment: "confirmed" }]),
        rpc("getTokenAccountsByOwner", [state.owner, { programId: TG.PROGRAMS.token2022 }, { encoding: "jsonParsed", commitment: "confirmed" }]),
      ]);
      accounts = [
        ...classic.value.map((a) => ({ ...a, programId: TG.PROGRAMS.token })),
        ...t22.value.map((a) => ({ ...a, programId: TG.PROGRAMS.token2022 })),
      ];
    } catch (err) {
      vault.innerHTML = `<h3>Couldn't read your wallet.</h3><p class="field-error">${esc(err.message)}</p><button class="btn ghost" type="button" data-act="rescan">Try again</button>`;
      return;
    }
    const { closable, holding, blocked } = TG.classifyAccounts(accounts, state.owner);
    Object.assign(state, { closable, holding, blocked, selected: new Set(closable.map((a) => a.pubkey)), burn: new Set(), burnConfirmed: false });
    renderSummary();
    loadMarketInfo();
  }

  async function loadMarketInfo() {
    const mints = [...new Set([...state.holding, ...state.closable].map((a) => a.mint))].slice(0, 150);
    try {
      const idx = await app.fetchJson("data/index.json", 6000);
      for (const t of idx.tokens || []) state.scores.set(t.mint, t.score);
    } catch {}
    for (let i = 0; i < mints.length; i += 30) {
      try {
        const group = mints.slice(i, i + 30);
        const pairs = await app.fetchJson(`https://api.dexscreener.com/tokens/v1/solana/${group.join(",")}`);
        for (const m of group) {
          const s = TG.summarizeMarket(pairs, m);
          if (s) state.market.set(m, s);
        }
      } catch {}
    }
    if (state.view === "summary") renderSummary();
  }

  async function sendOne(tx, latest) {
    const f = state.wallet.features;
    if (f[SAS]) {
      const [out] = await f[SAS].signAndSendTransaction({ account: state.account, chain: CHAIN, transaction: tx.bytes, options: { preflightCommitment: "confirmed" } });
      return TG.base58Encode(out.signature);
    }
    const [signed] = await f[ST].signTransaction({ account: state.account, chain: CHAIN, transaction: tx.bytes });
    const b64 = btoa(String.fromCharCode(...signed.signedTransaction));
    return rpc("sendTransaction", [b64, { encoding: "base64", preflightCommitment: "confirmed", maxRetries: 3 }]);
  }

  async function confirm(signature, lastValidBlockHeight) {
    for (let i = 0; i < 60; i++) {
      const res = await rpc("getSignatureStatuses", [[signature]]);
      const st = res.value[0];
      if (st?.err) throw new Error("The transaction failed on-chain. Nothing in it was applied.");
      if (st && (st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized")) return;
      if (i % 5 === 4) {
        const height = await rpc("getBlockHeight", [{ commitment: "confirmed" }]);
        if (height > lastValidBlockHeight) throw new Error("The transaction expired before it landed. Nothing in it was applied.");
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new Error("Still waiting for confirmation. Check your wallet's activity before trying again.");
  }

  async function clean() {
    const items = selectedItems();
    if (!items.length) return;
    let latest;
    let txs;
    try {
      latest = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).value;
      txs = TG.buildCleanupTransactions({
        owner: state.owner,
        feeWallet: CFG.feeWallet,
        feeBps: CFG.feeBps,
        items,
        recentBlockhash: latest.blockhash,
        priorityMicroLamports: CFG.priorityMicroLamports || 20000,
      });
    } catch (err) {
      renderRunning([], -1, [], `Couldn't prepare the transaction: ${err.message}`);
      return;
    }
    const status = [];
    const sigs = [];
    let net = 0;
    for (let i = 0; i < txs.length; i++) {
      renderRunning(txs, i, status);
      try {
        if (i > 0) {
          // each transaction gets a fresh blockhash so a slow approval can't expire the next one
          latest = (await rpc("getLatestBlockhash", [{ commitment: "confirmed" }])).value;
          txs[i] = TG.buildCleanupTransactions({ owner: state.owner, feeWallet: CFG.feeWallet, feeBps: CFG.feeBps, items: txs[i].items, recentBlockhash: latest.blockhash, priorityMicroLamports: CFG.priorityMicroLamports || 20000 })[0];
        }
        const sig = await sendOne(txs[i], latest);
        await confirm(sig, latest.lastValidBlockHeight);
        status[i] = "ok";
        sigs.push(sig);
        net += txs[i].netLamports;
      } catch (err) {
        status[i] = "bad";
        const msg = /reject|denied|cancel/i.test(err?.message || "") ? "You declined the transaction in your wallet." : err?.message || String(err);
        renderRunning(txs, -1, status, msg);
        return;
      }
    }
    renderDone(net, sigs);
  }

  // ---------------------------------------------------------------- events
  vault.addEventListener("click", (e) => {
    const w = e.target.closest("[data-wallet]");
    if (w) return connect(wallets[Number(w.dataset.wallet)]);
    const act = e.target.closest("[data-act]")?.dataset.act;
    if (act === "clean") clean();
    else if (act === "rescan") scan();
    else if (act === "disconnect") {
      try {
        state.wallet?.features["standard:disconnect"]?.disconnect();
      } catch {}
      Object.assign(state, { wallet: null, account: null, owner: null });
      renderConnect();
    }
  });
  vault.addEventListener("change", (e) => {
    const t = e.target;
    if (t.dataset.close) t.checked ? state.selected.add(t.dataset.close) : state.selected.delete(t.dataset.close);
    else if (t.dataset.burn) {
      t.checked ? state.burn.add(t.dataset.burn) : state.burn.delete(t.dataset.burn);
      state.burnConfirmed = false;
    } else if (t.dataset.act === "confirm-burn") state.burnConfirmed = t.checked;
    else return;
    const lists = [...vault.querySelectorAll(".acct-list")].map((l) => l.scrollTop);
    renderSummary();
    vault.querySelectorAll(".acct-list").forEach((l, i) => (l.scrollTop = lists[i] || 0));
  });
  vault.addEventListener("toggle", (e) => {
    if (e.target.matches && e.target.matches("details.burn")) state.burnOpen = e.target.open;
  }, true);

  if (enabled) renderConnect();
  else renderDisabled();
  window.TGWallet = { state, wallets };
})();
