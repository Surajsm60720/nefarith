# Nefarith for iPhone

A remote for your Mac's hub, built with [Nitro UI](https://nitro-ui.com). The phone records, plays her voice and draws her stage; every model runs on the Mac or the self-hosted machine. Plan, decisions and architecture: [`docs/apps/IOS.md`](../../docs/apps/IOS.md).

## Put it on your iPhone

```sh
apps/ios/scripts/build-ipa.sh --install
```

That builds a signed `tmp/ipa/Nefarith.ipa`, installs it on the iPhone connected to this Mac and opens it. Keep the iPhone unlocked while it installs, or the install is refused. Without `--install` it only builds the file.

**First time only**
1. On the iPhone: Settings › Privacy & Security › Developer Mode, turn it on and restart.
2. Connect the iPhone to the Mac with a cable, unlock it and tap Trust. After that it also works over the same Wi‑Fi.
3. Xcode › Settings › Accounts: sign in with the Apple ID for team DFNJK22KYY, so the script can make signing profiles.
4. If the app won't open with "Untrusted Developer": on the iPhone, Settings › General › VPN & Device Management, tap the developer, then Trust.
5. Install Tailscale on the iPhone and sign in to the same tailnet as the Mac.

**Then pair it**: on the Mac, Settings › iPhone, turn on "Let your iPhone connect", point the iPhone Camera at the QR code and tap Pair in Nefarith.

**Every 7 days** (free Apple account) the app stops opening. Run the script again; your pairing and chats stay. Once you've allowed notifications, the phone warns you a day and 3 hours before.

**Installing the file by hand**: with the iPhone connected, `xcrun devicectl device install app --device <id> tmp/ipa/Nefarith.ipa` (`xcrun devicectl list devices` shows the id), or drag the `.ipa` onto the phone in Finder or Xcode › Window › Devices and Simulators. It only installs on iPhones registered to the team; one plugged in while the script runs is registered automatically.

## Developing

```sh
bun install
bun run start                                   # dev server, for Debug builds
bun run nitro-ui ios --device <simulator UDID>  # build, install, launch (add --release to embed the bundle)
bun run typecheck
```

The Nitro CLI builds for the simulator only. For the simulator, launch with `-NefDevHub http://127.0.0.1:8787` to skip pairing.
