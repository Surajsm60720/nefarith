// Build each companion's 2D model from the licensed Live2D models in assets/vrm/live2d/models/.
//
//   npm run live2d:rigs
//   LIVE2D_STOCK=1 npm run live2d:rigs    use every model's own textures (no recolour), for comparison
//
// For each companion below, finds her model under models/ (by folder name, or by its moc3 file
// name wherever it was unpacked), then writes assets/vrm/live2d/build/rigs/<id>/<id>.model3.json
// pointing at the untouched original files, with recoloured, downscaled texture copies made by
// tools/live2d/live2d_mesh_recolor.py (the moc3's own drawables decide what is hair, eyeliner, iris,
// skin, dress…). Finally writes build/index.json: which companions have a 2D model and which rig
// profile (apps/web/src/live2d/rigs.ts) drives it. Everything under build/ is generated and gitignored.
// Model credits: apps/web/src/live2d/README.md.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, posix, relative, resolve } from "node:path";

import { dumpModel } from "./mesh-dump.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const LIVE2D = join(ROOT, "assets/vrm/live2d");
const MODELS = join(LIVE2D, "models");
const BUILD = join(LIVE2D, "build");
const STOCK = Boolean(process.env.LIVE2D_STOCK);

/**
 * Who wears which model: the folder under models/ (`slug`), the moc3 file name to find it by if
 * it was unpacked under another name, the rig profile id, the recolour layout and palette
 * (tools/live2d/live2d_mesh_recolor.py), and the texture edge the recoloured copies are scaled to.
 */
const ASSIGNMENTS = {
  nef: { slug: "strawberry-angel", moc: "曲奇小羊.moc3", rig: "angel", mesh: ["angel", "nef"], texture: 4096 },
  yuri: { slug: "alexia", moc: "Alexia.moc3", rig: "alexia", mesh: ["alexia", "yuri"], texture: 4096 },
  capella: { slug: "cincau-cincai", moc: "CincauCincai.moc3", rig: "cincau", mesh: ["cincau", "capella"], texture: 4096 },
  amethyst: { slug: "icegirl", moc: "IceGirl.moc3", rig: "ice", mesh: ["ice", "amethyst"], texture: 4096 },
  sonora: { slug: "tubasa-014", moc: "TUBASA_014.moc3", rig: "tubasa", mesh: ["tubasa", "sonora"], texture: 4096 },
};

/** Every model3.json under a folder (a model may sit one or two folders down). */
function model3Files(dir, depth = 3) {
  if (!existsSync(dir) || depth < 0) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return model3Files(path, depth - 1);
    return name.endsWith(".model3.json") ? [path] : [];
  });
}

const mocOf = (model3) => {
  try {
    return JSON.parse(readFileSync(model3, "utf8")).FileReferences?.Moc ?? "";
  } catch {
    return "";
  }
};

/** The companion's model3.json, or a reason she has no 2D model. */
function sourceFor(a) {
  const own = model3Files(join(MODELS, a.slug));
  const anywhere = own.length ? own : model3Files(MODELS, 4).filter((f) => basename(mocOf(f)) === a.moc);
  const file = anywhere.find((f) => basename(mocOf(f)) === a.moc) ?? anywhere[0];
  if (!file) return `no model in models/${a.slug}/ (or anywhere under models/ with ${a.moc})`;
  const moc = join(dirname(file), mocOf(file));
  if (!existsSync(moc)) return `${relative(LIVE2D, file)} names a moc3 that isn't there`;
  const version = readFileSync(moc)[4];
  return version >= 1 && version <= 5 ? file : `${relative(LIVE2D, moc)} is moc3 v${version}, which the public Core 5.1 can't load`;
}

const url = (from, to) => relative(from, to).split(/[\\/]/).join(posix.sep);
const python = join(ROOT, "tmp/kokoro/venv/bin/python");
const py = existsSync(python) ? python : "python3";

rmSync(join(BUILD, "rigs"), { recursive: true, force: true });
const index = { agents: [], models: {} };

for (const [agent, a] of Object.entries(ASSIGNMENTS)) {
  const model3Path = sourceFor(a);
  if (!model3Path.endsWith(".model3.json")) {
    console.log(`${agent}: ${model3Path}; no 2D model for her.`);
    continue;
  }
  const settings = JSON.parse(readFileSync(model3Path, "utf8"));
  const srcDir = dirname(model3Path);
  const outDir = join(BUILD, "rigs", agent);
  mkdirSync(outDir, { recursive: true });
  const refs = settings.FileReferences;
  const back = (file) => (file ? url(outDir, join(srcDir, file)) : file);

  let textures = refs.Textures.map(back);
  if (!STOCK) {
    const meshPath = join(outDir, "mesh.json");
    writeFileSync(meshPath, JSON.stringify(await dumpModel(model3Path)));
    const sources = refs.Textures.map((t) => join(srcDir, t));
    const run = spawnSync(
      py,
      ["-I", join(ROOT, "tools/live2d/live2d_mesh_recolor.py"), a.mesh[0], a.mesh[1], String(a.texture), meshPath, join(outDir, "textures"), ...sources],
      { stdio: "inherit" },
    );
    if (run.status !== 0) console.warn(`${agent}: recolour failed; using the original textures.`);
    else textures = refs.Textures.map((_t, i) => `textures/texture_${String(i).padStart(2, "0")}.png`);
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
  index.agents.push(agent);
  index.models[agent] = { url: `build/rigs/${agent}/${agent}.model3.json`, rig: a.rig };
  console.log(`${agent}: ${relative(MODELS, model3Path)} as rig "${a.rig}"${STOCK ? " (as shipped)" : ` (recoloured: ${a.mesh.join(" → ")})`}`);
}

mkdirSync(BUILD, { recursive: true });
writeFileSync(join(BUILD, "index.json"), JSON.stringify(index, null, 2));
console.log(`2D cast: ${index.agents.length ? index.agents.join(", ") : "none"} (build/index.json).`);
