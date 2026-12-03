import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The 2D models' texture recolour (tools/live2d/live2d_mesh_recolor.py) runs on the speech server's
// Python venv; point NEF_KOKORO_PYTHON at it when the venv isn't at tmp/kokoro/venv.
const root = resolve(import.meta.dirname, "../../../..");
const python = process.env.NEF_KOKORO_PYTHON || resolve(root, "tmp/kokoro/venv/bin/python");

describe("Live2D mesh recolour", () => {
  it.skipIf(!existsSync(python))("cuts Yuri's fangs back to ordinary teeth and nothing else", () => {
    const run = spawnSync(python, ["-I", "-m", "unittest", "discover", "-s", "tools/live2d", "-p", "test_live2d_mesh_recolor.py"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });
    expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
  }, 120_000);
});
