// Fetch Live2D's sample model Haru, the Cubism Core, and the Cubism Web
// Framework into assets/vrm/live2d/ (gitignored), build the framework into one
// ES module, then recolour Haru toward Nef's palette.
//
//   npm run live2d:fetch            fetch what's missing, then recolour
//   npm run live2d:fetch -- --force fetch everything again
//
// Nothing here is committed: Haru is Live2D's material under the Free Material
// License and Sample Data Terms (no redistribution), and the Core is under the
// Live2D Proprietary Software License. The hub and the dev server already serve
// assets/vrm/ at /vrm/, so the stage loads them from /vrm/live2d/.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = join(ROOT, "assets/vrm/live2d");
const force = process.argv.includes("--force");

// Pinned sources. The framework is 5-r.4, not the newer 5-r.5: 5-r.5 is built
// for Cubism Core 6, but the Core Live2D serves for the web is 5.1, whose API
// 5-r.4 matches (5-r.5 fails in CubismMoc.create against it).
const SAMPLES_COMMIT = "b1de66b0b1f1cb881d95fb6158622aeb6a2827bd";
const FRAMEWORK_COMMIT = "677c50313e04b8fe73186e7489ec20c71e30f310"; // tag 5-r.4
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
// Live2D serves the Core unversioned; this is the build the stage was tested with (Dec 2026).
const CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f";

const HARU_BASE = `https://raw.githubusercontent.com/Live2D/CubismWebSamples/${SAMPLES_COMMIT}/Samples/Resources/Haru/`;
const HARU_FILES = [
  "Haru.moc3",
  "Haru.model3.json",
  "Haru.physics3.json",
  "Haru.pose3.json",
  "Haru.cdi3.json",
  "Haru.userdata3.json",
  "Haru.2048/texture_00.png",
  "Haru.2048/texture_01.png",
  ...Array.from({ length: 8 }, (_, i) => `expressions/F0${i + 1}.exp3.json`),
  "motions/haru_g_idle.motion3.json",
  "motions/haru_g_m15.motion3.json",
];

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return Buffer.from(await res.arrayBuffer());
}

function save(path, data) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
}

async function fetchHaru() {
  const dir = join(OUT, "haru");
  let fetched = 0;
  for (const file of HARU_FILES) {
    const target = join(dir, file);
    if (!force && existsSync(target)) continue;
    save(target, await download(HARU_BASE + file));
    fetched += 1;
  }
  const settings = JSON.parse(readFileSync(join(dir, "Haru.model3.json"), "utf8"));
  console.log(`Haru: ${fetched ? `fetched ${fetched} files` : "already here"} (CubismWebSamples@${SAMPLES_COMMIT.slice(0, 7)})`);
  return settings;
}

async function fetchCore() {
  const target = join(OUT, "core/live2dcubismcore.min.js");
  if (force || !existsSync(target)) save(target, await download(CORE_URL));
  const sha = createHash("sha256").update(readFileSync(target)).digest("hex");
  if (sha !== CORE_SHA256) {
    console.warn(`Cubism Core: checksum differs from the tested build (${sha.slice(0, 12)}…). Live2D may have updated it; check the stage still loads.`);
  } else {
    console.log("Cubism Core: ok");
  }
}

/** Download the framework at the pinned commit and bundle the parts the stage uses into one ES module. */
async function buildFramework() {
  const target = join(OUT, "framework/framework.mjs");
  if (!force && existsSync(target)) {
    console.log("Cubism Web Framework: already built");
    return;
  }
  const work = mkdtempSync(join(tmpdir(), "live2d-fw-"));
  try {
    const src = join(work, "download");
    const gen = join(work, "entry");
    mkdirSync(src);
    mkdirSync(gen);
    const tarball = join(work, "framework.tar.gz");
    writeFileSync(tarball, await download(`https://codeload.github.com/Live2D/CubismWebFramework/tar.gz/${FRAMEWORK_COMMIT}`));
    const untar = spawnSync("tar", ["-xzf", tarball, "-C", src, "--strip-components=1"], { stdio: "inherit" });
    if (untar.status !== 0) throw new Error("Could not unpack the framework");

    const fw = (path) => JSON.stringify(join(src, "src", path));
    const entry = join(gen, "entry.ts");
    writeFileSync(
      entry,
      [
        `export { CubismFramework, Option, LogLevel } from ${fw("live2dcubismframework.ts")};`,
        `export { CubismUserModel } from ${fw("model/cubismusermodel.ts")};`,
        `export { CubismModelSettingJson } from ${fw("cubismmodelsettingjson.ts")};`,
        `export { CubismMatrix44 } from ${fw("math/cubismmatrix44.ts")};`,
        "",
      ].join("\n"),
    );
    const { build } = await import("vite");
    await build({
      configFile: false,
      root: gen,
      logLevel: "warn",
      build: {
        outDir: join(OUT, "framework"),
        emptyOutDir: false,
        minify: true,
        target: "es2020",
        lib: { entry, formats: ["es"], fileName: () => "framework.mjs" },
      },
    });
    // 5-r.5 and later load their shaders from files; 5-r.4 has them built in.
    if (existsSync(join(src, "Shaders/WebGL"))) cpSync(join(src, "Shaders/WebGL"), join(OUT, "framework/shaders"), { recursive: true });
    cpSync(join(src, "LICENSE.md"), join(OUT, "framework/LICENSE.md"));
    console.log(`Cubism Web Framework: built (CubismWebFramework@${FRAMEWORK_COMMIT.slice(0, 7)})`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** Nef's version: Haru with recoloured textures; everything else points back at the stock files. */
function recolour(settings) {
  const python = join(ROOT, "tmp/kokoro/venv/bin/python");
  const dir = join(OUT, "nef-haru");
  const run = spawnSync(
    existsSync(python) ? python : "python3",
    ["-I", join(ROOT, "scripts/live2d_recolor.py"), join(OUT, "haru/Haru.2048"), join(dir, "textures")],
    { stdio: "inherit" },
  );
  if (run.status !== 0) {
    console.warn("Recolour failed (needs Python with Pillow and numpy); the stock Haru still works.");
    return;
  }
  // The stage drives Haru procedurally; motions and their sounds aren't fetched for her.
  const { Motions: _motions, ...refs } = settings.FileReferences;
  const back = (file) => (file ? `../haru/${file}` : file);
  const nef = {
    ...settings,
    FileReferences: {
      ...refs,
      Moc: back(refs.Moc),
      Textures: refs.Textures.map((file) => `textures/${file.split("/").pop()}`),
      Physics: back(refs.Physics),
      Pose: back(refs.Pose),
      DisplayInfo: back(refs.DisplayInfo),
      UserData: back(refs.UserData),
      Expressions: refs.Expressions?.map((e) => ({ ...e, File: back(e.File) })),
    },
  };
  save(join(dir, "nef-haru.model3.json"), JSON.stringify(nef, null, 2));
  console.log("Nef-Haru: recoloured");
}

mkdirSync(OUT, { recursive: true });
const settings = await fetchHaru();
await fetchCore();
await buildFramework();
recolour(settings);
writeFileSync(
  join(OUT, "README.txt"),
  [
    "Fetched by `npm run live2d:fetch`. Do not commit or share these files.",
    "Haru: Live2D sample data (Free Material License + Sample Data Terms). This content uses sample data owned and copyrighted by Live2D Inc.",
    "Cubism Core: Live2D Proprietary Software License. Cubism Web Framework: Live2D Open Software License.",
    "",
  ].join("\n"),
);
console.log(`Done: ${OUT}`);
