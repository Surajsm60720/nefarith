import { describe, expect, it } from "vitest";
import { inTriangle } from "./live2d/runtime.ts";
import { RIGS, touchFrameFor } from "./live2d/rigs.ts";
import {
  busyReaction,
  DEFAULT_TOUCH_FRAME,
  DRAG_SPRING,
  FOLLOW_SPRING,
  kindForZone,
  LINE_GAP,
  LineGate,
  PAT_LEVELS,
  PatMeter,
  pointerGaze,
  dragReach,
  intoCanvas,
  reactionFor,
  setDownReaction,
  springStep,
  TALLY_WINDOW,
  TOP_QUIET,
  TouchTally,
  TOUCH_LEVELS,
  zoneAt,
  zoneBoxes,
  zoneForHitArea,
  type Spring1,
  type TouchKind,
} from "./stageTouch.ts";
import { parseTouchSaid, readingMs, touchUrl } from "./touchVoice.ts";

/** A face 100 wide and 120 tall, centred at (0, 500): model space, y up. */
const FACE = { minX: -50, maxX: 50, minY: 440, maxY: 560 };
/** A point `v` face heights above the face's centre and `u` face widths to the side. */
const at = (u: number, v: number) => zoneAt(u * 100, 500 + v * 120, FACE);

describe("zoneAt", () => {
  it("finds her head, face, shoulders, chest, stomach and arms around her face", () => {
    expect(at(0, 1.2)).toBe("head");
    expect(at(0.8, 0.6)).toBe("head");
    // The top of the face box is fringe and forehead: a pat, not a poke.
    expect(at(0, 0.35)).toBe("head");
    expect(at(0, 0)).toBe("face");
    expect(at(0.3, -0.4)).toBe("face");
    // Hair beside the face.
    expect(at(0.8, 0)).toBe("head");
    expect(at(0, -0.8)).toBe("arm");
    expect(at(0, -1.5)).toBe("chest");
    expect(at(0, -2.6)).toBe("belly");
    expect(at(1.4, -1.5)).toBe("arm");
    expect(at(1.4, -2.6)).toBe("arm");
  });

  it("is nothing above her head, far to the side, or below her stomach", () => {
    expect(at(0, 2)).toBeNull();
    expect(at(1.3, 0.6)).toBeNull();
    expect(at(2.5, -1.5)).toBeNull();
    expect(at(0, -3.6)).toBeNull();
  });

  it("puts a model's own hit areas first", () => {
    const areas = [{ zone: "chest" as const, box: { minX: -10, maxX: 10, minY: 495, maxY: 505 } }];
    expect(zoneAt(0, 500, FACE, DEFAULT_TOUCH_FRAME, areas)).toBe("chest");
    expect(zoneAt(0, 520, FACE, DEFAULT_TOUCH_FRAME, areas)).toBe("face");
  });

  it("names hit areas by what they say they are", () => {
    expect(zoneForHitArea("HitAreaHead")).toBe("head");
    expect(zoneForHitArea("Body")).toBe("chest");
    expect(zoneForHitArea("Belly")).toBe("belly");
    expect(zoneForHitArea("LeftHand")).toBe("arm");
    expect(zoneForHitArea("Tail")).toBeNull();
  });

  it("agrees with its own boxes at their centres", () => {
    const boxes = zoneBoxes(FACE);
    for (const zone of ["head", "face", "chest", "belly"] as const) {
      const b = boxes[zone];
      expect(zoneAt((b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2, FACE)).toBe(zone);
    }
  });

  it("lets a rig trim the frame", () => {
    const frame = touchFrameFor({ touch: { chestBottom: -1.6 } });
    expect(frame.chestBottom).toBe(-1.6);
    expect(frame.headTop).toBe(DEFAULT_TOUCH_FRAME.headTop);
    expect(zoneAt(0, 500 - 1.8 * 120, FACE, frame)).toBe("belly");
    for (const rig of Object.values(RIGS)) expect(touchFrameFor(rig).bellyBottom).toBeLessThan(touchFrameFor(rig).chestBottom);
  });

  it("taps on her head are short pats", () => {
    expect(kindForZone("head")).toBe("pat");
    expect(kindForZone("chest")).toBe("chest");
  });
});

describe("inTriangle", () => {
  it("is inside either winding and outside past an edge", () => {
    expect(inTriangle(1, 1, 0, 0, 4, 0, 0, 4)).toBe(true);
    expect(inTriangle(1, 1, 0, 0, 0, 4, 4, 0)).toBe(true);
    expect(inTriangle(3, 3, 0, 0, 4, 0, 0, 4)).toBe(false);
    expect(inTriangle(-0.1, 1, 0, 0, 4, 0, 0, 4)).toBe(false);
  });
});

describe("PatMeter", () => {
  it("a tap is a short pat: the first level, once", () => {
    const pat = new PatMeter();
    pat.tap(0);
    expect(pat.due()).toBe(1);
    pat.mark(1);
    expect(pat.due()).toBe(0);
  });

  it("sustained rubbing climbs through the levels; a short rub stays small", () => {
    const pat = new PatMeter();
    let t = 0;
    // Rubbing at about two face heights a second, sixty frames a second.
    const rub = (seconds: number) => {
      for (let i = 0; i < seconds * 60; i += 1) {
        t += 1 / 60;
        pat.rub(2 / 60, t);
        pat.update(t, 1 / 60);
      }
    };
    rub(0.7);
    expect(pat.level()).toBe(1);
    rub(2);
    expect(pat.level()).toBe(2);
    rub(2);
    expect(pat.level()).toBe(3);
    expect(pat.value).toBeLessThanOrEqual(1);
  });

  it("doesn't count a flick as a long rub", () => {
    const pat = new PatMeter();
    pat.rub(50, 0);
    expect(pat.level()).toBeLessThanOrEqual(1);
  });

  it("falls away when the rubbing stops, and can react again once it has run down", () => {
    const pat = new PatMeter();
    pat.value = PAT_LEVELS[1] + 0.01;
    expect(pat.due()).toBe(2);
    pat.mark(2);
    let t = 0;
    for (let i = 0; i < 600; i += 1) {
      t += 1 / 60;
      pat.update(t, 1 / 60);
    }
    expect(pat.value).toBe(0);
    pat.tap(t);
    expect(pat.due()).toBe(1);
  });
});

describe("TouchTally", () => {
  it("escalates repeated taps up to the kind's top level", () => {
    const tally = new TouchTally();
    expect(tally.hit("chest", 0)).toBe(1);
    expect(tally.hit("chest", 1)).toBe(2);
    expect(tally.hit("chest", 2)).toBe(3);
    expect(tally.hit("chest", 3)).toBe(3);
    expect(tally.hit("face", 3)).toBe(1);
    expect(tally.hit("face", 4)).toBe(2);
    expect(tally.hit("face", 5)).toBe(TOUCH_LEVELS.face);
  });

  it("counts the chest and stomach together", () => {
    const tally = new TouchTally();
    tally.hit("chest", 0);
    expect(tally.hit("belly", 1)).toBe(2);
  });

  it("forgets taps after the window, and on reset", () => {
    const tally = new TouchTally();
    tally.hit("arm", 0);
    expect(tally.hit("arm", TALLY_WINDOW + 1)).toBe(1);
    tally.hit("belly", 0);
    tally.reset("chest");
    expect(tally.hit("belly", 1)).toBe(1);
  });
});

describe("LineGate", () => {
  it("keeps lines at least LINE_GAP apart", () => {
    const gate = new LineGate();
    expect(gate.open(0, "face")).toBe(true);
    gate.said(0, "face", 1);
    expect(gate.open(LINE_GAP - 0.1, "arm")).toBe(false);
    expect(gate.open(LINE_GAP, "arm")).toBe(true);
  });

  it("after the top level that part goes quiet for a while; other parts don't", () => {
    const gate = new LineGate();
    gate.said(0, "chest", 3);
    const later = LINE_GAP + 0.1;
    expect(gate.quiet(later, "belly")).toBe(true);
    expect(gate.open(later, "chest")).toBe(false);
    expect(gate.open(later, "face")).toBe(true);
    expect(gate.open(TOP_QUIET.chest, "chest")).toBe(true);
  });

  it("a pat at its top level quiets pats, so rubbing on doesn't chatter", () => {
    const gate = new LineGate();
    gate.said(0, "pat", 3);
    expect(gate.open(5, "pat")).toBe(false);
    expect(gate.open(TOP_QUIET.pat, "pat")).toBe(true);
  });
});

describe("reactionFor", () => {
  const cast = ["nef", "yuri", "capella", "amethyst", "sonora"];
  const kinds: TouchKind[] = ["pat", "face", "arm", "chest", "belly", "drag"];

  it("has a face for every companion, kind and level", () => {
    for (const id of cast) {
      for (const kind of kinds) {
        for (let level = 1; level <= TOUCH_LEVELS[kind]; level += 1) {
          const r = reactionFor(id, kind, level);
          expect(r.intensity).toBeGreaterThan(0);
          expect(r.intensity).toBeLessThanOrEqual(1);
          expect(r.hold).toBeGreaterThan(1);
        }
      }
    }
  });

  it("steps back on her chest and stomach, and turns away at the last straw", () => {
    for (const id of cast) {
      expect(reactionFor(id, "chest", 1).recoil).toBeGreaterThan(0);
      expect(reactionFor(id, "chest", 3).away).toBe(true);
      expect(reactionFor(id, "belly", 3).away).toBe(true);
      expect(reactionFor(id, "pat", 1).recoil).toBe(0);
      // Nothing suggestive: a touch there is a blush, a pout, a scold, a giggle or a flinch.
      for (let level = 1; level <= 3; level += 1) {
        expect(["flustered", "angry", "tsundere", "scared", "laughing"]).toContain(reactionFor(id, "chest", level).mood);
      }
    }
  });

  it("each companion is herself: Ellie pouts at a pat, Sunny laughs at a tickle", () => {
    expect(reactionFor("capella", "pat", 1).mood).toBe("tsundere");
    expect(reactionFor("sonora", "belly", 1).mood).toBe("laughing");
    expect(reactionFor("amethyst", "drag", 1).mood).toBe("scared");
  });

  it("clamps levels and falls back to Nef for an unknown companion", () => {
    expect(reactionFor("nef", "drag", 5)).toEqual(reactionFor("nef", "drag", 1));
    expect(reactionFor("someone", "pat", 1)).toEqual(reactionFor("nef", "pat", 1));
    expect(setDownReaction("capella").mood).toBe("tsundere");
  });

  it("while she's answering, a touch only gets a lighter face", () => {
    const r = busyReaction(reactionFor("nef", "chest", 3));
    expect(r.away).toBe(false);
    expect(r.recoil).toBe(0);
    expect(r.intensity).toBeCloseTo(reactionFor("nef", "chest", 3).intensity / 2);
  });
});

describe("the drag spring", () => {
  it("returns to rest with at most a little overshoot", () => {
    const s: Spring1 = { x: 0.4, v: 0 };
    let lowest = s.x;
    for (let i = 0; i < 120; i += 1) {
      springStep(s, 0, 1 / 60, DRAG_SPRING.stiffness, DRAG_SPRING.damping);
      lowest = Math.min(lowest, s.x);
    }
    expect(Math.abs(s.x)).toBeLessThan(0.001);
    // Overshoot under 3% of the distance.
    expect(lowest).toBeGreaterThan(-0.4 * 0.03);
  });

  it("is stable across a long frame, and retargets from where it is", () => {
    const s: Spring1 = { x: 0, v: 0 };
    springStep(s, 1, 0.5, FOLLOW_SPRING.stiffness, FOLLOW_SPRING.damping);
    expect(Number.isFinite(s.x)).toBe(true);
    expect(s.x).toBeGreaterThan(0);
    expect(s.x).toBeLessThan(1.05);
    const mid = s.x;
    springStep(s, 0, 1 / 60, DRAG_SPRING.stiffness, DRAG_SPRING.damping);
    expect(Math.abs(s.x - mid)).toBeLessThan(0.05);
  });

  it("trails the pointer while held", () => {
    const s: Spring1 = { x: 0, v: 0 };
    springStep(s, 0.3, 1 / 60, FOLLOW_SPRING.stiffness, FOLLOW_SPRING.damping);
    expect(s.x).toBeGreaterThan(0);
    expect(s.x).toBeLessThan(0.3);
  });

  it("follows the pointer anywhere on the stage, with no smaller box: the grabbed point reaches every edge", () => {
    // Picked up by her hand at x 0.2: dragged to the far left edge, that hand is at the edge.
    expect(dragReach(-1, 0.2)).toBeCloseTo(-1.2, 6);
    expect(dragReach(1, 0.2)).toBeCloseTo(0.8, 6);
    // Up to the window's top (the canvas reaches under the top bar) and down to its bottom.
    expect(dragReach(1, -0.1)).toBeCloseTo(1.1, 6);
    expect(dragReach(-1, -0.1)).toBeCloseTo(-0.9, 6);
    // Inside the stage, exactly with the pointer (the old limit held her to 0.5 across, 0.32 up).
    expect(dragReach(0.9, 0)).toBeCloseTo(0.9, 6);
    expect(dragReach(0.7, 0)).toBeCloseTo(0.7, 6);
  });

  it("stops at the stage's edge when the pointer leaves it", () => {
    expect(dragReach(3, 0)).toBe(1);
    expect(dragReach(-3, 0.5)).toBe(-1.5);
  });
});

describe("intoCanvas: framed in the stage box, drawn on a canvas that reaches past it", () => {
  const framed = () => {
    const m = new Float32Array(16);
    m[0] = 0.5;
    m[5] = 0.8;
    m[10] = 1;
    m[12] = 0.1;
    m[13] = -0.2;
    m[15] = 1;
    return m;
  };
  /** Pixels from the canvas's top where a model-space y lands. */
  const pixelY = (m: Float32Array, y: number, height: number) => ((1 - (m[5]! * y + m[13]!)) / 2) * height;

  it("puts her where she was in the stage box, under a 56 px top bar and over a 96 px dock", () => {
    const stage = 668;
    const canvas = stage + 56 + 96;
    const before = framed();
    const after = intoCanvas(framed(), canvas, 56, 96);
    for (const y of [-1, 0, 0.5, 1.3]) {
      expect(pixelY(after, y, canvas)).toBeCloseTo(pixelY(before, y, stage) + 56, 4);
    }
    // Sideways nothing changes.
    expect(after[0]).toBe(before[0]);
    expect(after[12]).toBe(before[12]);
  });

  it("no bleed: the same matrix", () => {
    expect([...intoCanvas(framed(), 668, 0, 0)]).toEqual([...framed()]);
  });
});

describe("pointerGaze", () => {
  it("looks toward the pointer, up for above, and stays within her eyes' reach", () => {
    const right = pointerGaze(200, 0, 800);
    expect(right.yaw).toBeGreaterThan(0);
    expect(right.pitch).toBeCloseTo(0);
    expect(pointerGaze(0, -200, 800).pitch).toBeGreaterThan(0);
    const far = pointerGaze(-5000, 5000, 800);
    expect(far.yaw).toBeGreaterThanOrEqual(-0.42);
    expect(far.pitch).toBeGreaterThanOrEqual(-0.32);
  });
});

describe("touch lines from the hub", () => {
  it("builds the hub's path", () => {
    expect(touchUrl({ agentId: "capella", kind: "chest", level: 2 }, "auto")).toBe("/api/stage/touch/capella/chest/2/auto");
    expect(touchUrl({ agentId: "nef", kind: "pat", level: 0 }, "jp")).toBe("/api/stage/touch/nef/pat/1/jp");
  });

  it("takes a line, a gloss and a clip of its own, and nothing else", () => {
    expect(parseTouchSaid({ line: " Hey. ", gloss: "", clip: "/api/stage/touch-clip/nef.pat.1.0.en" })).toEqual({
      line: "Hey.",
      gloss: null,
      clip: "/api/stage/touch-clip/nef.pat.1.0.en",
    });
    expect(parseTouchSaid({ line: "ちょっと。", gloss: "Hey.", clip: "https://elsewhere/x" })).toEqual({ line: "ちょっと。", gloss: "Hey.", clip: null });
    expect(parseTouchSaid({ line: "" })).toBeNull();
    expect(parseTouchSaid(null)).toBeNull();
  });

  it("keeps a line without voice up long enough to read", () => {
    expect(readingMs("Hey.")).toBe(1800);
    expect(readingMs("x".repeat(200))).toBe(5000);
  });
});
