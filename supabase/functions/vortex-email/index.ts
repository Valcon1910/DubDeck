// Personal email for Vortex members, sent from the Vortex Gmail account.
//
//   {action:"send", personal}  email a 6-digit code to a personal address
//   {action:"verify", code}    confirm it; Vortex then mails that address
//   {action:"notify", on}      announcements by email on/off
//   {action:"remove"}          unlink it
//   {action:"announce", subject, text, link?}  site owners only: email every
//                              verified member who has announcements on
//
// Gmail credentials (GMAIL_USER, GMAIL_APP_PASSWORD) stay here as Supabase
// secrets. School addresses (@anglo.edu.co) are refused: the school's mail
// server blocks outside senders.
import nodemailer from "npm:nodemailer@6.9.16";

const URL = Deno.env.get("SUPABASE_URL")!;
function key(newKeys: string, legacy: string) {
  try {
    const keys = JSON.parse(Deno.env.get(newKeys) ?? "{}") as Record<string, string>;
    const k = keys.default ?? Object.values(keys)[0];
    if (k) return k;
  } catch { /* not set */ }
  return Deno.env.get(legacy) ?? "";
}
const SERVICE = key("SUPABASE_SECRET_KEYS", "SUPABASE_SERVICE_ROLE_KEY");
const ANON = key("SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_ANON_KEY");
const GMAIL_USER = Deno.env.get("GMAIL_USER") ?? "";
const GMAIL_PASS = (Deno.env.get("GMAIL_APP_PASSWORD") ?? "").replace(/\s+/g, "");
const BLOCKED = ["anglo.edu.co"];
const CODE_MINUTES = 15;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

async function call(path: string, init: { method?: string; body?: unknown; token?: string; prefer?: string } = {}) {
  const headers: Record<string, string> = { apikey: init.token ? ANON : SERVICE, "Content-Type": "application/json" };
  const bearer = init.token ?? (SERVICE.startsWith("eyJ") ? SERVICE : "");
  if (bearer) headers.Authorization = `Bearer ${bearer}`;
  if (init.prefer) headers.Prefer = init.prefer;
  const res = await fetch(`${URL}${path}`, { method: init.method ?? "GET", headers, body: init.body === undefined ? undefined : JSON.stringify(init.body) });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

async function sha(s: string) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

let mailer: ReturnType<typeof nodemailer.createTransport> | null = null;
async function mail(to: string | string[], subject: string, text: string, bcc = false) {
  mailer ??= nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: GMAIL_USER, pass: GMAIL_PASS } });
  await mailer.sendMail({
    from: `Vortex <${GMAIL_USER}>`,
    ...(bcc ? { to: GMAIL_USER, bcc: to } : { to }),
    subject, text,
  });
}

const valid = (e: string) => /^[^\s@]{1,64}@[^\s@]+\.[a-z]{2,}$/i.test(e) && e.length <= 200;
const blocked = (e: string) => BLOCKED.some((d) => e.endsWith("@" + d) || e.endsWith("." + d));

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  if (!GMAIL_USER || !GMAIL_PASS) return json({ error: "Vortex email isn't set up yet" }, 503);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const user = token ? await call("/auth/v1/user", { token }) : { ok: false, data: null };
  const me = String(user.data?.email ?? "").toLowerCase();
  if (!user.ok || !me) return json({ error: "Sign in to Vortex first" }, 401);
  const who = encodeURIComponent(me);
  const prof = await call(`/rest/v1/profiles?select=member&email=eq.${who}`);
  if (!prof.ok || !prof.data?.[0]?.member) return json({ error: "You're not on the Vortex access list" }, 403);

  const body = await req.json().catch(() => ({})) as Record<string, unknown>;
  const rowRes = await call(`/rest/v1/personal_emails?email=eq.${who}`);
  const row = rowRes.data?.[0] as { personal: string; verified: boolean; pending: string; code_hash: string; code_expires: string | null; tries: number; sends: number[] } | undefined;
  const save = (patch: Record<string, unknown>) =>
    call(`/rest/v1/personal_emails?on_conflict=email`, { method: "POST", prefer: "resolution=merge-duplicates", body: { email: me, ...patch, updated_at: new Date().toISOString() } });

  switch (body.action) {
    case "send": {
      const personal = String(body.personal ?? "").trim().toLowerCase();
      if (!valid(personal)) return json({ error: "That doesn't look like an email address" }, 400);
      if (blocked(personal)) return json({ error: "Use a personal address: school emails can't receive mail from Vortex" }, 400);
      // It also signs in to Vortex, so it can't belong to another member.
      const enc = encodeURIComponent(personal);
      const taken = await call(`/rest/v1/personal_emails?select=email&verified=eq.true&personal=eq.${enc}&email=neq.${who}`);
      const member = await call(`/rest/v1/profiles?select=email&email=eq.${enc}&email=neq.${who}`);
      if (taken.data?.length || member.data?.length) return json({ error: "That email is already linked to another Vortex account" }, 409);
      // At most 5 codes an hour per member.
      const now = Date.now(), sends = (row?.sends ?? []).filter((t) => now - t < 3600_000);
      if (sends.length >= 5) return json({ error: "Too many codes sent. Try again in an hour" }, 429);
      const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000).padStart(6, "0");
      try {
        await mail(personal, `Your Vortex code: ${code}`,
          `Your code to link this email to Vortex is ${code}.\n\nIt expires in ${CODE_MINUTES} minutes. If you didn't ask for it, ignore this email.\n\n— Vortex`);
      } catch (e) {
        console.error("send failed", String(e).slice(0, 300));
        return json({ error: "Couldn't send the email. Check the address and try again" }, 502);
      }
      await save({ pending: personal, code_hash: await sha(`${me}:${personal}:${code}`), code_expires: new Date(now + CODE_MINUTES * 60_000).toISOString(), tries: 0, sends: [...sends, now] });
      return json({ ok: true });
    }
    case "verify": {
      const code = String(body.code ?? "").replace(/\D/g, "");
      if (!row?.pending || !row.code_hash) return json({ error: "Ask for a code first" }, 400);
      if (!row.code_expires || Date.parse(row.code_expires) < Date.now()) return json({ error: "That code has expired. Send a new one" }, 400);
      if (row.tries >= 5) return json({ error: "Too many wrong codes. Send a new one" }, 429);
      if (await sha(`${me}:${row.pending}:${code}`) !== row.code_hash) {
        await save({ tries: row.tries + 1 });
        return json({ error: "That code isn't right" }, 400);
      }
      await save({ personal: row.pending, verified: true, pending: "", code_hash: "", code_expires: null, tries: 0 });
      try { await mail(row.pending, "Your email is linked to Vortex", "This address is now linked to your Vortex account. Vortex will send messages and announcements here.\n\nYou can turn announcement emails off or unlink it on your Vortex profile.\n\n— Vortex"); } catch { /* the link still worked */ }
      return json({ ok: true, personal: row.pending });
    }
    case "notify":
      await save({ notify: !!body.on });
      return json({ ok: true });
    case "remove":
      await save({ personal: "", verified: false, pending: "", code_hash: "", code_expires: null, tries: 0 });
      return json({ ok: true });
    case "announce": {
      const owner = await call(`/rest/v1/chat_owners?select=email&email=eq.${who}`);
      if (!owner.data?.length) return json({ error: "Only the site owner can email announcements" }, 403);
      const subject = String(body.subject ?? "").trim().slice(0, 200);
      const text = String(body.text ?? "").trim().slice(0, 10000);
      const link = String(body.link ?? "").trim().slice(0, 500);
      if (!subject) return json({ error: "Give it a title" }, 400);
      const list = await call(`/rest/v1/personal_emails?select=personal&verified=eq.true&notify=eq.true&personal=neq.`);
      const to = [...new Set(((list.data ?? []) as { personal: string }[]).map((r) => r.personal).filter(valid))];
      if (!to.length) return json({ ok: true, sent: 0 });
      const footer = `${link ? `\n\nOpen it: ${link}` : ""}\n\n— Vortex\nTo stop these emails, turn off announcement emails on your Vortex profile.`;
      // Gmail allows up to 100 recipients a message; everyone is in Bcc.
      for (let i = 0; i < to.length; i += 90) await mail(to.slice(i, i + 90), `Vortex: ${subject}`, text + footer, true);
      return json({ ok: true, sent: to.length });
    }
    default:
      return json({ error: "Unknown action" }, 400);
  }
});
