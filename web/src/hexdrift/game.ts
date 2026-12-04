// The running game: fixed 60 Hz simulation, smooth (interpolated) drawing at
// the screen's own rate, chase camera, and a resolution that adapts so slow
// phones keep a steady frame rate. Pauses itself when the tab is hidden.
import * as THREE from "three";
import { BIOMES, trackOf, type MapDef } from "./maps.ts";
import { botInput } from "./sim/bot.ts";
import { COUNTDOWN, formatTime, HZ, newRace, pack, raceTicks, step, type Race } from "./sim/race.ts";
import { CELL, groundAt, key, local, startFrom, type Spot } from "./sim/track.ts";
import { propsOf } from "./sim/props.ts";
import { buildWorld, GROUND, type World } from "./render/world.ts";
import { LOOKS, setupScene } from "./render/roadworld.ts";
import { lookWith } from "./render/env.ts";
import { setKitDetail } from "./render/kit.ts";
import { setPropDetail } from "./render/props.ts";
import { GRAIN, setGrainLevel } from "./render/textures.ts";
import { GFX, gradeFor, guessGfx, Post, ratioOf, SunShadow, type Gfx } from "./render/post.ts";
import { Particles } from "./render/particles.ts";
import { Skids } from "./render/skids.ts";
import { Weather, WEATHER } from "./render/weather.ts";
import type { Smash } from "./render/props.ts";
import { NO_GROUND, terrainAt } from "./sim/terrain.ts";
import { blobShadow, buildCar, loadBody, loadWheels, type CarModel } from "./render/car.ts";
import type { Controls } from "./input.ts";
import { applyCar, decodeCar, encodeCar, stepRemote } from "./netcar.ts";
import { dcos, dsin } from "./sim/math.ts";
import { hallRise, roadNear, TUN, TUN_OUT, tunnelInto } from "./sim/road.ts";
import { DEFAULT_LOOK, itemOf, type Item, type Look } from "./garage.ts";
import { FinishFx, Trail, trailDef, type FinishKind } from "./render/fx.ts";
import { play, preloadSounds } from "./ui/sound.ts";
import { RaceAudio, type Surface } from "./ui/raceaudio.ts";
import { Chase, START_CUT } from "./render/chase.ts";
import { setMusic } from "./ui/music.ts";

export interface HudRefs {
  time: HTMLElement | null;
  speed: HTMLElement | null;
  cps: HTMLElement | null;
  count: HTMLElement | null;
  /** "+0.42" / "−0.18" against the ghost at each checkpoint. */
  split: HTMLElement | null;
}

export interface GameEvents {
  onFinish(ticks: number, inputs: number[], splits: number[]): void;
  onHidden(): void;
  /** The race-start cutscene: the flyover, the car reveal, then done. */
  onIntro?(stage: IntroStage): void;
  /** The map's card picture (a small JPEG data URL), when one was asked for. */
  onPicture?(jpeg: string): void;
  /** Caught by the boulder: the run is over (solo restarts on its own a moment later). */
  onCrushed?(): void;
  /** Watching a recorded run that doesn't finish here any more. */
  onWatchOut?(): void;
}

export type IntroStage = "fly" | "car" | "done";
// The cutscene before the first countdown: a drone flyover of the route
// (with the map's title), a cut to an orbit around your car, then a smooth
// swing into the chase camera. Nothing is simulated meanwhile, so it can't
// affect the run; any key or tap skips it.
const FLY = 3.2, REVEAL = 1.7, BLEND = 0.9;
const ease3 = (u: number) => { const t = Math.max(0, Math.min(1, u)); return t * t * (3 - 2 * t); };

const CAMS = [
  { dist: 9.5, height: 3.6, look: 1.3, fov: 68 },
  { dist: 15, height: 6.5, look: 1.0, fov: 62 },
  { dist: -0.2, height: 1.45, look: 1.25, fov: 78 },
];

interface Snap { x: number; y: number; z: number; yaw: number; nx: number; ny: number; nz: number; loop: boolean; pipe: boolean; tx: number; ty: number; tz: number }
/** The best run replayed next to you: see-through, no collisions. */
interface Ghost {
  inputs: Uint8Array;
  race: Race;
  splits: number[];
  finish: number;
  model: CarModel;
  prev: Snap;
  cur: Snap;
  n: THREE.Vector3;
}

/**
 * Another player's car (multiplayer): a stand-in race run forward with the
 * input they were last holding, reset by each packet they send. When a packet
 * moves it, the drawn car eases over (off) instead of jumping.
 */
interface Remote { model: CarModel; n: THREE.Vector3; race: Race | null; held: number; at: number; prev: Snap; cur: Snap; off: { x: number; y: number; z: number; yaw: number }; name: string; drawn?: { x: number; y: number; z: number; yaw: number } }
/** A remote car with no packet for this long is hidden (and can't be bumped into). */
const REMOTE_STALE = 4000;
/** Car bodies for bumping: two circles along each car. */
// Two circles along each car, as wide as the car from tyre to tyre and as long as it (the same box as the sim's).
const BUMP_R = 1.1, BUMP_AT = 1.3;

const snap = (r: Race): Snap => ({ x: r.car.x, y: r.car.y, z: r.car.z, yaw: r.car.yaw, nx: r.car.nx, ny: r.car.ny, nz: r.car.nz, loop: r.car.loop >= 0 || r.car.pipe >= 0, pipe: r.car.pipe >= 0, tx: r.car.tx, ty: r.car.ty, tz: r.car.tz });

/** Other cars by quality level: full detail within, plainer within, drawn within (metres). */
const CAR_LOD: Record<Gfx, [number, number, number]> = { high: [45, 160, 700], medium: [25, 90, 450], low: [12, 45, 260] };

/** Ticks at each end of a ghost's run when its name shows. */
const TAG_SHOW = 210;

/** The leap cinematic (s): alongside, round to the front, then behind the stone. */
const LEAP_SHOT2 = 2.4, LEAP_SHOT3 = 4.6, LEAP_CUT = 8.2;
/** How fast the leap plays (race seconds a second): slowing hard off the lip, picking up again as the stone goes into the water. */
function leapRate(t: number) {
  if (t < 0.3) return 1 - 0.84 * ease3(t / 0.3);
  if (t < LEAP_SHOT3) return 0.16;
  return 0.16 + 0.29 * ease3((t - LEAP_SHOT3) / 2.4);
}

export class Game {
  race: Race;
  autopilot = false;
  /** Watching someone's recorded run: their inputs drive the car (yours are ignored). */
  watchInputs: Uint8Array | null = null;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private world: World;
  private car: CarModel;
  /** 1 on night maps (headlights always on). */
  private night = 0;
  /** How far into a tunnel the car is (0 to 1, eased). */
  private tunK = 0;
  private shadow = blobShadow();
  private castTick = 0;
  private trail: Trail;
  private fx = new FinishFx();
  private trailOn = 0;
  // Effects (none of them touch the physics).
  private smoke: Particles;
  private glow: Particles;
  private skids = new Skids();
  private weather: Weather;
  /** Lightning on stormy maps: two quick flashes every 6-15 s (looks only, not part of the race). */
  private storm: { hemi: THREE.HemisphereLight; base: number; next: number; t: number } | null = null;
  private wrTrail = new Trail({ style: "ribbon", color: "#ffe27a", color2: "#ff9a1a" }, false, 0.75);
  /** What happened in the steps since the last frame. */
  private ev = { hit: 0, land: 0, cp: 0, boost: false, splash: false };
  private audio: RaceAudio;
  private prevBoost = 0;
  private shake = 0;
  private hitSoundAt = 0;
  private smashes: Smash[] = [];
  private cheer = 0;
  /** After the finish line: the car slides to a handbrake stop in slow motion. */
  private coast: { x: number; y: number; z: number; yaw: number; yaw0: number; dx: number; dz: number; v: number; v0: number; dec: number; spin: number } | null = null;
  private slow = 1;
  private flash: HTMLDivElement;
  /** Blue over the picture while the car sinks. */
  private water: HTMLDivElement;
  private waterK = -1;
  private boostClass = false;
  private camLift = 0;
  private biomeId: MapDef["biome"];
  private raf = 0;
  private last = 0;
  private acc = 0;
  private prev: Snap;
  private cur: Snap;
  private paused = false;
  private finished = false;
  private cam = 0;
  private camYaw: number;
  private camPos = new THREE.Vector3();
  private camY = 0;
  private hitShakeAt = 0;
  private camLook = new THREE.Vector3();
  /** How far the camera has turned to follow a loop (0 to 1), and the loop's way forward. */
  private loopK = 0;
  private loopT = new THREE.Vector3(0, 0, 1);
  /** On a pipe the same chase camera turns with the car: how far it has (0..1), and the car's smoothed forward. */
  private pipeK = 0;
  private pipeT = new THREE.Vector3(0, 0, 1);
  private pipeV = new THREE.Vector3();
  private upV = new THREE.Vector3();
  private camInit = false;
  /** Each car's turn back upright after leaving a loop or a wall (see pose). */
  private tumble = new WeakMap<CarModel, { q: THREE.Quaternion; was: boolean; t: number }>();
  private tumbleQ = new THREE.Quaternion();
  private tumbleP = new THREE.Vector3();
  private tumbleS = new THREE.Vector3(1, 1, 1);
  private respawnHeld = false;
  private botAt = { i: 0 };
  private ratio: number;
  private maxRatio: number;
  private minRatio: number;
  private lowered = 0;
  private frameMs = 16;
  /** The screen's refresh interval (ms), measured. */
  private refresh = 16.7;
  private post: Post;
  private sun: SunShadow;
  private gfxAuto = true;
  private gfxLevel: Gfx = "high";
  private view = new THREE.Vector3();
  private camDir = new THREE.Vector3();
  private resAt = 0;
  private hudCache = { time: "", speed: "", cps: "", count: "", split: "" };
  /** Your best run (splits are against this one). */
  private ghost: Ghost | null = null;
  /** The world record, in gold (only when someone else holds it). */
  private wr: Ghost | null = null;
  /** Other players in a party room. */
  private remotes = new Map<string, Remote>();
  /** Multiplayer: called when your car needs sending (its input changed, a bump); the packet is made when it goes. */
  onNet: ((packet: () => string) => void) | null = null;
  private netHeld = -1;
  private netAt = 0;
  private netDirty = true;
  private netPhase = "";
  private splitText = "";
  private splitClass = "";
  private splitUntil = 0;
  private introT = -1;
  /** A boulder chase: the stone, and its cutscenes (seconds in, or -1). */
  private chase: Chase | null = null;
  private cutT = -1;
  private cutDone = false;
  /** The leap at the falls (s into the cinematic; -1: not playing). */
  private fallsT = -1;
  private fallsDone = false;
  /** The cinematic shows the car from these (one per step from the lip), slowed down, while the race runs on under the autopilot. */
  private leapRec: Snap[] = [];
  /** How far into the recording it has played (race seconds). */
  private leapP = 0;
  private leapBot = { i: 0 };
  private leapCam = new THREE.Vector3();
  private leapLook = new THREE.Vector3();
  private leapShot = -1;
  private leapPosS = new THREE.Vector3();
  private leapLookS = new THREE.Vector3();
  private crushT = -1;
  /** The stone's clock in steps after the go (keeps rolling after a crush). */
  private chaseK = -1;
  private cutPos = new THREE.Vector3();
  private keepPos = new THREE.Vector3();
  private tmpV2 = new THREE.Vector3();
  private tmpV3 = new THREE.Vector3();
  private keepLook = new THREE.Vector3();
  private wantRestart = false;
  /** How close the stone is: a meter and red at the screen's edges. */
  private stoneEl: HTMLDivElement | null = null;
  private dangerEl: HTMLDivElement | null = null;
  private stoneShown = "";
  /** Out of a party race: watching another player (their email), from the usual chase camera. */
  private spec: string | null = null;
  private specEl: HTMLDivElement | null = null;
  private specKeys = (e: KeyboardEvent) => {
    if (!this.spec || e.repeat) return;
    if (e.key === "ArrowLeft" || e.key === "a" || e.key === "A") this.spectate(-1);
    else if (e.key === "ArrowRight" || e.key === "d" || e.key === "D" || e.key === " ") this.spectate(1);
  };
  private mood = "";
  private cutLook = new THREE.Vector3();
  private tmpV4 = new THREE.Vector3();
  /** Take the card picture on a good frame (part way through the flyover). */
  wantPicture = false;
  private born = performance.now();
  private finishAt = 0;
  private introStage: IntroStage = "done";
  private route: THREE.Vector3[] = [];
  private skip = (e: Event) => {
    // The boulder's cutscene can be skipped too (not in a party: everyone waits the same time).
    if (this.cutT >= 0 && this.cutT < START_CUT - 1 && !this.onNet && !this.paused && !(e instanceof KeyboardEvent && (e.repeat || e.key === "Escape"))) { this.cutT = START_CUT - 1; return; }
    if (this.fallsT > 0.6 && this.fallsT < LEAP_CUT && !this.paused && !(e instanceof KeyboardEvent && (e.repeat || e.key === "Escape"))) { this.fallsT = LEAP_CUT; return; }
    if (this.introT < 0 || this.paused) return;
    if (e instanceof KeyboardEvent && (e.repeat || e.key === "Escape")) return;
    if (this.introT < FLY + REVEAL) this.introT = FLY + REVEAL;
  };
  private onVis = () => { if (document.hidden && !this.paused && !this.finished) this.events.onHidden(); };
  private ro: ResizeObserver;

  private canvas: HTMLCanvasElement;

  constructor(
    host: HTMLElement,
    readonly map: MapDef,
    private hud: HudRefs,
    private events: GameEvents,
    private controls: Controls,
    camMode = 0,
    private look: Look = DEFAULT_LOOK,
    intro = false,
  ) {
    const biome = BIOMES[map.biome];
    const track = trackOf(map);
    // A fresh canvas per game: a WebGL context can't be reused after it's released.
    const canvas = document.createElement("canvas");
    canvas.className = "hx-canvas";
    host.prepend(canvas);
    this.canvas = canvas;
    this.race = newRace(track);
    this.audio = new RaceAudio(look.body, map.biome);
    preloadSounds();
    this.prev = this.cur = snap(this.race);
    this.camYaw = this.race.car.yaw;
    this.cam = camMode;

    // Sharp on every screen: smoothed edges always, and the resolution never
    // drops below one pixel per screen point (it only trims the extra detail
    // of high-density screens when frames get slow).
    const dpr = window.devicePixelRatio || 1;
    this.maxRatio = Math.min(dpr, 2);
    this.minRatio = Math.min(dpr, 1);
    this.ratio = this.maxRatio;
    // No canvas multisampling: frames are drawn into the HDR buffer (which has its own) and finished in render/post.ts.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: "high-performance" });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.camera = new THREE.PerspectiveCamera(CAMS[this.cam].fov, 1, 0.8, 2600);

    // Studio maps can set their own time of day, fog and weather.
    const E = track.road ? lookWith(map.biome, LOOKS[map.biome] ?? LOOKS.miami!, biome, map.env) : null;
    const L = E?.look;
    const lit = setupScene(this.scene, E?.biome ?? biome, map.biome, !!track.road, 1, 1, L);
    this.post = new Post(this.renderer, gradeFor(map.biome, L), lit.sun.position, lit.sun.color.clone().multiplyScalar(L ? 1 : 0.9));
    this.sun = new SunShadow(lit.sun, this.scene);
    if ((E ? E.storm : map.biome === "storm") && lit.hemi) this.storm = { hemi: lit.hemi, base: lit.hemi.intensity, next: 4 + Math.random() * 6, t: -1 };

    // The roads now; the land and scenery fill in over the first frames.
    this.world = buildWorld(track, E?.biome ?? biome, map.biome, L, true);
    this.scene.add(this.world.group);
    this.shadeWorld();
    if (track.road?.chase) {
      this.chase = new Chase(track, this.scene);
      window.addEventListener("keydown", this.skip);
      window.addEventListener("pointerdown", this.skip);
    }
    this.car = buildCar({ look, mapAccent: biome.accent, env: biome });
    this.night = (L ? L.night : map.biome === "city") ? 1 : 0;
    // The race waits for the car's real body and wheels too.
    void Promise.all([loadBody(itemOf("body", look.body)?.id ?? look.body), loadWheels()]).finally(() => { this.carIn = true; });
    
    this.scene.add(this.car.root);
    this.scene.add(this.shadow.mesh);
    this.trail = new Trail(trailDef(itemOf("trail", look.trail) as Item));
    this.scene.add(this.trail.mesh);
    this.scene.add(this.fx.group);
    this.biomeId = map.biome;
    this.smoke = new Particles(900, false, this.scene.fog as THREE.Fog);
    this.glow = new Particles(500, true, this.scene.fog as THREE.Fog);
    this.weather = new Weather(E?.weather ?? WEATHER[map.biome]);
    this.scene.add(this.skids.mesh, this.smoke.points, this.glow.points, this.weather.object, this.wrTrail.mesh);
    this.flash = document.createElement("div");
    this.flash.className = "hx-flash";
    host.append(this.flash);
    if (this.chase) {
      this.dangerEl = document.createElement("div");
      this.dangerEl.className = "hx-danger";
      this.stoneEl = document.createElement("div");
      this.stoneEl.className = "hx-stone";
      this.stoneEl.innerHTML = '<span class="hx-stone-k">BOULDER</span><span class="hx-stone-bar"><i></i></span><b>–</b>';
      host.append(this.dangerEl, this.stoneEl);
    }
    this.water = document.createElement("div");
    this.water.className = "hx-water";
    host.append(this.water);

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();
    document.addEventListener("visibilitychange", this.onVis);
    // A smoothed copy of the route for the flyover.
    const ln = track.line;
    for (let i = 0; i < ln.length; i++) {
      let x = 0, y = 0, z = 0, k = 0;
      for (let j = Math.max(0, i - 4); j <= Math.min(ln.length - 1, i + 4); j++) { x += ln[j].x; y = Math.max(y || -1e9, ln[j].y); z += ln[j].z; k++; }
      this.route.push(new THREE.Vector3(x / k, y, z / k));
    }
    if (intro && this.route.length > 20) {
      this.introT = 0;
      window.addEventListener("keydown", this.skip);
      window.addEventListener("pointerdown", this.skip);
    }
    this.updateHud();
  }

  /** Everything takes the sun's shadow; the scenery casts it (not the land, sky or sea). */
  private shadeWorld() {
    this.world.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || o.name === "sky") return;
      m.receiveShadow = true;
      if (!m.userData.ownShadow) m.castShadow = !["terrain", "water", "road"].includes(o.name);
    });
  }
  private building = true;
  /** Until the whole world, the car and the shaders are ready: nothing moves or draws (see loadStep). */
  private loading = true;
  private carIn = false;
  private warmed = false;
  /** 0..1 while loading; 1 once ready. */
  loadProgress = 0;
  private loadedNow!: () => void;
  /** Settles once everything is loaded and the first picture can be drawn. */
  readonly loaded = new Promise<void>((r) => { this.loadedNow = r; });

  /** One slice of loading (about 14 ms a frame, so the loading screen stays smooth). */
  private loadStep() {
    const end = performance.now() + 14;
    if (this.building && this.world.more) {
      const n = this.world.group.children.length;
      do { this.building = this.world.more(); } while (this.building && performance.now() < end);
      if (this.world.group.children.length !== n) this.shadeWorld();
    } else this.building = false;
    const w = this.world.progress?.() ?? 1;
    this.loadProgress = Math.min(0.96, w * 0.86 + (this.carIn ? 0.1 : 0));
    if (w < 1 || this.building || !this.carIn) return;
    if (!this.warmed) {
      this.matte();
      setPropDetail(this.world.group, this.gfxLevel);
      // Compile every shader now (and draw one frame for the shadow and finishing passes), not mid-race.
      this.warmed = true;
      this.loadProgress = 0.97;
      this.prime(this.scene, true);
      this.draw(this.introT >= 0 ? 0 : 1, 0);
      return;
    }
    this.loading = false;
    this.loadProgress = 1;
    this.loadedNow();
  }

  /**
   * Gets everything under root onto the graphics card now: every shader
   * compiled and (with draw) every mesh and texture uploaded, including what's
   * hidden or off screen. Otherwise each first appearance mid-race (a building
   * coming into view, a far version swapping in, a ghost, the first skid)
   * compiles or uploads right then: a freeze.
   */
  private prime(root: THREE.Object3D, draw = false) {
    const undo: [THREE.Object3D, boolean, boolean][] = [];
    root.traverse((o) => { undo.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
    this.renderer.compile(root, this.camera, this.scene);
    if (draw) this.post.render(this.scene, this.camera, 0);
    for (const [o, v, f] of undo) { o.visible = v; o.frustumCulled = f; }
  }

  /** True while the race-start cutscene is playing. */
  get inIntro() { return this.introT >= 0; }

  /** Ends the cutscene now (no blend). */
  endIntro() {
    if (this.introT < 0) return;
    this.introT = -1;
    this.camInit = false;
    this.setIntroStage("done");
    if (!this.chase) {
      window.removeEventListener("keydown", this.skip);
      window.removeEventListener("pointerdown", this.skip);
    }
  }

  private setIntroStage(s: IntroStage) {
    if (this.introStage === s) return;
    this.introStage = s;
    if (s === "car") play("reveal");
    this.events.onIntro?.(s);
  }

  private resize() {
    const w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.post.setSize(this.canvas.width, this.canvas.height);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const px = this.canvas.height || h;
    this.smoke.setViewHeight(px); this.glow.setViewHeight(px); this.weather.setViewHeight(px);
  }

  start() {
    if (this.raf) return;
    this.last = performance.now();
    let prev = this.last, odd = false;
    const loop = (now: number) => {
      this.raf = requestAnimationFrame(loop);
      // 120 Hz screens: medium and low draw every other refresh, an even 60 fps
      // (half the work, and steadier than missing every few 120 Hz frames).
      this.refresh += (Math.min(50, now - prev) - this.refresh) * 0.1;
      prev = now;
      odd = !odd;
      if (odd && this.refresh < 10 && this.gfxLevel !== "high" && !this.loading) return;
      this.frame(now);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  setPaused(p: boolean) {
    this.paused = p;
    this.audio.setPaused(p);
    this.last = performance.now();
    this.acc = 0;
  }

  /**
   * Shows a ghost replaying these inputs. Replays it once first: if it no
   * longer finishes in the same time (physics changed), there's no ghost.
   */
  setGhost(inputs: Uint8Array | null, ticks = 0): boolean {
    this.drop(this.ghost);
    this.ghost = inputs ? this.makeGhost(inputs, ticks, "pb") : null;
    return this.ghost !== null;
  }

  /** The world-record ghost: gold, with a crown and "name · time" above it. */
  setRecordGhost(inputs: Uint8Array | null, ticks = 0, name = ""): boolean {
    this.drop(this.wr);
    this.wr = inputs ? this.makeGhost(inputs, ticks, "wr", `${name} · ${formatTime(ticks)}`) : null;
    return this.wr !== null;
  }

  /** How much a car faces the camera: 1 head on, -1 seen from behind. */
  private facing(m: CarModel): number {
    const r = m.root, c = this.camera.position;
    const dx = c.x - r.position.x, dz = c.z - r.position.z, d = Math.hypot(dx, dz) || 1;
    const e = r.matrixWorld.elements;
    return (e[8]! * dx + e[10]! * dz) / d;
  }

  private drop(g: Ghost | null) {
    if (g) { this.scene.remove(g.model.root); g.model.dispose(); }
  }

  private makeGhost(inputs: Uint8Array, ticks: number, kind: "pb" | "wr", label = ""): Ghost | null {
    const check = newRace(this.race.track);
    while (check.phase === "countdown") step(check, 0);
    for (const b of inputs) { step(check, b); if (check.phase === "finished") break; }
    if (check.phase !== "finished" || check.finishTicks !== ticks) return null;
    const model = buildCar({ look: kind === "pb" ? this.look : undefined, ghost: kind, label });
    model.root.visible = false;
    this.scene.add(model.root);
    this.prime(model.root);
    const race = newRace(this.race.track);
    const g: Ghost = { inputs, race, splits: check.splits.slice(), finish: check.finishTicks, model, prev: snap(race), cur: snap(race), n: new THREE.Vector3(0, 1, 0) };
    // Catch up with the race if it has already started.
    for (let i = 0; i < this.race.tick; i++) this.stepGhost(g);
    return g;
  }

  /** Another player's car: shown with their look and a name tag. */
  addRemote(email: string, name: string, look: Look | null) {
    if (this.remotes.has(email)) return;
    const model = buildCar({ look: look ?? undefined, label: name });
    model.root.visible = false;
    this.scene.add(model.root);
    this.prime(model.root);
    const s0 = snap(this.race);
    this.remotes.set(email, { model, n: new THREE.Vector3(0, 1, 0), race: null, held: 0, at: 0, prev: s0, cur: s0, off: { x: 0, y: 0, z: 0, yaw: 0 }, name });
  }

  removeRemote(email: string) {
    const r = this.remotes.get(email);
    if (!r) return;
    this.scene.remove(r.model.root);
    r.model.dispose();
    this.remotes.delete(email);
  }

  /**
   * Party races: your place on the grid (two abreast, pole in front) and the
   * number of laps. Sprints line up ahead of the usual start; circuits line
   * up behind the line.
   */
  setGrid(slot: number, of: number, laps: number) {
    const t = this.race.track, road = t.road, sp = t.spawn;
    const row = Math.floor(slot / 2), rows = Math.ceil(of / 2);
    const side = of === 1 ? 0 : slot % 2 ? 1 : -1;
    let at: Spot;
    if (road) {
      const pts = road.strands[0].pts;
      const want = road.lapLen ? road.lapLen - (row + 1) * 7 : (rows - 1 - row) * 7;
      let i = 0;
      while (i < pts.length - 1 && pts[i + 1].s <= want) i++;
      const p = pts[i], lat = side * Math.min(3, p.hw * 0.4);
      at = { x: p.x + p.dz * lat, y: p.y + 0.3, z: p.z - p.dx * lat, yaw: p.yaw };
    } else {
      const f = (rows - 1 - row) * 5.5, lat = side * 3, fx = dsin(sp.yaw), fz = dcos(sp.yaw);
      at = { x: sp.x + fx * f + fz * lat, y: sp.y, z: sp.z + fz * f - fx * lat, yaw: sp.yaw };
    }
    this.race = newRace(road?.lapLen ? { ...t, spawn: at } : startFrom(t, at));
    this.race.laps = road?.lapLen ? laps : 1;
    this.prev = this.cur = snap(this.race);
    this.camYaw = at.yaw;
    this.camInit = false;
    this.netDirty = true;
    this.updateHud();
  }

  /** A packet from another player's game. */
  remotePacket(email: string, data: string) {
    const r = this.remotes.get(email);
    if (!r) return;
    const p = decodeCar(data, this.race.car);
    if (!p) return;
    const was = r.race ? r.cur : null;
    if (!r.race) r.race = newRace(this.race.track);
    applyCar(r.race, p, this.race.tick);
    r.held = p.i;
    r.at = performance.now();
    r.prev = r.cur = snap(r.race);
    // Ease from where it was drawn to where it really is (unless it's far: a respawn).
    if (was && (was.x - r.cur.x) ** 2 + (was.z - r.cur.z) ** 2 < 900) {
      let dy = was.yaw - r.cur.yaw;
      if (dy > Math.PI) dy -= Math.PI * 2;
      if (dy < -Math.PI) dy += Math.PI * 2;
      r.off = { x: r.off.x + was.x - r.cur.x, y: r.off.y + was.y - r.cur.y, z: r.off.z + was.z - r.cur.z, yaw: r.off.yaw + dy };
    } else r.off = { x: 0, y: 0, z: 0, yaw: 0 };
  }

  /** How far along everyone is (for places): you first, then each other player heard from. */
  progress(): Map<string, { dist: number; done: boolean }> {
    const out = new Map<string, { dist: number; done: boolean }>();
    out.set("", this.progressOf(this.race));
    for (const [e, r] of this.remotes) if (r.race) out.set(e, this.progressOf(r.race));
    return out;
  }

  /** Metres from the start (laps included). */
  private progressOf(r: Race): { dist: number; done: boolean } {
    const c = r.car, road = r.track.road;
    let s = 0;
    if (road) {
      const q = roadNear(road, c.x, c.z, 40);
      if (q && q.seg.strand === 0) s = road.strands[0].pts[q.seg.i].s + q.t * q.seg.len;
      const len = road.lapLen;
      // On a circuit, just behind the line at the start counts as before it.
      if (len) s = (s > len / 2 && r.lap === 0 && r.cps.size === 0 ? s - len : s) + r.lap * len;
    } else {
      // Tile maps: the nearest point of the route (about 5 m apart).
      const line = r.track.line;
      let bi = 0, bd = Infinity;
      for (let i = 0; i < line.length; i++) {
        const d = (line[i].x - c.x) ** 2 + (line[i].z - c.z) ** 2 + ((line[i].y - c.y) * 2) ** 2;
        if (d < bd) { bd = d; bi = i; }
      }
      s = bi * 5;
    }
    return { dist: s, done: r.phase === "finished" };
  }

  /** Steps the other cars with you, and pushes you apart from any you touch. */
  private stepRemotes() {
    const now = performance.now(), c = this.race.car;
    for (const r of this.remotes.values()) {
      if (!r.race) continue;
      r.prev = r.cur;
      if (r.race.phase !== "finished") stepRemote(r.race, r.held);
      r.cur = snap(r.race);
      if (now - r.at > REMOTE_STALE || this.race.phase !== "running" || r.race.phase !== "running" || c.loop >= 0 || r.race.car.loop >= 0 || c.pipe >= 0 || r.race.car.pipe >= 0) continue;
      const o = r.race.car;
      if (Math.abs(o.y - c.y) > 2.5) continue;
      // The closest pair of body circles.
      const fx = dsin(c.yaw), fz = dcos(c.yaw), gx = dsin(o.yaw), gz = dcos(o.yaw);
      let bd = (2 * BUMP_R) ** 2, nx = 0, nz = 0;
      for (const a of [-BUMP_AT, BUMP_AT]) for (const b of [-BUMP_AT, BUMP_AT]) {
        const dx = c.x + fx * a - (o.x + gx * b), dz = c.z + fz * a - (o.z + gz * b);
        const d2 = dx * dx + dz * dz;
        if (d2 < bd) { bd = d2; nx = dx; nz = dz; }
      }
      if (nx === 0 && nz === 0) continue;
      const d = Math.sqrt(bd), push = (2 * BUMP_R - d) / 2;
      nx /= d; nz /= d;
      // Each side moves half the overlap; their own game does the same for them.
      c.x += nx * push; c.z += nz * push;
      o.x -= nx * push; o.z -= nz * push;
      const vin = (c.vx - o.vx) * nx + (c.vz - o.vz) * nz;
      if (vin < 0) {
        const j = (-vin * 1.35) / 2;
        c.vx += nx * j; c.vz += nz * j;
        o.vx -= nx * j; o.vz -= nz * j;
        if (-vin > c.hit) c.hit = -vin;
        this.netDirty = true;
      }
    }
  }

  /** Other cars and ghosts: full detail close by, plainer further out, gone behind you or far off. */
  private carLod(m: CarModel): boolean {
    // Placed by its matrix (see pose), not its position.
    const e = m.root.matrix.elements, c = this.camera.position;
    const dx = e[12] - c.x, dz = e[14] - c.z, d = Math.hypot(dx, dz);
    const [full, lite, far] = CAR_LOD[this.gfxLevel];
    if (d > far || (d > 15 && dx * this.view.x + dz * this.view.z < -0.3 * d)) return false;
    m.setDetail(d < full ? 0 : d < lite ? 1 : 2);
    return true;
  }

  private drawRemotes(alpha: number, dt: number) {
    const now = performance.now(), ease = Math.exp(-dt * 7);
    this.camera.getWorldDirection(this.view);
    for (const r of this.remotes.values()) {
      if (!r.race || now - r.at > REMOTE_STALE || r.race.phase === "finished") { r.model.root.visible = false; continue; }
      const A = r.prev, B = r.cur, o = r.off;
      o.x *= ease; o.y *= ease; o.z *= ease; o.yaw *= ease;
      const jump = (A.x - B.x) ** 2 + (A.z - B.z) ** 2 > 400;
      const k = jump ? 1 : alpha;
      let dy = B.yaw - A.yaw;
      if (dy > Math.PI) dy -= Math.PI * 2;
      if (dy < -Math.PI) dy += Math.PI * 2;
      const d = r.drawn ??= { x: 0, y: 0, z: 0, yaw: 0 };
      d.x = A.x + (B.x - A.x) * k + o.x; d.y = A.y + (B.y - A.y) * k + o.y; d.z = A.z + (B.z - A.z) * k + o.z; d.yaw = A.yaw + dy * k + o.yaw;
      this.pose(r.model, r.n, B, jump, d.x, d.y, d.z, d.yaw, dt);
      // Caught by their boulder: flattened where they stopped.
      if (r.race.phase === "crushed") { r.model.root.matrix.scale(this.vx.set(1.3, 0.25, 1.15)); }
      r.model.root.visible = this.carLod(r.model);
      r.model.update(r.race.car.speed, ((r.held & 15) - 7) / 7, dt);
      r.model.setBoost(r.race.car.boosting > 0);
    }
  }

  get hasGhost() { return this.ghost !== null || this.wr !== null; }


  /**
   * Rebuilds a run from its inputs (after a reload). Same inputs, same
   * physics: the car ends up exactly where it was.
   */
  restore(inputs: Uint8Array) {
    this.endIntro();
    this.cutDone = true;
    this.restart();
    while (this.race.phase === "countdown") this.tick(0);
    for (const b of inputs) { this.tick(b); if (this.race.phase !== "running") break; }
    this.prev = this.cur;
    this.camYaw = this.race.car.yaw;
    this.camInit = false;
    this.ev = { hit: 0, land: 0, cp: 0, boost: false, splash: false };
    this.prevBoost = this.race.car.boosting;
  }

  private stepGhost(g: Ghost | null) {
    if (!g) return;
    g.prev = g.cur;
    const r = g.race;
    step(r, r.phase === "running" ? g.inputs[r.inputs.length] ?? 0 : 0);
    g.cur = snap(r);
  }

  /** One simulation step for the race (and the ghost alongside it). */
  private tick(byte: number) {
    this.prev = this.cur;
    const before = this.race.splits.length;
    step(this.race, byte);
    if (this.remotes.size) this.stepRemotes();
    this.cur = snap(this.race);
    // Off the lip at the falls (the chase is over): the leap cinematic, from what the car does now.
    if (!this.fallsDone && this.race.phase === "running" && !this.race.chase && this.chase) {
      this.fallsDone = true; this.fallsT = 0; this.leapP = 0; this.leapRec = []; this.leapBot = { i: 0 };
    }
    if (this.fallsT >= 0 && this.leapRec.length < HZ * 4) this.leapRec.push(this.cur);
    const car = this.race.car;
    if (car.hit > this.ev.hit) this.ev.hit = car.hit;
    if (car.land > this.ev.land) this.ev.land = car.land;
    if (this.race.splits.length > before) this.ev.cp++;
    if (car.boosting === 39 && this.prevBoost < 38) this.ev.boost = true;
    if (car.sink === 1) this.ev.splash = true;
    this.prevBoost = car.boosting;
    this.stepGhost(this.ghost);
    this.stepGhost(this.wr);
    const g = this.ghost;
    if (g && this.race.splits.length > before) {
      const i = this.race.splits.length - 1;
      if (g.splits[i] !== undefined) this.showSplit(this.race.splits[i] - g.splits[i]);
    }
    if (this.race.phase === "finished" && !this.finished) {
      this.finished = true;
      if (g) this.showSplit(this.race.finishTicks - g.finish);
      const c = this.race.car;
      this.fx.start(itemOf("finish", this.look.finish).id as FinishKind, c.x, c.y, c.z);
      this.startCoast();
      this.events.onFinish(this.race.finishTicks, this.race.inputs.slice(), this.race.splits.slice());
    }
    // Multiplayer: send your car when what the others can't foresee changes.
    if (this.onNet) {
      const held = byte & 127, now = performance.now(), r = this.race;
      if (held !== this.netHeld || this.netDirty || (byte & 128) !== 0 || r.phase !== this.netPhase || now - this.netAt > 3000) {
        this.netHeld = held; this.netDirty = false; this.netAt = now; this.netPhase = r.phase;
        this.onNet(() => encodeCar(r));
      }
    }
  }

  private showSplit(d: number) {
    const sign = d < 0 ? "−" : d > 0 ? "+" : "±";
    this.splitText = `${sign}${(Math.abs(d) / HZ).toFixed(3)}`;
    this.splitClass = d < 0 ? "ahead" : d > 0 ? "behind" : "";
    this.splitUntil = this.race.tick + HZ * 2.5;
  }

  /** Back to the start line (keeps the world, so it's instant). */
  restart() {
    this.endIntro();
    this.race = newRace(this.race.track);
    for (const g of [this.ghost, this.wr]) {
      if (!g) continue;
      g.race = newRace(this.race.track);
      g.prev = g.cur = snap(g.race);
    }
    this.splitText = "";
    this.splitUntil = 0;
    this.trail.reset();
    this.fx.stop();
    this.wrTrail.reset();
    this.smoke.clear(); this.glow.clear(); this.skids.clear();
    this.world.breakables.reset();
    this.coast = null; this.slow = 1; this.shake = 0; this.cheer = 0;
    this.ev = { hit: 0, land: 0, cp: 0, boost: false, splash: false };
    this.prevBoost = 0;
    // The stone: the first time it falls off the temple; after that it's already waiting on the road.
    this.wantRestart = false;
    this.cutT = -1; this.fallsT = -1; this.fallsDone = false; this.crushT = -1; this.chaseK = -1;
    this.chase?.reset(this.cutDone);
    this.stopSpectating();
    this.flash.classList.remove("on");
    this.prev = this.cur = snap(this.race);
    this.camYaw = this.race.car.yaw;
    this.camInit = false;
    this.finished = false;
    this.finishAt = 0;
    this.botAt = { i: 0 };
    this.acc = 0;
    this.last = performance.now();
    this.paused = false;
    this.updateHud();
  }

  cycleCamera() {
    this.cam = (this.cam + 1) % CAMS.length;
    this.camInit = false;
    return this.cam;
  }

  private frame(now: number) {
    const dt = Math.min(0.1, Math.max(0, (now - this.last) / 1000));
    this.last = now;
    this.frameMs += ((dt * 1000) - this.frameMs) * 0.05;
    this.controls.pollPad();
    if (this.loading) { this.loadStep(); return; }
    if (this.wantRestart) { this.wantRestart = false; this.restart(); }

    if (!this.paused && this.introT >= 0) {
      if (this.introT === 0) this.setIntroStage("fly");
      this.introT += dt;
      if (this.introT >= FLY && this.introStage === "fly") this.setIntroStage("car");
      if (this.introT >= FLY + REVEAL + BLEND) this.endIntro();
    } else if (!this.paused && this.cutT >= 0) {
      // The boulder cutscene, between "2" and "1": the countdown waits (the race can't tell).
      this.cutT += dt;
      this.chase!.cutStone(this.cutT);
      if (this.cutT >= START_CUT) { this.cutT = -1; this.acc = 0; }
    } else if (!this.paused) {
      this.acc += dt;
      let n = 0;
      while (this.acc >= 1 / HZ && n < 6) {
        // "2" ends: the stone cracks off the temple.
        if (this.chase && !this.cutDone && this.race.phase === "countdown" && this.race.tick === COUNTDOWN - HZ) {
          this.cutDone = true; this.cutT = 0; this.chase.rearm(); this.acc = 0;
          break;
        }
        this.acc -= 1 / HZ;
        n++;
        this.tick(this.input());
      }
      if (n === 6) this.acc = 0; // way behind (tab was busy): don't spiral
    }
    // Resize before drawing: resizing clears the picture, and doing it after
    // the draw showed a black frame (the dark flicker).
    this.adaptResolution(now);
    this.draw(this.paused ? 1 : this.acc * HZ, dt);
  }

  private input(): number {
    if (this.race.phase !== "running") return 0;
    if (this.watchInputs) {
      const i = this.race.inputs.length;
      // Their inputs ran out a second ago and the run hasn't finished: it was set on an older version of the map.
      if (i === this.watchInputs.length + HZ) this.events.onWatchOut?.();
      return this.watchInputs[i] ?? 0;
    }
    if (this.autopilot) return botInput(this.race, this.botAt);
    // Through the leap cinematic the autopilot drives on into the cave (what it does is recorded like any input).
    if (this.fallsT >= 0) return botInput(this.race, this.leapBot);
    const i = this.controls.read();
    // Respawn only on the press, not every step it's held.
    const r = i.respawn && !this.respawnHeld;
    this.respawnHeld = i.respawn;
    return pack({ ...i, respawn: r });
  }

  private tmpM = new THREE.Matrix4();
  private vx = new THREE.Vector3();
  private vy = new THREE.Vector3();
  private vz = new THREE.Vector3();
  private smoothN = new THREE.Vector3(0, 1, 0);
  private tmpV = new THREE.Vector3();
  /** The car between the last two ticks (its way up and way forward too), for drawing and the camera. */
  private tween: Snap = { x: 0, y: 0, z: 0, yaw: 0, nx: 0, ny: 1, nz: 0, loop: false, pipe: false, tx: 0, ty: 0, tz: 0 };

  /** Between two ticks: round a loop or along a wall the car's tilt and heading turn smoothly with it, not in 60 Hz steps. */
  private between(a: Snap, b: Snap, t: number): Snap {
    const v = this.tween;
    Object.assign(v, b);
    if (a.loop !== b.loop || a.pipe !== b.pipe || t >= 1) return v;
    const nx = a.nx + (b.nx - a.nx) * t, ny = a.ny + (b.ny - a.ny) * t, nz = a.nz + (b.nz - a.nz) * t;
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-6) { v.nx = nx / nl; v.ny = ny / nl; v.nz = nz / nl; }
    if (b.loop) {
      const tx = a.tx + (b.tx - a.tx) * t, ty = a.ty + (b.ty - a.ty) * t, tz = a.tz + (b.tz - a.tz) * t;
      const tl = Math.hypot(tx, ty, tz);
      if (tl > 1e-6) { v.tx = tx / tl; v.ty = ty / tl; v.tz = tz / tl; }
    }
    return v;
  }

  private draw(alpha: number, dt: number) {
    let a = this.prev, b = this.cur;
    let jump = (a.x - b.x) ** 2 + (a.z - b.z) ** 2 > 400; // respawned
    let t = jump ? 1 : alpha;
    // The leap cinematic: the car as it was off the lip, in slow motion.
    if (this.fallsT >= 0 && !this.paused) {
      this.fallsT += dt;
      this.leapP += dt * leapRate(this.fallsT);
      const rec = this.leapRec, q = Math.min(rec.length - 1.001, this.leapP * HZ), i = Math.max(0, Math.floor(q));
      if (rec.length > 1) { a = rec[i]; b = rec[i + 1]; t = q - i; jump = false; }
      if (this.fallsT >= LEAP_CUT) this.endLeap();
    }
    let x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
    let dyaw = b.yaw - a.yaw;
    if (dyaw > Math.PI) dyaw -= Math.PI * 2;
    if (dyaw < -Math.PI) dyaw += Math.PI * 2;
    let yaw = a.yaw + dyaw * t;
    const car = this.race.car;

    // Slow motion just after the finish (only the pictures; the run is over).
    if (this.coast) {
      this.slow = Math.min(1, this.slow + dt * (this.slow < 0.3 ? 0.06 : 1.1));
    }
    const sdt = dt * this.slow;
    if (this.coast) ({ x, y, z, yaw } = this.coastStep(sdt));

    this.pose(this.car, this.smoothN, this.between(a, b, t), jump, x, y, z, yaw, dt);
    const steer = this.race.inputs.length ? ((this.race.inputs[this.race.inputs.length - 1] & 15) - 7) / 7 : 0;
    const lastIn = this.race.inputs[this.race.inputs.length - 1] ?? 0;
    const shownSpeed = this.coast ? this.coast.v * 0.15 : car.speed;
    this.car.update(shownSpeed * this.slow, this.coast ? 0 : steer, dt, (lastIn & 32) !== 0 || this.coast !== null);
    this.car.setBoost(car.boosting > 0 && !this.coast);

    // Headlights at night and in tunnels (where it also gets darker for a moment, like eyes adjusting).
    const rd = this.race.track.road;
    const near = rd ? roadNear(rd, x, z, 0.5) : null;
    const tun = near && near.seg.flags & TUN && y < near.seg.ay + 4 ? 1 : 0;
    this.tunK += (tun - this.tunK) * Math.min(1, dt * (tun ? 5 : 2.5));
    this.car.setLights(Math.max(this.night, this.tunK), this.facing(this.car), true);
    this.post.dim = this.tunK * (1 - this.night) * 0.32;
    for (const r of this.remotes.values()) r.model.setLights(this.night, this.facing(r.model));

    // The trail: bright while boosting, softer while drifting or flying.
    const glow = this.coast ? 0 : car.boosting > 0 ? 1 : Math.abs(car.slip) > 4 && car.grounded ? 0.55 : !car.grounded && Math.abs(car.speed) > 20 ? 0.35 : 0;
    this.trailOn += (glow - this.trailOn) * Math.min(1, dt * (glow > this.trailOn ? 12 : 4));
    if (jump) { this.trail.reset(); this.skids.lift(); }
    const sy = Math.sin(yaw), cy = Math.cos(yaw);
    this.trail.update(x - sy * 2.3, y + 0.32, z - cy * 2.3, cy, -sy, this.trailOn, sdt);
    this.fx.update(sdt);

    this.drawRemotes(t, dt);
    // The ghosts.
    for (const gh of [this.ghost, this.wr]) {
      if (!gh) continue;
      const show = gh.race.phase === "running";
      gh.model.root.visible = show;
      if (show) {
        const p = gh.prev, q = gh.cur;
        const gj = (p.x - q.x) ** 2 + (p.z - q.z) ** 2 > 400;
        const tt = gj ? 1 : t;
        let gy = q.yaw - p.yaw;
        if (gy > Math.PI) gy -= Math.PI * 2;
        if (gy < -Math.PI) gy += Math.PI * 2;
        const gx = p.x + (q.x - p.x) * tt, gyy = p.y + (q.y - p.y) * tt, gz = p.z + (q.z - p.z) * tt, gyaw = p.yaw + gy * tt;
        this.pose(gh.model, gh.n, q, gj, gx, gyy, gz, gyaw, dt);
        gh.model.root.visible = this.carLod(gh.model);
        const gi = gh.race.inputs;
        gh.model.update(gh.race.car.speed, gi.length ? ((gi[gi.length - 1] & 15) - 7) / 7 : 0, dt);
        gh.model.setBoost(gh.race.car.boosting > 0);
        // The name only shows for the first and last few seconds, so it does not block the view.
        const tag = gh.model.root.getObjectByName("tag") as THREE.Sprite | undefined;
        if (tag) {
          const rt = raceTicks(gh.race), edge = Math.min(rt, gh.finish - rt);
          const a = Math.max(0, Math.min(1, (TAG_SHOW - edge) / 30));
          tag.visible = a > 0;
          (tag.material as THREE.SpriteMaterial).opacity = a;
        }
        if (gh === this.wr) {
          // The record holder leaves a golden trail and a little glitter.
          if (gj) this.wrTrail.reset();
          const s2 = Math.sin(gyaw), c2 = Math.cos(gyaw);
          const on = Math.min(1, Math.abs(gh.race.car.speed) / 15) * 0.9;
          this.wrTrail.update(gx - s2 * 2.3, gyy + 0.45, gz - c2 * 2.3, c2, -s2, on, sdt);
          if (on > 0.3 && Math.random() < dt * 40) {
            this.glow.emit({ x: gx - s2 * 2.2, y: gyy + 0.6 + Math.random() * 0.6, z: gz - c2 * 2.2, vy: 0.6, spread: 1.2, color: Math.random() < 0.5 ? "#ffe27a" : "#fff6d0", size: 0.22, life: 0.8, alpha: 0.9 });
          }
        }
      } else if (gh === this.wr) this.wrTrail.update(0, -1e4, 0, 1, 0, 0, sdt);
    }
    this.wrTrail.mesh.visible = this.wr !== null;

    // Shadow on the road or the ground below.
    const road = groundAt(this.race.track, x, y + 0.5, z, 0.5);
    const ter = terrainAt(this.race.track, x, z).h;
    const gh = Math.max(road ? road.h : NO_GROUND, ter <= y + 0.5 ? ter : NO_GROUND);
    if (gh > NO_GROUND && y - gh < 25) {
      this.shadow.mesh.visible = true;
      this.shadow.mesh.position.set(x, gh + 0.09, z);
      this.shadow.mesh.rotation.y = yaw;
      const s = 1 + (y - gh) * 0.06;
      this.shadow.mesh.scale.set(s, 1, s);
      // With real sun shadows the blob stays as a soft contact shadow.
      (this.shadow.mesh.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 1 - (y - gh) / 25) * (this.post.shadowSize ? 0.55 : 1);
    } else this.shadow.mesh.visible = false;
    // The car's Blender body arrives after loading (and changes in the garage): keep it casting.
    // New cars (other players, ghosts, bodies that just loaded) get the level's finish too.
    if (this.castTick === 15) this.matte();
    if ((this.castTick = (this.castTick + 1) % 30) === 0 && this.post.shadowSize) {
      this.car.root.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !m.castShadow && !(m.material as THREE.Material).transparent) { m.castShadow = true; m.receiveShadow = true; } });
    }

    this.effects(x, y, z, yaw, road, dt, sdt);
    this.sound(road, dt);

    // Spectating (out of a party race): the same chase camera, behind someone else's car.
    let specSpeed = -1;
    if (this.spec) {
      const rr = this.remotes.get(this.spec);
      // Theirs finished or went quiet: on to someone still racing.
      if (!rr?.race || !rr.drawn || !rr.model.root.visible || rr.race.phase === "crushed") this.spectate(1);
      const rs = this.spec ? this.remotes.get(this.spec) : undefined;
      if (rs?.race && rs.drawn) ({ x, y, z, yaw } = rs.drawn), specSpeed = rs.race.car.speed;
    }
    // Chase camera.
    const c = CAMS[this.cam];
    // Where the camera wants to look: mostly the way the car points, swung part
    // of the way toward the way it's actually going (a drift doesn't fling the
    // view out sideways). Round a loop or upside down on a roof ride the heading
    // flips over the top: the camera holds its own way instead of chasing it.
    const vcar = this.spec ? this.remotes.get(this.spec)?.race?.car : car;
    let aim = yaw;
    if (vcar && this.cam !== 2 && Math.hypot(vcar.vx, vcar.vz) > 6) {
      let slipA = Math.atan2(vcar.vx, vcar.vz) - yaw;
      while (slipA > Math.PI) slipA -= Math.PI * 2;
      while (slipA < -Math.PI) slipA += Math.PI * 2;
      if (Math.abs(slipA) < 1.4) aim = yaw + Math.max(-0.5, Math.min(0.5, slipA * 0.55));
    }
    const hold = !jump && (this.tween.loop || (this.tween.pipe && this.tween.ny < 0.25));
    let dy = aim - this.camYaw;
    while (dy > Math.PI) dy -= Math.PI * 2;
    while (dy < -Math.PI) dy += Math.PI * 2;
    // Smoothing that's the same at any frame rate.
    const ease = (rate: number) => 1 - Math.exp(-dt * rate);
    if (!hold) this.camYaw += dy * ease(this.cam === 2 ? 30 : 6);
    if (jump) this.camYaw = yaw;
    // The car's height, smoothed: bumps in the road don't shake the view, and
    // drops and climbs glide (a spring that catches up faster the further off it is).
    const yGap = y - this.camY;
    this.camY = !this.camInit || jump ? y : this.camY + yGap * ease(this.cam === 2 ? 25 : 7 + Math.min(10, Math.abs(yGap)));
    const cyy = this.cam === 2 ? y : this.camY;
    const fx = Math.sin(this.camYaw), fz = Math.cos(this.camYaw);
    const sp = Math.abs(this.spec ? specSpeed : car.speed);
    const dist = c.dist + (this.cam === 2 ? 0 : sp * 0.025);
    const want = this.vy.set(x - fx * dist, cyy + c.height, z - fz * dist);
    // On a pipe: the same camera, behind and above the car in its own frame (up the wall, on the roof).
    const inPipe = this.tween.pipe && !jump;
    this.pipeK += ((inPipe ? 1 : 0) - this.pipeK) * ease(4);
    if (inPipe) this.pipeT.lerp(this.pipeV.set(this.tween.tx, this.tween.ty, this.tween.tz), ease(this.cam === 2 ? 30 : 7)).normalize();
    else this.pipeT.set(fx, 0, fz);
    const PT = this.pipeT, PN = this.smoothN;
    if (this.pipeK > 0.001) want.lerp(this.pipeV.set(x - PT.x * dist + PN.x * c.height, y - PT.y * dist + PN.y * c.height, z - PT.z * dist + PN.z * c.height), this.pipeK);
    if (!this.camInit || jump) { this.camPos.copy(want); this.camInit = true; }
    else this.camPos.lerp(want, ease(this.cam === 2 ? 40 : 12));
    if (this.cam === 2) this.camPos.copy(want);
    this.camLook.set(x + fx * 6, cyy + c.look, z + fz * 6);
    if (this.pipeK > 0.001) this.camLook.lerp(this.pipeV.set(x + PT.x * 6 + PN.x * c.look, y + PT.y * 6 + PN.y * c.look, z + PT.z * 6 + PN.z * c.look), this.pipeK);
    // Round a loop: behind the car along the loop and above it toward the loop's middle,
    // turning with it, so the camera stays inside the loop instead of cutting through it.
    const inLoop = this.tween.loop && !this.tween.pipe && !jump;
    this.loopK += ((inLoop ? 1 : 0) - this.loopK) * Math.min(1, dt * (inLoop ? 10 : 3));
    if (inLoop) this.loopT.set(this.tween.tx, this.tween.ty, this.tween.tz);
    if (inLoop && this.cam !== 2) {
      const n = this.smoothN, L = this.loopT, d = c.dist * 0.7, h = c.height + 0.4;
      this.camPos.lerp(this.vy.set(x - L.x * d + n.x * h, y - L.y * d + n.y * h, z - L.z * d + n.z * h), Math.min(1, dt * 20));
      this.camLook.set(x + L.x * 6 + n.x * c.look, y + L.y * 6 + n.y * c.look, z + L.z * 6 + n.z * c.look);
    }
    this.upV.set(0, 1, 0).lerp(this.smoothN, Math.max(this.loopK, this.pipeK));
    if (this.upV.lengthSq() > 0.01) this.camera.up.copy(this.upV.normalize());
    if (this.race.phase === "finished") {
      // The finish shot: a low sweep beside the car that cranes up and out
      // into a slow orbit while the celebration plays.
      if (!this.finishAt) this.finishAt = performance.now();
      const k = Math.min(1, (performance.now() - this.finishAt) / 2600);
      const e = 1 - (1 - k) ** 3;
      const o = yaw + Math.PI * 0.35 + (performance.now() - this.finishAt) / 4200;
      const rr = 5.5 + 6 * e;
      this.camPos.set(x + Math.sin(o) * rr, y + 2.1 + 5.5 * e, z + Math.cos(o) * rr);
      this.camLook.set(x, y + 1 - 0.2 * e, z);
    }

    // The cutscenes bend this frame's view only: the chase camera carries on smoothing underneath.
    const cut = this.cutT >= 0 || this.fallsT >= 0;
    if (cut) { this.keepPos.copy(this.camPos); this.keepLook.copy(this.camLook); }
    if (this.cutT >= 0) this.startCamera();
    else if (this.fallsT >= 0) this.leapCamera(x, y, z, dt);
    if (this.introT >= 0) this.introCamera(x, y, z, yaw);
    this.camera.position.copy(this.camPos);
    this.tmpV.copy(this.camLook);
    if (this.introT < 0) {
      // Never inside a grandstand, a tower or a rock: rise over it instead.
      const need = this.camClear(this.camPos);
      this.camLift += (need - this.camLift) * ease(need > this.camLift ? 6 : 1.5);
      this.camera.position.y += this.camLift;
      // In a tunnel: never through its walls or its roof.
      if (!cut) this.keepInTunnel(this.camera.position);
      if (this.shake > 0.002) {
        // A short shake for hits and hard landings: a quick smooth wobble, not frame-to-frame noise.
        const k = this.shake * 0.5, w = performance.now() / 1000;
        this.camera.position.x += Math.sin(w * 31) * k; this.camera.position.y += Math.sin(w * 37 + 1.3) * k * 0.7; this.camera.position.z += Math.sin(w * 29 + 2.1) * k;
        this.tmpV.y += Math.sin(w * 23 + 0.7) * k * 0.3;
      }
    }
    this.shake *= Math.exp(-dt * 7);
    this.camera.lookAt(this.tmpV);
    if (cut) { this.camPos.copy(this.keepPos); this.camLook.copy(this.keepLook); }
    // Tall (portrait) screens get a wider view so the road ahead stays visible.
    const tall = Math.max(0, 1.3 - this.camera.aspect) * 30;
    const fov = Math.min(100, c.fov + tall + Math.min(14, sp * 0.16) + (car.boosting > 0 ? 6 : 0));
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * ease(4);
      this.camera.updateProjectionMatrix();
    }
    const sky = this.world.group.getObjectByName("sky");
    if (sky) sky.position.copy(this.camera.position);
    this.weather.update(dt, this.camera.position);
    if (this.storm) this.lightning(dt);

    this.camera.getWorldDirection(this.camDir);
    this.sun.update(this.vx.set(x, y, z), this.camDir, this.post.sunDir);
    this.post.render(this.scene, this.camera, dt);
    if (this.wantPicture && ((this.introT < 0 && performance.now() - this.born > 2500) || (this.introT > FLY * 0.55 && this.introT < FLY))) this.takePicture();
    this.updateHud();
  }

  /** Copies the frame just drawn (still in the canvas this task) into a 480×270 JPEG. */
  private takePicture() {
    this.wantPicture = false;
    try {
      const W = 480, H = 270, src = this.canvas;
      const c = document.createElement("canvas");
      c.width = W; c.height = H;
      const g = c.getContext("2d");
      if (!g || !src.width || !src.height) return;
      const k = Math.max(W / src.width, H / src.height), w = W / k, h = H / k;
      g.drawImage(src, (src.width - w) / 2, (src.height - h) / 2, w, h, 0, 0, W, H);
      const jpeg = c.toDataURL("image/jpeg", 0.78);
      if (jpeg.startsWith("data:image/jpeg")) this.events.onPicture?.(jpeg);
    } catch { /* no picture this time */ }
  }

  /** The engine, tyres, wind and the world's own sound, from the car as it is now. */
  private sound(road: ReturnType<typeof groundAt>, dt: number) {
    const car = this.race.car, r = this.race;
    const lastIn = r.inputs[r.inputs.length - 1] ?? 0;
    // On the grid the gas still revs the engine (the race ignores it).
    const gas = r.phase === "countdown" ? this.introT < 0 && !this.autopilot && this.controls.read().gas : (lastIn & 16) !== 0;
    let surface: Surface = "asphalt";
    if (car.offroad) {
      const b = this.map.biome;
      surface = b === "baja" || b === "desert" || b === "canyon" || b === "miami" ? "sand" : b === "glacier" ? "ice" : "grass";
    } else {
      const sg = (road as { seg?: { surf?: string } } | null)?.seg;
      const sf = sg?.surf;
      surface = sf === "dirt" || sf === "ice" || sf === "metal" || sf === "sand" ? sf : road?.ice ? "ice" : "asphalt";
    }
    const sp = this.race.track.spawn;
    const fromStart = Math.min(Math.hypot(car.x - sp.x, car.z - sp.z), this.finished ? 0 : 1e9);
    this.audio.update({
      speed: this.coast ? this.coast.v : car.speed, slip: this.coast ? 0 : car.slip,
      gas, brake: (lastIn & 32) !== 0, grounded: this.coast ? true : car.grounded, boosting: car.boosting > 0,
      surface, phase: this.coast || this.finished ? "finished" : r.phase, fromStart, scrape: this.ev.hit,
    }, dt);
  }

  /** Smoke, dust, tyre marks, sparks, breakables, the crowd: everything that's only for show. */
  private effects(x: number, y: number, z: number, yaw: number, road: ReturnType<typeof groundAt>, dt: number, sdt: number) {
    const car = this.race.car;
    const ev = this.ev;
    const running = this.race.phase === "running";
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
    const sp = this.coast ? this.coast.v : Math.abs(car.speed);
    const pal = GROUND[this.biomeId];
    // Hits: sparks off the bodywork, a thump and a shake.
    if (ev.hit > 4 && running) {
      const k = Math.min(1, ev.hit / 35);
      const side = Math.random() < 0.5 ? -1 : 1;
      for (let i = 0; i < 6 + k * 26; i++) {
        this.glow.emit({ x: x + rx * side * 1.0 + fx * (Math.random() * 3 - 1), y: y + 0.5, z: z + rz * side * 1.0 + fz * (Math.random() * 3 - 1), vx: car.vx * 0.4 + rx * side * 4, vy: 3 + Math.random() * 5, vz: car.vz * 0.4 + rz * side * 4, spread: 9, color: Math.random() < 0.6 ? "#ffcf6a" : "#ff7a2a", size: 0.16, life: 0.45 + Math.random() * 0.3, gravity: 22, drag: 1 });
      }
      const now = performance.now();
      // Scraping along a wall hits every step: one shake, then only for a fresh, harder knock.
      if (now - this.hitShakeAt > 400) { this.shake = Math.max(this.shake, 0.2 + k * 0.5); this.hitShakeAt = now; }
      // A real crash for a big hit; knocks and thumps for the rest.
      if (now - this.hitSoundAt > 140) { play(ev.hit > 22 ? "crash" : "impact", k); this.hitSoundAt = now; }
    }
    // Into the water: a splash, then the picture goes under.
    if (ev.splash) {
      const sea = this.race.track.road?.land.sea ?? y;
      const k = Math.min(1, Math.hypot(car.vx, car.vy, car.vz) / 40);
      for (let i = 0; i < 40 + k * 50; i++) {
        const a = Math.random() * Math.PI * 2, r = Math.random();
        this.smoke.emit({ x: x + Math.cos(a) * r * 2, y: sea + 0.2, z: z + Math.sin(a) * r * 2, vx: Math.cos(a) * (2 + 6 * r) + car.vx * 0.2, vy: 6 + Math.random() * (8 + 10 * k), vz: Math.sin(a) * (2 + 6 * r) + car.vz * 0.2, spread: 2, color: i % 3 ? "#e8f6ff" : "#9fd6ef", size: 0.5 + Math.random() * 0.6, grow: 1.6, life: 0.9 + Math.random() * 0.6, alpha: 0.85, gravity: 20, drag: 0.6 });
      }
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        this.smoke.emit({ x, y: sea + 0.1, z, vx: Math.cos(a) * 7, vy: 0.3, vz: Math.sin(a) * 7, color: "#ffffff", size: 1.2, grow: 3, life: 1.2, alpha: 0.5, drag: 2.4 });
      }
      this.shake = Math.max(this.shake, 0.3 + k * 0.4);
      play("land", 1);
      ev.land = 0;
    }
    const wk = car.sink > 0 ? Math.min(1, car.sink / 32) : 0;
    if (wk !== this.waterK) { this.waterK = wk; this.water.style.opacity = String(wk); }
    // Hard landings: a puff of whatever is underfoot.
    if (ev.land > 7 && running) {
      const k = Math.min(1, ev.land / 30);
      const col = car.offroad ? pal.flat : this.biomeId === "city" ? "#9a98b8" : "#d8d0c4";
      for (let i = 0; i < 10 + k * 16; i++) {
        const a = Math.random() * Math.PI * 2;
        this.smoke.emit({ x: x + Math.cos(a) * 1.2, y: y + 0.3, z: z + Math.sin(a) * 1.6, vx: Math.cos(a) * (3 + 5 * k), vy: 0.8, vz: Math.sin(a) * (3 + 5 * k), color: col, size: 0.9, grow: 3, life: 0.9 + k * 0.6, alpha: 0.4 + 0.2 * k, drag: 2.2 });
      }
      this.shake = Math.max(this.shake, 0.15 + k * 0.45);
      play("land", k);
    }
    // Checkpoints: a ring of light from the arch and a chime.
    if (ev.cp) {
      const acc = BIOMES[this.map.biome].accent;
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        this.glow.emit({ x: x + fx * 3, y: y + 4.5 + Math.sin(a) * 4, z: z + fz * 3, vx: rx * Math.cos(a) * 9 + car.vx * 0.6, vy: Math.sin(a) * 9, vz: rz * Math.cos(a) * 9 + car.vz * 0.6, color: i % 3 ? acc : "#ffffff", size: 0.34, life: 0.6, drag: 2.5 });
      }
      play("checkpoint");
      const chip = this.hud.cps?.parentElement;
      if (chip) { chip.classList.remove("hx-cp-flash"); void chip.offsetWidth; chip.classList.add("hx-cp-flash"); }
    }
    if (ev.boost) play("boost");
    this.ev = { hit: 0, land: 0, cp: 0, boost: false, splash: false };
    const boosting = car.boosting > 0 && running;
    if (boosting !== this.boostClass) { this.boostClass = boosting; this.canvas.parentElement?.classList.toggle("hx-boosting", boosting); }
    if (boosting && Math.random() < dt * 50) {
      this.glow.emit({ x: x - fx * 2.5 + (Math.random() - 0.5), y: y + 0.5, z: z - fz * 2.5 + (Math.random() - 0.5), vx: car.vx * 0.5, vy: 1, vz: car.vz * 0.5, spread: 3, color: "#ffb84a", size: 0.14, life: 0.35 });
    }

    // Tyres on the surface: marks, smoke, dust, spray.
    const grounded = this.coast ? true : car.grounded;
    if (grounded && (running || this.coast)) {
      const off = !this.coast && car.offroad;
      const ice = !off && road?.ice === true;
      const slipK = this.coast ? Math.min(1, this.coast.v / 20) : Math.max(0, Math.min(1, (Math.abs(car.slip) - 2.5) / 6));
      const lastIn = this.race.inputs[this.race.inputs.length - 1] ?? 0;
      const brakeK = (lastIn & 32) && car.speed > 10 ? 0.7 : 0;
      const driftK = car.drift > 0.4 && sp > 12 ? car.drift * 0.8 : 0;
      const k = this.coast ? slipK : Math.max(slipK, brakeK, driftK);
      const wheels: [number, number][] = off ? [[-0.85, -1.35], [0.85, -1.35], [-0.85, 1.35], [0.85, 1.35]] : [[-0.85, -1.35], [0.85, -1.35]];
      const rain = this.biomeId === "city";
      wheels.forEach(([u, w], n) => {
        const wx = x + rx * u + fx * w, wz = z + rz * u + fz * w;
        if (off) {
          const deep = Math.min(1, sp / 20) * 0.45 + slipK * 0.35;
          this.skids.mark(n, wx, y, wz, rx, rz, 0.42, deep, pal.bank);
          if (n < 2 && sp > 5 && Math.random() < dt * 30 * Math.min(1, sp / 25)) {
            this.smoke.emit({ x: wx, y: y + 0.3, z: wz, vx: car.vx * 0.25, vy: 1.4, vz: car.vz * 0.25, spread: 2.5, color: this.biomeId === "glacier" ? "#ffffff" : pal.flat, size: 0.9, grow: 3.2, life: 1.1, alpha: 0.35 + 0.25 * Math.min(1, sp / 30), drag: 1.6 });
          }
        } else if (ice) {
          this.skids.mark(n, wx, y, wz, rx, rz, 0.22, k * 0.5, "#e8f6ff");
          if (k > 0.2 && Math.random() < dt * 40) this.glow.emit({ x: wx, y: y + 0.2, z: wz, vx: -fx * 3 + car.vx * 0.3, vy: 2.5, vz: -fz * 3 + car.vz * 0.3, spread: 4, color: "#e8f8ff", size: 0.16, life: 0.5, gravity: 9 });
        } else {
          this.skids.mark(n, wx, y, wz, rx, rz, 0.32, k * 0.6, "#0b0b0e");
          if (k > 0.25 && Math.random() < dt * 34 * k) {
            this.smoke.emit({ x: wx, y: y + 0.35, z: wz, vx: car.vx * 0.15, vy: 0.9, vz: car.vz * 0.15, spread: 1.2, color: rain ? "#a8a9c4" : "#dcdce2", size: 0.9, grow: 3.6, life: 1.5, alpha: 0.32 * k + 0.08, drag: 1.4 });
          }
          // Spray off wet roads.
          if (rain && sp > 18 && Math.random() < dt * 22) this.smoke.emit({ x: wx - fx * 0.5, y: y + 0.3, z: wz - fz * 0.5, vx: car.vx * 0.5, vy: 1.2, vz: car.vz * 0.5, spread: 2, color: "#b9c6e6", size: 0.6, grow: 2.4, life: 0.55, alpha: 0.2 });
        }
      });
    } else {
      this.skids.lift();
    }
    // Raindrops splashing on the road around you.
    if (this.biomeId === "city") {
      for (let i = 0; i < 3; i++) {
        if (Math.random() > dt * 60) continue;
        const px = x + (Math.random() - 0.5) * 26 + fx * 8, pz = z + (Math.random() - 0.5) * 26 + fz * 8;
        const g = groundAt(this.race.track, px, y + 4, pz, 8);
        if (g) this.glow.emit({ x: px, y: g.h + 0.05, z: pz, vy: 1.8, spread: 1.6, color: "#9fb4e8", size: 0.1, life: 0.22, gravity: 14, alpha: 0.5 });
      }
    }

    // Knocking things over (only your own car, never the ghosts).
    if (running || this.coast) {
      const vx = this.coast ? this.coast.dx * this.coast.v : car.vx, vz = this.coast ? this.coast.dz * this.coast.v : car.vz;
      this.smashes.length = 0;
      this.world.breakables.hit(x, y, z, vx, vz, this.smashes);
      for (const s of this.smashes) {
        for (let i = 0; i < 10 + s.hard * 14; i++) this.smoke.emit({ x: s.x, y: s.y, z: s.z, vx: vx * 0.35, vy: 3 + Math.random() * 4, vz: vz * 0.35, spread: 7, color: s.color, size: 0.22, life: 0.9, alpha: 0.95, gravity: 18, drag: 0.8 });
        if (s.sound === "snow") this.smoke.burst(10, { x: s.x, y: s.y, z: s.z, vx: vx * 0.2, vy: 1.5, vz: vz * 0.2, spread: 4, color: "#ffffff", size: 1, grow: 2.5, life: 1, alpha: 0.5, drag: 2 });
        if (s.sound === "metal") this.glow.burst(12, { x: s.x, y: s.y + 1, z: s.z, vy: 3, spread: 8, color: "#dff1ff", size: 0.14, life: 0.4, gravity: 20 });
        // Big scenery smashed over the void: chunks of it tumble away, and a flash.
        if (s.hard > 1.2) {
          for (let i = 0; i < 18; i++) this.smoke.emit({ x: s.x, y: s.y + 1, z: s.z, vx: vx * 0.5, vy: 2 + Math.random() * 6, vz: vz * 0.5, spread: 12, color: s.color, size: 0.7, life: 1.6, alpha: 1, gravity: 9, drag: 0.3 });
          this.glow.burst(10, { x: s.x, y: s.y + 1.5, z: s.z, vy: 2, spread: 14, color: "#ffffff", size: 0.3, life: 0.35, gravity: 4 });
        }
        play(`smash-${s.sound}`, s.hard);
        this.shake = Math.max(this.shake, 0.12 + s.hard * 0.25);
      }
    }
    if (this.chase) this.chaseFx(x, y, z, dt);
    this.world.breakables.update(sdt);
    // The crowd jumps at the start and goes wild at the finish.
    const want = this.race.phase === "finished" ? 1 : this.race.phase === "countdown" || (running && this.race.tick - COUNTDOWN < 150) ? 0.45 : 0;
    this.cheer = want;
    this.world.update(sdt, this.cheer, this.camera);
    // Sun shafts through the canopy dazzle for a moment.
    if (this.world.glare) this.post.flash = this.world.glare() * 0.9;
    this.smoke.update(sdt);
    this.glow.update(sdt);
    this.skids.update();
  }

  /** How far the camera must rise to be clear of any solid prop it's in (0 when clear). */
/** Keeps a camera point inside the tunnel it's in: between its walls and under its arch. */
  private keepInTunnel(p: THREE.Vector3) {
    const rd = this.race.track.road;
    if (!rd) return;
    const q = roadNear(rd, p.x, p.z, 8);
    if (!q || !(q.seg.flags & TUN)) return;
    const sg = q.seg, hw = sg.hw0 + (sg.hw1 - sg.hw0) * q.t, floor = sg.ay + (sg.by - sg.ay) * q.t;
    // Over the hill the tunnel runs under: not in it.
    if (p.y < floor - 1 || p.y > floor + 12 + hallRise(tunnelInto(rd, sg.strand, sg.i))) return;
    const lim = hw + TUN_OUT - 0.7;
    const lat = Math.max(-lim, Math.min(lim, q.lat));
    if (lat !== q.lat) { p.x += -sg.fz * (lat - q.lat); p.z += sg.fx * (lat - q.lat); }
    // The arch: walls 5.2 m high, rounding over to 8.4 m in the middle. A jungle
    // cave is an oval 8.5 m high, and higher in the hall at its way in.
    const u = lat / (hw + TUN_OUT);
    const arch = Math.sqrt(Math.max(0, 1 - u * u));
    const roof = (this.biomeId === "jungle" ? floor + 8.2 * arch + hallRise(tunnelInto(rd, sg.strand, sg.i)) : floor + 5.2 + 3.2 * arch) - 0.7;
    if (p.y > roof) p.y = Math.max(floor + 1.2, roof);
  }

  private camClear(p: THREE.Vector3): number {
    const list = propsOf(this.race.track).cells.get(key(Math.round(p.x / CELL), Math.round(p.z / CELL)));
    if (!list) return 0;
    let lift = 0;
    for (const s of list) {
      let dx = p.x - s.x, dz = p.z - s.z;
      const m = 1.2;
      if (s.fx !== undefined && s.fz !== undefined) { const lx = dx * s.fz - dz * s.fx; dz = dx * s.fx + dz * s.fz; dx = lx; }
      const inside = s.box ? Math.abs(dx) < s.a + m && Math.abs(dz) < s.b + m : (dx / (s.a + m)) ** 2 + (dz / (s.b + m)) ** 2 < 1;
      if (inside && p.y < s.top + 1.5 && s.top - p.y < 14) lift = Math.max(lift, s.top + 1.5 - p.y);
    }
    return lift;
  }

  /** The car's last moments after the line: it slides sideways to a stop before the road ends. */
  private startCoast() {
    const car = this.race.car;
    const v = Math.sqrt(car.vx * car.vx + car.vz * car.vz);
    if (v < 0.5) return;
    const tr = this.race.track;
    let room: number;
    if (tr.road) {
      // Whatever's left of the road past the line.
      const f = tr.road.finish;
      const past = (car.x - f.x) * f.fx + (car.z - f.z) * f.fz;
      room = Math.max(6, tr.road.runout - past - 6);
    } else {
      const fin = tr.pieces[tr.pieces.length - 1];
      room = Math.max(4, CELL / 2 - 4 - local(fin, car.x, car.z).w);
    }
    this.coast = {
      x: car.x, y: car.y, z: car.z, yaw: car.yaw, yaw0: car.yaw,
      dx: car.vx / v, dz: car.vz / v, v, v0: v, dec: (v * v) / (2 * room),
      spin: car.slip !== 0 ? (car.slip > 0 ? -1 : 1) : Math.random() < 0.5 ? -1 : 1,
    };
    this.slow = 0.22;
    this.flash.classList.remove("on"); void this.flash.offsetWidth; this.flash.classList.add("on");
    this.shake = 0.35;
    play("finish");
  }

  private coastStep(dt: number) {
    const c = this.coast!;
    c.v = Math.max(0, c.v - c.dec * dt);
    c.x += c.dx * c.v * dt; c.z += c.dz * c.v * dt;
    const g = groundAt(this.race.track, c.x, c.y + 1, c.z, 1.5);
    if (g) c.y = g.h;
    const k = 1 - c.v / c.v0;
    const e = k * k * (3 - 2 * k);
    c.yaw = c.yaw0 + c.spin * 1.25 * e;
    return { x: c.x, y: c.y, z: c.z, yaw: c.yaw };
  }

  /**
   * The boulder, every frame: on its timetable (rolling on after a crush),
   * smashing through things, the rumble as it closes in, the leap at the
   * waterfall and what happens when it catches you.
   */
  private chaseFx(x: number, y: number, z: number, dt: number) {
    const ch = this.chase!, r = this.race;
    if (r.phase === "running") this.chaseK = r.tick - COUNTDOWN + this.acc * HZ;
    else if (r.phase === "crushed" || this.chaseK >= 0) this.chaseK += dt * HZ;
    if (this.fallsT >= 0) ch.leap(this.leapP, dt * leapRate(this.fallsT));
    else if (this.cutT < 0) ch.update(r.phase === "countdown" ? r.tick - COUNTDOWN + this.acc * HZ : this.chaseK, dt, this.world.breakables, this.cutDone);
    const ev = ch.ev, P = ch.pos;
    const far = Math.hypot(P.x - x, P.y - y, P.z - z);
    for (const s of ev.smashes) {
      for (let i = 0; i < 16; i++) this.smoke.emit({ x: s.x, y: s.y + 1, z: s.z, vx: (Math.random() - 0.5) * 6, vy: 4 + Math.random() * 7, vz: (Math.random() - 0.5) * 6, spread: 9, color: s.color, size: 0.5, life: 1.4, alpha: 1, gravity: 14, drag: 0.4 });
      play(`smash-${s.sound}`, Math.max(0.2, 1 - far / 160));
    }
    // The rumble: loud as it closes in, and through the cutscene.
    const rum = this.cutT >= 0 ? (this.cutT > 1.3 ? 0.8 : 0.3) : r.phase === "running" && r.chase ? Math.max(0, 1 - far / 140) : r.phase === "crushed" ? 0.6 * Math.max(0, 1 - this.crushT / 2) : 0;
    this.audio.rumble(rum);
    if (ev.crack) {
      // Stone grinding on stone, dust off the temple.
      this.shake = Math.max(this.shake, 0.35);
      this.audio.thunder(0.5);
      play("smash-metal", 0.4);
      this.smoke.burst(24, { x: P.x, y: P.y - 4, z: P.z, vy: 1.5, spread: 10, color: "#b9ab92", size: 2.2, grow: 2.5, life: 1.6, alpha: 0.6, drag: 1.5 });
    }
    if (ev.impact || ev.land) {
      const k = Math.max(0.15, 1 - far / 140);
      this.shake = Math.max(this.shake, 0.9 * k);
      this.audio.thunder(k);
      play("smash-wood", k);
      this.smoke.burst(30, { x: P.x, y: P.y - 4, z: P.z, vy: 2.5, spread: 16, color: "#a8987a", size: 2.6, grow: 3, life: 1.8, alpha: 0.7, drag: 1.2 });
      for (let i = 0; i < 20; i++) this.smoke.emit({ x: P.x, y: P.y - 3, z: P.z, vx: (Math.random() - 0.5) * 18, vy: 5 + Math.random() * 9, vz: (Math.random() - 0.5) * 18, spread: 4, color: "#6e6458", size: 0.6, life: 1.6, alpha: 1, gravity: 20, drag: 0.2 });
    }
    // Dust thrown up behind it as it rolls (thinned out far away, and on slower phones).
    if (ev.dust > 0 && far < 240) {
      const rate = ev.dust * dt * (this.post.gfx === "low" ? 14 : 34), n = Math.floor(rate) + (Math.random() < rate % 1 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const ang = Math.random() * Math.PI * 2, rr = ch.ch_r * (0.4 + Math.random() * 0.5);
        this.smoke.emit({ x: P.x + Math.cos(ang) * rr, y: P.y - ch.ch_r * 0.85 + Math.random(), z: P.z + Math.sin(ang) * rr, vy: 1.2 + Math.random() * 1.5, spread: 3.5, color: Math.random() < 0.5 ? "#b6a37f" : "#9d8b6b", size: 2 + Math.random() * 1.6, grow: 3.5, life: 1.6 + Math.random(), alpha: 0.4, drag: 1.4 });
      }
    }
    if (ev.curtain) {
      // Into the falling water: spray thrown back off it.
      const F = ch.falls;
      for (let i = 0; i < 46; i++) this.smoke.emit({ x: P.x + F.dx * ch.ch_r * 0.8 + (Math.random() - 0.5) * 8, y: P.y + (Math.random() - 0.2) * 8, z: P.z + F.dz * ch.ch_r * 0.8 + (Math.random() - 0.5) * 8, vx: -F.dx * (6 + Math.random() * 10), vy: 2 + Math.random() * 9, vz: -F.dz * (6 + Math.random() * 10), spread: 5, color: i % 3 ? "#f2fbfc" : "#bfe1e2", size: 0.8 + Math.random(), grow: 1.5, life: 1.4, alpha: 0.85, gravity: 12, drag: 0.5 });
      this.smoke.burst(14, { x: P.x + F.dx * ch.ch_r, y: P.y, z: P.z + F.dz * ch.ch_r, vy: 1, spread: 8, color: "#eef8f8", size: 4, grow: 3, life: 2, alpha: 0.4, drag: 1 });
      play("smash-snow", 0.8);
    }
    if (ev.splash) {
      // Into the lake: a column of water, the drops falling back, and a cloud of spray.
      const F = ch.falls;
      for (let i = 0; i < 90; i++) {
        const ang = Math.random() * Math.PI * 2, out = 3 + Math.random() * 9;
        this.smoke.emit({ x: P.x + Math.cos(ang) * ch.ch_r * 0.7, y: F.floor + 0.5, z: P.z + Math.sin(ang) * ch.ch_r * 0.7, vx: Math.cos(ang) * out, vy: 9 + Math.random() * 20, vz: Math.sin(ang) * out, spread: 3, color: i % 4 ? "#f4fbfc" : "#9fcfcf", size: 0.7 + Math.random() * 1.1, grow: 0.8, life: 1.6 + Math.random() * 0.8, alpha: 0.95, gravity: 22, drag: 0.15 });
      }
      this.smoke.burst(36, { x: P.x, y: F.floor + 3, z: P.z, vy: 5, spread: 18, color: "#eaf6f6", size: 4.5, grow: 4, life: 2.8, alpha: 0.5, drag: 1 });
      play("smash-snow", 1);
      this.audio.thunder(1);
    }
    // The waterfall's foot: mist when you're near.
    if (Math.hypot(ch.falls.x - x, ch.falls.z - z) < 260 && Math.random() < dt * 30) {
      const F = ch.falls, lat = (Math.random() - 0.5) * 28;
      this.smoke.emit({ x: F.x - F.dz * lat - F.dx * 3, y: F.floor + 1 + Math.random() * 4, z: F.z + F.dx * lat - F.dz * 3, vy: 2.5, spread: 3, color: "#eef8f8", size: 3.5, grow: 2, life: 2.4, alpha: 0.35, drag: 0.6 });
    }
    const on = r.phase === "running" && r.chase !== null && this.fallsT < 0;
    if (on) {
      // Closing in: the ground shakes more the nearer it is.
      const k = Math.max(0, 1 - far / 90);
      this.shake = Math.max(this.shake, k * k * 0.5);
    }
    if (this.stoneEl && this.dangerEl) {
      const m = Math.max(0, Math.round(far - ch.ch_r));
      const shown = on ? String(m) : "";
      if (shown !== this.stoneShown) {
        this.stoneShown = shown;
        this.stoneEl.classList.toggle("on", on);
        if (on) {
          (this.stoneEl.lastChild as HTMLElement).textContent = `${m} m`;
          const k = Math.max(0, Math.min(1, 1 - m / 100));
          (this.stoneEl.querySelector("i") as HTMLElement).style.transform = `scaleX(${k.toFixed(3)})`;
          this.stoneEl.classList.toggle("near", m < 35);
        }
      }
      const d = on ? Math.max(0, Math.min(1, 1 - (far - ch.ch_r) / 45)) : r.phase === "crushed" ? 1 : 0;
      this.dangerEl.style.opacity = (d * (0.75 + 0.25 * Math.sin(performance.now() / 90))).toFixed(2);
    }
    // Caught.
    if (r.phase === "crushed" && this.crushT < 0) {
      this.crushT = 0;
      this.shake = 1.2;
      this.flash.classList.remove("on"); void this.flash.offsetWidth; this.flash.classList.add("on");
      play("smash-metal", 1);
      this.events.onCrushed?.();
    }
    if (this.crushT >= 0) {
      this.crushT += dt;
      // Flattened.
      const f = Math.max(0.25, 1 - this.crushT * 6);
      // (The car's placed by its matrix each frame: squash that.)
      this.car.root.matrix.scale(this.tmpV3.set(1 + (1 - f) * 0.3, f, 1 + (1 - f) * 0.15));
      // Solo: back to the start after a moment (a party has you watch the others).
      if (this.crushT > 2.4 && !this.onNet) this.wantRestart = true;
      if (this.crushT > 2.4 && this.onNet && !this.specEl) this.startSpectating();
    }
    // Music: tense while it's after you, calm once you're through the falls (on the leap itself).
    const mood = r.chase || r.phase === "crushed" || r.phase === "countdown" ? "chase" : "calm";
    if (mood !== this.mood) { this.mood = mood; setMusic(mood); }
    // Through the falls: the leap cutscene, once the chase is over.
  }

  /** The players you can watch: still racing (or, when none are, anyone you can see). */
  private watchable(): string[] {
    const now = performance.now();
    const seen = [...this.remotes].filter(([, r]) => r.race && now - r.at < REMOTE_STALE);
    const racing = seen.filter(([, r]) => r.race!.phase === "running" || r.race!.phase === "countdown");
    return (racing.length ? racing : seen).map(([e]) => e);
  }

  private startSpectating() {
    const el = this.specEl = document.createElement("div");
    el.className = "hx-spec";
    el.innerHTML = '<button type="button" aria-label="Previous player">‹</button><span><small>OUT · WATCHING</small><b></b></span><button type="button" aria-label="Next player">›</button>';
    const [prev, next] = el.querySelectorAll("button");
    prev.addEventListener("click", () => this.spectate(-1));
    next.addEventListener("click", () => this.spectate(1));
    this.canvas.parentElement?.append(el);
    window.addEventListener("keydown", this.specKeys);
    this.spectate(0);
  }

  /** Watch the next (1), previous (-1) or any (0) other player. */
  spectate(dir: number) {
    const list = this.watchable();
    if (!list.length) { this.spec = null; this.specName("Nobody left racing"); return; }
    const i = this.spec ? list.indexOf(this.spec) : -1;
    const n = i < 0 ? 0 : (i + dir + list.length) % list.length;
    if (list[n] !== this.spec) { this.spec = list[n]; this.camInit = false; }
    this.specName(this.remotes.get(this.spec!)?.name ?? "");
  }

  private specName(t: string) { const b = this.specEl?.querySelector("b"); if (b && b.textContent !== t) b.textContent = t; }

  private stopSpectating() {
    this.spec = null;
    this.specEl?.remove(); this.specEl = null;
    window.removeEventListener("keydown", this.specKeys);
  }

  /**
   * The countdown cutscene: low beside the road under the temple, looking up
   * as the stone cracks loose; with it as it tips and falls; running ahead of
   * it as it bounces and rolls down at you; then past the car, the stone
   * coming down the road behind it, and back to the chase camera.
   */
  private startCamera() {
    const t = this.cutT, ch = this.chase!, P = ch.pos;
    // A spot by the road (m along it, m to the right, m over the ground).
    const at = (along: number, right: number, up: number, out: THREE.Vector3) => {
      ch.at(along, out);
      const p0 = this.race.track.road!.strands[0].pts[0];
      out.x += p0.dz * right; out.z -= p0.dx * right;
      out.y = Math.max(out.y, terrainAt(this.race.track, out.x, out.z).h) + up;
      return out;
    };
    // The stone's distance along the road (it rolls straight down it).
    const sp = this.race.track.road!.strands[0].pts[0];
    const ss = (P.x - sp.x) * sp.dx + (P.z - sp.z) * sp.dz;
    const A = at(-70, 9, 2.2, this.tmpV2).addScaledVector(this.tmpV3.set(sp.dx, 0, sp.dz), -3 * ease3(t / 1.2));
    const B = at(-62, 12, 3.5, this.tmpV3);
    const mAB = ease3((t - 1.1) / 0.9);
    const cam = this.cutPos.copy(A).lerp(B, mAB);
    // Running backwards down the road ahead of it, low.
    const C = at(Math.min(ss + 19, -30), 7, 1.6, this.tmpV4);
    cam.lerp(C, ease3((t - 2.3) / 0.7));
    // Past the car: the stone coming down behind it.
    const D = at(12, -3, 5, this.tmpV4);
    cam.lerp(D, ease3((t - 3.2) / 0.6));
    const look = this.cutLook.copy(P);
    look.y += 1 - 2.5 * ease3((t - 2.3) / 0.7);
    // At the start: slide from the chase camera into the shot; at the end back out.
    const into = ease3(t / 0.6);
    const out = ease3((t - (START_CUT - 1)) / 1);
    const k = into * (1 - out);
    this.camPos.lerp(cam, k);
    this.camLook.lerp(look, k);
  }

  /**
   * The leap at the falls, in slow motion: alongside the car as it flies off
   * the lip with the stone coming off right behind it; round to the front,
   * the car coming at you with the stone behind; then a cut to behind the
   * stone, the car vanishing through the water into the cave and the stone
   * crashing into the falls and down into the lake.
   */
  private leapCamera(x: number, y: number, z: number, dt: number) {
    const t = this.fallsT, ch = this.chase!, F = ch.falls, S = ch.pos;
    const fx = F.dx, fz = F.dz, rx = fz, rz = -fx;
    // Never past the falling water, never into the lake or the gorge's sides.
    const curtain = (F.x - fx * 1.2) * fx + (F.z - fz * 1.2) * fz;
    const keep = (v: THREE.Vector3, gap: number) => {
      const ahead = v.x * fx + v.z * fz - (curtain - gap);
      if (ahead > 0) v.x -= fx * ahead, v.z -= fz * ahead;
      const g = terrainAt(this.race.track, v.x, v.z).h;
      v.y = Math.max(v.y, g + 2, F.floor + 3);
      return v;
    };
    const cam = this.leapCam, look = this.leapLook;
    if (t < LEAP_SHOT2) {
      // Alongside, drifting back a little: the car and the stone behind it.
      // (A little ahead of the car and well out to the side, so the stone behind it never comes between.)
      const k = t / LEAP_SHOT2;
      cam.set(x + rx * 10 + fx * (4 - 3 * k), y + 1.4, z + rz * 10 + fz * (4 - 3 * k));
      look.set(x - fx * 6, y, z - fz * 6);
    } else if (t < LEAP_SHOT3) {
      // Round to the front: the car coming at you, the stone behind it.
      const k = ease3((t - LEAP_SHOT2) / (LEAP_SHOT3 - LEAP_SHOT2));
      const th = Math.PI * (0.5 - 0.36 * k), R = 14 - 2 * k;
      cam.set(x + (fx * Math.cos(th) + rx * Math.sin(th)) * R, y + 0.6 + 1.2 * k, z + (fz * Math.cos(th) + rz * Math.sin(th)) * R);
      look.set(x - fx * (4 + 4 * k), y + 0.2, z - fz * (4 + 4 * k));
    } else {
      // Behind the stone: the car into the falls ahead of it, then the stone after it.
      // High enough to see the car over the stone; once the stone's in the water, down onto the lake.
      const k = ease3((this.leapP - ch.leapHit + 0.3) / 0.4);
      // (Off to one side: straight behind, the stone hides the car.)
      cam.set(S.x - fx * 12 + rx * 12, Math.max(S.y + 6 - 1 * k, F.floor + 8), S.z - fz * 12 + rz * 12);
      look.set(x, y, z).lerp(S, 0.35).lerp(this.tmpV3.set(S.x + fx * 2, Math.max(S.y, F.floor + 1), S.z + fz * 2), k);
    }
    keep(cam, t < LEAP_SHOT3 ? 4 : 9);
    // A hard cut between shots (the first frame of each), smooth within them.
    const shot = t < LEAP_SHOT2 ? 0 : t < LEAP_SHOT3 ? 1 : 2;
    // (Smoothed in its own vectors: the chase camera's are put back after every cutscene frame.)
    if (shot !== this.leapShot) { this.leapShot = shot; this.leapPosS.copy(cam); this.leapLookS.copy(look); }
    else {
      const e = 1 - Math.exp(-dt * 8);
      this.leapPosS.lerp(cam, e);
      this.leapLookS.lerp(look, e);
    }
    this.camPos.copy(this.leapPosS);
    this.camLook.copy(this.leapLookS);
  }

  /** The cinematic's over: back behind the car, wherever the autopilot has got it to. */
  private endLeap() {
    this.fallsT = -1;
    this.leapRec = [];
    this.leapShot = -1;
    this.camInit = false;
    this.trail.reset(); this.skids.lift();
    this.flash.classList.remove("on"); void this.flash.offsetWidth; this.flash.classList.add("on");
  }

  /**
   * The cutscene camera. The flyover follows the road's own centre line well
   * above the arches (scenery never stands within a cell of the road), so it
   * can't pass through anything; the reveal orbits inside the road's width.
   */
  private introCamera(x: number, y: number, z: number, yaw: number) {
    const t = this.introT;
    const ease = (u: number) => u * u * (3 - 2 * u);
    if (t < FLY) {
      const n = this.route.length;
      const u = ease(Math.min(1, t / FLY));
      // From partway down the route back toward the start, looking the way it flies.
      const s0 = Math.min(n - 10, Math.max(30, n * 0.45)), s1 = 6;
      const s = s0 + (s1 - s0) * u;
      const at = (q: number, out: THREE.Vector3) => {
        const i = Math.max(0, Math.min(n - 2, Math.floor(q)));
        return out.copy(this.route[i]).lerp(this.route[i + 1], Math.max(0, Math.min(1, q - i)));
      };
      at(s, this.camPos);
      const h = 15 - 3 * u;
      this.camPos.y += h;
      const g = terrainAt(this.race.track, this.camPos.x, this.camPos.z).h;
      if (this.camPos.y < g + 6) this.camPos.y = g + 6;
      at(s - 8, this.camLook);
      this.camLook.y += 2;
      return;
    }
    // The reveal: a low orbit from the front corner round to behind the car.
    const k = Math.min(1, (t - FLY) / (REVEAL + BLEND));
    const a = yaw + Math.PI * 0.3 + Math.PI * 0.7 * ease(k);
    const r = 6, hgt = 1.6 + 1.2 * k;
    const ox = x + Math.sin(a) * r, oz = z + Math.cos(a) * r;
    // this.vy still holds where the chase camera wants to be this frame.
    const chaseX = this.vy.x, chaseY = this.vy.y, chaseZ = this.vy.z;
    const lookX = this.camLook.x, lookY = this.camLook.y, lookZ = this.camLook.z;
    // Then hand over smoothly to the chase camera (already worked out above).
    const b = t > FLY + REVEAL ? ease(Math.min(1, (t - FLY - REVEAL) / BLEND)) : 0;
    this.camPos.set(ox + (chaseX - ox) * b, y + hgt + (chaseY - y - hgt) * b, oz + (chaseZ - oz) * b);
    this.camLook.set(x + (lookX - x) * b, y + 0.8 + (lookY - y - 0.8) * b, z + (lookZ - z) * b);
  }

  /** Places a car model: forward along yaw, up along the (smoothed) road normal. */
  private pose(model: CarModel, n: THREE.Vector3, b: Snap, jump: boolean, x: number, y: number, z: number, yaw: number, dt: number) {
    n.lerp(this.vy.set(b.nx, b.ny, b.nz), Math.min(1, dt * 10)).normalize();
    if (jump || b.loop) n.set(b.nx, b.ny, b.nz);
    // Round a loop the car points along it (its heading alone can't say which way up it's going).
    if (b.loop) this.vz.set(b.tx, b.ty, b.tz);
    else this.vz.set(Math.sin(yaw), 0, Math.cos(yaw));
    this.vx.crossVectors(n, this.vz).normalize();
    this.vz.crossVectors(this.vx, n).normalize();
    this.tmpM.makeBasis(this.vx, n, this.vz).setPosition(x, y, z);
    // Off a loop or a wall into the air: the car turns back upright over a
    // moment (it tumbles), instead of flipping over in a single frame.
    let tb = this.tumble.get(model);
    if (!tb) this.tumble.set(model, tb = { q: new THREE.Quaternion(), was: false, t: 9 });
    this.tumbleQ.setFromRotationMatrix(this.tmpM);
    if (b.loop || b.pipe || jump) { tb.was = b.loop || b.pipe; tb.t = 9; tb.q.copy(this.tumbleQ); }
    else {
      if (tb.was) { tb.was = false; tb.t = 0; }
      tb.t += dt;
      if (tb.t < 0.8) {
        tb.q.slerp(this.tumbleQ, 1 - Math.exp(-dt * 7));
        this.tmpM.compose(this.tumbleP.set(x, y, z), tb.q, this.tumbleS);
      } else tb.q.copy(this.tumbleQ);
    }
    model.root.matrixAutoUpdate = false;
    model.root.matrix.copy(this.tmpM);
    model.root.matrixWorldNeedsUpdate = true;
  }

  private updateHud() {
    const r = this.race, h = this.hud, cache = this.hudCache;
    const set = (k: keyof typeof cache, el: HTMLElement | null, v: string) => {
      if (el && cache[k] !== v) { el.textContent = v; cache[k] = v; }
    };
    set("time", h.time, formatTime(raceTicks(r)));
    set("speed", h.speed, String(Math.round(Math.abs(this.coast ? this.coast.v : r.car.speed) * 3.6)));
    set("cps", h.cps, `${r.cps.size}/${r.track.checkpoints}`);
    let count = "";
    if (this.introT >= 0 || this.cutT >= 0) count = "";
    else if (r.phase === "crushed") count = "CRUSHED";
    else if (r.phase === "countdown") count = String(Math.ceil((COUNTDOWN - r.tick) / HZ));
    else if (r.phase === "running" && r.tick - COUNTDOWN < 40) count = "GO!";
    if (count !== cache.count && count && count !== "CRUSHED" && this.raf) play(count === "GO!" ? "go" : "count");
    // The engine fires up as the countdown starts.
    if (count !== cache.count && count === String(Math.ceil(COUNTDOWN / HZ)) && this.raf) play("start");
    set("count", h.count, count);
    if (h.count && h.count.dataset.n !== count) { h.count.dataset.n = count; h.count.classList.remove("pop"); void h.count.offsetWidth; h.count.classList.add("pop"); }
    const split = r.tick < this.splitUntil ? this.splitText : "";
    set("split", h.split, split);
    if (h.split && h.split.dataset.kind !== this.splitClass) h.split.dataset.kind = this.splitClass;
  }

  /** Lowers or raises the render resolution to keep frames fast. */
  private adaptResolution(now: number) {
    if (now - this.resAt < 2000) return;
    this.resAt = now;
    let r = this.ratio;
    // Slow frames: first a lighter graphics level (when it's on Auto), then fewer pixels.
    const lv = GFX.indexOf(this.post.gfx);
    if (this.frameMs > 21 && this.gfxAuto && lv > 0 && this.ratio <= this.minRatio) { this.applyGfx(GFX[lv - 1], true); this.frameMs = 16; return; }
    // Few, big steps; and once it has had to step down twice, it stays put.
    // Resolution first (no shaders rebuild, so no hitch), then on Auto a lighter level.
    if (this.frameMs > 21 && r > this.minRatio) { r = Math.max(this.minRatio, r - 0.25); this.lowered++; }
    // Raising only before the start: every change reallocates the picture buffers (a hitch).
    else if (this.frameMs < 12 && r < this.maxRatio && this.lowered < 2 && this.race.phase !== "running") r = Math.min(this.maxRatio, r + 0.25);
    if (r !== this.ratio) {
      this.ratio = r;
      this.renderer.setPixelRatio(r);
      this.resize();
    }
  }

  /** Graphics: "auto" picks a level for the device and steps down if frames get slow. */
  setGraphics(mode: Gfx | "auto") {
    this.gfxAuto = mode === "auto";
    this.applyGfx(mode === "auto" ? guessGfx() : mode);
  }

  get graphics(): Gfx { return this.post.gfx; }

  /** Medium and low: no shine or reflections on any surface (high keeps them). Only values change: no shaders recompile. */
  private matte() {
    const flat = this.gfxLevel !== "high";
    this.scene.traverse((o) => {
      const mm = (o as THREE.Mesh).material;
      if (!mm) return;
      for (const m of Array.isArray(mm) ? mm : [mm]) {
        // See-through and two-sided: drawn in one pass (two passes switch shader programs twice per frame).
        if (m.transparent && m.side === THREE.DoubleSide) m.forceSinglePass = true;
        const sm = m as THREE.MeshPhysicalMaterial;
        if (!sm.isMeshStandardMaterial) continue;
        const g = (sm.userData.gloss ??= { r: sm.roughness, m: sm.metalness, e: sm.envMapIntensity, cr: sm.clearcoatRoughness ?? 0, flat: false }) as { r: number; m: number; e: number; cr: number; flat: boolean };
        if (g.flat === flat) continue;
        g.flat = flat;
        sm.roughness = flat ? 1 : g.r;
        sm.metalness = flat ? 0 : g.m;
        sm.envMapIntensity = flat ? 0 : g.e;
        if (sm.isMeshPhysicalMaterial) sm.clearcoatRoughness = flat ? 1 : g.cr;
      }
    });
  }

  private applyGfx(level: Gfx, stepDown = false) {
    this.gfxLevel = level;
    this.matte();
    setPropDetail(this.world.group, level);
    // Each level has its own resolution.
    const R = ratioOf(level), dpr = window.devicePixelRatio || 1;
    this.maxRatio = Math.min(dpr, R.max);
    this.minRatio = Math.min(this.maxRatio, R.min);
    this.lowered = 0;
    // Stepping down on its own keeps the resolution it had already dropped to.
    const want = stepDown ? Math.min(this.ratio, this.maxRatio) : this.maxRatio;
    if (this.ratio !== want) { this.ratio = want; this.renderer.setPixelRatio(this.ratio); this.resize(); }
    this.post.setLevel(level);
    this.sun.setLevel(this.post.shadowSize);
    // Fewer small things and plainer versions further in on lighter levels.
    setKitDetail(level);
    this.world.update(0, this.cheer, this.camera);
    // Lighter surface grain: recompile the materials that have it.
    if (setGrainLevel(level)) this.scene.traverse((o) => {
      const mm = (o as THREE.Mesh).material;
      for (const m of Array.isArray(mm) ? mm : mm ? [mm] : []) if ((m as unknown as Record<symbol, boolean>)[GRAIN]) m.needsUpdate = true;
    });
  }

  private lightning(dt: number) {
    const s = this.storm!;
    if (s.t < 0) {
      s.next -= dt;
      if (s.next <= 0) { s.t = 0; s.next = 6 + Math.random() * 9; this.audio.thunder(0.6 + Math.random() * 0.4); }
      return;
    }
    s.t += dt;
    // A bright strike, a short gap, a weaker second strike, then fade.
    const t = s.t;
    const f = t < 0.08 ? 1 : t < 0.16 ? 0.15 : t < 0.24 ? 0.7 : t < 0.7 ? 0.7 * (1 - (t - 0.24) / 0.46) : 0;
    s.hemi.intensity = s.base * (1 + f * 2.2);
    this.post.flash = f * 0.35;
    if (t >= 0.7) { s.t = -1; s.hemi.intensity = s.base; this.post.flash = 0; }
  }

  dispose() {
    for (const e of [...this.remotes.keys()]) this.removeRemote(e);
    this.audio.dispose();
    this.endIntro();
    this.post.dispose();
    this.stop();
    this.ro.disconnect();
    document.removeEventListener("visibilitychange", this.onVis);
    this.world.dispose();
    this.chase?.dispose();
    this.stoneEl?.remove(); this.dangerEl?.remove();
    this.stopSpectating();
    window.removeEventListener("keydown", this.skip);
    window.removeEventListener("pointerdown", this.skip);
    this.car.dispose();
    this.setGhost(null);
    this.setRecordGhost(null);
    this.shadow.dispose();
    this.trail.dispose();
    this.fx.dispose();
    this.wrTrail.dispose();
    this.smoke.dispose(); this.glow.dispose(); this.skids.dispose(); this.weather.dispose();
    this.flash.remove();
    this.water.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    this.canvas.remove();
  }
}
