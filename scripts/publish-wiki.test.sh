#!/usr/bin/env bash
set -euo pipefail

repo_root=$(git rev-parse --show-toplevel)
cd "$repo_root"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

export GIT_AUTHOR_NAME="net3d-test"
export GIT_AUTHOR_EMAIL="test@example.invalid"
export GIT_COMMITTER_NAME="net3d-test"
export GIT_COMMITTER_EMAIL="test@example.invalid"

bare="$tmp/wiki.git"
git init --bare --quiet "$bare"

# 1. Dry run (without --push) prints "dry run" and leaves the bare repo without a commit
dry_out=$(WIKI_URL="$bare" WIKI_REF=HEAD scripts/publish-wiki.sh)
printf '%s\n' "$dry_out" | grep -q 'dry run' || {
  echo "expected 'dry run' in output: $dry_out" >&2
  exit 1
}
if git --git-dir="$bare" rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "expected bare wiki repository to remain without commits after dry run" >&2
  exit 1
fi

# 2. After --push, a fresh clone holds Home.md, _Sidebar.md and all docs/wiki/*.md files
WIKI_URL="$bare" WIKI_REF=HEAD scripts/publish-wiki.sh --push >/dev/null
check1="$tmp/check1"
git clone --quiet "$bare" "$check1"

[ -f "$check1/Home.md" ] || { echo "missing Home.md in wiki clone" >&2; exit 1; }
[ -f "$check1/_Sidebar.md" ] || { echo "missing _Sidebar.md in wiki clone" >&2; exit 1; }

expected_count=$(git ls-tree --name-only HEAD docs/wiki/ | wc -l | tr -d ' ')
actual_count=$(find "$check1" -maxdepth 1 -type f -name '*.md' | wc -l | tr -d ' ')
if [ "$actual_count" -ne "$expected_count" ]; then
  echo "expected $expected_count *.md files in wiki clone, got $actual_count" >&2
  exit 1
fi

# 3. Sibling .md links are rewritten to wiki form and Home.md contains ](Getting-Started)
if grep -E '\]\([A-Za-z0-9_-]+\.md(#[^)]*)?\)' "$check1"/*.md; then
  echo "found unrewritten sibling .md link in wiki clone" >&2
  exit 1
fi
grep -qF '](Getting-Started)' "$check1/Home.md" || {
  echo "expected Home.md to contain ](Getting-Started)" >&2
  exit 1
}

# 4. A file Old-Page.md committed to the wiki beforehand is gone after --push
printf 'stale page\n' > "$check1/Old-Page.md"
git -C "$check1" add Old-Page.md
git -C "$check1" commit --quiet -m "add old page"
git -C "$check1" push --quiet origin HEAD

WIKI_URL="$bare" WIKI_REF=HEAD scripts/publish-wiki.sh --push >/dev/null
check2="$tmp/check2"
git clone --quiet "$bare" "$check2"
if [ -e "$check2/Old-Page.md" ]; then
  echo "expected Old-Page.md to be removed after --push" >&2
  exit 1
fi

# 5. A second --push prints "nothing to publish" and exits 0
second_out=$(WIKI_URL="$bare" WIKI_REF=HEAD scripts/publish-wiki.sh --push)
printf '%s\n' "$second_out" | grep -q 'nothing to publish' || {
  echo "expected 'nothing to publish' on second push, got: $second_out" >&2
  exit 1
}

# 6. Default reference is origin/main
grep -q 'WIKI_REF:-origin/main' scripts/publish-wiki.sh || {
  echo "expected WIKI_REF:-origin/main in scripts/publish-wiki.sh" >&2
  exit 1
}

# 7. Invoking from outside the repo or from another git repo still reads this repo
head_sha=$(git rev-parse --short HEAD)
outside_out=$(cd "$tmp" && WIKI_URL="$bare" WIKI_REF=HEAD "$repo_root/scripts/publish-wiki.sh")
printf '%s\n' "$outside_out" | head -n 1 | grep -qF "source: HEAD @ $head_sha" || {
  echo "expected script run from outside repo to use $head_sha, got: $outside_out" >&2
  exit 1
}

other_repo="$tmp/other-repo"
mkdir -p "$other_repo/docs/wiki"
git -C "$other_repo" init --quiet
printf 'wrong repo\n' > "$other_repo/docs/wiki/Home.md"
git -C "$other_repo" add docs/wiki/Home.md
git -C "$other_repo" commit --quiet -m "other repo commit"
other_out=$(cd "$other_repo" && WIKI_URL="$bare" WIKI_REF=HEAD "$repo_root/scripts/publish-wiki.sh")
printf '%s\n' "$other_out" | head -n 1 | grep -qF "source: HEAD @ $head_sha" || {
  echo "expected script run from another repo to use $head_sha, got: $other_out" >&2
  exit 1
}

echo "publish-wiki ok"
