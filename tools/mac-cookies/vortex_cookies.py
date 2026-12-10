#!/usr/bin/env python3
"""Vortex cookie helper for the owner's Mac.

Listens on 127.0.0.1 only. The Vortex site (Admin → Maintenance) sees it and
shows "Make new YouTube cookies". When pressed it:
  1. copies the YouTube/Google cookies out of the signed-in Vortex browser profile
     (yt-dlp --cookies-from-browser), keeping only youtube.com / google.com lines;
  2. replaces cookies.txt on the Render downloader (Render API, secret file);
  3. starts a Render redeploy so the server picks them up.
Settings live in ~/.vortex-cookies/config.json (written by install.sh, mode 600).
"""
import json, os, subprocess, sys, tempfile, threading, time, urllib.error, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HOME = Path.home() / ".vortex-cookies"
CFG = json.loads((HOME / "config.json").read_text())
PORT = 47231
ORIGINS = {"https://wistful-serenity-xe7v.here.now", "https://flint-rivulet-2tep.here.now", "http://localhost:5173"}
KEEP = (".youtube.com", "youtube.com", ".google.com", "google.com", "accounts.google.com")
state = {"status": "idle", "step": "", "at": None, "error": None}
lock = threading.Lock()


def set_state(**kw):
    state.update(kw)


def render(method, path, body=None):
    req = urllib.request.Request(
        f"https://api.render.com/v1{path}", method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": f"Bearer {CFG['render_api_key']}", "Accept": "application/json",
                 "Content-Type": "application/json",
                 "User-Agent": "vortex-cookies/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", "replace")[:200]
        raise RuntimeError(f"Render said HTTP {e.code} on {method} {path.split('/')[-1]}: {detail}") from None


def refresh():
    try:
        set_state(status="working", step="Reading cookies from the Vortex browser profile", error=None)
        with tempfile.TemporaryDirectory() as d:
            raw = Path(d) / "all.txt"
            # Read the cookies straight from the browser's files, without
            # opening YouTube: any visit makes YouTube replace the sign-in cookies.
            name, _, profile = CFG["browser"].partition(":")
            p = subprocess.run(
                [str(HOME / "venv/bin/python"), "-c",
                 "import sys; from yt_dlp.cookies import extract_cookies_from_browser as x;"
                 "x(sys.argv[1], sys.argv[2] or None).save(sys.argv[3], ignore_discard=True, ignore_expires=True)",
                 name, profile, str(raw)],
                capture_output=True, text=True, timeout=180)
            if not raw.exists():
                raise RuntimeError("Couldn't read the browser: " + (p.stderr.strip()[-300:] or "no output"))
            lines = ["# Netscape HTTP Cookie File"]
            for ln in raw.read_text().splitlines():
                host = ln.split("\t", 1)[0].removeprefix("#HttpOnly_")
                if "\t" in ln and host.endswith(KEEP):
                    lines.append(ln)
            if not any("youtube.com" in l and ("SID" in l or "LOGIN_INFO" in l) for l in lines):
                raise RuntimeError("The browser profile isn't signed in to YouTube. Sign in there, then try again.")
            text = "\n".join(lines) + "\n"
        set_state(step="Uploading cookies to the downloader")
        render("PUT", f"/services/{CFG['render_service_id']}/secret-files/cookies.txt", {"content": text})
        set_state(step="Restarting the downloader (about 8 minutes)")
        render("POST", f"/services/{CFG['render_service_id']}/deploys", {"clearCache": "do_not_clear"})
        set_state(status="done", step="New cookies sent. The downloader restarts in about 8 minutes.", at=time.time())
    except Exception as e:  # report, keep running
        set_state(status="failed", step="", error=str(e)[:400])


class H(BaseHTTPRequestHandler):
    def _head(self, code=200):
        origin = self.headers.get("Origin", "")
        self.send_response(code if origin in ORIGINS else 403)
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Type", "application/json")
        self.end_headers()
        return origin in ORIGINS

    def do_OPTIONS(self):
        self._head(204)

    def do_GET(self):
        if self._head():
            self.wfile.write(json.dumps({"ok": True, **state}).encode())

    def do_POST(self):
        if not self._head():
            return
        if self.path == "/refresh" and lock.acquire(blocking=False):
            def run():
                try: refresh()
                finally: lock.release()
            threading.Thread(target=run, daemon=True).start()
        self.wfile.write(json.dumps({"ok": True, **state}).encode())

    def log_message(self, *a):
        pass


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
