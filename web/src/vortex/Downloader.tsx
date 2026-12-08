import { useRef, useState } from "react";
import { MaintenanceNotice, useMaintenance, type Service } from "./maintenance";
import { useContent } from "./content";
import { combine, preloadMerger } from "./merge";
import { Tutorial } from "./Tutorial";
import { Browse } from "./Browse";
import { watchUrl, type VideoItem } from "./ytsearch";
import { Editable, useEdit } from "./editable";
import { serverDownload } from "./backend";
import {
  bestThumb, buildPresets, fetchInfo, formatBytes, formatDuration, parseVideoId, isOpaqueRedirect, resolveRedirect, prepareServer, relayUrl, safeFilename,
  StreamError, type Preset, type StreamInfo,
} from "./youtube";

// Download in pieces so no single request through the site's proxy is too large.
const CHUNK = 8 * 1024 * 1024;
// Received data is packed into Blobs every 32 MB, which the browser can keep
// out of the page's memory, so large videos don't run the tab out of memory.
const PACK = 32 * 1024 * 1024;

class BlockedError extends Error {}

type SaveState = { key: string; progress: number | null; stage: string } | null;

/** Download the whole file as a Blob, in ranged pieces when the server supports them. */
async function download(url: string, total: number | null, type: string, onProgress: (p: number | null) => void, chunk = CHUNK): Promise<Blob> {
  const packed: Blob[] = [];
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  let got = 0;
  const pack = () => {
    if (pending.length) packed.push(new Blob(pending as BlobPart[]));
    pending = []; pendingBytes = 0;
  };
  for (;;) {
    const start = got;
    const end = total ? Math.min(start + chunk, total) - 1 : start + chunk - 1;
    let res: Response;
    try {
      res = await fetch(url, { headers: { Range: `bytes=${start}-${end}` } });
    } catch {
      throw new Error("blocked by the browser (no permission to read the file)");
    }
    if (res.status === 416 && start > 0) break; // nothing left
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}${res.redirected ? ` after a redirect to ${new URL(res.url).hostname}` : ""}`);
    if (/text\/html|application\/json/.test(res.headers.get("content-type") ?? "")) {
      throw new Error(`got a web page instead of the video (HTTP ${res.status}, ${res.headers.get("content-type")})`);
    }
    const ranged = res.status === 206;
    if (!ranged && start > 0) throw new Error("range ignored");
    const fromRange = Number(res.headers.get("content-range")?.split("/")[1]);
    if (!total) total = (ranged ? fromRange : Number(res.headers.get("content-length"))) || null;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending.push(value);
      pendingBytes += value.length;
      got += value.length;
      if (pendingBytes >= PACK) pack();
      onProgress(total ? Math.min(got / total, 1) : null);
    }
    if (!ranged) break; // the whole file came at once
    if (got === start) break;
    if (total ? got >= total : got - start < end - start + 1) break;
  }
  pack();
  if (!got) throw new Error("empty");
  return new Blob(packed, { type });
}

export function Downloader() {
  const c = useContent().downloader;
  const edit = useEdit();
  const [link, setLink] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<StreamInfo | null>(null);
  const [presets, setPresets] = useState<Preset[]>([]);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [saving, setSaving] = useState<SaveState>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const [tutorial, setTutorial] = useState(false);
  const [fallback, setFallback] = useState<Preset | null>(null);
  const maint = useMaintenance();
  /** Which downloader made the last file (shown in the dropdown at the top). */
  const [engine, setEngine] = useState<"render" | "rapidapi" | null>(null);
  // Render failed or is off: ask before using the RapidAPI backup (not recommended).
  const [rapidAsk, setRapidAsk] = useState<{ why: string; done: (ok: boolean) => void } | null>(null);
  const askRapid = (why: string) => new Promise<boolean>((done) => setRapidAsk({ why, done: (ok) => { setRapidAsk(null); done(ok); } }));
  /** Whether to use the RapidAPI backup after Render didn't work (or is off). */
  async function askBackup(renderOff: boolean): Promise<boolean> {
    if (maint.has("rapidapi")) {
      setError(renderOff ? "The downloaders are in maintenance. They'll be available again later." : "The download server didn't work, and the backup downloader is in maintenance. Try again later.");
      return false;
    }
    return askRapid(renderOff ? "Vortex's download server is in maintenance." : "Vortex's download server couldn't download this.");
  }
  const [ready, setReady] = useState<{ label: string; url: string } | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [chosen, setChosen] = useState<VideoItem[]>([]);
  const [batchKind, setBatchKind] = useState<"best" | "360" | "audio">("best");
  const [batch, setBatch] = useState<{ n: number; of: number; title: string; progress: number | null } | null>(null);
  const select = {
    on: selecting, ids: new Set(chosen.map((v) => v.id)), setOn: setSelecting,
    toggle: (v: VideoItem) => setChosen((l) => l.some((x) => x.id === v.id) ? l.filter((x) => x.id !== v.id) : [...l, v]),
  };

  /** Download every chosen video, one after another (the browser asks to save each). */
  async function downloadAll() {
    if (batch || !chosen.length) return;
    setError(null); setNotice(null);
    const list = [...chosen];
    const failed: string[] = [];
    let backup: boolean | null = null; // asked once per batch
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      setBatch({ n: i + 1, of: list.length, title: v.title, progress: 0 });
      const prog = (x: number | null) => setBatch({ n: i + 1, of: list.length, title: v.title, progress: x });
      try {
        const { info } = await fetchInfo(v.id);
        const ps = buildPresets(info);
        const p = ps.find((x) => x.key === (batchKind === "audio" ? "amp3" : batchKind === "360" ? "s360" : "s1080"))!;
        const url = await (maint.has("render") ? Promise.reject(new Error("maintenance")) : serverDownload(info.id, info.title, p, (_s, x) => prog(x)))
          .catch(async () => {
            if (backup === null) backup = await askBackup(maint.has("render"));
            if (!backup) throw new Error("no backup");
            return prepareServer(info.id, p.server!, (x) => prog(x));
          });
        const a = document.createElement("a");
        a.href = url; a.rel = "noopener";
        document.body.append(a); a.click(); a.remove();
        await new Promise((r) => setTimeout(r, 1500)); // let the browser start this save before the next
      } catch {
        failed.push(v.title);
      }
    }
    setBatch(null);
    const ok = list.length - failed.length;
    setChosen((l) => l.filter((v) => failed.includes(v.title)));
    if (failed.length) setError(`${ok} of ${list.length} downloaded. These didn't work (still selected, try again or pick another quality): ${failed.join(" · ")}`);
    else { setNotice(`All ${list.length} videos were saved. On iPad they're in Files → Downloads.`); setSelecting(false); }
  }

  const [search, setSearch] = useState<{ q: string; n: number } | null>(null);

  /** A link (or video id) shows its formats; anything else searches YouTube. */
  function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const text = link.trim();
    if (!text) return;
    if (parseVideoId(text) || isOpaqueRedirect(text)) { void lookUp(); return; }
    setError(null); setNotice(null);
    setSearch({ q: text, n: Date.now() });
  }

  function pick(v: VideoItem) {
    setLink(watchUrl(v.id));
    void lookUp(v.id);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function lookUp(direct?: string) {
    setError(null); setNotice(null);
    let id = direct ?? parseVideoId(link);
    if (!id && isOpaqueRedirect(link)) {
      setBusy(true);
      id = await resolveRedirect(link).catch(() => null);
      setBusy(false);
      if (id) setLink(watchUrl(id));
      else { setError("Couldn't follow that Google link. Open it, then copy the YouTube address and paste it here."); return; }
    }
    if (!id) { setError("That doesn't look like a YouTube link. Paste the whole link from the Share button."); return; }
    abort.current?.abort();
    const ctrl = new AbortController();
    abort.current = ctrl;
    setBusy(true); setInfo(null); setPresets([]);
    try {
      const { info, remaining } = await fetchInfo(id, ctrl.signal);
      setInfo(info); setPresets(buildPresets(info)); setRemaining(remaining);
    } catch (err) {
      if ((err as Error).name !== "AbortError") {
        setError(err instanceof StreamError ? err.message : "Something went wrong. Try again.");
      }
    } finally {
      if (abort.current === ctrl) setBusy(false);
    }
  }

  async function paste() {
    try {
      const text = await navigator.clipboard.readText();
      if (text) setLink(text.trim());
    } catch {
      setNotice("Paste isn't allowed here. Tap the box and paste with the keyboard.");
    }
  }

  function openDirect(p: Preset) {
    window.open(p.url, "_blank", "noopener,noreferrer");
    setNotice(
      "The file opened in a new tab. To keep it: tap Share → Save to Files. " +
      "Or come back, press and hold the button, and choose “Download Linked File”.",
    );
  }

  /** Fetch one file: through the site's own address first, then straight from YouTube. */
  async function fetchFile(url: string, bytes: number | null, type: string, onProgress: (p: number | null) => void): Promise<Blob> {
    const reasons: string[] = [];
    const relay = relayUrl(url);
    const attempts: [string, string, number][] = [
      ...(relay ? [["site relay", relay, CHUNK], ["site relay, small pieces", relay, 1024 * 1024]] as [string, string, number][] : []),
      ["YouTube directly", url, CHUNK],
    ];
    for (const [label, u, size] of attempts) {
      try { return await download(u, bytes, type, onProgress, size); } catch (e) { reasons.push(`${label}: ${(e as Error).message}`); }
    }
    throw new BlockedError(reasons.join(" · "));
  }

  function hand(file: Blob, name: string) {
    const href = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = href;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 10 * 60_000);
    setNotice(`Saved as “${name}”. On iPad it's in the Files app → Downloads. Tap “How to save to Files” for help.`);
  }

  async function save(p: Preset) {
    if (!info || saving) return;
    setNotice(null); setError(null); setFallback(null); setReady(null);
    const name = safeFilename(info.title, p.ext);
    // 1. Vortex's own download server (no daily limit).
    const renderOff = maint.has("render");
    if (!renderOff) setSaving({ key: p.key, progress: null, stage: "Preparing" });
    try {
      if (renderOff) throw new Error("maintenance");
      const url = await serverDownload(info.id, info.title, p, (stage, progress) => setSaving({ key: p.key, progress, stage }));
      const a = document.createElement("a");
      a.href = url; a.rel = "noopener";
      document.body.append(a); a.click(); a.remove();
      setReady({ label: p.label, url }); setEngine("render");
      const msg = `Ready! “${p.label}” is saving now. On iPad it goes to Files → Downloads. If nothing happened, tap “Save again”.`;
      setNotice(msg);
      setTimeout(() => setNotice((n) => (n === msg ? null : n)), 20_000);
      setSaving(null);
      return;
    } catch {
      // 2. The RapidAPI backup below, only if they say yes.
      setSaving(null);
      if (!(await askBackup(renderOff))) {
        setError((e) => e ?? "The download didn't work. Try again later, or pick another quality.");
        return;
      }
    }
    if (p.server) {
      setSaving({ key: p.key, progress: 0, stage: "Preparing" });
      try {
        const url = await prepareServer(info.id, p.server, (x) => setSaving({ key: p.key, progress: x, stage: "Preparing" }));
        // The download server sends the finished file as a normal download
        // (with the video's name) but doesn't let the page read it, so the
        // browser saves it straight from there.
        const a = document.createElement("a");
        a.href = url; a.rel = "noopener";
        document.body.append(a); a.click(); a.remove();
        setReady({ label: p.label, url }); setEngine("rapidapi");
        // The page can't see the browser's download finish, so the message
        // says it was handed over, then clears itself.
        const msg = `Ready! “${p.label}” was handed to your browser and is saving now. Safari shows the progress in its ⬇ button (“of ?” is normal). On iPad it goes to Files → Downloads. If nothing happened, tap “Save again”.`;
        setNotice(msg);
        setTimeout(() => setNotice((n) => (n === msg ? null : n)), 20_000);
      } catch (e) {
        setFallback(presets.find((x) => x.kind === "video" && !x.audio && !x.server) ?? null);
        setError(e instanceof StreamError ? e.message : "The HD download stopped. Check the connection and try again.");
      } finally {
        setSaving(null);
      }
      return;
    }
    if (p.audio) {
      // Picture + sound → one MP4 with sound, made on this device.
      preloadMerger();
      const vBytes = (p.bytes ?? 0) - (p.audio.bytes ?? 0) || null;
      const share = p.bytes && p.audio.bytes ? (p.bytes - p.audio.bytes) / p.bytes : 0.9;
      setSaving({ key: p.key, progress: 0, stage: "Downloading video" });
      let step = "download";
      try {
        const video = await fetchFile(p.url, vBytes, "video/mp4", (x) => setSaving({ key: p.key, progress: x === null ? null : x * share * 0.95, stage: "Downloading video" }));
        const audio = await fetchFile(p.audio.url, p.audio.bytes, "audio/mp4", (x) => setSaving({ key: p.key, progress: x === null ? null : (share + x * (1 - share)) * 0.95, stage: "Downloading sound" }));
        step = "combine";
        setSaving({ key: p.key, progress: 0.95, stage: "Combining" });
        const out = await combine(video, audio, (x) => setSaving({ key: p.key, progress: 0.95 + x * 0.05, stage: "Combining" }));
        hand(out, name);
      } catch (e) {
        if (e instanceof BlockedError) setFallback(presets.find((x) => x.kind === "video" && !x.audio) ?? null);
        setError(e instanceof BlockedError
          ? `This quality couldn't be downloaded through the site. “Video 360p” and the audio still work. Details: ${e.message}`
          : step === "combine"
            ? "This device ran out of memory while combining such a large video. Close other tabs and apps and try again, or choose a lower quality."
            : "The download stopped. Check the connection and try again.");
      } finally {
        setSaving(null);
      }
      return;
    }
    setSaving({ key: p.key, progress: 0, stage: "Downloading" });
    try {
      const type = p.kind === "audio" ? (p.ext === "m4a" ? "audio/mp4" : "audio/webm") : "video/mp4";
      hand(await fetchFile(p.url, p.bytes, type, (progress) => setSaving({ key: p.key, progress, stage: "Downloading" })), name);
    } catch {
      // The video host didn't allow a direct save (or the link expired): open it instead.
      openDirect(p);
    } finally {
      setSaving(null);
    }
  }

  const groups: { kind: Preset["kind"]; title: string; note?: string }[] = [
    { kind: "video", title: "Video with sound", note: presets.some((x) => x.audio) ? "Qualities above 360p are combined from YouTube's separate picture and sound files on this device. It takes a few extra seconds." : undefined },
    { kind: "audio", title: "Audio only" },
  ];

  return (
    <section className="vx-page">
      {rapidAsk && (
        <div className="tut-backdrop" onClick={(e) => { if (e.target === e.currentTarget) rapidAsk.done(false); }}>
          <div className="tut vx-dialog" role="alertdialog" aria-modal="true" aria-labelledby="rapid-title">
            <div className="tut-head"><h2 id="rapid-title">Use the backup downloader?</h2></div>
            <p>{rapidAsk.why} You can switch to the RapidAPI backup instead, but it's <strong>not recommended</strong>: it has a small daily limit shared by everyone and can be slower.</p>
            <div className="vx-action-row">
              <button type="button" className="vx-btn vx-btn-ghost" onClick={() => rapidAsk.done(false)} autoFocus>Cancel</button>
              <button type="button" className="vx-btn vx-btn-primary" onClick={() => rapidAsk.done(true)}>Use RapidAPI anyway</button>
            </div>
          </div>
        </div>
      )}
      <header className="vx-page-head">
        <p className="vx-eyebrow">Utilities</p>
        <Editable as="h1" path="downloader.title" placeholder="Page title" />
        <Editable as="p" className="vx-muted" path="downloader.intro" placeholder="Introduction" multiline />
        <button type="button" inert={!!edit} className="vx-btn vx-btn-ghost vx-btn-sm vx-tutorial-btn" onClick={() => setTutorial(true)}>
          How to save to Files
        </button>
      </header>
      {maint.has("render") && maint.has("rapidapi") && <MaintenanceNotice service="render" />}
      <EngineInfo maint={maint} engine={engine} remaining={remaining} />
      {tutorial && <Tutorial onClose={() => setTutorial(false)} />}

      <form className="vx-search" onSubmit={submit} inert={!!edit}>
        <label className="sr-only" htmlFor="vx-link">Search YouTube or paste a link</label>
        <span className="vx-search-box">
        <input
            id="vx-link" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false}
            placeholder="Search YouTube or paste a link" value={link} onChange={(e) => setLink(e.target.value)}
          />
          {link && (
            <button type="button" className="vx-clear" aria-label="Clear" onClick={() => { setLink(""); setSearch(null); setInfo(null); setPresets([]); setError(null); setNotice(null); document.getElementById("vx-link")?.focus(); }}>×</button>
          )}
        </span>
        <button type="button" className="vx-btn vx-btn-ghost" onClick={paste}>Paste</button>
        <button type="submit" className="vx-btn vx-btn-primary" disabled={busy || !link.trim()}>
          {busy ? "Loading…" : parseVideoId(link.trim()) || isOpaqueRedirect(link) || !link.trim() ? "Get formats" : "Search"}
        </button>
      </form>

      {error && (
        <div className="vx-alert vx-alert-error" role="alert">
          <p style={{ margin: 0 }}>{error}</p>
          {fallback && (
            <button type="button" className="vx-btn vx-btn-primary vx-btn-sm" style={{ marginTop: 10 }}
              onClick={() => { const f = fallback; setFallback(null); setError(null); void save(f); }}>
              Download {fallback.label} instead
            </button>
          )}
        </div>
      )}
      {notice && <p className="vx-alert" role="status">{notice}</p>}
      {ready && (
        <a className="vx-btn vx-btn-primary" href={ready.url} rel="noopener" style={{ marginBottom: 12 }}>
          Save again ({ready.label.replace(/^(Video|Audio) · ?|^Video /, "")})
        </a>
      )}

      {busy && <div className="vx-card vx-skeleton" aria-hidden="true" />}

      {info && (
        <article className="vx-card vx-result">
          <div className="vx-video">
            <img src={bestThumb(info)} alt="" loading="lazy" referrerPolicy="no-referrer" />
            <div>
              <h2>{info.title}</h2>
              <p className="vx-muted">
                {[info.channelTitle, formatDuration(info.lengthSeconds)].filter(Boolean).join(" · ")}
              </p>
            </div>
          </div>

          {groups.map((g) => {
            const items = presets.filter((p) => p.kind === g.kind);
            if (!items.length) return null;
            return (
              <div key={g.kind} className="vx-group">
                <h3>{g.title}</h3>
                {g.note && <p className="vx-muted vx-small">{g.note}</p>}
                <ul className="vx-presets">
                  {items.map((p) => {
                    const active = saving?.key === p.key;
                    return (
                      <li key={p.key}>
                        <a
                          className={`vx-preset vx-kind-${p.kind}`}
                          href={p.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          aria-busy={active}
                          onClick={(e) => { e.preventDefault(); void save(p); }}
                        >
                          <span className="vx-preset-main">
                            <strong>{p.label}</strong>
                            <span className="vx-muted vx-small">{p.detail}</span>
                          </span>
                          <span className="vx-preset-side">
                            {active && <span className="vx-spinner" role="progressbar" aria-label={saving!.stage} />}
                            {active
                              ? `${saving!.stage}${saving!.progress != null ? ` ${Math.round(saving!.progress * 100)}%` : "…"}`
                              : (p.server && p.bytes ? `~${formatBytes(p.bytes)}` : formatBytes(p.bytes)) || "Save"}
                          </span>
                          {active && saving?.progress != null && (
                            <span className="vx-progress" style={{ width: `${saving.progress * 100}%` }} />
                          )}
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}

          <p className="vx-muted vx-small">
            Links work for about 6 hours.
            {remaining !== null && <> {remaining} lookups left this month.</>}
          </p>
        </article>
      )}

      <Browse request={search} onPick={pick} select={select} />

      {(chosen.length > 0 || batch) && (
        <div className="vx-batch-bar" role="region" aria-label="Selected videos">
          {batch ? (
            <span className="vx-batch-status" role="status">
              <span className="vx-spinner" aria-hidden="true" />
              Downloading {batch.n} of {batch.of}{batch.progress != null ? ` · ${Math.round(batch.progress * 100)}%` : ""}: {batch.title}
            </span>
          ) : (
            <>
              <strong>{chosen.length} selected</strong>
              <label className="sr-only" htmlFor="vx-batch-kind">Quality</label>
              <select id="vx-batch-kind" value={batchKind} onChange={(e) => setBatchKind(e.target.value as typeof batchKind)}>
                <option value="best">Video 1080p</option>
                <option value="360">Video 360p (smaller)</option>
                <option value="audio">Audio only (MP3)</option>
              </select>
              <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" onClick={() => setChosen([])}>Clear</button>
              <button type="button" className="vx-btn vx-btn-primary vx-btn-sm" onClick={() => void downloadAll()}>Download all</button>
            </>
          )}
        </div>
      )}

      {(c.footer || edit) && <Editable as="p" className="vx-fine" path="downloader.footer" placeholder="Footer note (optional)" />}
    </section>
  );
}

function EngineInfo({ maint, engine, remaining }: { maint: Set<Service>; engine: "render" | "rapidapi" | null; remaining: number | null }) {
  const renderOff = maint.has("render"), rapidOff = maint.has("rapidapi");
  const now = renderOff && rapidOff ? "In maintenance"
    : engine === "rapidapi" ? "RapidAPI (backup)"
    : renderOff ? "RapidAPI (backup, asks first)"
    : "Render (Vortex server)";
  const dot = (off: boolean) => <span className={`vx-run-dot ${off ? "bad" : "ok"}`} aria-hidden="true" />;
  return (
    <details className="vx-card vx-engine">
      <summary>Downloading with: <strong>{now}</strong></summary>
      <ul className="vx-engine-list">
        <li>{dot(renderOff)}<span><strong>Render</strong> — Vortex's own download server. No daily limit. {renderOff ? "In maintenance." : "Used first."}</span></li>
        <li>{dot(rapidOff)}<span><strong>RapidAPI</strong> — backup only, after you agree to it. Small shared limit, not recommended. {rapidOff ? "In maintenance." : ""}</span></li>
        <li><span className="vx-muted vx-small">Searching and listing a video's qualities use RapidAPI lookups{remaining !== null ? ` (${remaining} left this month)` : ""}.</span></li>
      </ul>
    </details>
  );
}
