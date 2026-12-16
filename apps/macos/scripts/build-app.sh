#!/bin/zsh
# Build Nefarith.app from the Swift package and sign it with your Apple Development
# identity, so macOS remembers permission grants across rebuilds.
#
#   apps/macos/scripts/build-app.sh            # release build into apps/macos/build/
#   apps/macos/scripts/build-app.sh --debug    # debug build
#   NEF_SIGN_IDENTITY=<sha1> ...               # pick one of several identities
#
# Output: apps/macos/build/Nefarith.app (gitignored).
set -euo pipefail
HERE="${0:A:h}"
PKG="${HERE:h}"
REPO="${PKG:h:h}"
CONFIG=release
[[ "${1:-}" == "--debug" ]] && CONFIG=debug

# The stage page the hub serves (dist/web): rebuilt every time, so the app never shows a stale page.
(cd "$REPO" && npm run -s build)

cd "$PKG"
swift build -c "$CONFIG" --product Nefarith
BIN="$(swift build -c "$CONFIG" --show-bin-path)/Nefarith"

APP="$PKG/build/Nefarith.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN" "$APP/Contents/MacOS/Nefarith"
# The app ships without its symbol and debug tables (12.6 MB -> 5.3 MB); a dSYM beside it keeps crash
# reports and `sample` readable.
if [[ "$CONFIG" == release ]]; then
  rm -rf "$PKG/build/Nefarith.app.dSYM"
  dsymutil "$BIN" -o "$PKG/build/Nefarith.app.dSYM" 2>/dev/null || echo "No dSYM made; crash reports will show addresses."
  strip -Sx "$APP/Contents/MacOS/Nefarith"
fi
cp "$PKG/Support/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cp "$PKG/Support/AppIcon-Light-1024.png" "$APP/Contents/Resources/AppIcon-Light.png"
# Connector logos (see Support/ConnectorLogos/SOURCES.md); the notes file stays out of the app.
cp -R "$PKG/Support/ConnectorLogos" "$APP/Contents/Resources/ConnectorLogos"
rm -f "$APP/Contents/Resources/ConnectorLogos/SOURCES.md"

VERSION="$(/usr/bin/sed -n 's/.*"version": "\(.*\)".*/\1/p' "$REPO/package.json" | head -1)"
BUILD="$(git -C "$REPO" rev-list --count HEAD 2>/dev/null || echo 1)"
/usr/bin/sed -e "s|__VERSION__|$VERSION|" -e "s|__BUILD__|$BUILD|" \
  "$PKG/Support/Info.plist" > "$APP/Contents/Info.plist"

# Signing: a stable identity keeps TCC grants (microphone, screen recording) across builds.
# Ad-hoc signing works too, but macOS asks again after every rebuild.
IDENTITY="${NEF_SIGN_IDENTITY:-}"
if [[ -z "$IDENTITY" ]]; then
  IDENTITY="$(security find-identity -p codesigning -v | awk '/Apple Development/ {print $2; exit}')"
fi
# Hardened runtime, with only the resource entitlements the app uses (Support/Nefarith.entitlements).
ENTITLEMENTS="$PKG/Support/Nefarith.entitlements"
if [[ -n "$IDENTITY" ]]; then
  codesign --force --sign "$IDENTITY" --identifier com.nefarith.mac --timestamp=none --options runtime --entitlements "$ENTITLEMENTS" "$APP"
  echo "Signed with $(security find-identity -p codesigning -v | awk -v id="$IDENTITY" '$2==id {$1="";$2=""; print}' | xargs)"
else
  codesign --force --sign - --identifier com.nefarith.mac --options runtime --entitlements "$ENTITLEMENTS" "$APP"
  echo "Signed ad hoc (no Apple Development identity found); permissions reset on each rebuild."
fi
echo "Built $APP"
