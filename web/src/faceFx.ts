/**
 * Blush and tears, built at runtime on any VRoid face (no extra assets).
 *
 * On load we project small grids onto the face skin with raycasts from the
 * front, so the blush patches and tear streaks hug the cheeks, then parent
 * them to the head bone. Everything is a handful of tiny transparent meshes
 * (about a dozen draw calls, hidden when unused) with no per-frame raycasts.
 */

import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";

/** Cheek and tear colours per companion, picked to sit on her skin and palette. */
export type FaceTint = { blush: string; lines: string; tear: string };

export const FACE_TINTS: Record<string, FaceTint> = {
  nef: { blush: "#f08a9a", lines: "#d0566e", tear: "#d8f2f2" },
  yuri: { blush: "#e98aa6", lines: "#c25780", tear: "#e6e4f6" },
  capella: { blush: "#ff6f86", lines: "#e0405e", tear: "#e2f0fb" },
  amethyst: { blush: "#f483ab", lines: "#d24f86", tear: "#e8e6fb" },
  sonora: { blush: "#ff8a78", lines: "#e85a48", tear: "#eaf4fb" },
};

const DEFAULT_TINT: FaceTint = { blush: "#f2889a", lines: "#d4546c", tear: "#e4f0fa" };

export function tintFor(agentId: string): FaceTint {
  return FACE_TINTS[agentId] ?? DEFAULT_TINT;
}

function canvasTexture(size: number, draw: (ctx: CanvasRenderingContext2D, size: number) => void): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  draw(ctx, size);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A soft oval of colour, strongest a little below centre. */
function blushTexture() {
  return canvasTexture(128, (ctx, s) => {
    const g = ctx.createRadialGradient(s / 2, s * 0.52, 0, s / 2, s * 0.52, s / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.45, "rgba(255,255,255,0.7)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, s, s);
  });
}

/** Three short diagonal strokes, the anime "blushing hard" mark. */
function linesTexture() {
  return canvasTexture(128, (ctx, s) => {
    ctx.strokeStyle = "rgba(255,255,255,1)";
    ctx.lineCap = "round";
    ctx.lineWidth = s * 0.055;
    for (let i = 0; i < 3; i += 1) {
      const x = s * (0.3 + i * 0.19);
      ctx.beginPath();
      ctx.moveTo(x + s * 0.07, s * 0.3);
      ctx.lineTo(x - s * 0.07, s * 0.68);
      ctx.stroke();
    }
  });
}

type Ray = { raycaster: THREE.Raycaster; target: THREE.Object3D };

/** Where the face surface is at (x, y) seen from the front, in world space. */
function surfaceAt(ray: Ray, x: number, y: number, z: number): { point: THREE.Vector3; normal: THREE.Vector3 } | null {
  ray.raycaster.set(new THREE.Vector3(x, y, z + 0.5), new THREE.Vector3(0, 0, -1));
  const hit = ray.raycaster.intersectObject(ray.target, false)[0];
  if (!hit) return null;
  const normal = hit.face ? hit.face.normal.clone() : new THREE.Vector3(0, 0, 1);
  // Face normals come back in object space.
  normal.transformDirection(hit.object.matrixWorld);
  if (normal.z < 0) normal.negate();
  return { point: hit.point.clone(), normal };
}

/** A grid draped over the face, centred at (cx, cy), in `parent`'s local space. */
function drapedPatch(ray: Ray, parent: THREE.Object3D, cx: number, cy: number, cz: number, width: number, height: number, lift: number) {
  const segments = 8;
  const geometry = new THREE.PlaneGeometry(width, height, segments, segments);
  const position = geometry.attributes.position as THREE.BufferAttribute;
  const toLocal = parent.matrixWorld.clone().invert();
  // Vertices that miss the skin (past the face edge) go transparent instead of floating.
  const colors = new Float32Array(position.count * 4);
  let lastZ = cz;
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) {
    const x = cx + position.getX(i);
    const y = cy + position.getY(i);
    const hit = surfaceAt(ray, x, y, cz);
    // Hits on the far side of a turned cheek face away from the viewer: drop them too.
    const usable = hit && hit.normal.z > 0.35;
    if (hit && usable) {
      v.copy(hit.point).addScaledVector(hit.normal, lift);
      lastZ = hit.point.z;
    } else {
      v.set(x, y, lastZ + lift);
    }
    colors.set([1, 1, 1, usable ? 1 : 0], i * 4);
    v.applyMatrix4(toLocal);
    position.setXYZ(i, v.x, v.y, v.z);
  }
  geometry.setAttribute("color", new THREE.Float32BufferAttribute(colors, 4));
  position.needsUpdate = true;
  geometry.computeBoundingSphere();
  return geometry;
}

/** Points down the cheek from below the eye, hugging the skin, in `parent` space. */
function tearPath(ray: Ray, parent: THREE.Object3D, x: number, y: number, z: number, length: number, drift: number) {
  const toLocal = parent.matrixWorld.clone().invert();
  const points: THREE.Vector3[] = [];
  const steps = 14;
  for (let i = 0; i <= steps; i += 1) {
    const f = i / steps;
    const px = x + drift * f * f;
    const py = y - length * f;
    const hit = surfaceAt(ray, px, py, z);
    // The path ends where the cheek turns away (or the face ends).
    if (!hit || hit.normal.z < 0.3) break;
    points.push(hit.point.clone().addScaledVector(hit.normal, 0.0012).applyMatrix4(toLocal));
  }
  if (points.length < 2) {
    const start = new THREE.Vector3(x, y, z).applyMatrix4(toLocal);
    points.splice(0, points.length, start, start.clone().add(new THREE.Vector3(0, -length * 0.3, 0)));
  }
  return new THREE.CatmullRomCurve3(points);
}

const STREAK_VERTEX = /* glsl */ `
attribute float along;
varying float vAlong;
varying vec2 vUv;
void main() {
  vAlong = along;
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const STREAK_FRAGMENT = /* glsl */ `
uniform vec3 tint;
uniform float reach;
uniform float alpha;
varying float vAlong;
varying vec2 vUv;
void main() {
  if (vAlong > reach) discard;
  float across = abs(vUv.y - 0.5) * 2.0;
  float body = smoothstep(1.0, 0.2, across);
  float shine = smoothstep(0.35, 0.0, abs(vUv.y - 0.38) * 2.0);
  float tip = smoothstep(reach, reach - 0.06, vAlong);
  float a = alpha * body * (0.55 + 0.45 * tip) * (1.0 - vAlong * 0.35);
  gl_FragColor = vec4(mix(tint, vec3(1.0), shine * 0.7), a);
}`;

const WATER_VERTEX = /* glsl */ `
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vNormal = normalize(normalMatrix * normal);
  vView = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const WATER_FRAGMENT = /* glsl */ `
uniform vec3 tint;
uniform float alpha;
varying vec3 vNormal;
varying vec3 vView;
void main() {
  vec3 n = normalize(vNormal);
  float rim = pow(1.0 - max(dot(n, vView), 0.0), 2.0);
  vec3 light = normalize(vec3(-0.35, 0.6, 0.7));
  float spec = pow(max(dot(reflect(-light, n), vView), 0.0), 24.0);
  vec3 color = mix(tint, vec3(1.0), clamp(spec * 1.4 + rim * 0.3, 0.0, 1.0));
  gl_FragColor = vec4(color, alpha * (0.35 + 0.45 * rim + 0.6 * spec));
}`;

/** Clear water: see-through in the middle, bright at the rim, a white glint. */
function waterMaterial(tint: THREE.Color) {
  return new THREE.ShaderMaterial({
    vertexShader: WATER_VERTEX,
    fragmentShader: WATER_FRAGMENT,
    uniforms: { tint: { value: tint.clone() }, alpha: { value: 0.9 } },
    transparent: true,
    depthWrite: false,
  });
}

/** A thin ribbon along the curve, with `along` 0..1 for the shader. */
function ribbon(curve: THREE.CatmullRomCurve3, width: number) {
  const steps = 32;
  const positions: number[] = [];
  const uvs: number[] = [];
  const along: number[] = [];
  const index: number[] = [];
  const side = new THREE.Vector3();
  for (let i = 0; i <= steps; i += 1) {
    const f = i / steps;
    const p = curve.getPointAt(f);
    const tangent = curve.getTangentAt(f);
    side.set(0, 0, 1).cross(tangent).normalize().multiplyScalar(width * (1 - f * 0.4) * 0.5);
    positions.push(p.x - side.x, p.y - side.y, p.z - side.z, p.x + side.x, p.y + side.y, p.z + side.z);
    uvs.push(f, 0, f, 1);
    along.push(f, f);
    if (i < steps) {
      const a = i * 2;
      index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("along", new THREE.Float32BufferAttribute(along, 1));
  geometry.setIndex(index);
  return geometry;
}

type Drop = { mesh: THREE.Mesh; s: number; v: number; live: boolean };

type Eye = {
  curve: THREE.CatmullRomCurve3;
  pool: THREE.Mesh;
  streak: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  drops: Drop[];
  nextDropAt: number;
  reach: number;
};

/** Find the face skin primitive (the one carrying the VRoid face morphs, skin material). */
function findFaceSkin(vrm: VRM): THREE.Mesh | null {
  let best: THREE.Mesh | null = null;
  let fallback: THREE.Mesh | null = null;
  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.morphTargetDictionary) return;
    if (!("Fcl_EYE_Close" in mesh.morphTargetDictionary)) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.some((m) => /Face_00_SKIN|_SKIN/i.test(m.name))) best = mesh;
    const count = mesh.geometry.attributes.position?.count ?? 0;
    if (!fallback || count > (fallback.geometry.attributes.position?.count ?? 0)) fallback = mesh;
  });
  return best ?? fallback;
}

/**
 * Each eye's visible iris, measured from the iris mesh in world space (eye
 * bones sit inside the head and don't mark where the eye shows).
 */
function irises(vrm: VRM, fallback: [THREE.Vector3, THREE.Vector3]): { center: THREE.Vector3; half: number }[] {
  const boxes = [new THREE.Box3(), new THREE.Box3()];
  const v = new THREE.Vector3();
  const midX = (fallback[0].x + fallback[1].x) / 2;
  vrm.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (!materials.some((m) => /EyeIris/i.test(m.name))) return;
    const count = mesh.geometry.attributes.position?.count ?? 0;
    for (let i = 0; i < count; i += 1) {
      mesh.getVertexPosition(i, v);
      v.applyMatrix4(mesh.matrixWorld);
      boxes[v.x > midX ? 0 : 1]!.expandByPoint(v);
    }
  });
  return boxes.map((box, i) => {
    if (box.isEmpty()) return { center: fallback[i]!.clone(), half: 0.006 };
    const size = box.getSize(new THREE.Vector3());
    return { center: box.getCenter(new THREE.Vector3()), half: size.y / 2 };
  });
}

export class FaceFx {
  private group = new THREE.Group();
  private blushMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private lineMeshes: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicMaterial>[] = [];
  private eyes: Eye[] = [];
  private disposables: { dispose(): void }[] = [];
  private blushLevel = 0;
  private settleNext = false;
  private tearLevel = 0;
  private dropMaterial: THREE.ShaderMaterial | null = null;
  private poolMaterial: THREE.ShaderMaterial | null = null;
  readonly ready: boolean;

  /** Call once after the VRM is loaded and in its rest pose. */
  constructor(vrm: VRM, tint: FaceTint) {
    const head = vrm.humanoid?.getRawBoneNode("head");
    const leftEye = vrm.humanoid?.getRawBoneNode("leftEye");
    const rightEye = vrm.humanoid?.getRawBoneNode("rightEye");
    const skin = findFaceSkin(vrm);
    if (!head || !leftEye || !rightEye || !skin) {
      this.ready = false;
      return;
    }
    vrm.scene.updateMatrixWorld(true);
    head.add(this.group);
    this.group.updateMatrixWorld(true);

    const ray: Ray = { raycaster: new THREE.Raycaster(), target: skin };
    const boneL = leftEye.getWorldPosition(new THREE.Vector3());
    const boneR = rightEye.getWorldPosition(new THREE.Vector3());
    const seen = irises(vrm, [boneL, boneR]);
    const l = seen[0]!.center;
    const r = seen[1]!.center;
    const iris = Math.max(seen[0]!.half, seen[1]!.half);
    const span = Math.max(0.03, l.distanceTo(r));
    const z = Math.max(l.z, r.z) + 0.02;

    // Blush: an oval on each cheek, under and a little outside the iris.
    const blushTex = blushTexture();
    const linesTex = linesTexture();
    this.disposables.push(blushTex, linesTex);
    for (const eye of [l, r]) {
      const out = Math.sign(eye.x - (l.x + r.x) / 2) || 1;
      const cx = eye.x + out * span * 0.06;
      const cy = eye.y - iris - span * 0.32;
      const geometry = drapedPatch(ray, this.group, cx, cy, z, span * 0.66, span * 0.42, 0.0012);
      const blush = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          map: blushTex,
          color: tint.blush,
          vertexColors: true,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        }),
      );
      const lines = new THREE.Mesh(
        geometry,
        new THREE.MeshBasicMaterial({
          map: linesTex,
          color: tint.lines,
          vertexColors: true,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -6,
        }),
      );
      blush.renderOrder = 2;
      lines.renderOrder = 3;
      blush.visible = lines.visible = false;
      blush.frustumCulled = lines.frustumCulled = false;
      this.group.add(blush, lines);
      this.blushMeshes.push(blush);
      this.lineMeshes.push(lines);
      this.disposables.push(geometry, blush.material, lines.material);
    }

    // Tears: a glossy pool on the lower lid, a wet streak, and drops that run down it.
    const tearColor = new THREE.Color(tint.tear);
    this.poolMaterial = waterMaterial(tearColor);
    this.dropMaterial = waterMaterial(tearColor);
    const poolGeometry = new THREE.SphereGeometry(1, 12, 6);
    const dropGeometry = new THREE.SphereGeometry(1, 8, 6);
    this.disposables.push(this.poolMaterial, this.dropMaterial, poolGeometry, dropGeometry);
    const toLocal = this.group.matrixWorld.clone().invert();
    for (const eye of [l, r]) {
      const out = Math.sign(eye.x - (l.x + r.x) / 2) || 1;
      const lidX = eye.x + out * span * 0.12;
      const lidY = eye.y - iris * 0.95;
      // Tears run down and slightly inward, following the narrowing cheek.
      const curve = tearPath(ray, this.group, lidX, lidY - iris * 0.15, z, span * 0.85, -out * span * 0.18);
      const lid = surfaceAt(ray, eye.x, lidY - iris * 0.15, z);
      const pool = new THREE.Mesh(poolGeometry, this.poolMaterial);
      const poolAt = lid ? lid.point.clone().addScaledVector(lid.normal, 0.0015) : new THREE.Vector3(eye.x, lidY, z);
      pool.position.copy(poolAt.applyMatrix4(toLocal));
      pool.userData.size = new THREE.Vector3(span * 0.28, span * 0.05, span * 0.025);
      pool.scale.setScalar(1e-4);
      pool.visible = false;
      pool.renderOrder = 4;
      const streakGeometry = ribbon(curve, span * 0.11);
      const streak = new THREE.Mesh(
        streakGeometry,
        new THREE.ShaderMaterial({
          vertexShader: STREAK_VERTEX,
          fragmentShader: STREAK_FRAGMENT,
          uniforms: { tint: { value: tearColor.clone() }, reach: { value: 0 }, alpha: { value: 0 } },
          transparent: true,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -2,
          polygonOffsetUnits: -4,
        }),
      );
      streak.visible = false;
      streak.renderOrder = 3;
      streak.frustumCulled = false;
      this.disposables.push(streakGeometry, streak.material);
      const drops: Drop[] = [];
      for (let i = 0; i < 3; i += 1) {
        const mesh = new THREE.Mesh(dropGeometry, this.dropMaterial);
        mesh.visible = false;
        mesh.renderOrder = 5;
        mesh.scale.set(span * 0.06, span * 0.085, span * 0.04);
        drops.push({ mesh, s: 0, v: 0, live: false });
        this.group.add(mesh);
      }
      this.group.add(pool, streak);
      this.eyes.push({ curve, pool, streak, drops, nextDropAt: 0.8 + eye.x * 3, reach: 0 });
    }
    this.ready = true;
  }

  /**
   * Advance one frame. `blush` and `tears` are 0..1 targets; levels ease in
   * and out so nothing pops. With `still` (reduced motion) drops don't fall:
   * the pool and a short streak show the tears instead.
   */
  /** Jump straight to the next targets (a mood resumed mid-way, not starting now). */
  settle() {
    this.settleNext = true;
  }

  update(dt: number, t: number, blush: number, tears: number, still: boolean) {
    if (!this.ready) return;
    if (this.settleNext) {
      this.settleNext = false;
      this.blushLevel = blush;
      this.tearLevel = tears;
      if (tears > 0.55) for (const eye of this.eyes) eye.reach = still ? 0.55 : 1;
    }
    const ease = (from: number, to: number, up: number, down: number) =>
      from + (to - from) * (1 - Math.exp(-(to > from ? up : down) * dt));
    this.blushLevel = ease(this.blushLevel, blush, 2.4, 1.2);
    this.tearLevel = ease(this.tearLevel, tears, 2, 0.6);

    const b = this.blushLevel;
    const lines = Math.max(0, Math.min(1, (b - 0.6) / 0.3));
    for (const mesh of this.blushMeshes) {
      mesh.visible = b > 0.01;
      mesh.material.opacity = b * 0.72;
    }
    for (const mesh of this.lineMeshes) {
      mesh.visible = lines > 0.01;
      mesh.material.opacity = lines * 0.75;
    }

    const level = this.tearLevel;
    const welling = Math.max(0, Math.min(1, (level - 0.2) / 0.3));
    const falling = level > 0.55;
    for (const eye of this.eyes) {
      const size = eye.pool.userData.size as THREE.Vector3;
      eye.pool.visible = welling > 0.01;
      // The pool swells a little before each drop leaves it.
      const swell = 1 + 0.25 * Math.max(0, 1 - Math.max(0, eye.nextDropAt - t) / 0.8) * (falling && !still ? 1 : 0);
      eye.pool.scale.set(size.x * (0.6 + 0.4 * welling), size.y * welling * swell, size.z * welling);

      if (falling && !still && t >= eye.nextDropAt) {
        const drop = eye.drops.find((d) => !d.live);
        if (drop) {
          drop.live = true;
          drop.s = 0;
          drop.v = 0.05;
          drop.mesh.visible = true;
        }
        eye.nextDropAt = t + (1.6 + Math.random() * 1.6) / Math.max(0.5, level);
      }
      for (const drop of eye.drops) {
        if (!drop.live) continue;
        // Clings, then slides faster: a little gravity, a little drag.
        drop.v = Math.min(0.9, drop.v + dt * 0.35);
        drop.s += drop.v * dt;
        eye.reach = Math.max(eye.reach, Math.min(1, drop.s));
        if (drop.s >= 1) {
          drop.live = false;
          drop.mesh.visible = false;
          continue;
        }
        drop.mesh.position.copy(eye.curve.getPointAt(drop.s));
        const fade = drop.s > 0.85 ? 1 - (drop.s - 0.85) / 0.15 : 1;
        drop.mesh.scale.y = (drop.mesh.scale.x / 0.06) * 0.085 * (0.8 + 0.4 * Math.min(1, drop.v * 3)) * fade;
      }
      if (still && level > 0.55) eye.reach = Math.max(eye.reach, 0.55);
      if (level < 0.05) eye.reach = Math.max(0, eye.reach - dt * 0.5);
      const streakAlpha = Math.min(1, level * 1.4) * 0.8;
      eye.streak.visible = eye.reach > 0.01 && streakAlpha > 0.01;
      eye.streak.material.uniforms.reach!.value = eye.reach;
      eye.streak.material.uniforms.alpha!.value = streakAlpha;
    }
    if (this.dropMaterial) this.dropMaterial.uniforms.alpha!.value = Math.min(1, level * 1.5);
    if (this.poolMaterial) this.poolMaterial.uniforms.alpha!.value = 0.85 * welling;
  }

  dispose() {
    this.group.removeFromParent();
    for (const item of this.disposables) item.dispose();
    this.disposables = [];
  }
}
