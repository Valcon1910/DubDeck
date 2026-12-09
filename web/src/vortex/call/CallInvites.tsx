// "Join the call?" when someone starts or is in a call in one of your chats,
// with who's already there. Shows once per call (until you decline).
import { useCallback, useEffect, useState } from "react";
import { useChat, displayName, conversationTitle } from "../chat/store";
import { Avatar } from "../Settings";
import { isOff } from "../maintenance";
import { joinCall, useCall } from "./session";

interface Open { id: string; conversation_id: string; started_by: string; people: string[] }
const DECLINED = "vortex.declinedCalls";
const declined = (): string[] => { try { return JSON.parse(sessionStorage.getItem(DECLINED) ?? "[]"); } catch { return []; } };

export function CallInvites() {
  const chat = useChat();
  const call = useCall();
  const sb = chat?.status === "ready" ? chat.sb : null;
  const me = chat?.me ?? "";
  const [open, setOpen] = useState<Open[]>([]);
  const [no, setNo] = useState<string[]>(declined);

  const load = useCallback(async () => {
    if (!sb) return;
    const { data: calls } = await sb.from("calls").select("id, conversation_id, started_by").is("ended_at", null);
    if (!calls?.length) { setOpen([]); return; }
    const fresh = new Date(Date.now() - 90_000).toISOString();
    const { data: mem } = await sb.from("call_members").select("call_id, email").in("call_id", calls.map((c) => c.id)).is("left_at", null).gt("seen_at", fresh);
    setOpen(calls.map((c) => ({ ...c, people: (mem ?? []).filter((m) => m.call_id === c.id).map((m) => m.email) })).filter((c) => c.people.length > 0));
  }, [sb]);

  useEffect(() => {
    if (!sb) return;
    void load();
    const ch = sb.channel("vortex-call-invites")
      .on("postgres_changes", { event: "*", schema: "public", table: "calls" }, () => void load())
      .on("postgres_changes", { event: "*", schema: "public", table: "call_members" }, () => void load())
      .subscribe();
    const t = window.setInterval(() => void load(), 45_000);
    return () => { void sb.removeChannel(ch); window.clearInterval(t); };
  }, [sb, load]);

  const ask = open.find((c) => !c.people.includes(me) && !no.includes(c.id) && c.id !== call?.callId);
  if (!ask || !sb || isOff("calls")) return null;
  const conv = chat?.conversations.find((c) => c.id === ask.conversation_id);
  if (!conv) return null;
  const name = (e: string) => displayName(chat?.profiles.get(e), e);
  const decline = () => { const next = [...no, ask.id]; setNo(next); try { sessionStorage.setItem(DECLINED, JSON.stringify(next)); } catch { /* */ } };

  return (
    <div className="vx-call-invite" role="alertdialog" aria-labelledby="call-invite-title">
      <strong id="call-invite-title">{conv.kind === "group" ? `Group call in ${conversationTitle(conv, me, chat!.profiles)}` : `${name(ask.started_by)} is calling you`}</strong>
      <div className="vx-call-invite-people">
        {ask.people.slice(0, 6).map((e) => <span key={e} title={name(e)}><Avatar src={chat?.profiles.get(e)?.avatar ?? ""} name={name(e)} size={30} /></span>)}
        <span className="vx-muted vx-small">{ask.people.map(name).slice(0, 3).join(", ")}{ask.people.length > 3 ? ` and ${ask.people.length - 3} more` : ""} {ask.people.length === 1 ? "is" : "are"} in the call</span>
      </div>
      <div className="vx-action-row">
        <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" onClick={decline}>Decline</button>
        <button type="button" className="vx-btn vx-btn-sm" onClick={() => { decline(); void joinCall(sb, me, ask.id, ask.conversation_id, { camera: false }); }}>Join with sound only</button>
        <button type="button" className="vx-btn vx-btn-primary vx-btn-sm" onClick={() => { decline(); void joinCall(sb, me, ask.id, ask.conversation_id); }}>Join</button>
      </div>
    </div>
  );
}
