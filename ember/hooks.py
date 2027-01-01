#!/usr/bin/python3 -I
"""Holds this repository to its list of touch points with official T3 Code, ember/hooks.json.

  hooks.py check [official-commit]   fails when an official file is changed in any way the list
                                     does not name: another file, or for a hook more lines or
                                     a removed line
  hooks.py off                       prints, as JSON, the hooks ember/off.json switches off

The official commit is by default the one the newest "Update to official T3 v..." merge brought
in. A hook in ember/off.json is left out of builds, so that everything else can be built while
that one does not fit; the lines themselves stay in the repository. Python 3.9 standard library.
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def git(*arguments):
    return subprocess.run(
        ["git", "-C", os.path.dirname(HERE), *arguments], capture_output=True, text=True, check=True
    ).stdout


def listed():
    with open(os.path.join(HERE, "hooks.json"), encoding="utf-8") as handle:
        return {hook["file"]: hook for hook in json.load(handle)["hooks"]}


def carried():
    """The official files changed in place by a fix carried here, each with the fix's name."""
    with open(os.path.join(HERE, "hooks.json"), encoding="utf-8") as handle:
        fixes = json.load(handle).get("carried", [])
    return {path: fix["what"] for fix in fixes for path in fix["files"]}


def off():
    """The hooks left out of builds, each with the feature that is off while it is."""
    with open(os.path.join(HERE, "off.json"), encoding="utf-8") as handle:
        entries = json.load(handle)
    hooks = listed()
    unknown = [entry.get("file") for entry in entries if entry.get("file") not in hooks]
    if unknown:
        raise SystemExit(f"ember/off.json names files that are not hooks: {unknown}")
    return [{"file": entry["file"], "feature": hooks[entry["file"]]["feature"]} for entry in entries]


def official():
    merge = git("log", "--first-parent", "--grep=^Update to official T3 v", "-1", "--format=%H").strip()
    if not merge:
        raise SystemExit("This branch does not say which official T3 Code version it contains.")
    return git("rev-parse", f"{merge}^2").strip()


def check(base):
    """What does not agree with the list: one line for each, or nothing."""
    hooks = listed()
    fixes = carried()
    wrong = []
    changed = {}
    # Against the files as they are now, so that it can be asked before a commit.
    for line in git("diff", "--numstat", "--diff-filter=M", base).splitlines():
        added, removed, path = line.split("\t")
        changed[path] = (added, removed)
    for path, (added, removed) in sorted(changed.items()):
        hook = hooks.get(path)
        if path in fixes:
            continue
        if hook is None:
            wrong.append(f"{path}: an official file that is changed but not listed in ember/hooks.json")
        elif removed != "0":
            wrong.append(f"{path}: {removed} official line(s) changed or removed; a hook only adds lines")
        elif added != str(hook["lines"]):
            wrong.append(f"{path}: {added} lines added, the list says {hook['lines']}")
    for path in sorted(set(hooks) - set(changed)):
        wrong.append(f"{path}: listed in ember/hooks.json but holds no line of ours")
    for path in sorted(set(fixes) - set(changed)):
        wrong.append(f"{path}: listed under \"{fixes[path]}\" but is as official T3 has it; take it off the list")
    return wrong


def main(arguments):
    if arguments[:1] == ["off"]:
        print(json.dumps(off()))
        return 0
    if arguments[:1] == ["check"]:
        wrong = check(arguments[1] if len(arguments) > 1 else official())
        for line in wrong:
            print(line)
        told = f"{len(listed())} hooks, and {len(carried())} official files changed in place by carried fixes"
        print(f"The touch points with official T3 Code are as listed: {told}." if not wrong else "Fix these or correct ember/hooks.json.")
        return 1 if wrong else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
