"""Stand-in protocol tests. No physical device, PIN or network access required."""
import hashlib
import importlib.util
import json
import os
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric import ec
from fido2.cose import ES256
from fido2.utils import websafe_decode

spec = importlib.util.spec_from_file_location("security_key", Path(__file__).with_name("security_key.py"))
k = importlib.util.module_from_spec(spec)
spec.loader.exec_module(k)
ORIGIN = "https://webauthn.io"
RP = "webauthn.io"
RP_HASH = hashlib.sha256(RP.encode()).digest()


def challenge(op="get"):
    public = {"challenge": "c2FtcGxl", "userVerification": "required"}
    if op == "create":
        public.update(rp={"name": "Demo", "id": RP},
                      user={"name": "test", "id": "dXNlcg", "displayName": "Test"},
                      pubKeyCredParams=[{"alg": -7, "type": "public-key"}])
    else:
        public.update(rpId=RP, allowCredentials=[{"type": "public-key", "id": "aWQ"}])
    return {"operation": op, "origin": ORIGIN, "publicKey": public}


class SecurityKey(unittest.TestCase):
    def test_scope(self):
        self.assertTrue(k.verify("cloudflare.com", "https://dash.cloudflare.com"))
        self.assertTrue(k.verify(RP, ORIGIN))
        for rp, origin in [
            (RP, "http://webauthn.io"), (RP, "https://fakewebauthn.io"),
            (RP, "https://webauthn.io.example"), ("co.uk", "https://x.co.uk"),
            ("github.io", "https://user.github.io"), ("localhost", "https://localhost"),
            ("127.0.0.1", "https://127.0.0.1"), (RP, "https://one@webauthn.io"),
        ]:
            self.assertFalse(k.verify(rp, origin))

    def test_wrong_site_never_opens_device(self):
        for op in ("create", "get"):
            request = challenge(op)
            request["origin"] = "https://another.example"
            with patch.object(k, "open_key") as usb:
                call = k.Operation()
                call.run(request)
                usb.assert_not_called()
                self.assertEqual(call.state, {"phase": "error", "reason": "origin"})

    def test_creation(self):
        origin, op, rp, opts, _ = k.parse(challenge("create"))
        self.assertEqual(opts.challenge, b"sample")
        self.assertEqual(opts.user.id, b"user")
        self.assertEqual(origin, ORIGIN)
        public = ES256.from_cryptography_key(ec.generate_private_key(ec.SECP256R1()).public_key())
        cred = k.AttestedCredentialData.create(b"x" * 16, b"id", public)
        auth = k.AuthenticatorData.create(RP_HASH, 0x45, 1, cred)
        response = SimpleNamespace(attestation_object=k.AttestationObject.create("none", auth, {}),
                                   client_data=b"client", extension_results={"credProps": {"rk": True}})
        result = k.serialize(op, rp, response, True)
        self.assertEqual(result["rawId"], "aWQ")
        self.assertEqual(result["response"]["publicKeyAlgorithm"], -7)
        obj = k.AttestationObject(websafe_decode(result["response"]["attestationObject"]))
        self.assertEqual(obj.auth_data.credential_data.aaguid, bytes(16))
        self.assertTrue(result["clientExtensionResults"]["credProps"]["rk"])

    def test_authentication_requires_presence_and_requested_uv(self):
        _, op, rp, opts, required = k.parse(challenge())
        self.assertEqual(opts.allow_credentials[0].id, b"id")
        self.assertTrue(required)
        response = SimpleNamespace(client_data=b"c", signature=b"sig", credential_id=b"id",
                                   user_handle=None, extension_results={})
        for flags in [0, 1, 4]:
            response.authenticator_data = k.AuthenticatorData.create(RP_HASH, flags, 1)
            with self.assertRaises(k.Rejected):
                k.serialize(op, rp, response, required)
        response.authenticator_data = k.AuthenticatorData.create(RP_HASH, 5, 1)
        value = k.serialize(op, rp, response, required)
        self.assertEqual(value["response"]["signature"], "c2ln")
        self.assertIsNone(value["response"]["userHandle"])
        self.assertEqual(value["type"], "public-key")
        with self.assertRaises(k.Rejected):
            k.serialize(op, "other.example", response, required)

    def test_cancellation_and_no_retry(self):
        call = k.Operation()
        call.info = {"tries": 3, "blocked": False}
        def ask():
            with self.assertRaises(k.Rejected):
                call.request_pin(None, RP)
        with call.changed:
            from concurrent.futures import ThreadPoolExecutor
            pool = ThreadPoolExecutor(1)
            result = pool.submit(ask)
            self.assertTrue(call.changed.wait_for(lambda: call.state["phase"] == "pin", 2))
            self.assertEqual(call.state["tries"], 3)
            call.cancel()
        result.result(timeout=2)
        pool.shutdown()
        self.assertIsNone(call.entered)
        ask()
        call = k.Operation()
        call.asked = True
        ask()

    def test_channel_authentication_and_ordering(self):
        channel = k.Channel(os.urandom(32))
        with self.assertRaises(InvalidTag):
            channel.respond(b"invalid")
        packet = channel.cipher.encrypt(bytes(12), b'{"action":"ready"}', k.SOURCE.encode())
        answer = channel.respond(packet)
        self.assertEqual(json.loads(channel.cipher.decrypt(
            (1).to_bytes(12, "big"), answer, k.SOURCE.encode())), {"phase": "ready"})
        with self.assertRaises(InvalidTag):
            channel.respond(packet)

    def test_blocked(self):
        call = k.Operation()
        call.info = {"tries": 0, "blocked": True}
        with self.assertRaisesRegex(k.Rejected, "blocked"):
            call.request_pin(None, RP)
        self.assertNotEqual(call.state["phase"], "pin")


if __name__ == "__main__":
    unittest.main()
