// Wire Live2D models (imports, Live2D samples, owner folders) into the 2D cast.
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
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";

import { dumpModel } from "./live2d-mesh-dump.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const LIVE2D = join(ROOT, "assets/vrm/live2d");
const IMPORTED = join(LIVE2D, "imported");

const STOCK = Boolean(process.env.LIVE2D_STOCK);
const SAMPLE_CREDIT = "This content uses sample data owned and copyrighted by Live2D Inc.";

/**
 * Who wears which model. A model comes from an import (`slug`, its report.json from
 * `npm run live2d:import`), a fetched Live2D sample (`sample`), or a folder the owner dropped
 * in as is (`folder`, read-only inventory via the importer's report logic).
 *
 * `mesh` recolours with scripts/live2d_mesh_recolor.py (layout id, palette id): the moc3's own
 * drawables decide what is hair, eyeliner, iris, skin, dress… `recolour` names an older
 * colour-keyed recipe in scripts/live2d_rig_recolor.py. Neither: the textures are used exactly
 * as shipped. `texture` is the edge the recoloured copies are scaled to.
 */
const ASSIGNMENTS = {
  nef: { slug: "model-7cb5e918", rig: "angel", credit: "Model: dreamboxworkshop", mesh: ["angel", "nef"], texture: 4096 },
  capella: { slug: "model-7cb5e918", rig: "angel", credit: "Model: dreamboxworkshop", mesh: ["angel", "capella"], texture: 4096 },
  // Live2D's own sample: the same notice as Haru.
  // IceGirl, bought by the owner (commercial and personal use granted). Epsilon stays fetched but unused.
  amethyst: { folder: "IceGirl_Live2d/IceGIrl Live2D", rig: "ice", credit: "Model: TianyeLulu", mesh: ["ice", "amethyst"], texture: 4096 },
  // The owner's model of unknown source: local testing only until its licence is known.
  yuri: { folder: "YELLOW_HAIR_GIRL", rig: "yellow", credit: "Model: unknown source", mesh: ["yellow", "yuri"], texture: 4096 },
  // Her licence forbids modifying the model data: used as shipped, scaled only in memory at load.
  sonora: { slug: "tubasa-014", rig: "tubasa", credit: "Model: BTRP (BTraphen)" },
  // Imported but not used: Narielle (was Amy), Kuro-chan (was Yuri).
};

/** The model3.json for an assignment, or null with a reason. */
async function sourceFor(a) {
  if (a.sample) {
    const dir = join(LIVE2D, a.sample);
    const file = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith(".model3.json")) : null;
    return file ? join(dir, file) : `sample ${a.sample} not fetched (npm run live2d:fetch)`;
  }
  if (a.folder) {
    const dir = join(LIVE2D, a.folder);
    const file = existsSync(dir) ? readdirSync(dir).find((f) => f.endsWith(".model3.json")) : null;
    if (!file) return `${a.folder} has no model3.json`;
    const version = readFileSync(join(dir, JSON.parse(readFileSync(join(dir, file), "utf8")).FileReferences.Moc))[4];
    return version >= 1 && version <= 5 ? join(dir, file) : `${a.folder}: moc3 v${version} needs a newer Core`;
  }
  const reportPath = join(IMPORTED, a.slug, "report.json");
  if (!existsSync(reportPath)) return `${a.slug} not imported yet`;
  const found = JSON.parse(readFileSync(reportPath, "utf8")).models?.[0];
  if (!found?.loadsWithCore510) return `${a.slug} has no model the public Core loads`;
  return join(IMPORTED, a.slug, "original", found.model3);
}

const url = (from, to) => relative(from, to).split(/[\\/]/).join(posix.sep);

const indexPath = join(LIVE2D, "cast/index.json");
if (!existsSync(indexPath)) {
  console.error("Run `npm run live2d:fetch` first (it builds the Haru cast and its index).");
  process.exit(1);
}
const index = JSON.parse(readFileSync(indexPath, "utf8"));
index.models = {};

for (const [agent, a] of Object.entries(ASSIGNMENTS)) {
  const model3Path = await sourceFor(a);
  if (!model3Path.endsWith(".model3.json")) {
    console.log(`${agent}: ${model3Path}; stays on Haru.`);
    continue;
  }
  const settings = JSON.parse(readFileSync(model3Path, "utf8"));
  const srcDir = dirname(model3Path);
  const outDir = join(LIVE2D, "rigs", agent);
  mkdirSync(outDir, { recursive: true });
  const refs = settings.FileReferences;
  const back = (file) => (file ? url(outDir, join(srcDir, file)) : file);

  let textures = refs.Textures.map(back);
  const python = join(ROOT, "tmp/kokoro/venv/bin/python");
  const py = existsSync(python) ? python : "python3";
  const sources = refs.Textures.map((t) => join(srcDir, t));
  let run = null;
  if (a.mesh && !STOCK) {
    const meshPath = join(outDir, "mesh.json");
    writeFileSync(meshPath, JSON.stringify(await dumpModel(model3Path)));
    run = spawnSync(py, ["-I", join(ROOT, "scripts/live2d_mesh_recolor.py"), a.mesh[0], a.mesh[1], String(a.texture), meshPath, join(outDir, "textures"), ...sources], {
      stdio: "inherit",
    });
  } else if (a.recolour && !STOCK) {
    run = spawnSync(py, ["-I", join(ROOT, "scripts/live2d_rig_recolor.py"), a.recolour, String(a.texture), join(outDir, "textures"), ...sources], { stdio: "inherit" });
  }
  if (run && run.status !== 0) console.warn(`${agent}: recolour failed; using the original textures.`);
  else if (run) textures = refs.Textures.map((_t, i) => `textures/texture_${String(i).padStart(2, "0")}.png`);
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
  const how = STOCK || !(a.mesh || a.recolour) ? "as shipped" : a.mesh ? `mesh recolour: ${a.mesh.join(" → ")}` : `recolour: ${a.recolour}`;
  console.log(`${agent}: ${a.slug ?? a.sample ?? a.folder} as rig "${a.rig}" (${how})`);
}

writeFileSync(indexPath, JSON.stringify(index, null, 2));
console.log(`Cast index: ${Object.keys(index.models).length} third-party models, the rest on Haru.`);
