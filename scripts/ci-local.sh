#!/bin/sh
# Local CI, for as long as GitHub Actions is unavailable on this account.
# Runs scripts/check.sh on a clean clone of one pushed commit (never on your
# working tree) and reports the result on GitHub as the commit status
# "ci/local", which a pull request needs before it is merged.
#
#   ./scripts/ci-local.sh            # the commit of the current branch
#   ./scripts/ci-local.sh <ref|sha>  # another pushed branch head of this repository
#
# It runs the commit's own code (npm ci, check.sh) on this machine, so it only
# accepts the head of a branch in this repository: read a contributor's diff
# before pushing it to a branch here. Logs: ~/.cache/obsidian-folder-note-click/ci/<sha>.log.
set -eu

fail() { printf 'ci-local: %s\n' "$1" >&2; exit 1; }
command -v gh >/dev/null || fail "gh is required"
[ $# -le 1 ] || fail "usage: scripts/ci-local.sh [ref]"

root=$(git rev-parse --show-toplevel)
sha=$(git -C "$root" rev-parse "${1:-HEAD}^{commit}")
cd "$root"
repo=$(gh repo view --json nameWithOwner -q .nameWithOwner)
heads=$(gh api "repos/$repo/commits/$sha/branches-where-head" -q length 2>/dev/null) ||
	fail "$sha is not on GitHub yet; push it first"
[ "$heads" -gt 0 ] || fail "$sha is not the head of a branch in $repo; push it to a branch first"

cache="${XDG_CACHE_HOME:-$HOME/.cache}/obsidian-folder-note-click/ci"
mkdir -p "$cache"
cache=$(cd "$cache" && pwd)
dir=$(mktemp -d "$cache/run.XXXXXX")
log="$cache/$sha.log"

status() {
	gh api -X POST "repos/$repo/statuses/$sha" --silent \
		-f state="$1" -f context=ci/local -f description="$2" ||
		printf 'ci-local: could not report "%s" to GitHub\n' "$1" >&2
}
trap 'rm -rf "$dir"' EXIT
trap 'status error "interrupted"; exit 130' INT TERM

status pending "scripts/check.sh on a clean clone (node $(node -v))"
printf 'ci-local: checking %s in a clean clone\n' "$sha"
if {
	git clone -q --no-checkout "$root" "$dir/repo" &&
		git -C "$dir/repo" checkout -q --detach "$sha" &&
		(cd "$dir/repo" && ./scripts/check.sh)
} >"$log" 2>&1; then
	status success "check.sh passed on a clean clone (node $(node -v))"
	printf 'ci-local: passed, reported as ci/local on %s\n' "$sha"
else
	status failure "check.sh failed; see the local log"
	tail -n 30 "$log" >&2
	fail "check failed; full log in $log"
fi
