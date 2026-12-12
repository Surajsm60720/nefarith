# Live2D models: credits

The 2D stage shows each companion as a Live2D model made by these artists. The stage itself carries no credit lines; they're kept here.

| Companion | Model | Made by | Where to get it |
| --- | --- | --- | --- |
| Nef | Strawberry Angel | dreamboxworkshop | [booth.pm/items/8015663](https://booth.pm/items/8015663) |
| Yuri | Alexia | Kyoki Studio ([@IamKyoki](https://twitter.com/IamKyoki) on Twitter) & DGstudio | [booth.pm/items/5576188](https://booth.pm/items/5576188) |
| Ellie | Cincau Cincai | AoiKazuma46 (illustrator and rigger) | [booth.pm/items/8391687](https://booth.pm/items/8391687) |
| Amy | IceGirl | TianyeLulu | [booth.pm/items/5973194](https://booth.pm/items/5973194) |
| Sunny | TUBASA_014 | BTRP (BTraphen) | [booth.pm/en/items/7115784](https://booth.pm/en/items/7115784) |

None of these models are in this repository. Each one is bought or downloaded from its listing and placed in `assets/live2d/models/` (gitignored); `npm run live2d:rigs` then builds the recoloured copies the stage loads, in `assets/live2d/build/` (also gitignored). The terms of each listing apply.

The stage's own parameter space is named after Live2D's standard sample model Haru, whose parameter ids it uses; Haru herself isn't used.

Runtime: Live2D Cubism Core for Web (Live2D Proprietary Software License) and the Cubism Web Framework (Live2D Open Software License), fetched by `npm run live2d:fetch` into `assets/live2d/vendor/`, never committed.

## What each model can move

Read from each model's moc3 (ranges), cdi3.json (names) and physics3.json (which parameters physics writes). The life layer (`life.ts`: cheeks, squeezed eyes, arms, the thinking pose, idle motion) is mapped per rig in `rigs.ts`; a part a model lacks falls back as the last column says. "Physics" means the model's own physics writes it, so the stage adds its pose after physics (`post` targets).

| | Nef (Strawberry Angel, `angel`) | Yuri (Alexia, `alexia`) | Ellie (CincauCincai, `cincau`) | Amy (IceGirl, `ice`) | Sunny (TUBASA_014, `tubasa`) |
| --- | --- | --- | --- | --- | --- |
| Blush | `ParamCheek`; `ParamCheek2` blush-and-breath | `Param58` (0..30) | `Param6` normal (on), `Param7` heavy | `Param31` | `ParamCheek` |
| Cheek puff | none (poke uses `ParamCheek2`) | `Param21` | none: pout and more blush | none: pout and more blush | `Param86` (±1) |
| Eye open | L/R | L/R (0..1.2) | L/R | L/R | L/R |
| Eye smile | none (`Param81` "><" eyes) | L/R | R only | L/R | L/R |
| Squeezed shut | `Param81` | `Param51`/`Param52` squint | eyes shut | eyes shut | eyes shut |
| Brows | `ParamBrowL/RY`, `L/RForm` | `ParamBrowLY`, `LForm` (one pair) | none; `Param13`/`Param16` mad brows (furrow) | `L/RAngle`, `L/RForm` | split L/R ids, physics outputs of `Param35`/`Param36` (furrow) |
| Arms and hands | `Param30`–`33` left, `36`–`39` right, `74`/`77` fingers: physics | none (`Param61` cigarette pose, held off) | none | `Param29` both arms, `Param30` hand: physics; `Param59` raised right arm, `Param58` wave (−1) to cheek (+1) | `Param64`–`68` right, `69`–`73` left (arm, forearm, hand, fingers); `Param84` shoulder |
| Body angles | X/Y/Z (±10), feed arms, skirt, bow | X/Y/Z (±30): physics, from the head | X/Y/Z (±10), feed hair, chest, skirt | none: sway goes to the head | X/Y/Z (±10), plus physics copies |
| Breath | `ParamBreath` | `ParamBreath` | `ParamBreath` | `ParamBreath` (physics weight 0) | `ParamBreath`, feeds hair and ribbons |
| Hair and cloth physics inputs | head angles, body angles, eyes, brows, mouth | head angles, body angles, breath, eyes | head and body angles, breath, eyes | head angles, eyes | head and body angles, breath, eyes, brows, mouth |

What that means on stage:

- **Nef:** cheek poke is a blush (no cheek shape); chest touch closes into her "><" eyes; arms swing in and out on top of their physics, forearms and wrists trail; thinking brings her right arm in and up.
- **Yuri:** real cheek puff and squint; no arms, so her body and head carry the sway and the thinking pose (more head tilt and lean).
- **Ellie:** no cheek shape (a pout and blush instead), eyes shut with her mad brows as the furrow; no arms, body sway instead.
- **Amy:** no cheek shape and no body angles (her head carries the sway, which also swings her hair); her raised right arm is a hand to her cheek in thought and when flustered, and a raised hand when she's picked up.
- **Sunny:** cheek puff, brow furrow, shoulders and both arms; her hands sit at the bottom of the frame, so the arm motion reads mostly in the shoulders and sleeves.

Dev audition (`?moods`): `window.__live2dForce = {id: value}` sets a driven parameter, `window.__live2dPost = {id: value}` adds after physics, and `window.__moodStage.life` shows the life layer's state.
