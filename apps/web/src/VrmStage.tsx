import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import {
  VRMExpression,
  VRMExpressionMorphTargetBind,
  VRMLoaderPlugin,
  VRMUtils,
  type VRM,
  type VRMHumanBoneName,
} from "@pixiv/three-vrm";
import type { CastAgent } from "./cast.ts";
import { vrmUrl } from "./cast.ts";
import { FaceFx, tintFor } from "./faceFx.ts";
import { GazeController, gazeTarget } from "./gaze.ts";
import { MoodPicker, moodPickerEnabled } from "./MoodPicker.tsx";
import { moodForEmotion } from "./expressions.ts";
import { composeFace, FACE_MORPHS, MoodMixer } from "./moods.ts";
import { approach, blinkWeight, nextBlinkIn, profileFor } from "./motion.ts";
import { stageMoodAge, stageMoodFor } from "./stageMood.ts";
import type { Visemes } from "./visemes.ts";

export type StageStatus = "empty" | "loading" | "ready" | "missing" | "error";

type Mouth = { open: number; shape: Visemes };

type Props = {
  agent: CastAgent;
  emotion: string;
  amp: number;
  mouth?: Mouth;
  activity: "idle" | "thinking" | "speaking" | "sample";
  onStatus?: (status: StageStatus, detail: string) => void;
};

/** Custom expression name for a raw VRoid face morph. */
const fcl = (morph: string) => `fcl:${morph}`;

/**
 * Expose each raw VRoid face morph the mood recipes use as its own
 * expression, so the expression manager sums them with blink and visemes
 * instead of us writing morph influences behind its back.
 */
function registerFaceMorphs(vrm: VRM) {
  const manager = vrm.expressionManager;
  if (!manager) return;
  const meshes: THREE.Mesh[] = [];
  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.isMesh && mesh.morphTargetDictionary && "Fcl_EYE_Close" in mesh.morphTargetDictionary) meshes.push(mesh);
  });
  for (const morph of FACE_MORPHS) {
    const expression = new VRMExpression(fcl(morph));
    for (const mesh of meshes) {
      const index = mesh.morphTargetDictionary?.[`Fcl_${morph}`];
      if (index === undefined) continue;
      expression.addBind(new VRMExpressionMorphTargetBind({ primitives: [mesh], index, weight: 1 }));
    }
    manager.registerExpression(expression);
  }
}

/** Fake vowels for the dev picker's "Talk" toggle. */
function fakeMouth(t: number): Mouth {
  const open = Math.max(0, Math.sin(t * 11) * 0.5 + Math.sin(t * 4.3) * 0.35 + 0.15);
  const phase = Math.floor(t * 5) % 5;
  const shape = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  shape[(["aa", "ih", "ou", "ee", "oh"] as const)[phase]] = 1;
  return { open, shape };
}

/** Lift a dark accent colour so it reads as light. */
function lightFrom(accent: string, toward: number): THREE.Color {
  return new THREE.Color(accent).lerp(new THREE.Color(0xffffff), toward);
}

/**
 * One companion on the stage: loads her VRM, stands her naturally, and keeps
 * her alive — breathing, blinking, holding eye contact, showing her mood, and
 * shaping her mouth to the voice. Only one model is ever loaded.
 */
export function VrmStage({ agent, emotion, amp, mouth, activity, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const live = useRef({ emotion, amp, mouth, activity });
  const onStatusRef = useRef(onStatus);
  const reducedRef = useRef(false);
  const [status, setStatus] = useState<StageStatus>("empty");
  const [picker] = useState(moodPickerEnabled);
  const [devTalking, setDevTalking] = useState(false);
  const devTalkRef = useRef(false);
  devTalkRef.current = devTalking;

  live.current = { emotion, amp, mouth, activity };
  onStatusRef.current = onStatus;

  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync = () => {
      reducedRef.current = media.matches;
    };
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let frame = 0;
    let vrm: VRM | null = null;
    let fx: FaceFx | null = null;
    let posedVrm: VRM | null = null;
    const timer = new THREE.Timer();
    const profile = profileFor(agent.id);
    const mixer = new MoodMixer(agent.id);
    const eyes = new GazeController();
    let moodSeq = -1;
    let fallbackEmotion: string | null = null;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(22, 1, 0.1, 20);
    camera.position.set(0, 1.35, 2.4);

    // Transparent canvas: the stage's own spotlight shows through behind her.
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);

    // Soft key from the front, her colour as fill and as a rim behind her.
    scene.add(new THREE.HemisphereLight(0xffffff, lightFrom(agent.accent, 0.35), 0.9));
    const key = new THREE.DirectionalLight(0xfff6ee, 1.05);
    key.position.set(0.8, 1.8, 2.2);
    scene.add(key);
    const rim = new THREE.DirectionalLight(lightFrom(agent.accent, 0.45), 2.6);
    rim.position.set(-1.2, 1.9, -1.6);
    scene.add(rim);

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

    // Where her eyes aim: the viewer (the camera, or a tracked face), plus the gaze offset.
    const gaze = new THREE.Object3D();
    scene.add(gaze);
    const viewer = new THREE.Vector3();
    const right = new THREE.Vector3();
    const up = new THREE.Vector3();
    const headAt = new THREE.Vector3();

    function report(next: StageStatus, detail: string) {
      if (disposed) return;
      setStatus(next);
      onStatusRef.current?.(next, detail);
    }

    function clearVrm() {
      fx?.dispose();
      fx = null;
      if (!vrm) return;
      scene.remove(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
      vrm = null;
    }

    const bone = (name: VRMHumanBoneName) => vrm?.humanoid?.getNormalizedBoneNode(name) ?? null;

    /** Head-and-shoulders to waist, like a visual-novel portrait. */
    function frameShot(target: VRM) {
      target.scene.updateMatrixWorld(true);
      const head = target.humanoid?.getNormalizedBoneNode("head");
      const hips = target.humanoid?.getNormalizedBoneNode("hips");
      const headY = head ? head.getWorldPosition(new THREE.Vector3()).y : 1.4;
      const hipsY = hips ? hips.getWorldPosition(new THREE.Vector3()).y : 0.9;
      // Room above the head bone for hair (and a crown or hat), down to just below the hips.
      const top = headY + (headY - hipsY) * 0.68;
      const bottom = hipsY - (headY - hipsY) * 0.18;
      const span = top - bottom;
      const centerY = (top + bottom) / 2;
      const fov = THREE.MathUtils.degToRad(camera.fov);
      const distance = span / 2 / Math.tan(fov / 2) / Math.min(1, camera.aspect * 1.15);
      camera.position.set(0, centerY + span * 0.04, distance);
      camera.lookAt(0, centerY, 0);
    }

    const mount = host;
    function resize() {
      const width = Math.max(mount.clientWidth, 1);
      const height = Math.max(mount.clientHeight, 1);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
      if (vrm) frameShot(vrm);
    }
    const observer = new ResizeObserver(() => resize());
    observer.observe(mount);
    resize();

    report("loading", `Loading ${agent.shortName}…`);
    loader.load(
      vrmUrl(agent),
      (gltf) => {
        const loaded = gltf.userData.vrm as VRM | undefined;
        if (disposed) {
          if (loaded) VRMUtils.deepDispose(loaded.scene);
          return;
        }
        clearVrm();
        if (!loaded) {
          report("error", "VRM data missing in file.");
          return;
        }
        VRMUtils.removeUnnecessaryVertices(gltf.scene);
        VRMUtils.combineSkeletons(gltf.scene);
        VRMUtils.rotateVRM0(loaded);
        loaded.scene.traverse((obj) => {
          obj.frustumCulled = false;
        });
        if (loaded.lookAt) {
          loaded.lookAt.target = gaze;
          // VRoid eyes reach their few degrees only at 90° off-axis; reach them sooner
          // and a little further, so glances and side-eye read on screen.
          const applier = loaded.lookAt.applier as unknown as Partial<Record<string, { inputMaxValue: number; outputScale: number }>>;
          for (const key of ["rangeMapHorizontalInner", "rangeMapHorizontalOuter", "rangeMapVerticalDown", "rangeMapVerticalUp"]) {
            const map = applier[key];
            if (map) {
              map.inputMaxValue = 50;
              map.outputScale *= 1.25;
            }
          }
        }
        registerFaceMorphs(loaded);
        scene.add(loaded.scene);
        fx?.dispose();
        fx = new FaceFx(loaded, tintFor(agent.id));
        vrm = loaded;
        frameShot(loaded);
        report("ready", `${agent.shortName} on stage`);
      },
      undefined,
      (error) => {
        if (disposed) return;
        clearVrm();
        const message = error instanceof Error ? error.message : String(error);
        if (/404|Not Found|Failed to fetch|load/i.test(message)) report("missing", `No VRM for ${agent.shortName} yet`);
        else report("error", message || "Could not load VRM");
      },
    );

    // Smoothed state, so nothing snaps.
    const weights: Record<string, number> = {};
    const smooth = (name: string, target: number, rate: number, dt: number) => {
      const next = approach(weights[name] ?? 0, target, rate, dt);
      weights[name] = next;
      return next;
    };
    let jaw = 0;
    const smoothJaw = (target: number, dt: number) => {
      jaw = approach(jaw, target, target > jaw ? 38 : 16, dt);
      return jaw;
    };
    let blinkAt = 1 + Math.random() * 2;
    let lastBlink = -10;

    /** Pick up a new mood from the hub (or the dev picker), else follow the sentence emotion. */
    function syncMood(t: number, emotionNow: string) {
      const stored = stageMoodFor(agent.id);
      if (stored) {
        if (stored.seq === moodSeq) return;
        moodSeq = stored.seq;
        fallbackEmotion = null;
        // A mood that began a while ago (stored reply, remounted stage) resumes settled.
        const age = stageMoodAge(stored);
        mixer.set(stored.mood, stored.intensity, t, age > 1 ? age : 0);
        if (age > 1) fx?.settle();
        eyes.react(t);
        return;
      }
      moodSeq = -1;
      if (emotionNow === fallbackEmotion) return;
      fallbackEmotion = emotionNow;
      const fallback = moodForEmotion(emotionNow);
      mixer.set(fallback.mood, fallback.intensity, t);
    }

    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      timer.update(now);
      const dt = Math.min(timer.getDelta(), 0.1);
      const t = timer.getElapsed();
      const current = vrm;
      if (!current) {
        renderer.render(scene, camera);
        return;
      }
      const { emotion: emotionNow, amp: level, activity: state } = live.current;
      const shape = devTalkRef.current ? fakeMouth(t) : live.current.mouth;
      const speaking = devTalkRef.current || state === "speaking";
      const still = reducedRef.current;
      syncMood(t, emotionNow);
      const mood = mixer.sample(t);
      const body = mood.body;
      const energy = still ? 0 : profile.energy * Math.max(0.2, body.energy);
      const speed = profile.tempo;

      // Laugh bounce and fear trembling ride on top of the pose (never under reduced motion).
      const laugh = still ? 0 : body.bounce * mood.laugh;
      const hop = laugh * Math.abs(Math.sin(t * Math.PI * 4.6));
      const shiver = still ? 0 : body.tremble * (Math.sin(t * 61) * 0.6 + Math.sin(t * 43) * 0.4);

      // Rest pose: arms down, elbows soft — never the T-pose.
      // Mood draws the arms in (guarded, shy) or lets them hang.
      const arms = smooth("arms", body.arms, 3, dt);
      const arm = Math.PI / 2 - 0.22 - profile.armsOut + arms * 0.12;
      const elbow = Math.max(0, profile.elbowBend + arms * 0.9);
      const breathe = Math.sin(t * 1.5 * speed);
      bone("leftUpperArm")?.rotation.set(0, 0, -arm + breathe * 0.01 * energy);
      bone("rightUpperArm")?.rotation.set(0, 0, arm - breathe * 0.01 * energy);
      bone("leftLowerArm")?.rotation.set(0, -elbow, 0);
      bone("rightLowerArm")?.rotation.set(0, elbow, 0);

      // Shoulders: tense up (shy, scared), drop (sad), and bounce with a laugh.
      const shoulders = smooth("shoulders", body.shoulders, 4, dt) + hop * 0.09;
      bone("leftShoulder")?.rotation.set(0, 0, shoulders);
      bone("rightShoulder")?.rotation.set(0, 0, -shoulders);

      // Breathing, sway, weight shift scaled by her energy; lean toward or away from the viewer.
      const sway = Math.sin(t * 0.6 * speed);
      const lean = smooth("lean", body.lean, 3, dt);
      bone("spine")?.rotation.set(
        lean * 0.6 + breathe * 0.012 * energy + shiver * 0.003,
        sway * 0.02 * energy,
        sway * 0.012 * energy,
      );
      bone("chest")?.rotation.set(lean * 0.4 + breathe * 0.018 * energy - hop * 0.05, 0, 0);
      bone("hips")?.rotation.set(0, sway * 0.03 * energy, Math.sin(t * 0.3 * speed) * 0.015 * energy);

      // Gaze: eyes lead, the head follows partway; a mood can hold the head turned away.
      const look = eyes.update(t, dt, mood.gaze, { thinking: state === "thinking", still });
      // Blinks stay under reduced motion: they aren't vestibular motion, and a face that never blinks reads as dead.
      if (look.blink && t - lastBlink > 0.6) {
        lastBlink = t;
        blinkAt = t + nextBlinkIn(profile.blinkEvery);
      }
      const bounce = speaking && !devTalkRef.current ? level * 0.02 * energy : 0;
      const chin = smooth("chin", profile.chin + body.chin + (state === "thinking" ? 0.06 : 0), 3, dt) + hop * 0.05;
      const tilt = smooth("tilt", profile.headTilt + body.tilt, 3, dt);
      const turn = smooth("turn", body.turn * eyes.side, 2.5, dt);
      bone("neck")?.rotation.set(-chin * 0.4 + bounce - look.headPitch * 0.4, (turn + look.headYaw) * 0.5, tilt * 0.4);
      bone("head")?.rotation.set(
        -chin * 0.6 + Math.sin(t * 0.9 * speed) * 0.01 * energy - look.headPitch * 0.6 + shiver * 0.004,
        Math.sin(t * 0.45 * speed) * 0.04 * energy + (turn + look.headYaw) * 0.5,
        tilt * 0.6,
      );

      // Aim the eyes: at the viewer, offset by the gaze. VRoid eye bones move
      // only a few degrees, so the offset is exaggerated to read on screen.
      const tracked = gazeTarget();
      camera.updateMatrixWorld();
      right.setFromMatrixColumn(camera.matrixWorld, 0);
      up.setFromMatrixColumn(camera.matrixWorld, 1);
      viewer.copy(camera.position);
      if (tracked) viewer.addScaledVector(right, tracked.x).addScaledVector(up, tracked.y);
      const headNode = current.humanoid?.getRawBoneNode("head");
      if (headNode) headNode.getWorldPosition(headAt);
      else headAt.set(0, viewer.y, 0);
      const reach = viewer.distanceTo(headAt);
      const gain = 2.2;
      const clampAngle = (a: number) => Math.max(-1.3, Math.min(1.3, a * gain));
      gaze.position
        .copy(viewer)
        .addScaledVector(right, Math.tan(clampAngle(look.eyeYaw)) * reach)
        .addScaledVector(up, Math.tan(clampAngle(look.eyePitch)) * reach);

      const expr = current.expressionManager;
      if (expr) {
        // Blink at irregular intervals.
        if (t >= blinkAt) {
          lastBlink = t;
          blinkAt = t + nextBlinkIn(profile.blinkEvery);
        }

        // Lip sync: the jaw opens fast and closes a little slower, like a real
        // mouth; the vowel shape (spread, round, open) blends underneath.
        const talking = speaking && shape;
        const open = smoothJaw(talking ? Math.min(1, shape.open * 1.15) : 0, dt);
        const vowels = { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
        for (const name of ["aa", "ih", "ou", "ee", "oh"] as const) {
          vowels[name] = smooth(name, talking ? shape.shape[name] * open : 0, 26, dt);
        }

        // "Ha-ha": the laugh opens the mouth in pulses when she isn't talking.
        const laughPulse = still ? 0 : mood.laugh * Math.max(0, Math.sin(t * Math.PI * 4.6)) ** 2;
        const out = composeFace(
          mood.face,
          { blink: blinkWeight(t, lastBlink), open, visemes: vowels, laughPulse },
          mood.visemeScale,
        );
        // Dev audition can pin single morphs (window.__moodForce) to calibrate recipes.
        const force = picker ? (window as unknown as { __moodForce?: Record<string, number> }).__moodForce : undefined;
        for (const name of FACE_MORPHS) expr.setValue(fcl(name), force?.[name] ?? out.morphs[name]);
        expr.setValue("blink", out.blink);
        for (const name of ["aa", "ih", "ou", "ee", "oh"] as const) expr.setValue(name, out.visemes[name]);
      }

      fx?.update(dt, t, mood.blush, mood.tears, still);

      if (picker) {
        // Dev audition: where her face is on screen, for screenshots.
        const rect = renderer.domElement.getBoundingClientRect();
        const face = headAt.clone().addScaledVector(up, 0.065);
        const p = face.clone().project(camera);
        const q = face.clone().addScaledVector(up, 0.12).project(camera);
        (window as unknown as { __moodStage?: unknown }).__moodStage = {
          mood: mood.dominant,
          face: mood.face,
          tears: mood.tears,
          x: rect.left + ((p.x + 1) / 2) * rect.width,
          y: rect.top + ((1 - p.y) / 2) * rect.height,
          r: Math.abs(q.y - p.y) * 0.5 * rect.height,
        };
      }
      current.update(dt);
      if (posedVrm !== current) {
        // First frame in her standing pose: start hair and skirt physics from here,
        // not from the T-pose, so they don't whip through the body after load.
        posedVrm = current;
        current.springBoneManager?.setInitState();
        current.springBoneManager?.reset();
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearVrm();
      renderer.dispose();
      // Free the GL context now: toggling 3D/2D often would otherwise exhaust the browser's contexts.
      renderer.forceContextLoss();
      if (picker) delete (window as unknown as { __moodStage?: unknown }).__moodStage;
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
    };
  }, [agent, picker]);

  return (
    <div className="vrm-stage" data-status={status}>
      <div className="vrm-canvas" ref={hostRef} aria-hidden="true" />
      {picker && status === "ready" ? (
        <MoodPicker agentId={agent.id} name={agent.shortName} talking={devTalking} onTalking={setDevTalking} />
      ) : null}
      {status !== "ready" && (
        <div className="sigil" aria-hidden={status === "missing"}>
          <span className="sigil-ring outer" />
          <span className="sigil-ring inner" />
          <span className="sigil-letter">{agent.displayName.charAt(0)}</span>
          {status === "loading" || status === "error" ? (
            <p className="sigil-note">
              {status === "loading" ? `${agent.shortName} is getting ready…` : "Her model didn't load."}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
