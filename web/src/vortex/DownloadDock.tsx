// The RapidAPI question when Vortex's server couldn't do a download (running
// downloads show in the bell's Notifications).
import { backupRapid, decline, remove, useDownloads } from "./downloads";

export function DownloadDock() {
  const all = useDownloads();
  const ask = all.find((d) => d.status === "backup?");
  return (
    <>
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
