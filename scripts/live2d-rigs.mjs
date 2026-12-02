// Wire third-party Live2D models (unpacked by `npm run live2d:import`) into the 2D cast.
//
//   npm run live2d:rigs
//
// For each companion assigned a model below, writes assets/vrm/live2d/rigs/<id>/<id>.model3.json
// pointing at the untouched originals in imported/<slug>/original/, with textures either the
// originals (models whose licence forbids edits) or recoloured, downscaled copies made by
// scripts/live2d_rig_recolor.py (licences that allow recolouring). Then adds the model, its rig
// profile id (web/src/live2d/rigs.ts) and the creator credit to cast/index.json. Everything here
// is generated and gitignored; nothing from the models is committed.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const LIVE2D = join(ROOT, "assets/vrm/live2d");
const IMPORTED = join(LIVE2D, "imported");

/**
 * Who wears which model. `recolour` names a recipe in scripts/live2d_rig_recolor.py, or null
 * to use the textures exactly as shipped. `texture` is the edge the recoloured copies are
 * scaled to (the stage also caps uploads per rig, in memory).
 */
const ASSIGNMENTS = {
  nef: {
    slug: "model-7cb5e918",
    rig: "angel",
    credit: "Model: dreamboxworkshop",
    recolour: process.env.LIVE2D_STOCK ? null : "angel-nef",
    texture: 4096,
  },
  amethyst: {
    slug: "narielle",
    rig: "narielle",
    credit: "Model: momomizuvt",
    recolour: process.env.LIVE2D_STOCK ? null : "narielle-amy",
    texture: 4096,
  },
  yuri: {
    slug: "kuroch",
    rig: "kuro",
    credit: "Model: kuroch",
    recolour: process.env.LIVE2D_STOCK ? null : "kuro-yuri",
    texture: 4096,
  },
  // Her licence forbids modifying the model data: used as shipped, scaled only in memory at load.
  sonora: { slug: "tubasa-014", rig: "tubasa", credit: "Model: BTRP (BTraphen)", recolour: null },
};

const url = (from, to) => relative(from, to).split(/[\\/]/).join(posix.sep);

const indexPath = join(LIVE2D, "cast/index.json");
if (!existsSync(indexPath)) {
  console.error("Run `npm run live2d:fetch` first (it builds the Haru cast and its index).");
  process.exit(1);
}
const index = JSON.parse(readFileSync(indexPath, "utf8"));
index.models = {};

for (const [agent, a] of Object.entries(ASSIGNMENTS)) {
  const reportPath = join(IMPORTED, a.slug, "report.json");
  if (!existsSync(reportPath)) {
    console.log(`${agent}: ${a.slug} not imported yet; stays on Haru.`);
    continue;
  }
  const report = JSON.parse(readFileSync(reportPath, "utf8"));
  const found = report.models?.[0];
  if (!found?.loadsWithCore510) {
    console.log(`${agent}: ${a.slug} has no model the public Core loads; stays on Haru.`);
    continue;
  }
  const original = join(IMPORTED, a.slug, "original");
  const model3Path = join(original, found.model3);
  const settings = JSON.parse(readFileSync(model3Path, "utf8"));
  const srcDir = dirname(model3Path);
  const outDir = join(LIVE2D, "rigs", agent);
  mkdirSync(outDir, { recursive: true });
  const refs = settings.FileReferences;
  const back = (file) => (file ? url(outDir, join(srcDir, file)) : file);

  let textures = refs.Textures.map(back);
  if (a.recolour) {
    const python = join(ROOT, "tmp/kokoro/venv/bin/python");
    const run = spawnSync(
      existsSync(python) ? python : "python3",
      ["-I", join(ROOT, "scripts/live2d_rig_recolor.py"), a.recolour, String(a.texture), join(outDir, "textures"), ...refs.Textures.map((t) => join(srcDir, t))],
      { stdio: "inherit" },
    );
    if (run.status !== 0) {
      console.warn(`${agent}: recolour failed; using the original textures.`);
    } else {
      textures = refs.Textures.map((_t, i) => `textures/texture_${String(i).padStart(2, "0")}.png`);
    }
  }
  const model = {
    ...settings,
    FileReferences: {
      ...refs,
      Moc: back(refs.Moc),
      Textures: textures,
      Physics: back(refs.Physics),
      Pose: back(refs.Pose),
      DisplayInfo: back(refs.DisplayInfo),
      UserData: back(refs.UserData),
      Expressions: refs.Expressions?.map((e) => ({ ...e, File: back(e.File) })),
      Motions: undefined,
    },
  };
  writeFileSync(join(outDir, `${agent}.model3.json`), JSON.stringify(model, null, 2));
  index.models[agent] = { url: `rigs/${agent}/${agent}.model3.json`, rig: a.rig, credit: a.credit };
  console.log(`${agent}: ${a.slug} as rig "${a.rig}"${a.recolour ? ` (recoloured: ${a.recolour})` : " (as shipped)"}`);
}

writeFileSync(indexPath, JSON.stringify(index, null, 2));
console.log(`Cast index: ${Object.keys(index.models).length} third-party models, the rest on Haru.`);
