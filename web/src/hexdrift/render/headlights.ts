// Headlights for the dark (night maps and tunnels). Each car has its own
// lamps in the places its model has them, and its own kind of light: warm
// halogen on the old cars, cool xenon and LED on the new ones, a wide bar on
// the truck, selective yellow on the Le Mans car. What you see is all cheap
// fakes (no real lights, so nothing to recompile and nothing extra per pixel
// on phones): a small glow on each lens (seen from in front), and the
// player's beams lighting the road surface itself (see roadLamps).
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

/**
 * The light on the road, done properly: the road shader lights itself from
 * the player's lamps (a low-beam cone per lamp with a sharp top cutoff and
 * distance falloff), so the pool follows the road's real shape instead of a
 * flat sheet floating over it. Shared uniforms; only the player's car feeds them.
 */
export const roadLamps = {
  uLampP: { value: [new THREE.Vector3(), new THREE.Vector3()] },
  uLampF: { value: [new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 0, 1)] },
  uLampU: { value: new THREE.Vector3(0, 1, 0) },
  uLampC: { value: new THREE.Color(0, 0, 0) },
  uLampW: { value: 1 },
};

/** GLSL: declare in the fragment head; then `roadLampLight(vWp, worldNormal)` gives the light (rgb) at a point. */
export const ROAD_LAMP_GLSL = /* glsl */ `
  uniform vec3 uLampP[2]; uniform vec3 uLampF[2]; uniform vec3 uLampU; uniform vec3 uLampC; uniform float uLampW;
  vec3 roadLampLight(vec3 wp, vec3 wn) {
    if (uLampC.r + uLampC.g + uLampC.b < 0.001) return vec3(0.0);
    float sum = 0.0;
    for (int i = 0; i < 2; i++) {
      vec3 d = wp - uLampP[i];
      float dist = length(d);
      vec3 L = d / max(dist, 0.001);
      vec3 F = uLampF[i];
      vec3 R = normalize(cross(F, uLampU));
      vec3 U = cross(R, F);
      float fz = dot(L, F);
      if (fz <= 0.05) continue;
      float ah = atan(dot(L, R), fz);          // across
      float av = atan(dot(L, U), fz);          // up/down
      // Low beam: wide across, aimed a little down, hard cut just above level.
      float across = exp(-pow(ah / (0.5 * uLampW), 2.0));
      float hot = exp(-pow(ah / (0.16 * uLampW), 2.0)) * exp(-pow((av + 0.035) / 0.03, 2.0));
      float vert = (1.0 - smoothstep(-0.012, 0.004, av)) * smoothstep(-0.35, -0.06, av);
      float beam = across * vert * (0.7 + 0.7 * hot);
      // Grazing light on a road would need real lamp power: soften the angle
      // term and fall off smoothly, fading out at the beam's reach.
      float ndl = sqrt(max(dot(wn, -L), 0.0));
      sum += beam * ndl * 10.0 / (1.0 + pow(dist / 16.0, 2.0)) * smoothstep(1.2, 4.0, dist);
    }
    return uLampC * sum;
  }`;

export interface Headlights {
  group: THREE.Group;
  /** 0: off (nothing drawn) to 1: full. `facing`: how much the car faces the camera (-1 away, 1 head on), for the lens flares. */
  set(k: number, facing?: number, own?: boolean): void;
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
    s.scale.set(size * (def.kind === "bar" && m === fm ? 2.2 : 1) * 0.9, size * 0.9, 1);
    group.add(s);
  }

  const lampX = def.at.map((p) => p[0]);
  const lx = def.kind === "bar" || Math.abs(lampX[0]! - lampX[1]!) < 0.5 ? [0] : lampX;
  const lampY = def.at[0]![1], lampZ = def.at[0]![2] + 0.1;
  const flareMats = [...new Set(lenses.map((l) => l[2]))];
  let cur = -1, curF = 9;
  return {
    group,
    set(k, facing = 1, own = false) {
      if (own) {
        // Feed the road's lighting with where the lamps are and where they point.
        group.updateWorldMatrix(true, false);
        const mw = group.matrixWorld;
        const fw = new THREE.Vector3(0, -0.02, 1).transformDirection(mw);
        roadLamps.uLampU.value.set(0, 1, 0).transformDirection(mw);
        const xs = lx.length === 1 ? [-0.25, 0.25] : lx;
        for (let i = 0; i < 2; i++) {
          roadLamps.uLampP.value[i]!.set(xs[i]!, lampY, lampZ).applyMatrix4(mw);
          roadLamps.uLampF.value[i]!.copy(fw);
        }
        roadLamps.uLampC.value.copy(col).multiplyScalar(K.power * k * (extra ? 1.25 : 1) * (K.reach / 30));
        roadLamps.uLampW.value = K.spread;
      }
      // Lenses only glow towards the camera (from behind the body hides them).
      const f = Math.max(0, Math.min(1, (facing + 0.15) / 0.5));
      if (Math.abs(k - cur) < 0.004 && Math.abs(f - curF) < 0.02) return;
      cur = k; curF = f;
      group.visible = k > 0.01;
      for (const m of flareMats) { m.opacity = Math.min(1, k) * f * 0.7; m.visible = f > 0.01; }
    },
    dispose() { for (const d of disposables) d.dispose(); },
  };
}
