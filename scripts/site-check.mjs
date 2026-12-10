#!/usr/bin/env node
// Opens the TEST site as the Vortex bot (the Vortex Gmail), signing in through
// here.now's emailed link (read from that inbox over IMAP), then screenshots
// each page. Everything it saves is encrypted with config/site-check.pub.pem,
// so the public run shows nothing private. Never used on the real site.
//
//   PAGES="#/,#/downloader"  SITE=https://<test>.here.now  GMAIL_USER  GMAIL_APP_PASSWORD
//   Optional STEPS: a JS file run as `export default async (page, shot) => {}` for clicks.
import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const req = createRequire("/tmp/pw/");
const { chromium } = req("playwright");
const { ImapFlow } = req("imapflow");

const SITE = process.env.SITE.replace(/\/$/, "");
const BOT = process.env.GMAIL_USER, PASS = process.env.GMAIL_APP_PASSWORD;
const OUT = "site-check-out";
mkdirSync(OUT, { recursive: true });
const log = [];
const note = (s) => { log.push(s); console.log(s.replace(/https?:\/\/\S+/g, "<link>")); };

async function magicLink(since) {
  const imap = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: BOT, pass: PASS }, logger: false });
  await imap.connect();
  let seen = 0;
  try {
    const end = Date.now() + 120_000;
    const slug = new URL(SITE).hostname.split(".")[0];
    while (Date.now() < end) {
      for (const box of ["INBOX", "[Gmail]/All Mail", "[Gmail]/Spam"]) {
        let lock;
        try { lock = await imap.getMailboxLock(box); } catch { continue; }
        try {
          const ids = await imap.search({ since: new Date(since - 24 * 3600_000) }, { uid: true });
          for (const uid of (ids || []).slice(-15).reverse()) {
            const m = await imap.fetchOne(String(uid), { source: true, internalDate: true }, { uid: true });
            if (!m || m.internalDate < since - 60_000) continue;
            seen++;
            const text = m.source.toString("utf8").replace(/=\r?\n/g, "").replace(/=3D/gi, "=");
            if (!text.includes(slug) && !/here\.now/i.test(text)) continue;
            const links = [...text.matchAll(/https:\/\/(?:[a-z0-9-]+\.)?here\.now\/[^\s"'<>)\]]+/gi)].map((x) => x[0].replace(/&amp;/g, "&")).filter((u) => !/unsubscribe|privacy|terms/i.test(u));
            const link = links.find((u) => /token|verify|access|auth|magic|login|code/i.test(u)) ?? links[0];
            if (link) { note(`found the email in ${box}; links: ${links.join(" | ")}`); return link; }
          }
        } finally { lock.release(); }
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  } finally { await imap.logout().catch(() => {}); }
  throw new Error(`No sign-in email arrived in 2 minutes (new emails seen: ${seen})`);
}

// Fake camera and mic (a test pattern and a beep), allowed without asking, for call checks.
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1, permissions: ["camera", "microphone"] });
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") errors.push(`console: ${m.text()}`); });
let n = 0;
const shot = async (name) => { const f = `${OUT}/${String(++n).padStart(2, "0")}-${name.replace(/[^a-z0-9]+/gi, "_").slice(0, 40)}.png`; await page.screenshot({ path: f }); note(`shot ${f}`); };
try {
  await page.goto(`${SITE}/`, { waitUntil: "domcontentloaded" });
  if (page.url().includes("here.now/access")) {
    const since = Date.now();
    await page.fill('input[name="email"]', BOT);
    await page.click('form button[type="submit"]');
    note("asked here.now for a sign-in link");
    const link = await magicLink(since);
    await page.goto(link, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    note(`after the link: ${page.url()}`);
    await shot("after-link");
    // Some links show a button to confirm.
    const btn = page.locator("button, a").filter({ hasText: /continue|open|view|verify|confirm|sign in/i }).first();
    if (await btn.count()) { await btn.click().catch(() => {}); await page.waitForTimeout(4000); note(`after the button: ${page.url()}`); }
    await page.goto(`${SITE}/`, { waitUntil: "domcontentloaded" });
    note(page.url().includes("here.now/access") ? "STILL on the sign-in page" : "signed in");
  }
  for (const p of (process.env.PAGES || "#/").split(",").map((s) => s.trim()).filter(Boolean)) {
    await page.goto(`${SITE}/${p}`, { waitUntil: "networkidle" }).catch(() => {});
    await page.waitForTimeout(2500);
    await shot(p);
  }
  if (process.env.STEPS) {
    const steps = (await import(pathToFileURL(process.env.STEPS).href)).default;
    await steps(page, shot, SITE);
  }
} catch (e) {
  note(`FAILED: ${e.message}`);
  await shot("failure").catch(() => {});
  process.exitCode = 1;
} finally {
  writeFileSync(`${OUT}/log.txt`, [...log, "", "Errors:", ...errors].join("\n"));
  console.log(`page errors: ${errors.length}`);
  await browser.close();
}
