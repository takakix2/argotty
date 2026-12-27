#!/usr/bin/env bash
# Builds the Linux release (AppImage by default) in an Ubuntu 22.04 container.
#
#   scripts/linux/build.sh            # build → dist-linux/ (AppImage and .sig)
#   scripts/linux/build.sh --shell    # enter the container
#
# For local testing:
#   ARGOTTY_BUNDLES=appimage,deb   bundle types (a .deb cannot update itself)
#   ARGOTTY_UNSIGNED=1             build without the update signing key (no .sig / .tar.gz)
#
# The container sees a copy of the working tree without node_modules / target / dist / .git, so that
# files built on the host's OS version are not mixed in; uncommitted changes are included. The cargo
# registry and target directory are kept in named volumes.
set -euo pipefail

repo=$(cd "$(dirname "$0")/../.." && pwd)
image=argotty-linux-builder
tree=${ARGOTTY_LINUX_TREE:-/tmp/argotty-linux-tree}
out="$repo/dist-linux"
bundles=${ARGOTTY_BUNDLES:-appimage}
unsigned=${ARGOTTY_UNSIGNED:-}

# Stop if the Rust version baked into the container differs from the one the repo pins (rustup would download
# it every time).
pinned=$(sed -n 's/^channel *= *"\(.*\)"/\1/p' "$repo/rust-toolchain.toml")
baked=$(sed -n 's/^ARG RUST_TOOLCHAIN=//p' "$repo/scripts/linux/Dockerfile")
if [ "$pinned" != "$baked" ]; then
  echo "rust-toolchain.toml pins $pinned but the Dockerfile bakes $baked: change ARG RUST_TOOLCHAIN" >&2
  exit 1
fi

# Updater signing key: without it the updater artifacts cannot be signed and tauri build stops.
key=${TAURI_SIGNING_PRIVATE_KEY:-$HOME/.tauri/argotty.key}
if [ "${1:-}" != "--shell" ] && [ -z "$unsigned" ] && [ ! -f "$key" ]; then
  echo "no signing key at $key (set ARGOTTY_UNSIGNED=1 to build without signing)" >&2
  exit 1
fi
if [ -z "$unsigned" ] && [ "${1:-}" != "--shell" ] && [ -n "$(git -C "$repo" status --porcelain)" ]; then
  echo "⚠️ the working tree is not clean: this build is not what main says (fine for a try, not to ship)" >&2
fi

docker build -q -t "$image" "$repo/scripts/linux" >/dev/null

mkdir -p "$tree"
rsync -a --delete --copy-unsafe-links \
  --exclude node_modules --exclude /src-tauri/target --exclude /dist --exclude /.git --exclude /dist-linux \
  --exclude /.handoff \
  "$repo/" "$tree/"

keymount=()
keyenv=()
config=()
if [ -n "$unsigned" ]; then
  config=(-e 'ARGOTTY_TAURI_CONFIG={"bundle":{"createUpdaterArtifacts":false}}')
elif [ "${1:-}" != "--shell" ]; then
  keymount=(-v "$key:/run/argotty.key:ro")
  keyenv=(-e TAURI_SIGNING_PRIVATE_KEY=/run/argotty.key -e TAURI_SIGNING_PRIVATE_KEY_PASSWORD=)
fi

run() {
  local tty=-i
  [ -t 0 ] && tty=-it
  docker run --rm $tty \
    -v "$tree:/work" \
    -v argotty-linux-cargo:/opt/cargo/registry \
    -v argotty-linux-target:/work/src-tauri/target \
    -v argotty-linux-tauri-cache:/root/.cache/tauri \
    "${keymount[@]}" "${keyenv[@]}" "${config[@]}" \
    -e ARGOTTY_BUNDLES="$bundles" \
    -e APPIMAGE_EXTRACT_AND_RUN=1 \
    "$image" "$@"
}

if [ "${1:-}" = "--shell" ]; then
  run bash
  exit
fi

run bash -lc '
  set -euo pipefail
  bun install --frozen-lockfile
  # The container target persists in a volume, so bundles of the previous version would be picked up by the cp
  # below: remove first
  rm -rf src-tauri/target/release/bundle
  bun run tauri build --bundles "$ARGOTTY_BUNDLES" ${ARGOTTY_TAURI_CONFIG:+--config "$ARGOTTY_TAURI_CONFIG"}
  # The build succeeds even if the input method modules are missing, so check the contents and stop
  case ",$ARGOTTY_BUNDLES," in *,appimage,*) bash scripts/linux/check-im.sh src-tauri/target/release/bundle/appimage/*.AppDir ;; esac
  mkdir -p /work/out && rm -rf /work/out/*
  # Copy only what was built. Stop if a requested bundle type is missing (ls fails)
  for b in ${ARGOTTY_BUNDLES//,/ }; do
    case $b in
      appimage) ls src-tauri/target/release/bundle/appimage/*.AppImage >/dev/null
                cp -a src-tauri/target/release/bundle/appimage/*.AppImage* /work/out/ ;;
      deb)      ls src-tauri/target/release/bundle/deb/*.deb >/dev/null
                cp -a src-tauri/target/release/bundle/deb/*.deb* /work/out/ ;;
      rpm)      ls src-tauri/target/release/bundle/rpm/*.rpm >/dev/null
                cp -a src-tauri/target/release/bundle/rpm/*.rpm* /work/out/ ;;
    esac
  done
  # The container runs as root: give the whole copied tree (node_modules / dist / out) back to the local user,
  # or it cannot be deleted from here
  chown -R '"$(id -u):$(id -g)"' /work
'

mkdir -p "$out"
rm -rf "${out:?}"/*
cp -a "$tree"/out/* "$out"/
echo
echo "== dist-linux/"
ls -la "$out"
