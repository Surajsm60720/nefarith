# How the five look

The design reference for each companion, written from her character note. On stage each one is a licensed Live2D model (listed in [`apps/web/src/live2d/README.md`](../apps/web/src/live2d/README.md)) recoloured to the palette below by `npm run live2d:rigs`; the per-region colours it applies are in `PALETTES` in `tools/live2d/live2d_mesh_recolor.py`. Proportions and meshes are never edited, so the hex values and the look guide the recolour, not the shape.

**Make the cast read as a set.** Same art style and line weight, but each one must be recognisable from her silhouette and colour alone:

| | Height | Silhouette | Main colour (matches her stage light) |
|---|---|---|---|
| Yuri | 170 cm (tallest) | Centre-parted long hair with braids, fuller figure, bell sleeves | Plum |
| Nef | 165 cm | Black hime cut, black-and-gold frilled dress | Black and gold, teal eyes |
| Ellie | 158 cm | Long cherry hair, black hairband, ivory party dress | Wine red |
| Amy | 155 cm | Long dark hair, heavy bangs, frilled blouse, full skirt | Amethyst |
| Sunny | 152 cm (smallest) | Shoulder-length hair, headphones, cropped jacket | Amber |

---

## Nef — Nefarith

*The queen of the house. She orchestrates everyone else, and looks it.*

- **Hair:** long and straight, blunt hime fringe with side locks. True black `#16161A`.
- **Face:** composed, slightly narrowed eyes. Irises teal `#3E8C8A`, her one colour accent.
- **Dress:** black frilled dress (jabot, puff sleeves, cuffs, lace hem), every white detail turned gold. Black tights, black boots.
- **Stage light:** stays teal.

## Yuri

*The calm older sister. Composed, elegant, reassuring.*

- **Hair:** centre-parted fringe that clears the forehead, long side locks, long back hair ending in two braids. Plum `#5A3A5E`, highlight `#A586B8`.
- **Face:** soft, slightly narrowed eyes. Irises violet `#8A73B0`, brows plum-brown `#3E2A40`.
- **Outfit:** plum-and-silver dress (bell sleeves, white frilled collar, sash, layered skirt), black garter thigh-highs.
- **Figure:** the tallest and fullest of the five. She's the older sister.

## Ellie — Capella

*Prickly finisher. Tsundere, brisk, secretly delighted to get a real task.*

- **Hair:** long, layered fringe; ahoge loop on top. Cherry `#9A2B3E`, highlight `#D9687A`.
- **Face:** outer eye corners lifted, so she reads a touch sharper. Irises green `#4E9E4A`, a deliberate contrast with the red; brows wine-brown `#5A1E2A`.
- **Dress:** ivory party dress with a cherry-wine waistband and hem band, wine roses along the hem.
- **Hairband:** black satin.
- **Shoes:** strap shoes, wine `#6E1E2E`.

## Amy — Amethyst

*Shy, kind, the hardest worker. Soft-spoken until the work takes over.*

- **Hair:** long and straight with a heavy fringe that reaches her eyes. She half-hides behind it, but her eyes still read on stage. Indigo-black `#2A2440`, highlight `#5C4C8E`.
- **Face:** soft, gently drooping eyes. Irises amethyst `#8B6FD1`.
- **Outfit:** white frilled blouse and ruffled skirt; the skirt deep amethyst, the collar and skirt bows a lighter amethyst. White frilled socks, black shoes.
- **Clip:** a faceted amethyst clip at her left temple. Her name, worn on her hair.

## Sunny — Sonora

*Bright, fast, playful. Momentum in a person.*

- **Hair:** shoulder-length with long side locks and a side-swept full fringe. Honey orange `#E89A3C`, highlight `#F6C478`.
- **Face:** big, open eyes. Irises amber `#E0A030`, brows `#9A5A20`.
- **Outfit:** open cropped jacket in cream with amber panels and orange trim, crop top, black shorts, grey knee socks, black-and-teal sneakers.
- **Headphones:** white band, amber cups with dark cushions. Sonora = sound.

---

## What to tune, and where

| If she… | Change | Where |
|---|---|---|
| looks too stiff / too bouncy | `energy`, `tempo` | `apps/web/src/motion.ts` → her profile |
| holds her head wrong for her personality | `chin` (+ up, − down), `headTilt` | `apps/web/src/motion.ts` |
| blinks too much / too little | `blinkEvery` (seconds) | `apps/web/src/motion.ts` |
| stares too hard / looks away too much | her persona's gaze, or the mood's `gaze` recipe | `apps/web/src/live2d/personas.ts`, `apps/web/src/moods.ts` |
| her smile/sadness is too strong | the mood recipe, or her flavour of it | `RECIPES` / `FLAVOURS` in `apps/web/src/moods.ts` |
| her mouth barely moves when talking | `mouthFor` and her rest mouth | `apps/web/src/live2d/haruParams.ts` |
| her colours are off | her palette | `PALETTES` in `tools/live2d/live2d_mesh_recolor.py`, then `npm run live2d:rigs` |
| her light colour clashes with her outfit | `accent` | `apps/hub/agents.ts` |
| she's framed too close or too far | `framing` (`faceScale`, `faceY`) in her rig | `apps/web/src/live2d/rigs.ts` |
