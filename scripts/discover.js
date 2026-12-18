"use strict";
/*
 * Finds Solana tokens people are looking at right now, from DexScreener's
 * documented public API (no key, 60 req/min; we make 2 calls per run).
 * Every address is validated before it can reach a file path.
 */
const { isValidAddress } = require("../docs/assets/js/core.js");
const { fetchJson } = require("./lib/net");

const SOURCES = [
  "https://api.dexscreener.com/token-profiles/latest/v1",
  "https://api.dexscreener.com/token-boosts/top/v1",
];

/** Pure: pulls unique, valid Solana mints out of DexScreener profile/boost lists. */
function extractMints(lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      const mint = item && item.chainId === "solana" ? item.tokenAddress : null;
      if (typeof mint === "string" && isValidAddress(mint) && !seen.has(mint)) {
        seen.add(mint);
        out.push(mint);
      }
    }
  }
  return out;
}

async function discover({ log = console.log } = {}) {
  const lists = [];
  for (const url of SOURCES) {
    try {
      lists.push(await fetchJson(url, {}, { retries: 2 }));
    } catch (err) {
      log(`discover: ${url} failed (${err.message}); continuing`);
    }
  }
  const mints = extractMints(lists);
  log(`discover: ${mints.length} trending token(s) found`);
  return mints;
}

module.exports = { discover, extractMints, SOURCES };

if (require.main === module) {
  discover().then((m) => console.log(m.join("\n")));
}
