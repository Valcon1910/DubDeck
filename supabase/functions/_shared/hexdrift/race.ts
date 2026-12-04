// Copied from web/src/hexdrift by scripts/hexdrift-share.mjs. Don't edit here.
// One race: the car, the clock, checkpoints and the finish. Runs at exactly
// 60 steps a second. Every step takes one input byte, so a whole run is just
// a list of bytes: replaying them gives the exact same drive (ghosts, and
// record checks on the server later).
import { clamp, datan2, dcos, dsin } from "./math.ts";
import { CELL, DIRV, groundAt, HALF_W, heightAlong, key, local, CURVE_IN, CURVE_OUT, LEVEL, THICK, WALL_H, WALL_T, yawOf, type Piece, type Spot, type Track } from "./track.ts";
import { waterAt, boulderS, loopAxes, loopLean, loopPoint, loopProbe, pipeAxes, pipeFloor, pipePoint, pipeProbe, pipeTop, roadSolids, type Loop, type Pipe } from "./road.ts";
import { hitParts, type Mat } from "./parts.ts";
import { NO_GROUND, terrainAt } from "./terrain.ts";
import { hitSolids } from "./props.ts";

/**
 * Bump whenever the handling or track physics change: runs from older
 * physics can't be replayed exactly, so their records and ghosts are dropped.
 * Version 9 added wall and roof rides; every leaderboard and all medal
 * points started fresh with it.
 */
export const PHYSICS_V = 9;

export const HZ = 60;
const DT = 1 / HZ;
export const COUNTDOWN = 3 * HZ;

// Handling (same for every car).
const ENGINE = 14;
const VMAX = 62;
const BOOST = 80;
const GRAVITY = 32;
// The car's body for collisions: one box for every car, from tyre edge to tyre
// edge (2.2 m) and bumper to bumper (4.8 m): about a sports car's size.
const CAR_HW = 1.1;
const CAR_HL = 2.4;
const CAR_H = 1.2; // the car's height, for hitting things above it
const STEP = 0.5; // curbs this high are driven over
const STEP_OFF = 1.6; // and road edges this high from the bank beside them
// Engine target on the ground beside the road: with the air drag the car tops out
// at 70% of its top speed on the road (about 38 vs 54 m/s).
const VMAX_OFF = 40.4;
const SINK = 50; // steps under water before it's back at the checkpoint (sinking)

// ── Inputs: one byte per step ───────────────────────────────────────────────
// bits 0-3 steering (0..14 → -7..7, + is right), 4 gas, 5 brake, 6 drift, 7 respawn
export interface Input { steer: number; gas: boolean; brake: boolean; drift: boolean; respawn: boolean }
export const NO_INPUT: Input = { steer: 0, gas: false, brake: false, drift: false, respawn: false };

export function pack(i: Input): number {
  const s = Math.round(clamp(i.steer, -1, 1) * 7) + 7;
  return s | (i.gas ? 16 : 0) | (i.brake ? 32 : 0) | (i.drift ? 64 : 0) | (i.respawn ? 128 : 0);
}

// ── The car ─────────────────────────────────────────────────────────────────
export interface Car {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number; yawRate: number;
  grounded: boolean;
  nx: number; ny: number; nz: number; // ground normal (for tilting the model)
  speed: number; // forward speed, units/s
  slip: number; // sideways speed (drift smoke)
  boosting: number; // steps left of boost glow
  offroad: boolean; // driving on the ground, not the road
  drift: number; // 0..1: how far into a drift (eases in fast, out slowly)
  // Read-outs for effects and sounds (never read back by the physics):
  hit: number; // speed lost into a wall or a solid this step
  land: number; // speed downwards when it landed this step
  /** Top speed on the ground it's driving on (off the road). */
  rough: number;
  /** Going round a loop (its index; -1 when not): ls is metres round it, ll metres across (+ right). */
  loop: number; ls: number; ll: number;
  /** On a pipe (its index; -1 when not): ls is metres along it, ll metres across (+ toward its wall),
   *  pa the heading against the road's way (+ to the left; a read-out). The car's forward is (tx, ty, tz). */
  pipe: number; pa: number;
  /** How hard the pipe's road presses on the car (m/s²): its grip there scales with it. */
  load: number;
  /** Which way the car points in a loop or a pipe (for drawing it). */
  tx: number; ty: number; tz: number;
  /** The material of the part it stands on ("" when not on a part). */
  part: Mat | "";
  /** Steps since it went into the water (0 when not): it sinks, then it's back at the checkpoint. */
  sink: number;
}

function place(car: Car, p: Spot) {
  car.x = p.x; car.z = p.z; car.y = p.y;
  car.vx = car.vy = car.vz = 0;
  car.yaw = p.yaw; car.yawRate = 0;
  car.rough = VMAX_OFF;
  car.grounded = true; car.nx = 0; car.ny = 1; car.nz = 0;
  car.speed = 0; car.slip = 0; car.boosting = 0; car.offroad = false; car.drift = 0; car.hit = 0; car.land = 0;
  car.loop = -1; car.pipe = -1; car.pa = 0; car.load = 0; car.ls = 0; car.ll = 0; car.tx = 0; car.ty = 0; car.tz = 0; car.part = ""; car.sink = 0;
}

/** crushed: caught by the boulder (a boulder chase): the run is over, it doesn't finish. */
export type Phase = "countdown" | "running" | "finished" | "crushed";

export interface Race {
  track: Track;
  car: Car;
  phase: Phase;
  tick: number; // steps since the start (countdown included)
  cps: Set<number>;
  respawnAt: Spot;
  inputs: number[]; // one byte per running step
  /** Checkpoint split times, in steps since GO. */
  splits: number[];
  finishTicks: number;
  /** Laps done, and how many make the race (circuits; 1 everywhere else). */
  lap: number;
  laps: number;
  /** A boulder chase still on: the main road sample the car is nearest (it only moves along). Null when there's none, or it's over. */
  chase: { i: number } | null;
}

export function newRace(track: Track): Race {
  const car = {} as Car;
  place(car, track.spawn);
  return { track, car, phase: "countdown", tick: 0, cps: new Set(track.passed ?? []), respawnAt: track.spawn, inputs: [], splits: [], finishTicks: 0, lap: 0, laps: 1,
    chase: track.road?.chase ? { i: 0 } : null };
}

/** Steps since GO (the race time). */
export const raceTicks = (r: Race) => Math.max(0, (r.phase === "finished" ? r.finishTicks : r.tick - COUNTDOWN));

/** Advances one step (1/60 s). */
export function step(r: Race, byte: number) {
  r.tick++;
  // The rope bridges sway with the race clock.
  if (r.track.road) r.track.road.t = r.tick * DT;
  if (r.phase === "countdown") {
    if (r.tick >= COUNTDOWN) r.phase = "running";
    return;
  }
  if (r.phase === "finished" || r.phase === "crushed") return;
  r.inputs.push(byte);
  const steer = ((byte & 15) - 7) / 7;
  const gas = (byte & 16) !== 0, brake = (byte & 32) !== 0, drift = (byte & 64) !== 0;
  const car = r.car;
  car.hit = 0; car.land = 0;

  if (byte & 128) { respawn(r); return; }
  if (r.chase && chaseStep(r)) return;
  if (car.sink > 0) { sinkStep(r); return; }
  if (car.loop >= 0) { loopStep(r, steer, gas, brake, drift); return; }
  if (car.pipe >= 0) { pipeStep(r, steer, gas, brake, drift); return; }

  const fx = dsin(car.yaw), fz = dcos(car.yaw);
  const grav = GRAVITY * r.track.grav;
  if (car.grounded) {
    const off = car.offroad;
    const g = off ? null : groundAt(r.track, car.x, car.y, car.z, 0.6);
    const ice = g?.ice === true || car.part === "ice";
    const nx = car.nx, ny = car.ny, nz = car.nz;
    // Forward and right along the road's surface.
    let tx = fx - nx * (fx * nx + fz * nz), ty = -ny * (fx * nx + fz * nz), tz = fz - nz * (fx * nx + fz * nz);
    const tl = Math.sqrt(tx * tx + ty * ty + tz * tz);
    tx /= tl; ty /= tl; tz /= tl;
    const rx = ty * nz - tz * ny, ry = tz * nx - tx * nz, rz = tx * ny - ty * nx;
    let vf = car.vx * tx + car.vy * ty + car.vz * tz;
    let vl = car.vx * rx + car.vy * ry + car.vz * rz;

    [vf, vl] = handle(car, vf, vl, steer, gas, brake, drift, off ? car.rough : VMAX, off, ice, g ? g.grip : 1, !!(g && g.boost));
    car.vx = tx * vf + rx * vl; car.vy = ty * vf + ry * vl; car.vz = tz * vf + rz * vl;
    // Gravity along the slope.
    car.vx -= grav * DT * (0 - nx * ny); car.vy -= grav * DT * (1 - ny * ny); car.vz -= grav * DT * (0 - nz * ny);

  } else {
    car.vy -= grav * DT;
    car.yawRate += (-steer * 1.6 - car.yawRate) * Math.min(1, 6 * DT);
    car.speed = car.vx * fx + car.vz * fz;
    car.slip = 0;
    if (car.boosting > 0) car.boosting--;
  }
  car.yaw += car.yawRate * DT;

  const px = car.x, py = car.y, pz = car.z;
  car.x += car.vx * DT; car.y += car.vy * DT; car.z += car.vz * DT;
  if (r.track.road?.pipes.length && pipeContact(r, px, py, pz)) return;
  if (r.track.road?.loops.length && loopContact(r, px, py, pz)) return;

  // Stay on the road, drive on the ground beside it, or fly.
  const g = groundAt(r.track, car.x, car.y, car.z, car.grounded ? 0.9 : Math.max(0.3, py - car.y + 0.3));
  const ter = terrainAt(r.track, car.x, car.z);
  if (g && (car.grounded ? car.y - g.h < 0.9 : car.y <= g.h + 0.05) && g.h >= ter.h - 0.01) {
    if (!car.grounded) {
      // Landing: keep the speed along the road, lose a little.
      car.land = -car.vy;
      car.vx *= 0.97; car.vz *= 0.97;
    }
    car.y = g.h;
    settle(car, g.nx, g.ny, g.nz);
    car.offroad = false;
    if (g.piece) reached(r, g.piece);
  } else if (ter.h > NO_GROUND && car.y <= ter.h + (car.grounded && car.offroad ? 0.9 : 0.05)) {
    const wl = r.track.road ? waterAt(r.track.road.land, car.x, car.z) : undefined;
    if (ter.ravine && !(wl !== undefined && ter.h < wl)) { respawn(r); return; }
    if (py < ter.h - 0.9) {
      // Ran into a steep bank: stop at it.
      car.x = px; car.z = pz;
      car.vx *= -0.2; car.vz *= -0.2;
      if (car.y < py) car.y = py;
    } else {
      if (!car.grounded) { car.land = -car.vy; car.vx *= 0.9; car.vz *= 0.9; }
      car.y = ter.h;
      const e = 0.6;
      const hx = terrainAt(r.track, car.x + e, car.z).h - terrainAt(r.track, car.x - e, car.z).h;
      const hz = terrainAt(r.track, car.x, car.z + e).h - terrainAt(r.track, car.x, car.z - e).h;
      const ax = -hx / (2 * e), az = -hz / (2 * e);
      const n = 1 / Math.sqrt(ax * ax + 1 + az * az);
      settle(car, ax * n, n, az * n);
      car.offroad = true;
      car.rough = VMAX_OFF;
    }
  } else {
    car.grounded = false;
    car.offroad = false;
    car.nx = 0; car.ny = 1; car.nz = 0;
  }
  // Into a loop: the car crosses the line where one stands on the road.
  if (r.track.road?.loops.length && car.grounded && !car.offroad) {
    const loops = r.track.road.loops;
    for (let i = 0; i < loops.length; i++) {
      const L = loops[i];
      const a0 = (px - L.x) * L.fx + (pz - L.z) * L.fz, a1 = (car.x - L.x) * L.fx + (car.z - L.z) * L.fz;
      const lat = (car.x - L.x) * L.rx + (car.z - L.z) * L.rz;
      if (a0 < 0 && a1 >= 0 && lat > -L.hw && lat < L.hw && car.y - L.y < 2 && L.y - car.y < 2) {
        car.loop = i; car.load = GRAVITY * r.track.grav;
        car.tx = dsin(car.yaw); car.ty = 0; car.tz = dcos(car.yaw);
        // The loop leans sideways a little: the road's straight ahead is its straight ahead.
        turn(car, -loopLean(L));
        stickLoop(car, L, a1 / L.r, lat);
        return;
      }
    }
  }
  if (r.track.road) {
    const road = r.track.road;
    const w = alongCar(car, px, pz, (qx, qz) => roadSolids(road, car, qx, qz, CAR_HW, CAR_H, CAR_HL));
    if (w > car.hit) car.hit = w;
    gates(r, px, pz);
    if (r.phase !== "running") return;
  } else alongCar(car, px, pz, (qx, qz) => { solids(r, qx, qz); return 0; });
  const hard = hitSolids(r.track, car, CAR_HW, CAR_H, CAR_HL - CAR_HW);
  if (hard > car.hit) car.hit = hard;
  if (r.track.parts) {
    const h = hitParts(r.track.parts, car, car.part !== "");
    if (h.touch === "kill") { respawn(r); return; }
    car.part = h.ground;
    if (h.ground) {
      car.grounded = true; car.offroad = false;
      car.nx = h.nx; car.ny = h.ny; car.nz = h.nz;
    }
    if (h.land > car.land) car.land = h.land;
    if (h.hit > car.hit) car.hit = h.hit;
    if (h.touch === "boost" || h.ground === "boost") {
      const bx = dsin(car.yaw), bz = dcos(car.yaw);
      if (car.vx * bx + car.vz * bz < VMAX * 1.45) { car.vx += bx * BOOST * DT; car.vz += bz * BOOST * DT; }
      car.boosting = 40;
    }
  }
  if (car.y < r.track.minY - 30) respawn(r);
  // Into the sea: the water doesn't hold the car up.
  const sea = r.track.road ? waterAt(r.track.road.land, car.x, car.z) : undefined;
  if (sea !== undefined && car.y < sea - 0.5 && car.loop < 0 && car.pipe < 0 && !groundAt(r.track, car.x, car.y, car.z, 0.3)) {
    car.sink = 1; car.grounded = false; car.offroad = false;
    car.land = Math.max(car.land, -car.vy);
  }
}

/** Sinking: the water slows it right down, it settles to the bottom, then it's back at the checkpoint. */
function sinkStep(r: Race) {
  const car = r.car;
  car.sink++;
  const k = 1 - Math.min(1, 3.5 * DT);
  car.vx *= k; car.vz *= k; car.vy = car.vy * k - GRAVITY * r.track.grav * 0.12 * DT;
  car.x += car.vx * DT; car.y += car.vy * DT; car.z += car.vz * DT;
  const t = terrainAt(r.track, car.x, car.z).h;
  if (car.y < t) { car.y = t; car.vy = 0; }
  car.speed = car.vx * dsin(car.yaw) + car.vz * dcos(car.yaw);
  car.yawRate *= k; car.yaw += car.yawRate * DT;
  if (car.boosting > 0) car.boosting--;
  if (car.sink > SINK) respawn(r);
}

/**
 * The car's handling on whatever it drives on: engine, brakes, drag, drift,
 * boost pads, grip and steering. Takes and returns the speed along the car
 * and across it (right); sets the turn rate, speed and slip.
 */
function handle(car: Car, vf: number, vl: number, steer: number, gas: boolean, brake: boolean, drift: boolean, top: number, off: boolean, ice: boolean, gripK: number, boost: boolean): [number, number] {
    if (gas) vf += ENGINE * (1 - vf / top) * DT * (vf < 0 ? 2.5 : 1);
    if (brake) {
      if (vf > 0.5) vf -= 58 * DT;
      else vf = Math.max(vf - 20 * DT, -16);
    }
    if (!gas && !brake) vf -= vf * 0.35 * DT;
    vf -= vf * (vf < 0 ? -vf : vf) * 0.0006 * DT;
    // The drift eases in quickly and out gently, so letting go slides the car
    // back into grip instead of snapping it straight.
    car.drift += ((drift ? 1 : 0) - car.drift) * Math.min(1, (drift ? 9 : 2.6) * DT);
    const dr = car.drift;
    vf -= vf * 0.12 * dr * DT;
    if (boost) { vf = Math.min(vf + BOOST * DT, VMAX * 1.45); car.boosting = 40; }
    if (car.boosting > 0) car.boosting--;

    const grip = (10 - 8.5 * dr) * (ice ? 0.2 : 1) * (off ? 0.5 : 1) * gripK;
    vl -= vl * Math.min(1, grip * DT);
    const sp = vf < 0 ? -vf : vf;
    let target = -steer * 2.0 * Math.min(1, sp / 6) / (1 + sp / 50) * (vf < 0 ? -1 : 1);
    target *= 1 + 0.45 * dr;
    car.yawRate += (target - car.yawRate) * Math.min(1, (ice ? 2.5 : 5) * DT);
    car.speed = vf; car.slip = vl;
  return [vf, vl];
}

const TAU = 6.283185307179586;

// ── Loops ───────────────────────────────────────────────────────────────────
// A loop is driven like the wall rides: the same engine, grip and steering,
// real gravity and the car's downforce. The loop has to push the car in to
// hold it, and that push is its grip: too slow over the top and it lets go
// and falls. Off its sides there's nothing. It's solid from behind too.

/** Turns the car's heading and velocity about its normal (radians, + to the left). */
function turn(car: Car, a: number) {
  const c = dcos(a), s = dsin(a), nx = car.nx, ny = car.ny, nz = car.nz;
  const rot = (x: number, y: number, z: number) => [x * c + (ny * z - nz * y) * s, y * c + (nz * x - nx * z) * s, z * c + (nx * y - ny * x) * s];
  [car.tx, car.ty, car.tz] = rot(car.tx, car.ty, car.tz);
  [car.vx, car.vy, car.vz] = rot(car.vx, car.vy, car.vz);
}

/** Puts the car on loop L at (th, l): on its surface, moving along it, facing the way it was. */
function stickLoop(car: Car, L: Loop, th: number, l: number) {
  const [x, y, z] = loopPoint(L, th, l);
  stickTo(car, loopAxes(L, th), x, y, z);
  car.ls = th * L.r; car.ll = l;
}

function loopStep(r: Race, steer: number, gas: boolean, brake: boolean, drift: boolean) {
  const car = r.car, L = r.track.road!.loops[car.loop];
  const g = GRAVITY * r.track.grav;
  const nx = car.nx, ny = car.ny, nz = car.nz;
  let [x, y, z, vx, vy, vz] = surfaceMove(r, steer, gas, brake, drift);
  const px = car.x, pz = car.z;
  car.vx = vx; car.vy = vy; car.vz = vz;
  let [th, l] = loopProbe(L, x, y, z, car.ls / L.r);
  // Its ends lie flat on the road: rolling out (either way) is back on it.
  const A = loopAxes(L, th < 0 ? 0 : th > TAU ? TAU : th);
  const va = vx * A[3] + vy * A[4] + vz * A[5];
  if (th >= TAU || th < 0 || (th > TAU - 0.2 && va > 0) || (th < 0.2 && va < 0)) {
    car.x = x; car.y = L.y; car.z = z; car.vy = 0;
    car.nx = 0; car.ny = 1; car.nz = 0;
    turn(car, loopLean(L));
    unstick(car, true);
    gates(r, px, pz);
    return;
  }
  // What it takes to hold the car to the curve (v²/r), against gravity's pull
  // off it and the downforce pressing it on: the loop pushes back with the
  // rest. Nothing pulls: when that push would go below nothing, it lets go.
  const v2 = vx * vx + vy * vy + vz * vz;
  const press = va * va / L.r + g * A[1] + g * v2 / (HOLD * HOLD);
  if (press < 0) {
    // Too slow over the top: it falls, nose the way it's going.
    car.x = x; car.y = y; car.z = z;
    if (vx * vx + vz * vz > 4) { car.tx = vx; car.ty = 0; car.tz = vz; }
    unstick(car, false);
    return;
  }
  car.load = press;
  // The rails along its edges hold the car in.
  const lim = L.hw - CAR_HW;
  if (l > lim || l < -lim) {
    const sd = l > 0 ? 1 : -1, out = vx * A[6] + vy * A[7] + vz * A[8];
    l = sd * lim;
    if (out * sd > 0) {
      car.hit = Math.max(car.hit, out * sd);
      vx -= A[6] * out * 1.2; vy -= A[7] * out * 1.2; vz -= A[8] * out * 1.2;
      car.vx = vx * 0.97; car.vy = vy * 0.97; car.vz = vz * 0.97;
      vx = car.vx; vy = car.vy; vz = car.vz;
    }
  }
  const on = vx * nx + vy * ny + vz * nz;
  const sx = vx - nx * on, sy = vy - ny * on, sz = vz - nz * on;
  stickLoop(car, L, th, l);
  rescale(car, sx * sx + sy * sy + sz * sz);
}

/**
 * Off a loop: lands on its inside from the air, and stops at its outside.
 * True when the car is now on it.
 */
function loopContact(r: Race, px: number, py: number, pz: number): boolean {
  const car = r.car, loops = r.track.road!.loops;
  for (let i = 0; i < loops.length; i++) {
    const L = loops[i];
    const h = car.y - L.y;
    if (h < 1 || h > 2 * L.r + 3) continue;
    const ex = car.x - L.x, ez = car.z - L.z;
    const a = ex * L.fx + ez * L.fz, s = ex * L.rx + ez * L.rz;
    if (a < -L.r - 3 || a > L.r + 3 || s < -L.hw - 3 || s > L.off + L.hw + 3) continue;
    const [th, l, d] = loopProbe(L, car.x, car.y, car.z, TAU / 2);
    if (l > L.hw || l < -L.hw) continue;
    const d0 = loopProbe(L, px, py, pz, th)[2];
    if (d0 >= 0 && d < 0 && d0 < 4) {
      // Came down onto its inside: it carries on the way it's moving.
      car.loop = i; car.load = GRAVITY * r.track.grav;
      if (car.vx * car.vx + car.vy * car.vy + car.vz * car.vz > 4) { car.tx = car.vx; car.ty = car.vy; car.tz = car.vz; }
      else if (car.tx * car.tx + car.ty * car.ty + car.tz * car.tz < 0.5) { car.tx = dsin(car.yaw); car.ty = 0; car.tz = dcos(car.yaw); }
      stickLoop(car, L, th, l);
      return true;
    }
    if (d0 < 0 && d >= 0 && d0 > -4) {
      // Its outside is solid.
      const A = loopAxes(L, th);
      car.x = px; car.y = py; car.z = pz;
      const into = -(car.vx * A[0] + car.vy * A[1] + car.vz * A[2]);
      if (into > 0) { car.hit = Math.max(car.hit, into); car.vx += A[0] * into; car.vy += A[1] * into; car.vz += A[2] * into; }
    }
  }
  return false;
}

// ── Wall rides ──────────────────────────────────────────────────────────────
// A wall curves up beside the road, and over a gap in the road it's the only
// way across. The car drives on it like anywhere else: the same engine,
// brakes and steering, real gravity, and downforce that grows with speed.
// Nothing scripted holds it on: grip comes from how hard it's pressed onto
// the wall, so fast it rides high (or hangs from a roof), and slower gravity
// slides it down. Off the lip, or down off the wall over the gap, it falls.
// The wall is solid: you can land on it and can't pass through it.
const HOLD = 30; // m/s: at this speed the downforce matches gravity (enough to hang from a roof)

/** Puts the car on wall ride P at (u, s): on its surface, moving along it, facing the way it was (laid onto the surface). */
function stick(car: Car, P: Pipe, u: number, s: number) {
  const [x, y, z] = pipePoint(P, u, s);
  stickTo(car, pipeAxes(P, u, s), x, y, z);
  car.ls = u; car.ll = s;
}

/** Lays the car onto a surface at (x, y, z) with axes A [normal, way along, across]. */
function stickTo(car: Car, A: number[], x: number, y: number, z: number) {
  car.x = x; car.y = y; car.z = z;
  const vn = car.vx * A[0] + car.vy * A[1] + car.vz * A[2];
  if (vn < 0) car.land = Math.max(car.land, -vn);
  car.vx -= A[0] * vn; car.vy -= A[1] * vn; car.vz -= A[2] * vn;
  const hn = car.tx * A[0] + car.ty * A[1] + car.tz * A[2];
  let hx = car.tx - A[0] * hn, hy = car.ty - A[1] * hn, hz = car.tz - A[2] * hn;
  let hl = Math.sqrt(hx * hx + hy * hy + hz * hz);
  if (hl < 0.2) { hx = car.vx; hy = car.vy; hz = car.vz; hl = Math.sqrt(hx * hx + hy * hy + hz * hz); }
  if (hl < 1e-6) { hx = A[3]; hy = A[4]; hz = A[5]; hl = 1; }
  car.tx = hx / hl; car.ty = hy / hl; car.tz = hz / hl;
  // The heading against the road's way, + to the left (left of the way is normal × way).
  const lx = A[1] * A[5] - A[2] * A[4], ly = A[2] * A[3] - A[0] * A[5], lz = A[0] * A[4] - A[1] * A[3];
  car.pa = datan2(car.tx * lx + car.ty * ly + car.tz * lz, car.tx * A[3] + car.ty * A[4] + car.tz * A[5]);
  car.nx = A[0]; car.ny = A[1]; car.nz = A[2];
  if (car.tx * car.tx + car.tz * car.tz > 0.04) car.yaw = datan2(car.tx, car.tz);
  car.grounded = true; car.offroad = false; car.part = "";
}

/** Leaves the wall or the loop: flying, or back on the road. */
function unstick(car: Car, grounded: boolean) {
  car.pipe = -1; car.loop = -1; car.grounded = grounded;
  if (car.tx * car.tx + car.tz * car.tz > 0.04) car.yaw = datan2(car.tx, car.tz);
  else if (car.vx * car.vx + car.vz * car.vz > 1) car.yaw = datan2(car.vx, car.vz);
  car.tx = car.ty = car.tz = 0;
  car.nx = 0; car.ny = 1; car.nz = 0;
}

/**
 * Driving on a curved surface (a wall ride or a loop): the handling, gravity
 * and downforce, and the turn about its normal. Where the car would go
 * [x, y, z] and its velocity [vx, vy, vz].
 */
function surfaceMove(r: Race, steer: number, gas: boolean, brake: boolean, drift: boolean): number[] {
  const car = r.car;
  const g = GRAVITY * r.track.grav;
  const nx = car.nx, ny = car.ny, nz = car.nz;
  // The car's forward and right on the surface; its speed along and across them.
  const hx = car.tx, hy = car.ty, hz = car.tz;
  const rx = hy * nz - hz * ny, ry = hz * nx - hx * nz, rz = hx * ny - hy * nx;
  let vf = car.vx * hx + car.vy * hy + car.vz * hz;
  let vl = car.vx * rx + car.vy * ry + car.vz * rz;
  // Grip comes from how hard the wall presses: fast it's full, slow it fades
  // and the car slides down.
  const press = car.load / g;
  [vf, vl] = handle(car, vf, vl, steer, gas, brake, drift, VMAX, false, false, press > 1 ? 1 : press < 0.05 ? 0.05 : press, false);
  let vx = hx * vf + rx * vl, vy = hy * vf + ry * vl, vz = hz * vf + rz * vl;
  // Gravity, and the downforce pressing it onto the wall.
  const df = g * (vf * vf + vl * vl) / (HOLD * HOLD) * DT;
  vx -= nx * df; vy -= g * DT + ny * df; vz -= nz * df;
  // Turn about the surface's normal.
  const a = car.yawRate * DT, c = dcos(a), sn = dsin(a);
  const lx = ny * hz - nz * hy, ly = nz * hx - nx * hz, lz = nx * hy - ny * hx;
  car.tx = hx * c + lx * sn; car.ty = hy * c + ly * sn; car.tz = hz * c + lz * sn;
  return [car.x + vx * DT, car.y + vy * DT, car.z + vz * DT, vx, vy, vz];
}

/** How hard the surface pushes back (what it takes to keep the car on it). */
function keepOn(car: Car, vx: number, vy: number, vz: number, A: number[]) {
  const vn = vx * A[0] + vy * A[1] + vz * A[2];
  car.load += ((vn < 0 ? -vn / DT : 0) - car.load) * 0.3;
}

/** Following the surface's curve turns the car's way without slowing it: back to speed² s0. */
function rescale(car: Car, s0: number) {
  const s1 = car.vx * car.vx + car.vy * car.vy + car.vz * car.vz;
  if (s1 > 1e-12) { const k = Math.sqrt(s0 / s1); car.vx *= k; car.vy *= k; car.vz *= k; }
}

function pipeStep(r: Race, steer: number, gas: boolean, brake: boolean, drift: boolean) {
  const car = r.car, P = r.track.road!.pipes[car.pipe];
  const nx = car.nx, ny = car.ny, nz = car.nz;
  const [x, y, z, vx, vy, vz] = surfaceMove(r, steer, gas, brake, drift);
  // Then find the wall again.
  const px = car.x, pz = car.z;
  car.vx = vx; car.vy = vy; car.vz = vz;
  let [u, s, d] = pipeProbe(P, x, y, z, car.ll);
  // Round a ring and back to its foot: on round again (or off onto the road).
  if (s >= TAU * P.R) s -= TAU * P.R;
  if (s < 0 || u < 0 || u > P.len) {
    // Down off the wall: onto the road, or over the gap into the drop.
    car.x = x; car.y = y; car.z = z;
    const road = (u < 0 || u > P.len || pipeFloor(P, u)) && y - P.y < 0.6;
    if (road) { car.y = P.y; car.vy = 0; }
    unstick(car, road);
    gates(r, px, pz);
    return;
  }
  if (s > P.R * pipeTop(P, u) || d > 1e-4) {
    // Off the lip, or the wall fell away faster than gravity could follow.
    car.x = x; car.y = y; car.z = z;
    unstick(car, false);
    return;
  }
  keepOn(car, vx, vy, vz, pipeAxes(P, u, s));
  // Following the wall's curve turns the car's way without slowing it.
  const on = vx * nx + vy * ny + vz * nz;
  const sx = vx - nx * on, sy = vy - ny * on, sz = vz - nz * on;
  stick(car, P, u, s);
  rescale(car, sx * sx + sy * sy + sz * sz);
}

/**
 * Off the wall: drives up onto it from the road, lands on it from the air,
 * and stops at its back. True when the car is now on it.
 */
function pipeContact(r: Race, px: number, py: number, pz: number): boolean {
  const car = r.car, pipes = r.track.road!.pipes;
  for (let i = 0; i < pipes.length; i++) {
    const P = pipes[i];
    const [u, s, d] = pipeProbe(P, car.x, car.y, car.z);
    if (u < 0 || u > P.len || s < 0) continue;
    const top = P.R * pipeTop(P, u);
    if (s > top) continue;
    const on = () => {
      car.pipe = i; car.load = GRAVITY * r.track.grav;
      if (car.tx * car.tx + car.ty * car.ty + car.tz * car.tz < 0.5) { car.tx = dsin(car.yaw); car.ty = 0; car.tz = dcos(car.yaw); }
      stick(car, P, u, s);
      return true;
    };
    // Off the road's edge onto the foot of the wall.
    if (car.grounded && top > 1.5 && s < 2 && d < 0.9 && d > -1.5) return on();
    const d0 = pipeProbe(P, px, py, pz)[2];
    // Came down onto it.
    if (d0 >= 0 && d < 0 && d0 < 4) return on();
    if (d0 < 0 && d >= 0 && d0 > -4) {
      // Its back is solid.
      const A = pipeAxes(P, u, s);
      car.x = px; car.y = py; car.z = pz;
      const into = car.vx * A[0] + car.vy * A[1] + car.vz * A[2];
      if (into > 0) { car.hit = Math.max(car.hit, into); car.vx -= A[0] * into; car.vy -= A[1] * into; car.vz -= A[2] * into; }
    }
  }
  return false;
}

/** Stands the car on a surface with this normal. */
function settle(car: Car, nx: number, ny: number, nz: number) {
  const into = car.vx * nx + car.vy * ny + car.vz * nz;
  if (into < 0 || car.grounded) { car.vx -= nx * into; car.vy -= ny * into; car.vz -= nz * into; }
  car.grounded = true;
  car.nx = nx; car.ny = ny; car.nz = nz;
}

/**
 * Roads are solid: the slab's sides and underside, its end where the road
 * stops, and the walls all push the car out, on the road or in the air.
 */
/** The car is long, not round: off the road, the road's sides and ends are
 *  checked at its middle, nose and tail, so neither end slides into the road's body. */
const NOSE = 1.5;
function alongCar(car: Car, px: number, pz: number, hit: (qx: number, qz: number) => number): number {
  const fx = dsin(car.yaw) * NOSE, fz = dcos(car.yaw) * NOSE;
  let most = hit(px, pz);
  // Only off the road: on it, the ends would catch on the next piece's slope.
  if (!car.offroad) return most;
  for (const s of [1, -1]) {
    const ox = fx * s, oz = fz * s;
    car.x += ox; car.z += oz;
    const h = hit(px + ox, pz + oz);
    car.x -= ox; car.z -= oz;
    if (h > most) most = h;
  }
  return most;
}

function solids(r: Race, px: number, pz: number) {
  const car = r.car;
  const cx = Math.round(car.x / CELL), cz = Math.round(car.z / CELL);
  for (let ox = -1; ox <= 1; ox++) {
    for (let oz = -1; oz <= 1; oz++) {
      const list = r.track.cells.get(key(cx + ox, cz + oz));
      if (list) for (const p of list) hitPiece(car, p, px, pz);
    }
  }
}

/** How far the car's box reaches along a direction (dx, dz) on the ground. */
function reachAlong(car: Car, dx: number, dz: number) {
  const fx = dsin(car.yaw), fz = dcos(car.yaw);
  const a = fx * dx + fz * dz, b = fx * dz - fz * dx;
  return CAR_HL * (a < 0 ? -a : a) + CAR_HW * (b < 0 ? -b : b);
}

function hitPiece(car: Car, p: Piece, px: number, pz: number) {
  const { u, w } = local(p, car.x, car.z);
  const curve = p.t === "curveL" || p.t === "curveR";
  if (curve) {
    if (u < -CELL / 2 || u > CELL / 2 || w < -CELL / 2 || w > CELL / 2) return;
  }
  const [fx, fz] = DIRV[p.d];
  const [rx, rz] = DIRV[(p.d + 1) % 4];
  if (!curve) {
    const ahead = reachAlong(car, fx, fz);
    if (w < -CELL / 2 - (p.endIn ? ahead : 0) || w > CELL / 2 + (p.endOut ? ahead : 0)) return;
  }
  // c runs across the road (or out from a curve's centre); [a, b] is the road.
  let c: number, pc: number, a: number, b: number, dx: number, dz: number;
  if (curve) {
    const cu = p.t === "curveR" ? CELL / 2 : -CELL / 2;
    const du = u - cu, dw = w + CELL / 2;
    c = Math.sqrt(du * du + dw * dw) || 1e-6;
    dx = (rx * du + fx * dw) / c; dz = (rz * du + fz * dw) / c;
    const q = local(p, px, pz);
    const qu = q.u - cu, qw = q.w + CELL / 2;
    pc = Math.sqrt(qu * qu + qw * qw);
    a = CURVE_IN; b = CURVE_OUT;
  } else {
    c = u; pc = local(p, px, pz).u; a = -HALF_W; b = HALF_W; dx = rx; dz = rz;
  }
  const h = heightAlong(p, w);
  const wt = p.wall ? WALL_T : 0;
  // The box, turned as the car is: how far it reaches across and along this piece.
  const cr = reachAlong(car, dx, dz), cl = reachAlong(car, fx, fz);
  push(car, p, c, w, h - THICK, h, a - wt, b + wt, false, dx, dz, fx, fz, curve, pc, cr, cl);
  if (p.wall) {
    push(car, p, c, w, h, h + WALL_H, a - WALL_T, a, true, dx, dz, fx, fz, curve, pc, cr, cl);
    push(car, p, c, w, h, h + WALL_H, b, b + WALL_T, true, dx, dz, fx, fz, curve, pc, cr, cl);
  }
}

/** Pushes the car out of one solid block (lo..hi across, y0..y1 up) the shortest way. */
function push(car: Car, p: Piece, c: number, w: number, y0: number, y1: number, lo: number, hi: number,
  wall: boolean, dx: number, dz: number, fx: number, fz: number, curve: boolean, pc: number, cr: number, cl: number) {
  const eps = 1e-4;
  if (c + cr <= lo || c - cr >= hi || car.y + CAR_H <= y0 + eps || car.y >= y1 - eps) return;
  // From the bank beside the road the car can drive back up onto it.
  if (!wall && car.offroad && y1 - car.y <= STEP_OFF) return;
  let best = Infinity, kind = 0;
  const take = (pen: number, k: number) => { if (pen < best) { best = pen; kind = k; } };
  if (wall) {
    // Walls are thin: push back to the side the car came from.
    if (pc < (lo + hi) / 2) take(c + cr - lo, 1); else take(hi - (c - cr), 2);
  } else {
    take(c + cr - lo, 1);
    take(hi - (c - cr), 2);
    take(car.y + CAR_H - y0, 3);
    if (y1 - car.y <= STEP) take(y1 - car.y, 4);
    if (!curve) {
      take(p.endIn ? w + cl + CELL / 2 : Infinity, 5);
      take(p.endOut ? CELL / 2 - (w - cl) : Infinity, 6);
    }
  }
  if (best === Infinity) return;
  let nx = 0, nz = 0;
  if (kind === 1) { nx = -dx; nz = -dz; }
  else if (kind === 2) { nx = dx; nz = dz; }
  else if (kind === 5) { nx = -fx; nz = -fz; }
  else if (kind === 6) { nx = fx; nz = fz; }
  if (kind === 3) { car.y -= best; if (car.vy > 0) car.vy = 0; return; }
  if (kind === 4) { car.y += best; if (car.vy < 0) car.vy = 0; return; }
  car.x += nx * best; car.z += nz * best;
  const vin = car.vx * nx + car.vz * nz;
  if (vin < 0) {
    car.vx -= nx * vin * 1.3; car.vz -= nz * vin * 1.3; car.vx *= 0.96; car.vz *= 0.96;
    if (-vin > car.hit) car.hit = -vin;
  }
}

function reached(r: Race, p: Piece) {
  if (p.t === "checkpoint" && p.cp !== undefined && !r.cps.has(p.cp)) {
    r.cps.add(p.cp);
    r.respawnAt = { x: p.x * CELL, y: p.y * LEVEL, z: p.z * CELL, yaw: yawOf(p.d) };
    r.splits.push(raceTicks(r));
  }
  if (p.t === "finish" && r.cps.size === r.track.checkpoints) {
    r.phase = "finished";
    r.finishTicks = r.tick - COUNTDOWN;
  }
}

/** Road maps: checkpoints and the finish are lines across the road, crossed going forwards. */
function gates(r: Race, px: number, pz: number) {
  const road = r.track.road!, car = r.car;
  const cross = (g: { x: number; y: number; z: number; fx: number; fz: number; hw: number }) => {
    const a0 = (px - g.x) * g.fx + (pz - g.z) * g.fz, a1 = (car.x - g.x) * g.fx + (car.z - g.z) * g.fz;
    if (!(a0 < 0 && a1 >= 0)) return false;
    const lat = -(car.x - g.x) * g.fz + (car.z - g.z) * g.fx;
    const dy = car.y - g.y;
    return lat < g.hw + 3 && lat > -g.hw - 3 && dy < 14 && dy > -6;
  };
  for (const g of road.gates) {
    if (r.cps.has(g.cp) || !cross(g)) continue;
    r.cps.add(g.cp);
    r.respawnAt = { x: g.x, y: g.y, z: g.z, yaw: g.yaw };
    r.splits.push(raceTicks(r));
  }
  if (r.cps.size === r.track.checkpoints && cross(road.finish)) {
    // A lap done (sprints have one): the checkpoints count again on the next.
    r.lap++;
    if (r.lap < r.laps) { r.cps = new Set(); return; }
    r.phase = "finished";
    r.finishTicks = r.tick - COUNTDOWN;
  }
}

function respawn(r: Race) {
  // In a boulder chase there's nowhere to go back to.
  if (r.chase) { r.phase = "crushed"; return; }
  place(r.car, r.respawnAt);
}

/**
 * The boulder chase, before the car moves this step: true if it's crushed.
 * The car's place along the main road is its nearest sample, looked for a
 * little either side of the last (it's always on the main road meanwhile).
 */
function chaseStep(r: Race): boolean {
  const road = r.track.road!, ch = road.chase!, main = road.strands[0].pts, car = r.car, st = r.chase!;
  let best = Infinity, bi = st.i;
  const lo = st.i - 8 < 0 ? 0 : st.i - 8, hi = st.i + 16 > main.length - 1 ? main.length - 1 : st.i + 16;
  for (let i = lo; i <= hi; i++) {
    const dx = main[i].x - car.x, dz = main[i].z - car.z, d = dx * dx + dz * dz;
    if (d < best) { best = d; bi = i; }
  }
  st.i = bi;
  const p = main[bi];
  const prog = p.s + (car.x - p.x) * p.dx + (car.z - p.z) * p.dz;
  if (prog >= ch.end) { r.chase = null; return false; }
  const b = boulderS(ch, r.tick - COUNTDOWN);
  // Caught (its front has reached the car), or down a pit.
  if (prog < b + ch.r * 0.8 || car.y < p.y - 7) { r.phase = "crushed"; return true; }
  return false;
}

/** "1:02.350" from steps. */
export function formatTime(ticks: number) {
  const ms = Math.round((ticks * 1000) / HZ);
  const m = Math.floor(ms / 60000), s = Math.floor((ms % 60000) / 1000), t = ms % 1000;
  return `${m}:${String(s).padStart(2, "0")}.${String(t).padStart(3, "0")}`;
}
