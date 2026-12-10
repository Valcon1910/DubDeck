// Downloads through Vortex's own download server (yt-dlp on Render, later
// Oracle), reached through the site's /api proxy, which adds the server's key.
// No daily limit. The free Render server sleeps when unused, so the first
// download after a quiet spell waits for it to wake. If the server is missing,
// asleep for too long, or blocked by YouTube, callers fall back to RapidAPI.
import type { Preset } from "./youtube";

export type ServerStage = "Waking up the server" | "Preparing" | "Downloading";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function api<T>(path: string, init?: RequestInit): Promise<{ status: number; data: T | null }> {
  const res = await fetch(`./api/vx/${path}`, { ...init, headers: { "Content-Type": "application/json" }, cache: "no-store" });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json().catch(() => null) : null;
  return { status: res.status, data: data as T | null };
}

let awake = 0;
export const markAwake = () => { awake = Date.now(); };
/** Waits (up to ~75 s) until the server answers. False if it never does. */
export async function wake(signal: AbortSignal | undefined, onStage: (s: ServerStage) => void): Promise<boolean> {
  if (Date.now() - awake < 5 * 60_000) return true;
  const end = Date.now() + 75_000;
  let first = true;
  while (Date.now() < end && !signal?.aborted) {
    try {
      // A made-up job: a living server answers 404 in JSON.
      const r = await api<{ error?: unknown }>("jobs/ping");
      if (r.status === 404 && r.data) { awake = Date.now(); return true; }
      if (r.status === 401 || r.status === 403) return false; // not linked to this site
    } catch { /* still starting */ }
    if (first) { onStage("Waking up the server"); first = false; }
    await sleep(4000);
  }
  return false;
}

/** What to ask the server for, from the picked format. */
function request(p: Preset) {
  if (p.kind === "audio") return { kind: "audio", audioFormat: p.ext === "m4a" ? "m4a" : "mp3" };
  const h = Number(p.server ?? p.label.match(/(\d{3,4})p/)?.[1] ?? 0);
  const quality = [2160, 1440, 1080, 720, 480, 360].find((q) => h >= q);
  return { kind: "video", quality: quality ? String(quality) : "best" };
}

export interface Job { status: string; phase: string; progress: number; link?: string | null; expiresAt?: number | null; kept?: boolean; error?: { message: string } | null }

/** Starts a job on the server; resolves to its id. */
export async function startJob(videoId: string, title: string, p: Preset): Promise<string> {
  const made = await api<{ id?: string }>("jobs", {
    method: "POST",
    body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}`, title: title.slice(0, 500), ...request(p) }),
  });
  if (!made.data?.id) throw new Error(`The download server refused it (HTTP ${made.status})`);
  return made.data.id;
}

export interface FoundVideo { id: string; title: string; channelId?: string | null; channelTitle?: string | null; duration?: number | null; views?: number | null; thumb: string }
/** Searches YouTube with yt-dlp on the server (it waits its turn when the server is busy). */
export async function serverSearch(q: string, signal?: AbortSignal): Promise<FoundVideo[]> {
  if (!(await wake(signal, () => {}))) throw new Error("The download server didn't answer.");
  const res = await fetch(`./api/vx/search?q=${encodeURIComponent(q)}`, { signal, cache: "no-store" });
  const data = await res.json().catch(() => null) as { items?: FoundVideo[]; error?: { message?: string } } | null;
  if (!res.ok || !data?.items) throw new Error(data?.error?.message ?? `Search failed (HTTP ${res.status})`);
  return data.items;
}

/** One look at a job. null: the server forgot it (it restarted). */
/** Asks the server to stop a download (best effort). */
export async function cancelJob(id: string): Promise<void> {
  await api(`jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" }).catch(() => {});
}

export async function jobStatus(id: string): Promise<Job | null> {
  const j = await api<Job>(`jobs/${id}`);
  if (j.status === 404) return null;
  if (!j.data) throw new Error(`HTTP ${j.status}`);
  return j.data;
}

/**
 * Makes the file on the server and returns a link that saves it (with its
 * name). Throws if the server can't, so the caller can use RapidAPI instead.
 */
export async function serverDownload(videoId: string, title: string, p: Preset,
  onProgress: (stage: ServerStage, progress: number | null) => void, signal?: AbortSignal): Promise<string> {
  if (!(await wake(signal, (s) => onProgress(s, null)))) throw new Error("The download server didn't answer");
  onProgress("Preparing", 0);
  const made = await api<{ id?: string }>("jobs", {
    method: "POST", signal,
    body: JSON.stringify({ url: `https://www.youtube.com/watch?v=${videoId}`, title: title.slice(0, 500), ...request(p) }),
  });
  const id = made.data?.id;
  if (!id) throw new Error(`The download server refused it (HTTP ${made.status})`);
  const end = Date.now() + 20 * 60_000;
  let misses = 0;
  while (Date.now() < end) {
    if (signal?.aborted) throw new DOMException("Stopped", "AbortError");
    await sleep(3500); // stays well under the site proxy's 1000 requests an hour
    let j: { status: number; data: Job | null };
    try { j = await api<Job>(`jobs/${id}`, { signal }); } catch { if (++misses > 5) throw new Error("Lost the download server"); continue; }
    if (!j.data) { if (++misses > 5) throw new Error("Lost the download server"); continue; }
    misses = 0;
    const job = j.data;
    if (job.status === "completed" && job.link) return job.link;
    if (job.status === "failed" || job.status === "canceled") throw new Error(job.error?.message ?? "The download server couldn't get this video");
    onProgress(job.phase === "downloading" ? "Downloading" : "Preparing", job.progress || null);
  }
  throw new Error("The download server took too long");
}
