// Copied from web/src/hexdrift by scripts/hexdrift-share.mjs. Don't edit here.
// Built-in maps. Medal times are in steps (1/60 s); "vortex" is the author
// time. They were set from the autopilot (sim/bot.ts) with
// `node scripts/hexdrift-maps.ts`, which also checks each map can be finished.
import { buildRoadTrack, buildTrack, startFrom, type Branch, type Spot, type Track } from "./track.ts";
import type { RoadDef } from "./road.ts";
import type { Env } from "./custom.ts";

export type BiomeId = "city" | "canyon" | "glacier" | "sky" | "desert" | "miami" | "storm" | "alpine" | "space" | "baja" | "jungle";

export interface Biome {
  name: string;
  sky: string; fog: string; ground: string;
  road: string; roadAlt: string; edge: string; wall: string; accent: string;
  fogNear: number; fogFar: number;
}

export const BIOMES: Record<BiomeId, Biome> = {
  city: { name: "City", sky: "#1b1440", fog: "#2a1d5c", ground: "#1d1b2e", road: "#3b3a52", roadAlt: "#34334a", edge: "#ff3df2", wall: "#23e5ff", accent: "#ffd23d", fogNear: 120, fogFar: 520 },
  canyon: { name: "Canyon", sky: "#f2b38a", fog: "#e9a27a", ground: "#b8532f", road: "#5b4a42", roadAlt: "#53433c", edge: "#f4e2c4", wall: "#8b3a1e", accent: "#ffe066", fogNear: 160, fogFar: 640 },
  glacier: { name: "Glacier", sky: "#bfe3ff", fog: "#d9efff", ground: "#eef7ff", road: "#5a6b80", roadAlt: "#536276", edge: "#ffffff", wall: "#7fd0ff", accent: "#3dbbff", fogNear: 120, fogFar: 520 },
  sky: { name: "Sky", sky: "#7cc7ff", fog: "#bfe6ff", ground: "#ffffff", road: "#4c5672", roadAlt: "#454e69", edge: "#ffe27a", wall: "#ffffff", accent: "#ff7ad9", fogNear: 200, fogFar: 760 },
  miami: { name: "Miami", sky: "#ff9a6b", fog: "#ffb38a", ground: "#d8b98a", road: "#4a4552", roadAlt: "#46414e", edge: "#ffffff", wall: "#f2e6da", accent: "#ff4fa3", fogNear: 260, fogFar: 1400 },
  storm: { name: "Storm", sky: "#0b1024", fog: "#151b33", ground: "#1a1f2e", road: "#25262e", roadAlt: "#23242c", edge: "#dfe8ff", wall: "#3a4258", accent: "#2ee6ff", fogNear: 90, fogFar: 700 },
  alpine: { name: "Alpine", sky: "#7fb6ff", fog: "#cfe3f7", ground: "#6f8f5a", road: "#4b4d55", roadAlt: "#47494f", edge: "#ffffff", wall: "#c9ced6", accent: "#ff5a3d", fogNear: 300, fogFar: 1800 },
  space: { name: "Space", sky: "#05030f", fog: "#0a0720", ground: "#1b1830", road: "#2b2d3e", roadAlt: "#282a3a", edge: "#7cf7ff", wall: "#5b3dff", accent: "#ff3df2", fogNear: 600, fogFar: 2600 },
  baja: { name: "Baja", sky: "#9cc8f0", fog: "#efd9b4", ground: "#d9b27a", road: "#9a7552", roadAlt: "#93704e", edge: "#fff3d6", wall: "#b9874f", accent: "#ff7a1a", fogNear: 260, fogFar: 1600 },
  jungle: { name: "Jungle", sky: "#9fc9a8", fog: "#b9d4b0", ground: "#4f6b32", road: "#6b5236", roadAlt: "#654d33", edge: "#e8dcb8", wall: "#5a4232", accent: "#ff8a1f", fogNear: 60, fogFar: 900 },
  desert: { name: "Desert", sky: "#ffd9a0", fog: "#ffe2b4", ground: "#e8c27a", road: "#6b5b4b", roadAlt: "#625344", edge: "#fff3d6", wall: "#c98a3d", accent: "#ff6b3d", fogNear: 180, fogFar: 720 },
};

export interface MapDef {
  id: string;
  name: string;
  biome: BiomeId;
  difficulty: "Beginner" | "Medium" | "Hard" | "Expert";
  /** One or two sentences for the map's page. */
  blurb: string;
  /** Tile maps: the route as tiles. */
  recipe?: string;
  /** Tile maps: side roads off the route (shortcuts). */
  branches?: Branch[];
  /** Tile maps: traffic cones set out by hand on the road, as (x, z) in metres. */
  cones?: [number, number][];
  /** Road maps: smooth roads over real terrain. */
  road?: RoadDef;
  medals: { vortex: number; gold: number; silver: number; bronze: number };
  /** Made in the studio: time of day, fog and weather. */
  env?: Env;
  /** A practice run from somewhere along the map (the studio's "drive from here"). */
  from?: Spot;
  /**
   * The oldest physics version whose times still count on this map (for its
   * best time and medal). Raise it to the current PHYSICS_V when the map
   * changes so old times no longer compare; leave it when it doesn't.
   */
  since: number;
  /** Still being built: left out of the game. */
  wip?: boolean;
  /** A closed circuit raced over laps (party rooms only, for now: no medals or records). */
  circuit?: boolean;
  /** One of the first tile maps: listed at the bottom under Legacy, with no rating. */
  legacy?: boolean;
}

export const ALL_MAPS: MapDef[] = [
  {
    id: "miami-sunset", name: "Miami Sunset", biome: "miami", difficulty: "Medium",
    blurb: "Golden hour on the beach boulevard. Six lanes wide, palms and hotels on one side, the sea on the other. Cut across the sand, fly the marina and thread the downtown alley.",
    road: {
      land: { kind: "coast", seed: 11, base: 3, amp: 4, scale: 260, sea: 0, shore: [-1, 0, 90], fall: 26, shoulder: 0.15, verge: 6 },
      start: [-62, 0, 3.6, 0], bank: 4,
      route: "H12 S60 B S180 C S40 @a L60/70 S60 R60/70 S80 R60/70 S60 L60/70 @b S80 C L90/90 @e H9 WB S100 R45/60 S30 L45/60 W0 U10 S140 D10 S60 H10 @c R90/45 S70 L90/45 @d S60 R90/70 S100 @f BL S90 J3 S25 G32/-3 S60 C R90/70 S270 B S60 QL160/90 S40 QR160/90 S80 L90/70 B S160 C S40 R30/120 L30/120 S60 F S80",
      alts: [
        { from: "a", to: "b", via: [[0.3, 7], [0.7, 7]], hw: 6, surf: "sand", flush: true },
        { from: "c", to: "d", via: [[0.5, -6]], hw: 4.5 },
        // The back streets: a narrow alley that snakes through the blocks behind
        // the boulevard and jumps the canal. Shorter, but tight and unforgiving.
        { from: "e", to: "f", via: [[0.15, 32], [0.3, 65], [0.45, 32], [0.6, 68], [0.75, 36], [0.9, 50]], hw: 4, jump: [0.5, 24, 2.5], room: 7 },
      ],
      dress: {
        kit: "miami",
        zones: [[0, 300, "boulevard", "beach"], [300, 860, "boulevard", "park"], [860, 2150, "downtown", "downtown"], [2150, 2700, "shops", "boulevard"], [2700, 3400, "boulevard", "beach"]],
        set: [["stand", 30, -1, 3], ["stand", 30, 1, 3], ["billboard", 200, -1, 2], ["pier", 150, 1, 30], ["beachbar", 420, 1, 6], ["guard_a", 240, 1, 20], ["stand", 3250, -1, 3], ["stand", 3250, 1, 3]],
      },
    },
    medals: { vortex: 4173, gold: 4562, silver: 5250, bronze: 6456 }, since: 9,
  },
  {
    id: "alpine-pass", name: "Alpine Pass", biome: "alpine", difficulty: "Medium",
    blurb: "Out of the village and up the pass. Switchbacks through the pines, sheet ice between the walls, the avalanche gallery, and a frozen lake for those who dare. Brake before the frozen corners, not on them.",
    road: {
      land: { kind: "alpine", seed: 100, base: 20, amp: 110, scale: 520, fall: 30, shoulder: 0.2, snow: -1000 },
      start: [0, 0, 30, 0], bank: 4,
      route: "H5.5 S50 B S130 C R60/70 U5 S110 L90/45 U4 S70 R90/45 U5 S90 C WB Mice S120 R60/60 S70 Masphalt W0 @a S40 L90/70 S100 T+ S170 T- S60 R90/60 @b C D2.4 S60 @c D3.6 S90 L120/40 S80 D5 R90/60 @d S110 C B S160 L60/90 S130 F",
      alts: [
        { from: "a", to: "b", via: [[0.5, -6]], hw: 6, surf: "ice", flush: true },
        // The logging track: a narrow dirt cut through the pines, over a gully,
        // that skips the hairpin. Loose, tight and with a jump.
        { from: "c", to: "d", via: [[0.3, -20], [0.6, -40], [0.85, -22]], hw: 3.5, surf: "dirt", jump: [0.45, 22, 2.5], room: 7 },
      ],
      dress: { kit: "alpine", zones: [[0, 260, "village", "village"], [260, 700, "forest", "forest"], [700, 1200, "cliff", "forest"], [1200, 1700, "forest", "cliff"], [1700, 2100, "forest", "forest"], [2100, 2800, "village", "village"]],
        set: [["stand", 25, -1, 3], ["stand", 25, 1, 3], ["icesign", 560, 1, 1.5], ["icesign", 560, -1, 1.5], ["plough", 640, 1, 3]] },
    },
    medals: { vortex: 3181, gold: 3476, silver: 4000, bronze: 4919 }, since: 9,
  },
  {
    id: "baja-rally", name: "Baja Rally", biome: "baja", difficulty: "Medium",
    blurb: "Out of the service park and onto the dirt. Saguaros, red rock and loose sand. Climb the switchbacks, fly the ravine and keep it pinned through the boost sweepers. The dry wash is shorter, but the sand drinks your speed.",
    road: {
      land: { kind: "plain", seed: 79, base: 10, amp: 40, scale: 380, fall: 30, shoulder: 0.2, mat: 1 },
      start: [0, 0, 22.5, 0], bank: 4,
      route: "H7 S50 B S140 C Mdirt R60/80 @e S120 @a S60 L45/90 S80 R45/90 S60 @b U6 S90 L90/45 U5 S60 @f R120/35 U4 S70 C S50 BL S80 J4 S20 G34/-3 S70 R60/80 B S180 L60/90 S120 C D6 S100 R90/50 D5 S70 L90/45 D4 S120 C B S100 Masphalt R60/90 S140 F",
      alts: [
        { from: "a", to: "b", via: [[0.5, 4]], hw: 6, surf: "sand", flush: true },
        // The dry wash: a sandy track over the hills that skips the switchbacks,
        // with a jump over a dry creek. Shorter, but loose and lumpy.
        { from: "e", to: "f", via: [[0.25, -45, 3], [0.5, -20, 6], [0.75, -60, 4], [0.92, -28]], hw: 4, surf: "sand", jump: [0.62, 18, 2], room: 7 },
      ],
      dress: { kit: "baja", zones: [[0, 220, "camp", "camp"], [220, 760, "desert", "desert"], [760, 1300, "cliff", "desert"], [1300, 1900, "desert", "cliff"], [1900, 2350, "desert", "desert"], [2350, 2900, "village", "village"]],
        set: [["stand", 25, -1, 3], ["stand", 25, 1, 3], ["mesa", 1100, 1, 30], ["windpump", 600, -1, 12], ["wreck", 900, 1, 5]] },
    },
    medals: { vortex: 3202, gold: 3499, silver: 4027, bronze: 4952 }, since: 9,
  },
  {
    id: "sky-kingdom", name: "Sky Kingdom", biome: "sky", difficulty: "Hard",
    blurb: "Out of the castle gate and off the edge of the world. A narrow road with no walls, tight bends you'll have to drift, three long jumps that need every bit of speed, and a wall ride over the clouds. Fall and it's back to the last checkpoint.",
    road: {
      land: { kind: "isles", seed: 64, base: 60, amp: 20, scale: 260, fall: 24, shoulder: 0.2 },
      start: [0, 0, 60, 0], bank: 4,
      route: "H5 S50 B S150 C R90/26 S60 L120/22 S50 U5 S50 R45/34 L45/34 B S120 J4 S20 G80/-3 S110 C R150/20 S50 L90/20 S40 @a R60/26 S40 L60/26 @b B S140 J5 S20 G86/-4 S110 C D5 L180/18 S60 R90/22 S70 U4 S20 B S130 J5 S20 G88/-3 S100 C R60/24 L60/24 S40 B S60 QL180/130 S40 C D4 L90/20 S60 B S120 F",
      alts: [{ from: "a", to: "b", via: [[0.5, 5]], hw: 4 }],
      dress: { kit: "sky", zones: [[0, 280, "village", "village"], [280, 900, "park", "cliff"], [900, 1700, "cliff", "park"], [1700, 2400, "park", "cliff"], [2400, 3200, "village", "village"]],
        set: [["stand", 25, -1, 3], ["stand", 25, 1, 3], ["gatehouse", 8, 1, 4], ["keep", 140, -1, 26], ["windmill", 700, 1, 14], ["temple", 1300, -1, 16], ["wizard", 2000, 1, 14], ["keep", 2700, 1, 26], ["wizard", 2950, -1, 14]] },
    },
    medals: { vortex: 3909, gold: 4273, silver: 4918, bronze: 6048 }, since: 9,
  },
  {
    id: "interstellar", name: "Interstellar", biome: "space", difficulty: "Expert",
    blurb: "Out of the orbital shipyard and into the asteroid belt. A steel deck barely two cars wide, hairpins you can only take sideways, four huge jumps that need full speed, and a roof ride over nothing. One slip and you're far back down the track.",
    road: {
      land: { kind: "void", seed: 1, base: 0, amp: 0, scale: 100, fall: 20, shoulder: 0.2 },
      start: [0, 0, 100, 0], bank: 6, grav: 0.55,
      route: "H4.5 Mmetal S50 B S160 C R120/20 S40 L90/18 S50 U8 S80 R180/16 S20 B S60 B S150 J5 S25 G150/-6 S160 C L90/16 R90/16 @a S50 D8 S70 L135/18 S40 R45/30 @b S20 B S60 B S150 J5 S25 G125/-4 S160 C U10 S80 R180/15 S50 L60/20 S20 B S60 B S150 J5 S20 G155/-8 S160 C R90/18 L90/18 S40 B S60 QR230/180 S40 L120/16 D6 S30 B S60 B S150 J6 S25 G165/-5 S160 C L90/18 S60 B S80 C D24 R360/46 D20 R360/32 B S160 F",
      alts: [{ from: "a", to: "b", via: [[0.5, 6]], hw: 3.5 }],
      dress: { kit: "space", zones: [[0, 320, "village", "village"], [320, 1100, "park", "cliff"], [1100, 1900, "cliff", "park"], [1900, 2900, "park", "cliff"], [2900, 3800, "village", "village"], [3800, 4513, "cliff", "cliff"]],
        set: [["stand", 25, -1, 3], ["stand", 25, 1, 3], ["spire", 150, -1, 10], ["ring", 900, 1, 160], ["ring", 2300, -1, 200], ["spire", 3150, 1, 10]] },
    },
    medals: { vortex: 6288, gold: 6871, silver: 7908, bronze: 9723 }, since: 9,
  },
  {
    id: "jungle-vertigo", name: "Jungle Vertigo", biome: "jungle", difficulty: "Expert",
    blurb: "The temple stone breaks loose at the start and chases you down the gorge. Smash through the camps, jump the pits and find the waterfall before it finds you. Through the falls, a cave climbs back up into the rainforest: rope bridges, moss, mist and the treetop colony's walkways, if you can stay on them. Then the lakes: ride the walls over them, all the way round the ring, and mind the rocks and pits in between.",
    road: {
      land: { kind: "plain", seed: 47, base: 55, amp: 40, scale: 340, fall: 30, shoulder: 0.2, mat: 1, peaks: [[0, 0, 85, 1100], [-600, 450, 25, 300], [-930, 1180, 40, 260]],
        // The lakes the wall rides carry you over (and round, at the ring).
        lakes: [[-877.2, 2087.2, 48, 72], [-319.3, 2335.9, 58, 73], [-378.2, 2873.4, 48, 74]] },
      start: [0, 0, 150, 0], bank: 5,
      route: "H6 Mdirt X+ S40 D3 S60 K1.2 S40 D8 R70/45 S30 D6 S90 L60/40 D6 S50 J3 S30 G22/-4 S40 D8 R90/38 S40 Y60/6 S30 D6 L50/50 R50/50 D6 S80 K1.2 S30 K1.2 D8 S80 L110/34 S40 D6 S60 J3 S30 G26/-5 S50 Mmoss D8 R70/50 Mdirt S60 D6 L45/60 S80 D10 S100 J5 S50 @esc G44/-10 T+ S60 R60/50 S50 L70/45 D4 S60 R40/60 S40 U6 S80 U8 S70 T- S40 C S30 U8 S70 L70/40 @a S40 Y50/5 S40 R40/60 S30 Mmoss L120/24 Mdirt S40 K1.2 S40 R150/22 S30 U6 S50 Mmoss L90/26 @b Mdirt S60 D6 S60 C B S90 QR200/150 S40 K1.2 S40 L70/40 S30 J3 S20 G24/-2 S50 R60/45 S50 B S100 QL240/360 S60 C K1.2 S40 Mmoss R90/30 Mdirt S40 J4 S20 G34/-3 S50 Y70/7 S40 C B S90 QL200/150 S40 R90/40 S50 K1.2 S30 J3 S20 G26/-2 S60 B S140 F",
      // The boulder: it breaks loose behind the start and rolls down the canyon
      // after you (its timetable: a fast run 1.8 s behind) until the leap
      // through the waterfall.
      chase: { to: "esc", r: 6, at: [-45, -31.1, 1.5, 11, 30, 57, 92.5, 130, 168.5, 211.5, 257, 303.5, 345.7, 388.4, 433.3, 477.4, 518.9, 557.2, 600.1, 645.6, 693.3, 741.7, 789.7, 835.8, 884.3, 926.8, 968.3, 1005.8, 1043.5, 1081.6, 1122.6, 1167.7, 1213.2, 1257.7, 1297.6, 1336.7, 1379.7, 1425.5, 1475.3, 1525.3, 1576.3, 1631.3, 1684.4, 1730.8, NaN] },
      alts: [
        // The treetop colony: off the road and up the bank on a dirt trail, then
        // plank walkways up into the canopy, rope bridges between the trees (no
        // walls), a boost and a leap back down to the track.
        { from: "a", to: "b", trail: 85, via: [[0.07, 9, 0.3], [0.14, 21, 2.5], [0.22, 33, 5], [0.33, 46, 9], [0.45, 50, 13], [0.593, 51.8, 16.6], [0.694, 48.9, 17], [0.783, 34.8, 14.3], [0.868, 19.4, 8.5]],
          hw: 4, surf: "wood", stilts: true, bridges: [[0.534, 0.601, 6], [0.696, 0.784, 7]], boost: 0.824, jump: [0.905, 26, 1.5], room: 6 },
      ],
      // Thick mist or blinding sun right at the apex of a turn.
      haze: [[377, "mist"], [922, "beam"], [1550, "mist"], [2232, "beam"], [2475, "beam"], [2605, "mist"], [3150, "beam"], [3520, "mist"], [4330, "mist"], [4760, "beam"]],
      dress: { kit: "jungle", zones: [[0, 1709, "cliff", "cliff"], [2219, 2600, "forest", "forest"], [2600, 3200, "forest", "camp"], [3200, 5178, "forest", "forest"]],
        set: [["temple", 5040, 1, 22]],
        // The temple the stone sits on, right behind the start.
        objs: [["temple", 0, -100, 0, 0]],
        // The stone's way down to the road: nothing standing in it.
        keep: [[0, -12, 12], [0, -30, 13], [0, -48, 13], [0, -66, 13], [0, -84, 13]],
        // Through the camps the stone flattens anything you leave standing; rocks to dodge.
        onRoad: [["smash_crates", 130, -3.5, true], ["smash_hut", 285, 3, true], ["smash_hut", 300, -3.5, true], ["boulder_a", 610, 4, false], ["boulder_a", 640, -4, false],
          ["smash_fence", 805, 0, true], ["boulder_a", 950, -4, false], ["smash_hut", 1010, 3.5, true], ["smash_crates", 1015, -3, true], ["smash_crates", 1260, 2.5, true],
          ["smash_fence", 1480, 0, true], ["boulder_a", 1540, 4, false], ["smash_crates", 1590, -3, true], ["smash_crates", 1594, 3, true],
          // After the cave: rocks round the blind exits, a camp to smash through.
          ["boulder_a", 3410, -3.5, false], ["boulder_a", 3440, 3.5, false], ["boulder_a", 3640, 0, false],
          ["boulder_a", 4110, -3.5, false], ["boulder_a", 4135, 3.5, false], ["smash_hut", 4400, 3, true], ["smash_crates", 4405, -3, true],
          ["boulder_a", 4820, -3.5, false], ["boulder_a", 4850, 3.5, false], ["boulder_a", 5060, 0, false]] },
    },
    medals: { vortex: 7061, gold: 7716, silver: 8880, bronze: 10919 }, since: 9,
  },
  {
    id: "miami-storm", name: "Miami Storm", biome: "storm", difficulty: "Beginner",
    blurb: "Midnight downpour downtown. Wide neon straights on soaked asphalt, a boost through the plaza and a back-alley cut for the brave. Brake early: the puddles bite.",
    road: {
      land: { kind: "coast", seed: 23, base: 3, amp: 3, scale: 300, sea: 0, shore: [1, 0, 260], fall: 26, shoulder: 0.15, verge: 6 },
      start: [0, 0, 4, 0], bank: 3,
      route: "H11 S60 B S200 C R90/70 S120 WB S160 W0 C R90/55 S90 @a S60 L90/60 S100 R90/60 @b S80 C B S220 R90/50 S140 C L60/90 S120 R60/90 S160 B S100 F",
      alts: [{ from: "a", to: "b", via: [[0.5, 4]], hw: 5 }],
      dress: {
        kit: "miami",
        zones: [[0, 330, "boulevard", "downtown"], [330, 1250, "downtown", "downtown"], [1250, 1900, "shops", "downtown"], [1900, 2600, "downtown", "shops"]],
        set: [["stand", 30, -1, 3], ["stand", 30, 1, 3], ["billboard", 180, 1, 2], ["billboard", 700, -1, 2], ["billboard", 1500, 1, 2]],
      },
    },
    medals: { vortex: 2809, gold: 3070, silver: 3533, bronze: 4344 }, since: 9,
  },
  {
    id: "neon-downtown", legacy: true, blurb: "Midnight in the glass canyons. Long neon straights, a boost through the plaza and three tight turns that reward a clean line.", name: "Neon Downtown", biome: "city", difficulty: "Beginner",
    recipe: "W+ S3 C R S2 B S2 R S C S3 L S2 R S2 C S2 R S4 B F",
    medals: { vortex: 1287, gold: 1407, silver: 1619, bronze: 1991 }, since: 9,
  },
  {
    id: "canyon-rush", legacy: true, blurb: "Red rock, hot wind and a gap you have to jump. Climb out of the gorge, fly the ravine and keep your speed through the switchbacks.", name: "Canyon Rush", biome: "canyon", difficulty: "Medium",
    recipe: "S2 U S C L S2 D S B J G S2 C R S3 U U S L S2 C D D S2 R S B J G S F",
    medals: { vortex: 1278, gold: 1397, silver: 1608, bronze: 1977 }, since: 9,
  },
  {
    id: "glacier-run", legacy: true, blurb: "Sheet ice between blue walls. Grip comes and goes: brake before the frozen corners, not on them.", name: "Glacier Run", biome: "glacier", difficulty: "Medium",
    recipe: "W+ S2 I+ S2 I- C R S2 I+ L S L I- S2 C R S3 I+ S2 I- B S F",
    medals: { vortex: 954, gold: 1042, silver: 1199, bronze: 1475 }, since: 9,
  },
  {
    id: "cloud-kingdom", legacy: true, blurb: "Roads hung between sky islands. Three jumps over open air, and nothing below to catch you if you miss.", name: "Cloud Kingdom", biome: "sky", difficulty: "Hard",
    recipe: "S2 B J G S C U U S R S2 B J G S B C L D S J G S C S R B S2 F",
    // The drop: through the cones off the right-hand edge of the climb, onto a
    // road hidden down below that boosts west, climbs back up and swings into
    // the main road past the jump. Miss its turns and it's the clouds for you.
    branches: [{ at: [-1, 8, 0, 0], recipe: "S R B B U U L S R" }],
    cones: [-6.2, -4, -1.8].flatMap((x) => [151, 158, 165].map((z): [number, number] => [x, z + (x === -4 ? 3.5 : 0)])),
    medals: { vortex: 983, gold: 1074, silver: 1236, bronze: 1520 }, since: 9,
  },
  {
    id: "desert-mirage", legacy: true, blurb: "Endless dunes, shimmering heat. Fast sweepers and boost pads that pay back every bit of commitment.", name: "Desert Mirage", biome: "desert", difficulty: "Medium",
    recipe: "S2 B S3 C R S4 B S4 R S C S2 L S3 B S4 R S2 D S2 F",
    medals: { vortex: 1274, gold: 1392, silver: 1602, bronze: 1970 }, since: 9,
  },
];

/** The maps in the game. */
/** Easiest first. */
export const DIFFICULTIES = ["Beginner", "Medium", "Hard", "Expert"] as const;
export const DIFFICULTY_NOTES: Record<MapDef["difficulty"], string> = {
  Beginner: "Wide roads and gentle turns: learn the car.",
  Medium: "Jumps, slopes and tighter corners.",
  Hard: "Narrow roads over open drops, bends you have to drift, jumps that need full speed.",
  Expert: "Hairpins taken sideways on a deck two cars wide, huge jumps, and one slip sends you far back.",
};
/** The maps in play, easiest first (in their listed order within a difficulty), then the legacy ones. */
export const MAPS: MapDef[] = ALL_MAPS.filter((m) => !m.wip)
  .map((m, i) => ({ m, i })).sort((a, b) => +!!a.m.legacy - +!!b.m.legacy || DIFFICULTIES.indexOf(a.m.difficulty) - DIFFICULTIES.indexOf(b.m.difficulty) || a.i - b.i).map((x) => x.m);
/** What a map's card and page say about how hard it is ("Legacy" for the first tile maps: no rating). */
export const ratingOf = (m: MapDef): string => m.legacy ? "Legacy" : m.difficulty;
export const LEGACY_NOTE = "The first maps, on the old tile tracks. No rating.";

const NO_MEDALS = { vortex: 0, gold: 0, silver: 0, bronze: 0 };
/** Closed circuits for party races (1 to 5 laps). */
export const CIRCUITS: MapDef[] = [
  {
    id: "sunset-ring", name: "Sunset Ring", biome: "miami", difficulty: "Beginner", circuit: true,
    blurb: "A wide, fast loop through downtown at golden hour. Two boosts, a chicane, a hump bridge and a long right-hander back onto the grid.",
    road: {
      land: { kind: "plain", seed: 31, base: 3, amp: 5, scale: 320, fall: 26, shoulder: 0.15, verge: 6 },
      start: [0, 0, 5, 0], bank: 4, circuit: true,
      route: "H11 S120 B S100 C R90/80 S160 L45/70 R45/70 S120 R90/60 U6 S80 D6 S120 C R60/90 S100 L60/90 S120 B S80 R90/70 S200 C R90/80 S80",
      dress: {
        kit: "miami",
        zones: [[0, 400, "boulevard", "downtown"], [400, 1100, "downtown", "shops"], [1100, 1700, "park", "downtown"], [1700, 2300, "shops", "boulevard"]],
        set: [["stand", 30, -1, 3], ["stand", 30, 1, 3], ["billboard", 600, 1, 2], ["billboard", 1500, -1, 2]],
      },
    },
    medals: NO_MEDALS, since: 9,
  },
  {
    id: "mesa-loop", name: "Mesa Loop", biome: "baja", difficulty: "Medium", circuit: true,
    blurb: "Dirt and asphalt round the red rock. A hairpin, a crest, a short jump over the wash and a boost to set up the last long corner.",
    road: {
      land: { kind: "plain", seed: 79, base: 10, amp: 30, scale: 380, fall: 30, shoulder: 0.2, mat: 1 },
      start: [0, 0, 22.5, 0], bank: 4, circuit: true,
      route: "H8 S100 B S100 C Mdirt R120/60 S120 L60/80 S100 U8 S90 D8 R90/70 S80 C S60 BL S60 J3 S20 G30/-3 S60 R90/60 L45/70 S100 R45/70 Masphalt S120 C R120/80 S100",
      dress: { kit: "baja", zones: [[0, 300, "camp", "camp"], [300, 1000, "desert", "desert"], [1000, 1600, "cliff", "desert"], [1600, 2300, "desert", "camp"]],
        set: [["stand", 25, -1, 3], ["stand", 25, 1, 3], ["mesa", 900, 1, 30], ["windpump", 1400, -1, 12]] },
    },
    medals: NO_MEDALS, since: 9,
  },
];
/** What a party room can race on: the circuits, then the maps. */
export const PARTY_MAPS: MapDef[] = [...CIRCUITS, ...MAPS];

const built = new Map<string, Track>();
export function trackOf(m: MapDef): Track {
  let t = built.get(m.id);
  if (!t) {
    t = m.road ? buildRoadTrack(m.road, m.biome) : buildTrack(m.recipe!, { sky: m.biome === "sky", theme: m.biome, branches: m.branches, cones: m.cones });
    built.set(m.id, t);
  }
  return m.from ? startFrom(t, m.from) : t;
}

export type Medal = "vortex" | "gold" | "silver" | "bronze" | null;
export function medalFor(m: MapDef, ticks: number): Medal {
  if (ticks <= m.medals.vortex) return "vortex";
  if (ticks <= m.medals.gold) return "gold";
  if (ticks <= m.medals.silver) return "silver";
  if (ticks <= m.medals.bronze) return "bronze";
  return null;
}
