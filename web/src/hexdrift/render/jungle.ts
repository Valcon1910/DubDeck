// The jungle's canopy effects (looks only, not part of the race): banks of
// thick mist and blinding shafts of sun through the leaves, set at the apex
// of a turn (RoadDef.haze). Mist is a bank of soft camera-facing puffs plus,
// while the camera is inside it, fog pulled right in (a blind spot). Sun
// shafts are long additive beams slanting down onto the road; looking up into
// one close by washes the picture out (glare, read by the game each frame).
// Each kind is one draw call.
import * as THREE from "three";
import type { Road } from "../sim/road.ts";

const PUFF_VERT = /* glsl */ `
attribute vec3 aCenter;
attribute vec3 aCorner; // x, y in -1..1, z: size
attribute float aSeed;
uniform float uTime;
varying vec2 vUv;
varying float vSeed;
varying float vFade;
#include <fog_pars_vertex>
void main() {
  vec3 c = aCenter + vec3(sin(uTime * 0.11 + aSeed * 30.0), 0.0, cos(uTime * 0.09 + aSeed * 17.0)) * 2.5;
  vec4 mv = modelViewMatrix * vec4(c, 1.0);
  mv.xy += aCorner.xy * aCorner.z;
  // Thin out right in front of the lens (no flat cards across the screen).
  vFade = smoothstep(2.0, 14.0, -mv.z);
  vUv = aCorner.xy;
  vSeed = aSeed;
  gl_Position = projectionMatrix * mv;
  vec4 mvPosition = mv;
  #include <fog_vertex>
}`;

const PUFF_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uAlpha;
uniform float uTime;
varying vec2 vUv;
varying float vSeed;
varying float vFade;
#include <fog_pars_fragment>
void main() {
  float d = length(vUv);
  if (d > 1.0) discard;
  float wisp = 0.75 + 0.25 * sin(vUv.x * 3.1 + vSeed * 40.0 + uTime * 0.3) * sin(vUv.y * 2.3 - uTime * 0.21);
  float a = uAlpha * (1.0 - smoothstep(0.15, 1.0, d)) * wisp * vFade;
  gl_FragColor = vec4(uColor, a);
  #include <fog_fragment>
}`;

const BEAM_VERT = /* glsl */ `
attribute vec3 aTop;
attribute vec3 aBot;
attribute vec3 aCorner; // x: -1..1 across, y: 0 top .. 1 bottom, z: width
attribute float aSeed;
varying vec2 vUv;
varying float vSeed;
varying float vFade;
void main() {
  vec3 p = mix(aTop, aBot, aCorner.y);
  vec3 axis = normalize(aBot - aTop);
  vec3 toCam = normalize(cameraPosition - p);
  vec3 across = normalize(cross(axis, toCam));
  // Wider where it lands (the light spreads out).
  p += across * aCorner.x * aCorner.z * (0.6 + 0.6 * aCorner.y);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vFade = smoothstep(1.5, 10.0, -mv.z) * (1.0 - smoothstep(300.0, 520.0, -mv.z));
  vUv = aCorner.xy;
  vSeed = aSeed;
  gl_Position = projectionMatrix * mv;
}`;

const BEAM_FRAG = /* glsl */ `
uniform vec3 uColor;
uniform float uTime;
uniform float uAlpha;
varying vec2 vUv;
varying float vSeed;
varying float vFade;
void main() {
  float edge = 1.0 - smoothstep(0.2, 1.0, abs(vUv.x));
  float len = smoothstep(0.0, 0.25, vUv.y) * (1.0 - smoothstep(0.85, 1.0, vUv.y));
  // Motes drifting in the light, and the leaves above moving it a little.
  float motes = 0.8 + 0.2 * sin(vUv.y * 40.0 - uTime * 0.7 + vSeed * 20.0) * sin(vUv.x * 9.0 + vSeed * 7.0);
  float flicker = 0.85 + 0.15 * sin(uTime * 0.8 + vSeed * 13.0);
  gl_FragColor = vec4(uColor * uAlpha * edge * len * motes * flicker * vFade, 1.0);
}`;

export interface CanopyFx {
  update(dt: number, cam: THREE.Camera): void;
  /** How blinding the sun is right now (0..1). */
  glare(): number;
}

/** The mist banks and sun shafts of a road map (null when it has none). */
export function canopyFx(group: THREE.Group, road: Road, haze: [number, "mist" | "beam"][] | undefined, sunDir: THREE.Vector3, night: boolean,
  geos: THREE.BufferGeometry[], mats: THREE.Material[], time: { value: number }): CanopyFx | null {
  if (!haze?.length) return null;
  const main = road.strands[0].pts;
  const at = (s: number) => {
    let i = 0;
    while (i < main.length - 1 && main[i].s < s) i++;
    return main[i];
  };
  let seed = 7;
  const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const mists: THREE.Vector3[] = [], beams: { foot: THREE.Vector3; top: THREE.Vector3 }[] = [];

  // ── Mist: puffs over and around the road for 60 m either side of the apex ──
  const pc: number[] = [], pk: number[] = [], ps: number[] = [];
  const idx: number[] = [];
  let nv = 0;
  for (const [s, kind] of haze) {
    if (kind !== "mist") continue;
    const p0 = at(s);
    mists.push(new THREE.Vector3(p0.x, p0.y, p0.z));
    for (let k = 0; k < 34; k++) {
      const p = at(s + (rnd() - 0.5) * 120);
      const lat = (rnd() - 0.5) * (p.hw * 2 + 30);
      const x = p.x - p.dz * lat, z = p.z + p.dx * lat, y = p.y + 1 + rnd() * 6;
      const size = 7 + rnd() * 9, sd = rnd();
      for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { pc.push(x, y, z); pk.push(cx, cy, size); ps.push(sd); }
      idx.push(nv, nv + 1, nv + 2, nv, nv + 2, nv + 3);
      nv += 4;
    }
  }
  if (nv) {
    const g = new THREE.BufferGeometry();
    // (The position is only for three.js's bookkeeping: the shader uses aCenter.)
    g.setAttribute("position", new THREE.Float32BufferAttribute(pc, 3));
    g.setAttribute("aCenter", new THREE.Float32BufferAttribute(pc, 3));
    g.setAttribute("aCorner", new THREE.Float32BufferAttribute(pk, 3));
    g.setAttribute("aSeed", new THREE.Float32BufferAttribute(ps, 1));
    g.setIndex(idx);
    const m = new THREE.ShaderMaterial({
      vertexShader: PUFF_VERT, fragmentShader: PUFF_FRAG, transparent: true, depthWrite: false, fog: true,
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uColor: { value: new THREE.Color(night ? "#5a6a70" : "#dfe9dc") }, uAlpha: { value: 0.5 }, uTime: { value: 0 } }]),
    });
    m.uniforms.uTime = time;
    geos.push(g); mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false; mesh.renderOrder = 2;
    group.add(mesh);
  }

  // ── Sun shafts: slanting down from the canopy onto the road at the apex ──
  const bt: number[] = [], bb: number[] = [], bk: number[] = [], bs: number[] = [];
  const bidx: number[] = [];
  nv = 0;
  // Toward the sun, but steep (it has to come down through a gap in the leaves).
  const up = new THREE.Vector3(sunDir.x * 0.35, 1, sunDir.z * 0.35).normalize();
  for (const [s, kind] of haze) {
    if (kind !== "beam") continue;
    const p0 = at(s);
    const foot0 = new THREE.Vector3(p0.x, p0.y, p0.z);
    beams.push({ foot: foot0, top: foot0.clone().addScaledVector(up, 14) });
    for (let k = 0; k < 9; k++) {
      const p = at(s + (rnd() - 0.5) * 34);
      const lat = (rnd() - 0.5) * (p.hw * 2 + 6);
      const foot = new THREE.Vector3(p.x - p.dz * lat, p.y, p.z + p.dx * lat);
      const top = foot.clone().addScaledVector(up, 45 + rnd() * 20);
      const w = 0.8 + rnd() * 2.2, sd = rnd();
      for (const [cx, cy] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
        bt.push(top.x, top.y, top.z); bb.push(foot.x, foot.y, foot.z); bk.push(cx, cy, w); bs.push(sd);
      }
      bidx.push(nv, nv + 2, nv + 1, nv, nv + 3, nv + 2);
      nv += 4;
    }
  }
  if (nv && !night) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(bb, 3));
    g.setAttribute("aTop", new THREE.Float32BufferAttribute(bt, 3));
    g.setAttribute("aBot", new THREE.Float32BufferAttribute(bb, 3));
    g.setAttribute("aCorner", new THREE.Float32BufferAttribute(bk, 3));
    g.setAttribute("aSeed", new THREE.Float32BufferAttribute(bs, 1));
    g.setIndex(bidx);
    const m = new THREE.ShaderMaterial({
      vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color("#ffe6a8") }, uAlpha: { value: 0.55 }, uTime: time },
    });
    geos.push(g); mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    mesh.frustumCulled = false; mesh.renderOrder = 3;
    group.add(mesh);
  }

  // ── Each frame: fog closes in inside a mist bank; looking into a shaft dazzles ──
  let base: { near: number; far: number; color: THREE.Color } | null = null;
  const mistColor = new THREE.Color(night ? "#3a464a" : "#d4dfd2");
  const fwd = new THREE.Vector3(), d = new THREE.Vector3();
  let fogK = 0, glare = 0;
  return {
    update(dt, cam) {
      const scene = group.parent as THREE.Scene | null;
      const fog = scene?.fog as THREE.Fog | undefined;
      if (fog && !base) base = { near: fog.near, far: fog.far, color: fog.color.clone() };
      let want = 0;
      for (const m of mists) {
        const dist = Math.hypot(cam.position.x - m.x, cam.position.z - m.z);
        want = Math.max(want, 1 - THREE.MathUtils.smoothstep(dist, 35, 75));
      }
      fogK += (want - fogK) * Math.min(1, dt * 1.8);
      if (fog && base) {
        fog.near = THREE.MathUtils.lerp(base.near, 3, fogK);
        fog.far = THREE.MathUtils.lerp(base.far, 55, fogK);
        fog.color.copy(base.color).lerp(mistColor, fogK);
      }
      cam.getWorldDirection(fwd);
      let g = 0;
      if (!night) for (const b of beams) {
        const dist = cam.position.distanceTo(b.foot);
        if (dist > 70) continue;
        // Facing up the shaft toward where it comes through the leaves.
        const face = fwd.dot(d.copy(b.top).sub(cam.position).normalize());
        g = Math.max(g, (1 - THREE.MathUtils.smoothstep(dist, 12, 70)) * THREE.MathUtils.smoothstep(face, 0.55, 0.92));
      }
      glare += (g - glare) * Math.min(1, dt * (g > glare ? 6 : 2.5));
    },
    glare: () => glare,
  };
}
