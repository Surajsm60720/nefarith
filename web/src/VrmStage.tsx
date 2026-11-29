import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM, type VRMHumanBoneName } from "@pixiv/three-vrm";
import type { CastAgent } from "./cast.ts";
import { vrmUrl } from "./cast.ts";
import { expressionForEmotion } from "./expressions.ts";
import { approach, blinkWeight, moodPosture, nextBlinkIn, profileFor } from "./motion.ts";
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

const MOOD_PRESETS = ["happy", "relaxed", "sad", "angry", "surprised"] as const;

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
    const timer = new THREE.Timer();
    const profile = profileFor(agent.id);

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

    // Where she looks: the camera, plus small wandering offsets.
    const gaze = new THREE.Object3D();
    scene.add(gaze);

    function report(next: StageStatus, detail: string) {
      if (disposed) return;
      setStatus(next);
      onStatusRef.current?.(next, detail);
    }

    function clearVrm() {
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
      gaze.position.set(0, centerY + span * 0.18, distance);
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
        if (loaded.lookAt) loaded.lookAt.target = gaze;
        scene.add(loaded.scene);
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
    let glanceUntil = 0;
    const glanceOffset = new THREE.Vector3();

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
      const { emotion: mood, amp: level, mouth: shape, activity: state } = live.current;
      const still = reducedRef.current;
      const posture = moodPosture(mood);
      const energy = still ? 0 : profile.energy * posture.energy;
      const speed = profile.tempo;

      // Rest pose: arms down, elbows soft — never the T-pose.
      const arm = Math.PI / 2 - 0.22 - profile.armsOut;
      const breathe = Math.sin(t * 1.5 * speed);
      bone("leftUpperArm")?.rotation.set(0, 0, -arm + breathe * 0.01 * energy);
      bone("rightUpperArm")?.rotation.set(0, 0, arm - breathe * 0.01 * energy);
      bone("leftLowerArm")?.rotation.set(0, -profile.elbowBend, 0);
      bone("rightLowerArm")?.rotation.set(0, profile.elbowBend, 0);

      // Breathing, sway, and weight shift scaled by her energy.
      const sway = Math.sin(t * 0.6 * speed);
      bone("spine")?.rotation.set(breathe * 0.012 * energy, sway * 0.02 * energy, sway * 0.012 * energy);
      bone("chest")?.rotation.set(breathe * 0.018 * energy, 0, 0);
      bone("hips")?.rotation.set(0, sway * 0.03 * energy, Math.sin(t * 0.3 * speed) * 0.015 * energy);
      const bounce = state === "speaking" ? level * 0.02 * energy : 0;
      const chin = smooth("chin", profile.chin + posture.chin + (state === "thinking" ? 0.06 : 0), 3, dt);
      const tilt = smooth("tilt", profile.headTilt + posture.tilt, 3, dt);
      bone("neck")?.rotation.set(-chin * 0.4 + bounce, 0, tilt * 0.4);
      bone("head")?.rotation.set(
        -chin * 0.6 + Math.sin(t * 0.9 * speed) * 0.01 * energy,
        Math.sin(t * 0.45 * speed) * 0.04 * energy,
        tilt * 0.6,
      );

      // Gaze: hold eye contact, glance away now and then (more when thinking or shy).
      if (t > glanceUntil) {
        const wander = state === "thinking" ? 1 : profile.glance;
        if (!still && Math.random() < wander * 0.004) {
          glanceOffset.set((Math.random() - 0.5) * 0.6, (Math.random() - 0.3) * 0.3, 0);
          glanceUntil = t + 0.6 + Math.random() * 1.2;
        } else {
          glanceOffset.set(0, 0, 0);
        }
      }
      if (state === "thinking") glanceOffset.set(0.35, 0.25, 0);
      gaze.position.x = approach(gaze.position.x, glanceOffset.x, 6, dt);

      const expr = current.expressionManager;
      if (expr) {
        // Mood: blend the matching expression in and the others out.
        const preset = expressionForEmotion(mood);
        for (const name of MOOD_PRESETS) {
          const target = name === preset ? (state === "thinking" ? 0.35 : 0.7) : 0;
          expr.setValue(name, smooth(name, target, 5, dt));
        }

        // Blink at irregular intervals (less when smiling, which already narrows the eyes).
        if (!still && t >= blinkAt) {
          lastBlink = t;
          blinkAt = t + nextBlinkIn(profile.blinkEvery);
        }
        const happy = weights.happy ?? 0;
        expr.setValue("blink", blinkWeight(t, lastBlink) * (1 - happy * 0.6));

        // Lip sync: the jaw opens fast and closes a little slower, like a real
        // mouth; the vowel shape (spread, round, open) blends underneath.
        const talking = state === "speaking" && shape;
        const open = smoothJaw(talking ? Math.min(1, shape.open * 1.15) : 0, dt);
        for (const name of ["aa", "ih", "ou", "ee", "oh"] as const) {
          const target = talking ? shape.shape[name] * open : 0;
          expr.setValue(name, smooth(name, target, 26, dt));
        }
      }

      current.update(dt);
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearVrm();
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
    };
  }, [agent]);

  return (
    <div className="vrm-stage" data-status={status}>
      <div className="vrm-canvas" ref={hostRef} aria-hidden="true" />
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
