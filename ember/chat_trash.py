#!/usr/bin/python3 -I
"""One local delete dialog. Only the thread id comes from T3, never a path."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import signal
import sqlite3
import stat
import sys
import uuid

THREADS = "orchestration_v2_projection_threads"
MESSAGES = "orchestration_v2_projection_messages"
UUID = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
IMAGE_EXTENSIONS = set(".avif .bmp .gif .heic .heif .ico .jpeg .jpg .png .svg .tiff .webp .bin".split())
DIRECTORY = os.O_RDONLY | os.O_NOFOLLOW | os.O_DIRECTORY


def require(ok):
    if not ok:
        raise ValueError("Unverified deletion")


def plain_dir(path):
    return path.is_dir() and path.resolve(strict=True) == path and path.stat().st_uid == os.getuid()


def identity(info):
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns)


def directory_contents(path):
    """Reject changed trees, links, mounts and unreadable entries. No link traversal."""
    snapshot = hashlib.sha256()
    total = 0
    start = path.lstat()
    unsafe = False

    def visit(fd, parent):
        nonlocal total, unsafe
        for name in sorted(os.listdir(fd)):
            try:
                info = os.stat(name, dir_fd=fd, follow_symlinks=False)
            except FileNotFoundError:
                unsafe = True
                continue
            require(info.st_dev == start.st_dev)
            key = parent + name
            snapshot.update(repr((key, identity(info))).encode("utf-8", "surrogatepass"))
            if stat.S_ISDIR(info.st_mode):
                child = os.open(name, DIRECTORY, dir_fd=fd)
                try:
                    require(os.path.samestat(info, os.fstat(child)))
                    visit(child, key + "/")
                finally:
                    os.close(child)
            else:
                if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
                    unsafe = True
                total += info.st_size

    fd = os.open(path, DIRECTORY)
    try:
        require(os.path.samestat(start, os.fstat(fd)))
        visit(fd, "")
    finally:
        os.close(fd)
    return total, None if unsafe else (identity(start), snapshot.digest())


@contextlib.contextmanager
def database(home):
    path = home / ".t3/userdata/statev2.sqlite"
    require(plain_dir(path.parent) and path.is_file() and not path.is_symlink())
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=1)) as db:
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        yield db


def location(db, thread, deleted):
    row = db.execute(f"""
        SELECT p.workspace_root, json_extract(t.payload_json, '$.worktreePath'),
               t.deleted_at IS NOT NULL, t.created_at, p.project_id
        FROM {THREADS} t JOIN projection_projects p USING (project_id)
        WHERE t.thread_id=? AND p.deleted_at IS NULL
    """, (thread,)).fetchone()
    require(row and row[2] == deleted)
    return row[:2] + row[3:]


def occupants(db, thread, folder, preview=False):
    # Include archived threads, descendants of this path, and paths through aliases.
    def inside(raw):
        if not raw:
            return False
        path = Path(raw)
        require(path.is_absolute())
        path = path.resolve()
        return any(parent.exists() and parent.samefile(folder) for parent in (path, *path.parents))

    others = db.execute(f"""
        WITH RECURSIVE removing(id) AS (
            SELECT ? UNION SELECT thread_id FROM {THREADS} t JOIN removing r
            ON json_extract(t.payload_json,'$.lineage.parentThreadId')=r.id
            WHERE ? AND t.deleted_at IS NULL AND
              (json_extract(t.payload_json,'$.lineage.sideChat')=1 OR
               json_extract(t.payload_json,'$.lineage.relationshipToParent')='subagent')
        )
        SELECT COALESCE(json_extract(t.payload_json,'$.worktreePath'),p.workspace_root)
        FROM {THREADS} t LEFT JOIN projection_projects p USING (project_id)
        WHERE t.deleted_at IS NULL AND t.thread_id NOT IN removing
    """, (thread, preview))
    count = sum(inside(path) for path, in others)
    projects = db.execute("SELECT workspace_root,tracked_folders_json FROM projection_projects WHERE deleted_at IS NULL")
    protected = any(inside(root) or any(inside(item["path"]) for item in json.loads(extra or "[]"))
                    for root, extra in projects)
    memory = folder.parents[2] / ".agents/memory"
    note = memory / (re.sub("[^A-Za-z0-9._-]", "_", thread) + ".md")
    return count, protected or inside(memory) or inside(note)


def has_fork(db, thread):
    # A live fork can display an ancestor's files without copying its message rows.
    # Decline any ambiguous set, even if only some of its files could be shared.
    fork = db.execute(f"""
        WITH RECURSIVE children(id) AS (
          SELECT ? UNION SELECT t.thread_id FROM {THREADS} t JOIN children c
            ON json_extract(t.payload_json,'$.forkedFrom.threadId')=c.id
        )
        SELECT 1 FROM {THREADS} WHERE thread_id IN children AND thread_id<>? AND deleted_at IS NULL LIMIT 1
    """, (thread, thread)).fetchone()
    return fork is not None


def owned_uploads(db, directory, thread):
    if has_fork(db, thread):
        return []
    segment = re.sub("-+", "-", re.sub("[^a-z0-9_-]+", "-", thread.lower())).strip("-_")[:80].strip("-_")
    if not segment or segment == "pending":
        return []
    ids = db.execute(f"""
        SELECT DISTINCT json_extract(a.value, '$.id'), json_extract(a.value, '$.type'),
                        json_extract(a.value, '$.sizeBytes')
        FROM {MESSAGES} m, json_each(m.payload_json, '$.attachments') a
        WHERE m.thread_id=?
    """, (thread,))
    own = {}
    for key, kind, size in ids:
        if not isinstance(key, str) or not isinstance(size, int) or size < 0:
            continue
        match = re.fullmatch(re.escape(segment) + "-" + UUID + r"(?:-([a-z0-9]{1,10}))?", key)
        if match and kind in ("image", "file"):
            require(key not in own)
            own[key] = (kind, size, match[1])
    if not own or len(own) > 128:
        return []
    require(plain_dir(directory))
    found = {}
    for file in directory.iterdir():
        if file.stem in own and re.fullmatch(r"\.[a-z0-9]{1,10}", file.suffix):
            kind, size, suffix = own[file.stem]
            require(file.stem not in found and file.suffix != ".part")
            if kind == "file" and file.suffix != "." + (suffix or "bin"):
                continue
            if kind == "image" and file.suffix not in IMAGE_EXTENSIONS:
                continue
            require(not file.is_symlink() and file.lstat().st_size == size)
            found[file.stem] = file
    return list(found.values())


def shared_upload(db, thread, paths):
    ids = json.dumps([f.stem for f in paths])
    return db.execute(f"""
        SELECT 1 FROM {MESSAGES} m, json_each(m.payload_json, '$.attachments') a
        WHERE m.thread_id<>? AND json_extract(a.value,'$.id') IN (SELECT value FROM json_each(?))
        LIMIT 1
    """, (thread, ids)).fetchone() is not None


class Preview:
    def __init__(self, home, thread, stack):
        self.home, self.thread = home, thread
        self.folder = None
        self.tree = None
        self.uploads = {}
        self.details = {"folder": None, "attachments": []}
        self.trash = home / ".Trash"
        require(plain_dir(self.trash) and os.access(self.trash, os.W_OK | os.X_OK))
        root = home / ".t3/scratch"
        with database(home) as db:
            self.location = location(db, thread, False)
            project, raw = self.location[:2]
            if project == str(root) and raw and Path(raw).parent == root:
                path = Path(raw)
                require(str(path) == raw and path.name not in ("", ".", "..") and plain_dir(path))
                count, protected = occupants(db, thread, path, preview=True)
                info = {"path": raw, "shared": count, "blocked": True, "bytes": None}
                self.details["folder"] = info
                try:
                    info["bytes"], tree = directory_contents(path)
                    if not count and not protected and tree is not None:
                        self.folder, self.tree = path, tree
                        info["blocked"] = False
                except (OSError, ValueError, RecursionError):
                    pass

            directory = home / ".t3/userdata/attachments"
            files = owned_uploads(db, directory, thread)
            if files and not shared_upload(db, thread, files):
                # T3 unlinks unshared attachments as part of deletion. Read handles keep
                # the bytes available until the server replies without a temporary copy.
                for file in files:
                    info = file.lstat()
                    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
                    stream = stack.enter_context(os.fdopen(os.open(file, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb"))
                    require(os.path.samestat(info, os.fstat(stream.fileno())))
                    self.uploads[file] = (stream, identity(info))
                    self.details["attachments"].append({"path": str(file), "bytes": info.st_size})

    def move(self, folder, uploads):
        require(folder or uploads)
        require(not folder or self.folder)
        require(not uploads or self.uploads)
        if folder:
            require(plain_dir(self.folder) and directory_contents(self.folder)[1] == self.tree)
        with database(self.home) as db:
            require(location(db, self.thread, True) == self.location)
            if folder:
                require(occupants(db, self.thread, self.folder) == (0, False))
            if uploads:
                require(not has_fork(db, self.thread) and not shared_upload(db, self.thread, self.uploads))
                for path, (stream, stamp) in self.uploads.items():
                    require(plain_dir(path.parent) and identity(os.fstat(stream.fileno())) == stamp)
                    try:
                        info = path.lstat()
                        require(identity(info) == stamp and info.st_nlink == 1)
                    except FileNotFoundError:
                        require(os.fstat(stream.fileno()).st_nlink == 0)
        require(plain_dir(self.trash))
        destination = self.trash / ("T3-" + uuid.uuid4().hex)
        destination.mkdir(mode=0o700)
        if folder:
            move_child(self.folder, destination, self.tree[0])
        if uploads:
            for path, (stream, stamp) in self.uploads.items():
                try:
                    move_child(path, destination, stamp)
                except FileNotFoundError:
                    require(plain_dir(destination) and os.fstat(stream.fileno()).st_nlink == 0)
                    with (destination / path.name).open("xb") as output:
                        shutil.copyfileobj(stream, output)


def move_child(source, destination, expected):
    # Recheck the directory entry on the open parent; never follow a replacement link.
    require(plain_dir(source.parent) and plain_dir(destination))
    parent = os.open(source.parent, DIRECTORY)
    try:
        info = os.stat(source.name, dir_fd=parent, follow_symlinks=False)
        require(not stat.S_ISLNK(info.st_mode) and identity(info) == expected)
        require(not os.path.lexists(destination / source.name))
        os.rename(source.name, destination / source.name, src_dir_fd=parent)
    finally:
        os.close(parent)


def main():
    require(sys.platform == "darwin")
    os.umask(0o077)
    home = Path(pwd.getpwuid(os.getuid()).pw_dir)
    thread = os.environ["T3_CLEAN_THREAD"]
    require(0 < len(thread) <= 256 and not re.search(r"[\x00-\x1f]", thread))
    with contextlib.ExitStack() as stack:
        signal.alarm(12)
        preview = Preview(home, thread, stack)
        print("\nT3_PREVIEW " + json.dumps(preview.details), flush=True)
        signal.alarm(300)
        armed = False
        for line in sys.stdin:
            choice = line.strip()
            if choice == "exit":
                continue
            if choice == "#prepare" and not armed:
                with database(home) as db:
                    require(location(db, thread, False) == preview.location)
                armed = True
                signal.alarm(300)
                print("\nT3_READY true", flush=True)
                continue
            require(armed and choice in ("#trash-folder", "#trash-uploads", "#trash-both"))
            signal.alarm(60)
            preview.move(choice != "#trash-uploads", choice != "#trash-folder")
            print("\nT3_DONE true", flush=True)
            return


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("T3_REFUSED", flush=True)
        sys.exit(1)
