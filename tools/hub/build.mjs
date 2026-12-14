// Bundle the hub into dist/hub/index.mjs, so it runs on plain node: no tsx wrapper process and no
// transform cache in memory. Packages stay in node_modules (not bundled). Takes well under a second;
// the Mac app runs it before every hub start, so the bundle is never older than the source.
//
//   node tools/hub/build.mjs          # build
//   node --enable-source-maps dist/hub/index.mjs   # run (npm start does both); stack traces name apps/hub/*.ts
//
// Development keeps tsx (npm run dev:server), which reloads on save.
import { build } from "esbuild";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const started = Date.now();
await build({
  entryPoints: [resolve(root, "apps/hub/index.ts")],
  outfile: resolve(root, "dist/hub/index.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  packages: "external",
  sourcemap: "linked",
  sourcesContent: false,
  logLevel: "warning",
  // config.ts finds the repo two folders up from its own file: dist/hub/ keeps that true.
});
console.log(`Hub built in ${Date.now() - started} ms: dist/hub/index.mjs`);
