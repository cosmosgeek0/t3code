"""One pending quotation for the current Mac chat. No network or output."""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tempfile
import time

_INBOX = Path(__file__).parent / "references"
_NAME = re.compile(r"([a-f0-9]{64})\.([0-9]{13})\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json")
_LIMIT = 8000
_FILE_LIMIT = 160 * 1024
_TTL = 24 * 60 * 60


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def _private_inbox():
    info = _INBOX.lstat()
    return stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and not info.st_mode & 0o077


def _portion(item):
    """Bound the complete JSON, including escapes and attribution. Preserve every character."""
    text, source, kind = item["text"], item["source"], item["kind"]
    part = item.get("part", 1)
    if not (isinstance(text, str) and text and isinstance(source, str) and 0 < len(source) <= 256
            and kind in ("answer", "selection") and type(part) is int and 1 <= part <= 64):
        raise ValueError
    def quote(end):
        label = source
        if part > 1 or end < len(text):
            label += " (part %d%s)" % (part, ", more follows" if end < len(text) else ", end")
        return _encode({"source": label, "kind": kind, "text": text[:end]})
    end = len(text)
    if len(quote(end)) > _LIMIT:
        low, high = 0, min(len(text) - 1, _LIMIT)
        while low < high:
            mid = (low + high + 1) // 2
            if len(quote(mid)) <= _LIMIT:
                low = mid
            else:
                high = mid - 1
        end = low
    output = quote(end)
    if not end or len(output) > _LIMIT:
        raise ValueError
    return output.decode("utf-8"), text[end:]


def _take(path, thread_id):
    fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
    try:
        info = os.fstat(fd)
        if not (stat.S_ISREG(info.st_mode) and info.st_uid == os.getuid()
                and info.st_nlink == 1 and 0 < info.st_size <= _FILE_LIMIT):
            return None
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if not os.path.samestat(info, path.lstat()):
            return None
        raw = os.read(fd, _FILE_LIMIT + 1)
        if len(raw) != info.st_size:
            return None
        item = json.loads(raw.decode("utf-8"))
        if (not isinstance(item, dict) or item.get("version") != 1
                or item.get("recipient") != thread_id):
            return None
        output, rest = _portion(item)
        if rest:
            item.update(text=rest, part=item.get("part", 1) + 1)
            with tempfile.NamedTemporaryFile(dir=_INBOX, delete=False) as tmp:
                try:
                    tmp.write(_encode(item))
                    tmp.close()
                    os.replace(tmp.name, path)
                finally:
                    Path(tmp.name).unlink(missing_ok=True)
        else:
            path.unlink()
        return output
    finally:
        os.close(fd)


def consume(thread_id):
    """Fail silently on missing files, races, invalid data or an unavailable inbox."""
    try:
        if not isinstance(thread_id, str) or not thread_id or not _private_inbox():
            return None
        target = hashlib.sha256(thread_id.encode("utf-8")).hexdigest()
        now = time.time()
        for name in sorted(os.listdir(_INBOX)):
            match = _NAME.fullmatch(name)
            if not match or match[1] != target:
                continue
            path = _INBOX / name
            try:
                age = now - int(match[2]) / 1000
                if age > _TTL:
                    path.unlink()
                elif age >= -60:
                    result = _take(path, thread_id)
                    if result is not None:
                        return result
            except (OSError, ValueError, TypeError, KeyError, RecursionError):
                continue
    except Exception:
        pass
    return None
