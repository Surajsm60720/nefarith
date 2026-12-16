"""request_gate.py: who may ask the voice server for anything."""

from __future__ import annotations

import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tempfile  # noqa: E402

from request_gate import is_loopback_url, publish_token, refusal, withdraw_token  # noqa: E402

PORT = 8792
TOKEN = "t0ken-for-this-launch"


def ask(method="POST", path="/v1/audio/stream", token=TOKEN, **headers):
    base = {"Host": f"127.0.0.1:{PORT}", "Content-Type": "application/json"}
    base.update({key.replace("_", "-"): value for key, value in headers.items()})
    return refusal(method, path, base, PORT, token)


class RequestGateTest(unittest.TestCase):
    def test_wants_the_token_when_set(self):
        self.assertEqual(ask()[0], 401)
        self.assertIsNone(ask(**{"X_Nef_Voice_Token": TOKEN}))
        for wrong in ("", "nope", TOKEN[:-1], TOKEN + "x"):
            self.assertEqual(ask(**{"X_Nef_Voice_Token": wrong})[0], 401, wrong)

    def test_without_a_token_set_callers_without_one_still_work(self):
        self.assertIsNone(ask(token=""))
        self.assertIsNone(ask(token="", **{"X_Nef_Voice_Token": "anything"}))

    def test_health_stays_open(self):
        self.assertIsNone(ask("GET", "/health", Content_Type=""))
        self.assertIsNone(ask("GET", "/v1/models"))
        self.assertEqual(ask("GET", "/elsewhere")[0], 401)

    def test_only_this_machine_by_name(self):
        for host in ("localhost:8792", "127.0.0.1:8792", "LOCALHOST:8792"):
            self.assertIsNone(ask(token="", Host=host), host)
        for host in ("", "evil.example:8792", "127.0.0.1", "127.0.0.1:8787", "localhost.evil:8792", "[::1]:8792"):
            self.assertEqual(ask(token="", Host=host)[0], 403, host)
            self.assertEqual(ask("GET", "/health", token="", Host=host)[0], 403, host)

    def test_browsers_are_refused(self):
        self.assertEqual(ask(token="", Origin="http://127.0.0.1:8787")[0], 403)
        self.assertEqual(ask(token="", Origin="null")[0], 403)
        self.assertEqual(ask(token="", Sec_Fetch_Site="same-site")[0], 403)
        self.assertEqual(ask("GET", "/health", token="", Sec_Fetch_Site="cross-site")[0], 403)

    def test_posts_say_what_they_send(self):
        token = {"X_Nef_Voice_Token": TOKEN}
        self.assertIsNone(ask(Content_Type="application/json; charset=utf-8", **token))
        self.assertEqual(ask(Content_Type="text/plain", **token)[0], 415)
        self.assertEqual(ask(Content_Type="", **token)[0], 415)
        self.assertIsNone(ask(path="/v1/audio/transcribe", Content_Type="audio/wav", **token))
        self.assertEqual(ask(path="/v1/audio/transcribe", Content_Type="application/json", **token)[0], 415)
        self.assertEqual(ask(path="/v1/audio/speech", Content_Type="application/x-www-form-urlencoded", **token)[0], 415)



class TokenFileTest(unittest.TestCase):
    def test_published_private_and_withdrawn_only_if_still_ours(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "data" / "voice-token"
            publish_token(path, TOKEN)
            self.assertEqual(path.read_text().strip(), TOKEN)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(path.parent.stat().st_mode & 0o777, 0o700)
            # A newer server's token stays when an older one exits.
            publish_token(path, "newer")
            withdraw_token(path, TOKEN)
            self.assertTrue(path.exists())
            withdraw_token(path, "newer")
            self.assertFalse(path.exists())

    def test_a_server_without_a_token_clears_a_stale_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "voice-token"
            path.write_text("old\n")
            publish_token(path, "")
            self.assertFalse(path.exists())

    def test_loopback_only(self):
        for url in ("http://127.0.0.1:8787", "http://localhost:8787/", "http://[::1]:8787"):
            self.assertTrue(is_loopback_url(url), url)
        for url in ("http://192.168.1.5:8787", "https://studio.tail1234.ts.net", "http://127.0.0.1.evil.example", "not a url"):
            self.assertFalse(is_loopback_url(url), url)

if __name__ == "__main__":
    unittest.main()
