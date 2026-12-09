import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/**
 * here.now integration:
 * - writes dist/.herenow/proxy.json from herenow/proxy.template.json. Its /ys/* and /sn/*
 *   routes forward to the RapidAPI YouTube APIs and adds the RAPIDAPI_KEY account
 *   variable, so the key never reaches the browser. If DUBDECK_API_HOST is set,
 *   the old DubDeck backend routes are added too;
 * - injects a Content-Security-Policy: the Site itself, YouTube thumbnails, and
 *   YouTube's video hosts (for saving files).
 */
function herenow(apiHost: string | null, isBuild: boolean, chatRef: string | null): Plugin {
  const yt = "https://*.googlevideo.com";
  const csp = [
    "default-src 'self'",
    // ffmpeg (WebAssembly) combines video and sound on the device.
    "script-src 'self' 'wasm-unsafe-eval' blob:",
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    `connect-src 'self' ${yt} https://*.savenow.to https://api.github.com https://*.supabase.co wss://*.supabase.co http://127.0.0.1:47231${isBuild ? "" : " ws: http://localhost:* http://127.0.0.1:*"}`,
    "img-src 'self' data: blob: https:",
    `media-src 'self' blob: ${yt} https://*.supabase.co`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return {
    name: "vortex-herenow",
    buildStart() {
      // Serve the ffmpeg core from the site itself (not committed: it's copied from node_modules).
      const from = path.resolve(__dirname, "node_modules/@ffmpeg/core/dist/esm");
      const to = path.resolve(__dirname, "public/ffmpeg");
      fs.mkdirSync(to, { recursive: true });
      for (const f of ["ffmpeg-core.js", "ffmpeg-core.wasm"]) fs.copyFileSync(path.join(from, f), path.join(to, f));
    },
    transformIndexHtml(html) {
      return html.replace("__CSP__", csp);
    },
    closeBundle() {
      if (!isBuild) return;
      const manifest = JSON.parse(fs.readFileSync(path.resolve(__dirname, "herenow/proxy.template.json"), "utf8"));
      if (apiHost) {
        const headers = { "X-DubDeck-Key": "${DUBDECK_BACKEND_KEY}" };
        manifest.proxies["/api/*"] = { upstream: `https://${apiHost}/api`, headers, rateLimit: "1000/hour/ip" };
        manifest.proxies["/events"] = { upstream: `https://${apiHost}/api/events`, method: "GET", headers, rateLimit: "600/hour/ip" };
      }
      // Chat: here.now adds the visitor's verified email and the shared secret.
      if (chatRef) {
        manifest.proxies["/chat-login"] = {
          upstream: `https://${chatRef}.supabase.co/functions/v1/vortex-login`,
          method: "POST",
          headers: { "X-Vortex-Email": "${HERENOW_VISITOR_EMAIL}", "X-Vortex-Secret": "${VORTEX_CHAT_SECRET}" },
          rateLimit: "120/hour/ip",
        };
      }
      const out = path.resolve(__dirname, "dist/.herenow/proxy.json");
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(manifest, null, 2) + "\n");
    },
  };
}

export default defineConfig(({ command, mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), ["DUBDECK_", "RAPIDAPI_"]), ...process.env };
  const isBuild = command === "build";
  // Accept a pasted address too ("https://host/" → "host").
  const apiHost = (env.DUBDECK_API_HOST || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || null;
  if (apiHost && !HOST_RE.test(apiHost)) {
    throw new Error(`DUBDECK_API_HOST must be a bare hostname like api.example.com, got "${apiHost}"`);
  }
  // Chat's Supabase project (the SUPABASE_PROJECT_REF secret). Without it, Chat shows "Coming soon".
  const chatRef = (env.SUPABASE_PROJECT_REF || "").trim().toLowerCase() || null;
  if (chatRef && !/^[a-z0-9]{20}$/.test(chatRef)) {
    throw new Error("SUPABASE_PROJECT_REF must be the 20-letter project id from the Supabase address");
  }
  // In dev, Vite plays the role of the here.now proxy: it adds the key server-side.
  // Set RAPIDAPI_KEY in web/.env.local (never commit it) to try real lookups locally.
  const ytProxy = {
    ...Object.fromEntries(([["/yi", "i.ytimg.com"], ["/yg", "yt3.ggpht.com"], ["/yu", "yt3.googleusercontent.com"], ["/gg", "www.google.com"]] as const)
      .map(([r, host]) => [r, { target: `https://${host}`, changeOrigin: true, rewrite: (p: string) => p.replace(new RegExp(`^${r}`), "") }])),
    "/gv": { target: "https://redirector.googlevideo.com", changeOrigin: true, rewrite: (p: string) => p.replace(/^\/gv/, "") },
    ...Object.fromEntries(([["/ys", "youtube138.p.rapidapi.com"], ["/sn", "youtube-info-download-api.p.rapidapi.com"]] as const).map(([r, host]) => [r, {
      target: `https://${host}`, changeOrigin: true,
      headers: { "X-RapidAPI-Key": env.RAPIDAPI_KEY || "", "X-RapidAPI-Host": host },
      rewrite: (p: string) => p.replace(new RegExp(`^${r}`), ""),
    }])),
  };

  return {
    plugins: [react(), herenow(apiHost, isBuild, chatRef)],
    // The repository the admin editor saves to (set automatically in GitHub Actions).
    define: {
      __VORTEX_REPO__: JSON.stringify(env.GITHUB_REPOSITORY || "Valcon1910/DubDeck"),
      __VORTEX_CHAT__: JSON.stringify(isBuild ? !!chatRef : env.VORTEX_CHAT === "1"),
      __VORTEX_BRANCH__: JSON.stringify(env.VORTEX_BRANCH || "main"),
      // People with Admin (Editor) rights besides the owners (config/roles.json).
      __VORTEX_ADMINS__: JSON.stringify((() => {
        try { return (JSON.parse(fs.readFileSync(path.resolve(__dirname, "../config/roles.json"), "utf8")).admins ?? []).map((e: string) => e.toLowerCase()); } catch { return []; }
      })()),
      // Addresses of both sites, for the "Test site" / "Published site" buttons.
      __VORTEX_SITES__: JSON.stringify(Object.fromEntries((["real", "test"] as const).map((k) => {
        const f = path.resolve(__dirname, `../config/${k === "real" ? "site" : "site-test"}.json`);
        try { return [k, `https://${JSON.parse(fs.readFileSync(f, "utf8")).slug}.here.now/`]; } catch { return [k, ""]; }
      }))),
    },
    optimizeDeps: { exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util"] },
    worker: { format: "es" },
    build: { outDir: "dist", emptyOutDir: true, sourcemap: false, target: "es2022" },
    server: { port: 5173, proxy: ytProxy },
    preview: { port: 4173, proxy: ytProxy },
  };
});
