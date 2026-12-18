/*
 * badge.js: embeddable Token Guard score badge.
 *
 *   <div data-token-guard="MINT_ADDRESS"></div>
 *   <script async src="https://your-username.github.io/solana-token-guard/badge.js"></script>
 *
 * Reads the token's last score from a small static JSON file and renders it
 * in a shadow root, so the host page's CSS can't break it and it can't break
 * the host page. Unscanned tokens get a "Check on Token Guard" link instead
 * of a guessed score. (The older data-mint attribute still works.)
 */
(function () {
  "use strict";
  var SITE_URL = "https://your-username.github.io/solana-token-guard";
  var VALID = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  var TONE = { low: "#6fcf97", medium: "#e8b65a", high: "#ee6b5f" };
  var CSS =
    ":host{all:initial;display:inline-block}" +
    "a{display:inline-flex;align-items:center;gap:8px;padding:6px 12px 6px 8px;border-radius:999px;background:#0c0e14;" +
    "border:1px solid rgba(238,235,228,.18);color:#eeebe4;font:600 13px/1.2 ui-sans-serif,system-ui,-apple-system,'Segoe UI',sans-serif;" +
    "text-decoration:none;transition:border-color .2s,transform .2s cubic-bezier(.34,1.4,.64,1)}" +
    "a:hover{border-color:#8b7cff;transform:translateY(-1px)}" +
    "svg{width:18px;height:18px;flex:none}" +
    ".s{font-variant-numeric:tabular-nums}.m{color:rgba(238,235,228,.6);font-weight:500}";

  function mark() {
    return '<svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="12.5" fill="none" stroke="#eeebe4" stroke-width="2.6"/><path d="M16 3.5a12.5 12.5 0 0 1 12.5 12.5" fill="none" stroke="#8b7cff" stroke-width="2.6" stroke-linecap="round"/><circle cx="16" cy="16" r="4.4" fill="#8b7cff"/></svg>';
  }

  function render(el, mint, data) {
    var root = el.attachShadow ? el.shadowRoot || el.attachShadow({ mode: "open" }) : el;
    var href = SITE_URL + (data ? "/token/" + mint + "/" : "/?mint=" + encodeURIComponent(mint));
    var inner = data
      ? mark() + '<span>Token Guard</span><span class="s" style="color:' + (TONE[data.level] || "#eeebe4") + '">' + Math.round(Number(data.score)) + "/100</span>"
      : mark() + '<span>Check on Token Guard</span>';
    root.innerHTML = "<style>" + CSS + '</style><a target="_blank" rel="noopener" href="' + href + '" title="Automated safety signals, not a guarantee">' + inner + "</a>";
  }

  var nodes = document.querySelectorAll("[data-token-guard],[data-mint]");
  Array.prototype.forEach.call(nodes, function (el) {
    if (el.getAttribute("data-tg-done")) return;
    el.setAttribute("data-tg-done", "1");
    var mint = (el.getAttribute("data-token-guard") || el.getAttribute("data-mint") || "").trim();
    if (!VALID.test(mint)) return;
    fetch(SITE_URL + "/data/token/" + mint + ".json")
      .then(function (r) {
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        render(el, mint, d && typeof d.score === "number" ? d : null);
      })
      .catch(function () {
        render(el, mint, null);
      });
  });
})();
