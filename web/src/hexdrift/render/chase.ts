// The boulder chase, for show: the stone, where it is on its timetable, how it
// rolls, hops the pits, flattens what's on the road and ends in the gorge under
// the waterfall; the waterfall itself; and the two cutscenes' camera paths.
// None of this touches the race: the sim only knows the timetable (sim/road.ts).
import * as THREE from "three";
import { boulderS, GAP, TUN, type Road, type Sample } from "../sim/road.ts";
import { HZ } from "../sim/race.ts";
import type { Track } from "../sim/track.ts";
import { terrainAt } from "../sim/terrain.ts";
import type { Smash } from "./props.ts";
import { kitShapes } from "./kit.ts";

/** Countdown cutscene length (s): the stone cracks off the temple, falls onto the road, then back to the car. */
export const START_CUT = 4.8;
/** Where the temple the stone starts on stands (m along the road behind the start: maps.ts puts it there). */
const PERCH_S = -100;
/** The start cutscene's stone: it tips over the edge, lands here and rolls on, never stopping, into its timetable at the go. */
const TIP = 1.2, DROP = 1.55, LAND = 2.55, LAND_S = -79;
/** Seconds from the start of the cutscene to the go (the countdown's last second runs after it). */
const GO = START_CUT + 1;

interface Breaker { hit(x: number, y: number, z: number, vx: number, vz: number, out: Smash[]): void }

/** What happened this frame, for the game's particles, sounds and shake. */
export interface ChaseEvents {
  land: number; smashes: Smash[]; impact: boolean; splash: boolean; crack: boolean;
  /** Rolling over the ground (0..1, by speed): dust kicked up behind it. */
  dust: number;
  /** It hit the falling water (spray off the curtain). */
  curtain: boolean;
}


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
  readonly falls: { x: number; y: number; z: number; dx: number; dz: number; s: number; floor: number; top: number };
  private sheets: THREE.ShaderMaterial[] = [];
  private wasAir = false;
  private hops = 0;
  private out: Smash[] = [];
  private mats: THREE.Material[] = [];
  private geos: THREE.BufferGeometry[] = [];
  readonly ev: ChaseEvents = { land: 0, smashes: [], impact: false, splash: false, crack: false, dust: 0, curtain: false };
  /** How far it has rolled (m): an uneven stone bobs and wobbles as it turns. */
  private rolled = 0;
  /** The road's sideways direction behind the start. */
  private side = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  /** The leap at the falls, for the cinematic: off the lip, into the falling water, down into the lake. */
  private cine: { t0: number; v: number; vy: number; hitT: number; done: boolean; sunk: boolean; p: THREE.Vector3; vel: THREE.Vector3 } | null = null;
  /** Gone into the lake: not drawn again until the next run. */
  private gone = false;
  private lakeMat: THREE.ShaderMaterial | null = null;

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
    this.side.set(p0.dz, 0, -p0.dx);
    // On the shrine at the top, like a ball on a pedestal.
    const tx = p0.x + p0.dx * PERCH_S, tz = p0.z + p0.dz * PERCH_S;
    this.perch.set(tx, terrainAt(track, tx, tz).h + 20.1 + r * 0.92, tz);
    // Where it is when the cutscene hands back (it rolls on, out of shot, until the go).
    this.cutPos(START_CUT, this.rest);
    // The cave mouth (the waterfall in front of it).
    let fi = main.findIndex((p) => p.flags & TUN);
    if (fi < 0) fi = main.length - 1;
    const f = main[fi];
    // The lake fills the gorge under the leap: its floor (the lowest ground
    // across the middle), a couple of metres of water over it.
    // (The middle of the gorge, not the cliff's foot, where the ground dips.)
    const hs: number[] = [];
    for (let b = 8; b <= 40; b += 4) hs.push(terrainAt(track, f.x - f.dx * b, f.z - f.dz * b).h);
    hs.sort((a, b) => a - b);
    let low = hs[hs.length >> 1];
    if (!isFinite(low) || low > f.y - 2) low = f.y - 8;
    this.falls = { x: f.x, y: f.y, z: f.z, dx: f.dx, dz: f.dz, s: f.s, floor: low + 2.5, top: f.y + 48.5 };
    this.waterfall();
    this.lake();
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
    // (Past the end of its timetable: it stays at the lip.)
    if (!(s === s)) s = this.ch.end;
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
    this.cine = null;
    this.gone = false;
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
    this.rolled += d;
    // Not a perfect wheel: the axis wanders a little as it goes.
    const w = 0.22 * Math.sin(this.rolled * 0.11);
    const ux = dz / d, uz = -dx / d, c = Math.cos(w), sn = Math.sin(w);
    this.ax.set(ux * c - uz * sn, 0.12 * Math.sin(this.rolled * 0.07), ux * sn + uz * c).normalize();
    this.q.premultiply(this.q2.setFromAxisAngle(this.ax, d / this.ch.r));
  }

  /** An uneven stone rides up and down a little as it turns (m). */
  private bob() { return 0.22 * (1 - Math.cos(this.rolled * 2 / this.ch.r)); }

  private draw() {
    this.stone.position.copy(this.pos);
    this.stone.quaternion.copy(this.q);
  }

  /**
   * Where the start cutscene's stone is t seconds in (and on, through the
   * countdown's last second, to the go): on the temple, tipping over the
   * edge, falling, then rolling down the road without stopping, at the go
   * exactly where and as fast as its timetable starts.
   */
  private cutPos(t: number, out: THREE.Vector3) {
    if (t < TIP) return out.copy(this.perch);
    if (t < DROP) {
      // Rolling over the front edge of the top.
      const u = (t - TIP) / (DROP - TIP);
      const s = PERCH_S + 5 * u * u;
      out.set(this.perch.x, this.perch.y + Math.sin(u * Math.PI) * 0.4 - u * u * 1.2, this.perch.z);
      return out.addScaledVector(this.tmp.set(this.main[0].dx, 0, this.main[0].dz), s - PERCH_S);
    }
    if (t < LAND) {
      // Falling, still carried forward.
      const u = (t - DROP) / (LAND - DROP);
      const s = PERCH_S + 5 + (LAND_S - PERCH_S - 5) * u;
      this.place(s, out);
      const top = this.perch.y - 1.2, bot = out.y;
      out.y = top + (bot - top) * u * u;
      return out;
    }
    // Rolling, a little faster all the time, onto the timetable at the go.
    const T = GO - LAND, v1 = this.ch.at[1] - this.ch.at[0];
    const v0 = Math.max(2, 2 * (this.ch.at[0] - LAND_S) / T - v1), a = (v1 - v0) / T;
    const u = Math.min(t - LAND, T), s = LAND_S + v0 * u + 0.5 * a * u * u;
    this.place(s, out);
    // Bounces off the landing, smaller each time.
    out.y += Math.abs(Math.sin(u * Math.PI / 0.55)) * 3.4 * Math.exp(-u * 1.9);
    // Weaving a little as it finds its way down (straight again by the go).
    const lat = 1.6 * Math.sin(u * 1.9) * (1 - u / T);
    return out.addScaledVector(this.side, lat);
  }

  /**
   * The start cutscene's stone, t seconds in (on to the go): it shudders,
   * cracks free, tips over the temple's edge, drops, bounces and rolls on
   * down the road.
   */
  cutStone(t: number) {
    const ev = this.ev;
    ev.crack = false; ev.land = 0; ev.impact = false; ev.dust = 0; ev.curtain = false; ev.splash = false;
    ev.smashes.length = 0;
    this.sheetUpdate(1 / 60);
    const prev = this.last.copy(this.pos);
    this.cutPos(t, this.pos);
    if (t < TIP) {
      // Shudders on its perch, more and more.
      const k = t / TIP;
      this.pos.x += Math.sin(t * 47) * 0.14 * k;
      this.pos.z += Math.sin(t * 39 + 1) * 0.14 * k;
      if (t >= 0.45 && this.hops === 0) { this.hops = 1; ev.crack = true; }
    } else if (t < LAND) {
      if (this.hops === 1) { this.hops = 2; ev.crack = true; }
    } else {
      // Each time a bounce comes down: a thump, softer each time.
      const n = Math.floor((t - LAND) / 0.55);
      if (this.hops - 2 <= n && n < 4) {
        this.hops = n + 3;
        ev.land = Math.exp(-n * 1.1);
        ev.impact = n === 0;
      }
      const v = this.ch.at[1] - this.ch.at[0];
      ev.dust = Math.min(1, v / 25);
      this.pos.y += this.bob();
    }
    this.roll(prev, this.pos);
    this.draw();
  }

  /** Ready for another start cutscene. */
  rearm() { this.hops = 0; }

  /**
   * Where the stone is, k steps after the go (fractional; before the go it
   * waits at the foot of the temple). Smashes anything it rolls over.
   */
  update(k: number, dt: number, brk: Breaker, played = false) {
    const ev = this.ev, ch = this.ch;
    ev.land = 0; ev.impact = false; ev.splash = false; ev.crack = false; ev.dust = 0; ev.curtain = false;
    ev.smashes.length = 0;
    this.sheetUpdate(dt);
    // After the leap it's in the lake for good.
    if (this.gone || this.cine) { this.gone = true; this.stone.visible = false; return; }
    // The countdown's last second, after the cutscene: still rolling on down to the go.
    if (k < 0) { if (played && k > -HZ) this.cutStone(GO + k / HZ); return; }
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
        // Weaving a little across the road, riding up and down on its uneven sides.
        this.pos.addScaledVector(this.sideAt(s, this.tmp), 1.4 * Math.sin((s - ch.at[0]) * 0.045));
        this.pos.y += this.bob();
        // Lands off the pits with a thump.
        const air = this.liftAt(s) > 0.5;
        if (this.wasAir && !air) { ev.land = 1; ev.impact = true; }
        this.wasAir = air;
        if (!air) ev.dust = Math.min(1, this.speed(k) / 25);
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
    this.draw();
  }

  /** The road's sideways direction at s. */
  private sideAt(s: number, out: THREE.Vector3) {
    const main = this.main;
    if (s <= 0) return out.copy(this.side);
    const p = main[Math.min(main.length - 1, Math.max(0, Math.floor(s / Math.max(0.1, main[1].s - main[0].s))))];
    return out.set(p.dz, 0, -p.dx);
  }

  /**
   * The leap at the falls, for the cinematic, p seconds (of the race) after
   * the car went off the lip: the stone comes off right behind it, lower and
   * slower, catches the foot of the falling water in front of the cave mouth
   * and drops into the lake. Then it's gone.
   */
  leap(p: number, dt: number) {
    const ev = this.ev, F = this.falls, r = this.ch.r;
    ev.land = 0; ev.impact = false; ev.splash = false; ev.crack = false; ev.dust = 0; ev.curtain = false;
    ev.smashes.length = 0;
    this.sheetUpdate(dt);
    if (!this.cine) {
      // Off the lip, timed so it meets the water just over the lake, in front of the mouth.
      const lip = this.place(this.ch.end, new THREE.Vector3());
      const reach = F.s - 1.2 - r - 1.5 - this.ch.end;
      const vy = 2, drop = Math.max(2, lip.y - (F.floor + r + 2.5));
      const T = (vy + Math.sqrt(vy * vy + 44 * drop)) / 22;
      this.cine = { t0: 0.14, v: reach / T, vy, hitT: 0.14 + T, done: false, sunk: false, p: lip, vel: new THREE.Vector3(F.dx * reach / T, vy, F.dz * reach / T) };
      this.fly = null;
      this.stone.visible = true;
    }
    const c = this.cine, prev = this.last.copy(this.pos);
    if (p < c.t0) {
      // The last few metres of road before the lip.
      this.place(this.ch.end - (c.t0 - p) * c.v, this.pos);
      this.pos.y += this.bob();
      ev.dust = 1;
    } else {
      const t = Math.min(p, c.hitT) - c.t0;
      this.pos.set(c.p.x + c.vel.x * t, c.p.y + c.vy * t - 11 * t * t, c.p.z + c.vel.z * t);
      if (p >= c.hitT) {
        // Into the falling water: it stops dead against the weight of it and drops.
        if (!c.done) { c.done = true; ev.curtain = true; }
        const u = p - c.hitT, vy0 = c.vy - 22 * (c.hitT - c.t0);
        this.pos.addScaledVector(this.tmp.set(c.vel.x, 0, c.vel.z), 0.06 * u * (1 - u));
        this.pos.y += vy0 * u - 14 * u * u;
        if (this.pos.y < F.floor + r * 0.4) {
          // Under it goes: a pillar of water, then only rings on the lake.
          if (!c.sunk) { c.sunk = true; ev.splash = true; ev.impact = true; }
          this.pos.y = Math.max(this.pos.y, F.floor - r * 1.2);
          if (this.pos.y <= F.floor - r * 1.1) { this.stone.visible = false; this.gone = true; }
        }
      }
    }
    this.roll(prev, this.pos);
    this.draw();
  }

  /** When (race seconds after the lip) the stone goes into the water, for the cinematic's timing. */
  get leapHit() { return this.cine ? this.cine.hitT : 1.2; }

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

  /**
   * The waterfall: water pouring over the top of the cliff and down over the
   * cave mouth into the lake. Two sheets a step apart (the body of the water
   * and the spray in front of it), streaks that speed up as they fall, white
   * where it pours over and where it lands.
   */
  private waterfall() {
    const F = this.falls;
    const top = F.top, bot = F.floor - 0.5;
    const sheet = (w: number, ahead: number, front: number) => {
      const g = new THREE.PlaneGeometry(w, top - bot, 1, 1);
      this.geos.push(g);
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide,
        uniforms: { t: { value: 0 }, front: { value: front }, h: { value: top - bot } },
        vertexShader: "varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
        fragmentShader: `
          varying vec2 vU; uniform float t, front, h;
          float hs(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5); }
          float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(hs(i), hs(i + vec2(1.0, 0.0)), f.x), mix(hs(i + vec2(0.0, 1.0)), hs(i + vec2(1.0, 1.0)), f.x), f.y); }
          void main(){
            // How far it has fallen (m): water speeds up as it drops, so the
            // streaks stretch and run faster lower down.
            float d = (1.0 - vU.y) * h;
            float fall = sqrt(d + 2.0) * 2.4;
            float x = vU.x * (front > 0.5 ? 18.0 : 30.0);
            vec2 p = vec2(x + n(vec2(x * 0.3, fall * 0.2)) * 1.5, fall - t * (front > 0.5 ? 4.6 : 3.4));
            float s = n(p * vec2(1.0, 0.35)) * 0.55 + n(p * vec2(2.7, 0.8) + 7.3) * 0.3 + n(p * vec2(6.1, 1.6) + 3.1) * 0.15;
            float streak = smoothstep(0.42, 0.8, s);
            // Ragged sides that sway as the water fans out.
            float wob = (n(vec2(fall * 0.5 - t * 0.6, 1.0)) - 0.5) * 0.08;
            float sideIn = min(vU.x + wob, 1.0 - vU.x + wob);
            float edge = smoothstep(0.0, front > 0.5 ? 0.22 : 0.1, sideIn);
            // White where it pours over the top and where it crashes into the lake.
            float lip = smoothstep(4.0, 0.0, d);
            float foot = smoothstep(h - 9.0, h, d);
            vec3 deep = vec3(0.30, 0.50, 0.52), white = vec3(0.93, 0.98, 1.0);
            vec3 col = mix(deep, white, clamp(streak * 0.85 + lip + foot * 0.8, 0.0, 1.0));
            float a = front > 0.5
              ? (0.06 + 0.4 * streak) * edge * (0.35 + 0.65 * foot) + foot * 0.25 * edge
              : (0.5 + 0.45 * streak) * edge + lip * 0.3;
            gl_FragColor = vec4(col, clamp(a, 0.0, 0.95));
          }`,
      });
      this.mats.push(mat);
      const m = new THREE.Mesh(g, mat);
      // In front of the cliff face, facing the road coming in.
      m.position.set(F.x - F.dx * ahead, (top + bot) / 2, F.z - F.dz * ahead);
      m.rotation.y = Math.atan2(-F.dx, -F.dz);
      m.renderOrder = 2;
      this.root.add(m);
      return mat;
    };
    this.sheets.push(sheet(26, 1.2, 0), sheet(30, 2.6, 1));
  }

  /**
   * The lake in the gorge under the leap: dark green water with ripples
   * running out from the falls and foam where they land.
   */
  private lake() {
    const F = this.falls, L = 52, W = 44;
    const g = new THREE.PlaneGeometry(W, L, 1, 1);
    g.rotateX(-Math.PI / 2);
    this.geos.push(g);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { t: { value: 0 }, fog: { value: new THREE.Color("#6f8f82") } },
      vertexShader: "varying vec2 vU; void main(){ vU = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
      fragmentShader: `
        varying vec2 vU; uniform float t;
        float hs(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5); }
        float n(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hs(i), hs(i + vec2(1.0, 0.0)), f.x), mix(hs(i + vec2(0.0, 1.0)), hs(i + vec2(1.0, 1.0)), f.x), f.y); }
        void main(){
          // vU.y: 1 at the foot of the falls, 0 at the far end.
          vec2 m = vec2((vU.x - 0.5) * ${W.toFixed(1)}, (1.0 - vU.y) * ${L.toFixed(1)});
          float d = length(m * vec2(0.8, 1.0));
          // Rings running out from where the water lands, broken up.
          float ring = sin(d * 1.3 - t * 4.0 + n(m * 0.15) * 3.0) * 0.5 + 0.5;
          float chop = n(m * 0.6 + vec2(t * 0.7, -t * 1.1)) * 0.6 + n(m * 1.7 - vec2(t * 1.3, t * 0.4)) * 0.4;
          float glint = smoothstep(0.78, 0.95, chop * 0.6 + ring * 0.4) * 0.6;
          float foam = smoothstep(16.0, 2.0, d + n(m * 0.4 + t) * 6.0);
          vec3 deep = vec3(0.07, 0.2, 0.19), shallow = vec3(0.2, 0.38, 0.33);
          vec3 col = mix(deep, shallow, chop * 0.6 + ring * 0.25);
          col = mix(col, vec3(0.78, 0.9, 0.88), glint);
          col = mix(col, vec3(0.92, 0.97, 0.98), foam * (0.55 + 0.45 * ring));
          // Soft edges where it meets the banks (they cover most of it anyway).
          float fade = smoothstep(0.0, 0.12, vU.x) * smoothstep(1.0, 0.88, vU.x) * smoothstep(0.0, 0.2, vU.y);
          gl_FragColor = vec4(col, 0.92 * fade);
        }`,
    });
    this.mats.push(mat);
    const m = new THREE.Mesh(g, mat);
    m.position.set(F.x - F.dx * (L / 2 - 1), F.floor, F.z - F.dz * (L / 2 - 1));
    m.rotation.y = Math.atan2(-F.dx, -F.dz);
    m.renderOrder = 1;
    this.root.add(m);
    this.lakeMat = mat;
  }

  private sheetUpdate(dt: number) {
    for (const m of this.sheets) m.uniforms.t.value += dt;
    if (this.lakeMat) this.lakeMat.uniforms.t.value += dt;
  }

  /** The road's main line at s (for the cutscene cameras). */
  at(s: number, out: THREE.Vector3) { return this.place(s, out).setY(out.y - this.ch.r * 0.95); }

  dispose() {
    this.root.removeFromParent();
    for (const m of this.mats) m.dispose();
    for (const g of this.geos) g.dispose();
  }
}
