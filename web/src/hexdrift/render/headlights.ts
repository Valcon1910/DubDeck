// Headlights for the dark (night maps and tunnels). Each car has its own
// lamps in the places its model has them, and its own kind of light: warm
// halogen on the old cars, cool xenon and LED on the new ones, a wide bar on
// the truck, selective yellow on the Le Mans car. What you see is all cheap
// fakes (no real lights, so nothing to recompile and nothing extra per pixel
// on phones): a soft flare on each lens, a faint shaft of light in the air,
// and a pool of light on the road ahead.
import * as THREE from "three";

export type LampKind = "halogen" | "xenon" | "led" | "bar" | "yellow" | "rally";
type V = [number, number, number];

/** Per kind: colour, how far the beam reaches (m), how wide it opens and how bright it is. */
const KINDS: Record<LampKind, { color: string; reach: number; spread: number; power: number }> = {
  halogen: { color: "#ffd9a6", reach: 24, spread: 0.85, power: 0.8 },
  xenon: { color: "#e4ecff", reach: 32, spread: 1.0, power: 1.0 },
  led: { color: "#f3f7ff", reach: 30, spread: 1.1, power: 1.05 },
  bar: { color: "#f6f9ff", reach: 30, spread: 1.45, power: 1.15 },
  yellow: { color: "#ffe17a", reach: 30, spread: 1.05, power: 1.0 },
  rally: { color: "#fff0c8", reach: 38, spread: 0.75, power: 0.9 },
};

/** Where each car's headlights are (from its model) and what kind they are. */
export const HEADLAMPS: Record<string, { at: V[]; kind: LampKind; size: number }> = {
  coupe: { at: [[0.66, 0.55, 2.5], [-0.66, 0.55, 2.5]], kind: "xenon", size: 0.5 },
  furia: { at: [[0.72, 0.58, 2.47], [-0.72, 0.58, 2.47]], kind: "led", size: 0.45 },
  rig: { at: [[0.45, 1.0, 2.71], [-0.45, 1.0, 2.71]], kind: "bar", size: 0.9 },
  zenith: { at: [[0.66, 0.56, 2.43], [-0.66, 0.56, 2.43]], kind: "led", size: 0.45 },
  formula: { at: [[0.16, 0.42, 2.3], [-0.16, 0.42, 2.3]], kind: "led", size: 0.25 },
  brawler: { at: [[0.73, 0.61, 2.41], [-0.73, 0.61, 2.41]], kind: "halogen", size: 0.6 },
  kaze: { at: [[0.68, 0.61, 2.26], [-0.68, 0.61, 2.26]], kind: "halogen", size: 0.5 },
  scrambler: { at: [[0.7, 0.7, 2.2], [-0.7, 0.7, 2.2]], kind: "halogen", size: 0.45 },
  dune: { at: [[0.81, 1.11, 2.59], [-0.81, 1.11, 2.59]], kind: "led", size: 0.45 },
  endura: { at: [[0.8, 0.57, 2.3], [-0.8, 0.57, 2.3]], kind: "yellow", size: 0.45 },
};

let flareTex: THREE.Texture | null = null;
function flare(): THREE.Texture {
  if (flareTex) return flareTex;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.18, "rgba(255,255,255,0.75)");
  r.addColorStop(0.45, "rgba(255,255,255,0.18)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 64, 64);
  flareTex = new THREE.CanvasTexture(c);
  flareTex.colorSpace = THREE.SRGBColorSpace;
  return flareTex;
}

const beamVert = `
  attribute float along;
  varying float vA; varying vec3 vN; varying vec3 vV;
  void main() {
    vA = along;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * normal); vV = -mv.xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const beamFrag = `
  uniform vec3 uCol; uniform float uK;
  varying float vA; varying vec3 vN; varying vec3 vV;
  void main() {
    float f = abs(dot(vN, normalize(vV)));
    float a = uK * pow(1.0 - vA, 1.8) * f * f * 0.22;
    gl_FragColor = vec4(uCol * a, 1.0);
  }`;
const poolVert = `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const poolFrag = `
  uniform vec3 uCol; uniform float uK; uniform float uSpread;
  varying vec2 vUv;
  void main() {
    float v = vUv.y, u = (vUv.x - 0.5) * 2.0;
    // A lobe that opens out ahead, brightest a few metres in front, with a sharper top edge (the cut-off).
    float w = (0.3 + 0.9 * v) * uSpread;
    float side = exp(-pow(u / w, 2.0) * 2.6);
    float len = smoothstep(0.0, 0.2, v) * pow(1.0 - v, 0.9);
    float hot = exp(-pow((v - 0.3) * 4.0, 2.0)) * exp(-pow(u / (w * 0.6), 2.0));
    float a = uK * (side * len * 0.3 + hot * 0.1);
    gl_FragColor = vec4(uCol * a, 1.0);
  }`;

export interface Headlights {
  group: THREE.Group;
  /** 0: off (nothing drawn) to 1: full. `facing`: how much the car faces the camera (-1 away, 1 head on), for the lens flares. */
  set(k: number, facing?: number): void;
  dispose(): void;
}

/** Builds a car's headlights (hidden until set above 0). `extra` adds roof lamps (light bar or rally pod). */
export function buildHeadlights(body: string, extra?: { at: V[]; kind: LampKind } | null): Headlights {
  const def = HEADLAMPS[body] ?? HEADLAMPS.coupe!;
  const K = KINDS[def.kind];
  const group = new THREE.Group();
  group.visible = false;
  group.name = "headlights";
  const disposables: { dispose(): void }[] = [];
  const col = new THREE.Color(K.color);

  // Lens flares.
  const fm = new THREE.SpriteMaterial({ map: flare(), color: col, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
  disposables.push(fm);
  const lenses: [V, number, THREE.SpriteMaterial][] = def.at.map((p) => [p, def.size, fm]);
  if (extra) {
    const em = new THREE.SpriteMaterial({ map: flare(), color: new THREE.Color(KINDS[extra.kind].color), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false });
    disposables.push(em);
    for (const p of extra.at) lenses.push([p, 0.38, em]);
  }
  for (const [p, size, m] of lenses) {
    const s = new THREE.Sprite(m);
    s.position.set(p[0], p[1], p[2] + 0.05);
    s.scale.set(size * (def.kind === "bar" && m === fm ? 2.2 : 1) * 1.6, size * 1.6, 1);
    group.add(s);
  }

  // Shafts of light: an open cone from each lamp, fading out along its length.
  const beams: THREE.BufferGeometry[] = [];
  const cone = (p: V, kind: LampKind, r0: number) => {
    const k = KINDS[kind];
    const len = k.reach * 0.55, r1 = 1.6 * k.spread;
    const g = new THREE.CylinderGeometry(r1, r0, len, 14, 1, true); // wide at the top (+y), narrow at the bottom
    const along = new Float32Array(g.attributes.position!.count);
    for (let i = 0; i < along.length; i++) along[i] = 0.5 + g.attributes.position!.getY(i) / len;
    g.setAttribute("along", new THREE.BufferAttribute(along, 1));
    // Narrow end at the lamp, pointing ahead and a little down.
    g.translate(0, len / 2, 0);
    g.rotateX(Math.PI / 2 + 0.07);
    g.translate(p[0], p[1], p[2] + 0.1);
    beams.push(g);
  };
  for (const p of def.at) cone(p, def.kind, def.kind === "bar" ? 0.45 : 0.12);
  if (extra) for (const p of extra.at) cone(p, extra.kind, 0.1);
  const bm = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: col }, uK: { value: 0 } }, vertexShader: beamVert, fragmentShader: beamFrag,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  disposables.push(bm);
  const beamGeo = merge(beams);
  disposables.push(beamGeo);
  const beamMesh = new THREE.Mesh(beamGeo, bm);
  beamMesh.name = "beam";
  group.add(beamMesh);

  // The pool of light on the road ahead.
  const reach = Math.max(K.reach, extra ? KINDS[extra.kind].reach : 0) * 1.6;
  const pg = new THREE.PlaneGeometry(16 * K.spread, reach);
  pg.rotateX(-Math.PI / 2);
  pg.translate(0, 0.07, 2.4 + reach / 2);
  // PlaneGeometry's v runs along -z after the turn: flip so v grows away from the car.
  const uv = pg.attributes.uv!;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  const pm = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: col }, uK: { value: 0 }, uSpread: { value: 1 } }, vertexShader: poolVert, fragmentShader: poolFrag,
    blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  disposables.push(pg, pm);
  const pool = new THREE.Mesh(pg, pm);
  pool.renderOrder = 2;
  pool.name = "pool";
  group.add(pool);

  const flareMats = [...new Set(lenses.map((l) => l[2]))];
  let cur = -1, curF = 9;
  return {
    group,
    set(k, facing = 1) {
      // Lenses only glow towards the camera (from behind the body hides them).
      const f = Math.max(0, Math.min(1, (facing + 0.15) / 0.5));
      if (Math.abs(k - cur) < 0.004 && Math.abs(f - curF) < 0.02) return;
      cur = k; curF = f;
      group.visible = k > 0.01;
      const p = K.power * k;
      for (const m of flareMats) { m.opacity = Math.min(1, k * 1.2) * f; m.visible = f > 0.01; }
      bm.uniforms.uK!.value = p;
      pm.uniforms.uK!.value = p * (extra ? 1.25 : 1);
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}

function merge(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let n = 0, m = 0;
  for (const g of list) { n += g.attributes.position!.count; m += g.index!.count; }
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), al = new Float32Array(n), idx = new Uint32Array(m);
  let o = 0, q = 0;
  for (const g of list) {
    pos.set(g.attributes.position!.array as Float32Array, o * 3);
    nor.set(g.attributes.normal!.array as Float32Array, o * 3);
    al.set(g.attributes.along!.array as Float32Array, o);
    const I = g.index!.array;
    for (let i = 0; i < I.length; i++) idx[q + i] = I[i]! + o;
    o += g.attributes.position!.count; q += I.length;
    g.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
  g.setAttribute("along", new THREE.BufferAttribute(al, 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
