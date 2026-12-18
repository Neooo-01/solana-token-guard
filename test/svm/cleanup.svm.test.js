"use strict";
/*
 * Runs the site's cleanup transactions through the real SPL Token and
 * Token-2022 programs inside LiteSVM (an in-process Solana VM). Proves on
 * actual program execution what the unit tests prove on bytes: accounts
 * close, rent returns to the owner, burned supply disappears, and the fee
 * wallet receives exactly the advertised share.
 *
 * LiteSVM ships Linux and macOS binaries only; on Windows this file skips
 * and CI (ubuntu) runs it.
 */
const test = require("node:test");
const assert = require("node:assert/strict");
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const TG = require("../../docs/assets/js/core.js");

let LiteSVM;
let loadError;
try {
  ({ LiteSVM } = require("litesvm"));
} catch (err) {
  loadError = err;
}

const FEE_BPS = 1500;

function harness() {
  const svm = new LiteSVM();
  const send = (instructions, signers) => {
    const tx = new web3.Transaction({ feePayer: signers[0].publicKey, recentBlockhash: svm.latestBlockhash() });
    tx.add(...instructions);
    tx.sign(...signers);
    return check(svm.inner.sendLegacyTransaction(tx.serialize()));
  };
  const sendRaw = (bytes) => check(svm.inner.sendLegacyTransaction(bytes));
  const check = (res) => {
    if (typeof res.err === "function") throw new Error(`transaction failed: ${res.toString()}\n${res.meta().logs().join("\n")}`);
    return res;
  };
  const balance = (pk) => Number(svm.getBalance(pk.toBase58()) ?? 0n);
  const account = (pk) => svm.getAccount(pk.toBase58());
  return { svm, send, sendRaw, balance, account };
}

/** Builds the getTokenAccountsByOwner(jsonParsed)-shaped record the site reads. */
function parsedRecord(h, ata, programId) {
  const acc = h.account(ata);
  const raw = spl.unpackAccount(ata, { data: Buffer.from(acc.data), owner: programId, lamports: Number(acc.lamports), executable: false }, programId);
  return {
    pubkey: ata.toBase58(),
    programId: programId.toBase58(),
    account: {
      lamports: Number(acc.lamports),
      data: { parsed: { info: { mint: raw.mint.toBase58(), owner: raw.owner.toBase58(), state: raw.isFrozen ? "frozen" : "initialized", tokenAmount: { amount: raw.amount.toString(), decimals: 2, uiAmount: Number(raw.amount) / 100 } } } },
    },
  };
}

test("cleanup closes, burns and pays the fee on the real token programs", { skip: loadError ? `litesvm unavailable here (${process.platform}); runs in CI` : false }, () => {
  const h = harness();
  const owner = web3.Keypair.generate();
  const feeWallet = web3.Keypair.generate().publicKey;
  h.svm.airdrop(owner.publicKey.toBase58(), 10n * 1_000_000_000n);

  const made = [];
  const programs = [spl.TOKEN_PROGRAM_ID, spl.TOKEN_PROGRAM_ID, spl.TOKEN_2022_PROGRAM_ID, spl.TOKEN_PROGRAM_ID, ...Array(24).fill(spl.TOKEN_PROGRAM_ID)];
  programs.forEach((programId, i) => {
    const mint = web3.Keypair.generate();
    const ata = spl.getAssociatedTokenAddressSync(mint.publicKey, owner.publicKey, false, programId);
    const rent = Number(h.svm.minimumBalanceForRentExemption(BigInt(spl.MINT_SIZE)));
    const ixs = [
      web3.SystemProgram.createAccount({ fromPubkey: owner.publicKey, newAccountPubkey: mint.publicKey, lamports: rent, space: spl.MINT_SIZE, programId }),
      spl.createInitializeMint2Instruction(mint.publicKey, 2, owner.publicKey, null, programId),
      spl.createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, ata, owner.publicKey, mint.publicKey, programId),
    ];
    if (i === 3) ixs.push(spl.createMintToInstruction(mint.publicKey, ata, owner.publicKey, 12345n, [], programId));
    h.send(ixs, [owner, mint]);
    made.push({ mint: mint.publicKey, ata, programId });
  });

  const records = made.map((m) => parsedRecord(h, m.ata, m.programId));
  const { closable, holding, blocked } = TG.classifyAccounts(records, owner.publicKey.toBase58());
  assert.equal(closable.length, 27);
  assert.equal(holding.length, 1);
  assert.equal(blocked.length, 0);

  const items = [...closable, { ...holding[0], burnAmount: holding[0].amount }];
  const reclaim = items.reduce((s, a) => s + a.lamports, 0);
  const before = h.balance(owner.publicKey);
  const txs = TG.buildCleanupTransactions({ owner: owner.publicKey.toBase58(), feeWallet: feeWallet.toBase58(), feeBps: FEE_BPS, items, recentBlockhash: h.svm.latestBlockhash(), priorityMicroLamports: 0 });
  assert.ok(txs.length >= 2, "28 accounts should need more than one transaction");

  let baseFees = 0;
  for (const t of txs) {
    const tx = web3.Transaction.from(Buffer.from(t.bytes));
    tx.sign(owner);
    const res = h.sendRaw(tx.serialize());
    assert.ok(res.computeUnitsConsumed() > 0n);
    baseFees += 5000;
  }

  for (const m of made) assert.equal(h.account(m.ata).exists, false, `${m.ata.toBase58()} should be closed`);
  const fee = TG.computeFee(txs.reduce((s, t) => s + t.reclaimLamports, 0), FEE_BPS);
  assert.equal(txs.reduce((s, t) => s + t.feeLamports, 0), fee > 0 ? txs.reduce((s, t) => s + TG.computeFee(t.reclaimLamports, FEE_BPS), 0) : 0);
  assert.equal(h.balance(feeWallet), txs.reduce((s, t) => s + t.feeLamports, 0), "fee wallet gets exactly the per-transaction fees");
  assert.equal(h.balance(owner.publicKey) - before, reclaim - h.balance(feeWallet) - baseFees, "owner gets the rest of the rent, minus network fees");
  const mintAcc = h.account(made[3].mint);
  const mintInfo = spl.unpackMint(made[3].mint, { data: Buffer.from(mintAcc.data), owner: spl.TOKEN_PROGRAM_ID, lamports: Number(mintAcc.lamports), executable: false }, spl.TOKEN_PROGRAM_ID);
  assert.equal(mintInfo.supply, 0n, "burned tokens leave the supply");
});

test("a frozen or non-empty account in a close-only batch is rejected by the program, not silently charged", { skip: loadError ? "litesvm unavailable here; runs in CI" : false }, () => {
  const h = harness();
  const owner = web3.Keypair.generate();
  const feeWallet = web3.Keypair.generate().publicKey;
  h.svm.airdrop(owner.publicKey.toBase58(), 2_000_000_000n);
  const mint = web3.Keypair.generate();
  const ata = spl.getAssociatedTokenAddressSync(mint.publicKey, owner.publicKey);
  h.send(
    [
      web3.SystemProgram.createAccount({ fromPubkey: owner.publicKey, newAccountPubkey: mint.publicKey, lamports: Number(h.svm.minimumBalanceForRentExemption(BigInt(spl.MINT_SIZE))), space: spl.MINT_SIZE, programId: spl.TOKEN_PROGRAM_ID }),
      spl.createInitializeMint2Instruction(mint.publicKey, 0, owner.publicKey, null),
      spl.createAssociatedTokenAccountIdempotentInstruction(owner.publicKey, ata, owner.publicKey, mint.publicKey),
      spl.createMintToInstruction(mint.publicKey, ata, owner.publicKey, 5n),
    ],
    [owner, mint]
  );
  // Bypass the classifier on purpose: a stale UI tries to close a non-empty account.
  const [t] = TG.buildCleanupTransactions({ owner: owner.publicKey.toBase58(), feeWallet: feeWallet.toBase58(), feeBps: FEE_BPS, items: [{ pubkey: ata.toBase58(), programId: TG.PROGRAMS.token, lamports: 2039280, mint: mint.publicKey.toBase58() }], recentBlockhash: h.svm.latestBlockhash() });
  const tx = web3.Transaction.from(Buffer.from(t.bytes));
  tx.sign(owner);
  assert.throws(() => h.sendRaw(tx.serialize()), /transaction failed/);
  assert.equal(h.balance(feeWallet), 0, "an atomic failure charges no fee");
  assert.equal(h.account(ata).exists, true);
});
