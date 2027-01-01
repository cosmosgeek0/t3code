#!/usr/bin/python3 -I
"""Puts the build of this interface that matches the installed T3 Code in place.

A T3 update replaces the app, and an interface folder built for the version before goes stale.
GitHub builds this repository's interface for each official version, with the Ember helper and
this file inside (.github/workflows/custom-build-interface.yml). This file finds the build for
one version, checks it, and swaps it with the interface folder in one move. The folder it
replaces is kept, so going back is one move too.

The interface runs it through T3's terminal: ahead of time, as soon as T3 says an update to
another version is waiting, and again when it finds itself in a T3 it was not built for. By hand:

  interface_update.py            fetch the build for the installed T3 and put it in place
  interface_update.py prepare    fetch and check it, and leave it staged beside the folder
  interface_update.py apply      put the staged build in place
  interface_update.py rollback   put the folder kept from before back
  interface_update.py status     say what is in place, staged and kept

The interface folder is ~/.agents/t3-interface. Beside it lie .staged (a checked build waiting),
.previous (the folder replaced last) and .updating (held while this runs). What it is doing is
written to interface-update.json in the folder, where the interface reads it and shows it. While
it waits for GitHub it writes the time again and again, so a run that died is told from one that
is still at work. The states it writes:

  working   looking for the build, or waiting for GitHub to make it
  ready     a checked build for that version is staged
  current   the folder already holds that version
  applied   the staged build was put in place
  unfit     GitHub could not build the interface for that version: a change does not fit
  failed    anything else went wrong (no network, no sign-in); trying again later may work

The build is fetched with the GitHub sign-in T3 keeps on this Mac. It is read when needed, sent
to api.github.com and nowhere else, and never printed or stored. Python 3.9 standard library.

Settings from the environment, all optional: T3_INTERFACE_MODE (as above), T3_INTERFACE_VERSION
(the T3 version to match; by hand it is read from the installed app), T3_INTERFACE_FOLDER, and
for tests T3_INTERFACE_API, T3_INTERFACE_REPO, T3_INTERFACE_BRANCH, T3_INTERFACE_TOKEN_FILE,
T3_INTERFACE_WAIT and T3_INTERFACE_POLL in seconds.
"""
import ctypes
import hashlib
import io
import json
import os
import plistlib
import re
import shutil
import sys
import tarfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile

WORKFLOW = ".github/workflows/custom-build-interface.yml"
APPS = ("/Applications/T3 Code (Nightly).app", "/Applications/T3 Code.app")
TOKEN_FILE = "~/.t3/userdata/secrets/source-control-Z2l0aHVi-dG9rZW5z-Z2l0aHViLmNvbQ.bin"
VERSION = re.compile(r"[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?")
ARCHIVE = "t3-interface.tar.gz"
ROOT = "t3-interface"
STATUS = "interface-update.json"
MAX_BYTES = 600 * 1024 * 1024
# Events a build of the branch itself comes from. A pull request's run is anyone's.
TRUSTED_EVENTS = ("push", "workflow_dispatch")


class Failure(Exception):
    """Why the interface was left as it is, in words for the person reading."""


class Unfit(Failure):
    """GitHub tried to build the interface for a version and could not."""

    def __init__(self, version, url):
        super().__init__(
            f"GitHub could not build the interface for T3 Code {version}: "
            f"an official change does not fit one of ours. {url}".strip()
        )
        self.url = url


class Settings:
    def __init__(self, environment):
        get = environment.get
        self.folder = os.path.abspath(os.path.expanduser(get("T3_INTERFACE_FOLDER") or "~/.agents/t3-interface"))
        self.api = (get("T3_INTERFACE_API") or "https://api.github.com").rstrip("/")
        self.repo = get("T3_INTERFACE_REPO") or "cosmosgeek0/t3code"
        self.branch = get("T3_INTERFACE_BRANCH") or "custom"
        self.token_file = os.path.expanduser(get("T3_INTERFACE_TOKEN_FILE") or TOKEN_FILE)
        self.wait = float(get("T3_INTERFACE_WAIT") or 15 * 60)
        self.poll = float(get("T3_INTERFACE_POLL") or 15)
        self.told = None
        self.staged = self.folder + ".staged"
        self.previous = self.folder + ".previous"
        self.lock = self.folder + ".updating"


def say(line):
    try:
        print(line, flush=True)
    except (OSError, ValueError):
        pass


def built_for(folder):
    """The T3 version the interface in `folder` was built for, or None when it does not say."""
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as handle:
            version = json.load(handle).get("version")
    except (OSError, ValueError, AttributeError):
        return None
    return version if isinstance(version, str) and VERSION.fullmatch(version) else None


def installed_version():
    for app in APPS:
        try:
            with open(os.path.join(app, "Contents", "Info.plist"), "rb") as handle:
                version = plistlib.load(handle).get("CFBundleShortVersionString")
        except (OSError, ValueError):
            continue
        if isinstance(version, str) and VERSION.fullmatch(version):
            return version
    raise Failure("T3 Code was not found in Applications, so there is no version to match.")


def built_without(folder):
    """The features the interface in `folder` was built without, as its build names them."""
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as handle:
            off = json.load(handle).get("off")
    except (OSError, ValueError, AttributeError):
        return []
    names = [entry.get("feature") for entry in off if isinstance(entry, dict)] if isinstance(off, list) else []
    return [name[:200] for name in names if isinstance(name, str) and name]


def without(features):
    return f" It was built without: {'; '.join(features)}." if features else ""


def report(settings, version, state, message, **more):
    """Says where things stand, here and in the file the interface reads."""
    say(message)
    settings.told = {"version": version, "state": state, "message": message, **more}
    write_status(settings)


def write_status(settings):
    """Writes what was last said with the time of now: proof that this run is alive."""
    if not settings.told:
        return
    status = {**settings.told, "time": int(time.time())}
    try:
        temporary = os.path.join(settings.folder, STATUS + ".new")
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump(status, handle)
        os.replace(temporary, os.path.join(settings.folder, STATUS))
    except OSError:
        pass


class NoRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_):
        return None


def github(settings, path, body=None):
    """One request to GitHub's API with T3's sign-in: the status, headers and answer."""
    try:
        with open(settings.token_file, encoding="utf-8") as handle:
            token = handle.read().strip()
    except OSError:
        token = ""
    if not token:
        raise Failure("T3 has no GitHub sign-in on this Mac, and fetching the build needs one.")
    # The address can be set for tests, and then only to this computer.
    if urllib.parse.urlsplit(settings.api).hostname not in ("api.github.com", "127.0.0.1"):
        raise Failure("T3's GitHub sign-in is sent to api.github.com and nowhere else.")
    request = urllib.request.Request(
        settings.api + path,
        data=None if body is None else json.dumps(body).encode("utf-8"),
        method="GET" if body is None else "POST",
        headers={
            "Authorization": "Bearer " + token,
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "t3-interface-update",
        },
    )
    try:
        # A redirect is not followed here: it would carry the sign-in to another address.
        with urllib.request.build_opener(NoRedirects).open(request, timeout=60) as response:
            return response.status, response.headers, response.read()
    except urllib.error.HTTPError as answer:
        with answer:
            return answer.code, answer.headers, answer.read()
    except (OSError, ValueError):
        # The failure can hold the request and its sign-in, so only its kind is passed on.
        raise Failure("GitHub could not be reached.") from None


def asked(settings, path):
    status, _, answer = github(settings, path)
    if status in (401, 403):
        raise Failure("GitHub refused T3's sign-in for this repository's builds.")
    if status != 200:
        raise Failure(f"GitHub answered {status} when asked for the builds.")
    try:
        return json.loads(answer)
    except ValueError:
        raise Failure("GitHub's answer could not be read.") from None


def find_build(settings, version):
    """The newest build for `version` that this repository's own branch made, or None."""
    name = urllib.parse.quote(f"t3-interface-{version}")
    listed = asked(settings, f"/repos/{settings.repo}/actions/artifacts?name={name}&per_page=30")
    found = [a for a in listed.get("artifacts", []) if isinstance(a, dict) and not a.get("expired")]
    for artifact in sorted(found, key=lambda a: str(a.get("created_at")), reverse=True):
        run = artifact.get("workflow_run") or {}
        # Anyone may open a pull request whose run uploads a build of this name. Only a run of
        # this repository, on its own branch, from the build workflow, counts.
        if run.get("head_branch") != settings.branch or run.get("repository_id") != run.get("head_repository_id"):
            continue
        detail = asked(settings, f"/repos/{settings.repo}/actions/runs/{run.get('id')}")
        if (
            detail.get("path") == WORKFLOW
            and detail.get("event") in TRUSTED_EVENTS
            and detail.get("conclusion") == "success"
            and detail.get("head_branch") == settings.branch
            and (detail.get("repository") or {}).get("full_name") == settings.repo
            and (detail.get("head_repository") or {}).get("full_name") == settings.repo
        ):
            return artifact
    return None


def runs_for(settings, version):
    """This version's builds of the branch as it is now, newest first."""
    workflow = urllib.parse.quote(os.path.basename(WORKFLOW))
    branch = urllib.parse.quote(settings.branch, safe="")
    head = (asked(settings, f"/repos/{settings.repo}/git/ref/heads/{settings.branch}").get("object") or {}).get("sha")
    runs = asked(settings, f"/repos/{settings.repo}/actions/workflows/{workflow}/runs?branch={branch}&per_page=30")
    # The build names its run after the version it is for.
    return [
        run
        for run in runs.get("workflow_runs", [])
        if isinstance(run, dict) and head and run.get("head_sha") == head and version in str(run.get("display_title"))
    ]


def build_on_github(settings, version):
    """Has GitHub build `version` and waits for the build, a bounded time."""
    runs = runs_for(settings, version)
    # A commit that could not be built is not built again: only a new commit can change that.
    for run in runs:
        if run.get("status") == "completed" and run.get("conclusion") != "success":
            raise Unfit(version, str(run.get("html_url") or ""))
    if not runs:
        workflow = urllib.parse.quote(os.path.basename(WORKFLOW))
        status, _, _ = github(
            settings,
            f"/repos/{settings.repo}/actions/workflows/{workflow}/dispatches",
            {"ref": settings.branch, "inputs": {"version": version}},
        )
        if status != 204:
            raise Failure(
                f"There is no build for T3 Code {version} yet, and GitHub would not start one (answer {status})."
            )
    report(
        settings,
        version,
        "working",
        f"GitHub is building the interface for T3 Code {version}. This takes some minutes.",
    )
    deadline = time.time() + settings.wait
    while time.time() < deadline:
        time.sleep(settings.poll)
        write_status(settings)
        artifact = find_build(settings, version)
        if artifact:
            return artifact
        for run in runs_for(settings, version):
            if run.get("status") == "completed" and run.get("conclusion") != "success":
                raise Unfit(version, str(run.get("html_url") or ""))
    raise Failure(f"GitHub did not finish a build for T3 Code {version} in time.")


def download(settings, artifact, target):
    """Fetches the build's archive into `target`, checked against what GitHub says it holds."""
    status, headers, _ = github(settings, f"/repos/{settings.repo}/actions/artifacts/{artifact.get('id')}/zip")
    location = headers.get("Location")
    if status != 302 or not location:
        raise Failure(f"GitHub would not hand out the build (answer {status}).")
    digest = hashlib.sha256()
    size = 0
    try:
        # GitHub stores builds elsewhere and signs the address. T3's sign-in does not go there.
        request = urllib.request.Request(location, headers={"User-Agent": "t3-interface-update"})
        with urllib.request.urlopen(request, timeout=120) as response, open(target, "wb") as out:
            while True:
                chunk = response.read(1 << 20)
                if not chunk:
                    break
                size += len(chunk)
                if size > MAX_BYTES:
                    raise Failure("The build is larger than any interface could be.")
                digest.update(chunk)
                out.write(chunk)
    except (OSError, ValueError):
        raise Failure("The build could not be downloaded.") from None
    expected = artifact.get("digest")
    if isinstance(expected, str) and expected != "sha256:" + digest.hexdigest():
        raise Failure("The downloaded build is not the one GitHub made: its checksum differs.")


def unpack(archive, version, into):
    """Checks the downloaded build and unpacks it into the folder `into`."""
    try:
        with zipfile.ZipFile(archive) as bundle:
            packed = bundle.read(ARCHIVE)
            checksum = bundle.read(ARCHIVE + ".sha256").decode("ascii", "replace").split()[0]
    except (KeyError, IndexError, OSError, zipfile.BadZipFile):
        raise Failure("The downloaded build is not an interface build.") from None
    if hashlib.sha256(packed).hexdigest() != checksum:
        raise Failure("The downloaded build is damaged: its checksum differs.")
    try:
        with tarfile.open(fileobj=io.BytesIO(packed), mode="r:gz") as tar:
            for member in tar:
                parts = member.name.split("/")
                # Only plain files and folders, all inside the interface folder.
                if parts[0] != ROOT or ".." in parts or member.name.startswith("/") or not (member.isfile() or member.isdir()):
                    raise Failure("The downloaded build holds something that is not an interface file.")
                path = os.path.join(into, *parts[1:])
                if member.isdir():
                    os.makedirs(path, exist_ok=True)
                    continue
                os.makedirs(os.path.dirname(path), exist_ok=True)
                with tar.extractfile(member) as source, open(path, "wb") as out:
                    shutil.copyfileobj(source, out)
                os.chmod(path, 0o755 if member.mode & 0o100 else 0o644)
    except (OSError, tarfile.TarError, EOFError):
        raise Failure("The downloaded build could not be unpacked.") from None
    if not os.path.isfile(os.path.join(into, "index.html")) or built_for(into) != version:
        raise Failure(f"The downloaded build is not an interface for T3 Code {version}.")


def swap(one, other):
    """Exchanges two folders in one move, so neither name is ever missing."""
    if sys.platform == "darwin":
        rename = ctypes.CDLL(None, use_errno=True).renamex_np
        rename.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
        # 2 is RENAME_SWAP.
        if rename(os.fsencode(one), os.fsencode(other), 2) == 0:
            return
        raise Failure(f"The folders could not be exchanged (error {ctypes.get_errno()}).")
    aside = other + ".aside"
    os.rename(other, aside)
    os.rename(one, other)
    os.rename(aside, one)


def prepare(settings, version):
    """Leaves a checked build for `version` staged beside the folder. True when one is needed."""
    if built_for(settings.folder) == version:
        report(settings, version, "current", f"The interface already matches T3 Code {version}.")
        return False
    if built_for(settings.staged) == version and os.path.isfile(os.path.join(settings.staged, "index.html")):
        ready(settings, version)
        return True
    report(settings, version, "working", f"Looking for the interface built for T3 Code {version}.")
    artifact = find_build(settings, version) or build_on_github(settings, version)
    fetching = f"{settings.folder}.fetching-{os.getpid()}"
    shutil.rmtree(fetching, ignore_errors=True)
    os.makedirs(os.path.join(fetching, "unpacked"))
    try:
        download(settings, artifact, os.path.join(fetching, "build.zip"))
        unpack(os.path.join(fetching, "build.zip"), version, os.path.join(fetching, "unpacked"))
        shutil.rmtree(settings.staged, ignore_errors=True)
        os.rename(os.path.join(fetching, "unpacked"), settings.staged)
    finally:
        shutil.rmtree(fetching, ignore_errors=True)
    ready(settings, version)
    return True


def ready(settings, version):
    off = built_without(settings.staged)
    report(
        settings,
        version,
        "ready",
        f"The interface for T3 Code {version} is ready to put in place.{without(off)}",
        off=off,
    )


def apply(settings, wanted=None):
    """Puts the staged build in place and keeps the folder it replaces."""
    version = built_for(settings.staged)
    if not version or not os.path.isfile(os.path.join(settings.staged, "index.html")):
        raise Failure("No checked build is waiting to be put in place.")
    if wanted and wanted != version:
        raise Failure(f"The build that is waiting is for T3 Code {version}, not {wanted}.")
    swap(settings.staged, settings.folder)
    # What was in place is now under the staged name; it becomes the folder kept from before.
    old = f"{settings.previous}.old-{os.getpid()}"
    if os.path.lexists(settings.previous):
        os.rename(settings.previous, old)
    os.rename(settings.staged, settings.previous)
    shutil.rmtree(old, ignore_errors=True)
    off = built_without(settings.folder)
    report(
        settings,
        version,
        "applied",
        f"The interface for T3 Code {version} is in place. The one before is kept.{without(off)}",
        off=off,
    )


def rollback(settings):
    if not os.path.isfile(os.path.join(settings.previous, "index.html")):
        raise Failure("No folder from before is kept to go back to.")
    swap(settings.previous, settings.folder)
    version = built_for(settings.folder)
    report(settings, version, "applied", f"The interface from before is back in place ({version or 'no version named'}).")


def status(settings):
    for label, folder in (("In place", settings.folder), ("Staged", settings.staged), ("Kept from before", settings.previous)):
        here = os.path.isfile(os.path.join(folder, "index.html"))
        say(f"{label}: {built_for(folder) or 'no version named' if here else 'nothing'}")
    try:
        with open(os.path.join(settings.folder, STATUS), encoding="utf-8") as handle:
            told = json.load(handle)
        ago = max(0, int(time.time() - told["time"]))
        say(f"Last said, {ago} seconds ago, about {told['version']}: {told['state']}. {told['message']}")
    except (OSError, ValueError, KeyError, TypeError):
        say("Nothing said yet.")


def alone(settings):
    """Holds the folder for this run; another run that is still alive keeps it."""
    try:
        with open(settings.lock, encoding="ascii") as handle:
            os.kill(int(handle.read().strip()), 0)
        raise Failure("Another update of the interface is running.")
    except (OSError, ValueError):
        pass
    with open(settings.lock, "w", encoding="ascii") as handle:
        handle.write(str(os.getpid()))


def main(arguments, environment):
    settings = Settings(environment)
    mode = (arguments[0] if arguments else environment.get("T3_INTERFACE_MODE") or "update").strip()
    version = (environment.get("T3_INTERFACE_VERSION") or "").strip()
    if mode == "status":
        status(settings)
        return 0
    if mode not in ("update", "prepare", "apply", "rollback"):
        say("Use one of: update (the default), prepare, apply, rollback, status.")
        return 2
    try:
        if not os.path.isfile(os.path.join(settings.folder, "index.html")):
            raise Failure(f"There is no interface folder at {settings.folder}.")
        alone(settings)
    except Failure as failure:
        say(str(failure))
        return 1
    try:
        if mode in ("update", "prepare"):
            version = version or installed_version()
            if not VERSION.fullmatch(version):
                raise Failure("That is not a T3 Code version.")
            if prepare(settings, version) and mode == "update":
                apply(settings, version)
        elif mode == "apply":
            apply(settings, version or None)
        else:
            rollback(settings)
        return 0
    except Unfit as unfit:
        report(settings, version, "unfit", f"The interface was left as it is. {unfit}", url=unfit.url)
        return 1
    except Failure as failure:
        report(settings, version or built_for(settings.staged), "failed", f"The interface was left as it is. {failure}")
        return 1
    finally:
        try:
            os.remove(settings.lock)
        except OSError:
            pass


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
