// The card top right (under the Hexdrift party card) while downloads run (on every page, Hexdrift too), and the
// RapidAPI question when Vortex's server couldn't do one.
import { useEffect, useState } from "react";
import { backupRapid, cancel, decline, isActive, remove, useDownloads } from "./downloads";

export function DownloadDock() {
  const all = useDownloads();
  const [small, setSmall] = useState(false);
  // Sits under the Hexdrift party card when there is one (both top right).
  const [top, setTop] = useState<number | null>(null);
  useEffect(() => {
    const place = () => {
      const r = document.querySelector(".hx-dock")?.getBoundingClientRect();
      setTop(r && r.height ? Math.round(r.bottom + 10) : null);
    };
    place();
    const t = window.setInterval(place, 400);
    window.addEventListener("resize", place);
    return () => { window.clearInterval(t); window.removeEventListener("resize", place); };
  }, []);
  const active = all.filter(isActive);
  const ask = all.find((d) => d.status === "backup?");
  const recent = all.filter((d) => d.status === "ready" && Date.now() - d.created < 60 * 60_000 && !d.seen).slice(0, 3);
  const shown = [...active, ...recent];
  return (
    <>
      {shown.length > 0 && (
        <aside className={`vx-dock ${small ? "small" : ""}`} style={top !== null ? { top } : undefined} aria-label="Downloads" aria-live="polite">
          <button type="button" className="vx-dock-head" onClick={() => setSmall((v) => !v)} aria-expanded={!small}>
            <span>⬇ {active.length ? `Downloading ${active.length}` : "Downloads ready"}</span><span aria-hidden="true">{small ? "▸" : "▾"}</span>
          </button>
          {!small && (
            <ul>
              {shown.map((d) => (
                <li key={d.id}>
                  <div className="vx-dock-row">
                    <div className="vx-dock-title" title={d.title}>{d.title}</div>
                    {isActive(d) && (
                      <button type="button" className="vx-dock-cancel" onClick={() => cancel(d.id)} aria-label={`Cancel ${d.title}`} title="Cancel this download">
                        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
                      </button>
                    )}
                  </div>
                  <div className="vx-dock-sub">{d.preset.label} · {d.stage}{d.progress !== null && isActive(d) ? ` ${Math.round(d.progress * 100)}%` : ""}</div>
                  {isActive(d) && <div className="vx-dock-bar"><span style={{ width: d.progress === null ? "35%" : `${Math.max(3, d.progress * 100)}%` }} className={d.progress === null ? "busy" : ""} /></div>}
                  {d.status === "ready" && <div className="vx-dock-sub">✅ Saved. {d.kept ? "Link kept 7 days in 🔔" : "In 🔔 Notifications"}</div>}
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}
      {ask && (
        <div className="tut-backdrop">
          <div className="tut vx-dialog" role="alertdialog" aria-modal="true" aria-labelledby="rapid-title">
            <div className="tut-head"><h2 id="rapid-title">Use the backup downloader?</h2></div>
            <p><strong>{ask.title}</strong> ({ask.preset.label})</p>
            <p>{ask.stage} You can switch to the RapidAPI backup, but it's <strong>not recommended</strong>: it has a small daily limit shared by everyone, can be slower, and its link lasts only a few hours.</p>
            <div className="vx-action-row">
              <button type="button" className="vx-btn vx-btn-ghost" onClick={() => decline(ask.id)} autoFocus>Cancel</button>
              <button type="button" className="vx-btn vx-btn-ghost" onClick={() => remove(ask.id)}>Remove</button>
              <button type="button" className="vx-btn vx-btn-primary" onClick={() => void backupRapid(ask.id)}>Use RapidAPI anyway</button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
