#!/usr/bin/env bash
# One-time setup: creates the GitHub repo (if missing), pushes, sets the
# variables and secret, switches Pages to GitHub Actions and starts the
# first deploy. Safe to run again.
#
#   FEE_WALLET_ADDRESS=<public address> ./setup.sh
#
# Optional: REPO_NAME (default solana-token-guard), FEE_BPS (default 1500).
# The script asks for the two Helius URLs; they never go on the command line.
# Only ever a PUBLIC address for the fee wallet. Never a private key.
set -euo pipefail

REPO_NAME="${REPO_NAME:-solana-token-guard}"
FEE_BPS="${FEE_BPS:-1500}"

command -v gh >/dev/null || { echo "Install the GitHub CLI: https://cli.github.com"; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Run 'gh auth login' first."; exit 1; }

OWNER=$(gh api user --jq .login)
REPO="$OWNER/$REPO_NAME"
SITE_URL="https://$(echo "$OWNER" | tr '[:upper:]' '[:lower:]').github.io/$REPO_NAME"
echo "Repo: $REPO"
echo "Site: $SITE_URL"

if [ -z "${FEE_WALLET_ADDRESS:-}" ]; then
  read -rp "Fee wallet PUBLIC address (leave empty for no fee): " FEE_WALLET_ADDRESS
fi
if [ -n "$FEE_WALLET_ADDRESS" ] && ! node -e 'process.exit(require("./docs/assets/js/core.js").isValidAddress(process.argv[1])?0:1)' "$FEE_WALLET_ADDRESS"; then
  echo "That is not a Solana public address."; exit 1
fi

echo "== Repo =="
[ -d .git ] || git init -q -b main
if ! gh repo view "$REPO" >/dev/null 2>&1; then
  gh repo create "$REPO" --public --source=. --remote=origin --description "Free Solana token checker and wallet rent reclaimer"
fi
git remote get-url origin >/dev/null 2>&1 || git remote add origin "https://github.com/$REPO.git"

echo "== Pages (source: GitHub Actions) =="
gh api -X POST "repos/$REPO/pages" -f build_type=workflow >/dev/null 2>&1 \
  || gh api -X PUT "repos/$REPO/pages" -f build_type=workflow >/dev/null

echo "== Variables =="
gh variable set SITE_URL --repo "$REPO" --body "$SITE_URL"
gh variable set FEE_BPS --repo "$REPO" --body "$FEE_BPS"
[ -n "$FEE_WALLET_ADDRESS" ] && gh variable set FEE_WALLET_ADDRESS --repo "$REPO" --body "$FEE_WALLET_ADDRESS"

read -rp "Browser RPC URL, domain-locked Helius key (Enter to skip): " PUBLIC_RPC_URL
[ -n "$PUBLIC_RPC_URL" ] && gh variable set PUBLIC_RPC_URL --repo "$REPO" --body "$PUBLIC_RPC_URL"

echo "== Secret =="
read -rsp "Scanner RPC URL, private Helius key (Enter to skip): " SOLANA_RPC_URL; echo
[ -n "$SOLANA_RPC_URL" ] && printf '%s' "$SOLANA_RPC_URL" | gh secret set SOLANA_RPC_URL --repo "$REPO"

echo "== Push and deploy =="
git push -u origin main
gh workflow run scan.yml --repo "$REPO" >/dev/null 2>&1 || true
echo "Done. Watch it: gh run watch --repo $REPO"
echo "Then open $SITE_URL/dashboard.html"
