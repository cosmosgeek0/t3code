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
  interface_update.py refetch    check for a newer build and leave it in .refresh (also: check)
  interface_update.py load       only for the user's Load now button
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
  unfit     GitHub could not build the interface for that version: a change does not fit,
            and no agent could be started to fit it
  repairing an agent in a T3 chat is fitting it; the chat's id is written beside the state
  repair-failed  the agent did not get there; nothing was changed on this Mac
  failed    anything else went wrong (no network, no sign-in); trying again later may work

When a build does not fit, this starts one agent in a T3 chat of its own, with T3's command for
chats, and points it at REPAIR.md beside this file. It does that once for a version and never
again: what came of it is kept in .repairs.json beside the folder. It then waits for the build
the agent's fix produces and stages it.

The build is fetched with the GitHub sign-in T3 keeps on this Mac. It is read when needed, sent
to api.github.com and nowhere else, and never printed or stored. Python 3.9 standard library.

Settings from the environment, all optional: T3_INTERFACE_MODE (as above), T3_INTERFACE_VERSION
(the T3 version to match; by hand it is read from the installed app), T3_INTERFACE_FOLDER,
T3_INTERFACE_T3 (T3's own command, ~/.t3/bin/t3), T3_INTERFACE_CHATS (the folder of T3's chats
without a project, ~/.t3/scratch), T3_INTERFACE_AGENTS (which agents to try, in order, as a JSON
list of [provider, model] pairs), and for tests T3_INTERFACE_API, T3_INTERFACE_REPO,
T3_INTERFACE_BRANCH, T3_INTERFACE_TOKEN_FILE, and in seconds T3_INTERFACE_WAIT,
T3_INTERFACE_POLL and T3_INTERFACE_REPAIR_WAIT.
"""
import ctypes
import hashlib
import io
import json
import os
import plistlib
import re
import shlex
import shutil
import subprocess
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
# The agents asked to fit a build when the interface names none: Claude's strongest first. After
# them comes whatever model T3 starts a chat with by default.
AGENTS = (("claudeAgent", "claude-opus-5-6"), ("claudeAgent", "claude-fable-5-2"))
# What an agent is told apart from the guide: only these settings, when they are not the usual.
TOLD = ("T3_INTERFACE_FOLDER", "T3_INTERFACE_REPO", "T3_INTERFACE_BRANCH", "T3_INTERFACE_API", "T3_INTERFACE_TOKEN_FILE")
KEEP_REPAIRS = 60 * 24 * 3600


class Failure(Exception):
    """Why the interface was left as it is, in words for the person reading."""


class Unfit(Failure):
    """GitHub tried to build the interface for a version and could not."""

    def __init__(self, version, url, why=""):
        super().__init__(
            f"GitHub could not build the interface for T3 Code {version}: "
            f"an official change does not fit one of ours. {url} {why}".strip()
        )
        self.url = url


class RepairFailed(Failure):
    """An agent was started to fit the interface to a version and did not get there."""

    def __init__(self, version, thread, why):
        super().__init__(
            f"A repair agent tried to fit the interface to T3 Code {version} and did not get there. {why} "
            "Next: open the repair chat to see how far it got, then have a person or a stronger agent "
            "go on from ember/REPAIR.md in the repository."
        )
        self.thread = thread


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
        self.repair_wait = float(get("T3_INTERFACE_REPAIR_WAIT") or 3 * 3600)
        self.t3 = os.path.expanduser(get("T3_INTERFACE_T3") or "~/.t3/bin/t3")
        self.chats = os.path.expanduser(get("T3_INTERFACE_CHATS") or "~/.t3/scratch")
        self.agents = agents_named(get("T3_INTERFACE_AGENTS"))
        self.given = {name: get(name) for name in TOLD if get(name)}
        # What T3's command runs with: the account's own surroundings and nothing of this run.
        self.surroundings = {
            name: get(name)
            for name in ("HOME", "USER", "LOGNAME", "LANG", "TMPDIR", "T3CODE_HOME")
            if get(name)
        }
        self.told = None
        self.refresh = self.folder + ".refresh"
        self.staged = self.folder + ".staged"
        self.previous = self.folder + ".previous"
        self.lock = self.folder + ".updating"
        self.repairs = self.folder + ".repairs.json"


def agents_named(text):
    """The [provider, model] pairs the interface named, or the usual ones."""
    try:
        named = json.loads(text or "null")
    except ValueError:
        named = None
    pairs = [
        (pair[0], pair[1])
        for pair in (named if isinstance(named, list) else [])
        if isinstance(pair, list) and len(pair) == 2 and all(isinstance(part, str) and part for part in pair)
    ]
    return pairs[:6] or list(AGENTS)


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


def built_from(folder):
    """The commit the interface in `folder` was built from, or None when it does not say."""
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as handle:
            commit = json.load(handle).get("commit")
    except (OSError, ValueError, AttributeError):
        return None
    return commit if isinstance(commit, str) and commit else None


def built_at(folder):
    """The workflow writes UTC timestamps in the same sortable format for every build."""
    try:
        with open(os.path.join(folder, "build.json"), encoding="utf-8") as handle:
            stamp = json.load(handle).get("built")
    except (OSError, ValueError, AttributeError):
        return None
    return stamp if isinstance(stamp, str) else None


def newer_than(candidate, existing):
    commit = built_from(candidate)
    if not commit or commit == built_from(existing):
        return False
    before, after = built_at(existing), built_at(candidate)
    return not before or not after or after > before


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


def branch_head(settings):
    ref = asked(settings, f"/repos/{settings.repo}/git/ref/heads/{settings.branch}")
    return (ref.get("object") or {}).get("sha")


def runs_now(settings, head=None):
    """The builds of the branch as it is now, newest first."""
    workflow = urllib.parse.quote(os.path.basename(WORKFLOW))
    branch = urllib.parse.quote(settings.branch, safe="")
    head = head or branch_head(settings)
    runs = asked(settings, f"/repos/{settings.repo}/actions/workflows/{workflow}/runs?branch={branch}&per_page=30")
    return [run for run in runs.get("workflow_runs", []) if isinstance(run, dict) and head and run.get("head_sha") == head]


def runs_for(settings, version, head=None):
    """Those of them that were asked for `version`: the build names its run after it."""
    return [run for run in runs_now(settings, head) if run.get("display_title") == f"Interface for {version}"]


def dispatch_build(settings, version):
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


def build_on_github(settings, version):
    """Has GitHub build `version` and waits for the build, a bounded time."""
    runs = runs_for(settings, version)
    # A commit that could not be built is not built again: only a new commit can change that.
    for run in runs:
        if run.get("status") == "completed" and run.get("conclusion") != "success":
            raise Unfit(version, str(run.get("html_url") or ""))
    if not runs:
        dispatch_build(settings, version)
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
    said = time.time()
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
                # A slow line must not look like a run that died.
                if time.time() - said > 10:
                    said = time.time()
                    write_status(settings)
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


def repairs(settings):
    """What came of each repair so far, by version."""
    try:
        with open(settings.repairs, encoding="utf-8") as handle:
            kept = json.load(handle)
    except (OSError, ValueError):
        return {}
    return {
        version: record
        for version, record in (kept.items() if isinstance(kept, dict) else [])
        if isinstance(record, dict) and isinstance(record.get("thread"), str) and isinstance(record.get("time"), (int, float))
    }


def keep_repair(settings, version, record):
    kept = {v: r for v, r in repairs(settings).items() if time.time() - r["time"] < KEEP_REPAIRS}
    kept[version] = record
    temporary = settings.repairs + ".new"
    with open(temporary, "w", encoding="utf-8") as handle:
        json.dump(kept, handle)
    os.replace(temporary, settings.repairs)


def t3(settings, *arguments, text=None):
    """Runs T3's own command for chats: its exit code and everything it printed."""
    try:
        done = subprocess.run(
            [settings.t3, "thread", *arguments],
            input=text,
            capture_output=True,
            text=True,
            timeout=180,
            env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", **settings.surroundings},
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        raise Failure("T3's own command did not answer.") from None
    return done.returncode, done.stdout.strip(), (done.stderr.strip() or done.stdout.strip())


def updater_command(settings, version, mode):
    """This program as an agent has to run it, with the settings this run was given."""
    named = {**settings.given, "T3_INTERFACE_VERSION": version}
    settings_text = " ".join(f"{name}={shlex.quote(value)}" for name, value in sorted(named.items()))
    return f"env {settings_text} /usr/bin/python3 -I {shlex.quote(os.path.abspath(__file__))} {mode}"


def repair_task(settings, version, url):
    guide = os.path.join(os.path.dirname(os.path.abspath(__file__)), "REPAIR.md")
    return f"""You are the repair agent for the custom T3 Code interface on this Mac. Nobody is watching. Work on your own until it is done or you are sure it cannot be done.

The interface could not be built for T3 Code {version}: an official change does not fit one of this repository's own changes, or the build failed for another reason.

Read the guide first and follow it exactly: {guide}
(It is also ember/REPAIR.md in the repository, on the branch named below.)

The facts of this repair:
- T3 Code version to fit: {version}
- Repository: https://github.com/{settings.repo}
- Branch the interface is built from: {settings.branch}
- The build that failed: {url or "not known; find it in the repository's Actions"}
- To see where the updater stands: {updater_command(settings, version, "status")}
- To have the updater fetch the build once it exists: {updater_command(settings, version, "prepare")}

Your work is done when the first command says "Staged: {version}". Work only inside this chat's own folder, which is your current directory, and delete everything you put there before you finish. End with a short plain report: what did not fit, what you changed, and whether the build is staged.
"""


def start_agent(settings, version, url):
    """Starts one agent in a T3 chat of its own to fit the build: the chat's id and who it is."""
    if not (os.path.isfile(settings.t3) and os.access(settings.t3, os.X_OK)):
        raise Failure(f"T3's own command was not found at {settings.t3}.")
    if not os.path.isdir(settings.chats):
        raise Failure(f"T3's folder for chats without a project was not found at {settings.chats}.")
    task = repair_task(settings, version, url)
    waiting = [*settings.agents, (None, None)]
    tried, said = set(), ""
    while waiting:
        provider, model = waiting.pop(0)
        if (provider, model) in tried:
            continue
        tried.add((provider, model))
        choice = ["--provider", provider, "--model", model] if provider else []
        title = f"Fit the interface to T3 Code {version}"
        code, printed, said = t3(settings, "start", settings.chats, "-", "--title", title, "--json", *choice, text=task)
        try:
            thread = json.loads(printed).get("threadId") if code == 0 else None
        except (ValueError, AttributeError):
            thread = None
        if isinstance(thread, str) and thread:
            return thread, f"{provider} with {model}" if provider else "T3's default model"
        # T3 names the models a provider has when it does not have the one asked for.
        offered = re.search(r"Advertised models: ([^\n]*)", said)
        if provider and offered:
            slugs = [slug.strip(" .") for slug in offered.group(1).split(" and ")[0].split(",")]
            for wanted in ("opus", "fable"):
                better = next((slug for slug in slugs if wanted in slug.lower()), None)
                if better:
                    waiting.insert(0, (provider, better))
                    break
    raise Failure(f"No agent could be started to fit it. T3 said: {said.splitlines()[-1][:300] if said else 'nothing'}")


def chat(settings, thread):
    """Where an agent's chat stands: whether it still works, waits for an answer, and its last words."""
    code, printed, _ = t3(settings, "show", thread, "--json", "--messages", "1")
    try:
        shown = json.loads(printed) if code == 0 else None
        about = shown["thread"]
    except (ValueError, KeyError, TypeError):
        return None
    words = [m.get("text") for m in shown.get("messages") or [] if isinstance(m, dict) and m.get("role") == "assistant"]
    return {
        "working": about.get("status") == "running" or bool(about.get("activeRunId")),
        "asking": bool(about.get("pendingRequestCount")),
        "words": " ".join(str(words[-1]).split())[:200] if words else "",
    }


def follow_repair(settings, version, record):
    """Waits for the build an agent's fix produces; it is the agent's whole proof of success."""
    thread = record["thread"]
    deadline = record["time"] + settings.repair_wait
    unread = 0
    while True:
        artifact = find_build(settings, version)
        if artifact:
            keep_repair(settings, version, {**record, "result": "ready"})
            return artifact
        now = chat(settings, thread)
        unread = 0 if now else unread + 1
        # A fix that was pushed is built under the branch's own name, not the version's.
        building = any(run.get("status") != "completed" for run in runs_now(settings))
        if now and not now["working"] and not building:
            why = f"Its last words: {now['words']}" if now["words"] else "It ended without a word."
        elif time.time() > deadline:
            why = "It did not finish in time."
        elif unread >= 5:
            raise Failure("The repair chat could not be read. It is looked at again later.")
        else:
            asking = bool(now and now["asking"])
            report(
                settings,
                version,
                "repairing",
                f"A repair agent ({record.get('agent', 'in T3')}) is fitting the interface to T3 Code {version}."
                + (" It is waiting for an answer in its chat." if asking else ""),
                thread=thread,
                asking=asking,
            )
            # Slower than a build is followed: each look starts T3's command once.
            time.sleep(settings.poll * 3)
            continue
        keep_repair(settings, version, {**record, "result": "failed", "why": why})
        raise RepairFailed(version, thread, why)


def repair(settings, version, unfit):
    """Has an agent fit the build, once for a version: the build that comes of it."""
    record = repairs(settings).get(version)
    if record and record.get("result") == "failed":
        raise RepairFailed(version, record["thread"], str(record.get("why", "")))
    if not record:
        try:
            thread, agent = start_agent(settings, version, unfit.url)
        except Failure as failure:
            raise Unfit(version, unfit.url, str(failure)) from None
        record = {"thread": thread, "time": int(time.time()), "result": "running", "agent": agent, "url": unfit.url}
        keep_repair(settings, version, record)
        say(f"Started a repair agent ({agent}) in the T3 chat {thread}.")
    return follow_repair(settings, version, record)


def prepare(settings, version):
    """Leaves a checked build for `version` staged beside the folder. True when one is needed."""
    if built_for(settings.folder) == version:
        report(settings, version, "current", f"The interface already matches T3 Code {version}.")
        return False
    staged = built_for(settings.staged) == version and os.path.isfile(os.path.join(settings.staged, "index.html"))
    artifact = None
    if staged:
        # What waits may have been built before a fix or a repair reached the branch. A newer
        # build replaces it; when GitHub cannot be asked, what waits is still good.
        try:
            artifact = find_build(settings, version)
        except Failure:
            artifact = None
        newer = (artifact or {}).get("workflow_run", {}).get("head_sha")
        if not newer or built_from(settings.staged) in (None, newer):
            ready(settings, version)
            return True
    report(settings, version, "working", f"Looking for the interface built for T3 Code {version}.")
    artifact = artifact or find_build(settings, version)
    if not artifact:
        record = repairs(settings).get(version)
        if record and record.get("result") == "running":
            # A repair that was under way when this program last ended is taken up again.
            artifact = follow_repair(settings, version, record)
        else:
            try:
                artifact = build_on_github(settings, version)
            except Unfit as unfit:
                artifact = repair(settings, version, unfit)
    report(settings, version, "working", f"Fetching the interface built for T3 Code {version}.")
    stage(settings, version, artifact, settings.staged)
    ready(settings, version)
    return True


def refetch(settings, version):
    """Ask once for a missing build. Never wait for it or start a repair."""
    if built_for(settings.folder) != version:
        raise Failure("The interface does not match the running T3.")
    artifact = find_build(settings, version)
    commit = (artifact or {}).get("workflow_run", {}).get("head_sha")
    head = branch_head(settings)
    if not head:
        return
    if commit != head:
        # A run of any outcome is enough. GitHub may take time to list a dispatch,
        # and a refused dispatch may never appear. Remember the attempt across restarts.
        key = hashlib.sha256(json.dumps([settings.repo, settings.branch, head, version]).encode()).hexdigest()
        requests = settings.folder + ".requests"
        attempt = os.path.join(requests, key)
        if os.path.exists(attempt) or runs_for(settings, version, head):
            return
        # A same-version fix is optional. Whatever goes wrong here, keep both waiting builds
        # and notices intact.
        try:
            os.makedirs(requests, exist_ok=True)
            # Only the newest request is worth remembering.
            for name in os.listdir(requests):
                if name != key:
                    os.remove(os.path.join(requests, name))
            with open(attempt, "x", encoding="utf-8") as handle:
                handle.write(f"{version} {head}\n")
        except OSError:
            return
        try:
            dispatch_build(settings, version)
        except Failure:
            # GitHub refused, as it does while Actions is switched off for the repository.
            # Forget the attempt, so the next check asks again.
            try:
                os.remove(attempt)
            except OSError:
                pass
        return
    current = built_from(settings.folder)
    if (built_for(settings.refresh) != version or not newer_than(settings.refresh, settings.folder)
            or not os.path.isfile(os.path.join(settings.refresh, "index.html"))):
        shutil.rmtree(settings.refresh, ignore_errors=True)
    if commit and commit == current:
        shutil.rmtree(settings.refresh, ignore_errors=True)
    elif commit and (commit != built_from(settings.refresh) or
                     not os.path.isfile(os.path.join(settings.refresh, "index.html"))):
        stage(settings, version, artifact, settings.refresh)


def stage(settings, version, artifact, destination):
    fetching = f"{settings.folder}.fetching-{os.getpid()}"
    shutil.rmtree(fetching, ignore_errors=True)
    os.makedirs(os.path.join(fetching, "unpacked"))
    try:
        download(settings, artifact, os.path.join(fetching, "build.zip"))
        unpack(os.path.join(fetching, "build.zip"), version, os.path.join(fetching, "unpacked"))
        folder = os.path.join(fetching, "unpacked")
        if destination == settings.refresh:
            commit = built_from(folder)
            if not commit or commit != artifact["workflow_run"].get("head_sha"):
                raise Failure("The downloaded build does not identify the expected commit.")
            if not newer_than(folder, settings.folder) or not newer_than(folder, destination):
                return
        if os.path.exists(destination):
            swap(folder, destination)
        else:
            os.rename(folder, destination)
    finally:
        shutil.rmtree(fetching, ignore_errors=True)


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
    if version == built_for(settings.folder):
        raise Failure("Only Load now can replace a matching interface.")
    replace(settings, settings.staged)
    shutil.rmtree(settings.refresh, ignore_errors=True)
    off = built_without(settings.folder)
    report(
        settings,
        version,
        "applied",
        f"The interface for T3 Code {version} is in place. The one before is kept.{without(off)}",
        off=off,
    )


def load(settings, version):
    if (built_for(settings.folder) != version or built_for(settings.refresh) != version
            or not newer_than(settings.refresh, settings.folder)
            or not os.path.isfile(os.path.join(settings.refresh, "index.html"))):
        raise Failure("No newer interface is waiting for this T3.")
    # The next T3 update may already be ready. Keep its notice and original timestamp.
    notice = os.path.join(settings.folder, STATUS)
    if os.path.isfile(notice):
        shutil.copyfile(notice, os.path.join(settings.refresh, STATUS))
    replace(settings, settings.refresh)


def replace(settings, source):
    swap(source, settings.folder)
    # What was in place is now under the staged name; it becomes the folder kept from before.
    old = f"{settings.previous}.old-{os.getpid()}"
    if os.path.lexists(settings.previous):
        os.rename(settings.previous, old)
    os.rename(source, settings.previous)
    shutil.rmtree(old, ignore_errors=True)


def rollback(settings):
    if not os.path.isfile(os.path.join(settings.previous, "index.html")):
        raise Failure("No folder from before is kept to go back to.")
    swap(settings.previous, settings.folder)
    shutil.rmtree(settings.refresh, ignore_errors=True)
    version = built_for(settings.folder)
    report(settings, version, "applied", f"The interface from before is back in place ({version or 'no version named'}).")


def status(settings):
    for label, folder in (
        ("In place", settings.folder),
        ("Staged", settings.staged),
        ("Refresh", settings.refresh),
        ("Kept from before", settings.previous),
    ):
        here = os.path.isfile(os.path.join(folder, "index.html"))
        say(f"{label}: {built_for(folder) or 'no version named' if here else 'nothing'}")
    try:
        with open(os.path.join(settings.folder, STATUS), encoding="utf-8") as handle:
            told = json.load(handle)
        ago = max(0, int(time.time() - told["time"]))
        say(f"Last said, {ago} seconds ago, about {told['version']}: {told['state']}. {told['message']}")
    except (OSError, ValueError, KeyError, TypeError):
        say("Nothing said yet.")
    for version, record in repairs(settings).items():
        say(f"Repair for {version}: {record.get('result')}, by {record.get('agent')}, in the T3 chat {record['thread']}.")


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
    if mode not in ("update", "prepare", "apply", "rollback", "refetch", "check", "load"):
        say("Use one of: update (the default), prepare, apply, rollback, refetch, check, load, status.")
        return 2
    try:
        if not os.path.isfile(os.path.join(settings.folder, "index.html")):
            raise Failure(f"There is no interface folder at {settings.folder}.")
        alone(settings)
    except Failure as failure:
        say(str(failure))
        return 1
    try:
        if mode in ("update", "prepare", "refetch", "check", "load"):
            version = version or installed_version()
            if not VERSION.fullmatch(version):
                raise Failure("That is not a T3 Code version.")
            if mode in ("check", "refetch"):
                refetch(settings, version)
            elif mode == "load":
                load(settings, version)
            elif prepare(settings, version) and mode == "update":
                apply(settings, version)
        elif mode == "apply":
            apply(settings, version or None)
        else:
            rollback(settings)
        return 0
    except Unfit as unfit:
        report(settings, version, "unfit", f"The interface was left as it is. {unfit}", url=unfit.url)
        return 1
    except RepairFailed as failed:
        report(settings, version, "repair-failed", f"The interface was left as it is. {failed}", thread=failed.thread)
        return 1
    except Failure as failure:
        if mode in ("check", "refetch", "load"):
            say(str(failure))
            return 1
        report(settings, version or built_for(settings.staged), "failed", f"The interface was left as it is. {failure}")
        return 1
    finally:
        try:
            os.remove(settings.lock)
        except OSError:
            pass


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:], os.environ))
