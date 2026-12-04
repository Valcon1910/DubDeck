// Copied from web/src/hexdrift by scripts/hexdrift-share.mjs. Don't edit here.
// Tracks are made of pieces on a grid (one piece per cell and height level).
// The same format will be used by the map editor. Each piece answers "how
// high is the road here?" exactly (no triangle meshes), which keeps the
// physics fast and identical everywhere.

import { buildParts, type Parts } from "./parts.ts";
import { dcos, dsin, smooth } from "./math.ts";
import { buildRoad, roadGround, type Road, type RoadDef } from "./road.ts";

export const CELL = 20; // size of a grid cell
export const HALF_W = 7; // half the road width
export const LEVEL = 4; // height of one slope
export const RAMP_RISE = 3; // how high a jump ramp lifts the car
export const CURVE_IN = 3; // inner and outer radius of a curve's road
export const CURVE_OUT = 17;
export const THICK = 1.4; // road slab thickness (solid)
export const WALL_H = 1.3; // wall height above the road
export const WALL_T = 0.5; // wall thickness, outside the road edge

export type PieceType = "start" | "straight" | "checkpoint" | "finish" | "boost" | "curveL" | "curveR" | "up" | "down" | "ramp";
export type Dir = 0 | 1 | 2 | 3;

export interface Piece {
  t: PieceType;
  x: number; // cell
  z: number;
  y: number; // height level at the entry
  d: Dir; // direction the road runs: 0 +z, 1 -x (right of +z), 2 -z, 3 +x
  wall?: boolean;
  ice?: boolean;
  cp?: number; // checkpoint number
  /** The road ends here (start, finish, or next to a gap): the slab's end face is solid. */
  endIn?: boolean;
  endOut?: boolean;
  /** On a side road (a shortcut), not the route. */
  side?: boolean;
}

/** Unit vectors (x, z) of the four directions. Right of d is d + 1. */
export const DIRV: readonly (readonly [number, number])[] = [[0, 1], [-1, 0], [0, -1], [1, 0]];
export const yawOf = (d: Dir) => -d * (Math.PI / 2);

/** Where a car is put down (the start, a checkpoint). */
export interface Spot { x: number; y: number; z: number; yaw: number }

export interface Track {
  pieces: Piece[]; // in driving order (start first); empty on road maps
  /** Road maps (smooth roads instead of tiles). */
  road?: Road;
  spawn: Spot;
  /** Gravity as a share of normal. */
  grav: number;
  cells: Map<number, Piece[]>;
  checkpoints: number;
  minY: number;
  start?: Piece;
  /** Points along the middle of the road, in order, about 5 units apart. */
  line: { x: number; y: number; z: number }[];
  /** Empty cells jumped over (G), for the ravines under them. */
  gaps: { x: number; z: number; y: number; d: Dir }[];
  /** Floating roads over open sky (no ground below). */
  sky?: boolean;
  /** Traffic cones set out by hand (x, z), on the road: they mark a tile map's shortcut. */
  cones?: [number, number][];
  /** The map's setting (city, canyon...), which decides what stands beside the road. */
  theme?: string;
  /** Free parts (studio editor), with their grid. */
  parts?: Parts;
  /** Checkpoints counted as passed from the start (a practice run started part way). */
  passed?: number[];
}

/**
 * The track with the car starting somewhere else (the studio's "drive from
 * here"): the checkpoints before that point count as passed.
 */
export function startFrom(t: Track, at: Spot): Track {
  const pts = t.road?.strands[0].pts;
  if (!pts) return { ...t, spawn: at };
  const sAt = (x: number, z: number) => {
    let bd = Infinity, s = 0;
    for (const p of pts) { const d = (p.x - x) ** 2 + (p.z - z) ** 2; if (d < bd) { bd = d; s = p.s; } }
    return s;
  };
  const s0 = sAt(at.x, at.z);
  const passed = t.road!.gates.filter((g) => sAt(g.x, g.z) < s0).map((g) => g.cp);
  return { ...t, spawn: at, passed };
}

export const key = (x: number, z: number) => (x + 2048) * 4096 + (z + 2048);

/** Where a point sits in a piece's own frame: u to the right, w forward. */
export function local(p: Piece, px: number, pz: number) {
  const [fx, fz] = DIRV[p.d];
  const [rx, rz] = DIRV[(p.d + 1) % 4];
  const dx = px - p.x * CELL;
  const dz = pz - p.z * CELL;
  return { u: dx * rx + dz * rz, w: dx * fx + dz * fz };
}

/** Road height at (u, w) in the piece, or NaN when there's no road there. */
export function surface(p: Piece, u: number, w: number): number {
  if (w < -CELL / 2 || w > CELL / 2 || u < -CELL / 2 || u > CELL / 2) return NaN;
  const base = p.y * LEVEL;
  if (p.t === "curveL" || p.t === "curveR") {
    const cu = p.t === "curveR" ? CELL / 2 : -CELL / 2;
    const du = u - cu, dw = w + CELL / 2;
    const r2 = du * du + dw * dw;
    return r2 >= CURVE_IN * CURVE_IN && r2 <= CURVE_OUT * CURVE_OUT ? base : NaN;
  }
  if (u < -HALF_W || u > HALF_W) return NaN;
  const t = (w + CELL / 2) / CELL;
  if (p.t === "up") return base + t * LEVEL;
  if (p.t === "down") return base - t * LEVEL;
  if (p.t === "ramp") return base + t * RAMP_RISE;
  return base;
}

/** Road height along a piece's length, whatever the sideways position. */
export function heightAlong(p: Piece, w: number): number {
  const base = p.y * LEVEL;
  const t = Math.max(0, Math.min(1, (w + CELL / 2) / CELL));
  if (p.t === "up") return base + t * LEVEL;
  if (p.t === "down") return base - t * LEVEL;
  if (p.t === "ramp") return base + t * RAMP_RISE;
  return base;
}

/** Rise per unit forward (0 on flat pieces). */
export function slope(p: Piece) {
  return p.t === "up" ? LEVEL / CELL : p.t === "down" ? -LEVEL / CELL : p.t === "ramp" ? RAMP_RISE / CELL : 0;
}

export interface Ground {
  h: number; nx: number; ny: number; nz: number;
  /** The tile (tile maps only). */
  piece?: Piece;
  boost: boolean; ice: boolean;
  /** Tyre grip as a share of asphalt's. */
  grip: number;
}

/** The highest road under (px, pz) that isn't more than `reach` above py. */
export function groundAt(track: Track, px: number, py: number, pz: number, reach = 1): Ground | null {
  if (track.road) return roadGround(track.road, px, py, pz, reach);
  const list = track.cells.get(key(Math.round(px / CELL), Math.round(pz / CELL)));
  if (!list) return null;
  let best: Ground | null = null;
  for (const p of list) {
    const { u, w } = local(p, px, pz);
    const h = surface(p, u, w);
    if (h !== h || h > py + reach || (best && h <= best.h)) continue;
    const k = slope(p);
    const [fx, fz] = DIRV[p.d];
    const n = 1 / Math.sqrt(1 + k * k);
    best = { h, piece: p, nx: -k * fx * n, ny: n, nz: -k * fz * n, boost: p.t === "boost", ice: p.ice === true, grip: 1 };
  }
  return best;
}

// ── Building a track from a short recipe ────────────────────────────────────
//
// Tokens, driven like a turtle from the start line:
//   S straight  B boost  C checkpoint  L / R curve  U / D slope up / down
//   J jump ramp  G gap (empty cell)  F finish
//   W+ / W- walls on / off   I+ / I- ice on / off
// A number repeats the token: "S3" = three straights.

/**
 * A side road off the route (a tile map's shortcut): its own recipe, driven
 * from a cell, a level and a direction. No checkpoints on it; it isn't part
 * of the line the autopilot follows.
 */
export interface Branch { at: [number, number, number, Dir]; recipe: string }

export function buildTrack(recipe: string, opts: { sky?: boolean; theme?: string; branches?: Branch[]; cones?: [number, number][] } = {}): Track {
  const pieces: Piece[] = [];
  const gaps: Track["gaps"] = [];
  let gapped = true; // the start has an open end behind it
  let x = 0, z = 0, y = 0;
  let d: Dir = 0;
  let wall = false, ice = false, cp = 0;
  const line: Track["line"] = [];
  const add = (t: PieceType) => {
    const p: Piece = { t, x, z, y, d };
    if (wall) p.wall = true;
    if (ice) p.ice = true;
    if (t === "checkpoint") p.cp = cp++;
    if (gapped) { p.endIn = true; if (pieces.length) pieces[pieces.length - 1].endOut = true; }
    gapped = false;
    pieces.push(p);
    return p;
  };
  const step = () => { x += DIRV[d][0]; z += DIRV[d][1]; };

  add("start");
  centre(pieces[0], line);
  step();
  const drive = (rec: string, out: Track["line"] | null) => {
    for (const tok of rec.trim().split(/\s+/)) {
      const m = tok.match(/^([A-Z])([+-]?)(\d*)$/);
      if (!m) throw new Error(`Bad track token ${tok}`);
      const [, c, sign, n] = m;
      if (c === "W") { wall = sign !== "-"; continue; }
      if (c === "I") { ice = sign !== "-"; continue; }
      for (let i = 0; i < (Number(n) || 1); i++) {
        const t = ({ S: "straight", B: "boost", C: "checkpoint", F: "finish", L: "curveL", R: "curveR", U: "up", D: "down", J: "ramp" } as Record<string, PieceType>)[c];
        if (c === "G") {
          if (out) out.push(...gapLine(x, z, y, d));
          gaps.push({ x, z, y, d });
          gapped = true;
          step();
          continue;
        }
        if (!t || (!out && (t === "checkpoint" || t === "finish"))) throw new Error(`Bad track token ${tok}`);
        const p = add(t);
        if (out) centre(p, out);
        if (t === "up") y++;
        if (t === "down") y--;
        if (t === "curveR") d = ((d + 1) % 4) as Dir;
        if (t === "curveL") d = ((d + 3) % 4) as Dir;
        step();
      }
    }
  };
  drive(recipe, line);
  pieces[pieces.length - 1].endOut = true;
  // Side roads go in before the finish (which stays the last piece).
  const finishPiece = pieces.pop()!;
  for (const b of opts.branches ?? []) {
    [x, z, y, d] = b.at;
    wall = false; ice = false; gapped = false; // (not true: that would close off the piece before it)
    const from = pieces.length;
    drive(b.recipe, null);
    pieces[from].endIn = true;
    pieces[pieces.length - 1].endOut = true;
    for (let i = from; i < pieces.length; i++) pieces[i].side = true;
  }
  pieces.push(finishPiece);
  const cells = new Map<number, Piece[]>();
  for (const p of pieces) {
    const k = key(p.x, p.z);
    cells.set(k, [...(cells.get(k) ?? []), p]);
  }
  const st = pieces[0];
  return {
    pieces, cells, checkpoints: cp, start: st, line, gaps, sky: opts.sky, theme: opts.theme, cones: opts.cones,
    spawn: { x: st.x * CELL, y: st.y * LEVEL, z: st.z * CELL, yaw: yawOf(st.d) }, grav: 1,
    minY: Math.min(...pieces.map((p) => p.y * LEVEL - (p.t === "down" ? LEVEL : 0))),
  };
}

/** Points along a piece's middle line, entry to exit. */
export function centre(p: Piece, out: Track["line"]) {
  const [fx, fz] = DIRV[p.d];
  const [rx, rz] = DIRV[(p.d + 1) % 4];
  const cx = p.x * CELL, cz = p.z * CELL;
  const at = (u: number, w: number) => ({ x: cx + rx * u + fx * w, z: cz + rz * u + fz * w });
  if (p.t === "curveL" || p.t === "curveR") {
    const s = p.t === "curveR" ? 1 : -1;
    for (let i = 0; i < 4; i++) {
      const a = ((i + 0.5) / 4) * (Math.PI / 2);
      const q = at(s * (CELL / 2 - dcos(a) * (CELL / 2)), -CELL / 2 + dsin(a) * (CELL / 2));
      out.push({ ...q, y: p.y * LEVEL });
    }
    return;
  }
  for (let i = 0; i < 4; i++) {
    const w = -CELL / 2 + ((i + 0.5) / 4) * CELL;
    const q = at(0, w);
    out.push({ ...q, y: surface(p, 0, w) });
  }
}

function gapLine(x: number, z: number, y: number, d: Dir) {
  const [fx, fz] = DIRV[d];
  return [0, 1, 2, 3].map((i) => {
    const w = -CELL / 2 + ((i + 0.5) / 4) * CELL;
    return { x: x * CELL + fx * w, y: y * LEVEL, z: z * CELL + fz * w };
  });
}

/** A road map as a track. */
export function buildRoadTrack(def: RoadDef, theme: string): Track {
  const road = buildRoad(def);
  const main = road.strands[0].pts;
  const line: Track["line"] = [];
  // The middle of the road, swung round the rocks left standing on it (the autopilot's line).
  const rocks = (def.dress?.onRoad ?? []).filter((o) => !o[3]);
  for (let i = 0; i < main.length; i += 2) {
    const p = main[i];
    let off = 0;
    for (const [, rs, lat] of rocks) {
      const d = p.s - rs, k = d < -55 || d > 15 ? 0 : d < -30 ? smooth((d + 55) / 25) : d > 5 ? smooth((15 - d) / 10) : 1;
      if (k > 0) off += k * (lat > 0.5 ? lat - 7 : lat < -0.5 ? lat + 7 : 4.5);
    }
    if (off > p.hw - 2) off = p.hw - 2;
    if (off < 2 - p.hw) off = 2 - p.hw;
    // Across the road the way the dressing measures it (lat + is (-dz, dx)).
    line.push({ x: p.x - p.dz * off, y: p.y, z: p.z + p.dx * off });
  }
  const s0 = main[0];
  return {
    pieces: [], cells: new Map(), checkpoints: road.gates.length, line, gaps: [], theme, road,
    parts: def.parts?.length ? buildParts(def.parts) : undefined,
    sky: def.land.kind === "isles" || def.land.kind === "void",
    spawn: { x: s0.x, y: s0.y, z: s0.z, yaw: s0.yaw }, grav: road.grav, minY: road.minY,
  };
}
