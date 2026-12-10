// One video call at a time, for the whole site (it keeps going on other pages).
// Media goes through Cloudflare Realtime's SFU: you send your camera and mic
// once, and receive each other person's tracks from Cloudflare. The vortex-call
// Supabase function does the talking to Cloudflare.
import { useSyncExternalStore } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";
import { isEditor } from "../admins";

export interface Peer { email: string; muted: boolean; camera: boolean; tracks: string[]; stream: MediaStream; joined_at: string }
export interface CallState {
  callId: string; conversationId: string; status: "joining" | "live" | "ended" | "error"; error?: string;
  local: MediaStream | null; muted: boolean; camera: boolean; sharing: boolean; audioOnly: boolean; quality: Quality; group: boolean;
  peers: Peer[]; small: boolean;
}

/** Camera quality presets. Higher ones look sharper but use more of the free monthly call data. */
export const QUALITIES = {
  low: { label: "Data saver · 360p", w: 640, h: 360, fps: 24, kbps: 500, warn: "" },
  hd: { label: "HD · 720p", w: 1280, h: 720, fps: 30, kbps: 1500, warn: "" },
  fhd: { label: "Full HD · 1080p", w: 1920, h: 1080, fps: 30, kbps: 3000,
    warn: "Full HD uses about twice the data of 720p, so the free monthly call time runs out twice as fast. Slow connections may freeze. Use it?" },
  max: { label: "Ultra · 1440p", w: 2560, h: 1440, fps: 30, kbps: 6000,
    warn: "Ultra uses about 4× the data of 720p: the free monthly call time runs out 4× faster and everyone needs a fast connection and computer. Most webcams can't even do 1440p. Use it?" },
} as const;
export type Quality = keyof typeof QUALITIES;
const QKEY = "vortex.callQuality";
/**
 * Which qualities you may pick: admins any of them in any call; everyone else
 * up to 1080p in a one-to-one call, and up to 720p in a group call.
 */
export function allowedQualities(me: string, group: boolean): Quality[] {
  if (isEditor(me)) return ["low", "hd", "fhd", "max"];
  return group ? ["low", "hd"] : ["low", "hd", "fhd"];
}
const best = (q: Quality, ok: Quality[]): Quality => (ok.includes(q) ? q : ok.includes("hd") ? "hd" : ok[ok.length - 1]);

export function savedQuality(): Quality {
  try { const q = localStorage.getItem(QKEY); if (q && q in QUALITIES) return q as Quality; } catch { /* */ }
  return "hd";
}

let state: CallState | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const set = (p: Partial<CallState> | null) => { state = p === null ? null : { ...(state as CallState), ...p }; emit(); };
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const get = () => state;
export function useCall(): CallState | null { return useSyncExternalStore(sub, get, get); }
export const inCall = () => !!state && state.status !== "ended";

let sb: SupabaseClient | null = null;
let me = "";
let pc: RTCPeerConnection | null = null;
let channel: RealtimeChannel | null = null;
let pingTimer: number | undefined;
let queue: Promise<unknown> = Promise.resolve();
const serial = <T,>(f: () => Promise<T>) => { const p = queue.then(f, f); queue = p.catch(() => {}); return p; };
/** mid → whose track it is. */
const mids = new Map<string, { email: string; trackName: string }>();
/** Tracks already pulled: email|trackName. */
const pulled = new Set<string>();
const streams = new Map<string, MediaStream>();
let videoSender: RTCRtpSender | null = null;
let camTrack: MediaStreamTrack | null = null;
let screenTrack: MediaStreamTrack | null = null;
let camBefore = true;

async function fn<T = Record<string, unknown>>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await sb!.functions.invoke("vortex-call", { body });
  if (error) {
    let msg = error.message;
    try { msg = (await (error as { context?: Response }).context?.json())?.error ?? msg; } catch { /* */ }
    throw new Error(msg);
  }
  return data as T;
}

/** Starts a call in a chat (or finds the one already going). Resolves to its id. */
export async function startCall(client: SupabaseClient, conversationId: string): Promise<string> {
  sb = client;
  const { callId } = await fn<{ callId: string }>({ action: "start", conversation: conversationId });
  return callId;
}

export async function joinCall(client: SupabaseClient, myEmail: string, callId: string, conversationId: string, opts: { camera?: boolean; audioOnly?: boolean } = {}) {
  if (state && state.status !== "ended") { if (state.callId === callId) { set({ small: false }); return; } await leaveCall(); }
  sb = client; me = myEmail;
  mids.clear(); pulled.clear(); streams.clear();
  const audioOnly = !!opts.audioOnly;
  // A group call is one in a chat with more than two people.
  const { count } = await client.from("participants").select("email", { count: "exact", head: true }).eq("conversation_id", conversationId);
  const group = (count ?? 2) > 2;
  const quality = best(savedQuality(), allowedQualities(myEmail, group)), Q = QUALITIES[quality];
  sentQ = quality;
  set({ callId, conversationId, status: "joining", local: null, muted: false, camera: !audioOnly && opts.camera !== false, sharing: false, peers: [], small: false, audioOnly, quality, group });
  try {
    const audio0 = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const local = audioOnly ? await navigator.mediaDevices.getUserMedia({ audio: audio0 }) : await navigator.mediaDevices.getUserMedia({
      audio: audio0,
      video: { width: { ideal: Q.w }, height: { ideal: Q.h }, frameRate: { ideal: Q.fps } },
    }).catch(() => navigator.mediaDevices.getUserMedia({ audio: true }));
    camTrack = local.getVideoTracks()[0] ?? null;
    if (camTrack && opts.camera === false) camTrack.enabled = false;
    set({ local, camera: !!camTrack && opts.camera !== false });
    const { iceServers } = await fn<{ sessionId: string; iceServers: RTCIceServer[] }>({ action: "join", callId });
    pc = new RTCPeerConnection({ iceServers, bundlePolicy: "max-bundle" });
    pc.ontrack = (e) => {
      const who = mids.get(e.transceiver.mid ?? "");
      if (!who) return;
      const s = streams.get(who.email) ?? new MediaStream();
      s.getTracks().filter((t) => t.kind === e.track.kind).forEach((t) => s.removeTrack(t));
      s.addTrack(e.track);
      streams.set(who.email, s);
      refreshPeers();
    };
    pc.onconnectionstatechange = () => { if (pc?.connectionState === "failed") set({ status: "error", error: "The call connection dropped. Leave and join again." }); };
    // Send: one transceiver for the mic, one for the camera (even if off, so turning it on needs no new track).
    const audio = local.getAudioTracks()[0];
    const tA = pc.addTransceiver(audio, { direction: "sendonly" });
    const tV = camTrack ? pc.addTransceiver(camTrack, { direction: "sendonly", sendEncodings: [{ maxBitrate: Q.kbps * 1000 }] }) : null;
    videoSender = tV?.sender ?? null;
    await serial(async () => {
      await pc!.setLocalDescription(await pc!.createOffer());
      const tracks = [{ mid: tA.mid, trackName: "audio" }, ...(tV ? [{ mid: tV.mid, trackName: "video" }] : [])];
      const { answer } = await fn<{ answer: RTCSessionDescriptionInit }>({ action: "push", callId, offer: pc!.localDescription, tracks });
      await pc!.setRemoteDescription(answer);
    });
    set({ status: "live" });
    watchSpeaking(local);
    // Who's in the call, live.
    channel = sb.channel(`call-${callId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "call_members", filter: `call_id=eq.${callId}` }, () => void loadMembers())
      .subscribe();
    await loadMembers();
    pingTimer = window.setInterval(() => { void fn({ action: "ping", callId, muted: state?.muted, camera: state?.camera, kbps: state ? QUALITIES[sentQ].kbps : undefined }).then((r) => { const g = r as { gone?: boolean; limit?: string }; if (g.limit) endWith(g.limit); else if (g.gone) void leaveCall(); }).catch(() => {}); void loadMembers(); }, 30_000);
  } catch (e) {
    set({ status: "error", error: e instanceof Error ? e.message : "Couldn't join the call" });
    cleanup();
  }
}

let members: { email: string; muted: boolean; camera: boolean; tracks: string[]; joined_at: string }[] = [];
async function loadMembers() {
  if (!sb || !state) return;
  const { data } = await sb.from("call_members").select("email, muted, camera, tracks, joined_at, left_at").eq("call_id", state.callId).is("left_at", null).order("joined_at");
  members = (data ?? []) as typeof members;
  const want = members.filter((m) => m.email !== me).flatMap((m) => m.tracks.map((t) => ({ email: m.email, trackName: t }))).filter((t) => !pulled.has(`${t.email}|${t.trackName}`));
  // People who left: drop their picture.
  for (const e of [...streams.keys()]) if (!members.some((m) => m.email === e)) { streams.delete(e); for (const k of [...pulled]) if (k.startsWith(`${e}|`)) pulled.delete(k); }
  refreshPeers();
  if (want.length) await serial(() => pull(want));
}

async function pull(want: { email: string; trackName: string }[]) {
  if (!pc || !state) return;
  want.forEach((t) => pulled.add(`${t.email}|${t.trackName}`));
  try {
    const r = await fn<{ offer: RTCSessionDescriptionInit | null; tracks: { mid: string; trackName: string; email: string; error?: string }[] }>({ action: "pull", callId: state.callId, tracks: want });
    for (const t of r.tracks) if (!t.error && t.email) mids.set(t.mid, { email: t.email, trackName: t.trackName });
    for (const w of want) if (!r.tracks.some((t) => t.email === w.email && t.trackName === w.trackName && !t.error)) pulled.delete(`${w.email}|${w.trackName}`);
    if (r.offer) {
      await pc.setRemoteDescription(r.offer);
      await pc.setLocalDescription(await pc.createAnswer());
      await fn({ action: "renegotiate", callId: state.callId, answer: pc.localDescription });
    }
  } catch {
    want.forEach((t) => pulled.delete(`${t.email}|${t.trackName}`));
  }
}

function refreshPeers() {
  if (!state) return;
  set({ peers: members.filter((m) => m.email !== me).map((m) => ({ ...m, stream: streams.get(m.email) ?? new MediaStream() })) });
}

export function toggleMute() {
  if (!state?.local) return;
  const muted = !state.muted;
  state.local.getAudioTracks().forEach((t) => { t.enabled = !muted; });
  set({ muted });
  void fn({ action: "ping", callId: state.callId, muted, camera: state.camera }).catch(() => {});
}

export function toggleCamera() {
  if (!state || !camTrack || state.sharing) return;
  const camera = !state.camera;
  camTrack.enabled = camera;
  set({ camera });
  void fn({ action: "ping", callId: state.callId, muted: state.muted, camera }).catch(() => {});
}

/** Shares your screen in place of your camera (same track for the others). */
export async function toggleShare() {
  if (!state || !videoSender) return;
  if (state.sharing) {
    // Stop the screen capture itself, so the browser's "sharing" indicator goes away.
    const t = screenTrack; screenTrack = null;
    t?.stop();
    await videoSender.replaceTrack(camTrack);
    if (camTrack) camTrack.enabled = camBefore;
    set({ sharing: false, camera: camBefore, local: new MediaStream([...(state.local?.getAudioTracks() ?? []), ...(camTrack ? [camTrack] : [])]) });
    void fn({ action: "ping", callId: state.callId, muted: state.muted, camera: camBefore }).catch(() => {});
    return;
  }
  const screen = await navigator.mediaDevices.getDisplayMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 15 } }, audio: false }).catch(() => null);
  const track = screen?.getVideoTracks()[0];
  if (!track) return;
  screenTrack = track; camBefore = state.camera;
  track.onended = () => { if (state?.sharing) void toggleShare(); };
  await videoSender.replaceTrack(track);
  set({ sharing: true, camera: true, local: new MediaStream([...(state.local?.getAudioTracks() ?? []), track]) });
  void fn({ action: "ping", callId: state.callId, muted: state.muted, camera: true }).catch(() => {});
}

/** What the camera is sending right now (lower than the pick while you're quiet in a big call). */
let sentQ: Quality = "hd";
async function sendAs(q: Quality) {
  if (!state || q === sentQ) return;
  sentQ = q;
  const Q = QUALITIES[q];
  await camTrack?.applyConstraints({ width: { ideal: Q.w }, height: { ideal: Q.h }, frameRate: { ideal: Q.fps } }).catch(() => {});
  if (videoSender) {
    const p = videoSender.getParameters();
    if (p.encodings?.[0]) { p.encodings[0].maxBitrate = Q.kbps * 1000; await videoSender.setParameters(p).catch(() => {}); }
  }
  void fn({ action: "ping", callId: state.callId, muted: state.muted, camera: state.camera, kbps: Q.kbps }).catch(() => {});
}

/** Changes the camera quality during a call (and for next time), within what's allowed here. */
export async function setQuality(quality: Quality) {
  if (state && !allowedQualities(me, state.group).includes(quality)) return;
  try { localStorage.setItem(QKEY, quality); } catch { /* */ }
  if (!state) return;
  set({ quality });
  await sendAs(quality);
  checkQuiet();
}

// In calls of more than 4 people, your video drops to 360p after 30 s without talking.
const QUIET_MS = 30_000;
let lastSpoke = Date.now();
let audioCtx: AudioContext | null = null;
let speakTimer: number | undefined;
function watchSpeaking(local: MediaStream) {
  const track = local.getAudioTracks()[0];
  if (!track) return;
  try {
    audioCtx = new AudioContext();
    const an = audioCtx.createAnalyser();
    an.fftSize = 512;
    audioCtx.createMediaStreamSource(new MediaStream([track])).connect(an);
    const buf = new Uint8Array(an.fftSize);
    lastSpoke = Date.now();
    speakTimer = window.setInterval(() => {
      an.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += (v - 128) * (v - 128);
      if (!state?.muted && Math.sqrt(sum / buf.length) > 6) lastSpoke = Date.now();
      checkQuiet();
    }, 500);
  } catch { /* no Web Audio: keep the picked quality */ }
}
function checkQuiet() {
  if (!state || state.audioOnly || state.sharing) return;
  const big = state.peers.length + 1 > 4;
  void sendAs(big && Date.now() - lastSpoke > QUIET_MS ? "low" : state.quality);
}

export const setSmall = (small: boolean) => { if (state) set({ small }); };

function cleanup() {
  window.clearInterval(speakTimer);
  void audioCtx?.close().catch(() => {}); audioCtx = null;
  window.clearInterval(pingTimer);
  if (channel && sb) void sb.removeChannel(channel);
  channel = null;
  pc?.close(); pc = null;
  state?.local?.getTracks().forEach((t) => t.stop());
  camTrack?.stop(); camTrack = null; videoSender = null;
  screenTrack?.stop(); screenTrack = null;
}

/** The call was ended for everyone (e.g. out of free data): show why. */
function endWith(message: string) {
  if (!state) return;
  cleanup();
  set({ status: "error", error: message, peers: [], local: null });
}

export async function leaveCall() {
  if (!state) return;
  const id = state.callId;
  cleanup();
  set(null);
  if (sb) await fn({ action: "leave", callId: id }).catch(() => {});
}

window.addEventListener("pagehide", () => {
  if (!state || !sb) return;
  // Best effort: the server also drops people it hasn't heard from in 90 s.
  void fn({ action: "leave", callId: state.callId }).catch(() => {});
});
