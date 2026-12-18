/*
 * core.js: the one place that decides what a token's score is and what a
 * cleanup transaction contains. The browser loads it as window.TG; the
 * Node build scripts and the tests load it with require(). Pure functions,
 * no network, no DOM, so every rule here is covered by test/unit.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TG = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------- programs
  const PROGRAMS = {
    system: "11111111111111111111111111111111",
    token: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    token2022: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    computeBudget: "ComputeBudget111111111111111111111111111111",
  };
  const NATIVE_MINT = "So11111111111111111111111111111111111111112";

  // Tokens whose issuer is a known, accountable entity. Their mint, freeze or
  // pause powers are expected (a regulated stablecoin must be able to freeze),
  // so those checks are shown as information instead of counted against them.
  const KNOWN = {
    EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: { symbol: "USDC", name: "USD Coin", issuer: "Circle" },
    Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: { symbol: "USDT", name: "Tether USD", issuer: "Tether" },
    "2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo": { symbol: "PYUSD", name: "PayPal USD", issuer: "Paxos" },
    So11111111111111111111111111111111111111112: { symbol: "SOL", name: "Wrapped SOL", issuer: "the Solana runtime" },
    mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: { symbol: "mSOL", name: "Marinade staked SOL", issuer: "Marinade" },
    J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: { symbol: "JitoSOL", name: "Jito staked SOL", issuer: "Jito" },
    JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN: { symbol: "JUP", name: "Jupiter", issuer: "Jupiter" },
    DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263: { symbol: "BONK", name: "Bonk", issuer: "the Bonk DAO" },
    EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm: { symbol: "WIF", name: "dogwifhat", issuer: "its community" },
    HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3: { symbol: "PYTH", name: "Pyth Network", issuer: "the Pyth DAO" },
    "4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R": { symbol: "RAY", name: "Raydium", issuer: "Raydium" },
  };

  // ------------------------------------------------------------------ base58
  const ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const ALPHABET_MAP = {};
  for (let i = 0; i < ALPHABET.length; i++) ALPHABET_MAP[ALPHABET[i]] = i;

  function base58Decode(str) {
    if (typeof str !== "string" || str.length === 0) throw new Error("Empty base58 string");
    const bytes = [];
    for (const ch of str) {
      const value = ALPHABET_MAP[ch];
      if (value === undefined) throw new Error("Invalid base58 character");
      let carry = value;
      for (let j = 0; j < bytes.length; j++) {
        carry += bytes[j] * 58;
        bytes[j] = carry & 0xff;
        carry >>= 8;
      }
      while (carry > 0) {
        bytes.push(carry & 0xff);
        carry >>= 8;
      }
    }
    for (let k = 0; k < str.length && str[k] === "1"; k++) bytes.push(0);
    return Uint8Array.from(bytes.reverse());
  }

  function base58Encode(bytes) {
    const digits = [];
    for (const byte of bytes) {
      let carry = byte;
      for (let j = 0; j < digits.length; j++) {
        carry += digits[j] << 8;
        digits[j] = carry % 58;
        carry = (carry / 58) | 0;
      }
      while (carry > 0) {
        digits.push(carry % 58);
        carry = (carry / 58) | 0;
      }
    }
    let out = "";
    for (let k = 0; k < bytes.length && bytes[k] === 0; k++) out += "1";
    for (let q = digits.length - 1; q >= 0; q--) out += ALPHABET[digits[q]];
    return out;
  }

  /** True only for a string that decodes to exactly 32 bytes: a Solana public key. */
  function isValidAddress(value) {
    if (typeof value !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
    try {
      return base58Decode(value).length === 32;
    } catch {
      return false;
    }
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function shortAddress(address) {
    return address.length > 10 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
  }

  // ------------------------------------------------------------------ market
  // Quote assets whose USD value DexScreener can price reliably. Pools against
  // anything else (often a scam token with a made-up price) can report absurd
  // liquidity, so they only count when a token has no pool against these.
  const TRUSTED_QUOTES = new Set([
    NATIVE_MINT,
    "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
    "J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn",
    "mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So",
  ]);

  /** Reduces a DexScreener pairs array to the facts the score uses. */
  function summarizeMarket(pairs, mint) {
    const list = (Array.isArray(pairs) ? pairs : []).filter(
      (p) => p && p.chainId === "solana" && (p.baseToken?.address === mint || p.quoteToken?.address === mint)
    );
    if (list.length === 0) return null;
    const other = (p) => (p.baseToken?.address === mint ? p.quoteToken?.address : p.baseToken?.address);
    const trusted = list.filter((p) => TRUSTED_QUOTES.has(other(p)));
    const counted = trusted.length ? trusted : list;
    const liq = (p) => Number(p.liquidity?.usd) || 0;
    let best = counted[0];
    let oldest = Infinity;
    for (const p of counted) if (liq(p) > liq(best)) best = p;
    for (const p of list) if (p.pairCreatedAt && p.pairCreatedAt < oldest) oldest = p.pairCreatedAt;
    const totalLiquidity = trusted.length ? trusted.reduce((s, p) => s + liq(p), 0) : liq(best);
    const named = list.find((p) => p.baseToken?.address === mint) || best;
    const side = named.baseToken?.address === mint ? named.baseToken : named.quoteToken;
    const priced = counted.filter((p) => p.baseToken?.address === mint && Number(p.priceUsd) > 0).sort((a, b) => liq(b) - liq(a))[0];
    return {
      name: side?.name || null,
      symbol: side?.symbol || null,
      priceUsd: priced ? Number(priced.priceUsd) : null,
      liquidityUsd: Math.round(totalLiquidity),
      volume24hUsd: Math.round(counted.reduce((s, p) => s + (Number(p.volume?.h24) || 0), 0)),
      pairCreatedAt: Number.isFinite(oldest) ? oldest : null,
      pairCount: counted.length,
      url: best.url || null,
    };
  }

  // ----------------------------------------------------------------- scoring
  const LEVELS = {
    low: { word: "Low risk signals", tone: "safe" },
    medium: { word: "Some risk signals", tone: "caution" },
    high: { word: "High risk signals", tone: "danger" },
  };

  function levelFor(score) {
    if (score >= 75) return "low";
    if (score >= 45) return "medium";
    return "high";
  }

  function getExtension(info, name) {
    return (info.extensions || []).find((e) => e && e.extension === name) || null;
  }

  function usd(n) {
    if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}K`;
    return `$${Math.round(n)}`;
  }

  function ageText(hours) {
    const days = Math.round(hours / 24);
    if (days >= 730) return `${Math.floor(days / 365)} years`;
    if (days >= 365) return "over a year";
    if (days >= 60) return `${Math.round(days / 30)} months`;
    return `${days} day${days === 1 ? "" : "s"}`;
  }

  function hoursAgo(ms, now) {
    return (now - ms) / 3_600_000;
  }

  /**
   * Scores one mint. Every check that runs is returned, passed or not, so the
   * UI can show its work. Missing inputs (holders, market) produce an
   * "unknown" check and no penalty, never a guess.
   *
   * @param {object} input
   * @param {string} input.mint
   * @param {object|null} input.account   getAccountInfo(jsonParsed).value
   * @param {Array|null} input.largest    getTokenLargestAccounts().value, or null if unavailable
   * @param {object|null|undefined} input.market  summarizeMarket() result; undefined = not fetched
   * @param {object} [input.holderStats] {topHolderPct, top1Pct} from an earlier scan, used when largest is null
   * @param {number} [input.now]
   */
  function scoreToken({ mint, account, largest, market, holderStats = null, now = Date.now() }) {
    if (!isValidAddress(mint)) return { mint, error: "invalid_address", message: "That isn't a Solana address." };
    const parsed = account?.data?.parsed;
    if (!account || !parsed) return { mint, error: "not_found", message: "No token exists at this address." };
    if (parsed.type !== "mint") return { mint, error: "not_mint", message: "This address is an account, not a token mint." };

    const info = parsed.info || {};
    const program = account.owner === PROGRAMS.token2022 ? "token2022" : "token";
    const known = KNOWN[mint] || null;
    const checks = [];
    let score = 100;

    const add = (id, status, title, detail, penalty = 0) => {
      const applied = known && penalty > 0 && id !== "liquidity" && id !== "age" ? 0 : penalty;
      const finalStatus = applied === 0 && penalty > 0 ? "info" : status;
      checks.push({ id, status: finalStatus, title, detail, penalty: applied });
      score -= applied;
    };
    const issuerNote = known ? ` Held by ${known.issuer}, which is expected for ${known.symbol}.` : "";

    if (info.mintAuthority) {
      add("mint", "fail", "New tokens can still be minted", `Whoever holds the mint authority can create more supply at any time and dilute holders.${issuerNote}`, 30);
    } else {
      add("mint", "pass", "Supply is fixed", "The mint authority is revoked, so no one can create more tokens.");
    }

    if (info.freezeAuthority) {
      add("freeze", "fail", "Holders can be frozen", `The freeze authority can lock any wallet's balance so it can't be sold or moved.${issuerNote}`, 20);
    } else {
      add("freeze", "pass", "No one can freeze balances", "The freeze authority is revoked.");
    }

    if (program === "token2022") {
      const delegate = getExtension(info, "permanentDelegate");
      if (delegate && delegate.state?.delegate) {
        add("delegate", "fail", "A permanent delegate can take tokens", `One address can transfer or burn tokens out of any holder's wallet without asking.${issuerNote}`, 40);
      }
      const fee = getExtension(info, "transferFeeConfig");
      const bps = Number(fee?.state?.newerTransferFee?.transferFeeBasisPoints) || 0;
      if (bps > 0) {
        const pct = (bps / 100).toFixed(2).replace(/\.?0+$/, "");
        add("transferFee", bps >= 500 ? "fail" : "warn", `Every transfer pays a ${pct}% fee`, "The token takes a cut of each transfer, including when you sell.", bps >= 500 ? 25 : 10);
      }
      const hook = getExtension(info, "transferHook");
      if (hook && hook.state?.programId) {
        add("hook", "warn", "Transfers run custom code", "A transfer hook program runs on every transfer and could block or change sells.", 15);
      }
      const defaultState = getExtension(info, "defaultAccountState");
      if (defaultState && defaultState.state?.accountState === "frozen") {
        add("defaultFrozen", "fail", "New holders start frozen", `Wallets can't move this token until the issuer unfreezes them.${issuerNote}`, 20);
      }
      if (getExtension(info, "nonTransferable")) {
        add("nonTransferable", "fail", "This token can't be transferred", "It's soulbound: it can never be sold or sent.", 30);
      }
      const pausable = getExtension(info, "pausableConfig");
      if (pausable && pausable.state?.authority) {
        add("pausable", "fail", "All transfers can be paused", `The pause authority can stop every transfer at once.${issuerNote}`, 20);
      }
    }

    let topHolderPct = null;
    let top1Pct = null;
    if (Array.isArray(largest) && largest.length > 0) {
      const supply = Number(info.supply) / 10 ** (info.decimals || 0);
      const amounts = largest.map((a) => Number(a.uiAmount ?? (Number(a.amount) / 10 ** (info.decimals || 0))) || 0);
      if (supply > 0) {
        topHolderPct = Math.min(100, (amounts.slice(0, 10).reduce((s, x) => s + x, 0) / supply) * 100);
        top1Pct = Math.min(100, (amounts[0] / supply) * 100);
      }
    }
    if (topHolderPct === null && holderStats && Number.isFinite(holderStats.topHolderPct) && Number.isFinite(holderStats.top1Pct)) {
      topHolderPct = holderStats.topHolderPct;
      top1Pct = holderStats.top1Pct;
    }
    if (topHolderPct === null) {
      checks.push({ id: "holders", status: "unknown", title: "Holder spread not checked", detail: "The holder list couldn't be read right now, so it isn't counted.", penalty: 0 });
    } else {
      const t10 = topHolderPct.toFixed(1);
      const t1 = top1Pct.toFixed(1);
      const note = " Pools and exchanges can be among the largest holders, so open the holder list before reading too much into this.";
      if (topHolderPct > 80) add("holders", "fail", `Top 10 wallets hold ${t10}%`, `Supply is highly concentrated; the largest single wallet holds ${t1}%.${note}`, 25);
      else if (topHolderPct > 50) add("holders", "warn", `Top 10 wallets hold ${t10}%`, `More than half the supply sits in ten wallets; the largest holds ${t1}%.${note}`, 15);
      else if (top1Pct > 30) add("holders", "warn", `One wallet holds ${t1}%`, `A single wallet could move the price on its own.${note}`, 10);
      else add("holders", "pass", `Top 10 wallets hold ${t10}%`, "Supply is spread across many holders.");
    }

    if (market === undefined) {
      checks.push({ id: "liquidity", status: "unknown", title: "Market not checked", detail: "Trading data couldn't be loaded right now, so it isn't counted.", penalty: 0 });
    } else if (market === null) {
      add("liquidity", "warn", "No trading pool found", "No DEX lists a pool for this token, so it may be hard or impossible to sell.", 15);
    } else {
      const liq = market.liquidityUsd || 0;
      if (liq < 1000) add("liquidity", "fail", `Only ${usd(liq)} in liquidity`, "A pool this thin means even a small sell moves the price a lot.", 25);
      else if (liq < 10000) add("liquidity", "warn", `${usd(liq)} in liquidity`, "Thin liquidity: larger sells will move the price.", 15);
      else add("liquidity", "pass", `${usd(liq)} in liquidity`, `Across ${market.pairCount} trading pool${market.pairCount === 1 ? "" : "s"}.`);

      if (market.pairCreatedAt) {
        const hrs = hoursAgo(market.pairCreatedAt, now);
        if (hrs < 24) add("age", "warn", `Trading for ${Math.max(1, Math.round(hrs))} hour${Math.round(hrs) === 1 ? "" : "s"}`, "Most rug pulls happen in a token's first day.", 10);
        else add("age", "pass", `Trading for ${ageText(hrs)}`, "It has a trading history.");
      }
    }

    score = Math.max(0, Math.min(100, Math.round(score)));
    const level = levelFor(score);
    return {
      mint,
      program,
      score,
      level,
      label: LEVELS[level].word,
      known: known ? { symbol: known.symbol, name: known.name, issuer: known.issuer } : null,
      name: market?.name || known?.name || null,
      symbol: market?.symbol || known?.symbol || null,
      topHolderPct: topHolderPct === null ? null : Number(topHolderPct.toFixed(1)),
      top1Pct: top1Pct === null ? null : Number(top1Pct.toFixed(1)),
      liquidityUsd: market ? market.liquidityUsd : null,
      partial: checks.some((c) => c.status === "unknown"),
      checks,
    };
  }

  // -------------------------------------------------------------- cleanup fee
  const RENT_LAMPORTS_SPL = 2039280; // rent-exempt minimum for a 165-byte token account

  /** Fee in lamports: feeBps of the rent being returned. Integer math, rounds down. */
  function computeFee(reclaimLamports, feeBps) {
    const bps = Math.max(0, Math.min(10000, Math.floor(Number(feeBps) || 0)));
    return Number((BigInt(Math.max(0, Math.floor(reclaimLamports))) * BigInt(bps)) / 10000n);
  }

  /**
   * Splits a wallet's token accounts into ones that can be closed now, ones
   * that need a burn first, and ones that can't be touched, with the reason.
   * `accounts` is getParsedTokenAccountsByOwner().value with programId added.
   */
  function classifyAccounts(accounts, owner) {
    const closable = [];
    const holding = [];
    const blocked = [];
    for (const a of accounts) {
      const info = a?.account?.data?.parsed?.info;
      if (!info) continue;
      const entry = {
        pubkey: a.pubkey,
        programId: a.programId || a.account.owner,
        mint: info.mint,
        lamports: Number(a.account.lamports) || 0,
        amount: String(info.tokenAmount?.amount ?? "0"),
        decimals: Number(info.tokenAmount?.decimals) || 0,
        uiAmount: Number(info.tokenAmount?.uiAmountString ?? info.tokenAmount?.uiAmount ?? 0),
      };
      const ext = (name) => (info.extensions || []).find((e) => e.extension === name);
      const withheld = Number(ext("transferFeeAmount")?.state?.withheldAmount || 0);
      let reason = null;
      if (info.state === "frozen") reason = "Frozen by the token's issuer";
      else if (info.closeAuthority && info.closeAuthority !== owner) reason = "Another address controls closing it";
      else if (withheld > 0) reason = "Holds withheld transfer fees";
      else if (ext("confidentialTransferAccount")) reason = "Uses confidential transfers";
      else if (info.isNative && entry.amount !== "0") reason = "Holds wrapped SOL";

      if (reason) blocked.push({ ...entry, reason });
      else if (entry.amount === "0") closable.push(entry);
      else holding.push(entry);
    }
    return { closable, holding, blocked };
  }

  // ------------------------------------------------------ transaction builder
  const MAX_TX_BYTES = 1232;

  function u64le(value) {
    let n = BigInt(value);
    if (n < 0n || n > 0xffffffffffffffffn) throw new Error("u64 out of range");
    const out = new Uint8Array(8);
    for (let i = 0; i < 8; i++) {
      out[i] = Number(n & 0xffn);
      n >>= 8n;
    }
    return out;
  }

  function u32le(value) {
    const out = new Uint8Array(4);
    new DataView(out.buffer).setUint32(0, value, true);
    return out;
  }

  function compactU16(n) {
    const out = [];
    let rem = n;
    for (;;) {
      let elem = rem & 0x7f;
      rem >>= 7;
      if (rem === 0) {
        out.push(elem);
        return out;
      }
      elem |= 0x80;
      out.push(elem);
    }
  }

  function concatBytes(parts) {
    const total = parts.reduce((s, p) => s + p.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const p of parts) {
      out.set(p, offset);
      offset += p.length;
    }
    return out;
  }

  const ix = {
    computeUnitLimit(units) {
      return { programId: PROGRAMS.computeBudget, keys: [], data: concatBytes([Uint8Array.of(2), u32le(units)]) };
    },
    computeUnitPrice(microLamports) {
      return { programId: PROGRAMS.computeBudget, keys: [], data: concatBytes([Uint8Array.of(3), u64le(microLamports)]) };
    },
    /** SPL Token / Token-2022 CloseAccount (instruction 9). Rent goes to `destination`. */
    closeAccount(account, destination, owner, programId) {
      return {
        programId,
        keys: [
          { pubkey: account, isSigner: false, isWritable: true },
          { pubkey: destination, isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: true, isWritable: false },
        ],
        data: Uint8Array.of(9),
      };
    },
    /** SPL Token / Token-2022 BurnChecked (instruction 15). */
    burnChecked(account, mint, owner, amount, decimals, programId) {
      return {
        programId,
        keys: [
          { pubkey: account, isSigner: false, isWritable: true },
          { pubkey: mint, isSigner: false, isWritable: true },
          { pubkey: owner, isSigner: true, isWritable: false },
        ],
        data: concatBytes([Uint8Array.of(15), u64le(amount), Uint8Array.of(decimals)]),
      };
    },
    /** System program Transfer (instruction 2). */
    transfer(from, to, lamports) {
      return {
        programId: PROGRAMS.system,
        keys: [
          { pubkey: from, isSigner: true, isWritable: true },
          { pubkey: to, isSigner: false, isWritable: true },
        ],
        data: concatBytes([u32le(2), u64le(lamports)]),
      };
    },
  };

  /** Compiles a legacy message and returns the unsigned wire transaction. */
  function compileTransaction({ feePayer, recentBlockhash, instructions }) {
    const metas = new Map();
    const touch = (pubkey, isSigner, isWritable) => {
      const m = metas.get(pubkey) || { pubkey, isSigner: false, isWritable: false };
      m.isSigner = m.isSigner || isSigner;
      m.isWritable = m.isWritable || isWritable;
      metas.set(pubkey, m);
    };
    touch(feePayer, true, true);
    for (const i of instructions) {
      for (const k of i.keys) touch(k.pubkey, k.isSigner, k.isWritable);
      touch(i.programId, false, false);
    }
    const all = [...metas.values()];
    const rank = (m) => (m.pubkey === feePayer ? 0 : m.isSigner ? (m.isWritable ? 1 : 2) : m.isWritable ? 3 : 4);
    const ordered = all.map((m, idx) => ({ m, idx })).sort((a, b) => rank(a.m) - rank(b.m) || a.idx - b.idx).map((x) => x.m);
    const index = new Map(ordered.map((m, i) => [m.pubkey, i]));

    const numSigners = ordered.filter((m) => m.isSigner).length;
    const header = Uint8Array.of(
      numSigners,
      ordered.filter((m) => m.isSigner && !m.isWritable).length,
      ordered.filter((m) => !m.isSigner && !m.isWritable).length
    );
    const keyBytes = ordered.map((m) => {
      const b = base58Decode(m.pubkey);
      if (b.length !== 32) throw new Error(`Invalid public key: ${m.pubkey}`);
      return b;
    });
    const blockhash = base58Decode(recentBlockhash);
    if (blockhash.length !== 32) throw new Error("Invalid blockhash");

    const ixBytes = instructions.map((i) =>
      concatBytes([
        Uint8Array.of(index.get(i.programId)),
        Uint8Array.from(compactU16(i.keys.length)),
        Uint8Array.from(i.keys.map((k) => index.get(k.pubkey))),
        Uint8Array.from(compactU16(i.data.length)),
        i.data,
      ])
    );
    const message = concatBytes([
      header,
      Uint8Array.from(compactU16(ordered.length)),
      ...keyBytes,
      blockhash,
      Uint8Array.from(compactU16(instructions.length)),
      ...ixBytes,
    ]);
    const signatures = new Uint8Array(64 * numSigners);
    return { message, bytes: concatBytes([Uint8Array.from(compactU16(numSigners)), signatures, message]) };
  }

  /**
   * Packs cleanup work into as few transactions as fit Solana's 1232-byte limit.
   * Each transaction: compute budget, then per account (burn if selected) + close
   * with the rent going back to the owner, then one fee transfer sized to that
   * transaction's own reclaimed rent. Never sends anything anywhere else.
   *
   * items: [{ pubkey, programId, lamports, mint, burnAmount?, decimals? }]
   */
  function buildCleanupTransactions({ owner, feeWallet, feeBps, items, recentBlockhash, priorityMicroLamports = 20000 }) {
    if (!isValidAddress(owner)) throw new Error("Invalid wallet address");
    const chargeFee = feeBps > 0 && isValidAddress(feeWallet) && feeWallet !== owner;

    const build = (group) => {
      const reclaim = group.reduce((s, it) => s + it.lamports, 0);
      const fee = chargeFee ? computeFee(reclaim, feeBps) : 0;
      const units = 20000 + group.reduce((s, it) => s + (it.burnAmount ? 14000 : 7000), 0);
      const instructions = [ix.computeUnitLimit(Math.min(1_400_000, units)), ix.computeUnitPrice(priorityMicroLamports)];
      for (const it of group) {
        if (it.burnAmount && it.burnAmount !== "0") {
          instructions.push(ix.burnChecked(it.pubkey, it.mint, owner, it.burnAmount, it.decimals, it.programId));
        }
        instructions.push(ix.closeAccount(it.pubkey, owner, owner, it.programId));
      }
      if (fee > 0) instructions.push(ix.transfer(owner, feeWallet, fee));
      const { bytes, message } = compileTransaction({ feePayer: owner, recentBlockhash, instructions });
      return { bytes, message, items: group, reclaimLamports: reclaim, feeLamports: fee, netLamports: reclaim - fee };
    };

    const txs = [];
    let current = [];
    for (const item of items) {
      if (!isValidAddress(item.pubkey) || !isValidAddress(item.programId)) throw new Error("Invalid token account");
      if (item.programId !== PROGRAMS.token && item.programId !== PROGRAMS.token2022) throw new Error("Not a token account");
      const trial = build([...current, item]);
      if (trial.bytes.length > MAX_TX_BYTES) {
        if (current.length === 0) throw new Error("Account too large for one transaction");
        txs.push(build(current));
        current = [item];
      } else {
        current.push(item);
      }
    }
    if (current.length) txs.push(build(current));
    return txs;
  }

  function lamportsToSol(lamports, digits = 4) {
    return (lamports / 1e9).toFixed(digits);
  }

  return {
    PROGRAMS,
    NATIVE_MINT,
    KNOWN,
    LEVELS,
    RENT_LAMPORTS_SPL,
    MAX_TX_BYTES,
    base58Decode,
    base58Encode,
    isValidAddress,
    escapeHtml,
    shortAddress,
    summarizeMarket,
    levelFor,
    scoreToken,
    computeFee,
    classifyAccounts,
    ix,
    compileTransaction,
    buildCleanupTransactions,
    lamportsToSol,
    u64le,
    compactU16,
  };
});
