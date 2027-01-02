#!/usr/bin/python3 -I
"""Publish this Mac's GPU use while the T3 terminal that launched us lives."""

import fcntl
import json
import os
from pathlib import Path
import re
import subprocess
import time


def utilization(output):
    match = re.search(rb'"Device Utilization %"\s*=\s*(\d+)(?=\s*[,}]|$)', output)
    if match and int(match[1]) <= 100:
        return int(match[1])
    return None


def sample(parent, folder):
    target = folder / "gpu.json"
    temporary = folder / "gpu.json.tmp"
    while parent > 1 and os.getppid() == parent:
        try:
            output = subprocess.check_output(
                ["/usr/sbin/ioreg", "-r", "-d", "1", "-w", "0", "-c", "IOAccelerator"],
                timeout=2, stderr=subprocess.DEVNULL,
            )
            percent = utilization(output)
            if percent is None:
                return
            temporary.write_text(json.dumps({"percent": percent, "at": int(time.time() * 1000)}))
            temporary.replace(target)
        except (OSError, subprocess.SubprocessError):
            return
        time.sleep(3)


def main():
    parent = os.getppid()
    folder = Path(__file__).resolve().parents[1]
    # Keep one lock across windows and interface folder swaps.
    with (folder.parent / "t3-interface.gpu.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        sample(parent, folder)


if __name__ == "__main__":
    main()
