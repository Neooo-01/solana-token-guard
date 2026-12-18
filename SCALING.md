# Scaling

Token Guard is a static site. Visitors' browsers do the live work (one check is 2 RPC calls and 1 DexScreener call), and a scheduled job rebuilds the pages. Scaling it means watching four quotas and knowing which one runs out first.

## What each piece costs today

| Piece | Free limit | Use at the defaults | Runs out at about |
|---|---|---|---|
| GitHub Actions | Unlimited minutes for a public repo | 48 runs a day, about 1 minute each | Never, for a public repo |
| GitHub Pages | 1 GB site, 100 GB a month of traffic (soft limit) | about 10 MB site (600 tokens) | ~400k page views a month |
| Helius free plan (check current terms) | about 1M credits a month, 10 requests a second | Scanner: ~130 calls a run, ~190k a month | ~350k token checks or ~100k wallet cleanups a month from browsers |
| DexScreener | 300 requests a minute per IP | Scanner: ~120 a run, paced at ~4 a second | Per visitor, so it scales with users for free |

The browser key's limit is the first one you'll hit. It is shared by every visitor, so 10 requests a second is about 5 checks a second at peak.

## Where the time goes in a scan

- `getMultipleAccounts` reads 100 mints per call, so mint data is cheap.
- `getTokenLargestAccounts` is one call per token, and the public RPC rate-limits it hard. After 4 failures in a row the scanner stops asking for holders for the rest of that run (the circuit breaker) and marks those tokens as partial instead of scoring them wrong.
- DexScreener `token-pairs` is one call per token and returns up to 30 pools. The batch `tokens` endpoint returns only one pool per token, which undercounts liquidity, so it is used only for wallet prices.
- A full run of 120 tokens takes 30–60 seconds with a keyed RPC.

## Turning it up, in order

1. **More tokens.** Raise `MAX_TRACKED` (say 3000) and `SCAN_BUDGET` (say 300). Each tracked token adds about 17 KB to the site, so 3000 tokens is about 50 MB. A run of 300 takes about 2 minutes, which still fits the 30-minute schedule.
2. **More visitors.** Move the browser key to a paid Helius plan or add a second provider. `fallbackRpcUrl` in `config.js` already retries PublicNode for reads. Wallet cleanup needs a keyed RPC, because PublicNode blocks `getTokenAccountsByOwner`.
3. **Past ~5000 tokens or ~100 GB a month.** Move hosting to Cloudflare Pages (unlimited bandwidth on the free plan). The output is plain files in `_site`, so only the deploy step changes: swap the two Pages actions for `wrangler pages deploy _site`.
4. **Past ~20k tokens.** One HTML file per token gets slow to upload. Write `data/token/*.json` only, and render token pages at the edge with a Cloudflare Worker that reads the JSON. The scanner and `core.js` stay as they are.

## Things that break first, and the fix

| Symptom | Cause | Fix |
|---|---|---|
| Every token shows "Holder data unavailable" | Scanner RPC is rate-limited or not set | Set the `SOLANA_RPC_URL` secret to a keyed endpoint |
| Wallet section says "switched off" | `PUBLIC_RPC_URL` not set | Set the variable to the domain-locked key |
| Checks fail with "Couldn't reach Solana" at busy times | Browser key over its rate limit | Paid plan, or a second keyed RPC as fallback |
| Site stops updating after two months | Scheduled workflow turned off by GitHub | `keepalive.yml` re-enables it weekly; check it is green |
| Deploy says "Pages is not enabled" | Pages source is not "GitHub Actions" | `gh api -X PUT repos/<owner>/<repo>/pages -f build_type=workflow` |
| A run takes over 20 minutes | `SCAN_BUDGET` too high for the RPC | Lower the budget; the stalest tokens are picked first, so all of them still rotate |

## What not to change

- Don't move the fee into a program or an approval. A plain transfer the wallet shows is the reason the cleanup is trustworthy.
- Don't commit scan output to the repo. The site is the database, and commits every 30 minutes would bloat the history.
- Don't put the scanner key in a variable. Variables are written into `config.js`; secrets are not, and a unit test checks that nothing secret leaks into the site.
