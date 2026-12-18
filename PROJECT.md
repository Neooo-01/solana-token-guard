# solana-token-guard

> One-file context for this project. Give an AI this file **and** ask it to read the code: this file is the map, the code is the truth.
> Generated 14 Dec 2026 during the Business/ reorganisation; update the Status and Next lines when you finish a session.

**Where:** `Business/products/solana-token-guard`  
**Family plan (how this relates to similar projects):** [`products/PLAN.md`](../../products/PLAN.md)  
**Master index:** [`Business/README.md`](../../README.md)

## What it is

A free Solana token safety checker, automated trending-token discovery, and a non-custodial wallet dust-cleaner — automated with GitHub Actions. No server, no local machine required to run it day to day. *(from `README.md`)*

## Status (18 Dec 2026, v2.0.0)

- Rebuilt: hand-written transaction builder in `docs/assets/js/core.js` (no CDN), scoring v2 with Token-2022 checks, Wallet Standard wallets, 15% fee on reclaimed rent, Pages artifact deploys (no scan commits), CSP on every page.
- Tests: 35 unit, 26 Playwright (desktop + mobile, mock wallet signs a real transaction), 4 live, 2 LiteSVM (run in CI on Linux).
- Docs: `README.md` (setup), `SCALING.md`, `REVENUE.md`.
- Repos: canonical `The-Neo-Programmer/solana-token-guard` (Actions off); Actions + Pages on the mirror `Neooo-01/solana-token-guard`, live at https://neooo-01.github.io/solana-token-guard. `git push actions main` pushes to both.

## Plans and research for this project

- none beyond the family plan

## Environment variables the code reads (names only)

Variables: `SITE_URL`, `FEE_WALLET_ADDRESS`, `FEE_BPS`, `PUBLIC_RPC_URL`, `SCAN_BUDGET`, `MAX_TRACKED`. Secret: `SOLANA_RPC_URL`. Local only: `STATE_FILE`, `OUT_DIR`, `PORT`, `DEVNET_RPC_URL`, `DEVNET_PAYER_SECRET`.

## Files that hold secrets (do not open, print or commit; rotate the keys)

- none found by file name

## Rules for any AI working here

1. Read the code before changing it. Run the tests first and report the real numbers.
2. Every LLM call goes through `_platform/core-kit` once it exists: free providers first; a paid model only for a paying client.
3. Indian clients pay by UPI (link or QR). No Razorpay/Stripe work unless the owner asks.
4. Never commit, print or copy the secret files above.
5. Names: one meaningful English word. No invented or buzzword names.
6. Owner time: 2-3 hours a day until April 2027, full-time after. Prefer the smallest change that ships.
7. After each round of work, update Docket: `python "C:/Users/Anura/Python/My-Projects/docket/docket.py" note . "what changed, test numbers, what's next"`, plus `status .`, `bug .` and `fix .` as they apply (run from this folder).

## Next

- Owner: two Helius keys (browser one locked to `neooo-01.github.io`), fee wallet public address, then `./setup.sh`. Submit the sitemap to Search Console.
- Build order: **#5 of 105, Wave 1 (Dec-Jan)**. Details and the full sequence: `My-Projects/BUILD_ORDER.md`.
