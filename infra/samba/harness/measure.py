#!/usr/bin/env python3
"""Times SMB operations through the macOS SMB client against run.sh's server.

Usage: measure.py LABEL [list,open,read,write,small]   (server already up)
Prints one JSON line.
Every section remounts first, so no number is served from a warm client cache.
"""
import json
import os
import subprocess
import sys
import tempfile
import time

URL = "//dc-alice-00000001:harness-only-secret-0123456789ab@127.0.0.1:4450/Personal"
CHUNK = 1 << 20
BIG = 1024
DEADLINE = 90.0


class Mount:
    def __enter__(self):
        self.path = tempfile.mkdtemp(prefix="smbh-")
        for attempt in range(4):
            done = subprocess.run(["mount_smbfs", "-N", URL, self.path], timeout=60)
            if done.returncode == 0:
                break
            if attempt == 3:
                raise RuntimeError("mount_smbfs failed")
            time.sleep(3)
        return self.path

    def __exit__(self, *_):
        for _attempt in range(20):
            if subprocess.run(["umount", self.path], capture_output=True).returncode == 0:
                break
            time.sleep(0.5)
        else:
            subprocess.run(["diskutil", "unmount", "force", self.path], check=False)
        os.rmdir(self.path)


def timed(operation):
    start = time.monotonic()
    operation()
    return round(time.monotonic() - start, 2)


def list_names(root):
    assert len(os.listdir(f"{root}/large")) == 2000


def list_large(root):
    with os.scandir(f"{root}/large") as entries:
        count = sum(1 for entry in entries if entry.stat().st_size >= 0)
    assert count == 2000, count


def read_small(root):
    for index in range(200):
        with open(f"{root}/small/file-{index:04d}.txt", "rb") as handle:
            assert len(handle.read()) == 4096


def read_big(root, results):
    start = time.monotonic()
    total = 0
    with open(f"{root}/big-read.bin", "rb", buffering=0) as handle:
        while chunk := handle.read(8 * CHUNK):
            total += len(chunk)
            if time.monotonic() - start > DEADLINE:
                break
    results["read_1g_MBps"] = round(total / CHUNK / (time.monotonic() - start), 1)


def write_big(root, results):
    payload = os.urandom(8 * CHUNK)
    start = time.monotonic()
    written = 0
    with open(f"{root}/big-write.bin", "wb", buffering=0) as handle:
        while written < BIG * CHUNK:
            written += handle.write(payload)
            if time.monotonic() - start > DEADLINE:
                break
        os.fsync(handle.fileno())
    results["write_1g_MBps"] = round(written / CHUNK / (time.monotonic() - start), 1)


def create_small(root):
    # Into the 2,000-file folder: each new name is first looked up and missed.
    for index in range(100):
        with open(f"{root}/large/new-{index:04d}.txt", "wb") as handle:
            handle.write(b"x" * 4096)


def small_appends(root):
    with open(f"{root}/appends.log", "wb", buffering=0) as handle:
        for index in range(500):
            handle.write(b"y" * 1024)
            if index % 25 == 24:
                os.fsync(handle.fileno())


def main():
    label = sys.argv[1]
    sections = (sys.argv[2] if len(sys.argv) > 2 else "list,open,read,write,small").split(",")
    results = {"label": label}
    if "list" in sections:
        with Mount() as root:
            results["list_2000_names_s"] = timed(lambda: list_names(root))
        with Mount() as root:
            results["list_2000_stat_s"] = timed(lambda: list_large(root))
    if "open" in sections:
        with Mount() as root:
            results["open_200_s"] = timed(lambda: read_small(root))
            results["reopen_200_s"] = timed(lambda: read_small(root))
    if "read" in sections:
        with Mount() as root:
            read_big(root, results)
    if "write" in sections:
        with Mount() as root:
            write_big(root, results)
            os.remove(f"{root}/big-write.bin")
    if "small" in sections:
        with Mount() as root:
            results["create_100_s"] = timed(lambda: create_small(root))
            results["append_500x1k_fsync20_s"] = timed(lambda: small_appends(root))
            for index in range(100):
                os.remove(f"{root}/large/new-{index:04d}.txt")
            os.remove(f"{root}/appends.log")
    print(json.dumps(results), flush=True)


main()
