# Revenue

## How the money comes in

Only wallet cleanup charges anything. The checker, token pages and badge are free, because they are what bring people in.

Every token account a wallet has ever held keeps about **0.00204 SOL** of rent locked, even after the tokens are gone. Cleanup closes those accounts and the rent goes back to the user. Each transaction has one extra instruction, a plain System transfer of **15% of that transaction's reclaimed rent** to `FEE_WALLET_ADDRESS`. The wallet shows it before the user signs, and the receipt on the page shows it before they click.

| Empty accounts | Rent returned | Fee (15%) | User keeps |
|---|---|---|---|
| 10 | 0.0204 SOL | 0.0031 SOL | 0.0173 SOL |
| 50 | 0.1020 SOL | 0.0153 SOL | 0.0867 SOL |
| 200 | 0.4079 SOL | 0.0612 SOL | 0.3467 SOL |

A percentage is fairer than the old flat 0.002 SOL fee, which took almost all of a one-account cleanup. Active memecoin traders often have 50 to 300 empty accounts. They are the users worth reaching.

Change the rate with the `FEE_BPS` variable (1500 = 15%). Rent-reclaim tools commonly charge 0% to 20%.

## Collecting it safely

- No private key is needed anywhere. The fee wallet is a public address and is visible in the site's code, which is fine: nobody can move funds without the key.
- Treat it as a receiving wallet. Sweep it now and then to a wallet that isn't published anywhere, ideally a hardware wallet.
- India: each sale or conversion of crypto is taxed at a flat 30% with no loss offset, and 1% TDS applies above the threshold. Log the date and INR value of every sweep as it happens.
- Check whether FIU-IND registration applies to you before volume becomes meaningful.

## What to expect

Traffic comes from search (one page per token, a sitemap, structured data) and from the badge. Both are slow to start. Here is a rough first two months with no paid promotion, assuming about 1 in 40 visitors connects a wallet and the average cleanup returns 0.05 SOL:

| Month | Visitors | Cleanups | Fees |
|---|---|---|---|
| 1 | 300 to 1,500 | 5 to 40 | 0.04 to 0.3 SOL |
| 2 | 1,500 to 8,000 | 40 to 200 | 0.3 to 1.5 SOL |

These are guesses, not data. Read `/dashboard.html` after the first month and replace them.

## What moves the number

1. **Submit the sitemap** in Google Search Console on day one. Indexing delay is the biggest drag early on.
2. **Seed popular tokens** in `data/seed.json`. A page for a token people already search for starts earning on day one.
3. **Post the wallet cleaner where traders already are**, with one honest line: "see how much SOL is stuck in your empty token accounts." It shows a number before asking anything, and that number is what gets shared.
4. **Offer the badge to new token teams.** A good score is something they want to show, and every badge links back.
5. **Keep the checker free and frictionless.** No sign-up, ever. Trust is what gets people to the cleanup.
