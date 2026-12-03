// The boulder chase, for show: the stone, where it is on its timetable, how it
// rolls, hops the pits, flattens what's on the road and ends in the gorge under
// the waterfall; the waterfall itself; and the two cutscenes' camera paths.
// None of this touches the race: the sim only knows the timetable (sim/road.ts).
import * as THREE from "three";
import { boulderS, GAP, TUN, type Road, type Sample } from "../sim/road.ts";
import type { Track } from "../sim/track.ts";
import { terrainAt } from "../sim/terrain.ts";
import type { Smash } from "./props.ts";
import { kitShapes } from "./kit.ts";

/** Countdown cutscene length (s): the stone cracks off the temple, falls onto the road, then back to the car. */
export const START_CUT = 4.8;
/** The waterfall cutscene (s): the leap through the falls, the stone smashing into the cliff. */
export const FALLS_CUT = 3.8;

interface Breaker { hit(x: number, y: number, z: number, vx: number, vz: number, out: Smash[]): void }

/** What happened this frame, for the game's particles, sounds and shake. */
export interface ChaseEvents { land: number; smashes: Smash[]; impact: boolean; splash: boolean; crack: boolean }

const ease = (u: number) => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t); };

export class Chase {
  readonly root = new THREE.Group();
  private stone = new THREE.Group();
  private main: Sample[];
  private ch: { end: number; at: number[]; r: number };
  /** Extra height over each main sample (arcs over the pits). */
  private lift: number[];
  private q = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private ax = new THREE.Vector3();
  /** Where the stone is drawn. */
  readonly pos = new THREE.Vector3();
  private last = new THREE.Vector3();
  /** The temple top it starts on, and the spot on the road it falls to. */
  private perch = new THREE.Vector3();
  private rest = new THREE.Vector3();
  /** After the ramp: flying, then gone. */
  private fly: { p: THREE.Vector3; v: THREE.Vector3; t: number; hit: boolean } | null = null;
  /** The waterfall: where the cave starts. */
  readonly falls: { x: number; y: number; z: number; dx: number; dz: number; s: number; floor: number };
  private sheetMat: THREE.ShaderMaterial | null = null;
  private wasAir = false;
  private hops = 0;
  private out: Smash[] = [];
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  readonly ev: ChaseEvents = { land: 0, smashes: [], impact: false, splash: false, crack: false };

  constructor(private track: Track, scene: THREE.Scene) {
    const road = track.road as Road;
    this.main = road.strands[0].pts;
    this.ch = road.chase!;
    const r = this.ch.r, main = this.main;
    // Arcs over the pits: from the lip to the far side, a hop a fifth as high as it is long.
    this.lift = main.map(() => 0);
    for (let i = 0; i < main.length - 1; i++) {
      if (!(main[i].flags & GAP)) continue;
      let j = i;
      while (j < main.length - 1 && main[j].flags & GAP) j++;
      const a = main[i], b = main[j], len = b.s - a.s;
      for (let k = i; k <= j; k++) {
        const u = (main[k].s - a.s) / len;
        // The road's own line drops into the pit: follow a straight line from lip to lip, and the arc on top.
        this.lift[k] = a.y + (b.y - a.y) * u - main[k].y + 4 * len * 0.18 * u * (1 - u);
      }
      i = j;
    }
    // The temple behind the start, and the stone on top of it.
    const p0 = main[0];
    // On the shrine at the top, like a ball on a pedestal.
    const tx = p0.x - p0.dx * 64, tz = p0.z - p0.dz * 64;
    this.perch.set(tx, terrainAt(track, tx, tz).h + 20.1 + r * 0.92, tz);
    this.place(-45, this.rest);
    // The cave mouth (the waterfall in front of it).
    let fi = main.findIndex((p) => p.flags & TUN);
    if (fi < 0) fi = main.length - 1;
    const f = main[fi];
    const gx = f.x - f.dx * 22, gz = f.z - f.dz * 22;
    this.falls = { x: f.x, y: f.y, z: f.z, dx: f.dx, dz: f.dz, s: f.s, floor: Math.min(f.y - 12, terrainAt(track, gx, gz).h) };
    this.waterfall();
    this.root.add(this.stone);
    scene.add(this.root);
    void kitShapes("jungle").then((m) => {
      const g = m?.get("rolling_stone");
      if (!g) {
        // No kit (offline): a plain rock.
        const s = new THREE.IcosahedronGeometry(r, 2);
        this.geos.push(s);
        const mat = new THREE.MeshLambertMaterial({ color: "#7a6f60", flatShading: true });
        this.mats.push(mat);
        this.stone.add(new THREE.Mesh(s, mat));
        return;
      }
      const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
      this.mats.push(mat);
      const mesh = new THREE.Mesh(g, mat);
      mesh.castShadow = true;
      this.stone.add(mesh);
    });
    this.reset();
  }

  /** A point on the road at s metres along (before the start: up the slope behind it). */
  private place(s: number, out: THREE.Vector3) {
    const main = this.main, r = this.ch.r;
    if (s <= 0) {
      const p = main[0], x = p.x + p.dx * s, z = p.z + p.dz * s;
      return out.set(x, Math.max(p.y, terrainAt(this.track, x, z).h) + r * 0.95, z);
    }
    let i = Math.min(main.length - 2, Math.max(0, Math.floor(s / Math.max(0.1, main[1].s - main[0].s))));
    while (i > 0 && main[i].s > s) i--;
    while (i < main.length - 2 && main[i + 1].s < s) i++;
    const a = main[i], b = main[i + 1], u = Math.max(0, Math.min(1, (s - a.s) / Math.max(1e-3, b.s - a.s)));
    const y = a.y + this.lift[i] + (b.y + this.lift[i + 1] - a.y - this.lift[i]) * u;
    return out.set(a.x + (b.x - a.x) * u, y + r * 0.95, a.z + (b.z - a.z) * u);
  }

  /** Back to the top of the temple (or, when it's already been seen, waiting on the road). */
  reset(onRoad = false) {
    this.fly = null;
    this.wasAir = false;
    this.root.visible = true;
    this.stone.visible = true;
    this.q.identity();
    this.pos.copy(onRoad ? this.rest : this.perch);
    this.last.copy(this.pos);
    this.stone.position.copy(this.pos);
    this.stone.quaternion.copy(this.q);
  }

  /** Rolls the stone by the distance it moved (no slipping). */
  private roll(from: THREE.Vector3, to: THREE.Vector3) {
    const dx = to.x - from.x, dz = to.z - from.z, d = Math.sqrt(dx * dx + dz * dz);
    if (d < 1e-4 || d > 40) return;
    this.ax.set(dz / d, 0, -dx / d);
    this.q.premultiply(this.q2.setFromAxisAngle(this.ax, d / this.ch.r));
  }

  /**
   * The start cutscene's stone, t seconds in: it shudders, cracks free, tips
   * over the temple's front edge, drops and bounces down onto the road.
   */
  cutStone(t: number) {
    const ev = this.ev;
    ev.crack = false; ev.land = 0; ev.impact = false;
    const prev = this.pos.clone();
    if (t < 1.3) {
      // Shudders on its perch.
      const k = t / 1.3;
      this.pos.copy(this.perch);
      this.pos.x += Math.sin(t * 47) * 0.12 * k;
      this.pos.z += Math.sin(t * 39 + 1) * 0.12 * k;
      if (t >= 0.45 && this.hops === 0) { this.hops = 1; ev.crack = true; }
    } else if (t < 2.5) {
      // Over the edge and down: the temple's face (a bit forward) to the road behind the start.
      const u = (t - 1.3) / 1.2;
      const fx = this.rest.x - this.perch.x, fz = this.rest.z - this.perch.z;
      this.pos.set(this.perch.x + fx * ease(u * 1.1), 0, this.perch.z + fz * ease(u * 1.1));
      // Falling: slow at first, faster and faster.
      const top = this.perch.y, bot = this.rest.y;
      this.pos.y = top + (bot - top) * u * u + Math.sin(Math.PI * Math.min(1, u * 1.6)) * 2.5 * (1 - u);
      if (this.hops === 1) { this.hops = 2; ev.crack = true; }
    } else {
      // A bounce on the road and it settles, facing down the hill.
      const u = t - 2.5;
      const h = Math.abs(Math.sin(u * 4.2)) * 3.2 * Math.exp(-u * 2.6);
      this.pos.copy(this.rest);
      this.pos.y += h;
      if (this.hops === 2) { this.hops = 3; ev.land = 1; ev.impact = true; }
    }
    this.roll(prev, this.pos);
    this.stone.position.copy(this.pos);
    this.stone.quaternion.copy(this.q);
  }

  /** Ready for another start cutscene. */
  rearm() { this.hops = 0; }

  /**
   * Where the stone is, k steps after the go (fractional; before the go it
   * waits at the foot of the temple). Smashes anything it rolls over.
   */
  update(k: number, dt: number, brk: Breaker) {
    const ev = this.ev, ch = this.ch;
    ev.land = 0; ev.impact = false; ev.splash = false; ev.crack = false;
    ev.smashes.length = 0;
    this.sheetUpdate(dt);
    if (k < 0) return;
    const prev = this.last.copy(this.pos);
    if (!this.fly) {
      const s = boulderS(ch, k);
      if (s >= ch.end) {
        // Off the ramp and out over the gorge, as fast as it was rolling.
        const s0 = Math.max(ch.end - 4, s - 4);
        const a = this.place(s0, new THREE.Vector3()), b = this.place(s, new THREE.Vector3());
        const dts = Math.max(1e-3, (s - s0) / Math.max(1, this.speed(k)));
        // Flat off the lip and slower than the cars (it's rolling, not driving): it drops
        // short of the cave and smashes into the cliff under it.
        const v = b.clone().sub(a).divideScalar(dts).multiplyScalar(0.6);
        v.y = 1;
        this.fly = { p: b, v, t: 0, hit: false };
      } else {
        this.place(s, this.pos);
        // Lands off the pits with a thump.
        const air = this.liftAt(s) > 0.5;
        if (this.wasAir && !air) { ev.land = 1; ev.impact = true; }
        this.wasAir = air;
        // The stone takes the whole road: test across it.
        const sp = this.speed(k);
        const dx = this.pos.x - prev.x, dz = this.pos.z - prev.z, d = Math.sqrt(dx * dx + dz * dz) || 1;
        const fx = dx / d, fz = dz / d, gy = this.pos.y - ch.r * 0.95 + 0.6;
        this.out.length = 0;
        for (const lat of [-4.5, -2, 0, 2, 4.5]) brk.hit(this.pos.x - fz * lat + fx * ch.r * 0.6, gy, this.pos.z + fx * lat + fz * ch.r * 0.6, fx * sp, fz * sp, this.out);
        for (const sm of this.out) { sm.hard = Math.max(sm.hard, 1); ev.smashes.push(sm); }
      }
    }
    const f = this.fly;
    if (f) {
      f.t += dt;
      f.v.y -= 22 * dt;
      f.p.addScaledVector(f.v, dt);
      // Into the cliff below the cave mouth: it bursts against the rock.
      const ahead = (f.p.x - this.falls.x) * this.falls.dx + (f.p.z - this.falls.z) * this.falls.dz;
      if (!f.hit && (ahead > -ch.r - 2 || f.p.y < this.falls.floor + ch.r)) {
        f.hit = true;
        ev.impact = true; ev.splash = true;
        this.stone.visible = false;
      }
      this.pos.copy(f.p);
    }
    this.roll(prev, this.pos);
    this.stone.position.copy(this.pos);
    this.stone.quaternion.copy(this.q);
  }

  /** Where the chase ends (m along the main road: the ramp's lip). */
  get end() { return this.ch.end; }

  /** The stone's radius. */
  get ch_r() { return this.ch.r; }

  /** How fast (m/s) the stone is going k steps after the go. */
  speed(k: number) { return (boulderS(this.ch, k + 30) - boulderS(this.ch, k - 30)); }

  /** How far the stone is behind progress s (m, between the stone's front and s). */
  gap(s: number, k: number) { return s - boulderS(this.ch, k) - this.ch.r; }

  private liftAt(s: number) {
    const main = this.main;
    if (s <= 0) return 0;
    let i = Math.min(main.length - 1, Math.max(0, Math.floor(s / Math.max(0.1, main[1].s - main[0].s))));
    while (i > 0 && main[i].s > s) i--;
    while (i < main.length - 1 && main[i + 1].s <= s) i++;
    return this.lift[i];
  }

  /** The waterfall: a curtain of water over the cave mouth, down into the gorge. */
  private waterfall() {
    const F = this.falls;
    const top = F.y + 39, bot = F.floor - 2, w = 30;
    const g = new THREE.PlaneGeometry(w, top - bot, 1, 1);
    this.geos.push(g);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { t: { value: 0 } },
      vertexShader: "varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `
        varying vec2 vU; uniform float t;
        float h(float x){ return fract(sin(x * 127.1) * 43758.5); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          float a = h(i.x + i.y * 57.0), b = h(i.x + 1.0 + i.y * 57.0), c = h(i.x + (i.y + 1.0) * 57.0), d = h(i.x + 1.0 + (i.y + 1.0) * 57.0);
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y); }
        void main(){
          vec2 p = vec2(vU.x * 26.0, vU.y * 7.0 + t * 2.6);
          float s = n(p) * 0.6 + n(p * vec2(2.3, 1.7) + 3.1) * 0.4;
          float streak = smoothstep(0.35, 0.85, s);
          float edge = smoothstep(0.0, 0.12, vU.x) * smoothstep(1.0, 0.88, vU.x);
          float foot = smoothstep(0.0, 0.18, vU.y);
          vec3 col = mix(vec3(0.55, 0.72, 0.74), vec3(0.95, 1.0, 1.0), streak);
          float a = (0.28 + 0.55 * streak) * edge * (0.6 + 0.4 * foot);
          gl_FragColor = vec4(col, a);
        }`,
    });
    this.mats.push(mat);
    const m = new THREE.Mesh(g, mat);
    // Just in front of the cliff face, facing the road coming in.
    m.position.set(F.x - F.dx * 1.2, (top + bot) / 2, F.z - F.dz * 1.2);
    m.rotation.y = Math.atan2(-F.dx, -F.dz);
    m.renderOrder = 2;
    this.root.add(m);
    this.sheetMat = mat;
  }

  private sheetUpdate(dt: number) { if (this.sheetMat) this.sheetMat.uniforms.t.value += dt; }

  /** The road's main line at s (for the cutscene cameras). */
  at(s: number, out: THREE.Vector3) { return this.place(s, out).setY(out.y - this.ch.r * 0.95); }

  dispose() {
    this.root.removeFromParent();
    for (const m of this.mats) m.dispose();
    for (const g of this.geos) g.dispose();
  }
}
