// Unpack third-party Live2D model zips (untrusted) and report what's inside.
// Scans assets/vrm/live2d/incoming/*.zip and assets/vrm/live2d/*.zip, or takes zip paths as arguments.
// Each lands in assets/vrm/live2d/imported/<slug>/original/ (gitignored) with a report.json.
// Extraction and inspection are done by scripts/live2d_import.py; nothing from an archive is run.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const LIVE2D = join(ROOT, "assets/vrm/live2d");
const zips = process.argv.slice(2).length
  ? process.argv.slice(2).map((p) => resolve(p))
  : [join(LIVE2D, "incoming"), LIVE2D].flatMap((dir) =>
      existsSync(dir) ? readdirSync(dir).filter((f) => f.toLowerCase().endsWith(".zip")).map((f) => join(dir, f)) : [],
    );
if (!zips.length) {
  console.log("No zips in assets/vrm/live2d/incoming/ or assets/vrm/live2d/.");
  process.exit(0);
}
const python = join(ROOT, "tmp/kokoro/venv/bin/python");
const run = spawnSync(existsSync(python) ? python : "python3", ["-I", join(ROOT, "scripts/live2d_import.py"), join(LIVE2D, "imported"), ...zips], {
  stdio: "inherit",
});
process.exit(run.status ?? 1);
