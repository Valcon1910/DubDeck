"""One queue for everything that needs a lot of memory (yt-dlp, ffmpeg, the
headless browser, searches), so the 512 MB Render server never runs out.

`async with ram.need(MB):` waits its turn (first come, first served) until the
server has room for MB more, counting what's already been promised to the jobs
running now (their memory grows after they start).
"""
from __future__ import annotations

import asyncio
import collections
import contextlib
import os
from pathlib import Path
from typing import AsyncIterator, Callable

# Rough peak use of each kind of work (MB).
DOWNLOAD = 300   # yt-dlp (+ the ffmpeg it merges with, + node for the PO token)
CONVERT = 180    # ffmpeg re-encoding
SEARCH = 100     # yt-dlp search
BROWSER = 260    # headless Chromium (cookie refresh)

HEADROOM = 0.9   # use at most 90% of the limit


def _read_int(*paths: str) -> int | None:
    for p in paths:
        try:
            raw = Path(p).read_text().strip()
        except OSError:
            continue
        if raw.isdigit():
            return int(raw)
    return None


def limit_mb() -> float:
    env = os.environ.get("DUBDECK_RAM_MB")
    if env and env.isdigit():
        return float(env)
    v = _read_int("/sys/fs/cgroup/memory.max", "/sys/fs/cgroup/memory/memory.limit_in_bytes")
    if v and v < 1 << 50:
        return v / 1e6
    return 512.0


def used_mb() -> float:
    v = _read_int("/sys/fs/cgroup/memory.current", "/sys/fs/cgroup/memory/memory.usage_in_bytes")
    if v:
        return v / 1e6
    return 0.0


_cond = asyncio.Condition()
_queue: collections.deque[object] = collections.deque()
_promised = 0.0   # MB promised to work that's running now
_base = 0.0       # memory in use when nothing heavy was running


def waiting() -> int:
    return len(_queue)


def _fits(mb: float) -> bool:
    budget = limit_mb() * HEADROOM
    if _promised == 0:
        return True   # nothing heavy running: always allowed (it's the only one)
    return max(used_mb(), _base + _promised) + mb <= budget


@contextlib.asynccontextmanager
async def need(mb: float, on_wait: Callable[[], None] | None = None) -> AsyncIterator[None]:
    global _promised, _base
    me = object()
    async with _cond:
        _queue.append(me)
        try:
            told = False
            while _queue[0] is not me or not _fits(mb):
                if on_wait and not told:
                    on_wait()
                    told = True
                try:
                    await asyncio.wait_for(_cond.wait(), timeout=2)   # memory also frees on its own
                except asyncio.TimeoutError:
                    pass
        finally:
            _queue.remove(me)
            _cond.notify_all()
        if _promised == 0:
            _base = used_mb()
        _promised += mb
    try:
        yield
    finally:
        async with _cond:
            _promised = max(0.0, _promised - mb)
            _cond.notify_all()
