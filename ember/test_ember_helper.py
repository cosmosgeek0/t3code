"""Tests for the Ember helper. ChatGPT and every auth.json here are fakes in a temp folder.

Run with: python3 -m unittest discover -s ember
"""
import http.client
import json
import os
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import ember_helper

KEY = "test-secret-0123456789"
ORIGIN = "t3code://app"
REFRESH_TOKEN = "refresh-token-codex-owns"
# One ADTS frame as ChatGPT sends it: AAC LC, 24 kHz, mono, a 7-byte header and a byte of audio.
AAC = bytes([0xFF, 0xF1, 0x58, 0x40, 0x01, 0x1F, 0xFC, 0x21])


def login(token, account="account-1"):
    """An auth.json as `codex login` leaves it after a ChatGPT sign-in."""
    return json.dumps(
        {
            "auth_mode": "chatgpt",
            "OPENAI_API_KEY": None,
            "tokens": {
                "id_token": "id-token",
                "access_token": token,
                "refresh_token": REFRESH_TOKEN,
                "account_id": account,
            },
            "last_refresh": "2026-12-30T00:00:00Z",
        }
    )


class FakeChatGpt(BaseHTTPRequestHandler):
    """Stands in for ChatGPT: speaks for the sign-ins it accepts and refuses every other one."""

    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def do_POST(self):
        fake = self.server
        body = self.rfile.read(int(self.headers.get("Content-Length", "0")))
        token = self.headers.get("Authorization", "").replace("Bearer ", "", 1)
        fake.calls.append({"path": self.path, "token": token, "headers": dict(self.headers), "body": body})
        if fake.before_answer:
            fake.before_answer.pop(0)()
        status = fake.statuses.pop(0) if fake.statuses else (200 if token in fake.accepted else 401)
        if status == 302:
            self.send_response(302)
            self.send_header("Location", f"http://127.0.0.1:{fake.server_port}/elsewhere")
            self.end_headers()
            return
        self.send_response(status)
        self.send_header("Connection", "close")
        if status != 200:
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", "18")
            self.end_headers()
            self.wfile.write(b"private diagnostic")
            return
        self.send_header("Content-Type", "audio/aac")
        cut = fake.cuts.pop(0) if fake.cuts else None
        if cut == "length":
            # Names two frames and sends one.
            self.send_header("Content-Length", str(2 * len(AAC)))
            self.end_headers()
            self.wfile.write(AAC)
            return
        self.send_header("Transfer-Encoding", "chunked")
        self.end_headers()
        self.wfile.write(b"%x\r\n%s\r\n" % (len(AAC), AAC))
        # Speech cut short ends without the chunk that closes a whole answer.
        if cut != "chunks":
            self.wfile.write(b"0\r\n\r\n")


class EmberTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = os.path.realpath(folder.name)
        self.fake = ThreadingHTTPServer(("127.0.0.1", 0), FakeChatGpt)
        self.fake.calls, self.fake.accepted, self.fake.statuses, self.fake.before_answer = [], set(), [], []
        self.fake.cuts = []
        self._serve(self.fake)
        self.real_url = ember_helper.SPEECH_URL
        ember_helper.SPEECH_URL = f"http://127.0.0.1:{self.fake.server_port}/backend-api/read-aloud/synthesize"
        self.addCleanup(setattr, ember_helper, "SPEECH_URL", self.real_url)
        self.environment = {}
        self.server = ember_helper.create_server(0, KEY, ORIGIN, self.environment, self.home)
        self._serve(self.server)

    def _serve(self, server):
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)

    def write(self, relative, contents):
        path = os.path.join(self.home, relative)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(contents)
        return path

    def state(self, path):
        with open(path, encoding="utf-8") as handle:
            return os.stat(path).st_mtime_ns, handle.read()

    def call(self, path, body=None, method=None, key=KEY, origin=ORIGIN, headers=None):
        sent = dict(headers or {})
        if origin:
            sent["Origin"] = origin
        if key:
            sent["Authorization"] = "Bearer " + key
        data = None if body is None else json.dumps(body).encode("utf-8")
        if data is not None:
            sent["Content-Type"] = "application/json"
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.server.server_port}{path}", data=data, headers=sent, method=method
        )
        try:
            with urllib.request.urlopen(request, timeout=10) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as error:
            with error:
                return error.code, dict(error.headers), error.read()

    def speak(self, **body):
        status, headers, audio = self.call("/speak", {"text": "Read this sample.", **body})
        return status, headers.get("X-Ember-Account"), audio

    def sent(self):
        return [call["token"] for call in self.fake.calls]

    def test_speaks_with_the_codex_sign_in_and_sends_only_the_text(self):
        self.write(".codex/auth.json", login("native-token", "native-account"))
        self.fake.accepted = {"native-token"}
        status, _, body = self.call("/accounts", {})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"accounts": [{"id": "codex", "name": "Codex", "signedIn": True}]})
        self.assertEqual(self.fake.calls, [])
        status, headers, audio = self.call("/speak", {"text": "Read this sample.", "voice": "reader"})
        self.assertEqual((status, audio), (200, AAC))
        self.assertEqual(headers["Content-Type"], "audio/aac")
        self.assertEqual(headers["X-Ember-Account"], "Codex")
        self.assertEqual(headers["Access-Control-Allow-Origin"], ORIGIN)
        self.assertIn("X-Ember-Account", headers["Access-Control-Expose-Headers"])
        (call,) = self.fake.calls
        self.assertEqual(call["path"], "/backend-api/read-aloud/synthesize")
        self.assertEqual(call["headers"]["Authorization"], "Bearer native-token")
        self.assertEqual(call["headers"]["Chatgpt-Account-Id"], "native-account")
        # ChatGPT speaks in the account's own voice, so nothing but the text is sent.
        self.assertEqual(json.loads(call["body"]), {"text": "Read this sample."})
        # Text with nothing to say, or too much, never leaves this computer.
        for text in ("", "  \n", "x" * (ember_helper.MAX_TEXT + 1), 7):
            status, _, body = self.call("/speak", {"text": text})
            self.assertEqual((status, json.loads(body)["error"]), (400, "invalid"))
        self.assertEqual(len(self.fake.calls), 1)
        for upstream, reason in ((403, "unavailable"), (429, "rate-limit"), (500, "unavailable")):
            self.fake.statuses = [upstream]
            status, _, body = self.call("/speak", {"text": "Read this sample."})
            self.assertEqual((status, json.loads(body)["error"]), (502, reason))
            self.assertNotIn("private", body.decode())

    def test_leaves_speech_chatgpt_cut_short_without_the_mark_of_a_whole_answer(self):
        self.write(".codex/auth.json", login("native-token"))
        self.fake.accepted = {"native-token"}
        for cut in ("chunks", "length"):
            with self.subTest(cut=cut):
                self.fake.cuts = [cut]
                with self.assertRaises(http.client.IncompleteRead) as caught:
                    self.speak()
                # What arrived is passed on; a caller that reads to the end learns it was cut.
                self.assertEqual(caught.exception.partial, AAC)
        self.assertEqual(self.speak(), (200, "Codex", AAC))

    def test_treats_an_unusable_auth_json_as_signed_out_and_sends_nothing(self):
        for contents in (
            None,
            "{}",
            "not-json",
            json.dumps({"OPENAI_API_KEY": "api-key", "tokens": None}),
            json.dumps({"auth_mode": "apikey", "tokens": {"access_token": "old-token"}}),
            json.dumps({"tokens": {"access_token": "two words"}}),
        ):
            with self.subTest(contents=contents):
                path = os.path.join(self.home, ".codex", "auth.json")
                if contents is None:
                    if os.path.exists(path):
                        os.remove(path)
                else:
                    self.write(".codex/auth.json", contents)
                self.fake.accepted = {"old-token", "two words"}
                _, _, body = self.call("/accounts", {})
                self.assertEqual(json.loads(body)["accounts"], [{"id": "codex", "name": "Codex", "signedIn": False}])
                status, _, body = self.call("/speak", {"text": "Read this sample."})
                self.assertEqual((status, json.loads(body)["error"]), (409, "signed-out"))
                self.assertIn("Sign in to Codex", json.loads(body)["message"])
                self.assertEqual(self.fake.calls, [])

    def test_reads_each_codex_instance_own_sign_in_in_configured_order(self):
        self.environment["CODEX_HOME"] = os.path.join(self.home, "host-codex")
        for folder, token in (
            ("homes/personal", "personal-token"),
            ("homes/work-account", "work-token"),
            ("variable-home", "variable-token"),
            ("host-codex", "default-token"),
            # Never looked at: folders of instances that are off, private, or signed in elsewhere.
            (".codex", "unused-token"),
            ("shared", "unused-token"),
        ):
            self.write(f"{folder}/auth.json", login(token))
        instances = {
            "personal": {"driver": "codex", "displayName": "Personal", "config": {"homePath": f"{self.home}/homes/personal"}},
            # An account folder holds the sign-in; the config folder beside it is shared.
            "work": {
                "driver": "codex",
                "displayName": "Work",
                "config": {"homePath": "~/shared", "shadowHomePath": f"{self.home}/homes/work-account"},
            },
            "from_variable": {
                "driver": "codex",
                "environment": [{"name": "CODEX_HOME", "value": "~/variable-home", "sensitive": False}],
            },
            "vaulted": {
                "driver": "codex",
                "environment": [{"name": "CODEX_HOME", "value": "", "sensitive": True, "valueRedacted": True}],
            },
            # T3 holds this one's sign-in, so Codex has none to lend.
            "connected": {"driver": "codex", "config": {"setupMode": "managed"}},
            "off": {"driver": "codex", "displayName": "Off", "enabled": False},
            "off_in_config": {"driver": "codex", "config": {"enabled": False}},
            "private": {"driver": "codex", "displayName": "Private", "usageAccess": "denied"},
            "claude": {"driver": "claudeAgent"},
        }
        _, _, body = self.call("/accounts", {"instances": instances})
        self.assertEqual(
            json.loads(body)["accounts"],
            [
                {"id": "personal", "name": "Personal", "signedIn": True},
                {"id": "work", "name": "Work", "signedIn": True},
                {"id": "from_variable", "name": "from_variable", "signedIn": True},
                {"id": "vaulted", "name": "vaulted", "signedIn": False},
                {"id": "connected", "name": "connected", "signedIn": False},
                # The default instance is not saved, so it comes last.
                {"id": "codex", "name": "Codex", "signedIn": True},
            ],
        )
        self.fake.accepted = {"personal-token", "work-token", "variable-token", "default-token"}
        for account, token in (("from_variable", "variable-token"), ("codex", "default-token")):
            self.speak(instances=instances, account=account)
            self.assertEqual(self.sent()[-1], token)

    def instances(self):
        for name in ("work", "personal"):
            self.write(f"homes/{name}/auth.json", login(f"{name}-token"))
        return {
            "signed_out": {"driver": "codex", "displayName": "Signed out", "config": {"homePath": f"{self.home}/homes/none"}},
            "work": {"driver": "codex", "displayName": "Work", "config": {"homePath": f"{self.home}/homes/work"}},
            "personal": {"driver": "codex", "displayName": "Personal", "config": {"homePath": f"{self.home}/homes/personal"}},
            "codex": {"driver": "codex", "enabled": False},
        }

    def test_speaks_with_the_chosen_account_else_the_first_signed_in(self):
        instances = self.instances()
        self.fake.accepted = {"work-token", "personal-token"}
        for account, name in (
            (None, "Work"),
            ("", "Work"),
            ("personal", "Personal"),
            # A choice that is signed out or was removed falls back in order, and says so.
            ("signed_out", "Work"),
            ("removed", "Work"),
        ):
            body = {"instances": instances} if account is None else {"instances": instances, "account": account}
            self.assertEqual(self.speak(**body), (200, name, AAC))
        self.assertEqual(self.sent(), ["work-token", "work-token", "personal-token", "work-token", "work-token"])

    def test_reads_a_refused_sign_in_once_more_in_case_codex_renewed_it(self):
        instances = self.instances()
        self.fake.accepted = {"renewed-token", "personal-token"}
        path = self.write("homes/work/auth.json", login("expired-token"))
        # Codex renews its own sign-in while the first request is on its way.
        self.fake.before_answer = [lambda: self.write("homes/work/auth.json", login("renewed-token"))]
        self.assertEqual(self.speak(instances=instances), (200, "Work", AAC))
        self.assertEqual(self.sent(), ["expired-token", "renewed-token"])
        self.assertTrue(os.path.exists(path))

    def test_moves_to_the_next_account_after_a_second_refusal_and_names_it(self):
        instances = self.instances()
        self.fake.accepted = {"personal-token"}
        self.assertEqual(self.speak(instances=instances, account="work", reading="one"), (200, "Personal", AAC))
        self.assertEqual(self.sent(), ["work-token", "work-token", "personal-token"])
        # The later pieces of the same reading no longer try the refused account.
        self.assertEqual(self.speak(instances=instances, account="work", reading="one"), (200, "Personal", AAC))
        self.assertEqual(self.sent()[3:], ["personal-token"])
        # Another reading asks it again.
        self.speak(instances=instances, account="work", reading="two")
        self.assertEqual(self.sent()[4:], ["work-token", "work-token", "personal-token"])

    def test_asks_for_a_codex_sign_in_once_chatgpt_refused_every_account(self):
        status, _, body = self.call("/speak", {"text": "Read this sample.", "instances": self.instances()})
        self.assertEqual((status, json.loads(body)["error"]), (409, "signed-out"))
        self.assertEqual(self.sent(), ["work-token", "work-token", "personal-token", "personal-token"])

    def test_answers_only_the_interface_holding_the_secret(self):
        self.write(".codex/auth.json", login("native-token"))
        self.fake.accepted = {"native-token"}
        for refused in (
            {"key": None},
            {"key": "wrong-secret-0123456789"},
            {"key": None, "origin": None},
            {"origin": "https://example.com"},
            # Another site's name pointed at this computer.
            {"headers": {"Host": "example.com"}},
        ):
            for path, body, method in (("/ready", None, "GET"), ("/accounts", {}, None), ("/speak", {"text": "Hi."}, None)):
                with self.subTest(path=path, **refused):
                    status, headers, answer = self.call(path, body, method, **refused)
                    self.assertEqual((status, json.loads(answer)["error"]), (403, "refused"))
                    self.assertNotIn("native-token", answer.decode())
        self.assertEqual(self.fake.calls, [])
        self.assertEqual(self.call("/ready", method="GET")[0], 200)
        # T3's desktop app removes `Origin` from its interface's requests; the secret still decides.
        status, headers, _ = self.call("/ready", method="GET", origin=None)
        self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (200, ORIGIN))
        # The browser's permission check: granted to the interface's origin, refused to any other.
        asked = {"Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "authorization,content-type"}
        status, headers, _ = self.call("/speak", method="OPTIONS", key=None, headers=asked)
        self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (204, ORIGIN))
        self.assertIn("authorization", headers["Access-Control-Allow-Headers"])
        self.assertIn("POST", headers["Access-Control-Allow-Methods"])
        self.assertNotIn("Access-Control-Allow-Private-Network", headers)
        status, headers, _ = self.call(
            "/speak", method="OPTIONS", key=None, headers={**asked, "Access-Control-Request-Private-Network": "true"}
        )
        self.assertEqual(headers["Access-Control-Allow-Private-Network"], "true")
        status, headers, _ = self.call("/speak", method="OPTIONS", key=None, origin=None, headers=asked)
        self.assertEqual((status, headers["Access-Control-Allow-Origin"]), (204, ORIGIN))
        status, headers, _ = self.call("/speak", method="OPTIONS", key=None, origin="https://example.com", headers=asked)
        self.assertEqual(status, 403)
        self.assertNotIn("Access-Control-Allow-Origin", headers)

    def test_never_renews_rewrites_or_reveals_a_sign_in(self):
        path = self.write(".codex/auth.json", login("native-token", "native-account"))
        before = self.state(path)
        self.fake.accepted = {"native-token"}
        self.speak()
        # A redirect is not followed: it would carry the sign-in to another address.
        self.fake.statuses = [302]
        status, _, redirected = self.call("/speak", {"text": "Read this sample."})
        self.assertEqual((status, json.loads(redirected)["error"]), (502, "unavailable"))
        self.fake.statuses = [401, 401]
        status, _, refused = self.call("/speak", {"text": "Read this sample."})
        self.assertEqual(status, 409)
        self.fake.shutdown()
        self.fake.server_close()
        status, _, unreachable = self.call("/speak", {"text": "Read this sample."})
        self.assertEqual((status, json.loads(unreachable)["error"]), (502, "unavailable"))
        for answer in (redirected, refused, unreachable):
            for secret in ("native-token", "native-account", REFRESH_TOKEN):
                self.assertNotIn(secret, answer.decode())
        # Codex renews its own sign-in: only the speech address is asked, and the file is only read.
        self.assertEqual({call["path"] for call in self.fake.calls}, {"/backend-api/read-aloud/synthesize"})
        self.assertNotIn(REFRESH_TOKEN, repr(self.fake.calls))
        self.assertEqual(before, self.state(path))
        self.assertEqual(self.real_url, "https://chatgpt.com/backend-api/read-aloud/synthesize")


if __name__ == "__main__":
    unittest.main()
