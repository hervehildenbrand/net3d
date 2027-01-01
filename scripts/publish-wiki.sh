#!/usr/bin/env bash
set -euo pipefail

push=0
case "${1:-}" in
  "") ;;
  --push) push=1 ;;
  *)
    echo "usage: $0 [--push]" >&2
    exit 2
    ;;
esac
if [ $# -gt 1 ]; then
  echo "usage: $0 [--push]" >&2
  exit 2
fi

script_dir=$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(git -C "$script_dir" rev-parse --show-toplevel)

if [ -n "${WIKI_URL:-}" ]; then
  wiki_url=$WIKI_URL
else
  origin_url=$(git -C "$repo_root" remote get-url origin)
  wiki_url="${origin_url%.git}.wiki.git"
fi

if [ -z "${WIKI_REF:-}" ]; then
  git -C "$repo_root" fetch --quiet origin main
fi
ref=${WIKI_REF:-origin/main}
sha=$(git -C "$repo_root" rev-parse --short "$ref")
echo "source: $ref @ $sha"

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

stage="$tmp/stage"
clone="$tmp/wiki"
mkdir -p "$stage"

git -C "$repo_root" archive "$ref" docs/wiki | tar -x -C "$stage"
git clone --quiet "$wiki_url" "$clone"

find "$clone" -maxdepth 1 -type f -name '*.md' -delete

# shortcut: the link rewrite also runs inside code blocks; no page has such a link in one today
for src in "$stage"/docs/wiki/*.md; do
  [ -f "$src" ] || continue
  sed -E 's/\]\(([A-Za-z0-9_-]+)\.md(#[^)]*)?\)/](\1\2)/g' "$src" > "$clone/$(basename "$src")"
done

if [ "$push" -eq 0 ]; then
  git -C "$clone" status --short
  echo "dry run: add --push to publish"
  exit 0
fi

git -C "$clone" add -A
if [ -z "$(git -C "$clone" status --porcelain)" ]; then
  echo "nothing to publish"
  exit 0
fi

git -C "$clone" commit --quiet -m "docs: sync wiki from $sha"
git -C "$clone" push --quiet origin HEAD
