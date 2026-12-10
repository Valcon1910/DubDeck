// The bell in the top bar: downloads (running, ready to save, expired), unread
// chat messages and new announcements.
import { useEffect, useState } from "react";
import { useChat } from "./chat/store";
import { useContent } from "./content";
import { cancel, clearFinished, isActive, markSeen, remove, saveAgain, useDownloads, type Dl } from "./downloads";

const SEEN = "vortex.seenAnnouncements";
function seenPosts(): Set<string> | null {
  try { const r = localStorage.getItem(SEEN); return r ? new Set(JSON.parse(r) as string[]) : null; } catch { return new Set(); }
}

const left = (ms: number) => {
  const h = Math.round(ms / 3600_000);
  return h >= 48 ? `${Math.round(h / 24)} days` : h >= 1 ? `${h} h` : `${Math.max(1, Math.round(ms / 60_000))} min`;
};

function status(d: Dl): string {
  if (isActive(d)) return `${d.stage}${d.progress !== null ? ` · ${Math.round(d.progress * 100)}%` : ""}`;
  if (d.status === "backup?") return "Needs your answer";
  if (d.status === "failed") return d.error ?? "Failed";
  if (d.status === "expired") return d.error ?? "Link expired";
  if (d.kept && d.expiresAt) return `Ready · link expires in ${left(d.expiresAt - Date.now())}`;
  return d.engine === "rapidapi" ? "Ready · RapidAPI link (a few hours)" : "Ready · only while the server is awake (too big to keep 7 days)";
}

export function NotificationBell() {
  const [open, setOpen] = useState(false);
  const dls = useDownloads();
  const chat = useChat();
  const posts = useContent().announcements.items;
  const [seen, setSeen] = useState(seenPosts);
  // A download just started: open the list so you can follow it.
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener("vx-open-notes", show);
    return () => window.removeEventListener("vx-open-notes", show);
  }, []);
  // First visit: older posts count as read.
  useEffect(() => {
    if (seen) return;
    const all = new Set(posts.map((p) => p.id));
    try { localStorage.setItem(SEEN, JSON.stringify([...all])); } catch { /* */ }
    setSeen(all);
  }, [seen, posts]);
  const newPosts = seen ? posts.filter((p) => !seen.has(p.id)) : [];
  const unreadChats = (chat?.conversations ?? []).filter((c) => c.unread > 0);
  const chatCount = unreadChats.reduce((n, c) => n + c.unread, 0);
  const dlCount = dls.filter((d) => !d.seen || d.status === "backup?").length;
  const count = dlCount + chatCount + newPosts.length;

  function close() {
    setOpen(false);
    markSeen();
    if (newPosts.length) {
      const all = new Set([...(seen ?? []), ...posts.map((p) => p.id)]);
      try { localStorage.setItem(SEEN, JSON.stringify([...all])); } catch { /* */ }
      setSeen(all);
    }
  }

  return (
    <div className="vx-bell-wrap">
      <button type="button" className="vx-bell" aria-label={`Notifications${count ? ` (${count} new)` : ""}`} aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <svg viewBox="0 0 24 24" width="21" height="21" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 9a6 6 0 0 1 12 0c0 5 2 6.5 2 6.5H4S6 14 6 9" /><path d="M10 19.5a2.2 2.2 0 0 0 4 0" /></svg>{count > 0 && <span className="vx-bell-n">{count > 99 ? "99+" : count}</span>}
      </button>
      {open && (
        <>
          <div className="vx-menu-catch" onClick={close} aria-hidden="true" />
          <div className="vx-notes" role="dialog" aria-label="Notifications">
            <h2>Notifications</h2>
            <section>
              <h3>Downloads {dls.some((d) => !isActive(d)) && <button type="button" className="vx-link-btn" onClick={clearFinished}>Clear finished</button>}</h3>
              {dls.length === 0 ? <p className="vx-muted vx-small">Nothing yet. Downloads you start show up here, and their links stay for 7 days.</p> : (
                <ul>
                  {dls.map((d) => (
                    <li key={d.id} className={d.seen ? "" : "new"}>
                      <span className="vx-notes-main"><strong title={d.title}>{d.title}</strong><em>{d.preset.label} · {status(d)}</em>
                        {isActive(d) && <span className="vx-dock-bar"><span style={{ width: d.progress === null ? "35%" : `${Math.max(3, d.progress * 100)}%` }} className={d.progress === null ? "busy" : ""} /></span>}</span>
                      <span className="vx-notes-act">
                        {d.status === "ready" && <button type="button" className="vx-btn vx-btn-primary vx-btn-sm" onClick={() => void saveAgain(d.id)}>Save</button>}
                        {isActive(d) && <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" onClick={() => cancel(d.id)}>Cancel</button>}
                        {!isActive(d) && <button type="button" className="vx-icon-btn" aria-label="Remove" title="Remove" onClick={() => remove(d.id)}>×</button>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            <section>
              <h3>Chat</h3>
              {unreadChats.length === 0 ? <p className="vx-muted vx-small">No unread messages.</p> : (
                <ul>
                  {unreadChats.map((c) => (
                    <li key={c.id} className="new">
                      <a className="vx-notes-main" href={`#/chat/${c.id}`} onClick={close}>
                        <strong>{c.name || chat?.profiles.get(c.members.find((m) => m !== chat?.me) ?? "")?.name || "Chat"}</strong>
                        <em>{c.unread} new · {c.last_deleted ? "Message deleted" : c.last_body || (c.last_files ? "Sent a file" : "")}</em>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </section>
            {newPosts.length > 0 && (
              <section>
                <h3>Announcements</h3>
                <ul>
                  {newPosts.map((p) => (
                    <li key={p.id} className="new"><a className="vx-notes-main" href="#/announcements" onClick={close}><strong>{p.title || "New announcement"}</strong><em>{p.text.slice(0, 90)}</em></a></li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        </>
      )}
    </div>
  );
}
