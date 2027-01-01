"""Tests for the list of touch points, in a repository made for each test.

Run with: python3 -m unittest discover -s ember
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))


class HooksTest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = os.path.realpath(folder.name)
        self.git("init", "-q", "-b", "custom")
        # Official T3 as it was, our branch with one hook, then official T3 moving on and merged.
        self.write("app.ts", "one\ntwo\nthree\n")
        self.write("other.ts", "official\n")
        self.commit("official 1")
        self.git("branch", "official")
        os.makedirs(os.path.join(self.root, "ember"))
        shutil.copy(os.path.join(HERE, "hooks.py"), os.path.join(self.root, "ember", "hooks.py"))
        self.write("ember/hooks.json", json.dumps({"hooks": [{"file": "app.ts", "lines": 1, "feature": "Ours"}]}))
        self.write("ember/off.json", "[]")
        self.write("ember/ours.ts", "export const ours = 1;\n")
        self.write("app.ts", "one\ntwo\nours();\nthree\n")
        self.commit("our change")
        self.git("checkout", "-q", "official")
        self.write("other.ts", "official, changed\n")
        self.commit("official 2")
        self.git("checkout", "-q", "custom")
        self.git("merge", "-q", "--no-ff", "-m", "Update to official T3 v1.2.3", "official")

    def git(self, *arguments):
        identity = ("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false")
        return subprocess.run(["git", "-C", self.root, *identity, *arguments], capture_output=True, text=True, check=True).stdout

    def write(self, name, text):
        with open(os.path.join(self.root, name), "w", encoding="utf-8") as handle:
            handle.write(text)

    def commit(self, message):
        self.git("add", "-A")
        self.git("commit", "-q", "-m", message)

    def hooks(self, *arguments):
        done = subprocess.run(
            [sys.executable, "-I", os.path.join(self.root, "ember", "hooks.py"), *arguments],
            capture_output=True, text=True, check=False,
        )
        return done.returncode, done.stdout + done.stderr

    def test_accepts_the_listed_hooks_and_names_every_other_change_to_an_official_file(self):
        self.assertEqual(self.hooks("check")[0], 0)
        # Our own files may change freely.
        self.write("ember/ours.ts", "export const ours = 2;\n")
        self.commit("ours")
        self.assertEqual(self.hooks("check")[0], 0)
        for change, said in (
            (("app.ts", "one\ntwo\nours();\nmore();\nthree\n"), "app.ts: 2 lines added, the list says 1"),
            (("app.ts", "one\nours();\nthree\n"), "app.ts: 1 official line(s) changed or removed"),
            (("other.ts", "official, changed\nours();\n"), "other.ts: an official file that is changed but not listed"),
            (("app.ts", "one\ntwo\nthree\n"), "app.ts: listed in ember/hooks.json but holds no line of ours"),
        ):
            self.write(*change)
            code, printed = self.hooks("check")
            self.assertEqual(code, 1, printed)
            self.assertIn(said, printed)
            self.git("checkout", "-q", "--", ".")
        # A fix to official code itself is carried under its name, and may change lines in place.
        self.write("other.ts", "official, fixed here\n")
        self.assertIn("other.ts: an official file that is changed but not listed", self.hooks("check")[1])
        hooks = {"hooks": [{"file": "app.ts", "lines": 1, "feature": "Ours"}],
                 "carried": [{"what": "Fix other", "files": ["other.ts"]}]}
        self.write("ember/hooks.json", json.dumps(hooks))
        code, printed = self.hooks("check")
        self.assertEqual(code, 0, printed)
        self.assertIn("1 hooks, and 1 official files changed in place by carried fixes", printed)
        # Once official T3 has the fix, the list says so.
        self.git("checkout", "-q", "--", "other.ts")
        self.assertIn('other.ts: listed under "Fix other" but is as official T3 has it', self.hooks("check")[1])

    def test_names_the_feature_a_switched_off_hook_takes_away_and_refuses_anything_else(self):
        self.assertEqual(self.hooks("off"), (0, "[]\n"))
        self.write("ember/off.json", json.dumps([{"file": "app.ts", "since": "1.2.4", "why": "collides"}]))
        code, printed = self.hooks("off")
        self.assertEqual((code, json.loads(printed)), (0, [{"file": "app.ts", "feature": "Ours"}]))
        # The lines stay in the repository, so the list still holds.
        self.assertEqual(self.hooks("check")[0], 0)
        self.write("ember/off.json", json.dumps([{"file": "other.ts"}]))
        code, printed = self.hooks("off")
        self.assertNotEqual(code, 0)
        self.assertIn("names files that are not hooks", printed)


if __name__ == "__main__":
    unittest.main()
