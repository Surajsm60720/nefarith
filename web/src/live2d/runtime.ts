/**
 * Loads the Live2D runtime on demand and wraps one Haru model.
 *
 * Nothing here is bundled: the Cubism Core (Live2D Proprietary Software
 * License) and the official Cubism Web Framework (built into one ES module by
 * `npm run live2d:fetch`) live in assets/vrm/live2d/, gitignored, and are
 * loaded only when the 2D stage first opens. The types below describe the
 * part of the framework the stage uses.
 */

import { HARU_PARAMS, type ExpressionParam, type HaruParam, type HaruValues } from "./haruParams.ts";

export const LIVE2D_ROOT = "/vrm/live2d/";
const CORE_URL = `${LIVE2D_ROOT}core/live2dcubismcore.min.js`;
const FRAMEWORK_URL = `${LIVE2D_ROOT}framework/framework.mjs`;

/** The standard stock Haru, for comparison (`?haru=stock`). */
export const STOCK_MODEL = `${LIVE2D_ROOT}haru/haru.model3.json`;
const CAST_INDEX = `${LIVE2D_ROOT}cast/index.json`;

/** A companion's 2D set: Haru's shared runtime with her own textures. */
export function castModelUrl(agentId: string): string {
  return `${LIVE2D_ROOT}cast/${encodeURIComponent(agentId)}/haru.model3.json`;
}

type IdHandle = object;

type CubismModel = {
  getParameterIndex(id: IdHandle): number;
  getParameterDefaultValue(index: number): number;
  setParameterValueByIndex(index: number, value: number, weight?: number): void;
  setPartOpacityById(id: IdHandle, opacity: number): void;
  getDrawableCount(): number;
  getDrawableVertices(index: number): Float32Array;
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
  _pose: { updateParameters(model: CubismModel, dt: number): void; _fadeTimeSeconds: number } | null;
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
export function loadFramework(): Promise<Framework> {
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

/** Parse the cast index: the companion ids that have a 2D set. Anything malformed means none. */
export function parseCastIndex(body: unknown): Set<string> {
  const agents = (body as { agents?: unknown } | null)?.agents;
  return new Set(Array.isArray(agents) ? agents.filter((id): id is string => typeof id === "string" && /^[a-z0-9_-]+$/.test(id)) : []);
}

/**
 * Which companions have a 2D set: reads cast/index.json (a missing file may
 * come back as the app's HTML, so it must parse) and checks the Core is served.
 */
export async function live2dCast(): Promise<Set<string>> {
  try {
    const res = await fetch(CAST_INDEX, { cache: "no-store" });
    if (!res.ok) return new Set();
    const ids = parseCastIndex(await res.json());
    if (!ids.size) return ids;
    const core = await fetch(CORE_URL, { method: "HEAD", cache: "no-store" });
    return core.ok && !/text\/html/.test(core.headers.get("content-type") ?? "") ? ids : new Set();
  } catch {
    return new Set();
  }
}

/**
 * Files kept in memory for the page: the shared Haru runtime (moc, physics,
 * pose, expressions, ~0.25 MB) and each companion's compressed textures
 * (~1.2 MB a set, five sets at most). A handoff then decodes from memory
 * instead of the network; only the on-stage set is ever uploaded to the GPU.
 */
const fileCache = new Map<string, Promise<Blob>>();

function cachedBlob(url: string): Promise<Blob> {
  let hit = fileCache.get(url);
  if (!hit) {
    hit = fetch(url).then((res) => {
      if (!res.ok) throw new Error(`${res.status} for ${url}`);
      return res.blob();
    });
    fileCache.set(url, hit);
    hit.catch(() => fileCache.delete(url));
  }
  return hit;
}

async function fetchBuffer(url: string): Promise<ArrayBuffer> {
  return (await cachedBlob(url)).arrayBuffer();
}

async function loadTexture(gl: WebGLRenderingContext, url: string): Promise<WebGLTexture> {
  // The renderer blends premultiplied colour. WebGL ignores UNPACK_PREMULTIPLY_ALPHA
  // for ImageBitmaps, so premultiply while decoding.
  const bitmap = await createImageBitmap(await cachedBlob(url), { premultiplyAlpha: "premultiply", colorSpaceConversion: "none" });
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

/** Where the Blushing expression lives: listed in the settings, else beside the stock model. */
function blushingFile(expressions: { Name: string; File: string }[] | undefined): string {
  return expressions?.find((e) => e.Name === "Blushing")?.File ?? "expressions/Blushing.exp3.json";
}

async function loadExpression(url: string): Promise<ExpressionParam[] | null> {
  try {
    const body = JSON.parse(await (await cachedBlob(url)).text()) as { Parameters?: ExpressionParam[] };
    return Array.isArray(body.Parameters) ? body.Parameters : null;
  } catch {
    return null;
  }
}

/** Model-space bounds of every drawable, to frame the portrait. */
export type Bounds = { minX: number; maxX: number; minY: number; maxY: number };

/** One Haru on one canvas. */
export class HaruModel {
  private readonly indices = new Map<HaruParam, number>();
  private readonly defaults = new Map<HaruParam, number>();
  private readonly matrix: CubismMatrix44;
  private readonly textures: WebGLTexture[] = [];
  private readonly partParams = new Map<string, number>();
  private readonly ids: { getId(id: string): IdHandle };
  /** Haru's Blushing expression (exp3 parameters), for the blush; null if the file is missing. */
  blushing: ExpressionParam[] | null = null;
  readonly bounds: Bounds;

  private constructor(
    private readonly gl: WebGLRenderingContext | WebGL2RenderingContext,
    private readonly user: CubismUserModel,
    private readonly model: CubismModel,
    fw: Framework,
  ) {
    const ids = fw.CubismFramework.getIdManager();
    for (const name of HARU_PARAMS) {
      const index = model.getParameterIndex(ids.getId(name));
      if (index >= 0) {
        this.indices.set(name, index);
        this.defaults.set(name, model.getParameterDefaultValue(index));
      }
    }
    this.matrix = new fw.CubismMatrix44();
    this.ids = ids;
    this.bounds = HaruModel.measure(model);
  }

  static async load(gl: WebGLRenderingContext | WebGL2RenderingContext, url: string): Promise<HaruModel> {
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
      ...refs.Textures.map((file) => loadTexture(gl, at(file))),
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
      if (!model) throw new Error("The Haru model didn't load (moc3 rejected by the Cubism Core)");
      if (physics) user.loadPhysics(physics, physics.byteLength);
      if (pose) user.loadPose(pose, pose.byteLength);

      user.createRenderer();
      const renderer = user.getRenderer();
      renderer.startUp(gl);
      renderer.setIsPremultipliedAlpha(true);
      textures.forEach((texture, i) => renderer.bindTexture(i, texture));

      const haru = new HaruModel(gl, user, model, fw);
      haru.textures.push(...textures);
      haru.blushing = await loadExpression(at(blushingFile(refs.Expressions)));
      return haru;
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

  private static measure(model: CubismModel): Bounds {
    model.update();
    const bounds: Bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
    for (let d = 0; d < model.getDrawableCount(); d += 1) {
      if (model.getDrawableOpacity(d) <= 0.01) continue;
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
    return bounds;
  }

  /** Set every driven parameter; ids the model lacks are skipped. */
  apply(values: Partial<HaruValues>) {
    for (const [name, index] of this.indices) {
      const value = values[name];
      this.model.setParameterValueByIndex(index, value ?? this.defaults.get(name) ?? 0, 1);
    }
  }

  /**
   * Pose part switches (haru.pose3.json groups). The framework's pose reads
   * these each frame and cross-fades the parts, so changing them is smooth.
   */
  setParts(values: Record<string, number>) {
    for (const [id, value] of Object.entries(values)) {
      let index = this.partParams.get(id);
      if (index === undefined) {
        index = this.model.getParameterIndex(this.ids.getId(id));
        this.partParams.set(id, index);
      }
      this.model.setParameterValueByIndex(index, value, 1);
    }
  }

  /**
   * How long the pose cross-fades between arm sets. Haru's pose3 leaves it at
   * the framework's 0.5 s, long enough to see both arm sets half-transparent;
   * the stage shortens it.
   */
  setPoseFade(seconds: number) {
    if (this.user._pose) this.user._pose._fadeTimeSeconds = Math.max(0, seconds);
  }

  /** Settle the pose at once (on load, so she starts in her resting arm set without a fade). */
  snapPose() {
    this.user._pose?.updateParameters(this.model, 10);
  }

  /** Physics (hair), pose (arm part switching), then deform and draw. */
  draw(dt: number, mvp: Float32Array, width: number, height: number) {
    this.user._physics?.evaluate(this.model, dt);
    this.user._pose?.updateParameters(this.model, dt);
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
   * Free the model and its textures. The framework's shader cache is shared by
   * every model on the context, so it's freed separately ({@link releaseShaders})
   * when the context itself goes away, not on a handoff.
   */
  release() {
    this.user.release();
    for (const texture of this.textures) this.gl.deleteTexture(texture);
    this.textures.length = 0;
  }
}

/**
 * The model-view-projection matrix for a head-to-waist portrait, like the 3D
 * stage's framing. `top` and `span` are fractions of the model's height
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
