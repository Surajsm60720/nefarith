// Bring third-party Live2D models into assets/vrm/live2d/models/ (gitignored) and report what's inside.
//
//   npm run live2d:import              every zip in assets/vrm/live2d/models/ or assets/vrm/live2d/,
//                                      and every model folder in models/ that has no report.json yet
//   npm run live2d:import -- <path>…   specific zips or folders
//
// A zip (untrusted) is unpacked into its own new folder models/<slug>/; a folder that is already in
// place is only inspected. Either way a report.json lists the model files, texture sizes,
// expressions, VTube Studio hotkeys, and whether the moc3 loads with the public Cubism Core.
// Extraction and inspection are done by tools/live2d/live2d_import.py; nothing from a model is run.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const LIVE2D = join(ROOT, "assets/vrm/live2d");
const MODELS = join(LIVE2D, "models");
const list = (dir) => (existsSync(dir) ? readdirSync(dir).map((f) => join(dir, f)) : []);
const targets = process.argv.slice(2).length
  ? process.argv.slice(2).map((p) => resolve(p))
  : [
      ...[MODELS, LIVE2D].flatMap(list).filter((f) => f.toLowerCase().endsWith(".zip")),
      ...list(MODELS).filter((f) => statSync(f).isDirectory() && !existsSync(join(f, "report.json"))),
    ];
if (!targets.length) {
  console.log("Nothing new: no zips, and every folder in assets/vrm/live2d/models/ has a report.json.");
  process.exit(0);
}
const python = join(ROOT, "tmp/kokoro/venv/bin/python");
const run = spawnSync(existsSync(python) ? python : "python3", ["-I", join(ROOT, "tools/live2d/live2d_import.py"), MODELS, ...targets], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
