/*
 * lens.js: the inspection lens. Six nodes, one per kind of check, around a
 * score ring. The live checker lights each node as its result arrives, then
 * fills the ring; token pages get the same drawing rendered statically.
 * Works in Node (string output) and the browser (window.TGLens).
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TGLens = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const NODES = [
    { id: "supply", label: "Supply", angle: -90 },
    { id: "freeze", label: "Freeze", angle: -30 },
    { id: "extensions", label: "Extensions", angle: 30 },
    { id: "holders", label: "Holders", angle: 90 },
    { id: "liquidity", label: "Liquidity", angle: 150 },
    { id: "age", label: "Age", angle: 210 },
  ];
  const EXT_IDS = ["delegate", "transferFee", "hook", "defaultFrozen", "nonTransferable", "pausable"];
  const RANK = { fail: 4, warn: 3, unknown: 2, info: 1, pass: 0 };
  const COLORS = { pass: "var(--safe)", info: "var(--signal)", warn: "var(--caution)", fail: "var(--danger)", unknown: "var(--unknown)" };
  const TONE = { low: "var(--safe)", medium: "var(--caution)", high: "var(--danger)" };
  const C = 200;
  const R_NODE = 168;
  const R_SCORE = 112;
  const CIRC = 2 * Math.PI * R_SCORE;

  /** Collapses a scoreToken() check list into one status per lens node. */
  function nodeStatuses(checks) {
    const by = {};
    const worst = (id, status) => {
      if (!by[id] || RANK[status] > RANK[by[id]]) by[id] = status;
    };
    for (const c of checks || []) {
      if (c.id === "mint") worst("supply", c.status);
      else if (c.id === "freeze") worst("freeze", c.status);
      else if (EXT_IDS.includes(c.id)) worst("extensions", c.status);
      else if (c.id === "holders") worst("holders", c.status);
      else if (c.id === "liquidity") worst("liquidity", c.status);
      else if (c.id === "age") worst("age", c.status);
    }
    if (by.supply && !by.extensions) by.extensions = "pass";
    if (by.liquidity && !by.age) by.age = by.liquidity === "pass" ? "pass" : "unknown";
    return by;
  }

  function pos(angle, r) {
    const a = (angle * Math.PI) / 180;
    return [C + r * Math.cos(a), C + r * Math.sin(a)];
  }

  function nodeMarkup(n, status) {
    const [x, y] = pos(n.angle, R_NODE);
    const [lx, ly] = pos(n.angle, R_NODE + 26);
    const anchor = Math.abs(Math.cos((n.angle * Math.PI) / 180)) < 0.2 ? "middle" : Math.cos((n.angle * Math.PI) / 180) > 0 ? "start" : "end";
    const fill = status ? COLORS[status] : "var(--ink-3)";
    const stroke = status ? COLORS[status] : "var(--line-strong)";
    return `<g class="node${status ? " lit" : ""}" data-node="${n.id}">
      <circle class="halo" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="14" fill="${status ? COLORS[status] : "transparent"}" opacity="0.16"/>
      <circle class="dot" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>
      <text x="${lx.toFixed(1)}" y="${(ly + 4).toFixed(1)}" text-anchor="${anchor}">${n.label}</text>
    </g>`;
  }

  /**
   * @param {object} opts
   * @param {number|null} opts.score
   * @param {string|null} opts.level   low | medium | high
   * @param {object} [opts.statuses]   node id -> status
   * @param {boolean} [opts.animated]  include the draw-in and beam
   * @param {string} [opts.label]
   */
  function svg({ score = null, level = null, statuses = {}, animated = false, label = "" } = {}) {
    const offset = score === null ? CIRC : CIRC * (1 - score / 100);
    const tone = level ? TONE[level] : "var(--signal)";
    const draw = (r) => (animated ? ` class="ring-draw" style="--len:${(2 * Math.PI * r).toFixed(0)}"` : "");
    return `<svg viewBox="-75 -16 550 432" role="img" aria-label="${score === null ? "Token inspection" : `Safety score ${score} out of 100`}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="beamGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#8b7cff" stop-opacity="0"/>
      <stop offset="1" stop-color="#8b7cff" stop-opacity="0.35"/>
    </linearGradient>
  </defs>
  <circle cx="200" cy="200" r="${R_NODE}" fill="none" stroke="var(--line-strong)" stroke-width="1"${draw(R_NODE)}/>
  <g class="orbit"><circle cx="200" cy="200" r="140" fill="none" stroke="var(--line)" stroke-width="1" stroke-dasharray="2 7"${draw(140)}/></g>
  <circle cx="200" cy="200" r="${R_SCORE}" fill="none" stroke="var(--ink-3)" stroke-width="10"${draw(R_SCORE)}/>
  ${animated ? `<g class="beam"><path d="M200 200 L${pos(-90, 160).map((v) => v.toFixed(1)).join(" ")} A160 160 0 0 1 ${pos(-50, 160).map((v) => v.toFixed(1)).join(" ")} Z" fill="url(#beamGrad)"/></g>` : ""}
  <circle class="score-arc" cx="200" cy="200" r="${R_SCORE}" fill="none" stroke="${tone}" stroke-width="10" stroke-linecap="round"
    stroke-dasharray="${CIRC.toFixed(1)}" stroke-dashoffset="${offset.toFixed(1)}" transform="rotate(-90 200 200)"/>
  ${NODES.map((n) => nodeMarkup(n, statuses[n.id])).join("\n  ")}
  <text class="center-score" x="200" y="214" text-anchor="middle">${score === null ? "" : score}</text>
  <text class="center-label" x="200" y="246" text-anchor="middle">${label || (score === null ? "" : "out of 100")}</text>
</svg>`;
  }

  /** Browser controller for the live checker. */
  function mount(el) {
    el.innerHTML = svg({ animated: true, label: "Paste a token to start" });
    const root = el.querySelector("svg");
    const arc = root.querySelector(".score-arc");
    const scoreText = root.querySelector(".center-score");
    const labelText = root.querySelector(".center-label");
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;

    function setNode(id, status) {
      const g = root.querySelector(`[data-node="${id}"]`);
      if (!g) return;
      const dot = g.querySelector(".dot");
      const halo = g.querySelector(".halo");
      dot.setAttribute("fill", status ? COLORS[status] : "var(--ink-3)");
      dot.setAttribute("stroke", status ? COLORS[status] : "var(--line-strong)");
      halo.setAttribute("fill", status ? COLORS[status] : "transparent");
      g.classList.toggle("lit", !!status);
      g.classList.remove("pop");
      if (status) {
        void g.getBoundingClientRect();
        g.classList.add("pop");
      }
    }

    return {
      start(label = "Inspecting…") {
        cancelAnimationFrame(raf);
        el.classList.remove("done");
        el.classList.add("active");
        NODES.forEach((n) => setNode(n.id, null));
        arc.setAttribute("stroke-dashoffset", CIRC.toFixed(1));
        arc.setAttribute("stroke", "var(--signal)");
        scoreText.textContent = "";
        labelText.textContent = label;
      },
      /** Lights nodes one after another; resolves when the last one is lit. */
      reveal(checks, gap = 140) {
        const statuses = nodeStatuses(checks);
        const order = NODES.filter((n) => statuses[n.id]);
        if (reduce) {
          order.forEach((n) => setNode(n.id, statuses[n.id]));
          return Promise.resolve();
        }
        return new Promise((resolve) => {
          order.forEach((n, i) => setTimeout(() => setNode(n.id, statuses[n.id]), i * gap));
          setTimeout(resolve, order.length * gap);
        });
      },
      finish(score, level) {
        el.classList.remove("active");
        el.classList.add("done");
        arc.setAttribute("stroke", TONE[level] || "var(--signal)");
        arc.setAttribute("stroke-dashoffset", (CIRC * (1 - score / 100)).toFixed(1));
        labelText.textContent = "out of 100";
        if (reduce) {
          scoreText.textContent = String(score);
          return;
        }
        const t0 = performance.now();
        const dur = 1100;
        const tick = (t) => {
          const p = Math.min(1, (t - t0) / dur);
          const eased = 1 - Math.pow(1 - p, 3);
          scoreText.textContent = String(Math.round(score * eased));
          if (p < 1) raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      },
      idle(label) {
        el.classList.remove("active", "done");
        NODES.forEach((n) => setNode(n.id, null));
        arc.setAttribute("stroke-dashoffset", CIRC.toFixed(1));
        scoreText.textContent = "";
        labelText.textContent = label || "Paste a token to start";
      },
    };
  }

  return { svg, mount, nodeStatuses, NODES };
});
