import { castModels, faceMatrix, Live2DModel, portraitMatrix, releaseShaders } from "./live2d/runtime.ts";
import { rigExtras, rigFor } from "./live2d/rigs.ts";

/**
 * Her face as a small still, for the iPhone's lists (`/stage.html?portrait=1&agent=<id>`).
 *
 * The app opens this in a small web view of its own, once per companion, and keeps the PNG it
 * gets back on the phone. Nothing here is saved or sent anywhere else: the model art never
 * leaves the phone and the Mac, and no face picture is ever part of the repository or the app.
 *
 * She's drawn at rest (the model's own resting values, her rig's switches), head and
 * shoulders, framed by her face so every companion sits at the same scale, on a clear
 * background (the app puts her colour behind it).
 */

/** The face's height as a share of the square, and where its centre sits from the top. */
const PORTRAIT_FACE_SHARE = 0.46;
const PORTRAIT_FACE_Y = 0.5;
/** Textures past this are decoded smaller: the still is tiny, and the spike stays small. */
const PORTRAIT_TEXTURE = 1024;
/** Physics steps before the still, so her hair settles where it rests. */
const SETTLE_STEPS = 45;

type PortraitResult = { agentId: string; png: string; model: string };

/**
 * Draws her and returns the still as a PNG data URL, `size` pixels square. `sharesPage`: the stage
 * is drawing on this page too (the web's faces, faces.tsx), so the framework's shader cache, which
 * every context shares, is left alone; freeing it would pull the shaders from under her stage.
 */
export async function makePortrait(agentId: string, size: number, { sharesPage = false }: { sharesPage?: boolean } = {}): Promise<PortraitResult> {
  const models = await castModels();
  const entry = models.get(agentId);
  const rig = rigFor(entry?.rig);
  if (!entry || !rig) throw new Error(`No 2D model for ${agentId}`);

  // Drawn at twice the size, then scaled down once, for clean edges.
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * 2;
  const gl = (canvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: true }) ??
    null) as WebGLRenderingContext | null;
  if (!gl) throw new Error("WebGL isn't available");

  const model = await Live2DModel.load(gl, entry.url, { ...rig, maxTexture: Math.min(rig.maxTexture, PORTRAIT_TEXTURE) });
  try {
    const f = rig.framing;
    const mvp = model.face
      ? faceMatrix(model.face, 1, PORTRAIT_FACE_SHARE * (f.faceScale ?? 1), PORTRAIT_FACE_Y + (f.faceY ?? 0))
      : portraitMatrix(model.bounds, 1, f.top, f.span * 0.55);
    for (let i = 0; i < SETTLE_STEPS; i += 1) {
      model.apply({}, rigExtras(rig, {}, 0));
      model.draw(1 / 30, mvp, canvas.width, canvas.height);
    }
    const out = document.createElement("canvas");
    out.width = out.height = size;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("No 2D canvas");
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(canvas, 0, 0, size, size);
    return { agentId, png: out.toDataURL("image/png"), model: entry.url };
  } finally {
    model.release();
    if (!sharesPage) releaseShaders();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
