// Vortex video calls: talks to Cloudflare Realtime's SFU for the browser (the
// app secret stays here), checks you're in the chat, keeps calls to 25 people,
// and counts the data Cloudflare sends so calls stop at 95% of the free
// monthly amount, before they could cost money. Everyone's media goes through Cloudflare, so nobody in a
// call sees anyone else's IP.

const URL = Deno.env.get("SUPABASE_URL")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const APP = Deno.env.get("CF_CALLS_APP_ID") ?? "";
const SECRET = Deno.env.get("CF_CALLS_APP_SECRET") ?? "";
const TURN_ID = Deno.env.get("CF_TURN_KEY_ID") ?? "";
const TURN_TOKEN = Deno.env.get("CF_TURN_API_TOKEN") ?? "";
/** Cloudflare Realtime's free data a month (GB); calls stop at 95% of it. */
const FREE_GB = Number(Deno.env.get("CALL_FREE_GB") ?? 1000);
const STOP_MB = FREE_GB * 1000 * 0.95;
/** Optional: lets us read Cloudflare's own count instead of only our estimate. */
const CF_ACCOUNT = Deno.env.get("CF_ACCOUNT_ID") ?? "";
const CF_ANALYTICS = Deno.env.get("CF_ANALYTICS_TOKEN") ?? "";
/** What a video costs Cloudflare per viewer (kbit/s) when the sender hasn't said its quality. */
const VIDEO_KBPS = 1500, AUDIO_KBPS = 48;
const MAX = 25;
const CF = `https://rtc.live.cloudflare.com/v1/apps/${APP}`;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const SH = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
async function db(path: string, init: RequestInit = {}) {
  const res = await fetch(`${URL}/rest/v1/${path}`, { ...init, headers: { ...SH, Prefer: "return=representation", ...(init.headers ?? {}) } });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`db ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}
async function cf(path: string, method: string, body?: unknown) {
  const res = await fetch(`${CF}${path}`, { method, headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.errorCode) throw new Error(`Cloudflare: ${data?.errorDescription ?? res.status}`);
  return data;
}
const month = () => new Date().toISOString().slice(0, 7);
function resetDay() {
  const d = new Date(); const n = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  return n.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}
const limitMsg = () => `Video calls used this month's free data. They'll be back on ${resetDay()}.`;

/** Cloudflare's own count of the data it sent this month (MB), or null. */
async function cloudflareMb(): Promise<number | null> {
  if (!CF_ACCOUNT || !CF_ANALYTICS) return null;
  const now = new Date();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const query = `query($a:String!,$s:Time!,$e:Time!){viewer{accounts(filter:{accountTag:$a}){callsUsageAdaptiveGroups(limit:1,filter:{datetimeMinute_geq:$s,datetimeMinute_lt:$e}){sum{egressBytes}}}}}`;
  const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST", headers: { Authorization: `Bearer ${CF_ANALYTICS}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables: { a: CF_ACCOUNT, s: start, e: now.toISOString() } }),
  }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  const bytes = data?.data?.viewer?.accounts?.[0]?.callsUsageAdaptiveGroups?.[0]?.sum?.egressBytes;
  return typeof bytes === "number" ? Math.round(bytes / 1e6) : null;
}

/** True once this month's data reaches 95% of the free amount. */
async function overLimit(): Promise<boolean> {
  const [use] = await db(`call_usage?month=eq.${month()}&select=egress_mb,real_mb,checked_at`);
  let real = use?.real_mb ?? null;
  if (!use?.checked_at || Date.now() - new Date(use.checked_at).getTime() > 5 * 60_000) {
    const got = await cloudflareMb();
    if (got !== null) real = got;
    await db("call_usage?on_conflict=month", {
      method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify({ month: month(), real_mb: real, checked_at: new Date().toISOString() }),
    }).catch(() => {});
  }
  return Math.max(use?.egress_mb ?? 0, real ?? 0) >= STOP_MB;
}
const q = encodeURIComponent;

async function iceServers() {
  const list: { urls: string[]; username?: string; credential?: string }[] = [{ urls: ["stun:stun.cloudflare.com:3478"] }];
  if (!TURN_ID || !TURN_TOKEN) return list;
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${q(TURN_ID)}/credentials/generate-ice-servers`, {
    method: "POST", headers: { Authorization: `Bearer ${TURN_TOKEN}`, "Content-Type": "application/json" }, body: JSON.stringify({ ttl: 4 * 3600 }),
  }).catch(() => null);
  const data = res?.ok ? await res.json().catch(() => null) : null;
  const raw = data?.iceServers;
  for (const s of (Array.isArray(raw) ? raw : raw ? [raw] : []) as { urls: string | string[]; username?: string; credential?: string }[]) {
    const urls = (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => /^turns?:/.test(u) && !/:53\b/.test(u));
    if (urls.length) list.push({ urls, username: s.username, credential: s.credential });
  }
  return list;
}

/** Members seen in the last 90 s; older ones are marked as gone. */
async function active(callId: string) {
  const stale = new Date(Date.now() - 90_000).toISOString();
  await db(`call_members?call_id=eq.${callId}&left_at=is.null&seen_at=lt.${q(stale)}`, { method: "PATCH", body: JSON.stringify({ left_at: new Date().toISOString() }) });
  return await db(`call_members?call_id=eq.${callId}&left_at=is.null&select=email,joined_at,session_id,tracks,muted,camera`) as { email: string; session_id: string | null; tracks: string[] }[];
}
async function endIfEmpty(callId: string) {
  if ((await active(callId)).length === 0) await db(`calls?id=eq.${callId}&ended_at=is.null`, { method: "PATCH", body: JSON.stringify({ ended_at: new Date().toISOString() }) });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  if (!APP || !SECRET) return json({ error: "Video calls aren't set up yet" }, 503);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const u = token ? await fetch(`${URL}/auth/v1/user`, { headers: { apikey: ANON, Authorization: `Bearer ${token}` } }) : null;
  const me = String((u?.ok ? await u.json().catch(() => null) : null)?.email ?? "").toLowerCase();
  if (!me) return json({ error: "Sign in to Vortex first" }, 401);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const action = String(body.action ?? "");
  try {
    const maint = await db(`maintenance?service=eq.calls&select=off`).catch(() => []);
    const owner = (await db(`chat_owners?email=eq.${q(me)}&select=email`).catch(() => [])).length > 0;
    if (maint?.[0]?.off && !owner && action !== "leave") return json({ error: "Video calls are in maintenance. They'll be available again later." }, 503);

    if (action === "start") {
      if (await overLimit()) return json({ error: limitMsg() }, 429);
      const conv = String(body.conversation ?? "");
      const part = await db(`participants?conversation_id=eq.${q(conv)}&email=eq.${q(me)}&select=email`);
      if (!part.length) return json({ error: "You're not in this chat" }, 403);
      const open = await db(`calls?conversation_id=eq.${q(conv)}&ended_at=is.null&select=id&order=started_at.desc&limit=1`);
      if (open.length && (await active(open[0].id)).length) return json({ callId: open[0].id });
      for (const c of open) await db(`calls?id=eq.${c.id}`, { method: "PATCH", body: JSON.stringify({ ended_at: new Date().toISOString() }) });
      const [made] = await db("calls", { method: "POST", body: JSON.stringify({ conversation_id: conv, started_by: me }) });
      return json({ callId: made.id });
    }

    const callId = String(body.callId ?? "");
    const [call] = await db(`calls?id=eq.${q(callId)}&select=id,conversation_id,ended_at`);
    if (!call) return json({ error: "That call doesn't exist" }, 404);
    const part = await db(`participants?conversation_id=eq.${call.conversation_id}&email=eq.${q(me)}&select=email`);
    if (!part.length) return json({ error: "You're not in this chat" }, 403);
    const [mine] = await db(`call_members?call_id=eq.${callId}&email=eq.${q(me)}&select=session_id,left_at,seen_at,tracks`);

    switch (action) {
      case "join": {
        if (call.ended_at) return json({ error: "This call has ended" }, 410);
        if (await overLimit()) return json({ error: limitMsg() }, 429);
        const people = await active(callId);
        if (!people.some((p) => p.email === me) && people.length >= MAX) return json({ error: `This call is full (${MAX} people)` }, 409);
        const s = await cf("/sessions/new", "POST");
        await db("call_members?on_conflict=call_id,email", {
          method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify({ call_id: callId, email: me, joined_at: new Date().toISOString(), left_at: null, seen_at: new Date().toISOString(), session_id: s.sessionId, tracks: [] }),
        });
        return json({ sessionId: s.sessionId, iceServers: await iceServers() });
      }
      case "push": {
        if (!mine?.session_id || mine.left_at) return json({ error: "Join the call first" }, 409);
        const tracks = (body.tracks as { mid: string; trackName: string }[] ?? []).slice(0, 4).map((t) => ({ location: "local", mid: String(t.mid), trackName: String(t.trackName).slice(0, 64) }));
        const r = await cf(`/sessions/${mine.session_id}/tracks/new`, "POST", { sessionDescription: body.offer, tracks });
        const names = [...new Set([...(mine.tracks ?? []), ...tracks.map((t) => t.trackName)])];
        await db(`call_members?call_id=eq.${callId}&email=eq.${q(me)}`, { method: "PATCH", body: JSON.stringify({ tracks: names }) });
        return json({ answer: r.sessionDescription });
      }
      case "unpublish": {
        if (!mine?.session_id) return json({ ok: true });
        const names = (body.names as string[] ?? []).map(String);
        await db(`call_members?call_id=eq.${callId}&email=eq.${q(me)}`, { method: "PATCH", body: JSON.stringify({ tracks: (mine.tracks ?? []).filter((t: string) => !names.includes(t)) }) });
        if ((body.mids as string[] | undefined)?.length) await cf(`/sessions/${mine.session_id}/tracks/close`, "PUT", { tracks: (body.mids as string[]).map((mid) => ({ mid: String(mid) })), force: true }).catch(() => {});
        return json({ ok: true });
      }
      case "pull": {
        if (!mine?.session_id || mine.left_at) return json({ error: "Join the call first" }, 409);
        const people = await active(callId);
        const want = (body.tracks as { email: string; trackName: string }[] ?? []).slice(0, 40);
        const tracks = want.flatMap((w) => {
          const p = people.find((x) => x.email === w.email && x.email !== me);
          return p?.session_id && p.tracks.includes(w.trackName) ? [{ location: "remote", sessionId: p.session_id, trackName: w.trackName }] : [];
        });
        if (!tracks.length) return json({ tracks: [] });
        const r = await cf(`/sessions/${mine.session_id}/tracks/new`, "POST", { tracks });
        const bySession = new Map(people.map((p) => [p.session_id, p.email]));
        return json({
          offer: r.requiresImmediateRenegotiation ? r.sessionDescription : null,
          tracks: (r.tracks ?? []).map((t: { mid: string; trackName: string; sessionId: string; errorCode?: string }) => ({ mid: t.mid, trackName: t.trackName, email: bySession.get(t.sessionId), error: t.errorCode })),
        });
      }
      case "renegotiate": {
        if (!mine?.session_id) return json({ error: "Join the call first" }, 409);
        await cf(`/sessions/${mine.session_id}/renegotiate`, "PUT", { sessionDescription: body.answer });
        return json({ ok: true });
      }
      case "close": {
        if (mine?.session_id && (body.mids as string[] | undefined)?.length) await cf(`/sessions/${mine.session_id}/tracks/close`, "PUT", { tracks: (body.mids as string[]).map((mid) => ({ mid: String(mid) })), force: true }).catch(() => {});
        return json({ ok: true });
      }
      case "ping": {
        if (!mine || mine.left_at) return json({ gone: true });
        const since = (Date.now() - new Date(mine.seen_at).getTime()) / 60_000;
        const patch: Record<string, unknown> = { seen_at: new Date().toISOString() };
        if (typeof body.muted === "boolean") patch.muted = body.muted;
        if (typeof body.camera === "boolean") patch.camera = body.camera;
        if (typeof body.kbps === "number") patch.kbps = Math.max(100, Math.min(8000, Math.round(body.kbps)));
        await db(`call_members?call_id=eq.${callId}&email=eq.${q(me)}`, { method: "PATCH", body: JSON.stringify(patch) });
        const add = Math.max(0, Math.min(2, since));
        const people = await active(callId);
        if (add > 0) {
          // What Cloudflare sent me since my last ping: everyone else's mic, plus their video when it's on.
          const others = await db(`call_members?call_id=eq.${callId}&left_at=is.null&email=neq.${q(me)}&select=camera,kbps`) as { camera: boolean; kbps: number | null }[];
          const kbps = others.reduce((n, o) => n + AUDIO_KBPS + (o.camera ? (o.kbps ?? VIDEO_KBPS) : 0), 0);
          const mb = Math.round((add * 60 * kbps) / 8 / 1000);
          await db(`rpc/add_call_usage`, { method: "POST", body: JSON.stringify({ p_month: month(), p_minutes: Math.round(add), p_mb: mb }) }).catch(() => {});
        }
        if (people.length && await overLimit()) {
          // Out of free data: end the call for everyone.
          await db(`call_members?call_id=eq.${callId}&left_at=is.null`, { method: "PATCH", body: JSON.stringify({ left_at: new Date().toISOString(), tracks: [] }) });
          await db(`calls?id=eq.${callId}&ended_at=is.null`, { method: "PATCH", body: JSON.stringify({ ended_at: new Date().toISOString() }) });
          return json({ gone: true, limit: limitMsg() });
        }
        return json({ ok: true });
      }
      case "leave": {
        await db(`call_members?call_id=eq.${callId}&email=eq.${q(me)}`, { method: "PATCH", body: JSON.stringify({ left_at: new Date().toISOString(), tracks: [] }) });
        await endIfEmpty(callId);
        return json({ ok: true });
      }
    }
    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message.slice(0, 200) : "Something went wrong" }, 500);
  }
});
