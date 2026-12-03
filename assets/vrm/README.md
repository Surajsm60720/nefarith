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

How each one should look, plus VRoid export settings: [`character/appearance.md`](../../character/appearance.md). After exporting, run `npm run vrm:check` to see size, triangles, textures, and missing expressions per model.

Until your own models exist, `nef.vrm` may be pixiv's VRM 1.0 sample avatar (avatar use and modification allowed); replace it with your export.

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

## Live2D (2D view)

`live2d/` holds the 2D companions, all gitignored:

| Folder | What | Made by |
| --- | --- | --- |
| `live2d/models/<folder>/` | The licensed Live2D models, as bought (one folder each) | You place them; `npm run live2d:import` unpacks zips |
| `live2d/vendor/` | Cubism Core for Web and the Cubism Web Framework | `npm run live2d:fetch` |
| `live2d/build/` | Each companion's recoloured model and `index.json` | `npm run live2d:rigs` |

Which model each companion uses, and where to get it: the main [`README.md`](../../README.md#2d-companions-live2d-optional). Credits: [`apps/web/src/live2d/README.md`](../../apps/web/src/live2d/README.md). Never commit anything from this folder.

