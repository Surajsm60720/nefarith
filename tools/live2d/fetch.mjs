// Fetch the Live2D runtime the 2D stage needs into assets/vrm/live2d/vendor/ (gitignored):
// the Cubism Core for Web and the Cubism Web Framework, built into one ES module.
//
//   npm run live2d:fetch            fetch what's missing
//   npm run live2d:fetch -- --force fetch everything again
//   npm run live2d:fetch -- --accept-core-update
//                                   accept a Cubism Core whose checksum differs
//                                   from the tested build (otherwise it's refused)
//
// Neither is committed: the Core is under the Live2D Proprietary Software License and the
// framework under the Live2D Open Software License. The hub and the dev server serve
// assets/vrm/ at /vrm/, so the stage loads them from /vrm/live2d/vendor/.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = join(ROOT, "assets/vrm/live2d/vendor");
const force = process.argv.includes("--force");
const acceptCore = process.argv.includes("--accept-core-update");

// Pinned sources. The framework is 5-r.4, not the newer 5-r.5: 5-r.5 is built
// for Cubism Core 6, but the Core Live2D serves for the web is 5.1, whose API
// 5-r.4 matches (5-r.5 fails in CubismMoc.create against it).
const FRAMEWORK_COMMIT = "677c50313e04b8fe73186e7489ec20c71e30f310"; // tag 5-r.4
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
// Live2D serves the Core unversioned; this is the build the stage was tested with (Dec 2026).
const CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f";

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

mkdirSync(OUT, { recursive: true });
await fetchCore();
await buildFramework();
writeFileSync(
  join(OUT, "README.txt"),
  [
    "Fetched by `npm run live2d:fetch`. Do not commit or share these files.",
    "Cubism Core: Live2D Proprietary Software License. Cubism Web Framework: Live2D Open Software License.",
    "",
  ].join("\n"),
);
console.log(`Done: ${OUT}`);
