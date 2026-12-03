import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "vitest";
import assert from "node:assert/strict";

// The delivery DSP lives with the speech server (services/voice/dsp.py). Its
// tests need the server's Python venv; point NEF_KOKORO_PYTHON at it when the
// venv isn't at tmp/kokoro/venv.
const root = resolve(import.meta.dirname, "../..");
const python = process.env.NEF_KOKORO_PYTHON || resolve(root, "tmp/kokoro/venv/bin/python");

describe("speech delivery DSP", () => {
  it.skipIf(!existsSync(python))("streams pitch, pace and volume without seams, drift or clipping", () => {
    const run = spawnSync(python, ["-I", "-m", "unittest", "discover", "-s", "services/voice", "-p", "test_*.py"], {
      cwd: root,
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  }, 120_000);
});
