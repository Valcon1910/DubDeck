// One video call at a time, for the whole site (it keeps going on other pages).
// Media goes through Cloudflare Realtime's SFU: you send your camera and mic
// once, and receive each other person's tracks from Cloudflare. The vortex-call
// Supabase function does the talking to Cloudflare.
import { useSyncExternalStore } from "react";
import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

export interface Peer { email: string; muted: boolean; camera: boolean; tracks: string[]; stream: MediaStream; joined_at: string }
export interface CallState {
  callId: string; conversationId: string; status: "joining" | "live" | "ended" | "error"; error?: string;
  local: MediaStream | null; muted: boolean; camera: boolean; sharing: boolean;
  peers: Peer[]; small: boolean;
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

export async function joinCall(client: SupabaseClient, myEmail: string, callId: string, conversationId: string, opts: { camera?: boolean } = {}) {
  if (state && state.status !== "ended") { if (state.callId === callId) { set({ small: false }); return; } await leaveCall(); }
  sb = client; me = myEmail;
  mids.clear(); pulled.clear(); streams.clear();
  set({ callId, conversationId, status: "joining", local: null, muted: false, camera: opts.camera !== false, sharing: false, peers: [], small: false });
  try {
    const local = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
      video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 24 } },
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
    const tV = camTrack ? pc.addTransceiver(camTrack, { direction: "sendonly", sendEncodings: [{ maxBitrate: 450_000 }] }) : null;
    videoSender = tV?.sender ?? null;
    await serial(async () => {
      await pc!.setLocalDescription(await pc!.createOffer());
      const tracks = [{ mid: tA.mid, trackName: "audio" }, ...(tV ? [{ mid: tV.mid, trackName: "video" }] : [])];
      const { answer } = await fn<{ answer: RTCSessionDescriptionInit }>({ action: "push", callId, offer: pc!.localDescription, tracks });
      await pc!.setRemoteDescription(answer);
    });
    set({ status: "live" });
    // Who's in the call, live.
    channel = sb.channel(`call-${callId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "call_members", filter: `call_id=eq.${callId}` }, () => void loadMembers())
      .subscribe();
    await loadMembers();
    pingTimer = window.setInterval(() => { void fn({ action: "ping", callId, muted: state?.muted, camera: state?.camera }).then((r) => { if ((r as { gone?: boolean }).gone) void leaveCall(); }).catch(() => {}); void loadMembers(); }, 30_000);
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
  const screen = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15 }, audio: false }).catch(() => null);
  const track = screen?.getVideoTracks()[0];
  if (!track) return;
  screenTrack = track; camBefore = state.camera;
  track.onended = () => { if (state?.sharing) void toggleShare(); };
  await videoSender.replaceTrack(track);
  set({ sharing: true, camera: true, local: new MediaStream([...(state.local?.getAudioTracks() ?? []), track]) });
  void fn({ action: "ping", callId: state.callId, muted: state.muted, camera: true }).catch(() => {});
}

export const setSmall = (small: boolean) => { if (state) set({ small }); };

function cleanup() {
  window.clearInterval(pingTimer);
  if (channel && sb) void sb.removeChannel(channel);
  channel = null;
  pc?.close(); pc = null;
  state?.local?.getTracks().forEach((t) => t.stop());
  camTrack?.stop(); camTrack = null; videoSender = null;
  screenTrack?.stop(); screenTrack = null;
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
