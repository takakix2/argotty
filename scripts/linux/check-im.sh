#!/usr/bin/env bash
# Check that the built AppImage contents (AppDir) include the input method modules for Japanese and other
# languages.
#
# The AppImage launch hook points GTK_IM_MODULE_FILE at the bundled list, so the host's modules are not used.
# If a module is missing inside, GTK silently falls back to another input method and starts: the build and the
# launch succeed, only switching input does not work.
# GTK needs three things to load one: the module, its line in immodules.cache, and the link in usr/lib.
set -euo pipefail

appdir=${1:?usage: check-im.sh <AppDir>}
gtk="$appdir/usr/lib/gtk-3.0/3.0.0"
# A missing list itself means "looking in the wrong place", not "the module is missing".
[ -f "$gtk/immodules.cache" ] || { echo "check-im: no immodules.cache under $gtk (wrong directory, or the layout changed)" >&2; exit 2; }

missing=0
need() { # <description> <test arguments...>
  local what=$1
  shift
  test "$@" || { echo "check-im: missing $what" >&2; missing=1; }
}
for m in fcitx5 ibus; do
  need "immodules/im-$m.so" -f "$gtk/immodules/im-$m.so"
  need "usr/lib/im-$m.so (the link GTK opens)" -e "$appdir/usr/lib/im-$m.so"
  grep -qF "im-$m.so\"" "$gtk/immodules.cache" || { echo "check-im: immodules.cache does not list im-$m.so" >&2; missing=1; }
done
need "usr/lib/libFcitx5GClient.so.2" -e "$appdir/usr/lib/libFcitx5GClient.so.2"
need "usr/lib/libibus-1.0.so.5" -e "$appdir/usr/lib/libibus-1.0.so.5"

[ "$missing" = 0 ] || exit 1
echo "check-im: ok (fcitx5, ibus)"
