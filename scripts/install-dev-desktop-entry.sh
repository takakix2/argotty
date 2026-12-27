#!/usr/bin/env bash
# Gives the dev window Argotty's icon and name (Linux only; the product is not affected).
#
# `bundle.icon` only applies to built packages. `bun tauri dev` runs a bare `target/debug/tauri-app`, and
# Linux takes a window's icon from the `.desktop` file matching its app_id. The dev window is native
# Wayland with the app_id `tauri-app` (cargo's binary name), so the file has to be `tauri-app.desktop`;
# `StartupWMClass` covers X11 / XWayland.
#
# The entry is not a launcher (`Exec=/bin/false`, `NoDisplay=true`): the dev window needs vite, so it
# only supplies the picture and name. The shipped name and icon can only be checked on a built package.
#
# Usage:  bash scripts/install-dev-desktop-entry.sh [--uninstall]
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
SRC="$REPO/src-tauri/icons"
THEME="${XDG_DATA_HOME:-$HOME/.local/share}/icons/hicolor"
APPS="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
ICON_NAME="argotty-dev"
ENTRY="$APPS/tauri-app.desktop"

if [[ "${1:-}" == "--uninstall" ]]; then
  rm -f "$ENTRY"
  find "$THEME" -name "$ICON_NAME.png" -delete 2>/dev/null || true
  update-desktop-database "$APPS" 2>/dev/null || true
  gtk-update-icon-cache -f -t "$THEME" >/dev/null 2>&1 || true
  echo "✅ removed ($ENTRY and $ICON_NAME.png)"
  exit 0
fi

# Do not skip silently: "installed" and "could not install" are different facts.
[[ -d "$SRC" ]] || { echo "🔴 $SRC is missing (run this inside the repository)" >&2; exit 1; }

# Source -> icon theme. The theme holds several sizes because dock, overview and alt-tab each ask for a
# different one (an absolute `Icon=` path also shows, but a single image gets squashed by scaling).
install -Dm644 "$SRC/32x32.png"      "$THEME/32x32/apps/$ICON_NAME.png"
install -Dm644 "$SRC/64x64.png"      "$THEME/64x64/apps/$ICON_NAME.png"
install -Dm644 "$SRC/128x128.png"    "$THEME/128x128/apps/$ICON_NAME.png"
install -Dm644 "$SRC/128x128@2x.png" "$THEME/256x256/apps/$ICON_NAME.png"
install -Dm644 "$SRC/icon.png"       "$THEME/512x512/apps/$ICON_NAME.png"

mkdir -p "$APPS"
cat > "$ENTRY" <<EOF
[Desktop Entry]
Type=Application
Name=Argotty (dev)
Comment=Only gives the dev build's window an icon and a name (installed by scripts/install-dev-desktop-entry.sh)
Icon=$ICON_NAME
Exec=/bin/false
NoDisplay=true
Terminal=false
StartupWMClass=tauri-app
Categories=System;TerminalEmulator;
EOF

update-desktop-database "$APPS" 2>/dev/null || true
gtk-update-icon-cache -f -t "$THEME" >/dev/null 2>&1 || true

echo "✅ installed"
echo "   $ENTRY"
echo "   $THEME/{32x32,64x64,128x128,256x256,512x512}/apps/$ICON_NAME.png"
echo
echo "To check: start dev and look at the icon in the dock / overview."
echo "  A file being there does not show the icon appeared: compare the same area before and after."
echo "  (GNOME applies it to running apps at once; no restart needed.)"
