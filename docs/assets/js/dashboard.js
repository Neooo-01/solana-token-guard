/* dashboard.js: operator view. Reads data/revenue.json and data/index.json. */
(function () {
  "use strict";
  var CFG = window.TG_CONFIG || {};
  function get(p) { return fetch(p + "?t=" + Date.now()).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); }
  function sol(l) { return (l / 1e9).toFixed(4) + " SOL"; }
  function count(el, to, fmt) {
    var t0 = performance.now(), reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    function tick(t) { var p = reduce ? 1 : Math.min(1, (t - t0) / 900); el.textContent = fmt(to * (1 - Math.pow(1 - p, 3))); if (p < 1) requestAnimationFrame(tick); }
    requestAnimationFrame(tick);
  }
  Promise.all([get("data/revenue.json"), get("data/index.json")]).then(function (res) {
    var rev = res[0], idx = res[1] || { tokens: [] };
    var tokens = idx.tokens || [];
    document.getElementById("updated").textContent = "Last build " + (idx.updatedAt ? new Date(idx.updatedAt).toLocaleString() : "not yet");
    count(document.getElementById("tokens"), tokens.length, function (v) { return Math.round(v).toString(); });
    if (rev) {
      count(document.getElementById("balance"), rev.lamports || 0, sol);
      count(document.getElementById("earned"), rev.earnedLamports || 0, sol);
      count(document.getElementById("txs"), rev.txCount || 0, function (v) { return Math.round(v).toString(); });
      var h = (rev.history || []).slice(-300), svg = document.getElementById("spark");
      if (h.length > 1) {
        var max = Math.max.apply(null, h.map(function (x) { return x.lamports; })) || 1;
        var pts = h.map(function (x, i) { return [(i / (h.length - 1)) * 600, 170 - (x.lamports / max) * 160]; });
        var d = pts.map(function (p, i) { return (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1); }).join(" ");
        svg.innerHTML = '<path d="' + d + ' L600 180 L0 180 Z" fill="rgba(139,124,255,.14)"/><path d="' + d + '" fill="none" stroke="#8b7cff" stroke-width="2" vector-effect="non-scaling-stroke" stroke-dasharray="2000" stroke-dashoffset="2000"><animate attributeName="stroke-dashoffset" to="0" dur="1.4s" fill="freeze"/></path>';
        document.getElementById("sparkNote").textContent = h.length + " readings since " + new Date(h[0].at).toLocaleDateString();
      } else document.getElementById("sparkNote").textContent = "Not enough readings yet.";
    }
    var lv = { low: 0, medium: 0, high: 0 };
    tokens.forEach(function (t) { lv[t.level] = (lv[t.level] || 0) + 1; });
    var bar = document.getElementById("bar");
    bar.innerHTML = '<span style="background:var(--safe)"></span><span style="background:var(--caution)"></span><span style="background:var(--danger)"></span>';
    requestAnimationFrame(function () { var s = bar.children; s[0].style.flexGrow = lv.low; s[1].style.flexGrow = lv.medium; s[2].style.flexGrow = lv.high; });
    document.getElementById("spread").textContent = lv.low + " low risk, " + lv.medium + " some risk, " + lv.high + " high risk";
    var checks = [
      [!!CFG.rpcUrl, "Browser RPC (PUBLIC_RPC_URL) " + (CFG.rpcUrl ? "is set: wallet cleanup is on" : "is missing: wallet cleanup is off")],
      [!!CFG.feeWallet, "Fee wallet " + (CFG.feeWallet ? "is " + CFG.feeWallet : "is missing: cleanups charge no fee")],
      [true, "Fee is " + ((CFG.feeBps || 0) / 100) + "% of reclaimed rent"],
      [!!rev, rev ? "Revenue tracking is running" : "Revenue tracking has no data yet"],
    ];
    document.getElementById("health").innerHTML = checks.map(function (c) { return '<li><span class="pill tone ' + (c[0] ? "safe" : "caution") + '">' + (c[0] ? "OK" : "Needs setup") + "</span><span>" + c[1].replace(/</g, "&lt;") + "</span></li>"; }).join("");
  });
})();
