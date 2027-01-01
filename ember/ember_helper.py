#!/usr/bin/python3 -I
"""Ember: reads text aloud through ChatGPT for the custom T3 Code interface.

T3's own engine has no ChatGPT voice, so the interface has T3 run this file as the program of a
hidden terminal and talks to it over HTTP on this computer only. It lists the Codex accounts T3
knows and turns text into speech with the ChatGPT sign-in of one of them.

T3 runs the file itself, so it must stay executable and keep the first line, whose -I keeps
Python from loading code out of the folder it is started in or the user's own packages. It reads
nothing from the terminal and does not need what it prints to arrive.

Codex keeps that sign-in in auth.json and renews it itself. This file only ever reads auth.json:
spending the refresh token or writing the file back could sign Codex out. A sign-in is sent to
ChatGPT's read-aloud address and nowhere else, and never printed.

Python 3.9 standard library only. Settings come from the environment:
  T3_EMBER_PORT    port to listen on, on 127.0.0.1
  T3_EMBER_KEY     secret every request for accounts or speech must carry as a bearer token;
                   /ready proves this helper holds it without the secret being sent
  T3_EMBER_ORIGIN  the interface's own web origin; a request naming any other is refused
"""
import collections
import hmac
import http.client
import json
import os
import re
import signal
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SPEECH_URL = "https://chatgpt.com/backend-api/read-aloud/synthesize"
CODEX = "codex"
MAX_TEXT = 4000
MAX_BODY = 512 * 1024
STALL_SECONDS = 30
IDLE_SECONDS = 20 * 60
READINGS_KEPT = 16
# Reading a reply asks for a piece every minute or so, a few at its start. These stop a caller
# that runs away long before they could slow a listener down.
SPEAKING_AT_ONCE = 4
SPEECHES_A_MINUTE = 60
CONNECTIONS = 32
# How long a caller may take to send its request, or to take what it is sent.
REQUEST_SECONDS = 15
NONCE = re.compile(r"[0-9a-f]{32,128}")
NO_SPACE = re.compile(r"\S+")

MESSAGES = {
    "signed-out": "Sign in to Codex with ChatGPT on this Mac. ChatGPT read aloud speaks with that sign-in.",
    "rate-limit": "ChatGPT reached a usage limit. Try again later.",
    "unavailable": "ChatGPT could not generate speech. Try again later.",
    "busy": "ChatGPT read aloud is being asked too often. Wait a moment and try again.",
    "refused": "This request did not come from the T3 Code interface.",
    "invalid": "The request could not be read.",
}


class SpeechError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def expand_home(value, home):
    if value == "~":
        return home
    if value.startswith("~/") or value.startswith("~\\"):
        return os.path.join(home, value[2:])
    return value


def text_setting(config, key):
    value = config.get(key, "")
    if not isinstance(value, str):
        raise ValueError(key)
    return value.strip()


def auth_path(instance_id, instance, environment, home):
    """Where this instance's Codex keeps auth.json, as T3's Codex driver resolves it."""
    config = instance.get("config") or {}
    if not isinstance(config, dict):
        raise ValueError("config")
    if config.get("setupMode") not in (None, "managed", "existing"):
        raise ValueError("setupMode")
    home_path = text_setting(config, "homePath")
    account_folder = text_setting(config, "shadowHomePath")
    managed = config.get("setupMode") == "managed"
    # A ChatGPT connection set up in T3 keeps its sign-in in T3 and ignores CODEX_HOME. Only the
    # default instance, or one given an account folder, runs in a home Codex may be signed in to.
    if managed and instance_id != CODEX and not account_folder:
        return None
    codex_home = environment.get("CODEX_HOME")
    for variable in instance.get("environment") or []:
        if isinstance(variable, dict) and variable.get("name") == "CODEX_HOME":
            # One saved as a secret cannot be read here, so its instance lends no sign-in.
            if variable.get("sensitive") or not isinstance(variable.get("value"), str):
                return None
            codex_home = variable["value"]
            break
    # An empty config folder falls back to the instance's CODEX_HOME.
    if not managed and not home_path and codex_home and codex_home.strip():
        home_path = codex_home.strip()
    folder = expand_home(account_folder, home) if account_folder else (
        expand_home(home_path, home) if home_path else os.path.join(home, ".codex")
    )
    return os.path.join(os.path.abspath(folder), "auth.json")


def own(path):
    """Whether `path` belongs to this user and nobody else may write to it."""
    try:
        status = os.stat(path)
    except OSError:
        return False
    return status.st_uid == os.getuid() and not status.st_mode & 0o022


def trusted(path, environment, home):
    """Whether the auth.json at `path` is in a Codex home this helper will read.

    The caller names the homes of T3's Codex instances, so a home counts only when it is this
    user's own: inside the home folder, or the CODEX_HOME this helper was itself started with;
    a folder and a regular file that belong to the user and that nobody else may write to.
    """
    folder = os.path.realpath(os.path.dirname(path))
    roots = [os.path.realpath(home)]
    started_with = environment.get("CODEX_HOME")
    if started_with and started_with.strip():
        roots.append(os.path.realpath(expand_home(started_with.strip(), home)))
    if not any(folder == root or folder.startswith(root + os.sep) for root in roots):
        return False
    file = os.path.join(folder, "auth.json")
    return own(folder) and os.path.isfile(file) and own(file)


def enabled(instance):
    config = instance.get("config")
    config_enabled = config.get("enabled") if isinstance(config, dict) else None
    return instance.get("enabled") is not False and config_enabled is not False


def list_accounts(instances, environment, home):
    """The Codex instances that can lend a sign-in, in the order they are configured."""
    ordered = dict(instances) if isinstance(instances, dict) else {}
    # Every T3 has a default Codex instance, saved or not; unsaved, it comes last.
    ordered.setdefault(CODEX, {"driver": CODEX})
    accounts = []
    for instance_id, instance in ordered.items():
        # An instance that is turned off, or whose sign-in T3 was told not to read, is left alone.
        if (
            not isinstance(instance, dict)
            or instance.get("driver") != CODEX
            or not enabled(instance)
            or instance.get("usageAccess") == "denied"
        ):
            continue
        try:
            path = auth_path(instance_id, instance, environment, home)
        except ValueError:
            continue
        if path is not None and not trusted(path, environment, home):
            path = None
        name = instance.get("displayName")
        if not isinstance(name, str) or not name.strip():
            name = "Codex" if instance_id == CODEX else instance_id
        accounts.append({"id": instance_id, "name": name, "path": path})
    return accounts


def read_login(path):
    """The ChatGPT sign-in at `path`, or None when it is missing, unreadable, or an API key."""
    if path is None:
        return None
    try:
        with open(path, "r", encoding="utf-8") as handle:
            login = json.load(handle)
    except (OSError, ValueError):
        return None
    if not isinstance(login, dict) or login.get("auth_mode") == "apikey":
        return None
    if not isinstance(login.get("auth_mode"), (str, type(None))):
        return None
    tokens = login.get("tokens")
    if not isinstance(tokens, dict):
        return None
    token = tokens.get("access_token")
    account = tokens.get("account_id")
    if not isinstance(token, str) or not NO_SPACE.fullmatch(token):
        return None
    if account is not None and (not isinstance(account, str) or not NO_SPACE.fullmatch(account)):
        return None
    return token, account


class NoRedirects(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the sign-in to another address, so none is followed."""

    def redirect_request(self, *_):
        return None


def ask_chatgpt(text, login):
    """ChatGPT's answer to one request: its status and, when it speaks, the open response."""
    token, account = login
    headers = {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
        "Accept": "audio/aac, */*",
        "User-Agent": "t3code-ember/1",
    }
    if account:
        headers["ChatGPT-Account-Id"] = account
    request = urllib.request.Request(
        SPEECH_URL, data=json.dumps({"text": text}).encode("utf-8"), headers=headers, method="POST"
    )
    try:
        response = urllib.request.build_opener(NoRedirects).open(request, timeout=STALL_SECONDS)
    except urllib.error.HTTPError as refusal:
        refusal.close()
        return refusal.code, None
    except (OSError, ValueError):
        # The failure can hold the request and its sign-in, so only its kind is passed on.
        raise SpeechError("unavailable") from None
    return response.status, response


def speak(text, preferred, instances, refused, environment, home):
    """Speaks with the chosen account, else with each other one in order; returns the one used.

    A sign-in ChatGPT refuses is read once more, as Codex may have renewed it meanwhile. `refused`
    holds the accounts already passed over, so the later pieces of one reading skip them.
    """
    listed = list_accounts(instances, environment, home)
    ordered = [a for a in listed if a["id"] == preferred] + [a for a in listed if a["id"] != preferred]
    for account in ordered:
        if account["id"] in refused:
            continue
        for _ in range(2):
            login = read_login(account["path"])
            if login is None:
                break
            status, response = ask_chatgpt(text, login)
            if status != 401:
                if response is None:
                    raise SpeechError("rate-limit" if status == 429 else "unavailable")
                return response, account
        refused.add(account["id"])
    raise SpeechError("signed-out")


class Ember:
    """What one running helper knows: who may call it, and what each reading has refused."""

    def __init__(self, key, origin, environment=None, home=None):
        self.key = key
        self.origin = origin
        self.environment = os.environ if environment is None else environment
        self.home = os.path.expanduser("~") if home is None else home
        self.readings = {}
        self.lock = threading.Lock()
        self.last_used = time.monotonic()
        self.active = 0
        self.asked = collections.deque()

    def admit(self):
        """Counts one more piece of speech in, unless too many are being made or were just asked for."""
        now = time.monotonic()
        with self.lock:
            while self.asked and now - self.asked[0] > 60:
                self.asked.popleft()
            if self.active >= SPEAKING_AT_ONCE or len(self.asked) >= SPEECHES_A_MINUTE:
                return False
            self.asked.append(now)
            self.active += 1
            return True

    def done(self):
        with self.lock:
            self.active -= 1
        self.last_used = time.monotonic()

    def proof(self, port, nonce):
        """Shows a caller that this helper holds its secret, without the secret being sent."""
        message = "ember-ready:%d:%s" % (port, nonce)
        return hmac.new(self.key.encode("utf-8"), message.encode("utf-8"), "sha256").hexdigest()

    def refused_in(self, reading):
        with self.lock:
            refused = self.readings.pop(reading, None) if reading else None
            if refused is None:
                refused = set()
            if reading:
                self.readings[reading] = refused
                while len(self.readings) > READINGS_KEPT:
                    self.readings.pop(next(iter(self.readings)))
            return refused


class Handler(BaseHTTPRequestHandler):
    server_version = "Ember"
    sys_version = ""
    # Speech goes out in chunks, which HTTP/1.1 ends with a mark of their own: see `speak`.
    protocol_version = "HTTP/1.1"
    timeout = REQUEST_SECONDS

    def log_message(self, *_):
        pass

    @property
    def ember(self):
        return self.server.ember

    def elsewhere(self):
        """Whether a web page other than the interface is asking, or a name that is not this Mac's.

        T3's desktop app removes `Origin` from what its interface sends, so a request without one
        is judged by the secret alone. Every other web page's requests carry their own origin.
        """
        origin = self.headers.get("Origin")
        here = "127.0.0.1:%d" % self.server.server_port
        return (origin is not None and origin != self.ember.origin) or self.headers.get("Host") != here

    def allowed(self):
        """Only the interface, which holds the secret, is answered."""
        if self.elsewhere():
            return False
        sent = self.headers.get("Authorization", "")
        return hmac.compare_digest(sent.encode("utf-8"), ("Bearer " + self.ember.key).encode("utf-8"))

    def end_headers(self):
        # One request to a connection, so none is held open waiting for the next.
        self.send_header("Connection", "close")
        super().end_headers()

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", self.ember.origin)
        self.send_header("Vary", "Origin")
        self.send_header("Cache-Control", "no-store")

    def reply(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def fail(self, status, reason):
        self.reply(status, {"error": reason, "message": MESSAGES[reason]})

    def do_OPTIONS(self):
        # The browser asks first whether this page may send the secret; only the interface may.
        if self.elsewhere():
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        self.send_response(204)
        self.cors()
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "authorization, content-type")
        self.send_header("Access-Control-Max-Age", "600")
        if self.headers.get("Access-Control-Request-Private-Network") == "true":
            self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        # The interface asks this before it sends the secret anywhere: another program that took
        # over this port cannot answer it. It is asked without the secret, so it keeps nothing alive.
        if self.elsewhere():
            return self.fail(403, "refused")
        url = urllib.parse.urlsplit(self.path)
        nonce = urllib.parse.parse_qs(url.query).get("nonce", [""])[0]
        if url.path != "/ready" or not NONCE.fullmatch(nonce):
            return self.fail(404, "invalid")
        self.reply(200, {"ember": 1, "proof": self.ember.proof(self.server.server_port, nonce)})

    def do_POST(self):
        if not self.allowed():
            return self.fail(403, "refused")
        ember = self.ember
        ember.last_used = time.monotonic()
        try:
            length = int(self.headers.get("Content-Length", ""))
            if not 0 < length <= MAX_BODY:
                raise ValueError("length")
            body = json.loads(self.rfile.read(length).decode("utf-8"))
            if not isinstance(body, dict):
                raise ValueError("body")
        except ValueError:
            return self.fail(400, "invalid")
        instances = body.get("instances")
        if self.path == "/accounts":
            accounts = [
                {"id": a["id"], "name": a["name"], "signedIn": read_login(a["path"]) is not None}
                for a in list_accounts(instances, ember.environment, ember.home)
            ]
            return self.reply(200, {"accounts": accounts})
        text = body.get("text")
        # Text with nothing to say is turned away here, not sent on.
        if self.path != "/speak" or not isinstance(text, str) or not text.strip() or len(text) > MAX_TEXT:
            return self.fail(400, "invalid")
        account = body.get("account") if isinstance(body.get("account"), str) else None
        reading = body.get("reading") if isinstance(body.get("reading"), str) else None
        if not ember.admit():
            return self.fail(429, "busy")
        try:
            self.speak(text, account, instances, ember.refused_in(reading))
        finally:
            ember.done()

    def speak(self, text, account, instances, refused):
        ember = self.ember
        try:
            response, used = speak(text, account, instances, refused, ember.environment, ember.home)
        except SpeechError as error:
            return self.fail(409 if error.reason == "signed-out" else 502, error.reason)
        with response:
            try:
                first = response.read1(65536)
            except (OSError, http.client.HTTPException):
                first = b""
            if not first:
                return self.fail(502, "unavailable")
            self.send_response(200)
            self.cors()
            # Which account spoke, as it may not be the one asked for.
            self.send_header("Access-Control-Expose-Headers", "X-Ember-Account, X-Ember-Account-Id")
            self.send_header("X-Ember-Account", urllib.parse.quote(used["name"], safe=""))
            self.send_header("X-Ember-Account-Id", urllib.parse.quote(used["id"], safe=""))
            self.send_header("Content-Type", response.headers.get("Content-Type") or "audio/aac")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            # The audio is passed on as it arrives. Only speech ChatGPT ended itself gets the
            # closing chunk: without it the caller sees a cut answer, not a short one, and does
            # not take the piece for read.
            try:
                chunk = first
                while chunk:
                    self.wfile.write(b"%x\r\n%s\r\n" % (len(chunk), chunk))
                    self.wfile.flush()
                    chunk = response.read1(65536)
                # Chunks that stop short raise; a length ChatGPT named and did not fill is left over.
                if not response.length:
                    self.wfile.write(b"0\r\n\r\n")
            except (OSError, http.client.HTTPException):
                pass


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, *args):
        super().__init__(*args)
        self.slots = threading.BoundedSemaphore(CONNECTIONS)

    def handle_error(self, *_):
        """Nothing about a failed request is printed, so nothing private can be."""

    def process_request(self, request, client_address):
        # Each connection has a thread of its own; beyond a fixed number a new one is closed unread.
        if self.slots.acquire(blocking=False):
            super().process_request(request, client_address)
        else:
            self.shutdown_request(request)

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()


def create_server(port, key, origin, environment=None, home=None):
    server = Server(("127.0.0.1", port), Handler)
    server.ember = Ember(key, origin, environment, home)
    return server


def say(line):
    """Prints a line for whoever looks at the terminal, which may already be gone."""
    try:
        print(line, flush=True)
    except (OSError, ValueError):
        pass


def watch(server, parent):
    """Ends the helper when the T3 terminal that started it is gone, or nothing has used it."""
    while True:
        time.sleep(1)
        ember = server.ember
        idle = ember.active == 0 and time.monotonic() - ember.last_used > IDLE_SECONDS
        if os.getppid() != parent or idle:
            os._exit(0)


def main():
    try:
        port = int(os.environ["T3_EMBER_PORT"])
        key = os.environ["T3_EMBER_KEY"]
        origin = os.environ["T3_EMBER_ORIGIN"]
        if len(key) < 16 or not origin:
            raise ValueError("settings")
    except (KeyError, ValueError):
        say("Ember is started by the T3 Code interface, not by hand.")
        return 2
    for name in ("SIGHUP", "SIGTERM", "SIGINT"):
        signal.signal(getattr(signal, name), lambda *_: os._exit(0))
    try:
        server = create_server(port, key, origin)
    except OSError:
        say("Ember could not listen on its port.")
        return 3
    threading.Thread(target=watch, args=(server, os.getppid()), daemon=True).start()
    say("Ember is ready.")
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
