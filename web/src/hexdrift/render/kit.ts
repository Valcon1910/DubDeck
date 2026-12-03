// Draws the kit objects a road map is composed of (see sim/kit.ts): the
// Blender kit is loaded once, every object gets an instanced mesh for near
// and one for far, and a cheap pass every few frames sends each placement to
// the right one (or hides it when it is behind the camera or past the fog).
// Also draws the side streets and the traffic driving them.
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js";
import { compose, type Composed, type Placed } from "../sim/kit.ts";
import { roadDist, roadTerrain, swayRoll, SWAY_PIV, type Road } from "../sim/road.ts";
import miamiUrl from "../kit/miami.glb?url";
import alpineUrl from "../kit/alpine.glb?url";
import bajaUrl from "../kit/baja.glb?url";
import skyUrl from "../kit/sky.glb?url";
import spaceUrl from "../kit/space.glb?url";
import jungleUrl from "../kit/jungle.glb?url";

const URLS: Record<string, string> = { miami: miamiUrl, alpine: alpineUrl, baja: bajaUrl, sky: skyUrl, space: spaceUrl, jungle: jungleUrl };

/** Material kinds (from the Blender material name). */
const PLAIN = 0, GLASS = 1, NEON = 2, LAMP = 3, SCREEN = 4, CAR_GLASS = 5, FACADE = 6, BLINK = 7, ARROW = 8, ARROW_L = 9;
const kindOf = (name: string) =>
  name === "glass_car" ? CAR_GLASS : name.startsWith("glass") ? GLASS : name.startsWith("neon") ? NEON
    : name === "lamp" || name === "tail" ? LAMP : name === "screen" ? SCREEN
    : name === "blink" ? BLINK : name === "arrow" ? ARROW : name === "arrowl" ? ARROW_L : PLAIN;

interface KitGeo { near: THREE.BufferGeometry; far: THREE.BufferGeometry; block: THREE.BufferGeometry; r: number }

/** A plain block the size of an object, for far away: walls in its average
 * colour with painted windows (lit at night), and a flat roof. */
function blockOf(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const pos = g.getAttribute("position"), col = g.getAttribute("color"), kind = g.getAttribute("aKind");
  let top = 0;
  for (let i = 0; i < pos.count; i++) top = Math.max(top, pos.getY(i));
  // The body, not the canopies and awnings round its foot.
  let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9, r = 0, gg = 0, b = 0, n = 0;
  for (let i = 0; i < pos.count; i++) {
    if (pos.getY(i) < top * 0.4) continue;
    x0 = Math.min(x0, pos.getX(i)); x1 = Math.max(x1, pos.getX(i));
    z0 = Math.min(z0, pos.getZ(i)); z1 = Math.max(z1, pos.getZ(i));
    if (kind.getX(i) === PLAIN) { r += col.getX(i); gg += col.getY(i); b += col.getZ(i); n++; }
  }
  if (!n) { r = gg = b = 0.8; n = 1; }
  const box = new THREE.BoxGeometry(x1 - x0, top, z1 - z0).translate((x0 + x1) / 2, top / 2, (z0 + z1) / 2).toNonIndexed();
  box.deleteAttribute("uv");
  const nor = box.getAttribute("normal");
  const C = new Float32Array(nor.count * 3), K = new Float32Array(nor.count);
  for (let i = 0; i < nor.count; i++) {
    C[i * 3] = r / n; C[i * 3 + 1] = gg / n; C[i * 3 + 2] = b / n;
    K[i] = Math.abs(nor.getY(i)) > 0.5 ? PLAIN : FACADE;
  }
  box.setAttribute("color", new THREE.BufferAttribute(C, 3));
  box.setAttribute("aKind", new THREE.BufferAttribute(K, 1));
  box.setAttribute("aWin", new THREE.BufferAttribute(new Float32Array(nor.count).fill(-1), 1));
  return box;
}

const loaded = new Map<string, Promise<Map<string, KitGeo> | null>>();

/** Loads (once) a kit: one merged geometry per object (near and far). */
function loadKit(kit: string): Promise<Map<string, KitGeo> | null> {
  const url = URLS[kit];
  if (!url) return Promise.resolve(null);
  let p = loaded.get(kit);
  if (p) return p;
  p = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(url).then((gltf) => {
    gltf.scene.updateMatrixWorld(true);
    const parts = new Map<string, THREE.BufferGeometry[]>();
    gltf.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      const mat = m.material as THREE.MeshStandardMaterial;
      const src = m.geometry;
      const pos = src.getAttribute("position"), nor = src.getAttribute("normal");
      const n = pos.count;
      const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3), K = new Float32Array(n);
      const kind = kindOf(mat.name);
      const c = mat.color;
      for (let i = 0; i < n; i++) {
        P[i * 3] = pos.getX(i); P[i * 3 + 1] = pos.getY(i); P[i * 3 + 2] = pos.getZ(i);
        N[i * 3] = nor.getX(i); N[i * 3 + 1] = nor.getY(i); N[i * 3 + 2] = nor.getZ(i);
        C[i * 3] = c.r; C[i * 3 + 1] = c.g; C[i * 3 + 2] = c.b;
        K[i] = kind;
      }
      // Each small pane of glass gets its own number (to light whole windows at night).
      const W = new Float32Array(n).fill(-1);
      const index = src.getIndex();
      if (kind === GLASS && index) {
        const up = Array.from({ length: n }, (_, i) => i);
        const find = (i: number): number => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
        for (let t = 0; t < index.count; t += 3) {
          const a = find(index.getX(t));
          up[find(index.getX(t + 1))] = a; up[find(index.getX(t + 2))] = a;
        }
        const box = new Map<number, number[]>();
        for (let i = 0; i < n; i++) {
          const r = find(i), b = box.get(r);
          const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
          if (!b) box.set(r, [x, y, z, x, y, z]);
          else { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.min(b[2], z); b[3] = Math.max(b[3], x); b[4] = Math.max(b[4], y); b[5] = Math.max(b[5], z); }
        }
        for (let i = 0; i < n; i++) {
          const r = find(i), b = box.get(r)!;
          if (Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) < 4) W[i] = ((r * 2654435761) >>> 0) / 4294967296;
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("aWin", new THREE.BufferAttribute(W, 1));
      g.setAttribute("position", new THREE.BufferAttribute(P, 3));
      g.setAttribute("normal", new THREE.BufferAttribute(N, 3));
      g.setAttribute("color", new THREE.BufferAttribute(C, 3));
      g.setAttribute("aKind", new THREE.BufferAttribute(K, 1));
      g.setIndex(src.getIndex() ? Array.from(src.getIndex()!.array) : null);
      g.applyMatrix4(m.matrixWorld);
      g.normalizeNormals();
      src.dispose();
      let top: THREE.Object3D = m;
      while (top.parent && top.parent !== gltf.scene) top = top.parent;
      const l = parts.get(top.name);
      if (l) l.push(g); else parts.set(top.name, [g]);
    });
    const merged = new Map<string, THREE.BufferGeometry>();
    for (const [name, l] of parts) merged.set(name, l.length === 1 ? l[0] : mergeGeometries(l, false)!);
    const out = new Map<string, KitGeo>();
    for (const [name, near] of merged) {
      if (name.endsWith("~far")) continue;
      near.computeBoundingSphere();
      const far = merged.get(name + "~far") ?? near;
      out.set(name, { near, far, block: blockOf(far), r: near.boundingSphere!.radius });
    }
    return out;
  }).catch((e) => { console.warn("kit", kit, e); return null; });
  loaded.set(kit, p);
  return p;
}

/** One look for every kit object: vertex colours, plus lit windows, neon,
 * lamps and video screens picked by the per-vertex kind. */
function kitMaterial(time: { value: number }, night: number, sky: THREE.Color): THREE.Material {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = time;
    sh.uniforms.uNight = { value: night };
    sh.uniforms.uSky = { value: sky };
    sh.vertexShader = sh.vertexShader
      .replace("#include <common>", `#include <common>
attribute float aKind;
attribute float aWin;
flat varying float vWin;
flat varying float vKind;
varying vec3 vLoc;
varying vec3 vNrm;
flat varying float vSeed;`)
      .replace("#include <begin_vertex>", `#include <begin_vertex>
vKind = aKind;
vWin = aWin;
vLoc = position;
vNrm = normal;
#ifdef USE_INSTANCING
vec2 sp = fract(instanceMatrix[3].xz * vec2(0.1031, 0.1030));
sp += dot(sp, sp.yx + 33.33);
vSeed = fract((sp.x + sp.y) * sp.x);
#else
vSeed = 0.5;
#endif`);
    sh.fragmentShader = sh.fragmentShader
      .replace("#include <common>", `#include <common>
uniform float uTime;
uniform float uNight;
uniform vec3 uSky;
flat varying float vKind;
flat varying float vWin;
varying vec3 vLoc;
varying vec3 vNrm;
flat varying float vSeed;
// A hash without sin (steady in float precision).
float hash2(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
if (vKind > 0.5 && vKind < 1.5) {
  // Windows: sky and a sheen by day; at night some rooms are lit.
  vec2 g = vec2((vLoc.x + vLoc.z) / 2.4, vLoc.y / 3.2);
  vec2 cell = floor(g);
  float h = vWin >= 0.0 ? fract(vWin * 7.13 + vSeed * 3.71) : hash2(cell + vSeed * 91.0);
  // Far away a window is smaller than a pixel: use the average instead of flickering.
  float aa = clamp(1.6 - max(fwidth(g.x), fwidth(g.y)) * 3.0, 0.0, 1.0);
  float up = clamp(vNrm.y * 0.5 + 0.5, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, uSky * (0.55 + 0.25 * h), 0.55 * (1.0 - uNight));
  vec3 room = mix(vec3(1.0, 0.78, 0.45), vec3(0.75, 0.88, 1.0), step(0.7, hash2(cell.yx + vSeed)));
  float share = 0.08 + 0.45 * uNight;
  totalEmissiveRadiance += room * mix(share, step(h, share), aa) * (0.2 + 0.9 * uNight) * (1.0 - up * 0.5);
} else if (vKind > 1.5 && vKind < 2.5) {
  // Neon: glows and breathes.
  float pulse = 0.85 + 0.15 * sin(uTime * 3.0 + vSeed * 6.28 + vLoc.y * 0.4);
  totalEmissiveRadiance += diffuseColor.rgb * (0.9 + 0.8 * uNight) * pulse;
  diffuseColor.rgb *= 0.3;
} else if (vKind > 2.5 && vKind < 3.5) {
  totalEmissiveRadiance += diffuseColor.rgb * (0.7 + 0.8 * uNight);
} else if (vKind > 3.5 && vKind < 4.5) {
  // Video screens: a different clip on each, cut every few seconds.
  // Video screens: an ad on each (a brand colour, a big shape, a line of text), cut every few seconds.
  float clip = floor(uTime / 5.0 + vSeed * 7.0);
  float k = hash2(vec2(clip, vSeed));
  float k2 = hash2(vec2(vSeed, clip + 3.0));
  vec2 p = vec2(vLoc.x + vLoc.z, vLoc.y);
  vec3 brand = 0.55 + 0.45 * cos(6.2832 * (vec3(0.0, 0.33, 0.67) + k));
  vec3 bg = mix(vec3(0.06, 0.07, 0.1), brand * 0.35, step(0.5, k2));
  float blob = smoothstep(0.42, 0.38, length(fract(p * vec2(0.18, 0.3) + vec2(k, k2)) - 0.5));
  float text = step(0.55, fract(p.x * 1.3)) * step(abs(fract(p.y * 0.3 + k2) - 0.2), 0.06);
  float wipe = smoothstep(0.0, 0.15, fract(uTime / 5.0 + vSeed * 7.0));
  vec3 col = mix(bg, brand, blob) + text * 0.5;
  totalEmissiveRadiance += col * wipe * (0.65 + 0.35 * uNight);
  diffuseColor.rgb *= 0.1;
} else if (vKind > 4.5 && vKind < 5.5) {
  float up = clamp(vNrm.y, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, uSky * 0.6, up * 0.5 * (1.0 - uNight));
} else if (vKind > 6.5 && vKind < 7.5) {
  // Barrier lamps: amber, blinking, each a little out of step with the next.
  float on = step(0.5, fract(uTime * 1.1 + vSeed * 0.5 + vLoc.x * 0.09));
  totalEmissiveRadiance += vec3(1.0, 0.6, 0.14) * (0.2 + on * (3.0 + 2.0 * uNight));
  diffuseColor.rgb *= 0.35;
} else if (vKind > 7.5) {
  // Arrow board: lamp by lamp from the tail to the head, a moment all lit, then dark.
  float u = (vKind > 8.5 ? -vLoc.x : vLoc.x) * 0.45 + 0.5;
  float stepN = floor(fract(uTime / 1.7 + vSeed) * 6.0);
  float lit = step(floor(u * 4.0) + 0.5, stepN);
  totalEmissiveRadiance += mix(vec3(0.1, 0.05, 0.01), vec3(1.0, 0.62, 0.16) * (7.0 + 3.0 * uNight), lit);
  diffuseColor.rgb *= 0.3;
} else if (vKind > 5.5) {
  // A far block's walls: rows of painted windows above the ground floor.
  vec2 g = vec2((vLoc.x + vLoc.z) / 2.6, vLoc.y / 3.2);
  vec2 f = fract(g);
  float above = step(4.0, vLoc.y);
  float win = step(0.25, f.x) * step(f.x, 0.8) * step(0.3, f.y) * step(f.y, 0.85) * above;
  float aa = clamp(1.6 - max(fwidth(g.x), fwidth(g.y)) * 3.0, 0.0, 1.0);
  float w = mix(0.3 * above, win, aa);
  diffuseColor.rgb = mix(diffuseColor.rgb, uSky * 0.55, w * 0.7 * (1.0 - uNight));
  float h = hash2(floor(g) + vSeed * 91.0);
  float share = 0.08 + 0.45 * uNight;
  totalEmissiveRadiance += vec3(1.0, 0.8, 0.5) * w * mix(share, step(h, share), aa) * (0.2 + 0.9 * uNight);
}`);
  };
  m.customProgramCacheKey = () => "hexdrift-kit";
  return m;
}

/** A street, as a strip of asphalt with kerbs and a dashed centre line. */
function streets(c: Composed, road: Road, night: boolean): THREE.BufferGeometry | null {
  if (!c.streets.length && !c.spurs.length) return null;
  const pos: number[] = [], col: number[] = [];
  const asphalt = new THREE.Color(night ? "#1d1f24" : "#4a4a4e"), kerb = new THREE.Color(night ? "#5a5a5e" : "#b9b5ad"), line = new THREE.Color("#e8e4d6");
  const quad = (a: number[], b: number[], cc: number[], d: number[], k: THREE.Color) => {
    pos.push(...a, ...b, ...cc, ...a, ...cc, ...d);
    for (let i = 0; i < 6; i++) col.push(k.r, k.g, k.b);
  };
  const H = (x: number, z: number) => roadTerrain(road, x, z).h;
  const all = [...c.streets, ...c.spurs];
  // Which streets pass each 32 m cell (to find junctions).
  const cells = new Map<number, number[]>();
  const ck = (x: number, z: number) => Math.floor(x / 32) * 100003 + Math.floor(z / 32);
  all.forEach((s, k) => {
    const L = Math.hypot(s.bx - s.ax, s.bz - s.az), n = Math.ceil(L / 8) + 1;
    const seen = new Set<number>();
    for (let i = 0; i <= n; i++) for (const ox of [-8, 8]) for (const oz of [-8, 8]) {
      const key = ck(s.ax + (s.bx - s.ax) * i / n + ox, s.az + (s.bz - s.az) * i / n + oz);
      if (seen.has(key)) continue;
      seen.add(key);
      const l = cells.get(key);
      if (l) l.push(k); else cells.set(key, [k]);
    }
  });
  /** On another street's asphalt, or the race road (a junction: no kerb, no line). */
  const crossing = (self: number, x: number, z: number) => {
    for (const k of cells.get(ck(x, z)) ?? []) {
      if (k === self) continue;
      const o = all[k], L = Math.hypot(o.bx - o.ax, o.bz - o.az);
      const vx = x - o.ax, vz = z - o.az, ux = (o.bx - o.ax) / L, uz = (o.bz - o.az) / L;
      const along = vx * ux + vz * uz, lat = Math.abs(-vx * uz + vz * ux);
      if (along > -6 && along < L + 6 && lat < 4.6) return true;
    }
    return roadDist(road, x, z, 1.5) < 1;
  };
  all.forEach((s, self) => {
    const dx = s.bx - s.ax, dz = s.bz - s.az;
    const L = Math.hypot(dx, dz);
    if (L < 1) return;
    const ux = dx / L, uz = dz / L, rx = -uz, rz = ux;
    const n = Math.max(1, Math.ceil(L / 4));
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const x0 = s.ax + dx * t0, z0 = s.az + dz * t0, x1 = s.ax + dx * t1, z1 = s.az + dz * t1;
      const pt = (x: number, z: number, lat: number, up: number) => {
        const px = x + rx * lat, pz = z + rz * lat;
        return [px, H(px, pz) + up, pz];
      };
      quad(pt(x0, z0, -4.5, 0.06), pt(x0, z0, 4.5, 0.06), pt(x1, z1, 4.5, 0.06), pt(x1, z1, -4.5, 0.06), asphalt);
      const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2;
      for (const sd of [-1, 1]) {
        if (crossing(self, mx + rx * sd * 5.2, mz + rz * sd * 5.2)) continue;
        quad(pt(x0, z0, sd * 4.5, 0.2), pt(x0, z0, sd * 6, 0.2), pt(x1, z1, sd * 6, 0.2), pt(x1, z1, sd * 4.5, 0.2), kerb);
      }
      if (i % 2 === 0 && !crossing(self, mx, mz)) {
        const xa = x0 + ux * 0.5, za = z0 + uz * 0.5, xb = x0 + ux * 3.5, zb = z0 + uz * 3.5;
        quad(pt(xa, za, -0.12, 0.08), pt(xa, za, 0.12, 0.08), pt(xb, zb, 0.12, 0.08), pt(xb, zb, -0.12, 0.08), line);
      }
    }
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
  g.computeVertexNormals();
  return g;
}

/** Boats that cruise, and their speeds (m/s). */
const BOATS: Record<string, number> = { yacht: 4, sailboat: 2.5 };
const TRAFFIC = ["sedan_r", "sedan_b", "sedan_w", "taxi", "sedan_r", "van", "sedan_w", "police", "bus", "sedan_b"];
/** Near versions within this (plus the object's size); small things vanish past FAR_SMALL. */
const NEAR = 70, MID = 240, FAR_SMALL = 320;

/**
 * How much of the kit each graphics level draws. `near`/`mid`/`small` scale the
 * distances above; `keep` is the share of small things (bins, benches, signs...)
 * kept; `cone` is how wide (as a cosine) the view is where close things get their
 * detailed version (everything else, beside or behind you, gets the plain one);
 * `traffic` is cars per street.
 */
export interface KitDetail { near: number; mid: number; small: number; keep: number; cone: number; traffic: number; shadows: boolean }
export const KIT_DETAIL: Record<"low" | "medium" | "high", KitDetail> = {
  high: { near: 1, mid: 1, small: 1, keep: 1, cone: 0.2, traffic: 3, shadows: true },
  medium: { near: 0.65, mid: 0.7, small: 0.7, keep: 0.5, cone: 0.45, traffic: 2, shadows: false },
  low: { near: 0.35, mid: 0.4, small: 0.4, keep: 0, cone: 0.6, traffic: 1, shadows: false },
};
let detail: KitDetail = KIT_DETAIL.high;
/** The kit's detail for the graphics level (takes effect on the next view update). */
export function setKitDetail(level: "low" | "medium" | "high") { detail = KIT_DETAIL[level]; }

export interface KitView {
  /** Moves traffic and picks what to draw for this camera. */
  update(dt: number, cam: THREE.Camera): void;
  /** Hides (or shows again) the object o standing nearest (x, z): smashed scenery. */
  hide(o: string, x: number, z: number, show: boolean): void;
  /** Settles once the kit's models are in (or failed to load). */
  ready: Promise<unknown>;
  dispose(): void;
}

/** Adds a road map's kit objects to the world (once the kit has loaded). */
export function buildKit(group: THREE.Group, road: Road, night: boolean, sky: THREE.Color, fogFar: number, time: { value: number }): KitView {
  const c = compose(road);
  const geos: THREE.BufferGeometry[] = [];
  const mats: THREE.Material[] = [];
  let live: ((dt: number, cam: THREE.Camera) => void) | null = null;
  let hide: KitView["hide"] = () => {};
  let gone = false;
  if (!c) return { update() {}, hide() {}, ready: Promise.resolve(), dispose() {} };

  const sg = streets(c, road, night);
  if (sg) {
    // Side streets give way to the main road where they meet (depth offset, no flicker).
    const sm = new THREE.MeshLambertMaterial({ vertexColors: true, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 3 });
    geos.push(sg); mats.push(sm);
    const sm2 = new THREE.Mesh(sg, sm);
    sm2.name = "road"; // flat: takes shadows, casts none
    group.add(sm2);
  }

  const ready = loadKit(road.dress!.kit).then((kit) => {
    if (!kit || gone) return;
    const mat = kitMaterial(time, night ? 1 : 0.3, sky);
    mats.push(mat);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), up = new THREE.Vector3(0, 1, 0);
    const e = new THREE.Euler();

    // ── Still objects ──
    interface Set { near: THREE.InstancedMesh; far: THREE.InstancedMesh; block: THREE.InstancedMesh | null; mats: Float32Array; xz: Float32Array; big: boolean; core: boolean; r: number; boats?: Placed[] }
    const sets: Set[] = [];
    const byObj = new Map<string, Placed[]>();
    for (const p of c.placed) { const l = byObj.get(p.o); if (l) l.push(p); else byObj.set(p.o, [p]); }
    for (const [o, list] of byObj) {
      const g = kit.get(o);
      if (!g) continue;
      const M = new Float32Array(list.length * 16), XZ = new Float32Array(list.length * 2);
      list.forEach((p, i) => {
        q.setFromAxisAngle(up, Math.atan2(p.fx, p.fz));
        m4.compose(v.set(p.x, p.y, p.z), q, one).toArray(M, i * 16);
        XZ[i * 2] = p.x; XZ[i * 2 + 1] = p.z;
      });
      const block0 = (c.kit[o]?.h ?? 0) > 18 && c.kit[o]?.solid !== false && !c.kit[o]?.vista;
      // Seen as far as the fog: big buildings (as blocks past MID) and the open-air scenery (clouds, airships).
      const big = block0 || !!c.kit[o]?.vista;
      const near = new THREE.InstancedMesh(g.near, mat, list.length), far = new THREE.InstancedMesh(g.far, mat, list.length);
      const block = block0 ? new THREE.InstancedMesh(g.block, mat, list.length) : null;
      for (const im of [near, far, block]) {
        if (!im) continue;
        im.frustumCulled = false; im.count = 0; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        // Only the near versions cast the sun's shadow (that's all it reaches).
        im.receiveShadow = true; im.castShadow = im === near;
        group.add(im);
      }
      // Buildings, stands and the road's guidance stay on every level; the rest is decoration.
      const kd = c.kit[o];
      const core = big || (kd ? kd.a * kd.b >= 12 : false) || /closure|arrow|chevron|sign/.test(o);
      sets.push({ near, far, block, mats: M, xz: XZ, big, core, r: g.r, boats: BOATS[o] ? list : undefined });
    }
    const boatSets = sets.filter((s) => s.boats);
    const named = new Map<string, Set>();
    [...byObj.keys()].filter((o) => kit.get(o)).forEach((o, i) => named.set(o, sets[i]));
    const kept = new Map<string, Float32Array>();

    // ── Rope bridges: a stretch of plank deck per road step, rolled and swung with the race's clock ──
    const deckGeo = kit.get("bridge_deck");
    const decks: { x: number; y: number; z: number; yaw: number; pitch: number; len: number; hw: number; rx: number; rz: number; amp: number; u: number; ph: number }[] = [];
    if (deckGeo) for (const b of road.bridges) {
      const pts = road.strands[b.strand].pts;
      for (let i = b.i0; i < b.i1; i++) {
        const a = pts[i], c = pts[i + 1], sw = a.sway ?? [0, 0, 0];
        const dx = c.x - a.x, dz = c.z - a.z, len = Math.hypot(dx, dz) || 1;
        decks.push({
          x: (a.x + c.x) / 2, y: (a.y + c.y) / 2, z: (a.z + c.z) / 2, yaw: Math.atan2(dx, dz), pitch: -Math.atan2(c.y - a.y, len), len, hw: (a.hw + c.hw) / 2,
          rx: -dz / len, rz: dx / len, amp: sw[0], u: (sw[1] + (c.sway ? c.sway[1] : 1)) / 2, ph: sw[2],
        });
      }
    }
    const deckMesh = decks.length ? new THREE.InstancedMesh(deckGeo!.near, mat, decks.length) : null;
    if (deckMesh) {
      deckMesh.frustumCulled = false; deckMesh.receiveShadow = true; deckMesh.castShadow = true;
      deckMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      group.add(deckMesh);
    }
    const ds = new THREE.Vector3();
    const sway = () => {
      decks.forEach((d, i) => {
        const r = swayRoll(d.amp, d.u, d.ph, road.t), sh = SWAY_PIV * r;
        // The model's +x is the road's left: rolling the right edge up turns it the other way.
        e.set(d.pitch, d.yaw, -r, "YXZ");
        m4.compose(v.set(d.x + d.rx * sh, d.y, d.z + d.rz * sh), q.setFromEuler(e), ds.set(d.hw / 5, 1, d.len / 2.5)).toArray(deckMesh!.instanceMatrix.array, i * 16);
      });
      deckMesh!.instanceMatrix.needsUpdate = true;
    };
    // Each boat's circle: the widest that stays on deep water.
    const sea = road.land.sea ?? 0;
    const radius = new Map<Placed, number>();
    for (const s of boatSets) for (const p of s.boats!) {
      const ph = p.v * 6.283;
      const fits = (R: number) => {
        for (let k = 0; k < 12; k++) {
          const a = (k / 12) * 6.283;
          const x = p.x + R * (Math.cos(a) - Math.cos(ph)), z = p.z + R * (Math.sin(a) - Math.sin(ph));
          if (roadTerrain(road, x, z).h > sea - 1.5) return false;
        }
        return true;
      };
      radius.set(p, [45, 25, 12].find(fits) ?? 0);
    }
    /** Boats cruise in slow circles, bobbing and leaning into the turn. */
    const sail = (t: number) => {
      for (const s of boatSets) {
        const sp = BOATS[s.boats![0].o];
        s.boats!.forEach((p, i) => {
          // Slow circles (some each way) through where it was placed.
          const R = radius.get(p) ?? 0, ph = p.v * 6.283, w = R ? (p.v < 0.5 ? 1 : -1) * sp / R : 0;
          const ang = t * w + ph;
          const x = p.x + R * (Math.cos(ang) - Math.cos(ph)), z = p.z + R * (Math.sin(ang) - Math.sin(ph));
          const hx = w ? -Math.sin(ang) * Math.sign(w) : p.fx, hz = w ? Math.cos(ang) * Math.sign(w) : p.fz;
          e.set(Math.sin(t * 0.9 + ph) * 0.03, Math.atan2(hx, hz), Math.sin(t * 1.3 + ph) * 0.05 + w * 1.2, "YXZ");
          m4.compose(v.set(x, p.y + Math.sin(t * 1.1 + ph) * 0.18, z), q.setFromEuler(e), one).toArray(s.mats, i * 16);
          s.xz[i * 2] = x; s.xz[i * 2 + 1] = z;
        });
      }
    };

    // ── Traffic ──
    interface Car { st: number; t: number; dir: number; speed: number; type: number }
    const cars: Car[] = [];
    const tGeo = TRAFFIC.map((o) => kit.get(o)).filter((g): g is KitGeo => !!g);
    const tMesh = tGeo.map((g) => {
      const near = new THREE.InstancedMesh(g.near, mat, 64), far = new THREE.InstancedMesh(g.far, mat, 64);
      for (const im of [near, far]) {
        im.frustumCulled = false; im.count = 0; im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        im.receiveShadow = true; im.castShadow = im === near;
        group.add(im);
      }
      return { near, far };
    });
    const SL = c.streets.map((s) => Math.hypot(s.bx - s.ax, s.bz - s.az));
    let seed = 1;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const nearStreets: number[] = [];

    let wait = 0, clock = 0;
    const view = { ux: 0, uz: 1 };
    // Street ends, to turn onto the next street at a junction.
    const key = (x: number, z: number) => Math.round(x / 3) * 100003 + Math.round(z / 3);
    const ends = new Map<number, number[]>();
    c.streets.forEach((st, i) => {
      for (const k of [key(st.ax, st.az), key(st.bx, st.bz)]) { const l = ends.get(k); if (l) l.push(i); else ends.set(k, [i]); }
    });
    // The TV helicopter: hangs ahead of the camera, high up, and turns to follow.
    const hg = kit.get("heli");
    // Its own copy of the material: sharing it with the instanced kit made
    // three.js switch shader programs back and forth every frame.
    const heliMat = hg ? mat.clone() : null;
    if (heliMat) mats.push(heliMat);
    const heli = hg ? new THREE.Mesh(hg.near, heliMat!) : null;
    const hp = new THREE.Vector3(), hv = new THREE.Vector3();
    let hyaw = 0, hset = false;
    if (heli) { heli.frustumCulled = false; heli.name = "heli"; heli.castShadow = true; group.add(heli); }
    const cx = { x: 1e9, z: 1e9 }, fwd = new THREE.Vector3();
    const far2 = fogFar * fogFar;
    /** Sends each placement of a set to its near, far or block mesh (or nowhere). */
    const fill = (s: Set, px: number, pz: number, ux: number, uz: number) => {
        let nn = 0, nf = 0, nb = 0;
        const n = s.xz.length / 2;
        const D = detail;
        const fs = FAR_SMALL * D.small;
        const lim = s.big ? far2 : fs * fs;
        const nearD = NEAR * D.near, midD = MID * D.mid;
        // Lighter levels thin the decoration out (the same ones each time); low has none, only buildings.
        const every = s.core || D.keep >= 1 ? 1 : D.keep <= 0 ? Infinity : Math.max(1, Math.round(1 / D.keep));
        for (let i = 0; i < n && every < Infinity; i++) {
          if (every > 1 && i % every) continue;
          const dx = s.xz[i * 2] - px, dz = s.xz[i * 2 + 1] - pz;
          const d2 = dx * dx + dz * dz;
          if (d2 > lim) continue;
          const d = Math.sqrt(d2);
          const ahead = dx * ux + dz * uz;
          // Behind the camera (with room for its size and a turn of the view).
          if (d > s.r + 20 && ahead < -d * 0.35 + s.r) continue;
          const m = s.mats.subarray(i * 16, i * 16 + 16);
          // The detailed version only close by and in view (beside or behind you: only its shadow shows).
          if (d < nearD + s.r && (d < s.r + 8 || ahead > d * D.cone - s.r)) s.near.instanceMatrix.array.set(m, (nn++) * 16);
          else if (!s.block || d < midD + s.r) s.far.instanceMatrix.array.set(m, (nf++) * 16);
          else s.block.instanceMatrix.array.set(m, (nb++) * 16);
        }
        // Small things only cast a shadow on the top level (one more draw each).
        const sh = s.big || s.r >= 2.5 || D.shadows;
        s.near.castShadow = sh; s.far.castShadow = sh;
        s.near.userData.ownShadow = s.far.userData.ownShadow = true;
        s.near.count = nn; s.far.count = nf;
        s.near.instanceMatrix.needsUpdate = true; s.far.instanceMatrix.needsUpdate = true;
        if (s.block) { s.block.count = nb; s.block.instanceMatrix.needsUpdate = true; }
    };
    const pick = (cam: THREE.Camera) => {
      cam.getWorldDirection(fwd);
      const fl = Math.hypot(fwd.x, fwd.z) || 1;
      const ux = fwd.x / fl, uz = fwd.z / fl;
      const px = cam.position.x, pz = cam.position.z;
      cx.x = px; cx.z = pz;
      for (const s of sets) fill(s, px, pz, ux, uz);
      view.ux = ux; view.uz = uz;
      // Streets near the camera get cars (the same ones while they stay near).
      nearStreets.length = 0;
      c.streets.forEach((st, i) => {
        const mx = (st.ax + st.bx) / 2 - px, mz = (st.az + st.bz) / 2 - pz;
        if (mx * mx + mz * mz < 300 * 300) nearStreets.push(i);
      });
      for (let i = cars.length - 1; i >= 0; i--) if (!nearStreets.includes(cars[i].st)) cars.splice(i, 1);
      for (const st of nearStreets) {
        if (cars.length >= tMesh.length * 12) break;
        if (cars.some((k) => k.st === st)) continue;
        const k = Math.floor(rnd() * detail.traffic);
        for (let j = 0; j < k; j++) cars.push({ st, t: rnd(), dir: rnd() < 0.5 ? 1 : -1, speed: 8 + rnd() * 6, type: Math.floor(rnd() * tMesh.length) });
      }
    };
    const counts = tMesh.map(() => ({ n: 0, f: 0 }));
    hide = (o, x, z, show) => {
      const st = named.get(o);
      if (!st) return;
      let bi = -1, bd = 64;
      for (let i = 0; i < st.xz.length / 2; i++) {
        const d = (st.xz[i * 2] - x) ** 2 + (st.xz[i * 2 + 1] - z) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      if (bi < 0) return;
      const k = `${o}:${bi}`;
      if (!show) {
        if (!kept.has(k)) kept.set(k, st.mats.slice(bi * 16, bi * 16 + 16));
        st.mats.fill(0, bi * 16, bi * 16 + 16);
      } else {
        const m = kept.get(k);
        if (m) { st.mats.set(m, bi * 16); kept.delete(k); }
      }
      // Picked again next frame.
      wait = 0;
    };
    live = (dt, cam) => {
      clock += dt;
      wait -= dt;
      if (boatSets.length) sail(clock);
      if (deckMesh) sway();
      if (wait <= 0 || Math.hypot(cam.position.x - cx.x, cam.position.z - cx.z) > 25) { pick(cam); wait = 0.12; }
      else for (const s of boatSets) fill(s, cam.position.x, cam.position.z, view.ux, view.uz);
      if (heli) {
        const want = hv.set(cam.position.x + view.ux * 110 - view.uz * 22, 0, cam.position.z + view.uz * 110 + view.ux * 22);
        want.y = roadTerrain(road, want.x, want.z).h + 22;
        if (!hset || hp.distanceTo(want) > 400) { hp.copy(want); hset = true; }
        const k = Math.min(1, dt * 2.5);
        const mx = (want.x - hp.x) * k, mz = (want.z - hp.z) * k;
        hp.x += mx; hp.z += mz; hp.y += (Math.max(want.y, hp.y - 2) - hp.y) * k;
        // Faces the race (back toward the camera), nose down a little when moving.
        const face = Math.atan2(cam.position.x - hp.x, cam.position.z - hp.z);
        let dy = face - hyaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        hyaw += dy * Math.min(1, dt * 1.5);
        const sp = Math.hypot(mx, mz) / Math.max(dt, 1e-3);
        heli.position.set(hp.x, hp.y + Math.sin(clock * 1.7) * 0.6, hp.z);
        heli.rotation.set(Math.min(0.25, sp * 0.006), hyaw, Math.sin(clock * 0.8) * 0.04, "YXZ");
      }
      for (const k of counts) { k.n = 0; k.f = 0; }
      for (const car of cars) {
        let st = c.streets[car.st], L = SL[car.st];
        car.t += (car.dir * car.speed * dt) / L;
        if (car.t > 1 || car.t < 0) {
          // At a junction: carry on along another street from here (or turn back).
          const ex = car.t > 1 ? st.bx : st.ax, ez = car.t > 1 ? st.bz : st.az;
          const next = (ends.get(key(ex, ez)) ?? []).filter((i) => i !== car.st && nearStreets.includes(i));
          if (next.length) {
            car.st = next[Math.floor(rnd() * next.length)];
            st = c.streets[car.st]; L = SL[car.st];
            const atA = Math.hypot(st.ax - ex, st.az - ez) < Math.hypot(st.bx - ex, st.bz - ez);
            car.dir = atA ? 1 : -1; car.t = atA ? 0 : 1;
          } else { car.dir = -car.dir; car.t = car.t > 1 ? 1 : 0; }
        }
        const ux = (st.bx - st.ax) / L, uz = (st.bz - st.az) / L;
        const fx = ux * car.dir, fz = uz * car.dir;
        const lane = 2.2; // drive on the right
        const x = st.ax + (st.bx - st.ax) * car.t - fz * lane, z = st.az + (st.bz - st.az) * car.t + fx * lane;
        q.setFromAxisAngle(up, Math.atan2(fx, fz));
        m4.compose(v.set(x, roadTerrain(road, x, z).h + 0.06, z), q, one);
        const dx = x - cam.position.x, dz = z - cam.position.z;
        const tm = tMesh[car.type], cnt = counts[car.type];
        if (dx * dx + dz * dz < NEAR * NEAR * detail.near * detail.near) { if (cnt.n < 64) m4.toArray(tm.near.instanceMatrix.array, (cnt.n++) * 16); }
        else if (cnt.f < 64) m4.toArray(tm.far.instanceMatrix.array, (cnt.f++) * 16);
      }
      tMesh.forEach((tm, i) => {
        tm.near.count = counts[i].n; tm.far.count = counts[i].f;
        tm.near.instanceMatrix.needsUpdate = true; tm.far.instanceMatrix.needsUpdate = true;
      });
    };
  });

  return {
    update(dt, cam) { live?.(dt, cam); },
    hide: (o, x, z, show) => hide(o, x, z, show),
    ready: ready.catch(() => {}),
    dispose() {
      gone = true;
      for (const g of geos) g.dispose();
      for (const m of mats) m.dispose();
    },
  };
}

/** A kit's objects (their close-up geometry, with colours), for the studio's previews. Shared: don't dispose. */
export async function kitShapes(kit: string): Promise<Map<string, THREE.BufferGeometry> | null> {
  const k = await loadKit(kit);
  return k ? new Map([...k].map(([o, g]) => [o, g.near])) : null;
}
