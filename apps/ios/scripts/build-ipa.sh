#!/bin/zsh
# Builds a signed Nefarith.ipa for your iPhone and, with --install, puts it on the phone.
#
#   apps/ios/scripts/build-ipa.sh            # build tmp/ipa/Nefarith.ipa
#   apps/ios/scripts/build-ipa.sh --install  # build, install on the connected iPhone, open it
#
# The Nitro CLI builds for the simulator only, so this archives with xcodebuild directly.
# Development signing (team DFNJK22KYY): the app runs on iPhones registered to the team and
# stops opening when its profile runs out (7 days on a free account); run this again then.
set -euo pipefail

here=${0:A:h}
app=${here:h}
repo=${app:h:h}
out=$repo/tmp/ipa

cd $app
bun install
bun run nitro-ui prepare >/dev/null

rm -rf $out
mkdir -p $out
echo "Archiving (the first run compiles Hermes for the phone: 10–30 minutes)…"
xcodebuild -project ios/NitroUI.xcodeproj -scheme NitroUI -configuration Release \
  -destination generic/platform=iOS -archivePath $out/Nefarith.xcarchive \
  -derivedDataPath .nitro/build-device -allowProvisioningUpdates archive > $out/archive.log 2>&1 \
  || { grep -n "error:" $out/archive.log | head -20; echo "Archive failed; full log: $out/archive.log"; exit 1; }

xcodebuild -exportArchive -archivePath $out/Nefarith.xcarchive -exportPath $out \
  -exportOptionsPlist ios/ExportOptions.plist -allowProvisioningUpdates > $out/export.log 2>&1 \
  || { tail -20 $out/export.log; exit 1; }
mv $out/NitroUI.ipa $out/Nefarith.ipa
echo "Built $out/Nefarith.ipa"

if [[ ${1:-} == --install ]]; then
  device=$(xcrun devicectl list devices 2>/dev/null | awk '/physical/ && /available|connected/ { for (i = 1; i <= NF; i++) if ($i ~ /^[0-9A-F]{8}-[0-9A-F]{16}$/) print $i }' | head -1)
  [[ -n $device ]] || { echo "No iPhone found. Plug it in (or keep it on the same Wi‑Fi), unlock it, and try again."; exit 1; }
  xcrun devicectl device install app --device $device $out/Nefarith.ipa \
    || { echo "Couldn't install. Unlock the iPhone, keep it unlocked, and run: xcrun devicectl device install app --device $device $out/Nefarith.ipa"; exit 1; }
  xcrun devicectl device process launch --device $device com.nefarith.ios || echo "Installed. Open Nefarith on the iPhone."
fi
