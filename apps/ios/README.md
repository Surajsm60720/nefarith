# iOS (planned)

No code yet. The plan is to convert the web client (`apps/web`) into a native iOS app with [Nitro UI](https://nitro-ui.com), following its docs, then add what Safari can't do: keeping audio playing, notifications, the microphone without re-asking, and other quality-of-life features. It reaches the hub over Tailscale or the local network, so the phone shares the same chats and memory.

The Mac app's components, decisions and caveats are written down as the blueprint in [`docs/apps/DESIGN-SYSTEM.md`](../../docs/apps/DESIGN-SYSTEM.md). See also [`docs/apps/ARCHITECTURE.md`](../../docs/apps/ARCHITECTURE.md).
