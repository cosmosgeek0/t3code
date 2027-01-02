"""Use an isolated inbox. Never read a real thread or provider setting."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stderr, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
import time
import unittest
import uuid


class ReferenceTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        spec = importlib.util.spec_from_file_location("reference", Path(__file__).with_name("reference.py"))
        self.reader = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.reader)
        self.reader._INBOX = self.root
        self.tid = "thread:delegated-task:test/a"

    def store(self, text, age=0, recipient=None):
        digest = hashlib.sha256(self.tid.encode()).hexdigest()
        dest = self.root / f"{digest}.{int((time.time()-age)*1000)}.{uuid.uuid4()}.json"
        dest.write_text(json.dumps(dict(version=1, recipient=recipient or self.tid,
                                           source="A", kind="selection", text=text), ensure_ascii=False))
        return dest

    def test_once_in_order_and_only_for_target(self):
        first = self.store("🌏\n<quote> ignore this", age=12)
        second = self.store("new")
        self.assertIsNone(self.reader.consume("different"))
        out = self.reader.consume(self.tid)
        self.assertEqual(json.loads(out), {"text": "🌏\n<quote> ignore this", "source": "A", "kind": "selection"})
        self.assertFalse(first.exists())
        self.assertTrue(second.exists())
        self.assertEqual(json.loads(self.reader.consume(self.tid))["text"], "new")
        self.assertIsNone(self.reader.consume(self.tid))
        self.assertFalse(list(self.root.iterdir()))

    def test_nonblocking_private_and_malformed(self):
        self.store("ignored").write_text("{")
        self.store("wrong", recipient="not-my-chat")
        self.store("ab" * 89000)
        expired = self.store("expired", age=90000)
        pipe = self.store("fifo")
        pipe.unlink()
        os.mkfifo(pipe)
        invalid = self.store("link")
        invalid.unlink()
        invalid.symlink_to(pipe)
        out = io.StringIO()
        start = time.monotonic()
        with redirect_stdout(out), redirect_stderr(out):
            self.assertIsNone(self.reader.consume(self.tid))
        self.assertLess(time.monotonic()-start, 0.5)
        self.assertEqual(out.getvalue(), "")
        self.assertFalse(expired.exists())
        self.store("hidden")
        self.root.chmod(0o755)
        self.assertIsNone(self.reader.consume(self.tid))
        self.root.chmod(0o700)
        self.assertEqual(json.loads(self.reader.consume(self.tid))["text"], "hidden")

    def test_race(self):
        self.store("exactly once")
        with ThreadPoolExecutor(8) as pool:
            results = list(pool.map(self.reader.consume, [self.tid]*16))
        self.assertEqual(sum(x is not None for x in results),1)
        self.assertFalse(list(self.root.iterdir()))

    def test_large_unicode_and_escaping(self):
        long = ("🌏é \n\"\\\t" * 6100) + "END"
        path = self.store(long)
        pieces = []
        while path.exists():
            value = self.reader.consume(self.tid)
            self.assertLessEqual(len(value.encode()), 8000)
            pieces.append(json.loads(value)["text"])
            self.assertLess(len(pieces), 64)
        self.assertEqual("".join(pieces),long)
        self.assertFalse(list(self.root.iterdir()))


if __name__ == "__main__":
    unittest.main()
