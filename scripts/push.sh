#!/usr/bin/env bash
# Pushes main to the Actions mirror (Neooo-01) and the canonical repo
# (The-Neo-Programmer). gh serves only its active account's token to git,
# so it switches accounts for each push and leaves the main account active.
set -euo pipefail
BRANCH="${1:-main}"
gh auth switch -u Neooo-01 >/dev/null
git push https://Neooo-01@github.com/Neooo-01/solana-token-guard.git "$BRANCH"
gh auth switch -u The-Neo-Programmer >/dev/null
git push origin "$BRANCH"
