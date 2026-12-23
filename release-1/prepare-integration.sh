#!/bin/sh
# Local preparation and remote read only. No commit, push or Preview.
set -eu
candidate=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
base=bd9c0e05d5e8263d379d7ebdac75531d8fe0f7ce
checkout=/Users/gaetleo/funmarket-releases/referral-r1-production-checkout
test ! -e "$checkout"
(cd "$candidate" && shasum -a 256 -c SHA256SUMS)
git clone --no-local --no-checkout -- /Users/gaetleo/pumpmarket.fun "$checkout"
git -C "$checkout" remote set-url origin https://github.com/ganette57/pumpmarket.fun.git
git -C "$checkout" fetch --no-tags origin main
test "$(git -C "$checkout" rev-parse FETCH_HEAD)" = "$base"
git -C "$checkout" switch -c codex/referral-r1-20261211 "$base"
git -C "$checkout" apply --check --index "$candidate/release-1/referral-r1.patch"
git -C "$checkout" apply --index "$candidate/release-1/referral-r1.patch"
git -C "$checkout" diff --cached --check
git -C "$checkout" diff --cached --no-renames --binary --full-index --no-ext-diff --no-textconv > "$checkout/.git/verified-r1.patch"
cmp "$checkout/.git/verified-r1.patch" "$candidate/release-1/referral-r1.patch"
printf '%s\n' 'READY LOCAL ONLY: no commit, push, Preview or deployment.'
