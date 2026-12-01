import { describe, expect, it } from "vitest";
import { composeFace, FACE_MORPHS, MoodMixer, type FaceMorph, type FaceOutput } from "../moods.ts";
import {
  armParts,
  armsCrossedFor,
  CROSSED_ARM_L,
  CROSSED_ARM_R,
  HARU_PARAMS,
  haruValues,
  mouthFor,
  REST_MOUTH,
  restMouthFor,
  viewerAngles,
  withBlush,
  withExpression,
  type ExpressionParam,
  type HaruPose,
} from "./haruParams.ts";
import { parseCastIndex, portraitMatrix } from "./runtime.ts";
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

// Haru's Blushing.exp3.json (standard Haru), as the stage loads it.
const BLUSHING: ExpressionParam[] = [
  { Id: "PARAM_EYE_L_OPEN", Value: -0.1, Blend: "Add" },
  { Id: "PARAM_EYE_R_OPEN", Value: -0.1, Blend: "Add" },
  { Id: "PARAM_EYE_FORM", Value: 0.3, Blend: "Add" },
  { Id: "PARAM_BROW_L_ANGLE", Value: 0.25, Blend: "Add" },
  { Id: "PARAM_BROW_R_ANGLE", Value: 0.25, Blend: "Add" },
  { Id: "PARAM_MOUTH_FORM", Value: -0.5, Blend: "Add" },
  { Id: "PARAM_TERE", Value: 1, Blend: "Add" },
];

/** Haru's values for a mood after it has settled. */
function settled(mood: Parameters<MoodMixer["set"]>[0], intensity = 1) {
  const mixer = new MoodMixer("nef");
  mixer.set(mood, intensity, 0);
  const frame = mixer.sample(5);
  const out = composeFace(frame.face, { blink: 0, open: 0, visemes: CLOSED, laughPulse: 0 }, frame.visemeScale);
  return withBlush(haruValues(out, REST, armsCrossedFor(frame.dominant)), BLUSHING, frame.blush);
}

describe("haruValues", () => {
  it("drives every listed parameter and nothing else", () => {
    const values = haruValues(face(), REST);
    expect(Object.keys(values).sort()).toEqual([...HARU_PARAMS].sort());
  });

  it("rests with open eyes, a closed mouth, a dry half-smile, and no blush", () => {
    const v = haruValues(face(), REST);
    expect(v.PARAM_EYE_L_OPEN).toBe(1);
    expect(v.PARAM_MOUTH_OPEN_Y).toBe(0);
    expect(v.PARAM_MOUTH_FORM).toBeCloseTo(REST_MOUTH);
    expect(v.PARAM_TERE).toBe(0);
    expect(v.PARAM_ANGLE_X).toBe(0);
    expect(v.PARAM_ARM_L_A).toBe(0.5);
    expect(v.PARAM_ARM_L_B).toBe(0);
  });

  it("closes the eyes for a blink", () => {
    expect(haruValues(face({}, { blink: 1 }), REST).PARAM_EYE_L_OPEN).toBe(0);
  });

  it("happy smiles; angry and heartbroken turn the mouth down (as Angry/Sad.exp3)", () => {
    expect(settled("happy").PARAM_MOUTH_FORM).toBeGreaterThan(0.8);
    expect(settled("angry").PARAM_MOUTH_FORM).toBeLessThan(-0.3);
    expect(settled("heartbroken").PARAM_MOUTH_FORM).toBeLessThan(0);
  });

  it("laughing closes the eyes into smile arcs and opens the mouth (as Smile.exp3)", () => {
    const v = settled("laughing");
    expect(v.PARAM_EYE_L_SMILE).toBeGreaterThan(0.8);
    expect(v.PARAM_EYE_L_OPEN).toBeLessThan(0.2);
    expect(v.PARAM_MOUTH_OPEN_Y).toBeGreaterThan(0.2);
  });

  it("angry lowers the inner brows and narrows the eyes; heartbroken raises the brows", () => {
    const angry = settled("angry");
    const sad = settled("heartbroken");
    expect(angry.PARAM_BROW_L_ANGLE).toBeLessThan(-0.5);
    expect(angry.PARAM_EYE_FORM).toBeLessThan(0);
    expect(sad.PARAM_BROW_L_ANGLE).toBeGreaterThan(0.5);
    expect(sad.PARAM_EYE_FORM).toBeGreaterThan(0);
  });

  it("flustered and tsundere blush through the Blushing expression", () => {
    expect(settled("flustered").PARAM_TERE).toBeGreaterThan(0.6);
    expect(settled("tsundere").PARAM_TERE).toBeGreaterThan(0.4);
    expect(settled("happy").PARAM_TERE).toBe(0);
  });

  it("scared widens the eyes and shrinks the pupils (as Surprised.exp3)", () => {
    const v = settled("scared");
    expect(v.PARAM_EYE_L_OPEN).toBeGreaterThan(1);
    expect(v.PARAM_EYE_BALL_FORM).toBeLessThan(-0.3);
  });

  it("whisper half-closes the eyes", () => {
    const v = settled("whisper");
    expect(v.PARAM_EYE_L_OPEN).toBeLessThan(0.75);
    expect(v.PARAM_EYE_L_OPEN).toBeGreaterThan(0.1);
  });

  it("keeps head and body inside Haru's ranges", () => {
    const wild: HaruPose = { ...REST, headYaw: 3, turn: 3, chin: -3, tilt: 3, lean: 3, arms: 9, hop: 1, shiver: 1 };
    const v = haruValues(face(), wild);
    for (const id of ["PARAM_ANGLE_X", "PARAM_ANGLE_Y", "PARAM_ANGLE_Z"] as const) expect(Math.abs(v[id])).toBeLessThanOrEqual(30);
    for (const id of ["PARAM_BODY_ANGLE_X", "PARAM_BODY_ANGLE_Y", "PARAM_BODY_ANGLE_Z"] as const) expect(Math.abs(v[id])).toBeLessThanOrEqual(10);
    expect(Math.abs(v.PARAM_ARM_L_A)).toBeLessThanOrEqual(1);
    expect(withBlush(v, BLUSHING, 2).PARAM_TERE).toBe(1);
  });

  it("follows the eyes: screen right is +EyeBallX, up is +EyeBallY, capped at 1", () => {
    const v = haruValues(face(), { ...REST, eyeYaw: 0.175, eyePitch: -0.6 });
    expect(v.PARAM_EYE_BALL_X).toBeCloseTo(0.5);
    expect(v.PARAM_EYE_BALL_Y).toBe(-1);
  });
});

describe("arm pose", () => {
  it("folds the arms for tsundere, jealous, and angry only", () => {
    expect(armsCrossedFor("tsundere")).toBe(true);
    expect(armsCrossedFor("jealous")).toBe(true);
    expect(armsCrossedFor("angry")).toBe(true);
    for (const mood of ["neutral", "happy", "laughing", "flustered", "heartbroken", "scared", "whisper"] as const) {
      expect(armsCrossedFor(mood)).toBe(false);
    }
  });

  it("switches the pose3 arm parts (the framework cross-fades them)", () => {
    expect(armParts(false)).toEqual({
      PARTS_01_ARM_L_A_001: 1,
      PARTS_01_ARM_R_A_001: 1,
      PARTS_01_ARM_L_B_001: 0,
      PARTS_01_ARM_R_B_001: 0,
    });
    expect(armParts(true).PARTS_01_ARM_L_B_001).toBe(1);
    expect(armParts(true).PARTS_01_ARM_L_A_001).toBe(0);
  });

  it("holds the fold from Haru's own crossed-arm motion while crossed", () => {
    const v = settled("tsundere");
    expect(v.PARAM_ARM_L_B).toBeCloseTo(CROSSED_ARM_L, 0);
    expect(v.PARAM_ARM_R_B).toBeCloseTo(CROSSED_ARM_R, 0);
  });
});

describe("withExpression", () => {
  it("adds, multiplies, and overwrites by weight, ignoring ids it doesn't drive", () => {
    const base = haruValues(face(), REST);
    const out = withExpression(
      base,
      [
        { Id: "PARAM_EYE_FORM", Value: 1, Blend: "Add" },
        { Id: "PARAM_EYE_L_OPEN", Value: 0, Blend: "Multiply" },
        { Id: "PARAM_ANGLE_X", Value: 10, Blend: "Overwrite" },
        { Id: "PARAM_NOT_HERE", Value: 5, Blend: "Add" },
      ],
      0.5,
    );
    expect(out.PARAM_EYE_FORM).toBeCloseTo(0.5);
    expect(out.PARAM_EYE_L_OPEN).toBeCloseTo(0.5);
    expect(out.PARAM_ANGLE_X).toBeCloseTo(5);
    expect("PARAM_NOT_HERE" in out).toBe(false);
  });

  it("without the Blushing file, blush still drives the cheek flush", () => {
    expect(withBlush(haruValues(face(), REST), null, 0.6).PARAM_TERE).toBeCloseTo(0.6);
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
  const ALL = new Set(["nef", "yuri", "capella", "amethyst", "sonora"]);
  const SOME = new Set(["nef", "yuri"]);

  it("any companion with a 2D set can go 2D; one choice covers the cast", () => {
    for (const id of ALL) expect(rendererFor(id, "2d", ALL)).toBe("2d");
    expect(hasLive2D("capella", SOME)).toBe(false);
    expect(rendererFor("capella", "2d", SOME)).toBe("3d");
    expect(rendererFor("nef", "2d", new Set())).toBe("3d");
    expect(rendererFor("nef", "3d", ALL)).toBe("3d");
    expect(rendererFor(null, "2d", ALL)).toBe("3d");
  });

  it("a viewer who chose 2D waits for the set check instead of loading the VRM first", () => {
    expect(figureFor("yuri", "2d", null)).toBe("wait");
    expect(figureFor("yuri", "2d", ALL)).toBe("2d");
    expect(figureFor("yuri", "2d", new Set())).toBe("3d");
    expect(figureFor("yuri", "3d", null)).toBe("3d");
  });

  it("reads the cast index strictly", () => {
    expect([...parseCastIndex({ agents: ["nef", "yuri"] })]).toEqual(["nef", "yuri"]);
    expect(parseCastIndex({ agents: ["nef", "../x", 3] }).size).toBe(1);
    expect(parseCastIndex("<!doctype html>").size).toBe(0);
    expect(parseCastIndex(null).size).toBe(0);
  });
});

describe("resting mouths", () => {
  it("follow each character: Sunny brightest, Ellie's a hmph, Nef dry", () => {
    expect(restMouthFor("sonora")).toBeGreaterThan(restMouthFor("yuri"));
    expect(restMouthFor("yuri")).toBeGreaterThan(restMouthFor("nef"));
    expect(restMouthFor("nef")).toBeGreaterThan(restMouthFor("capella"));
    expect(restMouthFor("someone-new")).toBe(REST_MOUTH);
    const v = haruValues(face(), REST, false, restMouthFor("sonora"));
    expect(v.PARAM_MOUTH_FORM).toBeCloseTo(0.9);
  });

  it("Ellie's tsundere is the strongest in the cast", () => {
    const blushOf = (id: string) => {
      const mixer = new MoodMixer(id);
      mixer.set("tsundere", 1, 0);
      return mixer.sample(5);
    };
    const ellie = blushOf("capella");
    for (const id of ["nef", "yuri", "amethyst", "sonora"]) {
      const other = blushOf(id);
      expect(ellie.blush).toBeGreaterThanOrEqual(other.blush);
      expect(ellie.face.BRW_Angry).toBeGreaterThanOrEqual(other.face.BRW_Angry);
    }
  });
});
