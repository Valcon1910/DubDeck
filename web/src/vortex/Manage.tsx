import { useCallback, useEffect, useState } from "react";
import { AccessList, protect, type Access, type Roles } from "./AccessList";
import { isOwner, useVisitorEmail } from "./admins";
import { useChat } from "./chat/store";
import { rapidUsage, SERVICES, setService, useMaintenance, type Service, type Usage } from "./maintenance";
import { ACCESS_PATH, ACCESS_TEST_PATH, ACTIONS, commit, GitHubError, readJson, recentRuns, runLabel, runAction, ROLES_PATH, type FileChange, type Run } from "./github";

const TOKEN = ""; // added by the site's /gh route

// The Admin page: start the two publish actions and choose who can open the sites.
export function Manage() {
  const [tab, setTab] = useState<"publish" | "maintenance">("publish");
  return (
    <section className="vx-page vx-narrow">
      <header className="vx-page-head">
        <p className="vx-eyebrow">Admin</p>
        <h1>Admin</h1>
        <p className="vx-muted">Publish changes and choose who can open the sites.</p>
      </header>
      <nav className="vx-tabs" role="tablist">
        <button role="tab" aria-selected={tab === "publish"} onClick={() => setTab("publish")}>Publish & access</button>
        <button role="tab" aria-selected={tab === "maintenance"} onClick={() => setTab("maintenance")}>Maintenance</button>
      </nav>
      {tab === "publish" ? <><Actions /><AccessCard /></> : <MaintenanceCard />}
    </section>
  );
}

function Actions() {
  const [runs, setRuns] = useState<Run[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(() => { recentRuns(TOKEN).then(setRuns).catch(() => setRuns([])); }, []);
  useEffect(() => { load(); }, [load]);
  const running = runs?.some((r) => r.status !== "completed");
  useEffect(() => {
    if (!running && !busy) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [running, busy, load]);

  async function start(key: keyof typeof ACTIONS) {
    if (key === "real" && !confirm("Copy everything from the test site to the published site?")) return;
    setBusy(key); setMsg(null);
    try {
      await runAction(key);
      setMsg({ ok: true, text: `Started “${ACTIONS[key].name}”. It takes about a minute.` });
      setTimeout(load, 3000);
    } catch (e) {
      setMsg({ ok: false, text: e instanceof GitHubError ? e.message : "Couldn't start it. Try again." });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="vx-card vx-stack">
      <h2 className="vx-card-title">Publish</h2>
      <div className="vx-action-row">
        <button className="vx-btn vx-btn-ghost" disabled={!!busy} onClick={() => start("test")}>
          {busy === "test" && <span className="vx-spinner" aria-hidden="true" />}Publish code to test site
        </button>
        <button className="vx-btn vx-btn-primary" disabled={!!busy} onClick={() => start("real")}>
          {busy === "real" && <span className="vx-spinner" aria-hidden="true" />}Publish test site to real site
        </button>
      </div>
      {msg && <p className={`vx-alert ${msg.ok ? "" : "vx-alert-error"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <h3 className="vx-small vx-muted">Recent</h3>
      {runs === null ? <p className="vx-muted vx-small"><span className="vx-spinner" aria-hidden="true" />Loading…</p>
        : runs.length === 0 ? <p className="vx-muted vx-small">Nothing yet.</p>
        : (
          <ul className="vx-runs">
            {runs.map((r) => (
              <li key={r.id}>
                <span className={`vx-run-dot ${r.status !== "completed" ? "running" : r.conclusion === "success" ? "ok" : "bad"}`} aria-hidden="true" />
                <a href={r.html_url} target="_blank" rel="noopener noreferrer">{runLabel(r)}</a>
                <span className="vx-muted vx-small">
                  {r.status !== "completed" ? "running…" : r.conclusion === "success" ? "done" : "failed"} · {new Date(r.created_at).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
    </div>
  );
}

interface Lists { site: Access; test: Access; roles: Roles }
const json = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

function AccessCard() {
  const me = useVisitorEmail();
  const [saved, setSaved] = useState<Lists | null>(null);
  const [lists, setLists] = useState<Lists | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    const acc = (a: Partial<Access> | null): Access => ({ emails: a?.emails ?? [], domains: a?.domains ?? [] });
    Promise.all([
      readJson<Access>(TOKEN, ACCESS_PATH, "main"),
      readJson<Access>(TOKEN, ACCESS_TEST_PATH, "main").catch(() => null),
      readJson<Roles>(TOKEN, ROLES_PATH, "main").catch(() => null),
    ]).then(([site, test, roles]) => {
      const v = { site: acc(site), test: acc(test), roles: { admins: roles?.admins ?? [] } };
      setSaved(v); setLists(v);
    }).catch((e) => setErr(e instanceof GitHubError ? e.message : "Couldn't load the access list."));
  }, []);

  const dirty = !!lists && JSON.stringify(lists) !== JSON.stringify(saved);
  async function save() {
    if (!lists || !saved) return;
    setState("saving"); setErr(null);
    const safe = { ...lists, ...protect(lists.site, lists.test, me) };
    const files: FileChange[] = [];
    if (JSON.stringify(safe.site) !== JSON.stringify(saved.site)) files.push({ path: ACCESS_PATH, text: json(safe.site) });
    if (JSON.stringify(safe.test) !== JSON.stringify(saved.test)) files.push({ path: ACCESS_TEST_PATH, text: json(safe.test) });
    if (JSON.stringify(safe.roles) !== JSON.stringify(saved.roles)) files.push({ path: ROLES_PATH, text: json(safe.roles) });
    try {
      if (files.length) await commit(TOKEN, "Update who can open the sites (from the Admin page)", files, "main");
      setSaved(safe); setLists(safe); setState("saved");
    } catch (e) {
      setErr(e instanceof GitHubError ? e.message : "Couldn't save. Try again."); setState("idle");
    }
  }
  const upd = (patch: Partial<Lists>) => { setLists((l) => (l ? { ...l, ...patch } : l)); setState("idle"); };

  return (
    <div className="vx-card vx-stack">
      <h2 className="vx-card-title">Who can open the sites</h2>
      {err && <p className="vx-alert vx-alert-error" role="alert">{err}</p>}
      {!lists && !err && <p className="vx-muted vx-small"><span className="vx-spinner" aria-hidden="true" />Loading…</p>}
      {lists && (
        <>
          <AccessList me={me}
            site={lists.site} setSite={(site) => upd({ site })}
            test={lists.test} setTest={(test) => upd({ test })}
            roles={lists.roles} setRoles={(roles) => upd({ roles })} />
          <div className="vx-action-row">
            <button className="vx-btn vx-btn-primary" disabled={!dirty || state === "saving"} onClick={save}>
              {state === "saving" && <span className="vx-spinner" aria-hidden="true" />}{state === "saving" ? "Saving…" : "Save access list"}
            </button>
            {state === "saved" && !dirty && <span className="vx-muted vx-small" role="status">Saved. Applies to both sites in about a minute.</span>}
          </div>
        </>
      )}
    </div>
  );
}

function MaintenanceCard() {
  const chat = useChat();
  const me = useVisitorEmail() ?? "";
  const off = useMaintenance();
  const [busy, setBusy] = useState<Service | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const owner = isOwner(me);
  const [usage, setUsage] = useState<Usage[] | null>(null);
  useEffect(() => { if (chat?.sb) void rapidUsage(chat.sb).then(setUsage); }, [chat?.sb]);
  const [callMin, setCallMin] = useState<number | null>(null);
  useEffect(() => {
    if (!chat?.sb) return;
    void chat.sb.from("call_usage").select("minutes").eq("month", new Date().toISOString().slice(0, 7)).then(({ data }) => setCallMin(data?.[0]?.minutes ?? 0));
  }, [chat?.sb]);
  async function flip(s: Service, on: boolean) {
    if (!chat?.sb) return;
    setBusy(s); setErr(null);
    try { await setService(chat.sb, s, !on); } catch { setErr("Couldn't save. Try again."); } finally { setBusy(null); }
  }
  return (
    <div className="vx-card vx-stack">
      <h2 className="vx-card-title">Maintenance</h2>
      <p className="vx-muted vx-small">Turn a service off and everyone who tries to use it sees that it's in maintenance and will be back later. Changes apply right away.</p>
      {!chat?.sb ? <p className="vx-alert vx-alert-error">Needs the chat connection (Supabase). It isn't connected right now.</p>
        : !owner ? <p className="vx-muted vx-small">Only the owner can change these.</p> : null}
      <div>
        {SERVICES.map(([k, label, about]) => {
          const on = !off.has(k);
          return (
            <div key={k} className="vx-maint-row">
              <span><strong>{label}</strong><em className="vx-muted vx-small">{on ? about : "In maintenance"}</em></span>
              <label className="vx-switch" title={on ? "On" : "In maintenance"}>
                <input type="checkbox" checked={on} disabled={!chat?.sb || !owner || busy === k} onChange={(e) => void flip(k, e.target.checked)} aria-label={label} />
                <span />
              </label>
            </div>
          );
        })}
      </div>
      {err && <p className="vx-alert vx-alert-error" role="alert">{err}</p>}
      {owner && <MacCookies />}
      <h3 className="vx-card-title">Video calls this month</h3>
      <div className="vx-maint-row">
        <span><strong>Call time used</strong><em className="vx-muted vx-small">Each person in a call counts. Calls stop at 600 hours a month, inside Cloudflare's free amount.</em></span>
        <strong>{callMin === null ? "…" : `${(callMin / 60).toFixed(1)} / 600 h`}</strong>
      </div>
      <h3 className="vx-card-title">RapidAPI lookups</h3>
      <p className="vx-muted vx-small">What's left on each RapidAPI plan, as last reported by RapidAPI when someone used it.</p>
      {usage === null ? <p className="vx-muted vx-small">Loading…</p> : (["lookup", "download"] as const).map((k) => {
        const u = usage.find((x) => x.api === k);
        const name = k === "lookup" ? "Search and video info" : "Backup downloads";
        return (
          <div key={k} className="vx-maint-row">
            <span><strong>{name}</strong><em className="vx-muted vx-small">{u ? `Updated ${new Date(u.updated_at).toLocaleString()}` : "Not used yet"}</em></span>
            <strong>{u ? `${u.remaining.toLocaleString()}${u.quota ? ` / ${u.quota.toLocaleString()}` : ""} left` : "—"}</strong>
          </div>
        );
      })}
    </div>
  );
}

// Only shows on the owner's Mac, where tools/mac-cookies is installed (127.0.0.1 only).
const HELPER = "http://127.0.0.1:47231";
type Helper = { status: "idle" | "working" | "done" | "failed"; step: string; at: number | null; error: string | null };
function MacCookies() {
  const [h, setH] = useState<Helper | null>(null);
  useEffect(() => {
    // One quick check; keep polling only when the helper answered (i.e. on the Mac).
    let stop = false, t: ReturnType<typeof setInterval> | undefined;
    const poll = async () => {
      try {
        const r = await fetch(HELPER + "/status", { signal: AbortSignal.timeout(1500) });
        if (!stop && r.ok) { setH(await r.json()); return true; }
      } catch { /* not this Mac */ }
      return false;
    };
    void poll().then((ok) => { if (ok && !stop) t = setInterval(poll, 3000); });
    return () => { stop = true; clearInterval(t); };
  }, []);
  if (!h) return null;
  async function go() {
    try { const r = await fetch(HELPER + "/refresh", { method: "POST" }); setH(await r.json()); } catch { /* next poll shows it */ }
  }
  return (
    <>
      <h3 className="vx-card-title">YouTube cookies (this Mac)</h3>
      <div className="vx-maint-row">
        <span><strong>Make new YouTube cookies</strong><em className="vx-muted vx-small">
          {h.status === "working" ? h.step + "…" : h.status === "failed" ? `Failed: ${h.error}` : h.status === "done" ? `${h.step} (${new Date((h.at ?? 0) * 1000).toLocaleString()})`
            : "Copies fresh cookies from the Vortex browser profile on this Mac to the downloader."}
        </em></span>
        <button className="vx-btn vx-btn-primary vx-btn-sm" disabled={h.status === "working"} onClick={() => void go()}>{h.status === "working" ? "Working…" : "Make new cookies"}</button>
      </div>
    </>
  );
}
