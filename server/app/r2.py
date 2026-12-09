"""Optional Cloudflare R2 copy of finished downloads, for links that last 7 days.

Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET. Files
bigger than R2_MAX_FILE_GB (default 2) or that would push the bucket past
R2_MAX_TOTAL_GB (default 9, under the free 10 GB) are not kept there; their
link then only works while this server is awake. The bucket deletes files
after 7 days on its own (a lifecycle rule set at startup).
"""
from __future__ import annotations

import logging
import os
import re
import threading
import time
from pathlib import Path
from typing import Any
from urllib.parse import quote

log = logging.getLogger(__name__)
WEEK = 7 * 24 * 3600


class R2:
    def __init__(self) -> None:
        # The 32-character account ID, even if a link or extra text was pasted.
        raw = os.environ.get("R2_ACCOUNT_ID", "").strip().lower()
        found = re.search(r"[0-9a-f]{32}", raw)
        self.account = found.group(0) if found else raw
        # EU-only buckets live at <id>.eu.r2.cloudflarestorage.com.
        self.host = f"{self.account}.eu.r2.cloudflarestorage.com" if ".eu." in raw or os.environ.get("R2_JURISDICTION", "").lower() == "eu" else f"{self.account}.r2.cloudflarestorage.com"
        self.id_ok = bool(found)
        self.key = os.environ.get("R2_ACCESS_KEY_ID", "").strip()
        self.secret = os.environ.get("R2_SECRET_ACCESS_KEY", "").strip()
        self.bucket = os.environ.get("R2_BUCKET", "").strip()
        self.max_file = float(os.environ.get("R2_MAX_FILE_GB", "2")) * 1e9
        self.max_total = float(os.environ.get("R2_MAX_TOTAL_GB", "9")) * 1e9
        self.on = all((self.account, self.key, self.secret, self.bucket))
        self._client: Any = None
        self._lock = threading.Lock()
        self._used: tuple[float, int] = (0.0, 0)
        self._reserved = 0

    def client(self) -> Any:
        if self._client is None:
            import boto3
            from botocore.config import Config as BotoConfig
            self._client = boto3.client(
                "s3", endpoint_url=f"https://{self.host}",
                aws_access_key_id=self.key, aws_secret_access_key=self.secret, region_name="auto",
                config=BotoConfig(signature_version="s3v4", retries={"max_attempts": 3}))
        return self._client

    def setup(self) -> None:
        """Files delete themselves after 7 days."""
        if not self.on:
            return
        try:
            self.client().put_bucket_lifecycle_configuration(Bucket=self.bucket, LifecycleConfiguration={"Rules": [
                {"ID": "vortex-7-days", "Status": "Enabled", "Filter": {"Prefix": ""}, "Expiration": {"Days": 7}}]})
        except Exception:  # noqa: BLE001 - the rule can also be set in Cloudflare's dashboard
            log.warning("couldn't set the R2 lifecycle rule", exc_info=True)

    def used(self) -> int:
        at, n = self._used
        if time.time() - at < 60:
            return n
        total, token = 0, None
        while True:
            kw: dict[str, Any] = {"Bucket": self.bucket, "MaxKeys": 1000}
            if token:
                kw["ContinuationToken"] = token
            page = self.client().list_objects_v2(**kw)
            total += sum(o["Size"] for o in page.get("Contents", []))
            if not page.get("IsTruncated"):
                break
            token = page.get("NextContinuationToken")
        self._used = (time.time(), total)
        return total

    def fits(self, size: int) -> bool:
        if not self.on or size > self.max_file:
            return False
        with self._lock:
            ok = self.used() + self._reserved + size <= self.max_total
            if ok:
                self._reserved += size
            return ok

    def put(self, path: Path, key: str, filename: str, content_type: str, size: int) -> dict[str, Any]:
        """Uploads (after fits()) and returns a link that lasts 7 days."""
        try:
            self.client().upload_file(str(path), self.bucket, key, ExtraArgs={"ContentType": content_type})
        finally:
            with self._lock:
                self._reserved -= size
                self._used = (0.0, 0)
        disp = f"attachment; filename*=UTF-8''{quote(filename)}"
        url = self.client().generate_presigned_url(
            "get_object", Params={"Bucket": self.bucket, "Key": key, "ResponseContentDisposition": disp},
            ExpiresIn=WEEK - 60)
        return {"url": url, "expiresAt": int(time.time()) + WEEK - 60}


def r2_reason(exc: Exception) -> str:
    """A short, secret-free reason (an error code), safe to show."""
    code = ""
    resp = getattr(exc, "response", None)
    if isinstance(resp, dict):
        code = str(resp.get("Error", {}).get("Code", ""))
    return f"{type(exc).__name__}{': ' + code if code else ''}"[:80]


def r2_hint(r2: "R2") -> str:
    return "" if r2.id_ok else "R2_ACCOUNT_ID isn't a 32-character account ID"
