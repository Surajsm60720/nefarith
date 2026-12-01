import { describe, expect, it } from "vitest";
import { composeFace, FACE_MORPHS, MoodMixer, type FaceMorph, type FaceOutput } from "../moods.ts";
import { HARU_PARAMS, haruValues, mouthFor, viewerAngles, type HaruPose } from "./haruParams.ts";
import { portraitMatrix } from "./runtime.ts";
import { figureFor, hasLive2D, rendererFor } from "./renderMode.ts";

const REST: HaruPose = {
  headYaw: 0,
  headPitch: 0,
  eyeYaw: 0,
  eyePitch: 0,
  chin: 0,
  tilt: 0,
  turn: 0,
  lean: 0,
  arms: 0,
  breathe: 0,
  sway: 0,
  hop: 0,
  shiver: 0,
};
const CLOSED = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };

function face(entries: Partial<Record<FaceMorph, number>> = {}, extra: Partial<FaceOutput> = {}): FaceOutput {
  const morphs = {} as Record<FaceMorph, number>;
  for (const name of FACE_MORPHS) morphs[name] = entries[name] ?? 0;
  return { morphs, blink: 0, visemes: { ...CLOSED }, ...extra };
}

/** Haru's values for a mood after it has settled. */
function settled(mood: Parameters<MoodMixer["set"]>[0], intensity = 1) {
  const mixer = new MoodMixer("nef");
  mixer.set(mood, intensity, 0);
  const frame = mixer.sample(5);
  const out = composeFace(frame.face, { blink: 0, open: 0, visemes: CLOSED, laughPulse: 0 }, frame.visemeScale);
  return haruValues(out, frame.blush, frame.tears, REST);
}

describe("haruValues", () => {
  it("drives every listed parameter and nothing else", () => {
    const values = haruValues(face(), 0, 0, REST);
    expect(Object.keys(values).sort()).toEqual([...HARU_PARAMS].sort());
  });

  it("rests with open eyes, a closed mouth, and no blush or tears", () => {
    const v = haruValues(face(), 0, 0, REST);
    expect(v.ParamEyeLOpen).toBe(1);
    expect(v.ParamMouthOpenY).toBe(0);
    expect(v.ParamTere).toBe(0);
    expect(v.ParamTear).toBe(0);
    expect(v.ParamAngleX).toBe(0);
  });

  it("closes the eyes for a blink", () => {
    expect(haruValues(face({}, { blink: 1 }), 0, 0, REST).ParamEyeLOpen).toBe(0);
  });

  it("happy smiles; angry and heartbroken turn the mouth down", () => {
    expect(settled("happy").ParamMouthForm).toBeGreaterThan(0.5);
    expect(settled("angry").ParamMouthForm).toBeLessThan(-0.5);
    expect(settled("heartbroken").ParamMouthForm).toBeLessThan(-0.3);
  });

  it("laughing closes the eyes into smile arcs and opens the mouth", () => {
    const v = settled("laughing");
    expect(v.ParamEyeLSmile).toBeGreaterThan(0.8);
    expect(v.ParamEyeLOpen).toBeLessThan(0.2);
    expect(v.ParamMouthOpenY).toBeGreaterThan(0.2);
  });

  it("angry lowers the inner brows (as F03.exp3); heartbroken raises them (as F04.exp3)", () => {
    const angry = settled("angry");
    const sad = settled("heartbroken");
    expect(angry.ParamBrowLAngle).toBeLessThan(-0.5);
    expect(angry.ParamEyeForm).toBeLessThan(0);
    expect(sad.ParamBrowLAngle).toBeGreaterThan(0.5);
    expect(sad.ParamEyeForm).toBeGreaterThan(0);
  });

  it("flustered and tsundere blush; heartbroken cries", () => {
    expect(settled("flustered").ParamTere).toBeGreaterThan(0.6);
    expect(settled("tsundere").ParamTere).toBeGreaterThan(0.4);
    expect(settled("heartbroken").ParamTear).toBeGreaterThan(0.8);
    expect(settled("happy").ParamTear).toBe(0);
  });

  it("scared widens the eyes and shrinks the pupils", () => {
    const v = settled("scared");
    expect(v.ParamEyeLOpen).toBeGreaterThan(1);
    expect(v.ParamEyeBallForm).toBeLessThan(-0.3);
  });

  it("whisper half-closes the eyes", () => {
    const v = settled("whisper");
    expect(v.ParamEyeLOpen).toBeLessThan(0.75);
    expect(v.ParamEyeLOpen).toBeGreaterThan(0.1);
  });

  it("keeps head and body inside Haru's ranges", () => {
    const wild: HaruPose = { ...REST, headYaw: 3, turn: 3, chin: -3, tilt: 3, lean: 3, arms: 9, hop: 1, shiver: 1 };
    const v = haruValues(face(), 2, 2, wild);
    for (const id of ["ParamAngleX", "ParamAngleY", "ParamAngleZ"] as const) expect(Math.abs(v[id])).toBeLessThanOrEqual(30);
    for (const id of ["ParamBodyAngleX", "ParamBodyAngleY", "ParamBodyAngleZ", "ParamArmLA"] as const) {
      expect(Math.abs(v[id])).toBeLessThanOrEqual(10);
    }
    expect(v.ParamTere).toBe(1);
    expect(v.ParamTear).toBe(1);
  });

  it("follows the eyes: screen right is +EyeBallX, up is +EyeBallY, capped at 1", () => {
    const v = haruValues(face(), 0, 0, { ...REST, eyeYaw: 0.175, eyePitch: -0.6 });
    expect(v.ParamEyeBallX).toBeCloseTo(0.5);
    expect(v.ParamEyeBallY).toBe(-1);
  });
});

describe("mouthFor (lip sync)", () => {
  it("opens with the voice and closes in silence", () => {
    expect(mouthFor(face()).open).toBe(0);
    expect(mouthFor(face({}, { visemes: { ...CLOSED, aa: 0.8 } })).open).toBeGreaterThan(0.75);
  });

  it("spreads for e/i and rounds for o/u", () => {
    expect(mouthFor(face({}, { visemes: { ...CLOSED, ee: 0.6 } })).form).toBeGreaterThan(0.2);
    expect(mouthFor(face({}, { visemes: { ...CLOSED, ou: 0.6 } })).form).toBeLessThan(-0.2);
  });

  it("a small mood mouth (whisper) stays small but speech still opens it", () => {
    const small = face({ MTH_Small: 1, MTH_Joy: 1 });
    expect(mouthFor(small).open).toBeLessThan(0.25);
    expect(mouthFor(face({ MTH_Small: 1 }, { visemes: { ...CLOSED, aa: 0.7 } })).open).toBeGreaterThan(0.6);
  });
});

describe("viewerAngles", () => {
  it("looks straight out with no tracker, and toward a tracked point", () => {
    expect(viewerAngles(null)).toEqual({ yaw: 0, pitch: 0 });
    const a = viewerAngles({ x: 0.6, y: -0.6 }, 0.6);
    expect(a.yaw).toBeCloseTo(Math.PI / 4);
    expect(a.pitch).toBeCloseTo(-Math.PI / 4);
  });
});

describe("portraitMatrix", () => {
  const bounds = { minX: -1, maxX: 1, minY: -4, maxY: 4 };
  it("puts the top of the hair near the top of the frame and centres her", () => {
    const m = portraitMatrix(bounds, 16 / 10, 0, 0.5);
    expect(m[5]! * bounds.maxY + m[13]!).toBeCloseTo(1);
    expect(m[0]! * 0 + m[12]!).toBeCloseTo(0);
    expect(m[0]! / m[5]!).toBeCloseTo(10 / 16);
  });

  it("shows more of her on a narrow screen, keeping the top fixed", () => {
    const wide = portraitMatrix(bounds, 1.6, 0, 0.5);
    const phone = portraitMatrix(bounds, 390 / 600, 0, 0.5);
    expect(phone[5]!).toBeLessThan(wide[5]!);
    expect(phone[5]! * bounds.maxY + phone[13]!).toBeCloseTo(1);
  });
});

describe("renderer choice", () => {
  it("only Nef can go 2D, and only when the Live2D files exist", () => {
    expect(hasLive2D("nef")).toBe(true);
    expect(hasLive2D("yuri")).toBe(false);
    expect(rendererFor("nef", "2d", true)).toBe("2d");
    expect(rendererFor("nef", "2d", false)).toBe("3d");
    expect(rendererFor("yuri", "2d", true)).toBe("3d");
    expect(rendererFor("nef", "3d", true)).toBe("3d");
    expect(rendererFor(null, "2d", true)).toBe("3d");
  });

  it("a viewer who chose 2D waits for the file check instead of loading the VRM first", () => {
    expect(figureFor("nef", "2d", null)).toBe("wait");
    expect(figureFor("nef", "2d", true)).toBe("2d");
    expect(figureFor("nef", "2d", false)).toBe("3d");
    expect(figureFor("nef", "3d", null)).toBe("3d");
    expect(figureFor("yuri", "2d", null)).toBe("3d");
  });
});
