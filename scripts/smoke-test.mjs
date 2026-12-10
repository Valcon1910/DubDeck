#!/usr/bin/env node
// End-to-end checks run from GitHub Actions. Logs are public, so this prints
// only pass/fail and sizes: never links, keys, tokens or IP addresses.
//
//   1. Downloader: makes a short video on the download server (Render) with
//      the site's proxy key, waits for it, and checks the file link works.
//   2. Multiplayer: signs in as a member, asks hexdrift-turn for relay
//      credentials, then connects two WebRTC peers in Chromium through the
//      Cloudflare relay only (relay-only, like the game) and sends a message.
import { readFileSync } from "node:fs";

const results = [];
const ok = (name, detail = "") => { results.push(`✅ ${name}${detail ? ` — ${detail}` : ""}`); console.log(results.at(-1)); };
const bad = (name, detail) => { results.push(`❌ ${name} — ${detail}`); console.log(results.at(-1)); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function downloader() {
  const host = (process.env.DUBDECK_API_HOST ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const key = process.env.DUBDECK_BACKEND_KEY ?? "";
  if (!host || !key) return bad("Downloader", "DUBDECK_API_HOST or DUBDECK_BACKEND_KEY isn't set");
  const h = { "X-DubDeck-Key": key, "Content-Type": "application/json" };
  // Wake the free server (it sleeps when unused).
  const t0 = Date.now();
  let up = false;
  while (Date.now() - t0 < 120_000) {
    const r = await fetch(`https://${host}/healthz`).catch(() => null);
    if (r?.ok) { up = true; break; }
    await sleep(5000);
  }
  if (!up) return bad("Downloader: server awake", "no answer in 2 minutes");
  ok("Downloader: server awake", `${Math.round((Date.now() - t0) / 1000)} s`);
  const probe = await fetch(`https://${host}/api/vx/jobs/ping`, { headers: h });
  if (probe.status !== 404) return bad("Downloader: new routes", `HTTP ${probe.status} (Render may still be deploying the update)`);
  ok("Downloader: new routes deployed");
  {
    const r = await fetch(`https://${host}/api/vx/cookies?refresh=true`, { headers: h }).catch(() => null);
    const d = r ? await r.json().catch(() => null) : null;
    if (d) (d.signedIn ? ok : bad)("Cookies", `${d.hasCookies ? `${d.count} cookies, ${d.signedIn ? "signed in" : "NOT signed in"}` : "no cookies file"} · auto refresh: ${d.lastRefresh?.result} · ${d.warp ? "via warp" : "direct"} · PO token helper ${d.pot ? "on" : "OFF"}`);
    else bad("Cookies", `HTTP ${r?.status ?? "no answer"}`);
  }
  {
    const t = Date.now();
    const r = await fetch(`https://${host}/api/vx/search?q=${encodeURIComponent("me at the zoo")}`, { headers: h }).catch(() => null);
    const d = r ? await r.json().catch(() => null) : null;
    if (r?.ok && d?.items?.length) ok("Search (yt-dlp)", `${d.items.length} results in ${Math.round((Date.now() - t) / 1000)} s`);
    else bad("Search (yt-dlp)", `HTTP ${r?.status ?? "no answer"} ${d?.error?.message ?? ""}`);
  }
  for (const [label, body] of [
    ["video 360p", { kind: "video", quality: "360" }],
    ["audio mp3", { kind: "audio", audioFormat: "mp3" }],
    ["video 360p WITHOUT cookies", { kind: "video", quality: "360", noCookies: true }],
  ]) {
    const made = await fetch(`https://${host}/api/vx/jobs`, { method: "POST", headers: h, body: JSON.stringify({ url: "https://www.youtube.com/watch?v=jNQXAC9IVRw", title: "smoke test", ...body }) });
    const id = (await made.json().catch(() => ({}))).id;
    if (!id) { bad(`Downloader: ${label}`, `create failed (HTTP ${made.status})`); continue; }
    let job = null, lastStep = "";
    const end = Date.now() + 6 * 60_000;
    while (Date.now() < end) {
      await sleep(3000);
      const r = await fetch(`https://${host}/api/vx/jobs/${id}`, { headers: h }).catch(() => null);
      job = r ? await r.json().catch(() => null) : null;
      const step = `${r?.status ?? "no reply"} ${job?.status ?? ""}/${job?.phase ?? ""} ${job?.progress != null ? Math.round(job.progress * 100) + "%" : ""}`;
      if (step !== lastStep) { console.log(`   · ${label} after ${Math.round((Date.now() - (end - 6 * 60_000)) / 1000)} s: HTTP ${step}`); lastStep = step; }
      if (job && ["completed", "failed", "canceled"].includes(job.status)) break;
    }
    if (job?.status !== "completed" || !job.link) { bad(`Downloader: ${label}`, `${job?.status ?? "no answer"}${job?.error ? `: ${job.error.code ?? ""} ${String(job.error.message ?? "").slice(0, 160)} | ${String(job.error.detail ?? "").replace(/https?:\/\/\S+/g, "<link>").replace(/\b\d{1,3}(\.\d{1,3}){3}\b|[0-9a-f]{0,4}(:[0-9a-f]{0,4}){3,7}/gi, "<ip>").slice(0, 300)}` : ""}`); continue; }
    const file = await fetch(job.link, { headers: { Range: "bytes=0-1023" } });
    const size = Number(file.headers.get("content-range")?.split("/")[1] ?? file.headers.get("content-length") ?? 0);
    if (file.status === 200 || file.status === 206) ok(`Downloader: ${label}`, `file ready via ${job.via ?? "?"}, ${(size / 1e6).toFixed(2)} MB, ${job.kept ? `kept 7 days in Cloudflare R2 (link valid ${Math.round((job.expiresAt * 1000 - Date.now()) / 864e5)} days)` : `NOT kept in R2${job.r2Error ? ` (${job.r2Error})` : ""}, link only while the server is awake`}`);
    else bad(`Downloader: ${label}`, `file link answered HTTP ${file.status}`);
  }
}

async function multiplayer() {
  const token = process.env.SUPABASE_ACCESS_TOKEN, ref = process.env.SUPABASE_PROJECT_REF;
  if (!token || !ref) return bad("Multiplayer", "Supabase secrets aren't set");
  const keys = await (await fetch(`https://api.supabase.com/v1/projects/${ref}/api-keys?reveal=true`, { headers: { Authorization: `Bearer ${token}` } })).json();
  const pick = (t, n) => keys.find((k) => k.type === t)?.api_key ?? keys.find((k) => k.name === n)?.api_key;
  const service = pick("secret", "service_role"), anon = pick("publishable", "anon");
  if (!service || !anon) return bad("Multiplayer", "couldn't read the project's keys");
  const url = `https://${ref}.supabase.co`;
  const sh = { apikey: service, "Content-Type": "application/json", ...(service.startsWith("eyJ") ? { Authorization: `Bearer ${service}` } : {}) };
  // A member to test as: the site owner (first in the owner list).
  const owner = readFileSync("web/src/vortex/admins.ts", "utf8").match(/OWNER_EMAILS = \[\s*"([^"]+)"/)[1];
  const link = await (await fetch(`${url}/auth/v1/admin/generate_link`, { method: "POST", headers: sh, body: JSON.stringify({ type: "magiclink", email: owner }) })).json();
  const hashed = link.hashed_token ?? link.properties?.hashed_token;
  const type = link.verification_type ?? link.properties?.verification_type ?? "magiclink";
  const s = await (await fetch(`${url}/auth/v1/verify`, { method: "POST", headers: { apikey: anon, "Content-Type": "application/json" }, body: JSON.stringify({ type, token_hash: hashed }) })).json();
  if (!s.access_token) return bad("Multiplayer: sign in", "couldn't make a test session");
  const turn = await fetch(`${url}/functions/v1/hexdrift-turn`, { method: "POST", headers: { apikey: anon, Authorization: `Bearer ${s.access_token}`, "Content-Type": "application/json" }, body: JSON.stringify({ room: "SMOKE1" }) });
  const creds = await turn.json().catch(() => ({}));
  if (!turn.ok || !creds.iceServers?.length) return bad("Multiplayer: relay credentials", `HTTP ${turn.status} ${String(creds.error ?? "").slice(0, 120)}`);
  ok("Multiplayer: relay credentials", `${creds.iceServers.reduce((n, x) => n + x.urls.length, 0)} relay addresses`);

  const { createRequire } = await import("node:module");
  const { chromium } = createRequire("/tmp/pw/")("playwright");
  const browser = await chromium.launch();
  const page = await browser.newPage();
  const res = await page.evaluate(async (iceServers) => {
    const cfg = { iceServers, iceTransportPolicy: "relay" };
    const a = new RTCPeerConnection(cfg), b = new RTCPeerConnection(cfg);
    let relayCandidates = 0;
    a.onicecandidate = (e) => { if (e.candidate) { if (e.candidate.type === "relay") relayCandidates++; b.addIceCandidate(e.candidate); } };
    b.onicecandidate = (e) => { if (e.candidate) a.addIceCandidate(e.candidate); };
    const ch = a.createDataChannel("race");
    const got = new Promise((resolve) => { b.ondatachannel = (e) => { e.channel.onmessage = (m) => resolve(m.data); }; });
    const opened = new Promise((resolve) => { ch.onopen = resolve; });
    await a.setLocalDescription(await a.createOffer());
    await b.setRemoteDescription(a.localDescription);
    await b.setLocalDescription(await b.createAnswer());
    await a.setRemoteDescription(b.localDescription);
    const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error("timed out")), 25000));
    try {
      await Promise.race([opened, timeout]);
      const t = performance.now();
      ch.send("hello");
      const msg = await Promise.race([got, timeout]);
      return { ok: msg === "hello", ms: Math.round(performance.now() - t), relayCandidates };
    } catch (e) {
      return { ok: false, error: String(e), relayCandidates };
    }
  }, creds.iceServers);
  await browser.close();
  if (res.ok) ok("Multiplayer: two players connected through the relay", `message took ${res.ms} ms`);
  else bad("Multiplayer: relay connection", `${res.error ?? "no message"} (relay candidates: ${res.relayCandidates})`);
}

await downloader().catch((e) => bad("Downloader", String(e.message ?? e).slice(0, 200)));
await multiplayer().catch((e) => bad("Multiplayer", String(e.message ?? e).slice(0, 200)));
if (process.env.GITHUB_STEP_SUMMARY) {
  const { appendFileSync } = await import("node:fs");
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Smoke test\n\n${results.map((r) => `- ${r}`).join("\n")}\n`);
}
if (results.some((r) => r.startsWith("❌"))) process.exitCode = 1;
