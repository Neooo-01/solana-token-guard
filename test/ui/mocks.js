"use strict";
/* Network and wallet fakes for the UI tests. */
const TG = require("../../docs/assets/js/core.js");

const OWNER = "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T";
const FEE_WALLET = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const RISKY = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const WALLET_ACCT = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin"; // an address that is a token account, not a mint
const EMPTY = ["3Kzh9qAqVWQhEsfQgQ6vWpNNk7ULtdtqrVJ9i93DUHnB", "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC", "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9"];
const FROZEN = "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH";
const HOLDING = "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1";
const MINT_X = "Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr";

function tokenAccount(pubkey, { amount = "0", state = "initialized", programId = TG.PROGRAMS.token, lamports = 2039280 } = {}) {
  return {
    pubkey,
    account: {
      lamports,
      owner: programId,
      data: { parsed: { type: "account", info: { mint: MINT_X, owner: OWNER, state, tokenAmount: { amount, decimals: 2, uiAmount: Number(amount) / 100, uiAmountString: String(Number(amount) / 100) } } } },
    },
  };
}

function mint(info) {
  return { owner: TG.PROGRAMS.token, lamports: 1461600, data: { parsed: { type: "mint", info: { decimals: 0, supply: "1000", isInitialized: true, mintAuthority: null, freezeAuthority: null, ...info } } } };
}

/**
 * Routes the RPC and DexScreener. `opts.rpcDown` makes every RPC call fail;
 * `opts.calls` collects method names.
 */
async function mockNetwork(page, opts = {}) {
  const calls = opts.calls || [];
  const rpcHandler = async (route) => {
    if (opts.rpcDown) return route.fulfill({ status: 503, body: "down" });
    const body = JSON.parse(route.request().postData() || "{}");
    calls.push(body.method);
    if ((opts.block || []).includes(body.method)) return route.fulfill({ status: 403, contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32602, message: "Request blocked" } }) });
    const ok = (result) => route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
    const [first] = body.params || [];
    switch (body.method) {
      case "getAccountInfo":
        if (first === RISKY) return ok({ value: mint({ mintAuthority: FEE_WALLET }) });
        if (first === WALLET_ACCT) return ok({ value: tokenAccount(WALLET_ACCT).account });
        return ok({ value: mint({}) });
      case "getTokenLargestAccounts":
        return ok({ value: first === RISKY ? [{ uiAmount: 700 }, { uiAmount: 100 }] : [{ uiAmount: 20 }, { uiAmount: 20 }] });
      case "getTokenAccountsByOwner":
        if (body.params[1].programId === TG.PROGRAMS.token2022) return ok({ value: [] });
        return ok({ value: [...EMPTY.map((p) => tokenAccount(p)), tokenAccount(FROZEN, { state: "frozen" }), tokenAccount(HOLDING, { amount: "250" })] });
      case "getLatestBlockhash":
        return ok({ value: { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 1000 } });
      case "getSignatureStatuses":
        return ok({ value: [{ confirmationStatus: "confirmed", err: null }] });
      case "getBlockHeight":
        return ok(10);
      default:
        return route.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, error: { code: -32601, message: "Method not found" } }) });
    }
  };
  await page.route("https://rpc.mock.test/**", rpcHandler);
  await page.route("https://solana-rpc.publicnode.com/**", rpcHandler);
  await page.route("https://api.dexscreener.com/**", (route) => {
    const url = route.request().url();
    const m = url.match(/solana\/([^,/?]+)/);
    const addr = m ? m[1] : RISKY;
    const pairs =
      addr === RISKY
        ? [{ chainId: "solana", baseToken: { address: RISKY, name: "Risky Cat", symbol: "RISKY" }, quoteToken: { address: TG.NATIVE_MINT }, liquidity: { usd: 4200 }, pairCreatedAt: Date.now() - 5 * 3600000, priceUsd: "0.001", url: "https://dexscreener.com/solana/abc" }]
        : [{ chainId: "solana", baseToken: { address: addr, name: "Good Token", symbol: "GOOD" }, quoteToken: { address: TG.NATIVE_MINT }, liquidity: { usd: 2500000 }, pairCreatedAt: Date.now() - 400 * 86400000, priceUsd: "1.5" }];
    return route.fulfill({ contentType: "application/json", body: JSON.stringify(pairs) });
  });
  return calls;
}

/** Registers a Wallet Standard wallet that records every transaction it is asked to sign. */
async function installWallet(page, { reject = false } = {}) {
  await page.addInitScript(
    ({ owner, reject }) => {
      window.__signed = [];
      const wallet = {
        version: "1.0.0",
        name: "Mock Wallet",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=",
        chains: ["solana:mainnet"],
        accounts: [],
        features: {
          "standard:connect": { version: "1.0.0", connect: async () => ({ accounts: [{ address: owner, publicKey: new Uint8Array(32), chains: ["solana:mainnet"], features: [] }] }) },
          "standard:disconnect": { version: "1.0.0", disconnect: async () => {} },
          "solana:signAndSendTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy"],
            signAndSendTransaction: async ({ transaction }) => {
              window.__signed.push(Array.from(transaction));
              if (reject) throw new Error("User rejected the request.");
              return [{ signature: new Uint8Array(64).fill(7) }];
            },
          },
        },
      };
      window.addEventListener("wallet-standard:app-ready", (e) => e.detail.register(wallet));
    },
    { owner: OWNER, reject }
  );
}

module.exports = { mockNetwork, installWallet, OWNER, FEE_WALLET, RISKY, WALLET_ACCT, EMPTY, FROZEN, HOLDING, MINT_X };
