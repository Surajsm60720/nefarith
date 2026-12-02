// Dump a Live2D model's mesh layout for mesh-aware recolouring: every drawable's id, the
// chain of parts it sits in (ids and cdi3 names), texture index, UVs and triangles.
//
//   node scripts/live2d-mesh-dump.mjs <model3.json> <out.json>
//
// Runs the fetched Cubism Core (assets/vrm/live2d/vendor/core/) in Node on the model's moc3. The
// moc3 is data to the Core, not code; nothing from the model folder is executed.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const CORE = join(ROOT, "assets/vrm/live2d/vendor/core/live2dcubismcore.min.js");

export async function loadCore() {
  if (!globalThis.Live2DCubismCore) {
    globalThis.window ??= globalThis;
    globalThis.document ??= { currentScript: { src: "" } };
    const log = console.log;
    console.log = () => {}; // the Core prints its version on load
    (0, eval)(readFileSync(CORE, "utf8"));
    console.log = log;
  }
  // The Core's runtime finishes initialising on the next tick.
  for (let i = 0; i < 100; i += 1) {
    try {
      globalThis.Live2DCubismCore.Version.csmGetVersion();
      return globalThis.Live2DCubismCore;
    } catch {
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  throw new Error("Cubism Core didn't initialise");
}

export async function dumpModel(model3Path) {
  const C = await loadCore();
  const settings = JSON.parse(readFileSync(model3Path, "utf8"));
  const base = dirname(model3Path);
  const refs = settings.FileReferences;
  const buf = readFileSync(join(base, refs.Moc));
  const moc = C.Moc.fromArrayBuffer(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  if (!moc) throw new Error(`${refs.Moc}: the Core rejected the moc3`);
  const model = C.Model.fromMoc(moc);
  model.update();
  const names = new Map();
  if (refs.DisplayInfo) {
    try {
      const cdi = JSON.parse(readFileSync(join(base, refs.DisplayInfo), "utf8"));
      for (const p of cdi.Parts ?? []) names.set(p.Id, p.Name);
    } catch {
      // No display names: parts go by id only.
    }
  }
  const p = model.parts;
  const parts = Array.from({ length: p.count }, (_, i) => ({ id: p.ids[i], name: names.get(p.ids[i]) ?? "", parent: p.parentIndices[i] }));
  const chain = (index) => {
    const out = [];
    for (let i = index; i >= 0 && out.length < 32; i = parts[i].parent) out.push(i);
    return out;
  };
  const d = model.drawables;
  const drawables = Array.from({ length: d.count }, (_, i) => ({
    id: d.ids[i],
    parts: chain(d.parentPartIndices[i]).map((j) => parts[j].id),
    partNames: chain(d.parentPartIndices[i]).map((j) => parts[j].name),
    texture: d.textureIndices[i],
    order: d.drawOrders[i],
    opacity: +d.opacities[i].toFixed(3),
    uvs: Array.from(d.vertexUvs[i], (v) => +v.toFixed(5)),
    indices: Array.from(d.indices[i]),
  }));
  model.release();
  moc._release();
  return { textures: refs.Textures, parts, drawables };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [model3, out] = process.argv.slice(2);
  if (!model3 || !out) {
    console.error("usage: node scripts/live2d-mesh-dump.mjs <model3.json> <out.json>");
    process.exit(1);
  }
  const dump = await dumpModel(resolve(model3));
  writeFileSync(out, JSON.stringify(dump));
  console.log(`${dump.drawables.length} drawables, ${dump.parts.length} parts, ${dump.textures.length} textures`);
}
