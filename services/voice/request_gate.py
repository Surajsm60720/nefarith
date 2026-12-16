"""Who may ask the voice server for anything (serve.py).

The server listens on 127.0.0.1 only, but any process on the Mac and any web
page open in a browser could still reach it. Before a request is read:

- Host must be exactly 127.0.0.1:<port> or localhost:<port>: a page on another
  domain that resolves to 127.0.0.1 (DNS rebinding) still sends its own name.
- Browsers are refused outright: they send Origin or Sec-Fetch-Site, and the
  hub, the Mac app and the repo's scripts send neither.
- With NEF_VOICE_TOKEN set (the Mac app makes one per launch and gives it to
  the hub too), every request but /health and /v1/models must carry it in
  X-Nef-Voice-Token, compared in constant time. Unset, as when the server is
  started by hand, nothing more is asked.
- A POST says what it sends: JSON for speech, a WAV for transcription.
"""

from __future__ import annotations

import hmac
from typing import Mapping, Optional, Tuple

TOKEN_HEADER = "x-nef-voice-token"
# Read-only model status: what the Mac app and the hub poll to see the server is up.
OPEN_PATHS = frozenset({"/health", "/v1/models"})
WAV_TYPES = frozenset({"audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"})
WAV_PATHS = frozenset({"/v1/audio/transcribe"})


def _header(headers: Mapping[str, str], name: str) -> Optional[str]:
    value = headers.get(name)
    if value is None:
        # http.server's headers are case-insensitive; a plain dict in tests may not be.
        for key, item in headers.items():
            if key.lower() == name:
                return item
    return value


def refusal(method: str, path: str, headers: Mapping[str, str], port: int, token: str) -> Optional[Tuple[int, str]]:
    """(status, message) when the request is refused, else None."""
    host = (_header(headers, "host") or "").strip().lower()
    if host not in (f"127.0.0.1:{port}", f"localhost:{port}"):
        return 403, "This server only answers on this machine."
    if _header(headers, "origin") is not None or _header(headers, "sec-fetch-site") is not None:
        return 403, "Web pages can't use the voice server."
    if method == "GET" and path in OPEN_PATHS:
        return None
    if token:
        shown = (_header(headers, TOKEN_HEADER) or "").strip()
        if not shown or not hmac.compare_digest(shown.encode("utf-8"), token.encode("utf-8")):
            return 401, "Missing or wrong voice token."
    if method == "POST":
        kind = (_header(headers, "content-type") or "").split(";", 1)[0].strip().lower()
        wanted = WAV_TYPES if path in WAV_PATHS else frozenset({"application/json"})
        if kind not in wanted:
            return 415, "Send audio/wav." if path in WAV_PATHS else "Send application/json."
    return None
