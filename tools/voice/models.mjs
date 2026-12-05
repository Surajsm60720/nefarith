#!/usr/bin/env node
// npm run voices | voices:download | voices:verify
// Runs services/voice/models.py with the voice venv's Python, wherever the repo is.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const home = process.env.NEF_KOKORO_HOME?.trim();
const candidates = [
  process.env.NEF_VOICE_PYTHON?.trim(),
  home ? resolve(home, "venv/bin/python") : undefined,
  resolve(repo, "tmp/kokoro/venv/bin/python"),
].filter(Boolean);
const python = candidates.find((path) => existsSync(path));

if (!python) {
  const shown = relative(process.cwd(), resolve(repo, "tmp/kokoro/venv")) || "tmp/kokoro/venv";
  console.error(`The voice environment isn't set up yet (looked for ${shown}/bin/python).

Set it up once, from the Nefarith folder (Python 3.11 or later):
  python3.11 -m venv tmp/kokoro/venv
  tmp/kokoro/venv/bin/pip install -r services/voice/requirements.lock

Then run this again. On a Mac, the Nefarith app does the same from Settings › Voice.`);
  process.exit(1);
}

const child = spawn(python, ["-I", resolve(repo, "services/voice/models.py"), ...process.argv.slice(2)], {
  cwd: repo,
  stdio: "inherit",
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
