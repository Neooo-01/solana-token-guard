"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const TG = require("../../docs/assets/js/core.js");
const { mintAccount, KEYS } = require("../helpers");

test("base58 round-trips against web3.js for random keys", () => {
  for (let i = 0; i < 200; i++) {
    const pk = web3.Keypair.generate().publicKey;
    assert.equal(TG.base58Encode(pk.toBytes()), pk.toBase58());
    assert.deepEqual(Buffer.from(TG.base58Decode(pk.toBase58())), Buffer.from(pk.toBytes()));
  }
  assert.equal(TG.base58Encode(new Uint8Array(32)), "11111111111111111111111111111111");
});

test("isValidAddress accepts keys and rejects everything else", () => {
  assert.ok(TG.isValidAddress(KEYS.usdc));
  assert.ok(TG.isValidAddress("11111111111111111111111111111111"));
  for (const bad of ["", "abc", "../../etc/passwd", `${KEYS.usdc}0`, "0OIl".repeat(10), "<script>alert(1)</script>", null, 42, "z".repeat(44)]) {
    assert.equal(TG.isValidAddress(bad), false, `should reject ${bad}`);
  }
});

test("escapeHtml neutralises markup", () => {
  assert.equal(TG.escapeHtml(`<img src=x onerror="a('b')">&`), "&lt;img src=x onerror=&quot;a(&#39;b&#39;)&quot;&gt;&amp;");
});

const NOW = Date.parse("2026-12-18T00:00:00Z");
const goodMarket = { liquidityUsd: 500000, pairCreatedAt: NOW - 30 * 86400000, pairCount: 3, name: "Good", symbol: "GOOD" };
const spread = [{ uiAmount: 50 }, { uiAmount: 40 }, ...Array(8).fill({ uiAmount: 10 })]; // of 1000 supply => top10 17%

test("clean token scores 100, low risk, every check shown", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: spread, market: goodMarket, now: NOW });
  assert.equal(r.score, 100);
  assert.equal(r.level, "low");
  assert.equal(r.partial, false);
  assert.deepEqual(r.checks.map((c) => c.id), ["mint", "freeze", "holders", "liquidity", "age"]);
  assert.ok(r.checks.every((c) => c.status === "pass"));
  assert.equal(r.topHolderPct, 17);
  assert.equal(r.symbol, "GOOD");
});

test("mint and freeze authority cost 30 and 20", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount({ mintAuthority: KEYS.b, freezeAuthority: KEYS.b }), largest: spread, market: goodMarket, now: NOW });
  assert.equal(r.score, 50);
  assert.equal(r.level, "medium");
  assert.equal(r.checks.find((c) => c.id === "mint").status, "fail");
});

test("known issuers show authorities as information, not penalties", () => {
  const r = TG.scoreToken({ mint: KEYS.usdc, account: mintAccount({ mintAuthority: KEYS.b, freezeAuthority: KEYS.b }), largest: [{ uiAmount: 900 }], market: goodMarket, now: NOW });
  assert.equal(r.score, 100);
  assert.equal(r.checks.find((c) => c.id === "mint").status, "info");
  assert.match(r.checks.find((c) => c.id === "freeze").detail, /Circle/);
  assert.equal(r.known.symbol, "USDC");
});

test("Token-2022 traps are detected", () => {
  const ext = [
    { extension: "permanentDelegate", state: { delegate: KEYS.b } },
    { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 600 } } },
    { extension: "transferHook", state: { programId: KEYS.b } },
    { extension: "defaultAccountState", state: { accountState: "frozen" } },
    { extension: "nonTransferable" },
    { extension: "pausableConfig", state: { authority: KEYS.b } },
  ];
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount({ extensions: ext }, true), largest: spread, market: goodMarket, now: NOW });
  const ids = r.checks.map((c) => `${c.id}:${c.status}`);
  assert.deepEqual(ids.slice(2, 8), ["delegate:fail", "transferFee:fail", "hook:warn", "defaultFrozen:fail", "nonTransferable:fail", "pausable:fail"]);
  assert.equal(r.score, 0);
  assert.equal(r.program, "token2022");
  assert.match(r.checks.find((c) => c.id === "transferFee").title, /6% fee/);
});

test("small transfer fee is a warning; revoked delegate is ignored", () => {
  const ext = [
    { extension: "transferFeeConfig", state: { newerTransferFee: { transferFeeBasisPoints: 100 } } },
    { extension: "permanentDelegate", state: { delegate: null } },
  ];
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount({ extensions: ext }, true), largest: spread, market: goodMarket, now: NOW });
  assert.equal(r.score, 90);
  assert.equal(r.checks.find((c) => c.id === "transferFee").status, "warn");
  assert.equal(r.checks.find((c) => c.id === "delegate"), undefined);
});

test("holder concentration thresholds", () => {
  const conc = (amounts) => TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: amounts.map((uiAmount) => ({ uiAmount })), market: goodMarket, now: NOW });
  assert.equal(conc([900]).checks.find((c) => c.id === "holders").status, "fail");
  assert.equal(conc([900]).score, 75);
  assert.equal(conc([100, 100, 100, 100, 100, 50]).checks.find((c) => c.id === "holders").status, "warn");
  assert.equal(conc([350, 10]).checks.find((c) => c.id === "holders").title, "One wallet holds 35.0%");
});

test("missing data is unknown and never penalised; no pool is", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: null, market: undefined, now: NOW });
  assert.equal(r.score, 100);
  assert.equal(r.partial, true);
  assert.deepEqual(r.checks.filter((c) => c.status === "unknown").map((c) => c.id), ["holders", "liquidity"]);
  const noPool = TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: spread, market: null, now: NOW });
  assert.equal(noPool.score, 85);
});

test("stored holder stats fill in when the live holder list is unavailable", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: null, market: goodMarket, holderStats: { topHolderPct: 92, top1Pct: 60 }, now: NOW });
  assert.equal(r.checks.find((c) => c.id === "holders").status, "fail");
  assert.equal(r.partial, false);
});

test("thin and new markets are flagged", () => {
  const r = TG.scoreToken({ mint: KEYS.a, account: mintAccount(), largest: spread, market: { liquidityUsd: 500, pairCreatedAt: NOW - 3 * 3600000, pairCount: 1 }, now: NOW });
  assert.equal(r.checks.find((c) => c.id === "liquidity").status, "fail");
  assert.equal(r.checks.find((c) => c.id === "age").title, "Trading for 3 hours");
  assert.equal(r.score, 65);
});

test("errors for bad input instead of a score", () => {
  assert.equal(TG.scoreToken({ mint: "nope", account: null }).error, "invalid_address");
  assert.equal(TG.scoreToken({ mint: KEYS.a, account: null }).error, "not_found");
  const tokenAcct = { owner: TG.PROGRAMS.token, data: { parsed: { type: "account", info: {} } } };
  assert.equal(TG.scoreToken({ mint: KEYS.a, account: tokenAcct }).error, "not_mint");
});

test("summarizeMarket counts trusted-quote pools, keeps oldest pair, ignores other chains", () => {
  const SOL = TG.NATIVE_MINT;
  const pairs = [
    { chainId: "solana", baseToken: { address: KEYS.a, name: "A", symbol: "AAA" }, quoteToken: { address: SOL }, liquidity: { usd: 100 }, pairCreatedAt: 5, priceUsd: "2", volume: { h24: 10 }, url: "https://dexscreener.com/solana/x" },
    { chainId: "solana", baseToken: { address: KEYS.usdc }, quoteToken: { address: KEYS.a, name: "A", symbol: "AAA" }, liquidity: { usd: 300 }, pairCreatedAt: 3 },
    { chainId: "solana", baseToken: { address: KEYS.b }, quoteToken: { address: KEYS.a }, liquidity: { usd: 9e9 }, pairCreatedAt: 9 },
    { chainId: "ethereum", baseToken: { address: KEYS.a }, quoteToken: {}, liquidity: { usd: 9999 } },
  ];
  const m = TG.summarizeMarket(pairs, KEYS.a);
  assert.equal(m.liquidityUsd, 400, "scam-priced pool must not count");
  assert.equal(m.pairCreatedAt, 3);
  assert.equal(m.pairCount, 2);
  assert.equal(m.symbol, "AAA");
  assert.equal(m.priceUsd, 2);
  assert.equal(TG.summarizeMarket([], KEYS.a), null);
  // no trusted pool at all: fall back to the single biggest one, not the sum
  const odd = TG.summarizeMarket([pairs[2], { ...pairs[2], liquidity: { usd: 5 } }], KEYS.a);
  assert.equal(odd.liquidityUsd, 9e9);
});

test("fee is integer basis points of reclaimed rent", () => {
  assert.equal(TG.computeFee(2039280, 1500), 305892);
  assert.equal(TG.computeFee(2039280 * 20, 1500), 6117840);
  assert.equal(TG.computeFee(1000, 0), 0);
  assert.equal(TG.computeFee(1000, 99999), 1000);
  assert.equal(TG.computeFee(-5, 1500), 0);
});

test("classifyAccounts sorts closable, holding and blocked", () => {
  const owner = KEYS.owner;
  const acct = (pubkey, info, lamports = 2039280) => ({ pubkey, programId: TG.PROGRAMS.token, account: { lamports, data: { parsed: { info: { mint: KEYS.a, state: "initialized", tokenAmount: { amount: "0", decimals: 6, uiAmount: 0 }, ...info } } } } });
  const r = TG.classifyAccounts(
    [
      acct(KEYS.c1, {}),
      acct(KEYS.c2, { state: "frozen" }),
      acct(KEYS.c3, { closeAuthority: KEYS.b }),
      acct(KEYS.c4, { tokenAmount: { amount: "500", decimals: 2, uiAmountString: "5" } }),
      acct(KEYS.c5, { extensions: [{ extension: "transferFeeAmount", state: { withheldAmount: 3 } }] }),
      acct(KEYS.c6, { closeAuthority: owner }),
    ],
    owner
  );
  assert.deepEqual(r.closable.map((a) => a.pubkey), [KEYS.c1, KEYS.c6]);
  assert.deepEqual(r.holding.map((a) => [a.pubkey, a.amount, a.uiAmount]), [[KEYS.c4, "500", 5]]);
  assert.deepEqual(r.blocked.map((a) => a.reason), ["Frozen by the token's issuer", "Another address controls closing it", "Holds withheld transfer fees"]);
});

// ----------------------------------------------------------- transactions
const BLOCKHASH = web3.Keypair.generate().publicKey.toBase58();

function decode(bytes) {
  return web3.Transaction.from(Buffer.from(bytes));
}

test("cleanup transaction matches the official SPL and system instructions", () => {
  const owner = web3.Keypair.generate().publicKey.toBase58();
  const fee = web3.Keypair.generate().publicKey.toBase58();
  const items = [
    { pubkey: KEYS.c1, programId: TG.PROGRAMS.token, lamports: 2039280, mint: KEYS.a },
    { pubkey: KEYS.c2, programId: TG.PROGRAMS.token2022, lamports: 2074080, mint: KEYS.b, burnAmount: "123456789", decimals: 6 },
  ];
  const [tx] = TG.buildCleanupTransactions({ owner, feeWallet: fee, feeBps: 1500, items, recentBlockhash: BLOCKHASH, priorityMicroLamports: 25000 });
  const t = decode(tx.bytes);
  assert.equal(t.feePayer.toBase58(), owner);
  assert.equal(t.recentBlockhash, BLOCKHASH);

  const P = (s) => new web3.PublicKey(s);
  const expected = [
    web3.ComputeBudgetProgram.setComputeUnitLimit({ units: 20000 + 7000 + 14000 }),
    web3.ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 25000 }),
    spl.createCloseAccountInstruction(P(KEYS.c1), P(owner), P(owner), [], spl.TOKEN_PROGRAM_ID),
    spl.createBurnCheckedInstruction(P(KEYS.c2), P(KEYS.b), P(owner), 123456789n, 6, [], spl.TOKEN_2022_PROGRAM_ID),
    spl.createCloseAccountInstruction(P(KEYS.c2), P(owner), P(owner), [], spl.TOKEN_2022_PROGRAM_ID),
    web3.SystemProgram.transfer({ fromPubkey: P(owner), toPubkey: P(fee), lamports: TG.computeFee(2039280 + 2074080, 1500) }),
  ];
  assert.equal(t.instructions.length, expected.length);
  t.instructions.forEach((got, i) => {
    const want = expected[i];
    assert.equal(got.programId.toBase58(), want.programId.toBase58(), `program ${i}`);
    assert.deepEqual(Buffer.from(got.data), Buffer.from(want.data), `data ${i}`);
    // web3.js decompiles signer/writable flags per message, not per instruction, so compare keys here
    assert.deepEqual(got.keys.map((k) => k.pubkey.toBase58()), want.keys.map((k) => k.pubkey.toBase58()), `keys ${i}`);
  });
  // and the message-level flags: the owner is the only signer; the fee wallet and closed accounts are writable
  const msg = web3.Message.from(Buffer.from(tx.message));
  assert.equal(msg.header.numRequiredSignatures, 1);
  assert.equal(msg.accountKeys[0].toBase58(), owner);
  for (const k of [fee, KEYS.c1, KEYS.c2, KEYS.b]) assert.ok(msg.isAccountWritable(msg.accountKeys.findIndex((x) => x.toBase58() === k)), `${k} writable`);
  for (const k of [TG.PROGRAMS.token, TG.PROGRAMS.token2022, TG.PROGRAMS.system]) assert.equal(msg.isAccountWritable(msg.accountKeys.findIndex((x) => x.toBase58() === k)), false);
  assert.equal(tx.feeLamports, 617004);
  assert.equal(tx.netLamports, 2039280 + 2074080 - 617004);
});

test("serialized message is byte-identical to web3.js for the same account order", () => {
  const owner = web3.Keypair.generate();
  const [tx] = TG.buildCleanupTransactions({
    owner: owner.publicKey.toBase58(),
    feeWallet: KEYS.b,
    feeBps: 1500,
    items: [{ pubkey: KEYS.c1, programId: TG.PROGRAMS.token, lamports: 2039280, mint: KEYS.a }],
    recentBlockhash: BLOCKHASH,
  });
  const t = decode(tx.bytes);
  // re-serialize web3's parse of our bytes: identical means a canonical, parseable message
  assert.deepEqual(Buffer.from(t.serializeMessage()), Buffer.from(tx.message));
  t.sign(owner);
  assert.ok(t.verifySignatures());
});

test("packing keeps every transaction under 1232 bytes and charges per transaction", () => {
  const owner = web3.Keypair.generate().publicKey.toBase58();
  const items = Array.from({ length: 70 }, (_, i) => ({
    pubkey: web3.Keypair.generate().publicKey.toBase58(),
    programId: i % 3 ? TG.PROGRAMS.token : TG.PROGRAMS.token2022,
    lamports: 2039280,
    mint: web3.Keypair.generate().publicKey.toBase58(),
    ...(i % 7 === 0 ? { burnAmount: "1000", decimals: 0 } : {}),
  }));
  const txs = TG.buildCleanupTransactions({ owner, feeWallet: KEYS.b, feeBps: 1500, items, recentBlockhash: BLOCKHASH });
  assert.ok(txs.length >= 3, `packed into ${txs.length}`);
  assert.equal(txs.reduce((s, t) => s + t.items.length, 0), 70);
  for (const t of txs) {
    assert.ok(t.bytes.length <= 1232, `${t.bytes.length} bytes`);
    const parsed = decode(t.bytes);
    const transfers = parsed.instructions.filter((i) => i.programId.equals(web3.SystemProgram.programId));
    assert.equal(transfers.length, 1);
    assert.equal(transfers[0].keys[1].pubkey.toBase58(), KEYS.b);
    assert.equal(t.feeLamports, TG.computeFee(t.reclaimLamports, 1500));
    for (const i of parsed.instructions.filter((x) => x.data[0] === 9 && !x.programId.equals(web3.SystemProgram.programId))) {
      assert.equal(i.keys[1].pubkey.toBase58(), owner, "rent must return to the owner");
    }
  }
});

test("no fee transfer when the fee wallet is missing, invalid or the owner", () => {
  const owner = web3.Keypair.generate().publicKey.toBase58();
  const items = [{ pubkey: KEYS.c1, programId: TG.PROGRAMS.token, lamports: 2039280, mint: KEYS.a }];
  for (const feeWallet of ["", "YOUR_FEE_WALLET_ADDRESS_HERE", owner]) {
    const [tx] = TG.buildCleanupTransactions({ owner, feeWallet, feeBps: 1500, items, recentBlockhash: BLOCKHASH });
    assert.equal(tx.feeLamports, 0);
    assert.equal(decode(tx.bytes).instructions.some((i) => i.programId.equals(web3.SystemProgram.programId)), false);
  }
});

test("builder refuses non-token programs and bad addresses", () => {
  const owner = web3.Keypair.generate().publicKey.toBase58();
  assert.throws(() => TG.buildCleanupTransactions({ owner, feeWallet: "", feeBps: 0, items: [{ pubkey: KEYS.c1, programId: TG.PROGRAMS.computeBudget, lamports: 1 }], recentBlockhash: BLOCKHASH }), /Not a token account/);
  assert.throws(() => TG.buildCleanupTransactions({ owner: "bad", feeWallet: "", feeBps: 0, items: [], recentBlockhash: BLOCKHASH }), /Invalid wallet/);
  assert.throws(() => TG.u64le(-1n), /range/);
});
