import contextlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest

import chat_trash as trash

THREAD = "612da792-2780-4a38-8c6e-5b92206a0b03"
UPLOAD = THREAD + "-c84d7317-8596-412c-8360-87b8e2fd0330"


class DeleteChoicesTest(unittest.TestCase):
    def setUp(self):
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.home = Path(self.stack.enter_context(tempfile.TemporaryDirectory())).resolve()
        self.folder = self.home / ".t3/scratch/test"
        self.attachments = self.home / ".t3/userdata/attachments"
        self.trash = self.home / ".Trash"
        self.memory = self.home / ".agents/memory" / (THREAD + ".md")
        for d in [self.folder, self.attachments, self.trash, self.memory.parent]:
            d.mkdir(parents=True)
        self.memory.write_text("remember")
        (self.folder / "work").write_text("hello")
        self.db = sqlite3.connect(self.attachments.parent / "statev2.sqlite")
        self.addCleanup(self.db.close)
        self.db.executescript(f"""
            CREATE TABLE projection_projects(project_id TEXT, workspace_root TEXT, tracked_folders_json TEXT, deleted_at TEXT);
            CREATE TABLE {trash.THREADS}(thread_id TEXT PRIMARY KEY, project_id TEXT, payload_json TEXT, created_at TEXT, deleted_at TEXT);
            CREATE TABLE {trash.MESSAGES}(thread_id TEXT, payload_json TEXT);
        """)
        self.db.execute("INSERT INTO projection_projects VALUES('p',?,'[]',NULL)", (str(self.folder.parent),))
        self.chat(THREAD, self.folder)

    def chat(self, thread, path, **extra):
        data = json.dumps(dict(extra, worktreePath=str(path)))
        self.db.execute(f"INSERT OR REPLACE INTO {trash.THREADS} VALUES(?,'p',?,'today',NULL)", (thread, data))
        self.db.commit()

    def delete(self):
        self.db.execute(f"UPDATE {trash.THREADS} SET deleted_at='now' WHERE thread_id=?", (THREAD,))
        self.db.commit()

    def preview(self):
        return trash.Preview(self.home, THREAD, self.stack)

    def attach(self, owner=THREAD, name=UPLOAD):
        data = json.dumps({"attachments": [{"id": name, "type": "image", "sizeBytes": 5}]})
        self.db.execute(f"INSERT INTO {trash.MESSAGES} VALUES(?,?)", (owner, data))
        self.db.commit()
        return self.attachments / (name + ".png")

    def test_exclusive_folder_is_recoverable_only_after_deletion(self):
        plan = self.preview()
        self.assertEqual(plan.details["folder"]["bytes"], 5)
        with self.assertRaises(ValueError):
            plan.move(True, False)
        self.assertTrue(self.folder.exists())
        self.delete()
        plan.move(True, False)
        self.assertFalse(self.folder.exists())
        self.assertEqual(next(self.trash.glob("*/test/work")).read_text(), "hello")
        self.assertEqual(self.memory.read_text(), "remember")

    def test_external_path_nested_path_and_scratch_root_never_qualify(self):
        external = self.home / "project"
        external.mkdir()
        inner = self.folder / "other"
        inner.mkdir()
        for path in [self.folder.parent, external, inner]:
            self.chat(THREAD, path)
            plan = self.preview()
            self.assertIsNone(plan.details["folder"])
            self.delete()
            with self.assertRaises(ValueError):
                plan.move(True, False)
            self.assertTrue(path.is_dir())
        self.assertEqual(list(self.trash.iterdir()), [])

    def test_link_and_link_swap_refused(self):
        outside = self.home / "project"
        outside.mkdir()
        alias = self.folder.parent / "link"
        alias.symlink_to(outside)
        self.chat(THREAD, alias)
        with self.assertRaises(ValueError):
            self.preview()
        self.chat(THREAD, self.folder)
        plan = self.preview()
        self.delete()
        self.folder.rename(self.home / "renamed")
        self.folder.symlink_to(outside)
        with self.assertRaises(ValueError):
            plan.move(True, False)
        self.assertTrue(outside.is_dir())
        self.assertEqual(list(self.trash.iterdir()), [])

    def test_links_inside_and_changed_contents_block_a_move(self):
        plan = self.preview()
        (self.folder / "nested").symlink_to(self.memory)
        self.assertTrue(self.preview().details["folder"]["blocked"])
        self.delete()
        with self.assertRaises(ValueError):
            plan.move(True, False)
        self.assertTrue(self.folder.exists())

    def test_shared_count_includes_new_occupants_and_subfolders(self):
        plan = self.preview()
        self.chat("second", self.folder)
        self.chat("third", self.folder / "nested")
        shared = self.preview()
        self.assertEqual(shared.details["folder"]["shared"], 2)
        self.assertTrue(shared.details["folder"]["blocked"])
        self.delete()
        for stale in [plan, shared]:
            with self.assertRaises(ValueError):
                stale.move(True, False)
        self.assertTrue(self.folder.exists())

    def test_only_verified_attachments_survive_native_unlink_in_trash(self):
        path = self.attach()
        path.write_bytes(b"photo")
        other = self.attachments / (THREAD + "-unverified.png")
        other.write_bytes(b"user file")
        plan = self.preview()
        self.assertEqual(plan.details["attachments"], [{"path": str(path), "bytes": 5}])
        self.delete()
        path.unlink()  # Model the server's normal attachment.cleanup effect.
        plan.move(False, True)
        self.assertEqual(next(self.trash.glob("*/*.png")).read_bytes(), b"photo")
        self.assertTrue(self.folder.exists())
        self.assertTrue(other.exists())
        self.assertTrue(self.memory.exists())

    def test_attachment_link_and_shared_references_are_refused(self):
        path = self.attach()
        path.symlink_to(self.memory)
        with self.assertRaises(ValueError):
            self.preview()
        path.unlink()
        path.write_bytes(b"photo")
        plan = self.preview()
        self.chat("fork", self.folder, forkedFrom={"threadId": THREAD})
        self.assertFalse(self.preview().uploads)
        self.attach("fork")
        self.delete()
        with self.assertRaises(ValueError):
            plan.move(False, True)
        self.assertTrue(path.exists())

    def test_late_fork_and_replaced_file_are_protected(self):
        target = self.attach()
        target.write_bytes(b"photo")
        plan = self.preview()
        self.chat("fork", self.folder, forkedFrom={"threadId": THREAD})
        self.delete()
        with self.assertRaises(ValueError):
            plan.move(False, True)
        self.chat("fork", self.folder)
        target.unlink()
        target.symlink_to(self.memory)
        with self.assertRaises(ValueError):
            plan.move(False, True)
        self.assertEqual(self.memory.read_text(), "remember")
        self.assertEqual(list(self.trash.iterdir()), [])

    def test_no_other_files_are_taken_with_an_upload(self):
        target = self.attach()
        target.write_bytes(b"photo")
        unregistered = self.attachments / (THREAD + "-unrelated.bin")
        unregistered.write_bytes(b"keep")
        plan = self.preview()
        self.delete()
        plan.move(False, True)
        self.assertFalse(target.exists())
        self.assertEqual(next(self.trash.glob("*/*.png")).read_bytes(), b"photo")
        self.assertEqual(unregistered.read_bytes(), b"keep")

    def test_registered_project_and_its_files_are_protected(self):
        self.db.execute("INSERT INTO projection_projects VALUES('other',?,'[]',NULL)", (str(self.folder),))
        self.db.commit()
        self.assertTrue(self.preview().details["folder"]["blocked"])

    def test_cancel_does_not_copy_or_move(self):
        self.attach().write_bytes(b"photo")
        plan = self.preview()
        self.assertTrue(plan.uploads)
        self.assertTrue(self.folder.exists())
        self.assertEqual(list(self.trash.iterdir()), [])
