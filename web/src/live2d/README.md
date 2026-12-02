# Live2D models: credits

The 2D stage shows each companion as a Live2D model made by these artists. The stage itself carries no credit lines; they're kept here.

| Companion | Model | Made by | Where to get it |
| --- | --- | --- | --- |
| Nef | Strawberry Angel | dreamboxworkshop | [booth.pm/items/8015663](https://booth.pm/items/8015663) |
| Yuri | Alexia | Kyoki Studio ([@IamKyoki](https://twitter.com/IamKyoki) on Twitter) & DGstudio | [booth.pm/items/5576188](https://booth.pm/items/5576188) |
| Ellie | Cincau Cincai | AoiKazuma46 (illustrator and rigger) | [booth.pm/items/8391687](https://booth.pm/items/8391687) |
| Amy | IceGirl | TianyeLulu | [booth.pm/items/5973194](https://booth.pm/items/5973194) |
| Sunny | TUBASA_014 | BTRP (BTraphen) | [booth.pm/en/items/7115784](https://booth.pm/en/items/7115784) |

None of these models are in this repository. Each one is bought or downloaded from its listing and placed in `assets/vrm/live2d/models/` (gitignored); `npm run live2d:rigs` then builds the recoloured copies the stage loads, in `assets/vrm/live2d/build/` (also gitignored). The terms of each listing apply.

The stage's own parameter space is named after Live2D's standard sample model Haru, whose parameter ids it uses; Haru herself isn't used.

Runtime: Live2D Cubism Core for Web (Live2D Proprietary Software License) and the Cubism Web Framework (Live2D Open Software License), fetched by `npm run live2d:fetch` into `assets/vrm/live2d/vendor/`, never committed.
