// Every download you asked for, for the whole site: runs several at once, keeps
// going while you're on other pages, and is listed in the
// bell's Notifications with its link for 7 days. Kept in this browser.
import { useSyncExternalStore } from "react";
import { cancelJob, jobStatus, markAwake, startJob, wake } from "./backend";
import { isOff } from "./maintenance";
import { prepareServer, type Preset } from "./youtube";

export type DlStatus = "waking" | "queued" | "working" | "saving" | "backup?" | "ready" | "failed" | "expired";
export interface Dl {
  id: string; videoId: string; title: string; preset: Preset; created: number;
  status: DlStatus; progress: number | null; stage: string;
  engine: "render" | "rapidapi";
  jobId?: string; link?: string; expiresAt?: number; kept?: boolean;
  error?: string; seen: boolean; saved?: boolean;
}

const KEY = "vortex.downloads";
const WEEK = 7 * 24 * 3600_000;
const ACTIVE: DlStatus[] = ["waking", "queued", "working", "saving"];
export const isActive = (d: Dl) => ACTIVE.includes(d.status);

let list: Dl[] = (() => {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]") as Dl[];
    return raw.filter((d) => Date.now() - d.created < WEEK);
  } catch { return []; }
})();
const subs = new Set<() => void>();
function commit(next: Dl[]) {
  list = next;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* */ }
  subs.forEach((f) => f());
}
const patch = (id: string, p: Partial<Dl>) => commit(list.map((d) => (d.id === id ? { ...d, ...p } : d)));
const get = (id: string) => list.find((d) => d.id === id);
const sub = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const snap = () => list;
/** Downloads you canceled (so a step still in flight doesn't bring them back). */
const canceled = new Set<string>();
const aborts = new Map<string, AbortController>();
export function useDownloads(): Dl[] { return useSyncExternalStore(sub, snap, snap); }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Hands a finished file to the browser (it saves it with its name). */
export function saveLink(url: string) {
  const a = document.createElement("a");
  a.href = url; a.rel = "noopener";
  document.body.append(a); a.click(); a.remove();
}

function finish(id: string, link: string, expiresAt: number | null | undefined, kept: boolean, engine: Dl["engine"]) {
  patch(id, { status: "ready", progress: 1, stage: "Ready", link, expiresAt: expiresAt ? expiresAt * (expiresAt < 1e12 ? 1000 : 1) : undefined, kept, engine, seen: false, saved: true });
  saveLink(link);
}

function needBackup(id: string, why: string) {
  if (isOff("rapidapi")) patch(id, { status: "failed", stage: "Failed", error: `${why} The backup downloader is in maintenance. Try again later.`, seen: false });
  else patch(id, { status: "backup?", stage: why, seen: false });
}

/** Follows a server job until it's done. */
async function follow(id: string) {
  let misses = 0;
  const end = Date.now() + 30 * 60_000;
  while (Date.now() < end) {
    const d = get(id);
    if (!d?.jobId || !isActive(d)) return;
    await sleep(3500);
    if (canceled.has(id)) return;
    let job;
    try { job = await jobStatus(d.jobId); } catch { if (++misses > 6) break; continue; }
    if (canceled.has(id)) return;
    if (job === null) { needBackup(id, "The download server restarted and lost this download."); return; }
    misses = 0;
    if (job.status === "completed" && job.link) { finish(id, job.link, job.expiresAt, !!job.kept, "render"); return; }
    if (job.status === "failed" || job.status === "canceled") { needBackup(id, job.error?.message ?? "The download server couldn't get this video."); return; }
    const status: DlStatus = job.status === "queued" ? "queued" : job.phase === "saving" ? "saving" : "working";
    patch(id, {
      status, progress: job.progress || null,
      stage: status === "queued" ? "Waiting in line" : status === "saving" ? "Saving for 7 days" : job.phase === "downloading" ? "Downloading" : job.phase === "refreshing" ? "Getting fresh YouTube sign-in" : "Preparing",
    });
  }
  needBackup(id, "Lost the download server.");
}

/** Starts a download (several can run at once). */
export function startDownload(videoId: string, title: string, preset: Preset): string {
  const id = crypto.randomUUID();
  commit([{ id, videoId, title, preset, created: Date.now(), status: "waking", progress: null, stage: "Starting", engine: "render", seen: true }, ...list]);
  window.dispatchEvent(new Event("vx-open-notes"));  // show it in the bell's Notifications
  void (async () => {
    if (isOff("render")) { needBackup(id, "Vortex's download server is in maintenance."); return; }
    try {
      if (!(await wake(undefined, () => patch(id, { stage: "Waking up the server" })))) throw new Error("The download server didn't answer.");
      markAwake();
      if (canceled.has(id)) return;
      const jobId = await startJob(videoId, title, preset);
      if (canceled.has(id)) { void cancelJob(jobId); return; }
      patch(id, { jobId, status: "queued", stage: "Preparing" });
      await follow(id);
    } catch (e) {
      if (canceled.has(id)) return;
      needBackup(id, e instanceof Error ? e.message : "The download server didn't work.");
    }
  })();
  return id;
}

/** After saying yes to the RapidAPI backup. */
export async function backupRapid(id: string) {
  const d = get(id);
  if (!d?.preset.server) return;
  patch(id, { status: "working", engine: "rapidapi", progress: 0, stage: "Preparing (RapidAPI)", error: undefined });
  try {
    const ac = new AbortController(); aborts.set(id, ac);
    const url = await prepareServer(d.videoId, d.preset.server, (x) => patch(id, { progress: x }), ac.signal);
    if (canceled.has(id)) return;
    // RapidAPI's links last a few hours, not 7 days.
    finish(id, url, Math.floor((Date.now() + 3 * 3600_000) / 1000), false, "rapidapi");
  } catch (e) {
    if (canceled.has(id)) return;
    patch(id, { status: "failed", stage: "Failed", error: e instanceof Error ? e.message : "The backup downloader didn't work.", seen: false });
  } finally { aborts.delete(id); }
}

export function decline(id: string) { patch(id, { status: "failed", stage: "Failed", error: "Not downloaded (backup declined).", seen: true }); }
/** Stops a running download (on the server too) and takes it off the list. */
export function cancel(id: string) {
  const d = get(id);
  if (!d) return;
  canceled.add(id);
  aborts.get(id)?.abort();
  if (d.jobId && d.engine === "render") void cancelJob(d.jobId);
  remove(id);
}
export function remove(id: string) { commit(list.filter((d) => d.id !== id)); }
export function markSeen() { if (list.some((d) => !d.seen && !isActive(d) && d.status !== "backup?")) commit(list.map((d) => (isActive(d) || d.status === "backup?" ? d : { ...d, seen: true }))); }
export function clearFinished() { commit(list.filter((d) => isActive(d) || d.status === "backup?")); }

/** Saves a finished file again (a fresh link if the server still has it). */
export async function saveAgain(id: string) {
  const d = get(id);
  if (!d?.link) return;
  if (d.kept || d.engine === "rapidapi" || !d.jobId) {
    if (d.expiresAt && d.expiresAt < Date.now()) { patch(id, { status: "expired" }); return; }
    saveLink(d.link); return;
  }
  // Not kept for 7 days: only while the server is awake.
  try {
    const job = await jobStatus(d.jobId);
    if (job?.link) { patch(id, { link: job.link }); saveLink(job.link); return; }
  } catch { /* asleep */ }
  patch(id, { status: "expired", error: "The server went to sleep and this file wasn't kept (too big for 7-day storage)." });
}

// On load: pick up downloads that were running, and expire old links.
setTimeout(() => {
  for (const d of list) {
    if (d.status === "ready" && d.expiresAt && d.kept && d.expiresAt < Date.now()) patch(d.id, { status: "expired" });
    else if (isActive(d)) {
      if (d.jobId) void follow(d.id);
      else patch(d.id, { status: "failed", stage: "Failed", error: "Stopped when the page closed. Try again." });
    }
  }
}, 0);
