# How the five look

Design recipes for VRoid Studio, written from each character note. They describe what to pick and why; VRoid's preset names change between versions, so pick the closest match. Hex colours go into VRoid's colour fields as written.

**Make the cast read as a set.** Same art style and line weight, but each one must be recognisable from her silhouette and colour alone:

| | Height | Silhouette | Main colour (matches her stage light) |
|---|---|---|---|
| Yuri | 170 cm (tallest) | Centre-parted long hair with braids, fuller figure, bell sleeves | Plum |
| Nef | 165 cm | Black hime cut, crown, black-and-gold frilled dress | Black and gold, teal eyes |
| Ellie | 158 cm | Long cherry hair, black hairband, ivory party dress | Wine red |
| Amy | 155 cm | Long dark hair, heavy bangs, frilled blouse, full skirt | Amethyst |
| Sunny | 152 cm (smallest) | Shoulder-length hair, headphones, cropped jacket | Amber |

Set height with **Body → Height** until the preview's ruler shows the number. Keep head size at default for everyone so they stand together naturally.

---

## Nef — Nefarith

*The queen of the house. She orchestrates everyone else, and looks it.*

Built in VRoid after a reference look (long straight hair with a blunt fringe, frilled jabot, puff sleeves, full skirt, boots), rebuilt from VRoid presets rather than copied, then finished by `npm run vrm:design -- nef`:

- **Hair:** long and straight, blunt hime fringe with side locks. True black `#16161A` (script: `#17171B`/`#1B1B20`).
- **Face:** composed (Eye Size Y −0.15, Outer Eye Slant +0.15). Irises teal `#3E8C8A`, her one colour accent.
- **Dress:** VRoid's black frilled dress set (jabot, puff sleeves, cuffs, lace hem). The script takes the grey fabric to near black and turns every white detail gold. Black tights, boots recoloured black.
- **Crown:** generated in code and attached to her head bone: a gold band with eight alternating points and beads, and a faceted **citrine** set high at the front. It sits ~5 cm below the hair's rest top, because the hair settles under spring bones.
- **Body:** 164.5 cm (Fem Height −0.07).
- **Stage light:** stays teal.
- **Previous version:** the gown-and-crown queen is kept as `assets/vrm/source/nef.queen-v1.vrm`. That recipe was the `nef_gown` painter in git history (commit 2eed353).

## Yuri

*The calm older sister. Composed, elegant, reassuring.*

Built in VRoid after a reference look (braids, ruffled blouse and corset, layered skirt, garter thigh-highs), rebuilt from VRoid presets rather than copied, then finished by `npm run vrm:design -- yuri`:

- **Hair:** centre-parted fringe that clears the forehead, long side locks, long back hair ending in two braids. Plum `#5A3A5E`, highlight `#A586B8`.
- **Face:** soft, slightly narrowed eyes (Eye Size Y −0.45, Outer Eye Slant −0.95). Irises violet `#8A73B0`, brows plum-brown `#3E2A40` (script).
- **Outfit:** VRoid's plum-and-silver dress set (bell sleeves, white frilled collar, sash, layered skirt), black garter thigh-highs.
- **Body:** 170.6 cm (Fem Height 0.03, Leg Length 0.15), Chest Size 1.0 (the slider's maximum), Chest Prominence 0.5. She's the older sister.
- **Export:** Materials **Default** (17). Reducing materials atlases the iris onto the face texture, so the iris recolour would tint her whole face.
- **Polygons:** ~44k. File 14.4 MB: over the 12 MB budget, but the weight is the dress detail.

## Ellie — Capella

*Prickly finisher. Tsundere, brisk, secretly delighted to get a real task.*

Built in VRoid after a reference look (long hair, upright ahoge, hairband, party dress, strap shoes), rebuilt from VRoid presets rather than copied, then made hers by `npm run vrm:design -- capella`:

- **Hair:** long, layered fringe; ahoge loop on top. Cherry `#9A2B3E`, highlight `#D9687A` (set in VRoid).
- **Face:** VRoid default with the outer eye corners lifted (Outer Eye Slant −0.35), so she reads a touch sharper. Irises green `#4E9E4A`, a deliberate contrast with the red; brows wine-brown `#5A1E2A`.
- **Dress:** VRoid's pink party dress (Dresses preset), re-dyed by the script: ivory fabric, cherry-wine waistband and hem band, wine roses along the hem.
- **Hairband:** generated in code: black satin, laid along the hair surface by casting rays against the hair triangles, lifted most on top where the fringe settles outward at runtime.
- **Shoes:** strap shoes, wine `#6E1E2E`.
- **Body:** 158 cm (Fem Height −0.378).
- **Polygons:** ~34.7k, no export reduction needed.

## Amy — Amethyst

*Shy, kind, the hardest worker. Soft-spoken until the work takes over.*

Built in VRoid after a reference look (long dark hair, heavy bangs, white frilled blouse, full ruffled skirt), rebuilt from VRoid presets rather than copied, then finished by `npm run vrm:design -- amethyst`:

- **Hair:** long and straight with a heavy fringe that reaches her eyes. She half-hides behind it, but her eyes still read on stage. Indigo-black `#2A2440`, highlight `#5C4C8E`.
- **Face:** soft, gently drooping eyes (Eye Size Y 0.25, Outer Eye Slant −0.55, Inner −0.4). Irises amethyst `#8B6FD1` (script).
- **Outfit:** VRoid's white frilled blouse and ruffled skirt set. The script dyes the skirt deep amethyst and the collar and skirt bows a lighter amethyst. White frilled socks, black shoes.
- **Clip:** generated in code: a faceted amethyst clip at her left temple, lifted clear of the hair. Her name, worn on her hair.
- **Body:** 155.4 cm (Fem Height −0.245).
- **Export:** Materials **Default** (21, over the 16 guideline: atlasing would merge the iris into the face). File 13.2 MB.

## Sunny — Sonora

*Bright, fast, playful. Momentum in a person.*

Built in VRoid after a reference look (open cropped jacket, crop top, shorts, knee socks, sneakers, headphones), rebuilt from VRoid presets rather than copied, then finished by `npm run vrm:design -- sonora`:

- **Hair:** shoulder-length with long side locks and a side-swept full fringe. Honey orange `#E89A3C`, highlight `#F6C478`.
- **Face:** big, open eyes (Eye Size X 0.1, Eye Size Y 0.15, slants eased). Irises amber `#E0A030`, brows `#9A5A20` (script).
- **Outfit:** VRoid's colour-block cropped jacket, re-dyed by the script: peach → cream, salmon panels → amber, mint trim → orange. Black shorts, grey knee socks, black-and-teal sneakers.
- **Headphones:** generated in code: a white band laid along the hair from ear to ear (same ray-cast as Ellie's hairband) and amber cups with dark cushions. Sonora = sound.
- **Body:** 152.5 cm (Fem Height −0.26), default proportions.
- **Polygons:** ~46k. File 12.4 MB, mostly mesh and expression data rather than textures.

---

## Export settings (all five)

In VRoid Studio: **Camera/Exporter → Export → VRM 1.0**.

| Setting | Use | Why |
|---|---|---|
| VRM version | **1.0** | Better expressions and look-at on the stage |
| Reduce polygons | until the count shows **≤ 40,000** | Loads fast, iPhone included |
| Texture atlas resolution | **2048** | Sharp enough for a portrait, small file |
| Reduce materials | **on** (≤ 16) | Fewer draw calls |
| Delete transparent meshes / unused bones | **on** | Smaller file |
| Expressions | leave **all on** | The stage uses blink, happy, relaxed, sad, aa, ee, ih, oh, ou |
| Title / author | her name / you | Shows in `npm run vrm:check` |

Save each export as `assets/vrm/<id>.vrm`: `nef.vrm`, `yuri.vrm`, `capella.vrm`, `amethyst.vrm`, `sonora.vrm`. Then run:

```
npm run vrm:check
```

It reports size, triangles, textures, and missing expressions for each one, with what to change on export if something is over budget.

Keep the `.vroid` project files too (save them next to the exports, e.g. `assets/vrm/source/`). They stay out of git and let you adjust a look later without starting over.

## What to tune, and where

| If she… | Change | Where |
|---|---|---|
| looks too stiff / too bouncy | `energy`, `tempo` | `web/src/motion.ts` → her profile |
| holds her head wrong for her personality | `chin` (+ up, − down), `headTilt` | `web/src/motion.ts` |
| arms too wide or too close | `armsOut`, `elbowBend` | `web/src/motion.ts` |
| blinks too much / too little | `blinkEvery` (seconds) | `web/src/motion.ts` |
| stares too hard / looks away too much | `glance` (0 = steady) | `web/src/motion.ts` |
| her smile/sadness is too strong | the expression slider in **VRoid → Face → Expressions** before export | VRoid |
| her mouth barely moves when talking | strengthen **aa / ee / oh** shapes in VRoid's expression editor | VRoid |
| her light colour clashes with her outfit | `accent` | `src/server/agents.ts` and `assets/vrm/manifest.json` |
| she's framed too close or too far | `top` / `bottom` margins in `frameShot` | `web/src/VrmStage.tsx` |
