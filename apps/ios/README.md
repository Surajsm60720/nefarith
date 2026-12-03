# iOS (planned)

No code yet. The plan is a thin shell that loads the web client (`apps/web`) from the hub over Tailscale, so the phone gets the same stage, chat, and voice as the browser with nothing to keep in sync.

Native code only where the web view can't reach: the app icon, microphone permission, and keeping audio playing. See `docs/V1-ARCHITECTURE.md` and `docs/roadmap.md`.
