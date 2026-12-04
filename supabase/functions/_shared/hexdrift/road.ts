// Copied from web/src/hexdrift by scripts/hexdrift-share.mjs. Don't edit here.
// Road maps: smooth roads of any width instead of grid tiles. Banked bends,
// wide boulevards and narrow lanes, shortcuts that leave the road and join
// it again, jumps over gaps, tunnels through mountains, and roads that are
// the ground itself (a dirt trail across the dunes).
//
// A road is described like the tile maps, as a short route driven from the
// start ("S120 R90/60 H12 U6 S80 ..."), and becomes a chain of short straight
// segments. The physics asks the segments near the car: where is the road,
// how high, which way does it tilt. The ground around is a height function
// that blends from the land of the map to the road's edges.
//
// Like the rest of the simulation this only uses + - * / sqrt (and
// Math.floor / Math.imul), so every device and the record checker agree.
import type { PartDef } from "./parts.ts";
import { datan2, dcos, dsin, hash, noise, smooth } from "./math.ts";

/** Spacing of the road's samples (and the length of its segments). */
export const SEG = 2.5;
const RB = 16; // bucket size of the road index
export const TB = 32; // bucket size of the ground index
export const bkey = (i: number, j: number) => (i + 8192) * 16384 + (j + 8192);
const NONE = -1e9;
const DEG = 3.141592653589793 / 180;

export type Surf = "asphalt" | "dirt" | "ice" | "metal" | "sand" | "moss" | "wood";
/** Moss is a little less slippery than ice; wooden planks hold almost like dirt. */
const GRIP: Record<Surf, number> = { asphalt: 1, dirt: 0.72, ice: 0.2, metal: 1, sand: 0.6, moss: 0.3, wood: 0.8 };

/** What the ground beside the road is made of (decides how fast you go on it). */
export const MAT = { grass: 0, sand: 1, rock: 2, snow: 3, dirt: 4, water: 5, pave: 6 } as const;
export const ROUGH = [28, 22, 26, 22, 34, 14, 42];

export interface LandDef {
  /** coast: beach and sea; alpine: mountains; dunes; isles: islands in the sky; void: nothing (space); plain: rolling ground. */
  kind: "coast" | "alpine" | "dunes" | "isles" | "void" | "plain";
  seed: number;
  /** Ground level, hill height and feature size (m). */
  base: number; amp: number; scale: number;
  /** Water below this height (deep water sends you back). */
  sea?: number;
  /** Coast: the sea lies where x*a + z*b > c (a, b a unit vector). */
  shore?: [number, number, number];
  /** How far beside the road the ground blends into the land. */
  fall: number;
  /** How far the road sits above the ground right beside it. */
  shoulder: number;
  /** Alpine: snow above this height. */
  snow?: number;
  /** What the ground right beside the road is (pavement in towns). */
  verge?: number;
  /** Main ground material (plain/dunes). */
  mat?: number;
  /** Made in the studio: the ground raised or lowered and painted, on a grid of SCULPT m. */
  sculpt?: Sculpt;
  /** Mountains added to the land: x, z, height (m), radius (m). */
  peaks?: [number, number, number, number][];
  /** Lakes: x, z, radius (m) and water level. The ground dips into a bowl under them; deep water sends you back. */
  lakes?: [number, number, number, number][];
}

/** The lakes' shores blend back into the land over this far. */
const SHORE = 15;

/** The water level at (x, z): the sea, a lake, or none. */
export function waterAt(L: LandDef, x: number, z: number): number | undefined {
  if (L.sea !== undefined) return L.sea;
  if (L.lakes) for (const [lx, lz, r, lv] of L.lakes) {
    const dx = x - lx, dz = z - lz;
    if (dx * dx + dz * dz < (r + SHORE) * (r + SHORE)) return lv;
  }
  return undefined;
}

/** Terrain edits: [i, j, metres up] at grid points (i·SCULPT, j·SCULPT), and [i, j, material] painted there. */
export interface Sculpt { h?: [number, number, number][]; m?: [number, number, number][] }
export const SCULPT = 8;
const skey = (i: number, j: number) => (i + 32768) * 65536 + (j + 32768);
const sculpts = new WeakMap<Sculpt, { h: Map<number, number>; m: Map<number, number> }>();
function sculptOf(S: Sculpt) {
  let c = sculpts.get(S);
  if (!c) {
    c = { h: new Map(), m: new Map() };
    for (const [i, j, v] of S.h ?? []) c.h.set(skey(i, j), v);
    for (const [i, j, v] of S.m ?? []) c.m.set(skey(i, j), v);
    sculpts.set(S, c);
  }
  return c;
}

export interface AltDef {
  /** Markers (@name in the route) where the shortcut leaves and rejoins. */
  from: string; to: string;
  /** Bends on the way: [fraction along the straight line from start to end, offset to the right (m), rise (m)]. */
  via?: [number, number, number?][];
  hw?: number;
  surf?: Surf;
  /** A jump: [fraction where the gap starts, gap length (m), ramp rise (m)]. */
  jump?: [number, number, number];
  /** It's the ground itself (no embankment). */
  flush?: boolean;
  /** Scenery keeps clear as if the road were at least this wide each side (narrow tracks: room for the chase camera). */
  room?: number;
  /** Swaying rope bridges (no walls, wooden planks): [fraction where one starts, where it ends, sway in degrees]. */
  bridges?: [number, number, number][];
  /** A boost pad across the road at this fraction along it. */
  boost?: number;
  /** Raised on stilts where it runs high above the land (the ground stays below it, not built up to it). */
  stilts?: boolean;
  /** It starts this far (m) off the road: the way there is a trail across the open ground. */
  trail?: number;
}

export interface RoadDef {
  land: LandDef;
  /** Start line: x, z, height, heading in degrees (0 drives toward +z, 90 toward +x). */
  start: [number, number, number, number];
  route: string;
  alts?: AltDef[];
  /** How much bends lean in (0: flat). */
  bank?: number;
  /** The road follows the land's own rise and fall. */
  hug?: boolean;
  /** Gravity as a share of normal. */
  grav?: number;
  /** How the land round the roads is dressed (scenery only; see kit.ts). */
  dress?: Dress;
  /** Free parts (studio editor). */
  parts?: PartDef[];
  /**
   * A closed circuit: after the route, the road curves smoothly back round to
   * the start, and the start line is also the finish (crossed once a lap,
   * after every checkpoint). Needs at least two checkpoints and no F.
   */
  circuit?: boolean;
  /** Looks only: thick mist or blinding sun shafts round metres s of the main road. */
  haze?: [number, "mist" | "beam"][];
  /** A boulder chase from the start (see ChaseDef). */
  chase?: ChaseDef;
}

/**
 * A giant boulder rolls down the main road behind the car from GO. It keeps
 * to a fixed timetable (so every run meets the same boulder): if it reaches
 * the car, or the car falls or respawns before the chase is over, the run is
 * crushed. The chase ends at a marker (the car has got away).
 */
export interface ChaseDef {
  /** The marker where the car has got away. */
  to: string;
  /** Where the boulder's middle is along the main road (m) at GO and each second after. */
  at: number[];
  /** Its radius (m). */
  r: number;
}

/** Roadside strips: what lines a stretch of road (kit.ts knows what each holds). */
export type Strip = "beach" | "boulevard" | "downtown" | "shops" | "park" | "village" | "forest" | "cliff" | "desert" | "camp" | "none";

export interface Dress {
  /** The scenery kit. */
  kit: string;
  /** Stretches of the main road: [from m, to m, left strip, right strip]. */
  zones: [number, number, Strip, Strip][];
  /** Hand-placed pieces: kit object, metres along the main road, side (-1 left, 1 right), gap from the road's edge, shift along. */
  set?: [string, number, number, number, number?][];
  /** Placed in the studio: kit object, x, z, heading (degrees), lift off the ground (m). */
  objs?: [string, number, number, number, number][];
  /** On the road itself: kit object, metres along the main road, offset to the right (m), and whether it smashes when hit (else it's solid). */
  onRoad?: [string, number, number, boolean?][];
  /** Ground kept clear of scenery (under the studio's parts): x, z, radius. */
  keep?: [number, number, number][];
  /** false: no scenery but what's placed by hand. */
  auto?: boolean;
}

/** Flags of the segment that starts at a sample. */
export const WL = 1, WR = 2, TUN = 4, FLUSH = 8, GAP = 16, BOOST = 32;
/** A swaying rope bridge (over a gorge, or between trees on stilts). */
export const BRIDGE = 128;
/** Raised on stilts: the land stays where it is below. */
export const STILT = 256;
/** The jump sideways from a loop's way in to its way out (no road, no ravine). */
export const LOOPJ = 64;
/** A shortcut's way in across the open ground: no road (it's also GAP), the land
 * levelled and worn to dirt along it, scenery kept off it. */
export const TRAIL = 512;

/**
 * A loop: a vertical circle standing on the road at (x, y, z), facing the way
 * of travel. It drifts sideways by `off` as it goes round (a corkscrew), so
 * the car comes back down beside the way in and drives on from there.
 */
export interface Loop {
  x: number; y: number; z: number; yaw: number;
  fx: number; fz: number; rx: number; rz: number;
  r: number; hw: number; off: number;
}
export const LOOP_R = [8, 40] as const;

const LTAU = 6.283185307179586;

/** How far a loop has drifted sideways at `th`: evenly all the way round (a helix, which a car follows straight). */
const loopSide = (L: Loop, th: number) => L.off * th / LTAU;


/** The low rails along both edges of a loop (they hold the car in). */
export const LOOP_RAIL = 1.1;

/**
 * A point on a loop's surface: `th` radians round it (0 at the way in, 2π at
 * the way out), `l` metres across it (+ right), `up` off the surface (inward).
 */
export function loopPoint(L: Loop, th: number, l: number, up = 0): [number, number, number] {
  const sn = dsin(th), cs = dcos(th), side = loopSide(L, th) + l, k = L.r - up;
  return [L.x + k * L.fx * sn + L.rx * side, L.y + L.r - k * cs, L.z + k * L.fz * sn + L.rz * side];
}

/**
 * A loop's axes at `th`: [normal (into the loop), along (the way round), across
 * (right)], 9 numbers. The corkscrew's drift sideways tilts the way round a little.
 */
export function loopAxes(L: Loop, th: number): number[] {
  const sn = dsin(th), cs = dcos(th), k = L.off / LTAU;
  let ax = L.r * L.fx * cs + L.rx * k, ay = L.r * sn, az = L.r * L.fz * cs + L.rz * k;
  const al = Math.sqrt(ax * ax + ay * ay + az * az);
  ax /= al; ay /= al; az /= al;
  // normal = across × along, turned to face the middle of the loop.
  let nx = -ay * L.rz, ny = L.rz * ax - L.rx * az, nz = L.rx * ay;
  const nl = Math.sqrt(nx * nx + ny * ny + nz * nz);
  nx /= nl; ny /= nl; nz /= nl;
  if (nx * -L.fx * sn + ny * cs + nz * -L.fz * sn < 0) { nx = -nx; ny = -ny; nz = -nz; }
  // across = along × normal (right of the way round, on the surface).
  const bx = ay * nz - az * ny, by = az * nx - ax * nz, bz = ax * ny - ay * nx;
  return [nx, ny, nz, ax, ay, az, bx, by, bz];
}

/**
 * Where a point is against a loop: [th round it, l across, d off the surface
 * (+ inside, - outside)]. Of the turns that fit, the one nearest `near` (radians).
 */
export function loopProbe(L: Loop, x: number, y: number, z: number, near: number): [number, number, number] {
  const ex = x - L.x, ez = z - L.z;
  const a = ex * L.fx + ez * L.fz, b = L.r - (y - L.y);
  let th = datan2(a, b);
  while (th < near - LTAU / 2) th += LTAU;
  while (th > near + LTAU / 2) th -= LTAU;
  const rho = Math.sqrt(a * a + b * b);
  return [th, ex * L.rx + ez * L.rz - loopSide(L, th), L.r - rho];
}

/**
 * A wall ride: beside the road (on side `w`, -1 left, 1 right) a wall curves
 * up from its edge, round an arc of radius `R`: steeper the higher it goes,
 * to `peak` (radians: π/2 straight up, past that leaning over the road, π a
 * roof). Its top is a bare lip, with nothing to rest on. It grows out of the
 * road over the first metres and sinks back at the end. In the middle the
 * road itself is gone (from `g0` to `g1` m along): only the wall carries you
 * over the drop. Nothing holds the car on but physics: speed, grip, gravity
 * and downforce.
 */
export interface Pipe {
  x: number; y: number; z: number; yaw: number;
  fx: number; fz: number; rx: number; rz: number;
  len: number; peak: number; R: number; hw: number; w: number;
  g0: number; g1: number;
}
export const PIPE_LEN = [40, 240] as const;
export const PIPE_R = 10;

/** A ring: a wall ride that closes into a full circle (a tube) over its gap. */
export const RING = Math.PI + 0.01;
const TAU2 = 6.283185307179586;

/**
 * How far round the wall reaches at `u` m along (radians): it rises out of
 * the road, stands, then sinks back. A ring stands as a roof (180°) over the
 * road at its ends and closes into the full circle only over the gap, so
 * nothing of it hangs into the road you drive in on.
 */
export function pipeTop(P: Pipe, u: number): number {
  const q = P.len * 0.18 < 36 ? P.len * 0.18 : 36;
  const e = u < P.len - u ? u : P.len - u;
  if (P.peak < RING) return e <= 0 ? 0 : e >= q ? P.peak : P.peak * smooth(e / q);
  const base = e <= 0 ? 0 : e >= q ? Math.PI : Math.PI * smooth(e / q);
  const r = (P.g1 - P.g0) * 0.15, a = u - P.g0, b = P.g1 - u;
  if (a <= 0 || b <= 0) return base;
  return base + (P.peak - Math.PI) * smooth(a < r ? a / r : 1) * smooth(b < r ? b / r : 1);
}

/** Whether the road is under the wall ride at `u` m along. */
export function pipeFloor(P: Pipe, u: number): boolean {
  return u < P.g0 || u > P.g1;
}

/**
 * A point on the wall: u along, s up it (metres round the arc from the
 * road's edge; below 0 it's the road beside it), up off the surface.
 */
export function pipePoint(P: Pipe, u: number, s: number, up = 0): [number, number, number] {
  let o: number, h: number;
  if (s <= 0) { o = P.hw + s; h = up; } else {
    const a = s / P.R, sn = dsin(a), cs = dcos(a);
    o = P.hw + (P.R - up) * sn; h = P.R - (P.R - up) * cs;
  }
  const sdx = P.w * P.rx, sdz = P.w * P.rz;
  return [P.x + P.fx * u + o * sdx, P.y + h, P.z + P.fz * u + o * sdz];
}

/** The wall's axes at (u, s): [its normal (off it, into the curve), along the road, up the wall], all unit and square. */
export function pipeAxes(P: Pipe, _u: number, s: number): number[] {
  const a = s > 0 ? s / P.R : 0, sn = dsin(a), cs = dcos(a);
  const sdx = P.w * P.rx, sdz = P.w * P.rz;
  return [-sn * sdx, cs, -sn * sdz, P.fx, 0, P.fz, cs * sdx, sn, cs * sdz];
}

/**
 * Where a point is against a wall ride: [u along, s up the wall, d off its
 * surface (+ on the open side, - behind it)]. Beside the wall, s < 0 and d
 * is the height over the road.
 */
export function pipeProbe(P: Pipe, x: number, y: number, z: number, near = -1): [number, number, number] {
  const dx0 = x - P.x, dz0 = z - P.z;
  const u = dx0 * P.fx + dz0 * P.fz;
  const ox = (dx0 * P.rx + dz0 * P.rz) * P.w - P.hw, oy = y - P.y - P.R;
  // On a ring, already on it: the turn round it nearest the last (it can pass the bottom).
  if (near > 0 && P.peak >= RING) {
    let a = datan2(ox, -oy);
    const n = near / P.R;
    while (a < n - TAU2 / 2) a += TAU2;
    while (a > n + TAU2 / 2) a -= TAU2;
    return [u, a * P.R, P.R - Math.sqrt(ox * ox + oy * oy)];
  }
  if (ox <= 0 && oy <= 0) return [u, ox, y - P.y];
  let a = datan2(ox, -oy);
  if (a < -1.5707963267948966) a += TAU2;
  return [u, a * P.R, P.R - Math.sqrt(ox * ox + oy * oy)];
}

export interface Sample {
  x: number; y: number; z: number;
  /** Direction of travel (unit). */
  dx: number; dz: number;
  /** Heading (main road only). */
  yaw: number;
  /** Distance from the strand's start. */
  s: number;
  hw: number;
  /** Height change per metre to the right (bends lean in). */
  bank: number;
  flags: number;
  surf: Surf;
  boost?: [number, number];
  /** On a rope bridge: [sway (radians), share of the way across, phase]. */
  sway?: [number, number, number];
}

export interface Seg {
  ax: number; ay: number; az: number; bx: number; by: number; bz: number;
  fx: number; fz: number; len: number;
  hw0: number; hw1: number; bk0: number; bk1: number;
  flags: number; surf: Surf;
  strand: number;
  /** Index of the start sample in its strand. */
  i: number;
  /** The road stops at this end (start, finish, the edge of a gap). */
  capA: boolean; capB: boolean;
  /** Boost pad across [b0, b1] (lateral), when flags has BOOST. */
  b0: number; b1: number;
  /** A rope bridge's sway (radians, 0: none), the share of the way across at each end, and its phase. */
  sw: number; su0: number; su1: number; sp: number;
}

/** A giant root across the road: the sample where its hump starts, and how high it rises. */
export interface Root { i: number; h: number }
/** A rope bridge: its strand and the samples where it starts and ends. */
export interface Bridge { strand: number; i0: number; i1: number }

/** Rope bridges swing with this period (s), hanging from this far above the deck (m): the roll moves the deck sideways too. */
export const SWAY_T = 3.4, SWAY_PIV = 8;
/** A root's hump, over four road steps (10 m). */
export const HUMP = [0, 0.5, 1, 0.5, 0];
/** How far a bridge deck rolls (radians, + lifts the right edge) at share u of the way across, at time t (s). */
export function swayRoll(amp: number, u: number, ph: number, t: number): number {
  return amp * dsin(3.141592653589793 * u) * dsin((6.283185307179586 * t) / SWAY_T + ph - 1.6 * u);
}

export interface Gate { x: number; y: number; z: number; yaw: number; fx: number; fz: number; hw: number; cp: number }

export interface Strand { pts: Sample[]; alt: boolean; room?: number }

export interface Road {
  strands: Strand[];
  segs: Seg[];
  /** Shortcuts' trails across the open ground (not in the grid: they're not road). */
  trails: Seg[];
  grid: Map<number, Seg[]>;
  tgrid: Map<number, Seg[]>;
  gates: Gate[];
  finish: Gate;
  land: LandDef;
  grav: number;
  /** Distance from the finish to the end of the road. */
  runout: number;
  /** The boulder chase: where it ends (m along the main road), the timetable and the boulder's radius. */
  chase?: { end: number; at: number[]; r: number };
  x0: number; x1: number; z0: number; z1: number;
  minY: number;
  dress?: Dress;
  loops: Loop[];
  pipes: Pipe[];
  /** Circuits: the length of a lap (0 on roads from a start to a finish). */
  lapLen: number;
  roots: Root[];
  bridges: Bridge[];
  /** The race clock (s), for the bridges' sway: the race sets it every step. */
  t: number;
  haze?: [number, "mist" | "beam"][];
}

// ── The land ────────────────────────────────────────────────────────────────

const fbm = (x: number, z: number, seed: number) =>
  noise(x, z, seed) * 0.6 + noise(x * 2.3, z * 2.3, seed + 1) * 0.28 + noise(x * 5.7, z * 5.7, seed + 2) * 0.12;
const ridge = (x: number, z: number, seed: number) => {
  const n = noise(x, z, seed) * 2 - 1;
  return 1 - (n < 0 ? -n : n);
};

/** The land of the map without any road: height and material (with the studio's edits). */
export function landAt(L: LandDef, x: number, z: number): { h: number; mat: number } {
  const n = baseLand(L, x, z);
  if (L.peaks && n.h > NONE) {
    for (const [px, pz, ph, pr] of L.peaks) {
      const q = ((x - px) * (x - px) + (z - pz) * (z - pz)) / (pr * pr);
      if (q < 1) n.h += ph * (1 - q) * (1 - q);
    }
  }
  if (L.lakes && n.h > NONE) {
    for (const [lx, lz, r, lv] of L.lakes) {
      const d = Math.sqrt((x - lx) * (x - lx) + (z - lz) * (z - lz));
      if (d >= r + SHORE) continue;
      // A bowl: the shore just under the water at r, deeper toward the middle.
      const q = d / r, bed = lv - 0.8 - (q < 1 ? 6 * (1 - q * q) : 0);
      const t = d <= r ? 1 : smooth(1 - (d - r) / SHORE);
      const hb = n.h + (bed - n.h) * t;
      if (hb < n.h) n.h = hb;
      if (n.h < lv) n.mat = MAT.water;
    }
  }
  if (!L.sculpt || n.h <= NONE) return n;
  const c = sculptOf(L.sculpt);
  const u = x / SCULPT, v = z / SCULPT, i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
  if (c.h.size) {
    const a = c.h.get(skey(i, j)) ?? 0, b = c.h.get(skey(i + 1, j)) ?? 0, d = c.h.get(skey(i, j + 1)) ?? 0, e = c.h.get(skey(i + 1, j + 1)) ?? 0;
    n.h += (a + (b - a) * fu) * (1 - fv) + (d + (e - d) * fu) * fv;
  }
  if (c.m.size) {
    const m = c.m.get(skey(fu < 0.5 ? i : i + 1, fv < 0.5 ? j : j + 1));
    if (m !== undefined) n.mat = m;
  }
  return n;
}

function baseLand(L: LandDef, x: number, z: number): { h: number; mat: number } {
  const sc = L.scale;
  switch (L.kind) {
    case "coast": {
      const [a, b, c] = L.shore ?? [1, 0, 0];
      const q = x * a + z * b - c;
      const land = L.base + L.amp * fbm(x / sc, z / sc, L.seed);
      const sea = L.sea ?? 0;
      const t = q < -60 ? 0 : q > 0 ? 1 : smooth((q + 60) / 60);
      const beach = sea + 1.4 - 0.05 * q;
      const h = land + (beach - land) * t;
      return { h, mat: h < sea ? MAT.water : t > 0.15 ? MAT.sand : MAT.grass };
    }
    case "alpine": {
      const r1 = ridge(x / sc, z / sc, L.seed), r2 = ridge(x / (sc * 0.4), z / (sc * 0.4), L.seed + 3);
      const m = r1 * r1 * 0.75 + r2 * 0.25;
      const h = L.base + L.amp * m * m + 6 * noise(x / 40, z / 40, L.seed + 5);
      return { h, mat: h > (L.snow ?? 1e9) ? MAT.snow : MAT.grass };
    }
    case "dunes": {
      // Long dunes across the wind, with small ripples.
      const d1 = ridge(x / sc + noise(z / 300, x / 300, L.seed + 7) * 1.5, z / (sc * 3), L.seed);
      const d2 = noise(x / (sc * 0.5), z / (sc * 0.5), L.seed + 2);
      const h = L.base + L.amp * (d1 * d1 * 0.8 + d2 * 0.2);
      return { h, mat: L.mat ?? MAT.sand };
    }
    case "isles": {
      const n = fbm(x / sc, z / sc, L.seed);
      if (n < 0.6) return { h: NONE, mat: MAT.grass };
      const k = (n - 0.6) / 0.4;
      return { h: L.base - 20 + L.amp * (k < 0.25 ? k * 4 : 1), mat: MAT.grass };
    }
    case "void": return { h: NONE, mat: MAT.rock };
    default: {
      const h = L.base + L.amp * fbm(x / sc, z / sc, L.seed);
      return { h, mat: L.mat ?? MAT.grass };
    }
  }
}

// ── Building a road ─────────────────────────────────────────────────────────

/**
 * Route tokens, driven from the start line:
 *   S80      straight, 80 m
 *   L90/60   bend left 90° on a 60 m radius (R for right)
 *   H12      the next piece eases the road to 12 m either side of the middle
 *   U6 D6    the next piece climbs or drops 6 m
 *   WB WL WR W0   walls on both sides, left only, right only, none
 *   B BL BR  a boost pad at the start of the next piece (whole width, left or right lane)
 *   J4       the next piece ends in a ramp 4 m high
 *   G40/-3   a gap of 40 m (then the road goes on 3 m lower than the ramp's top)
 *   C F      a checkpoint, the finish
 *   @name    a marker for shortcuts
 *   T+ T-    tunnel on / off
 *   X+ X-    the road is the ground itself on / off
 *   Mdirt    surface from here (asphalt, dirt, ice, metal, sand)
 *   O14      a loop of 14 m radius here (the road goes on beside it)
 *   O14/32   the same, going on 32 m to the right
 *   QL160/90  a wall ride 160 m long: a wall curving up beside the road on
 *            the left to straight up (90°), over a gap in the road
 *   QR200/180  the same on the right, curving on over into a roof (180°)
 *   QL220/360  a ring: over the gap the wall closes into a full circle, and
 *            you ride all the way round it (up, over the roof, down the far
 *            side) to come out on the road beyond
 */
export function buildRoad(def: RoadDef): Road {
  const L = def.land;
  const main: Sample[] = [];
  const gates: Gate[] = [];
  let finish: Gate | null = null;
  const marks: Record<string, number> = {};
  const loops: Loop[] = [];
  const pipes: Pipe[] = [];
  const roots: Root[] = [];
  const bridges: Bridge[] = [];
  let [x, z, y, hd] = def.start;
  let yaw = hd * DEG;
  let s = 0, hw = 9, walls = 0, flags = 0, surf: Surf = "asphalt", cp = 0;
  let wantHw = -1, rise = 0, boost = "", ramp = 0;
  const push = () => {
    main.push({ x, y, z, dx: dsin(yaw), dz: dcos(yaw), yaw, s, hw, bank: 0, flags: walls | flags, surf });
  };
  push();
  const piece = (len: number, turn: number) => {
    const n = len / SEG < 1 ? 1 : Math.floor(len / SEG + 0.5);
    const h0 = hw, y0 = y, ds = len / n, da = turn / n;
    const hw1 = wantHw < 0 ? hw : wantHw;
    const r0 = rise, rp = ramp, bst = boost;
    const rampFrom = len - 20 < 0 ? 0 : len - 20;
    // The boost pad covers the first 18 m.
    if (bst) {
      const last = main[main.length - 1];
      last.flags |= BOOST;
      last.boost = bst === "L" ? [-h0 + 1, -0.5] : bst === "R" ? [0.5, h0 - 1] : [-h0 + 1, h0 - 1];
    }
    for (let j = 1; j <= n; j++) {
      const u = j / n;
      let step = ds;
      if (turn !== 0) {
        // The chord of a short arc, along the mean heading.
        const r = len / (turn < 0 ? -turn : turn);
        const half = da / 2;
        step = 2 * r * (dsin(half < 0 ? -half : half));
        yaw += half;
        x += dsin(yaw) * step; z += dcos(yaw) * step;
        yaw += half;
      } else {
        x += dsin(yaw) * step; z += dcos(yaw) * step;
      }
      s += ds;
      hw = h0 + (hw1 - h0) * smooth(u);
      y = y0 + r0 * smooth(u);
      const along = u * len;
      if (rp && along > rampFrom) {
        const k = (along - rampFrom) / (len - rampFrom);
        y += rp * k * k;
      }
      push();
      if (bst && along < 18) {
        const p = main[main.length - 1];
        p.flags |= BOOST;
        p.boost = bst === "L" ? [-hw + 1, -0.5] : bst === "R" ? [0.5, hw - 1] : [-hw + 1, hw - 1];
      }
    }
    if (rp) y = main[main.length - 1].y;
    wantHw = -1; rise = 0; boost = ""; ramp = 0;
  };
  for (const tok of def.route.trim().split(/\s+/)) {
    const c = tok[0], rest = tok.slice(1);
    const num = (t: string) => {
      const v = Number(t);
      if (t === "" || v !== v) throw new Error(`Bad road token ${tok}`);
      return v;
    };
    if (c === "S") piece(num(rest), 0);
    else if (c === "L" || c === "R") {
      const [a, r] = rest.split("/").map(num);
      piece(r * a * DEG, (c === "L" ? 1 : -1) * a * DEG);
    } else if (c === "H") wantHw = num(rest);
    else if (c === "U") rise = num(rest);
    else if (c === "D") rise = -num(rest);
    else if (c === "W") walls = rest === "B" ? WL | WR : rest === "L" ? WL : rest === "R" ? WR : 0;
    else if (c === "B") boost = rest === "L" ? "L" : rest === "R" ? "R" : "A";
    else if (c === "J") ramp = num(rest);
    else if (c === "G") {
      const [len, dy] = rest.split("/").map(num);
      main[main.length - 1].flags |= GAP;
      const n = Math.floor(len / SEG + 0.5);
      for (let j = 1; j <= n; j++) {
        x += dsin(yaw) * (len / n); z += dcos(yaw) * (len / n); s += len / n;
        if (j === n) y += dy || 0;
        push();
        if (j < n) main[main.length - 1].flags |= GAP;
      }
    } else if (c === "C" || c === "F") {
      const g: Gate = { x, y, z, yaw, fx: dsin(yaw), fz: dcos(yaw), hw: hw + 2, cp: c === "C" ? cp++ : -1 };
      if (c === "C") gates.push(g); else finish = g;
    } else if (c === "@") marks[rest] = main.length - 1;
    else if (c === "T") flags = rest === "+" ? flags | TUN : flags & ~TUN;
    else if (c === "X") flags = rest === "+" ? flags | FLUSH : flags & ~FLUSH;
    else if (c === "M") surf = rest as Surf;
    else if (c === "K") {
      // A giant root across the road: a sudden hump (a ramp, taken fast).
      const h = num(rest);
      roots.push({ i: main.length - 1, h });
      const y0 = y;
      for (let j = 1; j < HUMP.length; j++) {
        x += dsin(yaw) * SEG; z += dcos(yaw) * SEG; s += SEG;
        y = y0 + h * HUMP[j];
        push();
      }
      y = y0;
    } else if (c === "Y") {
      // A rope bridge over a gorge: planks, no walls, swaying side to side.
      const [len, deg] = rest.split("/").map(num);
      const i0 = main.length - 1, keepS: Surf = surf, keepW = walls;
      surf = "wood"; walls = 0;
      piece(len, 0);
      surf = keepS; walls = keepW;
      const i1 = main.length - 1, ph = bridges.length * 2.3;
      for (let k = i0; k <= i1; k++) {
        const p = main[k];
        p.sway = [deg * DEG, (k - i0) / (i1 - i0), ph];
        if (k < i1) { p.flags = (p.flags & ~(WL | WR)) | BRIDGE; p.surf = "wood"; }
      }
      main[i1].surf = keepS; main[i1].flags |= keepW;
      bridges.push({ strand: 0, i0, i1 });
    }
    else if (c === "O") {
      const [r, o] = rest.split("/").map(num);
      if (r < LOOP_R[0] || r > LOOP_R[1]) throw new Error(`Bad loop ${tok}`);
      const hx = dsin(yaw), hz = dcos(yaw), off = o === undefined ? 2 * hw + 4 : o < 2 * hw + 2 ? 2 * hw + 2 : o > 80 ? 80 : o;
      // The loop stands turned a little (its lean), so the way round it
      // leaves the road straight ahead and comes back down onto the road
      // beyond pointing the same way: a car drives in and out of it with
      // nothing turning it. Its axis leans forward by the same angle.
      const lean = datan2(off / LTAU, r), cl = dcos(lean), sl = dsin(lean);
      const fx = hx * cl + hz * sl, fz = hz * cl - hx * sl, rx = -hz * cl + hx * sl, rz = hx * cl + hz * sl;
      loops.push({ x, y, z, yaw, fx, fz, rx, rz, r, hw, off });
      main[main.length - 1].flags |= GAP | LOOPJ;
      x += rx * off; z += rz * off;
      push();
    } else if (c === "Q") {
      const side = rest[0];
      const [len, peak] = rest.slice(1).split("/").map(num);
      if ((side !== "L" && side !== "R") || len < PIPE_LEN[0] || len > PIPE_LEN[1] || !((peak >= 30 && peak <= 180) || peak === 360)) throw new Error(`Bad pipe ${tok}`);
      const fx = dsin(yaw), fz = dcos(yaw);
      // The road runs on under the wall's ends; in the middle it's gone.
      const n = Math.floor(len * 0.36 / SEG + 0.5), gap = n * SEG, g0 = (len - gap) / 2;
      pipes.push({ x, y, z, yaw, fx, fz, rx: -fz, rz: fx, len, peak: peak * DEG, R: PIPE_R, hw, w: side === "L" ? -1 : 1, g0, g1: g0 + gap });
      const keep = walls; walls = 0; rise = 0; ramp = 0;
      piece(g0, 0);
      main[main.length - 1].flags |= GAP;
      for (let j = 1; j <= n; j++) {
        x += fx * SEG; z += fz * SEG; s += SEG;
        push();
        if (j < n) main[main.length - 1].flags |= GAP;
      }
      piece(len - g0 - gap, 0);
      walls = keep;
    } else throw new Error(`Bad road token ${tok}`);
  }
  // Circuits: a smooth curve from where the route ends back onto the start line.
  if (def.circuit) {
    if (finish || cp < 2) throw new Error("A circuit needs two checkpoints or more, and no F");
    const [sx, sz, sy, sh] = def.start;
    let syaw = sh * DEG;
    const ex = x, ez = z, ey = y, h0 = hw, h1 = main[0].hw;
    const dist = Math.sqrt((sx - ex) * (sx - ex) + (sz - ez) * (sz - ez));
    if (dist < SEG) throw new Error("A circuit's route ends on its start");
    const k = dist * 1.1;
    const t0x = dsin(yaw) * k, t0z = dcos(yaw) * k, t1x = dsin(syaw) * k, t1z = dcos(syaw) * k;
    // Cubic Hermite from the route's end to the start, matching both headings.
    const at = (u: number) => {
      const u2 = u * u, u3 = u2 * u;
      const a = 2 * u3 - 3 * u2 + 1, b = u3 - 2 * u2 + u, c = -2 * u3 + 3 * u2, d = u3 - u2;
      return [a * ex + b * t0x + c * sx + d * t1x, a * ez + b * t0z + c * sz + d * t1z];
    };
    const dir = (u: number) => {
      const u2 = u * u;
      const a = 6 * u2 - 6 * u, b = 3 * u2 - 4 * u + 1, c = -6 * u2 + 6 * u, d = 3 * u2 - 2 * u;
      return [a * ex + b * t0x + c * sx + d * t1x, a * ez + b * t0z + c * sz + d * t1z];
    };
    // Even spacing along it (by a table of lengths).
    const STEPS = 400, cum = [0];
    let [px, pz] = at(0);
    for (let j = 1; j <= STEPS; j++) {
      const [qx, qz] = at(j / STEPS);
      cum.push(cum[j - 1] + Math.sqrt((qx - px) * (qx - px) + (qz - pz) * (qz - pz)));
      px = qx; pz = qz;
    }
    const total = cum[STEPS], n = Math.max(1, Math.floor(total / SEG + 0.5));
    let jj = 0;
    for (let j = 1; j <= n; j++) {
      const want = (total * j) / n;
      while (jj < STEPS - 1 && cum[jj + 1] < want) jj++;
      const u = j === n ? 1 : (jj + (want - cum[jj]) / (cum[jj + 1] - cum[jj] || 1)) / STEPS;
      [x, z] = j === n ? [sx, sz] : at(u);
      const [dx, dz] = dir(u);
      let a = datan2(dx, dz);
      // Keep the heading continuous (no jump of a whole turn).
      while (a - yaw > Math.PI) a -= 2 * Math.PI;
      while (a - yaw < -Math.PI) a += 2 * Math.PI;
      yaw = a;
      y = ey + (sy - ey) * smooth(u);
      hw = h0 + (h1 - h0) * smooth(u);
      s += total / n;
      push();
    }
    while (syaw - yaw > Math.PI) syaw -= 2 * Math.PI;
    while (syaw - yaw < -Math.PI) syaw += 2 * Math.PI;
    finish = { x: sx, y: sy, z: sz, yaw: syaw, fx: dsin(syaw), fz: dcos(syaw), hw: main[0].hw + 2, cp: -1 };
  }
  if (!finish) throw new Error("A road needs a finish (F)");

  // Roads that follow the land: heights from the land, smoothed.
  if (def.hug) {
    const raw = main.map((p) => landAt(L, p.x, p.z).h);
    let cur = raw;
    for (let pass = 0; pass < 3; pass++) {
      const nxt: number[] = [];
      for (let i = 0; i < cur.length; i++) {
        let sum = 0, k = 0;
        for (let j = i - 8; j <= i + 8; j++) { if (j >= 0 && j < cur.length) { sum += cur[j]; k++; } }
        nxt.push(sum / k);
      }
      cur = nxt;
    }
    main.forEach((p, i) => { p.y = cur[i] + (p.y - def.start[2]); });
    for (const g of [...gates, finish]) {
      let bi = 0, bd = Infinity;
      main.forEach((p, i) => { const d = (p.x - g.x) * (p.x - g.x) + (p.z - g.z) * (p.z - g.z); if (d < bd) { bd = d; bi = i; } });
      g.y = main[bi].y;
    }
  }

  // Bends lean in: the bank follows the curvature, smoothed.
  const kb = def.bank ?? 0;
  if (kb) {
    const raw = main.map((_p, i) => {
      const a = main[i > 0 ? i - 1 : i], b = main[i < main.length - 1 ? i + 1 : i];
      const ds = b.s - a.s;
      const k = ds > 0 ? ((b.yaw - a.yaw) / ds) * kb : 0;
      return k < -0.14 ? -0.14 : k > 0.14 ? 0.14 : k;
    });
    const sm: number[] = [];
    for (let i = 0; i < raw.length; i++) {
      let sum = 0, k = 0;
      for (let j = i - 6; j <= i + 6; j++) { if (j >= 0 && j < raw.length) { sum += raw[j]; k++; } }
      sm.push(sum / k);
    }
    // A left bend (yaw growing) leans left: the right side is higher.
    main.forEach((p, i) => { p.bank = sm[i]; });
  }

  const strands: Strand[] = [{ pts: main, alt: false }];
  for (const a of def.alts ?? []) {
    const pts = altStrand(a, main, marks, L);
    // Its bridges.
    let k0 = -1;
    pts.forEach((p, k) => {
      const on = (p.flags & BRIDGE) !== 0;
      if (on && k0 < 0) k0 = k;
      if (!on && k0 >= 0) { bridges.push({ strand: strands.length, i0: k0, i1: k }); k0 = -1; }
    });
    strands.push({ pts, alt: true, room: a.room });
  }

  // Segments and their indexes.
  const segs: Seg[] = [], trails: Seg[] = [];
  const grid = new Map<number, Seg[]>(), tgrid = new Map<number, Seg[]>();
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, minY = Infinity;
  const index = (g: Map<number, Seg[]>, size: number, sg: Seg, r: number) => {
    const lx = sg.ax < sg.bx ? sg.ax : sg.bx, hx = sg.ax < sg.bx ? sg.bx : sg.ax;
    const lz = sg.az < sg.bz ? sg.az : sg.bz, hz = sg.az < sg.bz ? sg.bz : sg.az;
    for (let i = Math.floor((lx - r) / size); i <= Math.floor((hx + r) / size); i++) {
      for (let j = Math.floor((lz - r) / size); j <= Math.floor((hz + r) / size); j++) {
        const k = bkey(i, j);
        const l = g.get(k);
        if (l) l.push(sg); else g.set(k, [sg]);
      }
    }
  };
  strands.forEach((st, si) => {
    const pts = st.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      const ex = b.x - a.x, ez = b.z - a.z;
      const len = Math.sqrt(ex * ex + ez * ez) || 1e-6;
      const sg: Seg = {
        ax: a.x, ay: a.y, az: a.z, bx: b.x, by: b.y, bz: b.z, fx: ex / len, fz: ez / len, len,
        hw0: a.hw, hw1: b.hw, bk0: a.bank, bk1: b.bank, flags: a.flags, surf: a.surf, strand: si, i,
        // A circuit's ends meet: no end faces there.
        capA: (i === 0 && !(def.circuit && si === 0)) || (i > 0 && (pts[i - 1].flags & GAP) !== 0),
        capB: (i === pts.length - 2 && !(def.circuit && si === 0)) || (b.flags & GAP) !== 0,
        b0: a.boost ? a.boost[0] : 0, b1: a.boost ? a.boost[1] : 0,
        sw: a.sway && a.flags & BRIDGE ? a.sway[0] : 0, su0: a.sway ? a.sway[1] : 0, su1: b.sway ? b.sway[1] : 1, sp: a.sway ? a.sway[2] : 0,
      };
      segs.push(sg);
      const big = a.hw > b.hw ? a.hw : b.hw;
      if (sg.flags & TRAIL) trails.push(sg);
      if (!(sg.flags & GAP)) index(grid, RB, sg, (st.room !== undefined && st.room > big ? st.room : big) + 2.5);
      index(tgrid, TB, sg, big + L.fall + 18);
      if (a.x < x0) x0 = a.x;
      if (a.x > x1) x1 = a.x;
      if (a.z < z0) z0 = a.z;
      if (a.z > z1) z1 = a.z;
      if (a.y < minY) minY = a.y;
    }
  });
  const fi = main.reduce((bi, p, i) => ((p.x - finish!.x) * (p.x - finish!.x) + (p.z - finish!.z) * (p.z - finish!.z) < (main[bi].x - finish!.x) * (main[bi].x - finish!.x) + (main[bi].z - finish!.z) * (main[bi].z - finish!.z) ? i : bi), 0);
  if (L.sea !== undefined && L.sea < minY) minY = L.sea;
  return {
    strands, segs, trails, grid, tgrid, gates, finish, land: L, grav: def.grav ?? 1, dress: def.dress,
    runout: main[main.length - 1].s - main[fi].s, x0, x1, z0, z1, minY, loops, pipes, lapLen: def.circuit ? main[main.length - 1].s : 0,
    roots, bridges, t: 0, haze: def.haze,
    chase: def.chase ? { end: main[marks[def.chase.to] ?? 0].s, at: def.chase.at, r: def.chase.r } : undefined,
  };
}

/** A shortcut: a smooth road from one marker of the main road to another. */
function altStrand(a: AltDef, main: Sample[], marks: Record<string, number>, L: LandDef): Sample[] {
  const ia = marks[a.from], ib = marks[a.to];
  if (ia === undefined || ib === undefined) throw new Error(`Unknown marker in shortcut ${a.from} → ${a.to}`);
  const A = main[ia], B = main[ib];
  const cx = B.x - A.x, cz = B.z - A.z;
  const cl = Math.sqrt(cx * cx + cz * cz);
  const ux = cx / cl, uz = cz / cl, rx = -uz, rz = ux;
  // Control points and their heights.
  const P: { x: number; z: number; y: number }[] = [{ x: A.x, z: A.z, y: A.y }];
  for (const [t, off, dy] of a.via ?? []) P.push({ x: A.x + cx * t + rx * off, z: A.z + cz * t + rz * off, y: A.y + (B.y - A.y) * t + (dy ?? 0) });
  P.push({ x: B.x, z: B.z, y: B.y });
  const dist = (p: { x: number; z: number }, q: { x: number; z: number }) => Math.sqrt((p.x - q.x) * (p.x - q.x) + (p.z - q.z) * (p.z - q.z));
  // Tangents: the main road's direction at the ends, Catmull-Rom between.
  const T = P.map((_p, i) => {
    if (i === 0) { const d = dist(P[0], P[1]); return { x: A.dx * d, z: A.dz * d }; }
    if (i === P.length - 1) { const d = dist(P[i - 1], P[i]); return { x: B.dx * d, z: B.dz * d }; }
    return { x: (P[i + 1].x - P[i - 1].x) / 2, z: (P[i + 1].z - P[i - 1].z) / 2 };
  });
  // A dense polyline, then even spacing.
  const dense: { x: number; z: number; y: number; s: number }[] = [];
  let acc = 0;
  for (let k = 0; k < P.length - 1; k++) {
    const p0 = P[k], p1 = P[k + 1], m0 = T[k], m1 = T[k + 1];
    const m = Math.floor(dist(p0, p1) / 0.5) + 2;
    for (let j = k === 0 ? 0 : 1; j <= m; j++) {
      const t = j / m, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      const q = { x: h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x, z: h00 * p0.z + h10 * m0.z + h01 * p1.z + h11 * m1.z, y: p0.y + (p1.y - p0.y) * smooth(t), s: 0 };
      if (dense.length) acc += dist(dense[dense.length - 1], q);
      q.s = acc;
      dense.push(q);
    }
  }
  const total = acc;
  const n = Math.floor(total / SEG + 0.5);
  const out: Sample[] = [];
  const hw = a.hw ?? 6;
  const flush = a.flush || (A.flags & 8) !== 0 ? 8 : 0;
  let k = 0;
  const [jt, jl, jr] = a.jump ?? [2, 0, 0];
  const gs = jt * total, ge = gs + jl;
  for (let i = 0; i <= n; i++) {
    const sv = (total * i) / n;
    while (k < dense.length - 2 && dense[k + 1].s < sv) k++;
    const d0 = dense[k], d1 = dense[k + 1];
    const f = d1.s > d0.s ? (sv - d0.s) / (d1.s - d0.s) : 0;
    const px = d0.x + (d1.x - d0.x) * f, pz = d0.z + (d1.z - d0.z) * f;
    let py = d0.y + (d1.y - d0.y) * f;
    // Ease the bank from the main road's to flat and back.
    const ea = sv < 30 ? 1 - sv / 30 : 0, eb = total - sv < 30 ? 1 - (total - sv) / 30 : 0;
    const bank = A.bank * ea + B.bank * eb;
    // The width eases in from the main road's.
    const w = sv < 25 ? A.hw + (hw - A.hw) * smooth(sv / 25) : total - sv < 25 ? B.hw + (hw - B.hw) * smooth((total - sv) / 25) : hw;
    let fl = flush;
    if (a.trail && sv < a.trail) fl |= GAP | TRAIL | FLUSH;
    if (jl > 0) {
      if (sv > gs - 18 && sv <= gs) { const q = (sv - (gs - 18)) / 18; py += jr * q * q; }
      // Over the gap the (undriven) road keeps the lip's height, so the ramp's last stretch climbs right to the edge.
      if (sv > gs && sv < ge) { fl |= GAP; py += jr; }
    }
    const p: Sample = { x: px, y: py, z: pz, dx: 0, dz: 0, yaw: 0, s: sv, hw: w, bank, flags: fl, surf: a.surf ?? "asphalt" };
    if (a.stilts && !(fl & GAP) && py - landAt(L, px, pz).h > 5) p.flags |= STILT;
    (a.bridges ?? []).forEach(([b0, b1, deg], bi) => {
      const s0 = b0 * total, s1 = b1 * total;
      if (sv >= s0 && sv <= s1) {
        p.sway = [deg * DEG, (sv - s0) / (s1 - s0), 1.1 + bi * 2.3];
        if (sv < s1 && !(fl & GAP)) { p.flags |= BRIDGE; p.surf = "wood"; }
      }
    });
    if (a.boost !== undefined && sv >= a.boost * total && sv < a.boost * total + 18) { p.flags |= BOOST; p.boost = [-w + 1, w - 1]; }
    out.push(p);
  }
  for (let i = 0; i < out.length; i++) {
    const p = out[i], q = out[i < out.length - 1 ? i + 1 : i], o = out[i > 0 ? i - 1 : i];
    const ex = q.x - o.x, ez = q.z - o.z, l = Math.sqrt(ex * ex + ez * ez) || 1;
    p.dx = ex / l; p.dz = ez / l;
  }
  return out;
}

// ── Asking the road ─────────────────────────────────────────────────────────

export interface RoadHit {
  h: number; nx: number; ny: number; nz: number;
  boost: boolean; ice: boolean; grip: number;
  seg: Seg;
}

/** Where (px, pz) falls on a segment: along, across, the clamped share and the distance. */
/** near()'s answer: one object reused for every call (it runs many times a step; a new one each time fed the garbage collector, a cause of freezes). Read it before the next call. */
const NQ = { along: 0, lat: 0, t: 0, d: 0 };
function near(sg: Seg, px: number, pz: number) {
  const ex = px - sg.ax, ez = pz - sg.az;
  const along = ex * sg.fx + ez * sg.fz;
  const lat = -ex * sg.fz + ez * sg.fx; // + is to the right of travel
  const t = along < 0 ? 0 : along > sg.len ? 1 : along / sg.len;
  const cx = sg.ax + sg.fx * sg.len * t, cz = sg.az + sg.fz * sg.len * t;
  const dx = px - cx, dz = pz - cz;
  NQ.along = along; NQ.lat = lat; NQ.t = t; NQ.d = Math.sqrt(dx * dx + dz * dz);
  return NQ;
}

/** How far a segment of rope bridge has rolled at share t along it (0 off bridges). */
export const segRoll = (sg: Seg, t: number, time: number) => (sg.sw ? swayRoll(sg.sw, sg.su0 + (sg.su1 - sg.su0) * t, sg.sp, time) : 0);

/** Is (px, pz) on this segment's road, and how high is it there? NaN when not. On a
 * rope bridge the deck rolls by `roll`, swinging sideways as it does. */
function heightOn(sg: Seg, q: { along: number; lat: number; t: number; d: number }, roll = 0) {
  if ((sg.capA && q.along < 0) || (sg.capB && q.along > sg.len)) return NaN;
  const hw = sg.hw0 + (sg.hw1 - sg.hw0) * q.t;
  let bk = sg.bk0 + (sg.bk1 - sg.bk0) * q.t;
  let l = q.lat;
  if (roll !== 0) {
    l -= SWAY_PIV * roll;
    const ov = q.along < 0 ? -q.along : q.along > sg.len ? q.along - sg.len : 0;
    if (ov * ov + l * l > hw * hw) return NaN;
    bk += roll;
  } else if (q.d > hw) return NaN;
  const lat = l < -hw ? -hw : l > hw ? hw : l;
  return sg.ay + (sg.by - sg.ay) * q.t + bk * lat;
}

/** Roads closer in height than this are the same road (a slope), not one above the other. */
const LEVEL_GAP = 2.5;
/** The highest road under (px, pz) that isn't more than `reach` above py. */
export function roadGround(road: Road, px: number, py: number, pz: number, reach: number): RoadHit | null {
  const list = road.grid.get(bkey(Math.floor(px / RB), Math.floor(pz / RB)));
  if (!list) return null;
  let best: Seg | null = null, bh = 0, bd = 0, blat = 0, bt = 0, broll = 0;
  for (const sg of list) {
    const q = near(sg, px, pz);
    const roll = sg.sw ? segRoll(sg, q.t, road.t) : 0;
    const h = heightOn(sg, q, roll);
    if (h !== h || h > py + reach) continue;
    // A road clearly above another (an overpass) wins; otherwise the segment
    // the car is on (nearest) does. Each segment also reaches a little past
    // its ends, so on a slope the next or last one is always close in height:
    // letting the higher win made the car hop up hills and hang over drops.
    if (!best || h > bh + LEVEL_GAP || (h > bh - LEVEL_GAP && q.d < bd)) { best = sg; bh = h; bd = q.d; blat = q.lat; bt = q.t; broll = roll; }
  }
  if (!best) return null;
  const k = (best.by - best.ay) / best.len;
  const bk = best.bk0 + (best.bk1 - best.bk0) * bt + broll;
  // Slope along plus lean across; the right is (-fz, fx).
  const gx = k * best.fx - bk * best.fz, gz = k * best.fz + bk * best.fx;
  const n = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
  const boost = (best.flags & BOOST) !== 0 && blat >= best.b0 && blat <= best.b1;
  return { h: bh, nx: -gx * n, ny: n, nz: -gz * n, boost, ice: best.surf === "ice", grip: GRIP[best.surf], seg: best };
}

/** True when (x, z) is on a road of another strand near height y. */
function onOther(road: Road, strand: number, x: number, y: number, z: number) {
  const list = road.grid.get(bkey(Math.floor(x / RB), Math.floor(z / RB)));
  if (!list) return false;
  for (const sg of list) {
    if (sg.strand === strand) continue;
    const q = near(sg, x, z);
    const h = heightOn(sg, q, sg.sw ? segRoll(sg, q.t, road.t) : 0);
    if (h === h && h - y < 2 && y - h < 3) return true;
  }
  return false;
}

export const WALL_H = 1.3, WALL_T = 0.6, THICK = 1.2;

/**
 * Walls along the road's edges, and the underside of a road above. Pushes the
 * car (radius cr, height ch) out. Returns how hard it hit.
 */
/** How tall a tunnel's walls are (the cave's sides reach the roof). */
const TUN_H = 8;
/** How far out from the road's edge a tunnel's walls stand (as drawn). */
export const TUN_OUT = 0.8;

/**
 * The road's solid parts against the car: its body and its walls (a tunnel
 * has walls both sides, as high as its roof). The car is a box `cr` wide each
 * side and `cl` long each way, turned by its yaw (round when cl is left out).
 */
export function roadSolids(road: Road, car: { x: number; y: number; z: number; vx: number; vy: number; vz: number; yaw?: number }, px: number, pz: number, cr: number, ch: number, cl = cr): number {
  const list = road.grid.get(bkey(Math.floor(car.x / RB), Math.floor(car.z / RB)));
  if (!list) return 0;
  let hard = 0;
  for (const sg of list) {
    const q = near(sg, car.x, car.z);
    if (q.along < -0.6 || q.along > sg.len + 0.6) continue;
    const hw = sg.hw0 + (sg.hw1 - sg.hw0) * q.t;
    const bk = sg.bk0 + (sg.bk1 - sg.bk0) * q.t;
    const hc = sg.ay + (sg.by - sg.ay) * q.t;
    // The road's body is solid: its sides, its end where it stops at a gap,
    // and its underside. Pushed back out the way the car came in.
    const reach = cr * 0.6;
    if (!(sg.flags & (FLUSH | GAP | LOOPJ | BRIDGE)) && q.along >= 0 && q.along <= sg.len && q.lat > -hw - reach && q.lat < hw + reach) {
      const top = hc + bk * (q.lat < -hw ? -hw : q.lat > hw ? hw : q.lat);
      if (car.y + ch > top - THICK && car.y < top - 0.9) {
        const ex = px - sg.ax, ez = pz - sg.az;
        const plat = -ex * sg.fz + ez * sg.fx, palong = ex * sg.fx + ez * sg.fz;
        let nx = 0, nz = 0, pen = 0;
        if (plat >= hw + reach - 1e-6 || plat <= -hw - reach + 1e-6) {
          // Into its side.
          const sd = plat > 0 ? 1 : -1;
          nx = -sg.fz * sd; nz = sg.fx * sd; pen = sd * (hw + reach) - q.lat;
          pen = pen < 0 ? -pen : pen;
        } else if (palong < 0 && sg.capA) {
          // Into its end, coming up short of a jump's landing.
          nx = -sg.fx; nz = -sg.fz; pen = q.along + 0.01;
        } else if (palong > sg.len && sg.capB) {
          nx = sg.fx; nz = sg.fz; pen = sg.len - q.along + 0.01;
        } else {
          // From underneath.
          car.y = top - THICK - ch;
          if (car.vy > 0) car.vy = 0;
        }
        if (pen > 0) {
          car.x += nx * pen; car.z += nz * pen;
          const vin = car.vx * nx + car.vz * nz;
          if (vin < 0) {
            car.vx -= nx * vin * 1.2; car.vz -= nz * vin * 1.2;
            if (-vin > hard) hard = -vin;
          }
        }
      }
    }
    const tun = (sg.flags & TUN) !== 0;
    if (!(sg.flags & (WL | WR)) && !tun) continue;
    const plat = -(px - sg.ax) * sg.fz + (pz - sg.az) * sg.fx;
    // The box against this wall: its reach across the road, at the car's angle to it.
    let ext = cr;
    if (car.yaw !== undefined && cl !== cr) {
      const fx = dsin(car.yaw), fz = dcos(car.yaw);
      const a = fx * sg.fx + fz * sg.fz, b = fx * sg.fz - fz * sg.fx;
      ext = cr * (a < 0 ? -a : a) + cl * (b < 0 ? -b : b);
    }
    for (let side = -1; side <= 1; side += 2) {
      if (!tun && !(sg.flags & (side < 0 ? WL : WR))) continue;
      const e = side * (tun ? hw + TUN_OUT : hw);
      const he = hc + bk * (tun ? side * hw : e);
      if (car.y >= he + (tun ? TUN_H : WALL_H) || car.y + ch <= he - 3) continue;
      // How deep into the wall (0..: from the road side, or from outside).
      let pen = 0, dir = 0;
      const inside = side > 0 ? plat < e + WALL_T / 2 : plat > e - WALL_T / 2;
      if (inside) {
        pen = side > 0 ? q.lat + ext - e : e - (q.lat - ext);
        dir = -side;
      } else {
        const out = e + side * WALL_T;
        pen = side > 0 ? out - (q.lat - ext) : q.lat + ext - out;
        dir = side;
      }
      if (pen <= 0 || pen > ext + WALL_T + 1.5) continue;
      if (onOther(road, sg.strand, car.x, car.y, car.z)) continue;
      // The wall's normal (toward where the car should go).
      const nx = -sg.fz * dir, nz = sg.fx * dir;
      car.x += nx * pen; car.z += nz * pen;
      const vin = car.vx * nx + car.vz * nz;
      if (vin < 0) {
        car.vx -= nx * vin * 1.3; car.vz -= nz * vin * 1.3; car.vx *= 0.96; car.vz *= 0.96;
        if (-vin > hard) hard = -vin;
      }
    }
  }
  return hard;
}

export interface RoadGround { h: number; ravine: boolean; rough: number; mat: number }

/** The ground at (x, z): the land, blended to the roads near it. */
export function roadTerrain(road: Road, x: number, z: number): RoadGround {
  const L = road.land;
  const n = landAt(L, x, z);
  const list = road.tgrid.get(bkey(Math.floor(x / TB), Math.floor(z / TB)));
  let w = 0, tgt = 0, cut = 0, cutH = 0, isle = NONE, flushNear = false, cap = Infinity;
  // A trail has the last word on the land along it (outside the roads themselves).
  let tw = 0, te = 0, td = Infinity, onRoad = false, edge = Infinity;
  if (list) {
    for (const sg of list) {
      const q = near(sg, x, z);
      const hw = sg.hw0 + (sg.hw1 - sg.hw0) * q.t;
      const hc = sg.ay + (sg.by - sg.ay) * q.t;
      if (sg.flags & LOOPJ) continue;
      if (sg.flags & TRAIL) {
        const dt = q.d - hw;
        const k = dt <= 0 ? 1 : dt < 8 ? smooth(1 - dt / 8) : 0;
        // The nearest piece of trail sets its height (pieces overlap where it bends).
        if (k > tw + 1e-9 || (k > tw - 1e-9 && q.d < td)) { tw = k; te = hc - 0.03; td = q.d; }
        continue;
      }
      if (!(sg.flags & (GAP | BRIDGE | STILT)) && q.d - hw < edge) edge = q.d - hw;
      if (q.d < hw + 0.6 && q.along >= 0 && q.along <= sg.len && !(sg.flags & (STILT | GAP | BRIDGE))) onRoad = true;
      if (sg.flags & STILT) {
        // On stilts: the land stays put, just kept clear below the deck.
        if (q.d < hw + 3 && hc - 3 < cap) cap = hc - 3;
        continue;
      }
      if (sg.flags & (GAP | BRIDGE)) {
        // A ravine under the gap.
        if (q.along < 0 || q.along > sg.len) continue;
        const k = q.d < hw + 4 ? 1 : q.d < hw + 14 ? 1 - (q.d - hw - 4) / 10 : 0;
        if (k > cut) { cut = k; cutH = hc - 16; }
        continue;
      }
      const bk = sg.bk0 + (sg.bk1 - sg.bk0) * q.t;
      const lat = q.lat < -hw ? -hw : q.lat > hw ? hw : q.lat;
      const flush = (sg.flags & FLUSH) !== 0;
      const e = hc + bk * lat - (flush ? 0.03 : L.shoulder);
      const fall = sg.flags & TUN ? 1.5 : L.fall;
      const dd = q.d - hw - 0.6;
      let ww = dd <= 0 ? 1 : 1 - dd / fall;
      if (ww <= 0) continue;
      ww = smooth(ww);
      if (ww > w + 1e-9 || (ww > w - 1e-9 && e < tgt)) { w = ww; tgt = e; flushNear = flush; }
      if (L.kind === "isles") {
        // Rock under the sky roads: a grassy shoulder, then cliffs.
        const o = dd < 0 ? 0 : dd;
        // Past a segment's ends, fall away faster than any ramp climbs, so a
        // higher piece of road never lifts the rock above the road here.
        const oa = q.along < 0 ? -q.along : q.along > sg.len ? q.along - sg.len : 0;
        const em = e - (o < 6 ? 0.08 * o : 0.48 + 1.6 * (o - 6)) - 0.5 * oa;
        if (em > isle) isle = em;
      }
    }
  }
  let h: number;
  let mat = n.mat;
  if (L.kind === "void") return { h: NONE, ravine: false, rough: ROUGH[MAT.rock], mat: MAT.rock };
  if (L.kind === "isles") {
    const roadIsle = isle >= road.minY - 14 ? isle : NONE;
    h = n.h > roadIsle ? n.h : roadIsle;
    if (w > 0 && n.h > NONE && n.h > roadIsle) h = n.h + (tgt - n.h) * w;
    if (h <= NONE) return { h: NONE, ravine: false, rough: ROUGH[mat], mat };
  } else {
    h = n.h + (tgt - n.h) * w;
    if (w > 0.6 && !flushNear && L.verge !== undefined) mat = L.verge;
  }
  if (h > cap) h = cap;
  let ravine = false;
  // Sky islands: the land under a jump opens to the sky below.
  if (cut > 0.6 && L.kind === "isles") return { h: NONE, ravine: false, rough: ROUGH[mat], mat };
  if (cut > 0) {
    const c = h + (cutH - h) * cut;
    if (c < h) h = c;
    if (cut > 0.6) ravine = true;
  }
  // Where the trail leaves a road it rises out of the road's edge over a few
  // metres (no ledge to bump over).
  if (edge < 6) tw *= edge <= 0.6 ? 0 : smooth((edge - 0.6) / 5.4);
  if (tw > 0 && !onRoad) {
    h += (te - h) * tw;
    if (tw > 0.5) { ravine = false; mat = MAT.dirt; }
  }
  const wl = waterAt(L, x, z);
  if (wl !== undefined && h < wl) {
    mat = MAT.water;
    if (h < wl - 1.2) ravine = true;
  }
  return { h, ravine, rough: ROUGH[mat], mat };
}

/** Shortest distance from (x, z) to any road (up to `max`). */
export function roadDist(road: Road, x: number, z: number, max: number, room = false): number {
  let best = max;
  const i0 = Math.floor((x - max) / RB), i1 = Math.floor((x + max) / RB);
  const j0 = Math.floor((z - max) / RB), j1 = Math.floor((z + max) / RB);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const list = road.grid.get(bkey(i, j));
      if (!list) continue;
      for (const sg of list) {
        const q = near(sg, x, z);
        let hw = sg.hw0 + (sg.hw1 - sg.hw0) * q.t;
        const rm = room ? road.strands[sg.strand]!.room : undefined;
        if (rm !== undefined && hw < rm) hw = rm;
        const d = q.d - hw;
        if (d < best) best = d < 0 ? 0 : d;
      }
    }
  }
  for (const sg of road.trails) {
    const q = near(sg, x, z);
    const d = q.d - (sg.hw0 + sg.hw1) / 2;
    if (d < best) best = d < 0 ? 0 : d;
  }
  // Gaps count as road (the ravine beside them).
  return best;
}

/** The nearest road segment to (x, z) within max of its edge: the segment, distance beyond its edge, side (+ right) and the share along it. */
export function roadNear(road: Road, x: number, z: number, max: number): { seg: Seg; d: number; lat: number; t: number } | null {
  let best: { seg: Seg; d: number; lat: number; t: number } | null = null;
  let bd = max;
  const i0 = Math.floor((x - max) / RB), i1 = Math.floor((x + max) / RB);
  const j0 = Math.floor((z - max) / RB), j1 = Math.floor((z + max) / RB);
  for (let i = i0; i <= i1; i++) {
    for (let j = j0; j <= j1; j++) {
      const list = road.grid.get(bkey(i, j));
      if (!list) continue;
      for (const sg of list) {
        const q = near(sg, x, z);
        const d = q.d - (sg.hw0 + (sg.hw1 - sg.hw0) * q.t);
        if (d < bd) { bd = d; best = { seg: sg, d, lat: q.lat, t: q.t }; }
      }
    }
  }
  return best;
}

/**
 * A jungle cave's way in is a tall hall behind the waterfall (the jump into it
 * comes in high), its roof coming down to the cave's own over the first
 * HALL_LEN metres. Looks and the camera only: the physics has no roof.
 */
export const HALL_H = 13, HALL_LEN = 75;
/** How much higher than the cave's roof the hall's is, `into` metres in. */
export function hallRise(into: number) {
  const u = 1 - into / HALL_LEN;
  return u <= 0 ? 0 : HALL_H * u * u * (3 - 2 * u);
}

const tunIn = new WeakMap<Road, Float32Array[]>();
/** Metres into the tunnel at a strand's sample (since it began; 0 where there's none). */
export function tunnelInto(road: Road, strand: number, i: number): number {
  let all = tunIn.get(road);
  if (!all) {
    all = road.strands.map((st) => {
      const a = new Float32Array(st.pts.length);
      let s0 = -1;
      st.pts.forEach((p, k) => {
        if (p.flags & TUN) { if (s0 < 0) s0 = p.s; a[k] = p.s - s0; } else s0 = -1;
      });
      return a;
    });
    tunIn.set(road, all);
  }
  return all[strand]?.[i] ?? 0;
}

/** A random number 0..1 from integers (for laying out scenery). */
export const rnd = (a: number, b: number, salt: number) => hash(a, b, salt);

/** Where the boulder's middle is along the main road (m), k steps after GO (60 a second). */
export function boulderS(ch: { at: number[] }, k: number): number {
  const at = ch.at, t = k / 60, i = Math.floor(t);
  if (i < at.length - 1) return at[i] + (at[i + 1] - at[i]) * (t - i);
  const n = at.length - 1;
  return at[n] + (at[n] - at[n - 1]) * (t - n);
}

/** The main road's sample index at or just before metres s (from a guess, searching both ways). */
export function mainIndex(main: Sample[], s: number, guess = 0): number {
  let i = guess < 0 ? 0 : guess >= main.length ? main.length - 1 : guess;
  while (i < main.length - 1 && main[i + 1].s <= s) i++;
  while (i > 0 && main[i].s > s) i--;
  return i;
}
