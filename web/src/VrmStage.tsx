import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, type VRM } from "@pixiv/three-vrm";
import type { CastAgent } from "./cast.ts";
import { expressionForEmotion, mouthWeight } from "./expressions.ts";
import { vrmUrl } from "./cast.ts";

export type StageStatus = "empty" | "loading" | "ready" | "missing" | "error";

type Props = {
  agent: CastAgent;
  emotion: string;
  amp: number;
  activity: "idle" | "thinking" | "speaking" | "sample";
  onStatus?: (status: StageStatus, detail: string) => void;
};

function disposeObject(root: THREE.Object3D) {
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const material = mesh.material;
    if (!material) return;
    const list = Array.isArray(material) ? material : [material];
    for (const entry of list) {
      for (const value of Object.values(entry)) {
        if (value && typeof value === "object" && "minFilter" in value && "dispose" in value) {
          (value as THREE.Texture).dispose();
        }
      }
      entry.dispose();
    }
  });
}

export function VrmStage({ agent, emotion, amp, activity, onStatus }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const vrmRef = useRef<VRM | null>(null);
  const emotionRef = useRef(emotion);
  const ampRef = useRef(amp);
  const activityRef = useRef(activity);
  const onStatusRef = useRef(onStatus);
  const reducedRef = useRef(false);
  const [status, setStatus] = useState<StageStatus>("empty");

  emotionRef.current = emotion;
  ampRef.current = amp;
  activityRef.current = activity;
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
    const clock = new THREE.Clock();

    const scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xc9d4e0, 0.045);

    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 20);
    camera.position.set(0, 1.35, 2.15);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    host.appendChild(renderer.domElement);

    const hemi = new THREE.HemisphereLight(0xf4f7fa, 0x6a7a88, 1.05);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 1.15);
    key.position.set(1.4, 2.2, 1.1);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xb8d4e8, 0.55);
    rim.position.set(-1.6, 1.4, -1.2);
    scene.add(rim);

    const floor = new THREE.Mesh(
      new THREE.CircleGeometry(1.4, 48),
      new THREE.MeshStandardMaterial({
        color: 0xd5dde6,
        roughness: 0.92,
        metalness: 0.02,
        transparent: true,
        opacity: 0.55,
      }),
    );
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0;
    scene.add(floor);

    const loader = new GLTFLoader();
    loader.register((parser) => new VRMLoaderPlugin(parser));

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
      vrmRef.current = null;
    }

    function fitCamera(target: VRM) {
      const box = new THREE.Box3().setFromObject(target.scene);
      const size = box.getSize(new THREE.Vector3());
      const center = box.getCenter(new THREE.Vector3());
      const height = Math.max(size.y, 0.8);
      camera.position.set(center.x, center.y + height * 0.12, center.z + Math.max(1.6, height * 1.35));
      camera.lookAt(center.x, center.y + height * 0.18, center.z);
    }

    const mount = host;

    function resize() {
      const width = Math.max(mount.clientWidth, 1);
      const height = Math.max(mount.clientHeight, 1);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height, false);
    }

    const observer = new ResizeObserver(() => resize());
    observer.observe(mount);
    resize();

    report("loading", `Loading ${agent.shortName}…`);

    loader.load(
      vrmUrl(agent),
      (gltf) => {
        if (disposed) {
          const loaded = gltf.userData.vrm as VRM | undefined;
          if (loaded) VRMUtils.deepDispose(loaded.scene);
          return;
        }
        clearVrm();
        const loaded = gltf.userData.vrm as VRM | undefined;
        if (!loaded) {
          report("error", "VRM data missing in file.");
          return;
        }
        VRMUtils.rotateVRM0(loaded);
        loaded.scene.traverse((obj) => {
          obj.frustumCulled = false;
        });
        scene.add(loaded.scene);
        vrm = loaded;
        vrmRef.current = loaded;
        fitCamera(loaded);
        report("ready", `${agent.shortName} on stage`);
      },
      undefined,
      (error) => {
        if (disposed) return;
        clearVrm();
        const message = error instanceof Error ? error.message : String(error);
        if (/404|Not Found|Failed to fetch|load/i.test(message) || message.includes("404")) {
          report("missing", `No VRM for ${agent.shortName} yet`);
        } else {
          report("error", message || "Could not load VRM");
        }
      },
    );

    const tick = () => {
      frame = requestAnimationFrame(tick);
      const dt = clock.getDelta();
      const t = clock.elapsedTime;
      const current = vrm;
      if (current) {
        const expr = current.expressionManager;
        if (expr) {
          for (const name of ["happy", "angry", "sad", "relaxed", "surprised"] as const) {
            expr.setValue(name, 0);
          }
          const preset = expressionForEmotion(emotionRef.current);
          if (preset) expr.setValue(preset, activityRef.current === "thinking" ? 0.35 : 0.72);
          expr.setValue("aa", mouthWeight(ampRef.current));
        }
        if (!reducedRef.current) {
          const breath = 1 + Math.sin(t * 1.6) * 0.012;
          current.scene.scale.setScalar(breath);
          current.scene.rotation.y = Math.sin(t * 0.35) * 0.04;
          if (activityRef.current === "thinking") {
            current.scene.rotation.y += Math.sin(t * 2.2) * 0.015;
          }
        } else {
          current.scene.scale.setScalar(1);
          current.scene.rotation.y = 0;
        }
        current.update(dt);
      }
      renderer.render(scene, camera);
    };
    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      clearVrm();
      disposeObject(floor);
      floor.geometry.dispose();
      (floor.material as THREE.Material).dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === mount) mount.removeChild(renderer.domElement);
      vrmRef.current = null;
    };
  }, [agent]);

  return (
    <div className="vrm-stage" data-status={status} style={{ ["--agent-accent" as string]: agent.accent }}>
      <div className="vrm-canvas" ref={hostRef} aria-hidden="true" />
      {status !== "ready" && (
        <div className="sigil" aria-hidden={status === "missing"}>
          <span className="sigil-ring outer" />
          <span className="sigil-ring inner" />
          <span className="sigil-letter">{agent.displayName.charAt(0)}</span>
          {status === "loading" || status === "error" ? (
            <p className="sigil-note">{status === "loading" ? `${agent.shortName} is getting ready…` : "Her model didn't load."}</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
