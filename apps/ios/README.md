# Nefarith for iPhone

A remote for your Mac's hub, built with [Nitro UI](https://nitro-ui.com). The phone records, plays her voice and draws her stage; every model runs on the Mac or the self-hosted machine. Plan, decisions and architecture: [`docs/apps/IOS.md`](../../docs/apps/IOS.md).

```sh
bun install
bun run start                                   # dev server, for Debug builds
bun run nitro-ui ios --device <UDID>            # build, install, launch (add --release to embed the bundle)
bun run typecheck
```

Pair it from Settings › iPhone on the Mac (or the browser's Settings on the hub's machine). For the simulator, launch with `-NefDevHub http://127.0.0.1:8787` to skip pairing.
