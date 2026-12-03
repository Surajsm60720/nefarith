# Cast lookbook (VRoid)

> Written for the old VRoid (3D) models, removed 3 Dec 2026; the looks and palettes still guide the 2D recolours (`character/appearance.md`).

Use this while building each model in VRoid Studio. Export as VRM 1.0 into this folder with the exact filenames below. Binaries stay local (gitignored).

Accent colours from the registry (hair / accent accessories should read these):

| Agent | File | Accent | Pitch cue |
| --- | --- | --- | --- |
| Nef | `nef.vrm` | `#0a5c5c` teal | ~195 Hz warm |
| Yuri | `yuri.vrm` | `#5a4a7a` muted purple | ~230 Hz elegant |
| Capella | `capella.vrm` | `#8a3a4a` muted rose | ~270 Hz sharp |
| Amethyst | `amethyst.vrm` | `#4a3a8a` indigo | ~245 Hz soft |
| Sonora | `sonora.vrm` | `#c47820` amber | ~300 Hz bright |

---

## Nefarith (Nef) — house lead

**Vibe:** Mid-20s big sister who pretends she's lounging. Calm, dry, teal.

| Area | Target |
| --- | --- |
| Face | Soft oval, slightly sleepy eyes, light under-eye, small knowing smile default |
| Eyes | Teal / grey-green irises, medium-large |
| Hair | Medium length, slightly messy, dark teal-black or soft teal tips; low effort |
| Outfit | Simple indoor: oversized cardigan or hoodie over a tee, soft pants — “already home” |
| Makeup | Minimal |
| Body | Average / slim-average; relaxed posture in preview |
| Avoid | Formal wear, armor, hyper-idol sparkle |

## Yuri — older sister

**Vibe:** ~30, composed, warm British older-sister energy. Soft purple.

| Area | Target |
| --- | --- |
| Face | Longer face, mature features, gentle eyes |
| Eyes | Soft violet / amethyst-grey |
| Hair | Longer, neat waves or soft bob-to-shoulder; muted purple-brown or lavender-black |
| Outfit | Cardigan, blouse, or soft dress — put-together, not flashy |
| Makeup | Soft lipstick, tidy brows |
| Body | Mature feminine; calm upright posture |
| Avoid | School uniforms, neon, childish props |

## Capella (Ellie) — tsundere finisher

**Vibe:** ~19, brisk, prickly-cute. Rose / brick accent.

| Area | Target |
| --- | --- |
| Face | Sharpish chin, slightly downturned mouth resting face (not angry — “hmph”) |
| Eyes | Bright rose-brown or copper; sharper gaze |
| Hair | Shoulder or twin-tail / side-tie; auburn to deep rose-brown |
| Outfit | Practical: short jacket, shirt, skirt or work pants — ready to move |
| Makeup | Light; maybe a tiny blush that reads “flustered” |
| Body | Slim athletic; energetic stance |
| Avoid | Frills overload, meek shy look |

## Amethyst (Amy) — shy hard worker

**Vibe:** ~20, soft, hesitant, indigo.

| Area | Target |
| --- | --- |
| Face | Rounder soft cheeks, larger eyes, shy default (slightly averted feel) |
| Eyes | Deep indigo / violet |
| Hair | Longer, soft, indigo-black or muted purple; bangs that half-hide |
| Outfit | Modest sweater / long skirt or soft hoodie — cozy, not flashy |
| Makeup | Almost none |
| Body | Soft slim; smaller presence |
| Avoid | Aggressive fashion, heavy makeup, sharp “cool” angles |

## Sonora (Sunny) — bright fast draft

**Vibe:** ~18, genki, playful amber.

| Area | Target |
| --- | --- |
| Face | Round cheerful, high smile default |
| Eyes | Warm amber / honey |
| Hair | Short-bouncy or high ponytail; golden / light auburn / sun-orange tips |
| Outfit | Casual bright layers, sneakers energy — not formal |
| Makeup | Light blush, gloss |
| Body | Youthful energetic |
| Avoid | Dark gothic, mature formal, sleepy eyes |

---

## Fast path (recommended)

VRoid’s editor UI is hard to drive remotely (Unity). Fastest reliable path for you:

1. Home → download **AvatarSample_A** (good Nef/Yuri base: cardigan, calm).
2. Duplicate / save as each companion name, then restyle with the table above.
3. Or **Create New** once per agent and apply the lookbook.

For Capella start from a sharper sample (B). For Sonora, a brighter sample (E-ish). Amethyst: soft long hair + modest outfit on A.

## Export checklist (each model)

1. Top-right export / **File → Export as VRM** (1.0 preferred).
2. Save to `assets/vrm/<id>.vrm` with the exact names above.
3. Confirm expressions: Happy, Sad, Relaxed, and mouth A (aa).
4. Title / author can be you; license = personal / private use.
5. Reload the Nefarith page — stage should load the mesh instead of the letter sigil.

## What the hub already owns (don’t fight these in Studio)

- Accents / names / who walks on: `src/server/agents.ts` + `manifest.json`
- Personality text: `character/*.md`
- Voice pitch / mood text: `design` in `agents.ts` (Qwen)
- Emotion→face: `web/src/expressions.ts`

## What you tune in VRoid only

Hair, face, clothes, color, silhouette. If a look feels “off personality,” change Studio first; only change `accent` in `agents.ts` / `manifest.json` if you want the UI chrome to match a new colour.
