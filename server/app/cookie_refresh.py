"""Refreshes the Vortex bot's YouTube cookies with a headless Chromium.

Used only when a download hit YouTube's "are you a bot" check even with the
cookies. A signed-in Google session hands out new cookies when the browser
visits YouTube, so this loads the current cookies into a throwaway Chromium,
opens youtube.com, and saves whatever Google sent back. It's the bot's own
signed-in account doing a normal page visit; it can't sign in by itself, so a
session Google has already ended stays ended (refresh them from the Mac then).

Memory: Render's free instance has 512 MB, so this runs alone. While it runs no
new yt-dlp starts (the gate below), it waits for running ones to finish, and
Chromium runs with one renderer, no images, no GPU and a small JS heap. It's
closed (and its profile deleted) as soon as the cookies are saved.
"""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import socket
import tempfile
import time
import urllib.request
from pathlib import Path
from typing import Any

from . import ram
from .ytdlp import expendable

log = logging.getLogger("dubdeck.cookies")

KEEP = ("youtube.com", "google.com")
gate = asyncio.Lock()          # one refresh at a time
# What the last refresh did (no cookie values: safe to show).
status: dict[str, Any] = {"result": "never ran", "at": None}


def _note(result: str) -> None:
    status.update(result=result, at=time.time())
_last_ok = 0.0


def _read(path: Path) -> list[dict[str, Any]]:
    out = []
    for line in path.read_text(errors="replace").splitlines():
        http_only = line.startswith("#HttpOnly_")
        if http_only:
            line = line[len("#HttpOnly_"):]
        parts = line.split("\t")
        if line.startswith("#") or len(parts) != 7:
            continue
        domain, _, cpath, secure, expires, name, value = parts
        if not domain.lstrip(".").endswith(KEEP):
            continue
        c: dict[str, Any] = {"name": name, "value": value, "domain": domain, "path": cpath,
                             "secure": secure.upper() == "TRUE", "httpOnly": http_only}
        if expires.isdigit() and int(expires) > 0:
            c["expires"] = int(expires)
        out.append(c)
    return out


def _write(path: Path, cookies: list[dict[str, Any]]) -> None:
    lines = ["# Netscape HTTP Cookie File"]
    for c in cookies:
        domain = c["domain"]
        if not domain.lstrip(".").endswith(KEEP):
            continue
        exp = int(c.get("expires") or 0)
        lines.append("\t".join([("#HttpOnly_" if c.get("httpOnly") else "") + domain,
                                "TRUE" if domain.startswith(".") else "FALSE", c.get("path") or "/",
                                "TRUE" if c.get("secure") else "FALSE", str(max(exp, 0)),
                                c["name"], c["value"]]))
    tmp = path.with_suffix(".new")
    tmp.write_text("\n".join(lines) + "\n")
    tmp.chmod(0o600)
    tmp.replace(path)


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _page_ws(port: int) -> str | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=2) as r:
            for t in json.load(r):
                if t.get("type") == "page" and t.get("webSocketDebuggerUrl"):
                    return t["webSocketDebuggerUrl"]
    except OSError:
        return None
    return None


async def refresh(cookie_file: Path, proxy: str | None) -> bool:
    """True when fresh cookies were saved to cookie_file."""
    global _last_ok
    chromium = shutil.which("chromium") or shutil.which("chromium-browser")
    if not chromium or not cookie_file.is_file():
        _note("no browser installed" if not chromium else "no cookies file")
        return False
    if time.time() - _last_ok < 120:
        return True
    # Waits until the server has room for the browser (downloads queue behind it).
    async with gate, ram.need(ram.BROWSER):
        # Several downloads can fail at once: one refresh serves them all.
        if time.time() - _last_ok < 120:
            return True
        cookies = _read(cookie_file)
        if not cookies:
            _note("cookies file has no YouTube cookies")
            return False
        import websockets  # comes with uvicorn[standard]

        port = _free_port()
        profile = tempfile.mkdtemp(prefix="dubdeck-chromium-")
        args = [chromium, "--headless=new", f"--remote-debugging-port={port}",
                f"--user-data-dir={profile}", "--no-sandbox", "--disable-gpu",
                "--disable-dev-shm-usage", "--no-first-run", "--no-default-browser-check",
                "--disable-extensions", "--disable-background-networking", "--disable-sync",
                "--disable-component-update", "--disable-features=Translate,MediaRouter,OptimizationHints",
                "--mute-audio", "--blink-settings=imagesEnabled=false",
                "--renderer-process-limit=1", "--js-flags=--max-old-space-size=96",
                "--window-size=800,600", "about:blank"]
        if proxy:
            args.insert(-1, f"--proxy-server={proxy}")
        proc = await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.DEVNULL,
                                                    stderr=asyncio.subprocess.DEVNULL,
                                                    preexec_fn=expendable)
        try:
            ws_url = None
            for _ in range(40):
                ws_url = await asyncio.to_thread(_page_ws, port)
                if ws_url:
                    break
                await asyncio.sleep(0.5)
            if not ws_url:
                log.warning("cookie refresh: chromium didn't start")
                _note("browser didn't start")
                return False
            async with websockets.connect(ws_url, max_size=None) as ws:
                n = 0

                async def cdp(method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
                    nonlocal n
                    n += 1
                    await ws.send(json.dumps({"id": n, "method": method, "params": params or {}}))
                    while True:
                        msg = json.loads(await asyncio.wait_for(ws.recv(), 30))
                        if msg.get("id") == n:
                            return msg.get("result") or {}

                await cdp("Network.enable")
                await cdp("Network.setCookies", {"cookies": cookies})
                await cdp("Page.navigate", {"url": "https://www.youtube.com/"})
                await asyncio.sleep(12)  # long enough for Google to rotate the session
                got = (await cdp("Network.getAllCookies")).get("cookies") or []
            if not any(c.get("name") in ("SID", "__Secure-3PSID", "LOGIN_INFO") for c in got):
                log.warning("cookie refresh: no signed-in cookies came back")
                _note(f"YouTube signed the bot out ({len(got)} cookies came back, none signed in): make new cookies on the Mac")
                return False
            _write(cookie_file, got)
            _last_ok = time.time()
            log.info("cookie refresh: saved %d cookies", len(got))
            _note(f"saved {len(got)} fresh cookies")
            return True
        except Exception as exc:  # never break a download over this
            log.warning("cookie refresh failed: %s", exc)
            _note(f"failed: {type(exc).__name__}")
            return False
        finally:
            if proc.returncode is None:
                proc.kill()
            await proc.wait()
            shutil.rmtree(profile, ignore_errors=True)
