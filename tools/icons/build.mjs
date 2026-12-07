// Build the web icon set from one SVG: favicons, Apple touch icon, PWA icons, and the manifest,
// plus the macOS app icon (apps/macos/Support/AppIcon.icns) from assets/brand/app-icon-macos.svg.
//
//   npm run icons
//
// Sources: apps/web/public/icons/icon.svg (any square SVG) and, optionally, icon-small.svg, a
// simplified drawing for the 16–48 px browser-tab sizes (icon.svg is used when it's absent). To swap
// in the real app icon, replace them (or delete icon-small.svg) and rerun. Colours for the manifest and the full-bleed icons come from the theme
// tokens in apps/web/src/styles.css (--night), so the icon set follows the page.
//
// Rasterising uses the Google Chrome already on this Mac in headless mode (no npm dependency).
// Point CHROME at another Chrome or Chromium binary if it lives elsewhere.
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = resolve(import.meta.dirname, "../..");
const PUBLIC = join(ROOT, "apps/web/public");
const ICONS = join(PUBLIC, "icons");
const SOURCE = join(ICONS, "icon.svg");
const SMALL = join(ICONS, "icon-small.svg");

const styles = readFileSync(join(ROOT, "apps/web/src/styles.css"), "utf8");
const token = (name) => {
  const match = styles.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})\\b`));
  if (!match) throw new Error(`No --${name} colour in apps/web/src/styles.css`);
  return match[1].toLowerCase();
};
const NIGHT = token("night");

/**
 * Each output: size in pixels, and whether it sits on a full-bleed night square (`bleed`, for
 * platforms that mask or don't allow transparency) with the mark scaled to fit their safe zone.
 */
const OUTPUTS = [
  { file: "icons/favicon-16.png", size: 16, small: true },
  { file: "icons/favicon-32.png", size: 32, small: true },
  { file: "icons/favicon-48.png", size: 48, small: true },
  { file: "icons/apple-touch-icon.png", size: 180, bleed: true, scale: 1 },
  { file: "icons/icon-192.png", size: 192 },
  { file: "icons/icon-512.png", size: 512 },
  // Maskable: launchers crop to a circle or squircle inside the central 80%.
  { file: "icons/icon-maskable-512.png", size: 512, bleed: true, scale: 0.84 },
];

function findChrome() {
  const candidates = [
    process.env.CHROME,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].filter(Boolean);
  const found = candidates.find((path) => existsSync(path));
  if (!found) throw new Error("No Chrome found. Set CHROME to a Chrome or Chromium binary.");
  return found;
}

/** Draws the SVGs into a canvas per output inside headless Chrome and returns PNG bytes per file. */
function rasterise(svg, smallSvg, outputs = OUTPUTS) {
  const work = mkdtempSync(join(tmpdir(), "nef-icons-"));
  try {
    const page = join(work, "render.html");
    const url = (text) => `data:image/svg+xml;base64,${Buffer.from(text).toString("base64")}`;
    writeFileSync(
      page,
      `<!doctype html><meta charset="utf-8"><pre id="out"></pre><script>
const outputs = ${JSON.stringify(outputs)};
const load = (src) => new Promise((ok, fail) => { const img = new Image(); img.onload = () => ok(img); img.onerror = () => fail(); img.src = src; });
Promise.all([load(${JSON.stringify(url(svg))}), load(${JSON.stringify(url(smallSvg))})]).then(([full, small]) => {
  const result = {};
  for (const o of outputs) {
    const c = document.createElement("canvas");
    c.width = c.height = o.size;
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    if (o.bleed) { g.fillStyle = ${JSON.stringify(NIGHT)}; g.fillRect(0, 0, o.size, o.size); }
    const s = o.size * (o.scale ?? 1);
    const at = (o.size - s) / 2;
    g.drawImage(o.small ? small : full, at, at, s, s);
    result[o.file] = c.toDataURL("image/png").split(",")[1];
  }
  document.getElementById("out").textContent = JSON.stringify(result);
}, () => { document.getElementById("out").textContent = JSON.stringify({ error: "an icon SVG did not load" }); });
</script>`,
    );
    const dom = execFileSync(
      findChrome(),
      ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", `--user-data-dir=${join(work, "profile")}`, "--virtual-time-budget=10000", "--dump-dom", pathToFileURL(page).href],
      { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    const json = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/)?.[1];
    if (!json) throw new Error("Chrome returned no icons.");
    const result = JSON.parse(json.replace(/&quot;/g, '"').replace(/&amp;/g, "&"));
    if (result.error) throw new Error(result.error);
    return Object.fromEntries(Object.entries(result).map(([file, b64]) => [file, Buffer.from(b64, "base64")]));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** A .ico holding PNG images (supported by every current browser and Windows Vista on). */
function ico(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, data } of pngs) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4); // colour planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    entries.push(entry);
    offset += data.length;
  }
  return Buffer.concat([header, ...entries, ...pngs.map((p) => p.data)]);
}

const manifest = {
  name: "Nefarith",
  short_name: "Nefarith",
  description: "Five companions on one stage.",
  start_url: "/",
  scope: "/",
  display: "standalone",
  background_color: NIGHT,
  theme_color: NIGHT,
  icons: [
    { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
    { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
    { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
};

const svg = readFileSync(SOURCE, "utf8");
const smallSvg = existsSync(SMALL) ? readFileSync(SMALL, "utf8") : svg;
const pngs = rasterise(svg, smallSvg);
// The tab icon: modern browsers take the SVG and draw it crisp at any density.
writeFileSync(join(ICONS, "favicon.svg"), smallSvg);
console.log("wrote apps/web/public/icons/favicon.svg");
for (const [file, data] of Object.entries(pngs)) {
  writeFileSync(join(PUBLIC, file), data);
  console.log(`wrote apps/web/public/${file} (${data.length} bytes)`);
}
const sizes = [16, 32, 48].map((size) => ({ size, data: pngs[`icons/favicon-${size}.png`] }));
writeFileSync(join(PUBLIC, "favicon.ico"), ico(sizes));
console.log("wrote apps/web/public/favicon.ico (16, 32, 48)");
writeFileSync(join(PUBLIC, "manifest.webmanifest"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log("wrote apps/web/public/manifest.webmanifest");

// The macOS app icon: every size iconutil expects, from the macOS-grid drawing (the squircle
// sits inside a transparent margin, so nothing is filled behind it).
const MAC_SOURCE = join(ROOT, "assets/brand/app-icon-macos.svg");
if (existsSync(MAC_SOURCE)) {
  const macSvg = readFileSync(MAC_SOURCE, "utf8");
  const sizes = [16, 32, 64, 128, 256, 512, 1024];
  const macPngs = rasterise(macSvg, macSvg, sizes.map((size) => ({ file: `${size}`, size })));
  const work = mkdtempSync(join(tmpdir(), "nef-iconset-"));
  const set = join(work, "AppIcon.iconset");
  execFileSync("mkdir", ["-p", set]);
  for (const size of [16, 32, 128, 256, 512]) {
    writeFileSync(join(set, `icon_${size}x${size}.png`), macPngs[`${size}`]);
    writeFileSync(join(set, `icon_${size}x${size}@2x.png`), macPngs[`${size * 2}`]);
  }
  const out = join(ROOT, "apps/macos/Support/AppIcon.icns");
  execFileSync("iconutil", ["-c", "icns", "-o", out, set]);
  writeFileSync(join(ROOT, "apps/macos/Support/AppIcon-1024.png"), macPngs["1024"]);
  rmSync(work, { recursive: true, force: true });
  console.log("wrote apps/macos/Support/AppIcon.icns and AppIcon-1024.png");
}

// The light-appearance app icon ("moonlight"). The bundle icon (Finder, first launch) stays the dark one;
// the running app switches the Dock icon to this when the appearance is light (AppIconSwitcher in apps/macos).
const MAC_LIGHT = join(ROOT, "assets/brand/app-icon-macos-light.svg");
if (existsSync(MAC_LIGHT)) {
  const lightSvg = readFileSync(MAC_LIGHT, "utf8");
  const light = rasterise(lightSvg, lightSvg, [{ file: "1024", size: 1024 }]);
  writeFileSync(join(ROOT, "apps/macos/Support/AppIcon-Light-1024.png"), light["1024"]);
  console.log("wrote apps/macos/Support/AppIcon-Light-1024.png");
}

// The iPhone app icon: the same two drawings, cropped to the tile and full bleed (iOS rounds the
// corners itself), as one asset-catalog icon with light, dark and tinted appearances.
const IOS_SET = join(ROOT, "apps/ios/ios/NitroUI/Assets.xcassets/AppIcon.appiconset");
if (existsSync(MAC_SOURCE) && existsSync(MAC_LIGHT)) {
  const fullBleed = (svg) =>
    svg
      .replace('viewBox="0 0 1024 1024" width="1024" height="1024"', 'viewBox="100 100 824 824" width="1024" height="1024"')
      .replace(/<rect x="101"[^>]*stroke="url\(#rim\)"[^>]*\/>/, "")
      .replace(/ rx="185"/g, "")
      .replace(' filter="url(#tileshadow)"', "");
  // Tinted: iOS colours a grayscale drawing; the night version in grayscale keeps the bubble brightest.
  const tinted = (svg) =>
    svg
      .replace("<defs>", '<defs><filter id="gray"><feColorMatrix type="saturate" values="0"/></filter>')
      .replace(/(<\/defs>)([\s\S]*)(<\/svg>)/, '$1<g filter="url(#gray)">$2</g>$3');
  const dark = fullBleed(readFileSync(MAC_SOURCE, "utf8"));
  const one = (svg, file) => rasterise(svg, svg, [{ file, size: 1024 }]);
  const lightIos = fullBleed(readFileSync(MAC_LIGHT, "utf8"));
  const pngs = { ...one(lightIos, "AppIcon-Light.png"), ...one(dark, "AppIcon-Dark.png"), ...one(tinted(dark), "AppIcon-Tinted.png") };
  execFileSync("mkdir", ["-p", IOS_SET]);
  for (const [file, png] of Object.entries(pngs)) writeFileSync(join(IOS_SET, file), png);
  const image = (filename, appearance) => ({
    filename,
    idiom: "universal",
    platform: "ios",
    size: "1024x1024",
    ...(appearance ? { appearances: [{ appearance: "luminosity", value: appearance }] } : {}),
  });
  const contents = {
    images: [image("AppIcon-Light.png"), image("AppIcon-Dark.png", "dark"), image("AppIcon-Tinted.png", "tinted")],
    info: { author: "xcode", version: 1 },
  };
  writeFileSync(join(IOS_SET, "Contents.json"), `${JSON.stringify(contents, null, 2)}\n`);
  writeFileSync(join(IOS_SET, "..", "Contents.json"), `${JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2)}\n`);
  console.log("wrote apps/ios/ios/NitroUI/Assets.xcassets/AppIcon.appiconset (light, dark, tinted)");
}
