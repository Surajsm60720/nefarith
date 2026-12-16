/**
 * Loads the Live2D runtime on demand and wraps one Live2D model.
 *
 * Nothing here is bundled: the Cubism Core (Live2D Proprietary Software
 * License) and the official Cubism Web Framework (built into one ES module by
 * `npm run live2d:fetch`) live in assets/live2d/vendor/, the companions'
 * models in assets/live2d/build/ (`npm run live2d:rigs`), all gitignored,
 * and are loaded only when the stage first shows a companion. The types below describe
 * the part of the framework the stage uses.
 */

import { zoneForHitArea, type HitArea } from "../stageTouch.ts";
import type { RigProfile } from "./rigs.ts";

const LIVE2D_ROOT = "/live2d/";
const CORE_URL = `${LIVE2D_ROOT}vendor/core/live2dcubismcore.min.js`;
const FRAMEWORK_URL = `${LIVE2D_ROOT}vendor/framework/framework.mjs`;
const CAST_INDEX = `${LIVE2D_ROOT}build/index.json`;

type IdHandle = object;

type CubismModel = {
  getParameterIndex(id: IdHandle): number;
  getParameterDefaultValue(index: number): number;
  getParameterMinimumValue(index: number): number;
  getParameterMaximumValue(index: number): number;
  getParameterValueByIndex(index: number): number;
  getParameterCount(): number;
  setParameterValueByIndex(index: number, value: number, weight?: number): void;
  setPartOpacityById(id: IdHandle, opacity: number): void;
  getDrawableCount(): number;
  getDrawableVertices(index: number): Float32Array;
  /** Triangles of a drawable, as indices into its vertices. */
  getDrawableVertexIndices(index: number): Uint16Array;
  /** The Core's model, for part membership of drawables and their ids. */
  getModel(): { drawables: { ids: string[]; parentPartIndices: Int32Array }; parts: { ids: string[]; parentIndices: Int32Array } };
  getDrawableOpacity(index: number): number;
  update(): void;
};

type CubismMatrix44 = { setMatrix(values: Float32Array): void };

type CubismRenderer = {
  startUp(gl: WebGLRenderingContext | WebGL2RenderingContext): void;
  bindTexture(index: number, texture: WebGLTexture): void;
  setIsPremultipliedAlpha(enable: boolean): void;
  setMvpMatrix(matrix: CubismMatrix44): void;
  setRenderState(fbo: WebGLFramebuffer | null, viewport: number[]): void;
  drawModel(): void;
};

type CubismUserModel = {
  loadModel(buffer: ArrayBuffer, checkConsistency?: boolean): void;
  loadPhysics(buffer: ArrayBuffer, size: number): void;
  loadPose(buffer: ArrayBuffer, size: number): void;
  /** Framework 5-r.4 (pinned by the fetch script); 5-r.5 takes (width, height, maskBufferCount). */
  createRenderer(maskBufferCount?: number): void;
  getRenderer(): CubismRenderer;
  getModel(): CubismModel | null;
  release(): void;
  // Protected in the framework; the stage runs physics and pose itself.
  _physics: { evaluate(model: CubismModel, dt: number): void } | null;
  _pose: { updateParameters(model: CubismModel, dt: number): void } | null;
};

type Framework = {
  CubismFramework: {
    startUp(option?: unknown): boolean;
    initialize(memorySize?: number): void;
    isStarted(): boolean;
    isInitialized(): boolean;
    getIdManager(): { getId(id: string): IdHandle };
  };
  Option: new () => { logFunction: (message: string) => void; loggingLevel: number };
  LogLevel: { LogLevel_Warning: number };
  CubismUserModel: new () => CubismUserModel;
  CubismMatrix44: new () => CubismMatrix44;
  /**
   * The shader cache is a singleton keyed by GL context, so every context it
   * has drawn with stays alive until this runs. Optional: bundles built before
   * it was exported lack it (the fetch script rebuilds them).
   */
  CubismRenderer_WebGL?: { doStaticRelease(): void };
};

type ModelSettings = {
  FileReferences: {
    Moc: string;
    Textures: string[];
    Physics?: string;
    Pose?: string;
    Expressions?: { Name: string; File: string }[];
  };
  /** Areas the model's author marked for touch: a drawable (ArtMesh) id and a name ("Head", "Body"). */
  HitAreas?: { Id?: string; Name?: string }[];
};

let frameworkPromise: Promise<Framework> | null = null;
let loadedFramework: Framework | null = null;

/** Load a same-origin script as a blob, so the dev server's MIME type for it doesn't matter. */
async function blobUrl(url: string, type: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  const blob = new Blob([await res.text()], { type });
  return URL.createObjectURL(blob);
}

async function loadCore(): Promise<void> {
  if ("Live2DCubismCore" in window) return;
  const src = await blobUrl(CORE_URL, "text/javascript");
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Cubism Core failed to load"));
    document.head.appendChild(script);
  });
  URL.revokeObjectURL(src);
}

/** Core first (the framework calls into it), then the framework, started once per page. */
function loadFramework(): Promise<Framework> {
  frameworkPromise ??= (async () => {
    await loadCore();
    const src = await blobUrl(FRAMEWORK_URL, "text/javascript");
    const fw = (await import(/* @vite-ignore */ src)) as Framework;
    URL.revokeObjectURL(src);
    if (!fw.CubismFramework.isStarted()) {
      const option = new fw.Option();
      option.logFunction = (message) => console.warn(`[live2d] ${message}`);
      option.loggingLevel = fw.LogLevel.LogLevel_Warning;
      fw.CubismFramework.startUp(option);
    }
    if (!fw.CubismFramework.isInitialized()) fw.CubismFramework.initialize();
    loadedFramework = fw;
    return fw;
  })();
  frameworkPromise.catch(() => {
    frameworkPromise = null;
  });
  return frameworkPromise;
}

/** Parse the cast index: the companion ids that have a 2D model. Anything malformed means none. */
export function parseCastIndex(body: unknown): Set<string> {
  const agents = (body as { agents?: unknown } | null)?.agents;
  return new Set(Array.isArray(agents) ? agents.filter((id): id is string => typeof id === "string" && /^[a-z0-9_-]+$/.test(id)) : []);
}

/** One companion's 2D model: where it is and which rig profile drives it. */
type CastModel = { url: string; rig: string };

/**
 * The per-companion models in the cast index. A companion is listed only with
 * a model URL and a rig id; paths must stay inside the Live2D folder.
 */
export function parseCastModels(body: unknown): Map<string, CastModel> {
  const out = new Map<string, CastModel>();
  const ids = parseCastIndex(body);
  const models = (body as { models?: Record<string, unknown> } | null)?.models ?? {};
  for (const id of ids) {
    const entry = models[id] as Partial<CastModel> | undefined;
    const url = typeof entry?.url === "string" && /^[^/\\]/.test(entry.url) && !entry.url.split("/").includes("..") ? entry.url : null;
    if (!url || typeof entry?.rig !== "string") continue;
    out.set(id, { url: `${LIVE2D_ROOT}${url}`, rig: entry.rig });
  }
  return out;
}

/** The cast's models, read once per page (the index is tiny and cached). */
export async function castModels(): Promise<Map<string, CastModel>> {
  try {
    return parseCastModels(JSON.parse(await (await cachedBlob(CAST_INDEX)).text()));
  } catch {
    return new Map();
  }
}

/**
 * Which companions have a 2D model: reads build/index.json (a missing file may
 * come back as the app's HTML, so it must parse) and checks the Core is served.
 * Throws when the hub can't be reached (no answer, or a 5xx from a proxy in
 * front of it), so the check is tried again rather than taken as "none built".
 */
export async function live2dCast(): Promise<Set<string>> {
  const res = await fetch(CAST_INDEX, { cache: "no-store" });
  if (res.status >= 500) throw new Error(`${res.status} for ${CAST_INDEX}`);
  if (!res.ok) return new Set();
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return new Set();
  }
  const ids = new Set(parseCastModels(body).keys());
  if (!ids.size) return ids;
  const core = await fetch(CORE_URL, { method: "HEAD", cache: "no-store" });
  if (core.status >= 500) throw new Error(`${core.status} for ${CORE_URL}`);
  return core.ok && !/text\/html/.test(core.headers.get("content-type") ?? "") ? ids : new Set();
}

/**
 * Files kept in memory for the page: each model's moc, physics and settings,
 * and its compressed textures (files over 6 MB aren't kept). A handoff then
 * decodes from memory instead of the network; only the on-stage model's
 * textures are ever on the GPU.
 */
const fileCache = new Map<string, Promise<Blob>>();

/** Files over this stay out of the memory cache (third-party atlases can be 10–20 MB each). */
const CACHE_MAX_FILE = 6_000_000;

function cachedBlob(url: string): Promise<Blob> {
  let hit = fileCache.get(url);
  if (!hit) {
    hit = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      return res.blob();
    });
    fileCache.set(url, hit);
    hit.then((blob) => blob.size > CACHE_MAX_FILE && fileCache.delete(url)).catch(() => fileCache.delete(url));
  }
  return hit;
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
  return (await cachedBlob(url)).arrayBuffer();
}

/** A PNG's pixel size from its header, without decoding it. */
export function pngSize(head: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (head.length < 24 || sig.some((b, i) => head[i] !== b)) return null;
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The size to decode a texture at: no edge over `max` (and the GPU's limit), aspect kept. */
export function fitTexture(size: { width: number; height: number }, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(size.width, size.height));
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}

/**
 * The texture edge this device should get: phones and low-memory devices take
 * 2048 (a 4096 set of four atlases is ~360 MB of GPU memory); desktops get
 * what the rig asks for, which is sharper on a retina screen.
 */
export function deviceTextureCap(screenEdge: number, deviceMemoryGB: number | undefined): number {
  if (screenEdge <= 1024 || (deviceMemoryGB !== undefined && deviceMemoryGB <= 4)) return 2048;
  return Infinity;
}

function currentTextureCap(): number {
  if (typeof window === "undefined") return Infinity;
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return deviceTextureCap(Math.max(window.screen?.width ?? 0, window.screen?.height ?? 0), memory);
}

async function loadTexture(gl: WebGLRenderingContext, url: string, maxEdge: number): Promise<WebGLTexture> {
  const blob = await cachedBlob(url);
  const size = pngSize(new Uint8Array(await blob.slice(0, 24).arrayBuffer()));
  const max = Math.min(maxEdge, currentTextureCap(), gl.getParameter(gl.MAX_TEXTURE_SIZE) as number);
  const fit = size && Math.max(size.width, size.height) > max ? fitTexture(size, max) : null;
  // The renderer blends premultiplied colour. WebGL ignores UNPACK_PREMULTIPLY_ALPHA
  // for ImageBitmaps, so premultiply while decoding; oversized atlases are scaled
  // down in the same step (in memory only; the files stay as they are).
  const bitmap = await createImageBitmap(blob, {
    premultiplyAlpha: "premultiply",
    colorSpaceConversion: "none",
    ...(fit ? { resizeWidth: fit.width, resizeHeight: fit.height, resizeQuality: "high" as const } : {}),
  });
  const texture = gl.createTexture();
  if (!texture) throw new Error("Could not create a texture");
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.bindTexture(gl.TEXTURE_2D, null);
  bitmap.close();
  return texture;
}

/**
 * Free the framework's shader cache. It's a singleton keyed by GL context, so
 * every context it has drawn with stays alive until this runs; call it when
 * the 2D stage's context is torn down or lost, after its model is released.
 */
export function releaseShaders() {
  // Synchronous on purpose: a remount right after must not lose its fresh shaders to a late release.
  loadedFramework?.CubismRenderer_WebGL?.doStaticRelease();
}

/**
 * Values added after physics: for rig parameters the model's own physics
 * writes (Nef's arms, Yuri's body), so a pose can ride on top of the sway the
 * physics gives them. `ids` is fixed per rig; `values` is rewritten every frame.
 */
type PostLayer = { readonly ids: readonly string[]; readonly values: Float32Array };

/** Model-space bounds of every drawable, to frame the portrait. */
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

/**
 * One Live2D model on one canvas, driven through its rig profile.
 * Parameters are addressed by the rig's own ids.
 */
export class Live2DModel {
  private readonly indexCache = new Map<string, number>();
  private readonly defaults = new Map<number, number>();
  /** Parameters set last frame only by extras; reset to rest before the next. */
  private loose = new Set<number>();
  private driven = new Set<number>();
  /** Reused every frame by {@link apply}, so a frame allocates no sets. */
  private nextDriven = new Set<number>();
  private nextLoose = new Set<number>();
  /** The post layer's parameter indices (resolved once per ids list) and ranges. */
  private postIds: readonly string[] | null = null;
  private postIndex = new Int32Array(0);
  private postMin = new Float32Array(0);
  private postMax = new Float32Array(0);
  private readonly matrix: CubismMatrix44;
  private readonly textures: WebGLTexture[] = [];
  private readonly ids: { getId(id: string): IdHandle };
  readonly bounds: Bounds;
  /** Bounds of the face (the rig's face parts), for framing every model at one head height; null if none. */
  readonly face: Bounds | null;
  /** The model's own touch areas (model3.json HitAreas) that name a zone, measured at rest. */
  hitAreas: HitArea[] = [];

  private constructor(
    private readonly gl: WebGLRenderingContext | WebGL2RenderingContext,
    private readonly user: CubismUserModel,
    private readonly model: CubismModel,
    fw: Framework,
    readonly rig: RigProfile,
  ) {
    this.ids = fw.CubismFramework.getIdManager();
    this.matrix = new fw.CubismMatrix44();
    this.bounds = Live2DModel.measure(model);
    this.face = Live2DModel.measure(model, rig.faceParts);
  }

  private index(id: string): number {
    let index = this.indexCache.get(id);
    if (index === undefined) {
      index = this.model.getParameterIndex(this.ids.getId(id));
      this.indexCache.set(id, index);
      if (index >= 0) this.defaults.set(index, this.model.getParameterDefaultValue(index));
    }
    return index;
  }

  static async load(gl: WebGLRenderingContext | WebGL2RenderingContext, url: string, rig: RigProfile): Promise<Live2DModel> {
    const fw = await loadFramework();
    const base = new URL(url, window.location.href);
    const at = (file: string) => new URL(file, base).toString();
    const settings = JSON.parse(await (await cachedBlob(base.toString())).text()) as ModelSettings;
    const refs = settings.FileReferences;

    // Settle every texture before going on, so a failure can delete the ones that did load.
    const [mocResult, physicsResult, poseResult, ...textureResults] = await Promise.allSettled([
      fetchBuffer(at(refs.Moc)),
      refs.Physics ? fetchBuffer(at(refs.Physics)) : Promise.resolve(null),
      refs.Pose ? fetchBuffer(at(refs.Pose)) : Promise.resolve(null),
      ...refs.Textures.map((file) => loadTexture(gl, at(file), rig.maxTexture)),
    ]);
    const textures = textureResults.flatMap((r) => (r.status === "fulfilled" && r.value ? [r.value as WebGLTexture] : []));
    const failed = [mocResult, physicsResult, poseResult, ...textureResults].find((r) => r.status === "rejected");
    let user: CubismUserModel | null = null;
    try {
      if (failed) throw (failed as PromiseRejectedResult).reason;
      const moc = (mocResult as PromiseFulfilledResult<ArrayBuffer>).value;
      const physics = (physicsResult as PromiseFulfilledResult<ArrayBuffer | null>).value;
      const pose = (poseResult as PromiseFulfilledResult<ArrayBuffer | null>).value;

      user = new fw.CubismUserModel();
      user.loadModel(moc, true);
      const model = user.getModel();
      if (!model) throw new Error("The Live2D model didn't load (moc3 rejected by the Cubism Core)");
      if (physics) user.loadPhysics(physics, physics.byteLength);
      if (pose) user.loadPose(pose, pose.byteLength);

      user.createRenderer();
      const renderer = user.getRenderer();
      renderer.startUp(gl);
      skipStateRestore(renderer);
      renderer.setIsPremultipliedAlpha(true);
      textures.forEach((texture, i) => renderer.bindTexture(i, texture));

      const loaded = new Live2DModel(gl, user, model, fw, rig);
      loaded.textures.push(...textures);
      loaded.hitAreas = Live2DModel.measureHitAreas(model, settings.HitAreas);
      return loaded;
    } catch (error) {
      for (const texture of textures) gl.deleteTexture(texture);
      try {
        user?.release();
      } catch {
        // A half-built model may not release cleanly; nothing else holds it.
      }
      throw error;
    }
  }

  private static measure(model: CubismModel): Bounds;
  private static measure(model: CubismModel, parts: readonly string[] | undefined): Bounds | null;
  private static measure(model: CubismModel, parts?: readonly string[]): Bounds | null {
    model.update();
    let inParts: ((d: number) => boolean) | null = null;
    if (parts) {
      if (!parts.length) return null;
      const core = model.getModel();
      const want = new Set(parts);
      const hit = new Map<number, boolean>();
      const partHit = (i: number): boolean => {
        if (i < 0) return false;
        let v = hit.get(i);
        if (v === undefined) {
          v = want.has(core.parts.ids[i]!) || partHit(core.parts.parentIndices[i]!);
          hit.set(i, v);
        }
        return v;
      };
      inParts = (d) => partHit(core.drawables.parentPartIndices[d]!);
    }
    const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    for (let d = 0; d < model.getDrawableCount(); d += 1) {
      if (model.getDrawableOpacity(d) <= 0.01) continue;
      if (inParts && !inParts(d)) continue;
      const v = model.getDrawableVertices(d);
      for (let i = 0; i + 1 < v.length; i += 2) {
        const x = v[i]!;
        const y = v[i + 1]!;
        if (x < bounds.minX) bounds.minX = x;
        if (x > bounds.maxX) bounds.maxX = x;
        if (y < bounds.minY) bounds.minY = y;
        if (y > bounds.maxY) bounds.maxY = y;
      }
    }
    if (parts && !Number.isFinite(bounds.minX)) return null;
    return bounds;
  }

  private static measureHitAreas(model: CubismModel, areas: ModelSettings["HitAreas"]): HitArea[] {
    if (!areas?.length) return [];
    const ids = model.getModel().drawables.ids;
    const out: HitArea[] = [];
    for (const area of areas) {
      const zone = zoneForHitArea(area.Name ?? area.Id ?? "");
      const index = area.Id ? ids.indexOf(area.Id) : -1;
      if (!zone || index < 0) continue;
      const v = model.getDrawableVertices(index);
      const box: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      for (let i = 0; i + 1 < v.length; i += 2) {
        box.minX = Math.min(box.minX, v[i]!);
        box.maxX = Math.max(box.maxX, v[i]!);
        box.minY = Math.min(box.minY, v[i + 1]!);
        box.maxY = Math.max(box.maxY, v[i + 1]!);
      }
      if (Number.isFinite(box.minX)) out.push({ zone, box });
    }
    return out;
  }

  /**
   * Whether a point in model space is on her: inside a triangle of any drawn
   * mesh, as last deformed. Only on a press, never per frame.
   */
  hitTest(x: number, y: number): boolean {
    const m = this.model;
    for (let d = 0; d < m.getDrawableCount(); d += 1) {
      if (m.getDrawableOpacity(d) <= 0.05) continue;
      const v = m.getDrawableVertices(d);
      const tri = m.getDrawableVertexIndices(d);
      for (let i = 0; i + 2 < tri.length; i += 3) {
        const a = tri[i]! * 2;
        const b = tri[i + 1]! * 2;
        const c = tri[i + 2]! * 2;
        if (inTriangle(x, y, v[a]!, v[a + 1]!, v[b]!, v[b + 1]!, v[c]!, v[c + 1]!)) return true;
      }
    }
    return false;
  }

  /**
   * One frame of parameters, by the rig's ids: `driven` values are set
   * outright; `extras` (switches, mood parameters) are added to rest.
   * Anything only extras touched goes back to rest next frame, so nothing
   * accumulates.
   */
  apply(driven: Record<string, number>, extras: Record<string, number> = {}) {
    const m = this.model;
    for (const index of this.loose) m.setParameterValueByIndex(index, this.defaults.get(index) ?? 0, 1);
    // A value driven last frame but not this one (a dev force lifted) goes back to rest too.
    for (const index of this.driven) m.setParameterValueByIndex(index, this.defaults.get(index) ?? 0, 1);
    // Post-physics values go back to rest too: physics rewrites its own outputs, and anything else mustn't accumulate.
    for (let i = 0; i < this.postIndex.length; i += 1) {
      const index = this.postIndex[i]!;
      if (index >= 0) m.setParameterValueByIndex(index, this.defaults.get(index) ?? 0, 1);
    }
    const set = this.nextDriven;
    const loose = this.nextLoose;
    set.clear();
    loose.clear();
    for (const id in driven) {
      const index = this.index(id);
      if (index < 0) continue;
      m.setParameterValueByIndex(index, driven[id]!, 1);
      set.add(index);
    }
    for (const id in extras) {
      const index = this.index(id);
      if (index < 0) continue;
      const base = set.has(index) ? m.getParameterValueByIndex(index) : (this.defaults.get(index) ?? 0);
      m.setParameterValueByIndex(index, base + extras[id]!, 1);
      if (!set.has(index)) loose.add(index);
    }
    // Swap, so last frame's sets become next frame's scratch.
    this.nextLoose = this.loose;
    this.nextDriven = this.driven;
    this.loose = loose;
    this.driven = set;
  }

  /**
   * Whether this model has a parameter (by the rig's id). The framework hands
   * out an index past its real ones for an id it doesn't know (and keeps the
   * value aside), so only a real index counts.
   */
  has(id: string): boolean {
    const index = this.index(id);
    return index >= 0 && index < this.model.getParameterCount();
  }

  /** Resolve a post layer's ids once (a new rig, a new list); then every frame reuses them. */
  private bindPost(post: PostLayer) {
    if (this.postIds === post.ids) return;
    this.postIds = post.ids;
    const n = post.ids.length;
    this.postIndex = new Int32Array(n);
    this.postMin = new Float32Array(n);
    this.postMax = new Float32Array(n);
    for (let i = 0; i < n; i += 1) {
      const index = this.has(post.ids[i]!) ? this.index(post.ids[i]!) : -1;
      this.postIndex[i] = index;
      this.postMin[i] = index >= 0 ? this.model.getParameterMinimumValue(index) : 0;
      this.postMax[i] = index >= 0 ? this.model.getParameterMaximumValue(index) : 0;
    }
  }

  /** Add the post layer onto what physics left, within each parameter's range. */
  private applyPost(post: PostLayer) {
    this.bindPost(post);
    const m = this.model;
    for (let i = 0; i < this.postIndex.length; i += 1) {
      const index = this.postIndex[i]!;
      const add = post.values[i]!;
      if (index < 0 || add === 0) continue;
      const v = m.getParameterValueByIndex(index) + add;
      m.setParameterValueByIndex(index, v < this.postMin[i]! ? this.postMin[i]! : v > this.postMax[i]! ? this.postMax[i]! : v, 1);
    }
  }

  /** A parameter's range on this model (by the rig's id), or null if it has none. For dev checks. */
  range(id: string): { min: number; max: number; rest: number } | null {
    const index = this.index(id);
    if (index < 0) return null;
    return {
      min: this.model.getParameterMinimumValue(index),
      max: this.model.getParameterMaximumValue(index),
      rest: this.defaults.get(index) ?? 0,
    };
  }

  /** Hide the rig's parts that have no switch (set every frame, before deforming). */
  private hideParts() {
    for (const id of this.rig.hiddenParts ?? []) this.model.setPartOpacityById(this.ids.getId(id), 0);
  }

  /** Physics (hair), the model's pose groups if any, the post layer, hidden parts, then deform and draw. */
  draw(dt: number, mvp: Float32Array, width: number, height: number, post?: PostLayer | null) {
    this.user._physics?.evaluate(this.model, dt);
    this.user._pose?.updateParameters(this.model, dt);
    if (post) this.applyPost(post);
    this.hideParts();
    this.model.update();
    const gl = this.gl;
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this.matrix.setMatrix(mvp);
    const renderer = this.user.getRenderer();
    renderer.setMvpMatrix(this.matrix);
    renderer.setRenderState(null, [0, 0, width, height]);
    renderer.drawModel();
  }

  /**
   * The framework (5-r.4) never deletes its clipping-mask textures and
   * framebuffers when a renderer is released, so each model swap leaked a few
   * on the shared context. Delete them here, before the model goes.
   */
  private releaseMasks() {
    type Vec<T> = { getSize(): number; at(i: number): T } | null | undefined;
    const manager = (this.user.getRenderer() as unknown as {
      _clippingManager?: { _maskColorBuffers?: Vec<WebGLTexture>; _maskRenderTextures?: Vec<WebGLFramebuffer> } | null;
    })._clippingManager;
    const textures = manager?._maskColorBuffers;
    const framebuffers = manager?._maskRenderTextures;
    try {
      for (let i = 0; textures && i < textures.getSize(); i += 1) this.gl.deleteTexture(textures.at(i));
      for (let i = 0; framebuffers && i < framebuffers.getSize(); i += 1) this.gl.deleteFramebuffer(framebuffers.at(i));
    } catch {
      // A framework without these fields has nothing for us to free.
    }
  }

  /**
   * Free the model and its textures. The framework's shader cache is shared by
   * every model on the context, so it's freed separately ({@link releaseShaders})
   * when the context itself goes away, not on a handoff.
   */
  release() {
    this.releaseMasks();
    this.user.release();
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    this.textures.length = 0;
  }
}

/** Point-in-triangle by the signs of the three edge cross products (either winding). */
export function inTriangle(px: number, py: number, ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  const d1 = (px - bx) * (ay - by) - (ax - bx) * (py - by);
  const d2 = (px - cx) * (by - cy) - (bx - cx) * (py - cy);
  const d3 = (px - ax) * (cy - ay) - (cx - ax) * (py - ay);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

/**
 * The framework saves the GL state before each draw and puts it back after,
 * for pages that share the context with other drawing. The stage's context is
 * its own, and the framework sets everything it draws with (`preDraw`) while
 * `draw` sets the viewport and clear. The save read about twenty values back
 * with `getParameter` every frame: a quarter of the stage's script time in
 * Chrome, and a synchronous trip to the GPU process for each in WebKit.
 */
function skipStateRestore(renderer: CubismRenderer) {
  const profiled = renderer as unknown as { saveProfile?: () => void; restoreProfile?: () => void };
  if (typeof profiled.saveProfile !== "function" || typeof profiled.restoreProfile !== "function") return;
  profiled.saveProfile = () => undefined;
  profiled.restoreProfile = () => undefined;
}

/**
 * Framing by the face, so every model on stage reads at one height whatever its
 * canvas: the face's height takes `faceShare` of the view's height and its
 * centre sits `faceY` from the top. Narrow screens scale down a little to keep
 * the shoulders in, as the portrait framing does. Column-major.
 */
export function faceMatrix(face: Bounds, aspect: number, faceShare = 0.15, faceY = 0.33): Float32Array {
  const height = Math.max(face.maxY - face.minY, 1e-6);
  const narrow = Math.min(1, aspect * 1.25);
  const sy = ((2 * faceShare) / height) * narrow;
  const sx = sy / Math.max(aspect, 1e-3);
  const cx = (face.minX + face.maxX) / 2;
  const cy = (face.minY + face.maxY) / 2;
  const m = new Float32Array(16);
  m[0] = sx;
  m[5] = sy;
  m[10] = 1;
  m[12] = -sx * cx;
  m[13] = 1 - 2 * faceY * (aspect < 0.8 ? 0.9 : 1) - sy * cy;
  m[15] = 1;
  return m;
}

/**
 * The model-view-projection matrix for a head-to-waist portrait. `top` and `span` are fractions of the model's height
 * measured from the top of the hair
 * (negative `top` leaves room above her for the cast row). Column-major, as WebGL expects.
 */
export function portraitMatrix(bounds: Bounds, aspect: number, top = -0.07, span = 0.74): Float32Array {
  const height = bounds.maxY - bounds.minY;
  // Narrow screens: keep the shoulders in by showing more of her, top of the hair fixed.
  const visible = (height * span) / Math.min(1, aspect * 1.25);
  const centerY = bounds.maxY - height * top - visible / 2;
  const centerX = (bounds.minX + bounds.maxX) / 2;
  const sy = 2 / visible;
  const sx = sy / Math.max(aspect, 1e-3);
  const m = new Float32Array(16);
  m[0] = sx;
  m[5] = sy;
  m[10] = 1;
  m[12] = -sx * centerX;
  m[13] = -sy * centerY;
  m[15] = 1;
  return m;
}
