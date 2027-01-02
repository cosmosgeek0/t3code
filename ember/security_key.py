#!/usr/bin/python3 -I
"""A single local, interactive WebAuthn operation for T3's Mac browser.

Run directly by the desktop interface. No command-line secrets, terminal input,
persistent credentials, device management, or transport except Yubico USB HID.
"""

import os
import sys
from pathlib import Path

if __name__ == "__main__" and sys.prefix == sys.base_prefix:
    python = str(Path(__file__).resolve().parent / "venv/bin/python3")
    os.execv(python, [python, "-I", "-B", str(Path(__file__).resolve()), *sys.argv[1:]])

import hashlib
import http.server
import ipaddress
import json
import logging
import re
import threading
import time
from contextlib import contextmanager
from dataclasses import replace
from urllib.parse import urlsplit

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat
from fido2 import features
from fido2.client import Fido2Client, UserInteraction
from fido2.ctap import CtapError
from fido2.ctap2 import ClientPin, Ctap2
from fido2.hid import CtapHidDevice
from fido2.rpid import verify_rp_id, suffixes
from fido2.utils import websafe_encode
from fido2.webauthn import AttestedCredentialData, AttestationObject, AuthenticatorData
from fido2.webauthn import PublicKeyCredentialCreationOptions, PublicKeyCredentialRequestOptions

features.webauthn_json_mapping.enabled = True
SOURCE = "t3code://app"
MAX_BYTES = 131072
LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
SUFFIXES = frozenset(suffixes)


class Rejected(Exception):
    """Only these fixed codes, never exception text, may be returned to the caller."""


def verify(rp, origin):
    parsed = urlsplit(origin)
    host = parsed.hostname
    if not host or parsed.scheme != "https" or not isinstance(rp, str):
        return False
    if parsed.port == 0 or origin != "https://" + host + ((":%s" % parsed.port) if parsed.port else ""):
        return False
    if len(host) > 253 or "." not in rp or not all(
        LABEL.fullmatch(part) for name in (host, rp) for part in name.split(".")
    ):
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        pass
    if rp in SUFFIXES or "*." + rp.split(".", 1)[1] in SUFFIXES:
        return False
    return verify_rp_id(rp, origin)


def parse(request):
    origin, op, data = request["origin"], request["operation"], request["publicKey"]
    if op not in ("get", "create") or not isinstance(data, dict):
        raise Rejected("invalid")
    create = op == "create"
    entity = data["rp"] if create else None
    rp = (entity.get("id") if create else data.get("rpId"))
    if rp is None:
        rp = urlsplit(origin).hostname
    if not verify(rp, origin):
        raise Rejected("origin")
    if create:
        entity["id"] = rp
        choice = data.setdefault("authenticatorSelection", {})
        if choice.get("authenticatorAttachment") not in (None, "cross-platform"):
            raise Rejected("unsupported")
        if data.get("attestation", "none") != "none":
            raise Rejected("unsupported")
    else:
        data["rpId"] = rp
        choice = data
    if choice.setdefault("userVerification", "preferred") not in ("required", "preferred", "discouraged"):
        raise Rejected("invalid")
    if set(data.get("extensions") or {}) - {"credProps"}:
        raise Rejected("unsupported")
    kind = PublicKeyCredentialCreationOptions if create else PublicKeyCredentialRequestOptions
    opts = kind.from_dict(data)
    if not 1 <= len(opts.challenge) <= 65536 or (create and not 1 <= len(opts.user.id) <= 64):
        raise Rejected("invalid")
    return origin, op, rp, opts, choice["userVerification"] == "required"


@contextmanager
def open_key():
    devices = []
    try:
        for key in CtapHidDevice.list_devices():
            devices.append(key)
        keys = [d for d in devices if d.descriptor.vid == 0x1050]
        if not keys:
            raise Rejected("absent")
        if len(keys) != 1:
            raise Rejected("multiple")
        yield keys[0]
    finally:
        for key in devices:
            key.close()


def pin_state(ctap):
    configured = bool(ctap.info.options.get("clientPin"))
    tries, blocked = ClientPin(ctap).get_pin_retries() if configured else (None, None)
    return {"present": True, "pinConfigured": configured, "tries": tries,
            "blocked": bool(blocked or tries == 0 or ctap.info.force_pin_change)}


def key_info():
    try:
        with open_key() as dev:
            return pin_state(Ctap2(dev))
    except Rejected as error:
        return {"present": error.args[0] != "absent", "error": error.args[0]}


def public_key_der(cose):
    # WebAuthn's getPublicKey() is nullable for unrecognized encodings.
    if cose[3] == -7:
        x, y = [int.from_bytes(cose[key], "big") for key in (-2, -3)]
        key = ec.EllipticCurvePublicNumbers(x, y, ec.SECP256R1()).public_key()
    elif cose[3] == -257:
        n, e = [int.from_bytes(cose[key], "big") for key in (-1, -2)]
        key = rsa.RSAPublicNumbers(e, n).public_key()
    else:
        return None
    return websafe_encode(key.public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo))


def serialize(op, rp, response, required):
    create = op == "create"
    auth = response.attestation_object.auth_data if create else response.authenticator_data
    if auth.rp_id_hash != hashlib.sha256(rp.encode("ascii")).digest():
        raise Rejected("origin")
    if not auth.is_user_present() or (required and not auth.is_user_verified()):
        raise Rejected("denied")
    result = {"clientDataJSON": websafe_encode(response.client_data)}
    if create:
        cred = auth.credential_data
        credential_id = cred.credential_id
        # This client only offers anonymous attestation. Remove the AAGUID and statement.
        anonymous = AttestedCredentialData.create(bytes(16), credential_id, cred.public_key)
        auth = AuthenticatorData.create(auth.rp_id_hash, auth.flags, auth.counter, anonymous, auth.extensions)
        result.update(attestationObject=websafe_encode(AttestationObject.create("none", auth, {})),
                      publicKeyAlgorithm=cred.public_key[3], publicKey=public_key_der(cred.public_key),
                      transports=["usb"])
    else:
        credential_id = response.credential_id
        result.update(signature=websafe_encode(response.signature),
                      userHandle=websafe_encode(response.user_handle) if response.user_handle is not None else None)
    result["authenticatorData"] = websafe_encode(auth)
    cid = websafe_encode(credential_id)
    return {"id": cid, "rawId": cid, "type": "public-key", "authenticatorAttachment": "cross-platform",
            "response": result, "clientExtensionResults": dict(response.extension_results or {})}


class Operation(UserInteraction):
    def __init__(self):
        self.stop = threading.Event()
        self.changed = threading.Condition()
        self.state = {"phase": "working"}
        self.entered = None
        self.asked = False

    def update(self, phase, **extra):
        with self.changed:
            self.state = dict(phase=phase, **extra)
            self.changed.notify_all()

    def cancel(self):
        self.stop.set()
        with self.changed:
            self.entered = None
            self.update("cancelled")

    def prompt_up(self):
        if not self.stop.is_set():
            self.update("touch")

    def request_uv(self, permissions, rp_id):
        return True

    def request_pin(self, permissions, rp_id):
        if self.asked or self.stop.is_set():
            raise Rejected("denied")
        self.asked = True
        if self.info["blocked"] or not self.info["tries"]:
            raise Rejected("blocked")
        with self.changed:
            self.update("pin", tries=self.info["tries"])
            while self.entered is None and not self.stop.is_set():
                self.changed.wait(0.25)
            if self.stop.is_set():
                raise Rejected("cancelled")
            entry, self.entered = self.entered, None
            return entry

    def submit(self, pin):
        with self.changed:
            if self.state["phase"] != "pin" or self.stop.is_set() or self.entered is not None:
                raise Rejected("denied")
            if not isinstance(pin, str) or len(pin) < 4 or len(pin.encode()) > 63 or "\0" in pin:
                raise Rejected("format")
            self.entered = pin
            self.update("working")

    def run(self, request):
        try:
            origin, op, rp, opts, required = parse(request)
            with open_key() as dev:
                self.info = pin_state(Ctap2(dev))
                if self.stop.is_set():
                    return
                client = Fido2Client(dev, origin, verify=verify, user_interaction=self)
                if op == "create":
                    response = client.make_credential(opts, event=self.stop)
                else:
                    selected = client.get_assertion(opts, event=self.stop)
                    if len(selected.get_assertions()) != 1:
                        raise Rejected("accounts")
                    response = selected.get_response(0)
                    allowed = opts.allow_credentials or []
                    # CTAP permits omission of the ID when a single credential was requested.
                    if response.credential_id is None and len(allowed) == 1:
                        response = replace(response, credential_id=allowed[0].id)
                    if not response.credential_id or (
                        allowed and all(entry.id != response.credential_id for entry in allowed)
                    ):
                        raise Rejected("denied")
                value = serialize(op, rp, response, required)
            if not self.stop.is_set():
                self.update("done", credential=value)
        except Rejected as error:
            self.update("error", reason=error.args[0])
        except Exception as error:
            code = getattr(getattr(error, "cause", error), "code", None)
            reason = {CtapError.ERR.PIN_INVALID: "incorrect", CtapError.ERR.PIN_BLOCKED: "blocked",
                      CtapError.ERR.PIN_AUTH_BLOCKED: "blocked", CtapError.ERR.NO_CREDENTIALS: "missing",
                      CtapError.ERR.CREDENTIAL_EXCLUDED: "exists"}.get(code, "denied")
            self.update("error", reason=reason)
        finally:
            with self.changed:
                self.entered = None


class Channel:
    """One helper process per request. Authenticated, encrypted, ordered packets only."""

    def __init__(self, key):
        self.cipher = AESGCM(key)
        self.seq = 0
        self.operation = None

    def respond(self, body):
        # Nonces are counters. Even numbers are reserved for requests, odd for replies.
        if self.seq > 4096:
            raise Rejected("expired")
        data = self.cipher.decrypt(self.seq.to_bytes(12, "big"), body, SOURCE.encode())
        self.seq += 2
        message = json.loads(data)
        del data
        cmd = message["action"]
        if cmd == "ready" and self.operation is None:
            out = {"phase": "ready"}
        elif cmd == "info" and self.operation is None:
            out = key_info()
        else:
            if cmd == "begin" and self.operation is None:
                self.operation = Operation()
                self.worker = threading.Thread(target=self.operation.run, args=(message["request"],), daemon=True)
                self.worker.start()
            elif self.operation is None:
                raise Rejected("denied")
            elif cmd == "pin":
                self.operation.submit(message.pop("pin"))
            elif cmd == "cancel":
                self.operation.cancel()
                self.worker.join(0.45)
            elif cmd != "poll":
                raise Rejected("invalid")
            out = self.operation.state
        return self.cipher.encrypt((self.seq-1).to_bytes(12, "big"), json.dumps(out).encode(), SOURCE.encode())


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 3

    def log_message(self, *_):
        pass

    def valid(self, path="/step"):
        # The desktop removes Origin for some local requests. The per-start key is always mandatory.
        return (self.path == path
                and self.headers.get_all("Host") == ["127.0.0.1:%d" % self.server.server_port]
                and self.headers.get("Origin") in (None, SOURCE)
                and self.headers.get("Sec-Fetch-Site") != "same-origin")

    def reply(self, code, data=b""):
        self.send_response(code)
        self.send_header("Content-Type", "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Access-Control-Allow-Origin", SOURCE)
        self.send_header("Access-Control-Allow-Methods", "GET, POST")
        self.send_header("Access-Control-Allow-Headers", "content-type")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.reply(204 if self.valid("/ready") else 403)

    def do_OPTIONS(self):
        self.reply(204 if self.valid() or self.valid("/ready") else 403)

    def do_POST(self):
        if not self.valid():
            return self.reply(403)
        try:
            length = int(self.headers["Content-Length"])
            if not 16 <= length <= MAX_BYTES or self.headers.get_content_type() != "application/octet-stream":
                raise ValueError()
            body = self.rfile.read(length)
            answer = self.server.channel.respond(body)
            self.server.last_used = time.monotonic()
        except Exception:
            return self.reply(403)
        self.reply(200, answer)


class LocalServer(http.server.HTTPServer):
    allow_reuse_address = False

    def handle_error(self, *_):
        pass


def watch(server, parent):
    while True:
        time.sleep(0.5)
        waiting = server.channel.operation and server.channel.operation.state["phase"] == "pin"
        if os.getppid() != parent or time.monotonic() - server.last_used > (125 if waiting else 15):
            os._exit(0)


def main():
    logging.disable(logging.CRITICAL)
    if sys.argv[1:] == ["--info"]:
        print(json.dumps(key_info()))
        return
    seed = bytes.fromhex(os.environ.pop("T3_KEY_SECRET"))
    if len(seed) != 32:
        raise ValueError()
    with LocalServer(("127.0.0.1", int(os.environ["T3_KEY_PORT"])), Handler) as server:
        server.channel = Channel(seed)
        server.last_used = time.monotonic()
        threading.Thread(target=watch, args=(server, os.getppid()), daemon=True).start()
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit(1)
