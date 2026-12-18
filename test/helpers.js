"use strict";
const TG = require("../docs/assets/js/core.js");

// Fixed, valid-looking addresses so tests are deterministic.
const KEYS = {
  usdc: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  a: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU",
  b: "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM",
  owner: "4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T",
  c1: "3Kzh9qAqVWQhEsfQgQ6vWpNNk7ULtdtqrVJ9i93DUHnB",
  c2: "8szGkuLTAux9XMgZ2vtY39jVSowEcpBfFfD8hXSEqdGC",
  c3: "2wmVCSfPxGPjrnMMn7rchp4uaeoTqN39mXFC2zhPdri9",
  c4: "5Q544fKrFoe6tsEbD7S8EmxGTJYAKtTVhAW5Q5pge4j1",
  c5: "HN7cABqLq46Es1jh92dQQisAq662SmxELLLsHHe4YWrH",
  c6: "Gh9ZwEmdLJ8DscKNTkTqPbNwLNNBjuSzaG9Vp2KGtKJr",
};
for (const [k, v] of Object.entries(KEYS)) if (!TG.isValidAddress(v)) throw new Error(`test key ${k} invalid`);

function mintAccount(info = {}, token2022 = false) {
  return {
    owner: token2022 ? TG.PROGRAMS.token2022 : TG.PROGRAMS.token,
    lamports: 1461600,
    data: {
      parsed: {
        type: "mint",
        info: { decimals: 0, supply: "1000", isInitialized: true, mintAuthority: null, freezeAuthority: null, ...info },
      },
    },
  };
}

module.exports = { KEYS, mintAccount };
