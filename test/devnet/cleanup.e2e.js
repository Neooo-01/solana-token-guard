#!/usr/bin/env node
"use strict";
/*
 * End-to-end on Solana devnet (test SOL, no value): creates empty and
 * non-empty token accounts for a fresh keypair, then runs them through the
 * same core.js classifier and transaction builder the site uses, signs, sends
 * and checks the chain: accounts gone, rent back to the owner, fee exactly
 * 15% to the fee wallet.
 *
 *   node test/devnet/cleanup.e2e.js          (DEVNET_RPC_URL to override)
 */
const web3 = require("@solana/web3.js");
const spl = require("@solana/spl-token");
const TG = require("../../docs/assets/js/core.js");

const RPC = process.env.DEVNET_RPC_URL || "https://api.devnet.solana.com";
const conn = new web3.Connection(RPC, "confirmed");
const FEE_BPS = 1500;

function assert(cond, msg) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ok  ${msg}`);
}

async function fund(pubkey, sol) {
  for (let i = 0; i < 4; i++) {
    try {
      const sig = await conn.requestAirdrop(pubkey, sol * web3.LAMPORTS_PER_SOL);
      await conn.confirmTransaction(sig, "confirmed");
      return;
    } catch (err) {
      console.log(`  airdrop attempt ${i + 1} failed: ${err.message.slice(0, 80)}`);
      await new Promise((r) => setTimeout(r, 4000 * (i + 1)));
    }
  }
  throw new Error("Devnet faucet refused every airdrop; set DEVNET_PAYER_SECRET (JSON array) to a funded devnet keypair and retry");
}

async function main() {
  const owner = process.env.DEVNET_PAYER_SECRET ? web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(process.env.DEVNET_PAYER_SECRET))) : web3.Keypair.generate();
  const feeWallet = web3.Keypair.generate().publicKey;
  console.log(`owner ${owner.publicKey.toBase58()}\nfee wallet ${feeWallet.toBase58()}\nrpc ${RPC}`);
  if (!process.env.DEVNET_PAYER_SECRET) await fund(owner.publicKey, 1);

  // 3 empty classic accounts, 1 empty Token-2022 account, 1 classic account holding tokens (to burn)
  const accounts = [];
  for (const programId of [spl.TOKEN_PROGRAM_ID, spl.TOKEN_PROGRAM_ID, spl.TOKEN_PROGRAM_ID, spl.TOKEN_2022_PROGRAM_ID, spl.TOKEN_PROGRAM_ID]) {
    const mint = await spl.createMint(conn, owner, owner.publicKey, null, 2, undefined, { commitment: "confirmed" }, programId);
    const ata = await spl.createAssociatedTokenAccount(conn, owner, mint, owner.publicKey, { commitment: "confirmed" }, programId);
    accounts.push({ mint, ata, programId });
  }
  const holding = accounts[4];
  await spl.mintTo(conn, owner, holding.mint, holding.ata, owner, 12345, [], { commitment: "confirmed" }, spl.TOKEN_PROGRAM_ID);
  console.log("created 5 token accounts (1 holding 123.45 tokens)");

  // Read them back the way the site does
  const res = await Promise.all(
    [TG.PROGRAMS.token, TG.PROGRAMS.token2022].map((programId) =>
      conn._rpcRequest("getTokenAccountsByOwner", [owner.publicKey.toBase58(), { programId }, { encoding: "jsonParsed", commitment: "confirmed" }]).then((r) =>
        r.result.value.map((a) => ({ ...a, programId }))
      )
    )
  );
  const { closable, holding: held, blocked } = TG.classifyAccounts(res.flat(), owner.publicKey.toBase58());
  assert(closable.length === 4, "classifier finds 4 empty accounts");
  assert(held.length === 1 && held[0].amount === "12345", "classifier finds the 1 holding account");
  assert(blocked.length === 0, "nothing blocked");

  const items = [...closable, { ...held[0], burnAmount: held[0].amount }];
  const reclaim = items.reduce((s, a) => s + a.lamports, 0);
  const before = await conn.getBalance(owner.publicKey, "confirmed");

  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const txs = TG.buildCleanupTransactions({ owner: owner.publicKey.toBase58(), feeWallet: feeWallet.toBase58(), feeBps: FEE_BPS, items, recentBlockhash: blockhash, priorityMicroLamports: 1000 });
  assert(txs.length === 1, `packed into ${txs.length} transaction`);

  let networkFees = 0;
  for (const t of txs) {
    const tx = web3.Transaction.from(Buffer.from(t.bytes));
    tx.sign(owner);
    const sig = await conn.sendRawTransaction(tx.serialize(), { preflightCommitment: "confirmed" });
    await conn.confirmTransaction({ signature: sig, blockhash, lastValidBlockHeight }, "confirmed");
    const meta = (await conn.getTransaction(sig, { commitment: "confirmed", maxSupportedTransactionVersion: 0 })).meta;
    assert(meta.err === null, `transaction confirmed: https://solscan.io/tx/${sig}?cluster=devnet`);
    networkFees += meta.fee;
  }

  for (const a of accounts) assert((await conn.getAccountInfo(a.ata, "confirmed")) === null, `account ${TG.shortAddress(a.ata.toBase58())} closed`);
  const fee = TG.computeFee(reclaim, FEE_BPS);
  const feeBal = await conn.getBalance(feeWallet, "confirmed");
  assert(feeBal === fee, `fee wallet received exactly ${fee} lamports (15% of ${reclaim})`);
  const after = await conn.getBalance(owner.publicKey, "confirmed");
  assert(after - before === reclaim - fee - networkFees, `owner gained ${after - before} = rent ${reclaim} - fee ${fee} - network ${networkFees}`);
  const supply = await spl.getMint(conn, holding.mint, "confirmed", spl.TOKEN_PROGRAM_ID);
  assert(supply.supply === 0n, "burned tokens removed from supply");
  console.log("\nDEVNET E2E PASSED");
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
