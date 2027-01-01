"""Tests for the interface updater. GitHub, its build store and every folder here are fakes.

Run with: python3 -m unittest discover -s ember
"""
import contextlib
import hashlib
import io
import json
import os
import tarfile
import tempfile
import threading
import time
import unittest
import urllib.parse
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import interface_update

TOKEN = "github-sign-in-t3-keeps"
REPO = "owner/t3code"
OLD = "0.1.19-nightly.20261231.7098"
NEW = "0.1.19-nightly.20270101.7111"
WORKFLOW = ".github/workflows/custom-build-interface.yml"


def build(version, alter=None, built=None):
    """A build as the workflow uploads it: the packed interface, its checksum, and what it is."""
    files = {
        "index.html": (b"<!doctype html><title>" + version.encode() + b"</title>", 0o644),
        "assets/app.js": (b"console.log('interface')", 0o644),
        "ember/ember_helper.py": (b"#!/usr/bin/python3 -I\n", 0o755),
        "build.json": (json.dumps(built or {"version": version}).encode(), 0o644),
    }
    packed = io.BytesIO()
    with tarfile.open(fileobj=packed, mode="w:gz") as tar:
        entries = [(f"t3-interface/{name}", data, mode, tarfile.REGTYPE) for name, (data, mode) in files.items()]
        for name, data, mode, kind in alter(entries) if alter else entries:
            member = tarfile.TarInfo(name)
            member.size, member.mode, member.type = len(data), mode, kind
            if kind == tarfile.SYMTYPE:
                member.size, member.linkname = 0, data.decode()
            tar.addfile(member, io.BytesIO(data) if kind == tarfile.REGTYPE else None)
    archive = packed.getvalue()
    bundle = io.BytesIO()
    with zipfile.ZipFile(bundle, "w") as zipped:
        zipped.writestr("t3-interface.tar.gz", archive)
        zipped.writestr("t3-interface.tar.gz.sha256", hashlib.sha256(archive).hexdigest() + "  t3-interface.tar.gz\n")
    return bundle.getvalue()


class FakeGitHub(BaseHTTPRequestHandler):
    """GitHub's API for one repository's builds, and the separate store its builds come from."""

    def log_message(self, *_):
        pass

    def answer(self, status, body=None, location=None):
        data = b"" if body is None else (body if isinstance(body, bytes) else json.dumps(body).encode())
        self.send_response(status)
        if location:
            self.send_header("Location", location)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        hub = self.server.hub
        url = urllib.parse.urlsplit(self.path)
        signed_in = self.headers.get("Authorization") == "Bearer " + TOKEN
        hub.seen.append((self.server is hub.store, url.path, "Authorization" in self.headers))
        if self.server is hub.store:
            return self.answer(200, hub.stored[url.path])
        if not signed_in:
            return self.answer(401, {"message": "Bad credentials"})
        base = f"/repos/{REPO}/actions"
        if url.path == f"/repos/{REPO}/git/ref/heads/custom":
            return self.answer(200, {"object": {"sha": hub.head}})
        if url.path == f"{base}/artifacts":
            name = urllib.parse.parse_qs(url.query)["name"][0]
            return self.answer(200, {"artifacts": [a for a in hub.artifacts if a["name"] == name]})
        if url.path.startswith(f"{base}/runs/"):
            return self.answer(200, hub.runs[int(url.path.rsplit("/", 1)[1])])
        if url.path.endswith("/zip"):
            artifact = int(url.path.split("/")[-2])
            return self.answer(302, location=f"http://127.0.0.1:{hub.store.server_port}/stored/{artifact}")
        if url.path == f"{base}/workflows/custom-build-interface.yml/runs":
            return self.answer(200, {"workflow_runs": list(hub.runs.values())})
        return self.answer(404, {"message": "Not Found"})

    def do_POST(self):
        hub = self.server.hub
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        hub.dispatched.append(body)
        self.answer(hub.dispatch_answer)
        if hub.dispatch_answer == 204 and hub.when_dispatched:
            hub.when_dispatched()


class Hub:
    def __init__(self):
        self.artifacts, self.runs, self.stored, self.seen, self.dispatched = [], {}, {}, [], []
        self.dispatch_answer, self.when_dispatched, self.head = 204, None, "commit-1"
        self.api = ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        self.store = ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        self.api.hub = self.store.hub = self

    def add(self, version, contents=None, number=None, **run):
        """Puts a build up, by default as the build workflow makes one on the repository's branch."""
        number = number or len(self.artifacts) + 1
        contents = build(version) if contents is None else contents
        self.stored[f"/stored/{number}"] = contents
        self.runs[number] = {
            "id": number,
            "path": WORKFLOW,
            "event": "push",
            "status": "completed",
            "conclusion": "success",
            "head_branch": "custom",
            "head_sha": self.head,
            "repository": {"full_name": REPO},
            "head_repository": {"full_name": REPO},
            "display_title": f"Interface for {version}",
            "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
            "html_url": f"https://github.test/runs/{number}",
            **{key: value for key, value in run.items() if key not in ("expired", "fork", "digest")},
        }
        if self.runs[number]["conclusion"] != "success":
            return
        self.artifacts.append(
            {
                "id": number,
                "name": f"t3-interface-{version}",
                "expired": run.get("expired", False),
                "created_at": f"2027-01-01T00:00:{number:02d}Z",
                "digest": run.get("digest", "sha256:" + hashlib.sha256(contents).hexdigest()),
                "workflow_run": {
                    "id": number,
                    "head_branch": self.runs[number]["head_branch"],
                    "repository_id": 1,
                    "head_repository_id": 2 if run.get("fork") else 1,
                },
            }
        )


class UpdateTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = os.path.realpath(folder.name)
        self.folder = os.path.join(self.home, "t3-interface")
        for name, text in (("index.html", "old"), ("build.json", json.dumps({"version": OLD}))):
            self.write(os.path.join(self.folder, name), text)
        self.hub = Hub()
        for server in (self.hub.api, self.hub.store):
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
        self.environment = {
            "T3_INTERFACE_FOLDER": self.folder,
            "T3_INTERFACE_API": f"http://127.0.0.1:{self.hub.api.server_port}",
            "T3_INTERFACE_REPO": REPO,
            "T3_INTERFACE_TOKEN_FILE": self.write(os.path.join(self.home, "token"), TOKEN + "\n"),
            "T3_INTERFACE_VERSION": NEW,
            "T3_INTERFACE_WAIT": "1.5",
            "T3_INTERFACE_POLL": "0.05",
        }

    def write(self, path, text):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(text)
        return path

    def run_updater(self, *arguments, **environment):
        printed = io.StringIO()
        with contextlib.redirect_stdout(printed):
            code = interface_update.main(list(arguments), {**self.environment, **environment})
        self.assertNotIn(TOKEN, printed.getvalue())
        return code, printed.getvalue()

    def version(self, suffix=""):
        return interface_update.built_for(self.folder + suffix)

    def told(self):
        with open(os.path.join(self.folder, "interface-update.json"), encoding="utf-8") as handle:
            told = json.load(handle)
        self.assertNotIn(TOKEN, json.dumps(told))
        return told

    def state(self):
        told = self.told()
        return told["state"], told["version"]

    def untouched(self):
        """The interface in place is the old one, and nothing is left waiting or half-fetched."""
        beside = sorted(name for name in os.listdir(self.home) if name not in ("t3-interface", "token"))
        return self.version() == OLD and beside == []

    def test_puts_the_matching_build_in_place_keeps_the_one_before_and_goes_back(self):
        self.hub.add(NEW)
        code, printed = self.run_updater()
        self.assertEqual((code, self.version(), self.version(".previous")), (0, NEW, OLD))
        self.assertEqual(self.state(), ("applied", NEW))
        self.assertIn(f"The interface for T3 Code {NEW} is in place.", printed)
        # The helper inside stays a program T3 can run.
        self.assertTrue(os.access(os.path.join(self.folder, "ember", "ember_helper.py"), os.X_OK))
        self.assertFalse(os.access(os.path.join(self.folder, "assets", "app.js"), os.X_OK))
        # T3's sign-in went to GitHub's API and not to the store the build is fetched from.
        self.assertTrue(all(signed for store, _, signed in self.hub.seen if not store))
        self.assertEqual([signed for store, _, signed in self.hub.seen if store], [False])
        self.assertEqual(self.hub.dispatched, [])
        # Nothing to do the second time.
        self.assertEqual(self.run_updater()[0], 0)
        self.assertEqual(self.state(), ("current", NEW))
        # Going back is one move, and so is coming forward again.
        self.assertEqual(self.run_updater("rollback")[0], 0)
        self.assertEqual((self.version(), self.version(".previous")), (OLD, NEW))
        self.assertEqual(self.run_updater("rollback")[0], 0)
        self.assertEqual((self.version(), self.version(".previous")), (NEW, OLD))
        self.assertEqual(sorted(os.listdir(self.home)), ["t3-interface", "t3-interface.previous", "token"])

    def test_stages_a_checked_build_first_and_puts_it_in_place_when_asked(self):
        self.hub.add(NEW)
        code, _ = self.run_updater(T3_INTERFACE_MODE="prepare")
        # As the interface asks for it: the build waits beside the folder, which is not touched.
        self.assertEqual((code, self.version(), self.version(".staged")), (0, OLD, NEW))
        self.assertEqual(self.state(), ("ready", NEW))
        fetched = len(self.hub.seen)
        self.assertEqual(self.run_updater(T3_INTERFACE_MODE="prepare")[0], 0)
        self.assertEqual(len(self.hub.seen), fetched)
        # A build staged for another version is not put in place for this one.
        code, printed = self.run_updater(T3_INTERFACE_MODE="apply", T3_INTERFACE_VERSION=OLD)
        self.assertEqual((code, self.version()), (1, OLD))
        self.assertEqual(self.run_updater(T3_INTERFACE_MODE="apply")[0], 0)
        self.assertEqual((self.version(), self.version(".previous")), (NEW, OLD))
        self.assertFalse(os.path.exists(self.folder + ".staged"))
        code, printed = self.run_updater("apply")
        self.assertEqual(code, 1)
        self.assertIn("No checked build is waiting", printed)

    def test_asks_github_to_build_a_version_it_has_not_built_and_waits_for_it(self):
        self.hub.when_dispatched = lambda: self.hub.add(NEW, event="workflow_dispatch")
        code, printed = self.run_updater()
        self.assertEqual((code, self.version(), self.version(".previous")), (0, NEW, OLD))
        self.assertEqual(self.hub.dispatched, [{"ref": "custom", "inputs": {"version": NEW}}])
        self.assertIn("GitHub is building the interface", printed)

    def test_waits_for_a_build_that_is_already_being_made_and_shows_it_is_alive(self):
        # As when the interface is reloaded while GitHub builds: no second build is asked for.
        self.hub.add(NEW, number=7, event="workflow_dispatch", status="in_progress", conclusion=None)
        seen = []

        def finish():
            time.sleep(0.6)
            seen.append(self.told())
            time.sleep(1.6)
            seen.append(self.told())
            self.hub.add(NEW, number=7, event="workflow_dispatch")

        threading.Thread(target=finish, daemon=True).start()
        code, _ = self.run_updater(T3_INTERFACE_MODE="prepare", T3_INTERFACE_WAIT="30")
        self.assertEqual((code, self.version(".staged"), self.hub.dispatched), (0, NEW, []))
        # While it waits the interface reads "working" with a time that keeps moving.
        self.assertEqual([told["state"] for told in seen], ["working", "working"])
        self.assertGreater(seen[1]["time"], seen[0]["time"])
        self.assertEqual(self.state(), ("ready", NEW))

    def test_says_which_features_a_build_was_made_without(self):
        files = {"version": NEW, "off": [{"file": "apps/web/src/appInit.tsx", "feature": "Interface updates"}]}
        self.hub.add(NEW, build(NEW, built=files))
        code, printed = self.run_updater(T3_INTERFACE_MODE="prepare")
        self.assertEqual((code, self.told()["off"]), (0, ["Interface updates"]))
        self.assertIn("It was built without: Interface updates.", printed)
        self.assertEqual(self.run_updater("apply")[0], 0)
        self.assertEqual((self.state(), self.told()["off"]), (("applied", NEW), ["Interface updates"]))

    def test_leaves_the_interface_as_it_is_when_no_build_can_be_had(self):
        # GitHub never finishes one.
        started = time.monotonic()
        code, printed = self.run_updater()
        self.assertEqual(code, 1)
        self.assertIn(f"GitHub did not finish a build for T3 Code {NEW} in time.", printed)
        self.assertGreater(time.monotonic() - started, 1.4)
        self.assertTrue(self.untouched())
        self.assertEqual(self.state(), ("failed", NEW))
        # GitHub will not start one, and T3 has no sign-in.
        self.hub.head, self.hub.dispatch_answer = "commit-2", 403
        code, printed = self.run_updater()
        self.assertIn("GitHub would not start one (answer 403)", printed)
        code, printed = self.run_updater(T3_INTERFACE_TOKEN_FILE=os.path.join(self.home, "none"))
        self.assertIn("T3 has no GitHub sign-in on this Mac", printed)
        # The sign-in is not sent to an address someone set in the environment.
        code, printed = self.run_updater(T3_INTERFACE_API="https://builds.example.com")
        self.assertIn("sent to api.github.com and nowhere else", printed)
        self.assertEqual((code, self.state()), (1, ("failed", NEW)))
        self.assertTrue(self.untouched())

    def test_tells_a_build_that_does_not_fit_from_a_passing_trouble_and_never_loops(self):
        # The build fails, as when an official change collides with one of ours: known at once.
        self.hub.when_dispatched = lambda: self.hub.add(
            NEW, number=9, event="workflow_dispatch", conclusion="failure"
        )
        started = time.monotonic()
        code, printed = self.run_updater(T3_INTERFACE_WAIT="30")
        self.assertEqual(code, 1)
        self.assertIn(f"GitHub could not build the interface for T3 Code {NEW}:", printed)
        self.assertIn("https://github.test/runs/9", printed)
        self.assertLess(time.monotonic() - started, 10)
        self.assertTrue(self.untouched())
        self.assertEqual(self.state(), ("unfit", NEW))
        self.assertEqual(self.told()["url"], "https://github.test/runs/9")
        # The same commit is not built a second time: asking again and again would be a loop.
        code, _ = self.run_updater(T3_INTERFACE_WAIT="30")
        self.assertEqual((code, len(self.hub.dispatched), self.state()), (1, 1, ("unfit", NEW)))
        self.assertTrue(self.untouched())
        # A new commit on the branch, as a repair makes one, is built.
        self.hub.head = "commit-2"
        self.hub.when_dispatched = lambda: self.hub.add(NEW, number=10, event="workflow_dispatch")
        code, _ = self.run_updater(T3_INTERFACE_MODE="prepare", T3_INTERFACE_WAIT="30")
        self.assertEqual((code, len(self.hub.dispatched), self.state()), (0, 2, ("ready", NEW)))
        self.assertEqual((self.version(), self.version(".staged")), (OLD, NEW))

    def test_takes_only_a_build_this_repository_made_on_its_own_branch(self):
        for number, run in enumerate(
            (
                {"event": "pull_request"},
                {"head_branch": "someone/patch"},
                {"fork": True},
                {"head_repository": {"full_name": "someone/t3code"}},
                {"conclusion": "failure"},
                {"path": ".github/workflows/other.yml"},
                {"expired": True},
            ),
            start=1,
        ):
            self.hub.add(NEW, number=number, **run)
        self.hub.dispatch_answer = 403
        code, _ = self.run_updater()
        self.assertEqual(code, 1)
        self.assertTrue(self.untouched())
        # None of them was even fetched.
        self.assertEqual([path for store, path, _ in self.hub.seen if store], [])
        # Among them, the branch's own build is the one taken.
        self.hub.add(NEW, number=8)
        self.assertEqual(self.run_updater()[0], 0)
        self.assertEqual([path for store, path, _ in self.hub.seen if store], ["/stored/8"])

    def test_refuses_a_build_that_is_damaged_or_is_not_an_interface(self):
        def added(name, data=b"x", mode=0o644, kind=tarfile.REGTYPE):
            return lambda entries: [*entries, (name, data, mode, kind)]

        whole = build(NEW)
        # The packed interface changed after its checksum was written.
        changed = io.BytesIO()
        with zipfile.ZipFile(io.BytesIO(whole)) as source, zipfile.ZipFile(changed, "w") as target:
            target.writestr("t3-interface.tar.gz", source.read("t3-interface.tar.gz") + b"x")
            target.writestr("t3-interface.tar.gz.sha256", source.read("t3-interface.tar.gz.sha256"))
        for problem, contents, run in (
            ("not what GitHub made", whole, {"digest": "sha256:" + "0" * 64}),
            ("damaged", changed.getvalue(), {}),
            ("damaged, and GitHub names no checksum of its own", changed.getvalue(), {"digest": None}),
            ("a file outside the folder", build(NEW, added("t3-interface/../escaped")), {}),
            ("a file at a fixed place", build(NEW, added("/tmp/escaped")), {}),
            ("a link", build(NEW, added("t3-interface/link", b"/etc/hosts", 0o777, tarfile.SYMTYPE)), {}),
            ("another version", build(OLD), {}),
            ("no page to show", build(NEW, lambda entries: [e for e in entries if not e[0].endswith("index.html")]), {}),
            ("not a build", b"not a zip", {}),
        ):
            with self.subTest(problem=problem):
                self.hub.artifacts.clear()
                self.hub.add(NEW, contents, **run)
                code, printed = self.run_updater()
                self.assertEqual(code, 1, printed)
                self.assertIn("The interface was left as it is.", printed)
                self.assertTrue(self.untouched(), os.listdir(self.home))
                self.assertFalse(os.path.exists(os.path.join(self.home, "escaped")))

    def test_does_not_run_beside_another_update_or_without_a_folder(self):
        self.hub.add(NEW)
        lock = self.write(self.folder + ".updating", str(os.getpid()))
        code, printed = self.run_updater()
        self.assertEqual((code, self.version()), (1, OLD))
        self.assertIn("Another update of the interface is running.", printed)
        # One left behind by a run that has ended does not hold the next.
        self.write(lock, "999999")
        self.assertEqual(self.run_updater()[0], 0)
        self.assertEqual(self.version(), NEW)
        self.assertFalse(os.path.exists(lock))
        code, printed = self.run_updater(T3_INTERFACE_FOLDER=os.path.join(self.home, "missing"))
        self.assertEqual(code, 1)
        self.assertIn("There is no interface folder", printed)


if __name__ == "__main__":
    unittest.main()
