// Fetch Live2D's sample model Haru, the Cubism Core, and the Cubism Web
// Framework into assets/vrm/live2d/ (gitignored), build the framework into one
// ES module, then recolour Haru toward Nef's palette.
//
//   npm run live2d:fetch            fetch what's missing, then recolour
//   npm run live2d:fetch -- --force fetch everything again
//   npm run live2d:fetch -- --accept-core-update
//                                   accept a Cubism Core whose checksum differs
//                                   from the tested build (otherwise it's refused)
//
// Every Haru file and the Core are checked against pinned SHA-256 sums on
// every run, including files already on disk; a mismatch stops the script.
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
const acceptCore = process.argv.includes("--accept-core-update");

// Pinned sources. The framework is 5-r.4, not the newer 5-r.5: 5-r.5 is built
// for Cubism Core 6, but the Core Live2D serves for the web is 5.1, whose API
// 5-r.4 matches (5-r.5 fails in CubismMoc.create against it).
const SAMPLES_COMMIT = "b1de66b0b1f1cb881d95fb6158622aeb6a2827bd";
const FRAMEWORK_COMMIT = "677c50313e04b8fe73186e7489ec20c71e30f310"; // tag 5-r.4
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
// Live2D serves the Core unversioned; this is the build the stage was tested with (Dec 2026).
const CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f";

const HARU_BASE = `https://raw.githubusercontent.com/Live2D/CubismWebSamples/${SAMPLES_COMMIT}/Samples/Resources/Haru/`;
// SHA-256 of each Haru file at SAMPLES_COMMIT.
const HARU_FILES = {
  "Haru.moc3": "aa59f7a3dc3b30b23b5f10afd9192ed755e4d01dc9a12442d99b972a418e2543",
  "Haru.model3.json": "5a41969802b8f9019ca731b07d918fc137e6a61eb9943bdd3f532aeaa0936f8c",
  "Haru.physics3.json": "b09a654759a0a0a49998a263757b10f310377adab4b8a281ae5c70902a8a7d1f",
  "Haru.pose3.json": "cd1c1e2c0faac3bf0c42fdf1a4d5a064ebd5e1f2dc4116a9a7c723b948818ef6",
  "Haru.cdi3.json": "f0b7b68e8404fb2a327f77515388f9f2418d038e3eb98a7ecff89818c3dd4e97",
  "Haru.userdata3.json": "6d001365965cdabd9fb36cffa9583c9e3eff20331d791c00064c4f9246ca2893",
  "Haru.2048/texture_00.png": "30fce81e6b2d69fb99e8d1b5f391a6e0240f671095e491e9bbe24ddd7c7f434d",
  "Haru.2048/texture_01.png": "e1e977447ee7e6e347f1b96b9103ae269e6f4e4a8cf38068d161537415cc51c8",
  "expressions/F01.exp3.json": "b143d37d24af8fa5d619e333e791facd87d6396ab75e09fa9051e760f8ff96e7",
  "expressions/F02.exp3.json": "c0bd4f923b12f40f8ad778766cf48a260054ff346156aaee062dcad788053063",
  "expressions/F03.exp3.json": "cdea71773205e6299155820c12afe20c15dcf53f0e73da7a30c364fe5d16d38c",
  "expressions/F04.exp3.json": "354c58609b64a74daf8d7e37b4d28a365548aa5ba1bf941ec4d8db4bd3bb43bd",
  "expressions/F05.exp3.json": "4f43af57229467492fab13a88f600b741f42887493e993b6ec9f558688d2dcea",
  "expressions/F06.exp3.json": "1bf9ad6a640b8009d429d883718b2bf2d0091b380c63ca1c65326bdbc17105aa",
  "expressions/F07.exp3.json": "77e3b941e2525aff0308ed82998e6b4356c896e97d9411c528f98fd4a753d685",
  "expressions/F08.exp3.json": "be652831b79458fd3f9d55b28c15b0e93d551dd730c5e1053e23d238fe879a21",
  "motions/haru_g_idle.motion3.json": "8a4fac459abf35dfb049188e4330d485a9fce54ae6111625f4ffae4d9b03abfb",
  "motions/haru_g_m15.motion3.json": "4383147bd61a7bd2d990591512bfe29eea743f93868e8679ffed16e588628088",
};

// What the bundled framework exports. Changing this list rebuilds the bundle.
const FRAMEWORK_EXPORTS = [
  ["live2dcubismframework.ts", "CubismFramework, Option, LogLevel"],
  ["model/cubismusermodel.ts", "CubismUserModel"],
  ["cubismmodelsettingjson.ts", "CubismModelSettingJson"],
  ["math/cubismmatrix44.ts", "CubismMatrix44"],
  // doStaticRelease frees the shader cache, which holds every GL context it has seen.
  ["rendering/cubismrenderer_webgl.ts", "CubismRenderer_WebGL"],
];
const FRAMEWORK_STAMP = createHash("sha256").update(JSON.stringify([FRAMEWORK_COMMIT, FRAMEWORK_EXPORTS])).digest("hex");

const sha256 = (data) => createHash("sha256").update(data).digest("hex");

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
  for (const [file, expected] of Object.entries(HARU_FILES)) {
    const target = join(dir, file);
    // Files already here are re-checked; a changed one is fetched again.
    if (!force && existsSync(target) && sha256(readFileSync(target)) === expected) continue;
    const data = await download(HARU_BASE + file);
    if (sha256(data) !== expected) throw new Error(`Haru: ${file} doesn't match its pinned checksum; refusing to save it.`);
    save(target, data);
    fetched += 1;
  }
  const settings = JSON.parse(readFileSync(join(dir, "Haru.model3.json"), "utf8"));
  console.log(`Haru: ${fetched ? `fetched ${fetched} files` : "already here"} (CubismWebSamples@${SAMPLES_COMMIT.slice(0, 7)})`);
  return settings;
}

async function fetchCore() {
  const target = join(OUT, "core/live2dcubismcore.min.js");
  const onDisk = existsSync(target) ? sha256(readFileSync(target)) : null;
  if (!force && onDisk === CORE_SHA256) {
    console.log("Cubism Core: ok");
    return;
  }
  // The Core runs same-origin in the app, so an unexpected build is refused unless accepted.
  const data = await download(CORE_URL);
  const sha = sha256(data);
  if (sha !== CORE_SHA256 && !acceptCore) {
    if (onDisk && onDisk !== CORE_SHA256) rmSync(target);
    throw new Error(
      `Cubism Core: checksum ${sha.slice(0, 12)}… differs from the tested build. If Live2D updated it, check its release notes, ` +
        "then rerun with --accept-core-update (and update CORE_SHA256; a Core 6.x needs framework 5-r.5).",
    );
  }
  save(target, data);
  console.log(sha === CORE_SHA256 ? "Cubism Core: ok" : `Cubism Core: accepted new build ${sha}`);
}

/** Download the framework at the pinned commit and bundle the parts the stage uses into one ES module. */
async function buildFramework() {
  const target = join(OUT, "framework/framework.mjs");
  const stamp = join(OUT, "framework/BUILD");
  if (!force && existsSync(target) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === FRAMEWORK_STAMP) {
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
      FRAMEWORK_EXPORTS.map(([file, names]) => `export { ${names} } from ${fw(file)};\n`).join(""),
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
    writeFileSync(stamp, `${FRAMEWORK_STAMP}\n`);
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
