// The call window: everyone's video in a grid (up to 10), with mute, camera,
// screen share, shrink and leave. Shrunk, it's a small card you can keep while
// using the rest of the site. When you switch tabs or apps, it pops out into a
// floating picture-in-picture window (Chrome and Edge), like Zoom or Meet.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useChat, displayName } from "../chat/store";
import { Avatar } from "../Settings";
import { allowedQualities, leaveCall, QUALITIES, setQuality, setSmall, toggleCamera, toggleMute, toggleShare, useCall, type Quality } from "./session";

// -- icons (24×24, stroke = currentColor) ---------------------------------
const I = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);
const Mic = () => <I><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></I>;
const MicOff = () => <I><path d="M15 9.3V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.9 2.3M5 11a7 7 0 0 0 11.5 5.4M19 11a7 7 0 0 1-.6 2.8M12 18v3M3 3l18 18" /></I>;
const Cam = () => <I><rect x="2.5" y="6" width="13" height="12" rx="2.5" /><path d="m15.5 10.5 6-3.5v10l-6-3.5" /></I>;
const CamOff = () => <I><path d="M9.5 6h3.5a2.5 2.5 0 0 1 2.5 2.5v2l6-3.5v10l-3-1.7M15.5 15.5a2.5 2.5 0 0 1-2.5 2.5H5A2.5 2.5 0 0 1 2.5 15.5v-7A2.5 2.5 0 0 1 5 6M3 3l18 18" /></I>;
const Screen = () => <I><rect x="2.5" y="4" width="19" height="13" rx="2" /><path d="M8 21h8M12 17v4M9 10.5l3-3 3 3M12 7.5v6" /></I>;
const Hang = () => <I><path d="M3.2 13.6c4.9-4.4 12.7-4.4 17.6 0 .5.5.5 1.2.1 1.7l-1.6 1.9c-.4.5-1.1.6-1.6.3l-2.4-1.4c-.4-.2-.6-.6-.6-1.1v-1.7a11 11 0 0 0-5.4 0V15c0 .5-.2.9-.6 1.1l-2.4 1.4c-.5.3-1.2.2-1.6-.3l-1.6-1.9c-.4-.5-.4-1.2.1-1.7z" fill="currentColor" stroke="none" /></I>;
const Shrink = () => <I><path d="M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7" /></I>;
const Grow = () => <I><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></I>;
const PipIcon = () => <I><rect x="2.5" y="4" width="19" height="16" rx="2" /><rect x="12" y="11.5" width="7" height="6" rx="1" fill="currentColor" stroke="none" /></I>;
const MutedBadge = () => <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d="M15 9.3V6a3 3 0 0 0-5.7-1.3M9 9v2a3 3 0 0 0 4.9 2.3M5 11a7 7 0 0 0 11.5 5.4M3 3l18 18" /></svg>;

function Video({ stream, mine, muted }: { stream: MediaStream | null; mine?: boolean; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream; }, [stream, stream?.getTracks().length]);
  return <video ref={ref} autoPlay playsInline muted={mine || muted} className={mine ? "mirror" : ""} />;
}

// -- picture-in-picture ----------------------------------------------------
type DocPip = { requestWindow(o?: { width?: number; height?: number }): Promise<Window>; window: Window | null };
const docPip = (): DocPip | null => (window as unknown as { documentPictureInPicture?: DocPip }).documentPictureInPicture ?? null;

async function openPip(setPip: (w: Window | null) => void) {
  const api = docPip();
  if (!api || api.window) return;
  const w = await api.requestWindow({ width: 380, height: 440 });
  // Same styles as the site, so the call looks the same in the floating window.
  for (const el of document.querySelectorAll("style, link[rel=stylesheet]")) w.document.head.appendChild(el.cloneNode(true));
  w.document.documentElement.className = document.documentElement.className;
  for (const [k, v] of Object.entries(document.documentElement.dataset)) if (v) w.document.documentElement.dataset[k] = v;
  w.document.title = "Vortex call";
  w.document.body.style.margin = "0";
  w.addEventListener("pagehide", () => setPip(null));
  setPip(w);
}

export function CallView() {
  const call = useCall();
  const chat = useChat();
  const [pip, setPip] = useState<Window | null>(null);
  const live = !!call && call.status !== "error";

  // Chrome opens the floating window by itself when you leave the tab during a call.
  useEffect(() => {
    const ms = navigator.mediaSession as MediaSession & { setActionHandler(a: string, h: (() => void) | null): void };
    if (!live || !docPip()) return;
    try { ms.setActionHandler("enterpictureinpicture", () => void openPip(setPip)); } catch { /* not supported */ }
    return () => { try { ms.setActionHandler("enterpictureinpicture", null); } catch { /* ignore */ } };
  }, [live]);
  // Close the floating window when the call ends; coming back to the tab keeps it (like Meet).
  useEffect(() => { if (!live && pip) pip.close(); }, [live, pip]);

  if (!call) return null;
  const profiles = chat?.profiles ?? new Map();
  const me = chat?.me ?? "";
  const name = (e: string) => displayName(profiles.get(e), e);
  const conv = chat?.conversations.find((c) => c.id === call.conversationId);
  const title = conv ? (conv.kind === "group" ? conv.name || "Group" : name(conv.members.find((m) => m !== me) ?? me)) : "Call";
  const tiles = [
    { email: me, stream: call.local, camera: call.camera, muted: call.muted, mine: true },
    ...call.peers.map((p) => ({ email: p.email, stream: p.stream, camera: p.camera && p.stream.getVideoTracks().length > 0, muted: p.muted, mine: false })),
  ];
  const cols = tiles.length <= 1 ? 1 : tiles.length <= 4 ? 2 : tiles.length <= 9 ? 3 : 4;

  if (call.status === "error") {
    return (
      <div className="vx-call vx-call-small" role="alert">
        <p><strong>{call.error?.includes("free data") ? "Call ended" : "Call problem"}</strong><br /><span className="vx-muted vx-small">{call.error}</span></p>
        <button type="button" className="vx-btn vx-btn-sm" onClick={() => void leaveCall()}>Close</button>
      </div>
    );
  }

  const inPip = !!pip;
  const small = call.small && !inPip;
  const grid = (
    <div className="vx-call-grid" style={{ gridTemplateColumns: `repeat(${inPip ? Math.min(cols, 2) : cols}, 1fr)` }}>
      {tiles.map((t) => (
        <figure key={t.email} className="vx-call-tile">
          {t.camera && t.stream ? <Video stream={t.stream} mine={t.mine} /> : (
            <>
              <Avatar src={profiles.get(t.email)?.avatar ?? ""} name={name(t.email)} size={inPip ? 48 : 72} />
              {!t.mine && t.stream && <audio ref={(el) => { if (el && el.srcObject !== t.stream) el.srcObject = t.stream; }} autoPlay />}
            </>
          )}
          <figcaption>{t.muted && <MutedBadge />}{t.mine ? "You" : name(t.email)}</figcaption>
        </figure>
      ))}
    </div>
  );
  const bar = (
    <div className="vx-call-bar">
      <button type="button" className={`vx-call-btn ${call.muted ? "off" : ""}`} onClick={toggleMute} aria-pressed={call.muted} aria-label={call.muted ? "Unmute" : "Mute"} title={call.muted ? "Unmute" : "Mute"}>{call.muted ? <MicOff /> : <Mic />}</button>
      {!call.audioOnly && (<button type="button" className={`vx-call-btn ${call.camera ? "" : "off"}`} onClick={toggleCamera} disabled={call.sharing} aria-pressed={!call.camera} aria-label={call.camera ? "Turn camera off" : "Turn camera on"} title={call.camera ? "Turn camera off" : "Turn camera on"}>{call.camera ? <Cam /> : <CamOff />}</button>)}
      {!call.audioOnly && "getDisplayMedia" in (navigator.mediaDevices ?? {}) && !inPip && (
        <button type="button" className={`vx-call-btn ${call.sharing ? "on" : ""}`} onClick={() => void toggleShare()} aria-pressed={call.sharing} aria-label={call.sharing ? "Stop sharing" : "Share your screen"} title={call.sharing ? "Stop sharing" : "Share your screen"}><Screen /></button>
      )}
      {docPip() && !inPip && (
        <button type="button" className="vx-call-btn" onClick={() => void openPip(setPip)} aria-label="Pop out" title="Pop out into a floating window"><PipIcon /></button>
      )}
      {!call.audioOnly && !inPip && (
        <select className="vx-call-quality" value={call.quality} aria-label="Video quality" title="Video quality"
          onChange={(e) => { const q = e.target.value as Quality; if (!QUALITIES[q].warn || confirm(QUALITIES[q].warn)) void setQuality(q); }}>
          {allowedQualities(me, call.group).map((q) => <option key={q} value={q}>{QUALITIES[q].label}{QUALITIES[q].warn ? " ⚠" : ""}</option>)}
        </select>
      )}
      <button type="button" className="vx-call-btn leave" onClick={() => void leaveCall()} aria-label="Leave the call" title="Leave the call"><Hang /></button>
    </div>
  );

  if (inPip) {
    return (
      <>
        <div className="vx-call vx-call-small" role="status">
          <p><strong>{title}</strong><br /><span className="vx-muted vx-small">The call is in a floating window.</span></p>
          <div className="vx-call-bar">
            <button type="button" className="vx-btn vx-btn-sm" onClick={() => pip!.close()}>Bring it back</button>
          </div>
        </div>
        {createPortal(
          <div className="vx-call vx-call-pip" aria-label={`Call: ${title}`}>
            <header className="vx-call-head"><span className="vx-call-title"><span className="vx-call-dot" aria-hidden="true" />{title} · {tiles.length}</span></header>
            {grid}{bar}
          </div>,
          pip!.document.body,
        )}
      </>
    );
  }

  return (
    <div className={`vx-call ${small ? "vx-call-small" : ""}`} role="dialog" aria-label={`Call: ${title}`}>
      <header className="vx-call-head">
        <button type="button" className="vx-call-title" onClick={() => setSmall(!call.small)} title={call.small ? "Open the call" : "Shrink"}>
          <span className="vx-call-dot" aria-hidden="true" />{title} · {tiles.length} in call{call.status === "joining" ? " · joining…" : ""}
        </button>
        <button type="button" className="vx-icon-btn" onClick={() => setSmall(!call.small)} aria-label={call.small ? "Open the call" : "Shrink the call"}>{call.small ? <Grow /> : <Shrink />}</button>
      </header>
      {!small && grid}
      {small && call.peers.map((p) => <audio key={p.email} ref={(el) => { if (el && el.srcObject !== p.stream) el.srcObject = p.stream; }} autoPlay />)}
      {bar}
    </div>
  );
}
