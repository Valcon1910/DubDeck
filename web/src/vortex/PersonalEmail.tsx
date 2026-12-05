// Profile card: link a personal email (verified with a 6-digit code). Vortex
// sends messages and announcements there. Your own profile can change it; the
// site owner sees the linked address on everyone's profile.
import { useCallback, useEffect, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { useChat } from "./chat/store";

interface Row { personal: string; verified: boolean; notify: boolean; pending: string }

export const SCHOOL = /@([a-z0-9-]+\.)*anglo\.edu\.co$/i;

async function act(sb: SupabaseClient, body: Record<string, unknown>) {
  const { data, error } = await sb.functions.invoke("vortex-email", { body });
  if (error) {
    let msg = "Couldn't reach Vortex email. Try again.";
    try { const j = await (error as { context?: Response }).context?.json(); if (j?.error) msg = `${j.error}.`; } catch { /* keep default */ }
    throw new Error(msg);
  }
  return data as { ok: boolean; sent?: number };
}

/** Emails an announcement to every member who linked an address (owner only). */
export const emailAnnouncement = (sb: SupabaseClient, subject: string, text: string, link: string) =>
  act(sb, { action: "announce", subject, text, link });

export function PersonalEmail({ sb, email, mine, owner }: { sb: SupabaseClient; email: string; mine: boolean; owner: boolean }) {
  const [row, setRow] = useState<Row | null | undefined>(undefined);
  const [addr, setAddr] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    const { data } = await sb.from("personal_emails").select("personal,verified,notify,pending").eq("email", email).maybeSingle();
    setRow((data as Row | null) ?? null);
  }, [sb, email]);
  useEffect(() => { void load(); }, [load]);

  if (!mine && !owner) return null;
  const run = async (body: Record<string, unknown>, ok: string) => {
    setBusy(true); setMsg(null);
    try { await act(sb, body); setMsg({ ok: true, text: ok }); await load(); return true; }
    catch (e) { setMsg({ ok: false, text: (e as Error).message }); return false; }
    finally { setBusy(false); }
  };
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const a = addr.trim().toLowerCase();
    if (SCHOOL.test(a)) { setMsg({ ok: false, text: "Use a personal address. School emails can't receive mail from Vortex." }); return; }
    if (await run({ action: "send", personal: a }, `We sent a 6-digit code to ${a}. Check spam if it isn't there.`)) { setCode(""); setEditing(false); }
  };
  const verify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (await run({ action: "verify", code }, "Linked. Vortex will email you here.")) setCode("");
  };

  const linked = row?.verified && row.personal;
  const waiting = mine && row?.pending && !editing;
  return (
    <section className="vx-card vx-stack vx-personal-email">
      <h2>Personal email</h2>
      {row === undefined ? <p className="vx-muted">Loading…</p> : !mine ? (
        linked ? <p><strong>{row!.personal}</strong> <span className="vx-muted">· verified{row!.notify ? "" : " · announcements off"}</span></p>
          : <p className="vx-muted">{row?.pending ? `Not verified yet (${row.pending})` : "None linked."}</p>
      ) : (
        <>
          <p className="vx-muted vx-small">Vortex sends messages and announcements here. Use a personal address, not your school one.</p>
          {linked && !editing && (
            <>
              <p><strong>{row!.personal}</strong> <span className="vx-verified">✓ Verified</span></p>
              <label className="vx-row vx-small">
                <input type="checkbox" checked={row!.notify} disabled={busy} onChange={(e) => void run({ action: "notify", on: e.target.checked }, e.target.checked ? "Announcement emails on." : "Announcement emails off.")} />
                Email me announcements
              </label>
              <div className="vx-action-row">
                <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" disabled={busy} onClick={() => { setEditing(true); setAddr(""); setMsg(null); }}>Change</button>
                <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm vx-danger" disabled={busy}
                  onClick={() => { if (confirm("Unlink this email? Vortex will stop emailing it.")) void run({ action: "remove" }, "Unlinked."); }}>Unlink</button>
              </div>
            </>
          )}
          {waiting && (
            <form className="vx-stack" onSubmit={verify}>
              <p className="vx-small">Enter the code we sent to <strong>{row!.pending}</strong>.</p>
              <div className="vx-row">
                <input aria-label="6-digit code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="123456"
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} />
                <button className="vx-btn vx-btn-primary" disabled={busy || code.length !== 6}>Verify</button>
              </div>
              <div className="vx-action-row">
                <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" disabled={busy} onClick={() => void run({ action: "send", personal: row!.pending }, "Sent a new code.")}>Send a new code</button>
                <button type="button" className="vx-btn vx-btn-ghost vx-btn-sm" disabled={busy} onClick={() => { setEditing(true); setAddr(""); }}>Use a different email</button>
              </div>
            </form>
          )}
          {(!linked || editing) && !waiting && (
            <form className="vx-row" onSubmit={send}>
              <input type="email" aria-label="Personal email" placeholder="you@gmail.com" autoComplete="email" maxLength={200}
                value={addr} onChange={(e) => setAddr(e.target.value)} />
              <button className="vx-btn vx-btn-primary" disabled={busy || !addr.includes("@")}>Send code</button>
              {editing && <button type="button" className="vx-btn vx-btn-ghost" disabled={busy} onClick={() => setEditing(false)}>Cancel</button>}
            </form>
          )}
        </>
      )}
      {msg && <p className={`vx-alert ${msg.ok ? "" : "vx-alert-error"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
    </section>
  );
}

/** The same card inside Settings, for the signed-in member. */
export function PersonalEmailSetting() {
  const chat = useChat();
  if (chat?.status !== "ready" || !chat.me || !chat.sb) return null;
  return <PersonalEmail sb={chat.sb} email={chat.me} mine owner={false} />;
}
