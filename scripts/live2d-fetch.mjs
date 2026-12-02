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
// The Haru zip, every file taken from it, and the Core are checked against pinned SHA-256 sums on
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
const FRAMEWORK_COMMIT = "677c50313e04b8fe73186e7489ec20c71e30f310"; // tag 5-r.4
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
// Live2D serves the Core unversioned; this is the build the stage was tested with (Dec 2026).
const CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f";

// The standard Haru (twin tails, one-piece dress, arm-change pose) from Live2D's
// sample-data page; https://cubism.live2d.com/sample-data/js/download.js maps
// "haru" to this zip. Not the CubismWebSamples "Haru", which is the greeter.
const HARU_ZIP_URL = "https://cubism.live2d.com/sample-data/bin/haru/haru_ja.zip";
const HARU_ZIP_SHA256 = "3686daa9ed014d0d56c623ef66ba85132fbee3558d2e3e34a154d833c86cebdd";
const EPSILON_ZIP_URL = "https://cubism.live2d.com/sample-data/bin/epsilon/epsilon_ja.zip";
const EPSILON_ZIP_SHA256 = "a2e4d747bb0fca4f5920637ac8acc350b08c46e3275344a273cb9c37d405f9e1";
const EPSILON_FILES = {
  "Epsilon.1024/texture_00.png": "d97e575caa2f5c0a44b124ab55fded9cb8183b0206c8be3d8f4c7e53a2f59887",
  "Epsilon.1024/texture_01.png": "5d00e2c5a06630525e5b18467eadf7edd3a14c51a1b0ab07fe29667a1ca74625",
  "Epsilon.1024/texture_02.png": "cfebaa0f3b9f85d71950273af75bf85193158e3031c51dd461358c8df6920fd6",
  "Epsilon.cdi3.json": "b3bff9e15ae7e1f3c6feec80e448a61e9d50a74403d6d6fb5f738cda4ee1a5ea",
  "Epsilon.moc3": "7546feaa1f7ce8e95ee7f287d223deb1ac8f532fc065517c50e8fcedbf032a72",
  "Epsilon.model3.json": "60af1776ef48f1742910d74ae0c27376f90fd9c740fee56e1cdaeb2971d586ae",
  "Epsilon.physics3.json": "57b15e55f96f8fd5ce1ad1e2c971d2e8c2ca5cbed36d5c5dc29e195992992150",
  "expressions/Angry.exp3.json": "d0aa3da9d7219ea89be995bed05375f25760233065d7b02bcda92b272609d581",
  "expressions/Blushing.exp3.json": "1a89579c7828f1bab8d245d8e9bbb67265ea84c1d9a748b9ac97f2c4743a2c04",
  "expressions/f01.exp3.json": "db6e232a3aa41d0e060f68f337c6ddc7bcc5f4df6be2747050bc4142d6b42f4f",
  "expressions/f02.exp3.json": "c071cef07b95c52502d184138b028f45e77b336878963a23a3a5fb1c37cc9261",
  "expressions/Normal.exp3.json": "2082b9a8b3860f52a9ae7abdd76461e8855cf32dffa6dc75e850b2d6a1a4405f",
  "expressions/Sad.exp3.json": "aa5124de441ed9ff25492bc4ae553efd6e523e6d3c777ba177206d9f4d2d767d",
  "expressions/Smile.exp3.json": "b1d5e026b3d8dd5ff987ceff02ed43ef2033b42ff4cc7f3801680854a6690aa5",
  "expressions/Surprised.exp3.json": "a78b51b483cb922b4d7e015bb192364ebf8975371841cf61ef576ccde837db1b"
};

// SHA-256 of each file taken from the zip's runtime/ folder (voice clips and the
// editor sources .cmo3/.can3 are left out).
const HARU_FILES = {
  "expressions/Angry.exp3.json": "42c84cf00f6b8e60f4214cb1e69be3e325c9b639b340932d98e179af651b507e",
  "expressions/Blushing.exp3.json": "9ec55a2e4dd87a2458174face2f464d9f774e3d5522fe4916a1c40ea67a16273",
  "expressions/Normal.exp3.json": "362d5b94abcc9683714653e91857b5db39b723efab0fc8d7d81eaaed8d565165",
  "expressions/Sad.exp3.json": "8d757dde262dc23b4fb3d66dbfea2351fdffa0119d0216509dfd5ac38a3fef37",
  "expressions/Smile.exp3.json": "a50c3769bf917f368cf30c326bebbb76171956b519ad73fda4c3f04c34230c0b",
  "expressions/Surprised.exp3.json": "5bf7d4189d709e42cdd5bc18f14f49b001ae17b291bc0ea7490553cb501348c6",
  "expressions/f01.exp3.json": "7e3385b8689f771371dbeb6181cbca8b58c588e62cb1909d21c8dd164d7e53b8",
  "expressions/f02.exp3.json": "0a9fab76f4d7ff8ab5dc3328912d6566e93411f2519406bd487f0e362abf2d74",
  "haru.1024/texture_00.png": "42a924c06662af0c179b11f007b3b05dbd8b4d4d6df5218935c46ddd235148d9",
  "haru.1024/texture_01.png": "4e23c466ff07ecfb7fc287191535e1618d78fb890d04a7f02bb058517b80d2c4",
  "haru.1024/texture_02.png": "191693bb7d57c321f10ed91a429af8a6d53d4487634e977ff9be25209a10b487",
  "haru.cdi3.json": "9020afaf32e48994dfe6500c3eb8da25b4e6870a352116d5b965fc49bbf1ed60",
  "haru.moc3": "6b1076c2ca8bcc18f680c13c8cb76c713f1a64c5d3767a71c73dc5107c618149",
  "haru.model3.json": "3e567677bb27353969291fd76027dfc9aec5f1bf09575c77de306b54db756245",
  "haru.physics3.json": "e1a7f488ca1e1885dc06591672d6675aac08ab6296310eb5c7a6e11a8c7c5a1e",
  "haru.pose3.json": "bd0a8e27a1081581cc7286e1d7dbc307712ecc43e9d4679eca8ac8dd0053c883",
  "motion/haru_idle_01.motion3.json": "dc81db6a0a384bf872ae11950d70a295260abaf39a8fff10d47a5400c7f500a0",
  "motion/haru_idle_02.motion3.json": "d23f4bf3f0589e5356ec619088a610e22e3cd41ed9ab50f925807873cc2cf373",
  "motion/haru_idle_03.motion3.json": "4aef844452d13880db1dec556abbc22106f391b455d04e3d5a768117ce9a0487",
  "motion/haru_m_01.motion3.json": "f347ec018edf26a9a1470fca92e140b48d65b9234a7baef043130b0c58ec47da",
  "motion/haru_m_02.motion3.json": "249b3c954b0e97b2173acf666c8bf3d3055ad865d04bc1bc4c0c85d0313ec7b6",
  "motion/haru_m_03.motion3.json": "62323c99fa7a826beded0ac9daa8ca910f74550fe360d91fbbd011f5af0bab8f",
  "motion/haru_m_04.motion3.json": "93af107c18ca062765edcea2ee048e96f15a56c53443ac2d98eca97984763797",
  "motion/haru_m_05.motion3.json": "2d4ec5dd925ca53cff3113649d9dd59a13d735924b15276b7b981d46647472a5",
  "motion/haru_m_06.motion3.json": "8fe80cd845a0af943ce1fd536ce32c42b7be41bebfcb0c8b7e46f5d3ed966592",
  "motion/haru_m_07.motion3.json": "ed83c06b0c0f35153ce8c023b0cca0b0387a9b0c1ed2cdb19625e8549a33db6e",
  "motion/haru_m_08.motion3.json": "d307c90705629718fc40d86966bf6c2c6a2107f6e210d29f4f0515d63559be08",
  "motion/haru_m_09.motion3.json": "851425d3a4621366e70181e8e7c24dd332a989e9240b2bb00ab77dab4f1508fb",
  "motion/haru_m_10.motion3.json": "593f15f7f41c926cc700d60c27c24ca20119470f14b8589d2e6baad170bf3c2e",
  "motion/haru_normal_01.motion3.json": "b01fa011318db1bda329afe0d525609cf58c635b62adfc74522d01142d2b6c0f",
  "motion/haru_normal_02.motion3.json": "cda48a583c5cef5b1c19c6f779231a2ef3087cf0fd23da4a778d80481e82c0bd",
  "motion/haru_normal_03.motion3.json": "88453aeba362c0a99a3c9df2993cb75ff2812e47e97338be54bd1532337a2c9c",
  "motion/haru_normal_04.motion3.json": "973f3660a29ac29abe0c3ab9bf48a99eb6446f724768e2468c9f0ce561db89ba",
  "motion/haru_normal_05.motion3.json": "79275abca3c7a71ffa2ef2498459b2a758c8986d640baac7dcc0c9b6395fd4e1",
  "motion/haru_normal_06.motion3.json": "9f4a61dcc9b6b86003783de51b87f1f83c2f33eafb5586a5be68c16ecc15dae9",
  "motion/haru_normal_07.motion3.json": "1b5c5cf6d579185985f1228e23f6d03a71124e424da251732207a3a729417fcf",
  "motion/haru_normal_08.motion3.json": "b2b57376c012c407897bf6734b34bf7e94d185c8203824cdc1b7d013753e648e",
  "motion/haru_normal_09.motion3.json": "3fc51fb014d25b288d6f9592c9887355919c241607fc785294c16a4aaae9bf35",
  "motion/haru_normal_10.motion3.json": "4fad712b00cf5d7d28cf7cbc24f38db0ed027caf09238237b77b486c8bbb4b05",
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

/** Live2D's sample models: zip URL and checksum, where its runtime sits in the zip, and each runtime file's checksum. */
const SAMPLES = {
  haru: { label: "Haru", url: HARU_ZIP_URL, sha256: HARU_ZIP_SHA256, runtime: "runtime/", files: HARU_FILES, model3: "haru.model3.json" },
  // Epsilon (Amy's 2D model): a Live2D original under the same Free Material License and
  // Sample Data Terms as Haru. The PRO runtime (expressions incl. tears); motions, editor
  // sources and the free variant are left in the zip.
  epsilon: { label: "Epsilon", url: EPSILON_ZIP_URL, sha256: EPSILON_ZIP_SHA256, runtime: "epsilon_pro/runtime/", files: EPSILON_FILES, model3: "Epsilon.model3.json" },
};

function sampleIntact(dir, files) {
  return Object.entries(files).every(([file, expected]) => {
    const target = join(dir, file);
    return existsSync(target) && sha256(readFileSync(target)) === expected;
  });
}

async function fetchSample(id) {
  const sample = SAMPLES[id];
  const dir = join(OUT, id);
  // The greeter Haru this folder used to hold (CubismWebSamples) is removed with anything stale.
  if (!force && sampleIntact(dir, sample.files) && !existsSync(join(dir, "Haru.2048"))) {
    console.log(`${sample.label}: already here`);
  } else {
    const work = mkdtempSync(join(tmpdir(), `live2d-${id}-`));
    try {
      const zip = join(work, "sample.zip");
      const data = await download(sample.url);
      if (sha256(data) !== sample.sha256) throw new Error(`${sample.label}: the downloaded zip doesn't match its pinned checksum; refusing it.`);
      writeFileSync(zip, data);
      const unpacked = join(work, "unpacked");
      mkdirSync(unpacked);
      const files = Object.keys(sample.files).map((file) => sample.runtime + file);
      const unzip = spawnSync("unzip", ["-q", "-o", zip, ...files, "-d", unpacked], { stdio: "inherit" });
      if (unzip.status !== 0) throw new Error(`${sample.label}: could not unpack the zip`);
      for (const [file, expected] of Object.entries(sample.files)) {
        if (sha256(readFileSync(join(unpacked, sample.runtime, file))) !== expected) throw new Error(`${sample.label}: ${file} doesn't match its pinned checksum.`);
      }
      rmSync(dir, { recursive: true, force: true });
      if (id === "haru") rmSync(join(OUT, "nef-haru"), { recursive: true, force: true });
      cpSync(join(unpacked, sample.runtime), dir, { recursive: true });
      console.log(`${sample.label}: fetched ${Object.keys(sample.files).length} files`);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
  return JSON.parse(readFileSync(join(dir, sample.model3), "utf8"));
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

/**
 * One texture set per companion (palettes in web/src/live2d/palettes.json),
 * all sharing the one Haru runtime: each cast/<id>/haru.model3.json points its
 * moc, physics, pose and expressions back at ../../haru/. cast/index.json lists
 * the companions that have a 2D set, so the app knows whom to offer it for.
 */
function recolour(settings) {
  const python = join(ROOT, "tmp/kokoro/venv/bin/python");
  const palettes = join(ROOT, "web/src/live2d/palettes.json");
  const ids = Object.keys(JSON.parse(readFileSync(palettes, "utf8"))).filter((id) => !id.startsWith("$"));
  const cast = join(OUT, "cast");
  // The single-companion layout from before the cast had sets.
  rmSync(join(OUT, "nef-haru"), { recursive: true, force: true });
  const run = spawnSync(
    existsSync(python) ? python : "python3",
    ["-I", join(ROOT, "scripts/live2d_recolor.py"), join(OUT, "haru/haru.1024"), palettes, cast, ...ids],
    { stdio: "inherit" },
  );
  if (run.status !== 0) {
    rmSync(join(cast, "index.json"), { force: true });
    console.warn("Recolour failed (needs Python with Pillow and numpy); only the stock Haru is available.");
    return;
  }
  // The stage drives Haru procedurally; motions and their sounds aren't loaded.
  const { Motions: _motions, ...refs } = settings.FileReferences;
  const back = (file) => (file ? `../../haru/${file}` : file);
  for (const id of ids) {
    const model = {
      ...settings,
      FileReferences: {
        ...refs,
        Moc: back(refs.Moc),
        Textures: refs.Textures.map((file) => `textures/${file.split("/").pop()}`),
        Physics: back(refs.Physics),
        Pose: back(refs.Pose),
        DisplayInfo: back(refs.DisplayInfo),
        // The stock settings don't list expressions; the stage reads Blushing for blush.
        Expressions: ["Angry", "Blushing", "Normal", "Sad", "Smile", "Surprised", "f01", "f02"].map((name) => ({
          Name: name,
          File: back(`expressions/${name}.exp3.json`),
        })),
      },
    };
    save(join(cast, id, "haru.model3.json"), JSON.stringify(model, null, 2));
  }
  save(join(cast, "index.json"), JSON.stringify({ agents: ids }, null, 2));
  console.log(`Cast: ${ids.join(", ")}`);
}

mkdirSync(OUT, { recursive: true });
const settings = await fetchSample("haru");
await fetchSample("epsilon");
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
