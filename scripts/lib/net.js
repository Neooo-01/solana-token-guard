"use strict";
/*
 * Small fetch helpers with timeouts and backoff. Public Solana RPCs and
 * DexScreener both rate-limit; a 429 should slow us down, never turn into a
 * published "0/100" page.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function fetchJson(url, init = {}, { retries = 4, timeoutMs = 20000, baseDelayMs = 800 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal, headers: { accept: "application/json", ...(init.headers || {}) } });
      if (res.status === 429 || res.status >= 500) throw new HttpError(res.status, `HTTP ${res.status} from ${new URL(url).host}`);
      if (!res.ok) {
        const err = new HttpError(res.status, `HTTP ${res.status} from ${new URL(url).host}`);
        err.fatal = true;
        throw err;
      }
      return await res.json();
    } catch (err) {
      lastErr = err;
      if (err.fatal || attempt === retries) break;
      const retryAfter = err.status === 429 ? 2 : 1;
      await sleep(baseDelayMs * retryAfter * 2 ** attempt + Math.random() * 250);
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** JSON-RPC client. RPC-level 429s (returned inside a 200) are retried too. */
function rpcClient(url, opts = {}) {
  let id = 0;
  return async function rpc(method, params, { retries = opts.retries ?? 4 } = {}) {
    for (let attempt = 0; ; attempt++) {
      const json = await fetchJson(
        url,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) },
        { retries, baseDelayMs: opts.baseDelayMs ?? 800 }
      );
      if (json.error) {
        const limited = json.error.code === 429 || /too many|rate/i.test(json.error.message || "");
        if (limited && attempt < retries) {
          await sleep((opts.baseDelayMs ?? 800) * 2 ** (attempt + 1));
          continue;
        }
        const err = new Error(`${method}: ${json.error.message || "RPC error"}`);
        err.code = json.error.code;
        err.rateLimited = limited;
        throw err;
      }
      return json.result;
    }
  };
}

/** Runs `fn` over items with at most `limit` in flight and `gapMs` between starts. */
async function mapLimit(items, limit, gapMs, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      if (gapMs) await sleep(gapMs);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

module.exports = { fetchJson, rpcClient, mapLimit, chunk, sleep, HttpError };
