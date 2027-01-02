#!/usr/bin/env bash
# Builds this repository's interface for one official T3 Code version and packs it for
# ember/interface_update.py: the built files, with the Ember helper and the updater inside.
#
#   ember/build-interface.sh [version]
#
# Without a version it builds for the newest official Nightly this branch contains. For another
# version it takes that version's official code and puts this branch's own changes on top; when
# they do not fit, it fails and packs nothing.
#
# A hook named in ember/off.json is left out: that official file is built as official T3 has it,
# and build.json names the feature that is off, which the interface then says. See REPAIR.md.
#
# The result is in .t3/interface-build/out: t3-interface.tar.gz, its .sha256, and build.json.
set -euo pipefail

UPSTREAM=${T3_UPSTREAM:-https://github.com/pingdotgg/t3code.git}
INSTALL_FILTERS=(--filter=@t3tools/web... --filter=@t3tools/scripts...)
root=$(git rev-parse --show-toplevel)
cd "$root"
fail() {
  echo "::error::$*"
  exit 1
}

# The sync job brings each official Nightly in as one merge named after it, whose second parent
# is the official commit. History is fetched shallow here, so look further back until it shows.
sync=""
for _ in 1 2 3 4 5 6; do
  sync=$(git log --first-parent --grep='^Update to official T3 v' -1 --format=%H 2>/dev/null || true)
  if [ -n "$sync" ] && git rev-parse -q --verify "$sync^2" >/dev/null; then break; fi
  sync=""
  git fetch -q --deepen=200 origin 2>/dev/null || break
done
[ -n "$sync" ] || fail "This branch does not say which official T3 Code version it contains."
contained=$(git log -1 --format=%s "$sync" | sed 's/^Update to official T3 v//')
official=$(git rev-parse "$sync^2")
version=${1:-}
version=${version:-$contained}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || fail "\"$version\" is not a T3 Code version."
commit=$(git rev-parse HEAD)
work=$root/.t3/interface-build
rm -rf "$work/out" "$work/t3-interface"
mkdir -p "$work/out" "$work/t3-interface/ember"
# The hooks left out of this build, as JSON and as one path a line.
off=$(python3 "$root/ember/hooks.py" off)
off_files=$(python3 -c 'import json,sys; print("\n".join(e["file"] for e in json.loads(sys.argv[1])))' "$off")

source=$root
if [ "$version" != "$contained" ]; then
  echo "Building for $version: its official code with this branch's changes since $contained on top."
  git fetch -q --no-tags --depth 1 "$UPSTREAM" "refs/tags/v$version:refs/tags/v$version" ||
    fail "There is no official T3 Code $version."
  source=$work/source
  git worktree remove --force "$source" 2>/dev/null || true
  rm -rf "$source"
  git worktree prune
  git worktree add -q --detach --no-checkout "$source" "v$version"
  # The vendored reference repositories are not needed to build.
  mkdir -p "$(git -C "$source" rev-parse --git-dir)/info"
  printf '/*\n!/.repos/\n' >"$(git -C "$source" rev-parse --git-dir)/info/sparse-checkout"
  git -C "$source" -c core.sparseCheckout=true checkout -q "v$version"
  # A hook that is switched off is not put on top: its file stays as official T3 has it.
  excluded=()
  while IFS= read -r file; do [ -z "$file" ] || excluded+=(":(exclude)$file"); done <<<"$off_files"
  # Nightly 7137 added cancellation during speech preparation. Its merged
  # controller cannot be applied backwards to 7098. For this pairing alone,
  # retain the two files shipped on 7098 immediately before the 7137 merge.
  if [ "$version" = 0.1.19-nightly.20261231.7098 ] && [ "$contained" = 0.1.19-nightly.20270101.7137 ]; then
    for file in packages/client-runtime/src/readAloud{,.test}.ts; do
      if grep -Fxq "$file" <<<"$off_files"; then continue; fi
      git diff --quiet "$sync" "$commit" -- "$file" ||
        fail "Read Aloud changed again. Check its 7098 compatibility before building."
      excluded+=(":(exclude)$file")
      git -C "$source" checkout -q "$sync^1" -- "$file"
    done
  fi
  git diff --binary "$official" "$commit" -- . ${excluded[@]+"${excluded[@]}"} | git -C "$source" apply --3way --index ||
    fail "This branch's changes do not fit official T3 Code $version: an official change collides with one of ours."
else
  echo "Building for $version, the newest official Nightly this branch contains."
  if [ -n "$off_files" ]; then
    # Built apart from the checkout, which keeps the hook's lines.
    source=$work/source
    git worktree remove --force "$source" 2>/dev/null || true
    rm -rf "$source"
    git worktree prune
    git worktree add -q --detach --no-checkout "$source" "$commit"
    mkdir -p "$(git -C "$source" rev-parse --git-dir)/info"
    printf '/*\n!/.repos/\n' >"$(git -C "$source" rev-parse --git-dir)/info/sparse-checkout"
    git -C "$source" -c core.sparseCheckout=true checkout -q "$commit"
    while IFS= read -r file; do git -C "$source" checkout -q "$official" -- "$file"; done <<<"$off_files"
  fi
fi
[ -z "$off_files" ] || echo "Left out of this build: $off_files"

cd "$source"
# On GitHub the repository's setup step provides vp, which brings its own pnpm.
if [ -n "${CI:-}" ]; then vp install "${INSTALL_FILTERS[@]}"; else pnpm install --frozen-lockfile "${INSTALL_FILTERS[@]}"; fi
(cd apps/web && APP_VERSION=$version T3CODE_WEB_SOURCEMAP=false MIMALLOC_ALLOW_THP=0 "$source/node_modules/.bin/vp" build)
[ -f apps/web/dist/index.html ] || fail "The build made no interface."

# A build that does not start is not handed out: the updater would put it in place.
if [ "${T3_SKIP_BOOT_CHECK:-}" != 1 ]; then
  if [ -n "${CI:-}" ]; then node apps/web/node_modules/playwright/cli.js install --with-deps chromium; fi
  node apps/web/scripts/verify-built-boot.ts || fail "The built interface does not start."
fi

cp -R apps/web/dist/. "$work/t3-interface/"
# The helper and the updater travel inside the interface folder: this branch's own, whatever
# version is built, so one move of the folder changes all three together.
install -m 755 "$root/ember/gpu_sampler.py" "$root/ember/ember_helper.py" "$root/ember/interface_update.py" "$work/t3-interface/ember/"
install -m 755 "$root/ember/chat_trash.py" "$work/t3-interface/ember/"
# The guides travel with them, so an agent on the Mac can read them before it has the repository.
install -m 644 "$root/ember/README.md" "$root/ember/REPAIR.md" "$work/t3-interface/ember/"
printf '{"version":"%s","commit":"%s","built":"%s","off":%s}\n' "$version" "$commit" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$off" \
  >"$work/t3-interface/build.json"
cp "$work/t3-interface/build.json" "$work/out/build.json"
COPYFILE_DISABLE=1 tar -C "$work" -czf "$work/out/t3-interface.tar.gz" t3-interface
(
  cd "$work/out"
  if command -v sha256sum >/dev/null 2>&1; then sha256sum t3-interface.tar.gz; else shasum -a 256 t3-interface.tar.gz; fi \
    >t3-interface.tar.gz.sha256
)
if [ "$source" != "$root" ]; then git -C "$root" worktree remove --force "$source" 2>/dev/null || true; fi
if [ -n "${GITHUB_OUTPUT:-}" ]; then echo "version=$version" >>"$GITHUB_OUTPUT"; fi
echo "Built the interface for T3 Code $version from $commit:"
ls -l "$work/out"
