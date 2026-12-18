# Token Guard

A free Solana token checker, a page for every token it has scanned, and a wallet cleaner that returns the SOL locked in empty token accounts. It is a static site on GitHub Pages, rebuilt by GitHub Actions every 30 minutes.

- Live: https://neooo-01.github.io/solana-token-guard
- Code (canonical): https://github.com/The-Neo-Programmer/solana-token-guard
- Actions and Pages run on the mirror https://github.com/Neooo-01/solana-token-guard. Actions are switched off on the canonical repo. `npm run push` pushes to both (it switches gh accounts for each). It has no server and no database, and it never holds anyone's keys.

- **Check**: paste a mint address. The browser reads the mint from the chain and the pools from DexScreener, then scores six things: supply, freeze, Token-2022 extensions, holders, liquidity and age. Every check is listed with its reason.
- **Token pages**: `/token/<mint>/` for every token the scanner tracks, plus `/browse/`, a sitemap and JSON-LD. These are how people find the site from search.
- **Clean wallet**: connect any Wallet Standard wallet (Phantom, Solflare, Backpack and others). It closes empty token accounts and can burn unwanted dust if the user ticks a box. The rent goes back to the user's own address. **15%** of the reclaimed rent goes to the fee wallet as a separate transfer the wallet shows before signing.
- **Badge**: `<script src=".../badge.js"></script>` plus `<div data-token-guard="MINT"></div>` lets a token's site show its score.
- **Dashboard**: `/dashboard.html` (noindex) shows the fee wallet's balance, fees earned and a setup checklist.

## How it fits together

```
GitHub Actions (every 30 min)            Browser
  discover  DexScreener lists ─┐           index.html ─ core.js (scoring, tx builder)
  scan      RPC + DexScreener ─┼─> _site ─> app.js     checker, reads chain live
  build     pages, sitemap   ──┘  (Pages)  wallet.js   Wallet Standard, cleanup
  deploy    Pages artifact                 lens.js     the animated score lens
```

- `docs/assets/js/core.js` is shared by the browser and Node. It holds the scoring rules, base58, the classifier that decides which accounts can be closed, and a hand-written legacy transaction builder. The browser loads no web3 or spl-token library, so nothing comes from a CDN.
- Scan state lives in the deployed site (`data/scans.json`). Each build fetches the live copy, merges and redeploys, so the repo is never committed to.
- `scripts/build.js` runs the whole pipeline. `node scripts/build.js --offline` rebuilds from a state file with no network.

## Setup (once)

You need: `gh` logged in to the account that runs the Actions (Neooo-01 here), a free [Helius](https://www.helius.dev) account, and a Solana wallet's **public** address for fees. No private key is needed anywhere in this project. If something asks for one, stop.

1. **Two Helius API keys**
   - **Browser key**: lock it to your site's domain in the Helius dashboard (allowed domains: `neooo-01.github.io`). It ends up in public JavaScript; the domain lock is what protects it. This becomes `PUBLIC_RPC_URL`, e.g. `https://mainnet.helius-rpc.com/?api-key=...`.
   - **Scanner key**: no domain lock. Keep it secret; it is only ever a GitHub secret. This becomes `SOLANA_RPC_URL`.

   The public Solana endpoint refuses browser requests (HTTP 403) and rate-limits holder lookups, which is why the keys are needed. Without `PUBLIC_RPC_URL` the checker still works through a public fallback RPC, but the wallet cleaner shows "switched off".
2. **Run the setup script** from this folder:
   ```bash
   gh auth switch -u Neooo-01
   REPO=Neooo-01/solana-token-guard FEE_WALLET_ADDRESS=<your public address> ./setup.sh
   gh auth switch -u The-Neo-Programmer
   ```
   It creates the repo if it doesn't exist, pushes, sets the variables and the secret (it prompts for the keys, which never go on the command line), switches Pages to "GitHub Actions" and starts the first deploy.
3. Open `https://neooo-01.github.io/solana-token-guard/dashboard.html`. Every item in the setup checklist should be green.
4. Submit `https://neooo-01.github.io/solana-token-guard/sitemap.xml` in Google Search Console.

### Settings

| Name | Kind | Default | What it does |
|---|---|---|---|
| `SITE_URL` | variable | none | Public URL, used in canonical tags, the sitemap and the badge |
| `FEE_WALLET_ADDRESS` | variable | none | Public address that receives cleanup fees. Empty means no fee is charged |
| `FEE_BPS` | variable | `1500` | Fee in basis points of reclaimed rent (1500 = 15%, capped at 5000) |
| `PUBLIC_RPC_URL` | variable | none | Domain-locked RPC for browsers; turns the wallet cleaner on |
| `SOLANA_RPC_URL` | **secret** | public mainnet | RPC for the scanner. Never written into the site |
| `SCAN_BUDGET` | variable | `120` | Tokens rescanned per run |
| `MAX_TRACKED` | variable | `600` | Tokens kept in the index and sitemap |

## Develop

```bash
npm ci
npm test            # unit: scoring, base58, tx bytes vs official web3/spl-token, pipeline, security
npm run test:ui     # Playwright, desktop + mobile: checker, mock wallet signs a real tx, burn, decline, pages, badge
npm run test:live   # real mainnet RPC and DexScreener
npm run test:svm    # cleanup run through the real token programs in LiteSVM (Linux/macOS; CI runs it)
npm run build:offline && npm run serve   # http://localhost:4173
```

`npm run test:devnet` does the same cleanup on devnet. The devnet faucet now refuses most automated airdrops, so it needs `DEVNET_PAYER_SECRET` (a funded devnet throwaway key) to run; LiteSVM covers the same ground in CI.

CI (`.github/workflows/ci.yml`) runs unit, SVM, live and browser tests on every push. The deploy (`scan.yml`) runs unit tests before it publishes anything. `keepalive.yml` stops GitHub from switching the 30-minute schedule off after 60 days without commits.

## Safety

- The fee is a separate System transfer in the same transaction, sized as a share of that transaction's rent. If the cleanup fails, the whole transaction fails and no fee is taken (tested in LiteSVM).
- Accounts that are frozen, have a different close authority, hold withheld transfer fees or confidential balances, or are wrapped SOL with a balance are never put in a transaction.
- Burning needs a second, explicit checkbox and shows each token's value first.
- Every page has a Content-Security-Policy: only the site's own scripts run, and network access is limited to the configured RPCs and DexScreener.
- Addresses from third-party APIs are validated as base58 public keys before they become file paths or HTML.

Scores are automated signals, not financial advice.

See [SCALING.md](SCALING.md) for limits and what to change as traffic grows, and [REVENUE.md](REVENUE.md) for how the fee works and what to expect.
