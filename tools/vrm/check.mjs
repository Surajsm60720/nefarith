// Check each companion's VRM against what the stage needs and the size budget.
// Usage: npm run vrm:check [-- path/to/file.vrm ...]
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../..");
const CAST = { nef: "Nef", yuri: "Yuri", capella: "Ellie", amethyst: "Amy", sonora: "Sunny" };

/** Budget that keeps a model loading in about a second, iPhone Safari included. */
const BUDGET = { mb: 12, triangles: 45_000, texturePx: 2048, materials: 16 };
/** What the stage drives: mood, blinking, and vowel lip sync. */
const NEEDED = ["blink", "happy", "relaxed", "sad", "aa", "ee", "ih", "oh", "ou"];

function pngSize(bytes) {
  if (bytes.length > 24 && bytes.readUInt32BE(0) === 0x89504e47) return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  return null;
}

function jpegSize(bytes) {
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    const marker = bytes[i + 1];
    const len = bytes.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc2) return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += 2 + len;
  }
  return null;
}

function inspect(path) {
  const buf = readFileSync(path);
  if (buf.toString("ascii", 0, 4) !== "glTF") throw new Error("not a GLB/VRM file");
  const jsonLength = buf.readUInt32LE(12);
  const json = JSON.parse(buf.toString("utf8", 20, 20 + jsonLength));
  const binStart = 20 + jsonLength + 8;
  const ext = json.extensions ?? {};
  const vrm1 = ext.VRMC_vrm;
  const vrm0 = ext.VRM;

  let triangles = 0;
  for (const mesh of json.meshes ?? []) {
    for (const prim of mesh.primitives ?? []) {
      if (prim.indices !== undefined) triangles += Math.floor(json.accessors[prim.indices].count / 3);
    }
  }

  const textures = (json.images ?? []).map((image) => {
    const view = json.bufferViews?.[image.bufferView];
    if (!view) return null;
    const bytes = buf.subarray(binStart + (view.byteOffset ?? 0), binStart + (view.byteOffset ?? 0) + view.byteLength);
    return pngSize(bytes) ?? jpegSize(bytes);
  });

  let expressions = [];
  if (vrm1) {
    expressions = Object.keys(vrm1.expressions?.preset ?? {});
  } else if (vrm0) {
    // VRM 0.x names: a/i/u/e/o, joy/fun/sorrow.
    const map = { a: "aa", i: "ih", u: "ou", e: "ee", o: "oh", joy: "happy", fun: "relaxed", sorrow: "sad", blink: "blink" };
    expressions = (vrm0.blendShapeMaster?.blendShapeGroups ?? []).map((g) => map[g.presetName] ?? g.presetName);
  }

  return {
    version: vrm1 ? "VRM 1.0" : vrm0 ? "VRM 0.x" : "not VRM",
    mb: statSync(path).size / 1024 / 1024,
    triangles,
    materials: (json.materials ?? []).length,
    largestTexture: Math.max(0, ...textures.filter(Boolean).flat()),
    textureCount: textures.length,
    springChains: (ext.VRMC_springBone?.springs ?? vrm0?.secondaryAnimation?.boneGroups ?? []).length,
    missing: NEEDED.filter((name) => !expressions.includes(name)),
    meta: vrm1?.meta ?? vrm0?.meta ?? {},
  };
}

const args = process.argv.slice(2);
const files = args.length
  ? args.map((file) => [basename(file, ".vrm"), resolve(file)])
  : Object.keys(CAST).map((id) => [id, resolve(ROOT, "assets/vrm", `${id}.vrm`)]);

let problems = 0;
for (const [id, path] of files) {
  const name = CAST[id] ?? id;
  if (!existsSync(path)) {
    console.log(`\n${name}: no file yet (${path.replace(`${ROOT}/`, "")})`);
    continue;
  }
  let r;
  try {
    r = inspect(path);
  } catch (error) {
    console.log(`\n${name}: can't read it — ${error.message}`);
    problems += 1;
    continue;
  }
  const notes = [];
  if (r.version === "not VRM") notes.push("Not a VRM: export with File → Export as VRM.");
  if (r.version === "VRM 0.x") notes.push("VRM 0.x works, but export as VRM 1.0 for better expressions.");
  if (r.mb > BUDGET.mb) notes.push(`${r.mb.toFixed(1)} MB is heavy: lower texture resolution to 2048 and reduce polygons on export.`);
  if (r.triangles > BUDGET.triangles) notes.push(`${r.triangles.toLocaleString()} triangles: use "Reduce polygons" on export (aim ≤ ${BUDGET.triangles.toLocaleString()}).`);
  if (r.largestTexture > BUDGET.texturePx) notes.push(`A ${r.largestTexture}px texture: set the texture atlas to 2048 on export.`);
  if (r.materials > BUDGET.materials) notes.push(`${r.materials} materials: use "Reduce materials" on export (aim ≤ ${BUDGET.materials}).`);
  if (r.missing.length) notes.push(`Missing expressions the stage uses: ${r.missing.join(", ")}. Leave expressions on when exporting.`);
  problems += notes.length;
  console.log(`\n${name} (${id}.vrm): ${r.version}, ${r.mb.toFixed(1)} MB, ${r.triangles.toLocaleString()} triangles, ${r.materials} materials, ${r.textureCount} textures (largest ${r.largestTexture}px), ${r.springChains} hair/cloth physics chains`);
  if (r.meta.authors || r.meta.author) console.log(`  by ${[].concat(r.meta.authors ?? r.meta.author).join(", ")}`);
  console.log(notes.length ? notes.map((note) => `  ✗ ${note}`).join("\n") : "  ✓ Ready for the stage.");
}
console.log(problems ? `\n${problems} thing(s) to fix.` : "\nAll present models are within budget.");
