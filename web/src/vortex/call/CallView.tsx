// The call window: everyone's video in a grid (up to 10), with mute, camera,
// screen share, shrink and leave. Shrunk, it's a small card you can keep while
// using the rest of the site.
import { useEffect, useRef } from "react";
import { useChat, displayName } from "../chat/store";
import { Avatar } from "../Settings";
import { leaveCall, setSmall, toggleCamera, toggleMute, toggleShare, useCall } from "./session";

function Video({ stream, mine, muted }: { stream: MediaStream | null; mine?: boolean; muted?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => { if (ref.current && ref.current.srcObject !== stream) ref.current.srcObject = stream; }, [stream, stream?.getTracks().length]);
  return <video ref={ref} autoPlay playsInline muted={mine || muted} className={mine ? "mirror" : ""} />;
}

export function CallView() {
  const call = useCall();
  const chat = useChat();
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
        <p><strong>Call problem</strong><br /><span className="vx-muted vx-small">{call.error}</span></p>
        <button type="button" className="vx-btn vx-btn-sm" onClick={() => void leaveCall()}>Close</button>
      </div>
    );
  }

  return (
    <div className={`vx-call ${call.small ? "vx-call-small" : ""}`} role="dialog" aria-label={`Call: ${title}`}>
      <header className="vx-call-head">
        <button type="button" className="vx-call-title" onClick={() => setSmall(!call.small)} title={call.small ? "Open the call" : "Shrink"}>
          <span className="vx-call-dot" aria-hidden="true" />{title} · {tiles.length} in call{call.status === "joining" ? " · joining…" : ""}
        </button>
        <button type="button" className="vx-icon-btn" onClick={() => setSmall(!call.small)} aria-label={call.small ? "Open the call" : "Shrink the call"}>{call.small ? "⤢" : "⤡"}</button>
      </header>
      {!call.small && (
        <div className="vx-call-grid" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
          {tiles.map((t) => (
            <figure key={t.email} className="vx-call-tile">
              {t.camera && t.stream ? <Video stream={t.stream} mine={t.mine} /> : (
                <>
                  <Avatar src={profiles.get(t.email)?.avatar ?? ""} name={name(t.email)} size={72} />
                  {!t.mine && t.stream && <audio ref={(el) => { if (el && el.srcObject !== t.stream) el.srcObject = t.stream; }} autoPlay />}
                </>
              )}
              <figcaption>{t.muted ? "🔇 " : ""}{t.mine ? "You" : name(t.email)}</figcaption>
            </figure>
          ))}
        </div>
      )}
      {call.small && call.peers.map((p) => <audio key={p.email} ref={(el) => { if (el && el.srcObject !== p.stream) el.srcObject = p.stream; }} autoPlay />)}
      <div className="vx-call-bar">
        <button type="button" className={`vx-call-btn ${call.muted ? "off" : ""}`} onClick={toggleMute} aria-pressed={call.muted} title={call.muted ? "Unmute" : "Mute"}>{call.muted ? "🔇" : "🎤"}</button>
        <button type="button" className={`vx-call-btn ${call.camera ? "" : "off"}`} onClick={toggleCamera} disabled={call.sharing} aria-pressed={!call.camera} title={call.camera ? "Turn camera off" : "Turn camera on"}>{call.camera ? "📷" : "🚫"}</button>
        {"getDisplayMedia" in (navigator.mediaDevices ?? {}) && (
          <button type="button" className={`vx-call-btn ${call.sharing ? "on" : ""}`} onClick={() => void toggleShare()} aria-pressed={call.sharing} title={call.sharing ? "Stop sharing" : "Share your screen"}>🖥️</button>
        )}
        <button type="button" className="vx-call-btn leave" onClick={() => void leaveCall()} title="Leave the call">📞 Leave</button>
      </div>
    </div>
  );
}
