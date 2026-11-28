# VRM assets

Drop one licensed file per agent:

| File | Agent |
| --- | --- |
| `nef.vrm` | Nefarith |
| `yuri.vrm` | Yuri |
| `capella.vrm` | Capella |
| `amethyst.vrm` | Amethyst |
| `sonora.vrm` | Sonora |

Binaries are gitignored. `manifest.json` stays in git.

## Allowed sources

- VRoid Studio exports you make
- VRoid Hub models whose conditions allow private app use
- Official VRoid sample avatars (AvatarSample / presets)

## Not allowed

Meshes or textures from Genshin Impact, Honkai: Star Rail, Wuthering Waves, Zenless Zone Zero, or other commercial games (including dumps from skowt.cc and similar sites).

## Serving

- Dev: Vite serves `/vrm/*` from this folder
- Prod (`npm start`): the hub serves `/vrm/*` from this folder

Missing files fall back to the presence mark. Two VRMs are enough to test handoff load/dispose.
