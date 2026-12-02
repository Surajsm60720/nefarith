import { describe, expect, it } from "vitest";
import { composeFace, MoodMixer } from "../moods.ts";
import { haruValues, type HaruPose } from "./haruParams.ts";
import { ALEXIA_RIG, ANGEL_RIG, CINCAU_RIG, EPSILON_RIG, HARU_RIG, ICE_RIG, KURO_RIG, NARIELLE_RIG, YELLOW_RIG, rigExpressionWeights, rigExtras, rigFor, rigValues, TUBASA_RIG } from "./rigs.ts";
import { deviceTextureCap, faceMatrix, fitTexture, parseCastModels, pngSize } from "./runtime.ts";

const REST: HaruPose = { headYaw: 0, headPitch: 0, eyeYaw: 0, eyePitch: 0, chin: 0, tilt: 0, turn: 0, lean: 0, arms: 0, breathe: 0, sway: 0, hop: 0, shiver: 0 };
const CLOSED = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

function values(mood: Parameters<MoodMixer["set"]>[0] = "neutral", open = 0) {
  const mixer = new MoodMixer("nef");
  mixer.set(mood, 1, 0);
  const m = mixer.sample(5);
  const face = composeFace(m.face, { blink: 0, open, visemes: { ...CLOSED, aa: open }, laughPulse: 0 }, 1);
  return haruValues(face, { ...REST, eyeYaw: 0.2, headYaw: 0.1 });
}

describe("rig profiles", () => {
  it("Haru maps onto itself", () => {
    const v = values();
    const out = rigValues(HARU_RIG, v);
    expect(out.PARAM_MOUTH_FORM).toBe(v.PARAM_MOUTH_FORM);
    expect(out.PARAM_ARM_L_A).toBe(v.PARAM_ARM_L_A);
  });

  it("standard rigs get lip sync, blink, gaze, head and breath on Cubism's standard ids", () => {
    const v = values("neutral", 0.8);
    for (const rig of [ANGEL_RIG, NARIELLE_RIG, TUBASA_RIG, KURO_RIG, YELLOW_RIG, ICE_RIG]) {
      const out = rigValues(rig, v);
      expect(out.ParamMouthOpenY, rig.id).toBeGreaterThan(0.5);
      expect(out.ParamEyeLOpen, rig.id).toBeCloseTo(v.PARAM_EYE_L_OPEN);
      expect(out.ParamEyeBallX, rig.id).toBeCloseTo(v.PARAM_EYE_BALL_X);
      expect(out.ParamAngleX, rig.id).toBeCloseTo(v.PARAM_ANGLE_X);
      expect(out.ParamBreath, rig.id).toBeCloseTo(v.PARAM_BREATH);
      expect(out.PARAM_EYE_L_OPEN, rig.id).toBeUndefined();
    }
  });

  it("follows each rig's own ids: TUBASA's split brows, the angel's >< eyes, Narielle's blush by expression", () => {
    const laugh = values("laughing");
    const t = rigValues(TUBASA_RIG, laugh);
    expect(t.ParamBrowRY2).toBeCloseTo(laugh.PARAM_BROW_L_Y);
    expect(t.ParamBrowRY).toBeCloseTo(laugh.PARAM_BROW_R_Y);
    expect(rigValues(ANGEL_RIG, laugh).Param81).toBeGreaterThan(0.5);
    expect(rigValues(ANGEL_RIG, laugh).ParamEyeLSmile).toBeUndefined();
    expect(rigValues(NARIELLE_RIG, { ...laugh, PARAM_TERE: 1 }).ParamCheek).toBeUndefined();
    expect(rigValues(TUBASA_RIG, { ...laugh, PARAM_TERE: 0.7 }).ParamCheek).toBeCloseTo(0.7);
  });

  it("adds toggles always and mood switches at the mood's weight", () => {
    expect(rigExtras(NARIELLE_RIG, {})).toEqual({ Param3: -1, Param4: 2 });
    expect(rigExtras(TUBASA_RIG, { angry: 0.5 }).Param87).toBeCloseTo(0.5);
    expect(rigExtras(ANGEL_RIG, { heartbroken: 1 }).Param12).toBe(1);
    expect(rigExtras(ANGEL_RIG, { happy: 1 })).toEqual({});
  });

  it("weighs expressions: blush, tears, and mood faces, capped at 1", () => {
    const w = rigExpressionWeights(NARIELLE_RIG, 0.6, 0.9, { scared: 0.5, heartbroken: 1, angry: 1 });
    expect(w.blush).toBeCloseTo(0.6);
    expect(w.cry).toBeCloseTo(0.9);
    expect(w.scared).toBeCloseTo(0.5);
    expect(w.upset).toBe(1);
    expect(rigExpressionWeights(HARU_RIG, 1, 1, { scared: 1 })).toEqual({});
  });

  it("unknown rig ids fall back to Haru", () => {
    expect(rigFor("nope")).toBe(HARU_RIG);
    expect(rigFor(undefined)).toBe(HARU_RIG);
    expect(rigFor("narielle")).toBe(NARIELLE_RIG);
  });
});

describe("cast index models", () => {
  it("reads per-companion models, keeps paths inside the Live2D folder, defaults to Haru", () => {
    const models = parseCastModels({
      agents: ["nef", "yuri", "sonora", "amethyst"],
      models: {
        nef: { url: "rigs/nef/nef.model3.json", rig: "angel" },
        sonora: { url: "../../etc/passwd", rig: "tubasa" },
        amethyst: { url: "/abs/path.json", rig: "narielle" },
      },
    });
    expect(models.get("nef")).toEqual({ url: "/vrm/live2d/rigs/nef/nef.model3.json", rig: "angel" });
    expect(models.get("yuri")).toEqual({ url: "/vrm/live2d/cast/yuri/haru.model3.json", rig: "haru" });
    expect(models.get("sonora")?.url).toBe("/vrm/live2d/cast/sonora/haru.model3.json");
    expect(models.get("amethyst")?.url).toBe("/vrm/live2d/cast/amethyst/haru.model3.json");
  });
});

describe("texture sizing", () => {
  it("reads a PNG's size from its header", () => {
    const head = new Uint8Array(24);
    head.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    new DataView(head.buffer).setUint32(16, 8192);
    new DataView(head.buffer).setUint32(20, 4096);
    expect(pngSize(head)).toEqual({ width: 8192, height: 4096 });
    expect(pngSize(new Uint8Array(24))).toBeNull();
  });

  it("scales to the cap, keeping aspect, never up", () => {
    expect(fitTexture({ width: 8192, height: 8192 }, 2048)).toEqual({ width: 2048, height: 2048 });
    expect(fitTexture({ width: 8192, height: 4096 }, 2048)).toEqual({ width: 2048, height: 1024 });
    expect(fitTexture({ width: 1024, height: 1024 }, 2048)).toEqual({ width: 1024, height: 1024 });
  });

  it("phones and low-memory devices take 2048; desktops what the rig asks", () => {
    expect(deviceTextureCap(844, 8)).toBe(2048);
    expect(deviceTextureCap(2560, 4)).toBe(2048);
    expect(deviceTextureCap(1440, undefined)).toBe(Infinity);
    expect(deviceTextureCap(2560, 16)).toBe(Infinity);
  });
});

describe("Epsilon and framing", () => {
  it("Epsilon takes Haru's ids, minus Haru's arm sets, and adds tears, anger and sweat", () => {
    const v = values("neutral", 0.6);
    const out = rigValues(EPSILON_RIG, v);
    expect(out.PARAM_MOUTH_OPEN_Y).toBeCloseTo(v.PARAM_MOUTH_OPEN_Y);
    expect(out.PARAM_ARM_L_A).toBeUndefined();
    expect(rigExtras(EPSILON_RIG, {}, 0.8).PARAM_TEAR).toBeCloseTo(0.8);
    expect(rigExtras(EPSILON_RIG, { angry: 1 }).PARAM_RAGE).toBe(1);
    expect(rigExtras(EPSILON_RIG, {}, 0).PARAM_TEAR).toBeUndefined();
  });

  it("every model's face lands at the same height and size on stage", () => {
    const small = { minX: -0.1, maxX: 0.1, minY: 0.5, maxY: 0.7 };
    const large = { minX: -10, maxX: 10, minY: 30, maxY: 50 };
    for (const face of [small, large]) {
      const m = faceMatrix(face, 1.6, 0.24, 0.35);
      const top = m[5]! * face.maxY + m[13]!;
      const bottom = m[5]! * face.minY + m[13]!;
      expect(top - bottom).toBeCloseTo(0.48);
      expect((top + bottom) / 2).toBeCloseTo(1 - 0.7);
      expect(m[0]! * ((face.minX + face.maxX) / 2) + m[12]!).toBeCloseTo(0);
    }
  });
});

describe("IceGirl", () => {
  it("keeps her crown and ice wings switched off, and maps blush, tears and the anger mark", () => {
    const extras = rigExtras(ICE_RIG, { angry: 1 }, 0.7);
    expect(extras.Param40).toBe(1);
    expect(extras.Param41).toBe(1);
    expect(extras.Param33).toBe(1);
    expect(extras.Param44).toBeCloseTo(0.7);
    expect(rigValues(ICE_RIG, { ...values(), PARAM_TERE: 0.6 }).Param31).toBeCloseTo(0.6);
  });
});

describe("Cincau and Alexia", () => {
  it("Ellie's Cincau: dress on, beret and bald off; heavy blush for blush, her mad brows for anger", () => {
    const extras = rigExtras(CINCAU_RIG, { angry: 1, heartbroken: 1 }, 0.5);
    expect(extras.Param9).toBe(1);
    expect(extras.Param10).toBe(0);
    expect(extras.Param12).toBe(0);
    expect(extras.Param13).toBe(1);
    expect(extras.Param8).toBeCloseTo(0.55);
    expect(extras.Param).toBeCloseTo(0.5);
    const v = rigValues(CINCAU_RIG, { ...values("neutral", 0.7), PARAM_TERE: 0.8 });
    expect(v.Param7).toBeCloseTo(0.8);
    expect(v.ParamMouthOpen).toBeGreaterThan(0.4);
  });

  it("Yuri's Alexia: one eye colour, no sunglasses, glasses or pose; ears and tail hidden; 0..30 switches", () => {
    const extras = rigExtras(ALEXIA_RIG, { angry: 1 }, 1);
    expect(extras.Param62).toBe(30);
    expect(extras.Param63).toBe(30);
    expect(extras.Param11).toBe(0);
    expect(extras.Param64).toBe(0);
    expect(extras.Param57).toBe(14);
    expect(extras.Param59).toBe(30);
    expect(ALEXIA_RIG.hiddenParts).toEqual(expect.arrayContaining(["Part21", "Part22", "Part15", "ArtMesh202_Skinning", "Part9"]));
    expect(rigValues(ALEXIA_RIG, { ...values(), PARAM_TERE: 0.5 }).Param58).toBeCloseTo(15);
  });
});

