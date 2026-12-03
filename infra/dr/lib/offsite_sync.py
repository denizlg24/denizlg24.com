#!/usr/bin/env python3
"""Copy authenticated snapshots to the recovery drive (plan 040 §5.4).

The drive holds one repository per profile; every quarterly generation copies
into it. A snapshot counts as offsite once the drive has the restic snapshot
and its signed READY manifest, the same rule as the R2 mirror.
"""
import argparse
import datetime as dt
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import sys
import urllib.error
import urllib.request

from r2_catalog import HOSTS, UTC, private_file, run, timestamp

PROFILE_REPO = {"pi": "pi", "forge": "forge"}


class Target:
    """The drive's repository, reached through the app or attached locally."""

    def __init__(self, profile, url, local):
        self.profile = profile
        self.url = url.rstrip("/") if url else None
        self.local = Path(local) if local else None
        if self.local:
            self.repo = str(self.local / "restic" / PROFILE_REPO[profile])
        else:
            self.repo = f"rest:{self.url}/{PROFILE_REPO[profile]}/"

    def online(self):
        if self.local:
            return (self.local / ".deniz-recovery-drive").is_file()
        try:
            with urllib.request.urlopen(f"{self.url}/_drive/status", timeout=10) as response:
                return response.status == 200
        except (urllib.error.URLError, TimeoutError, OSError):
            return False

    def free_ratio(self):
        if self.local:
            usage = shutil.disk_usage(self.local)
            return usage.free / usage.total if usage.total else None
        with urllib.request.urlopen(f"{self.url}/_drive/status", timeout=10) as response:
            status = json.loads(response.read())
        total = status.get("totalBytes") or 0
        return status.get("freeBytes", 0) / total if total else None

    def exists(self):
        if self.local:
            return (Path(self.repo) / "config").is_file()
        request = urllib.request.Request(f"{self.url}/{PROFILE_REPO[self.profile]}/config", method="HEAD")
        try:
            with urllib.request.urlopen(request, timeout=15):
                return True
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return False
            raise RuntimeError(f"drive answered HTTP {error.code} probing the repository")

    def manifest_present(self, name, body):
        if self.local:
            path = Path(self.repo) / "ready" / name
            return path.is_file() and path.read_bytes() == body
        try:
            with urllib.request.urlopen(f"{self.url}/{PROFILE_REPO[self.profile]}/ready/{name}", timeout=15) as r:
                return r.read() == body
        except urllib.error.HTTPError as error:
            if error.code == 404:
                return False
            raise

    def put_manifest(self, name, body):
        if self.local:
            ready = Path(self.repo) / "ready"
            ready.mkdir(mode=0o700, parents=True, exist_ok=True)
            path = ready / name
            if path.exists() and path.read_bytes() != body:
                raise ValueError(f"drive already holds a different {name}")
            tmp = path.with_suffix(path.suffix + ".tmp")
            tmp.write_bytes(body)
            os.replace(tmp, path)
            return
        request = urllib.request.Request(f"{self.url}/{PROFILE_REPO[self.profile]}/ready/{name}",
                                         data=body, method="PUT")
        with urllib.request.urlopen(request, timeout=30) as response:
            if response.status != 200:
                raise RuntimeError(f"manifest upload answered HTTP {response.status}")


def write_textfile(name, lines):
    """node_exporter textfile output; best effort, never fails the copy."""
    directory = Path(os.environ.get("DR_TEXTFILE_DIR", "/var/lib/observability/textfile"))
    if not directory.is_dir() or not os.access(directory, os.W_OK):
        return
    try:
        with tempfile.NamedTemporaryFile("w", dir=directory, prefix=f".{name}.", delete=False) as handle:
            handle.write("\n".join(lines) + "\n")
        os.chmod(handle.name, 0o644)
        os.replace(handle.name, directory / f"{name}.prom")
    except OSError:
        pass


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile", choices=("pi", "forge"), required=True)
    parser.add_argument("--execute", action="store_true")
    parser.add_argument("--check-only", action="store_true")
    parser.add_argument("--local-drive", help="mount point of a drive attached to this host (seeding at the bench)")
    args = parser.parse_args()
    host = HOSTS[args.profile]
    env = dict(os.environ)
    suffix = args.profile.upper()
    password = str(private_file(env.get(f"DR_OFFSITE_RESTIC_PASSWORD_FILE_{suffix}")
                                or env.get("DR_OFFSITE_RESTIC_PASSWORD_FILE", "")))
    local_password = str(private_file(env["DR_RESTIC_PASSWORD_FILE"]))
    url = env.get("DR_OFFSITE_URL", "")
    if not args.local_drive and not re.fullmatch(r"https?://[A-Za-z0-9.-]+(:[0-9]+)?", url):
        raise ValueError("DR_OFFSITE_URL must be a bare http(s) origin, or pass --local-drive")
    target = Target(args.profile, url, args.local_drive)

    if not target.online():
        # The drive lives on someone's PC; being offline is normal. The
        # offsite heartbeat goes quiet and Better Stack alerts on its grace.
        print(json.dumps({"writes": False, "skipped": "drive-offline", "host": host}))
        return 3

    root = Path(env.get("DR_REMOTE_ROOT", "/var/lib/deniz-dr"))
    if not root.is_absolute() or root == Path("/"):
        raise ValueError("unsafe DR_REMOTE_ROOT")
    repositories = sorted((root / "repositories" / host).glob("????-Q[1-4]"))
    if not repositories:
        raise ValueError("no local quarterly repositories")

    base = ["restic", "-r", target.repo, "--password-file", password]
    if target.exists():
        listing = json.loads(run([*base, "snapshots", "--json", "--no-lock"], env=env))
    else:
        if args.execute:
            # Chunker parameters from the newest generation keep deduplication
            # working for every snapshot copied from it.
            run([*base, "init", "--from-repo", str(repositories[-1]),
                 "--from-password-file", local_password, "--copy-chunker-params"], env=env)
        listing = []
    existing = {s.get("original", s["id"]) for s in listing}

    signers = env.get("DR_ALLOWED_SIGNERS", "/etc/deniz-dr/allowed_signers")
    now = dt.datetime.now(UTC)
    copied = published = pending = 0
    newest_capture = None
    for repository in repositories:
        local = ["restic", "-r", str(repository), "--password-file", local_password]
        snapshots = json.loads(run([*local, "snapshots", "--json", "--no-lock"], env=env))
        ready_root = root / "ready" / host / repository.name
        for manifest in sorted(ready_root.glob("*.json")):
            body = manifest.read_bytes()
            ready = json.loads(body)
            sid = ready.get("resticSnapshotId", "")
            if not re.fullmatch(r"[0-9a-f]{8,64}", sid):
                raise ValueError("invalid source snapshot ID")
            matches = [s for s in snapshots if s["id"].startswith(sid)]
            if len(matches) != 1:
                continue  # local retention already forgot it
            snapshot = matches[0]
            if timestamp(snapshot["time"]) > now + dt.timedelta(minutes=5):
                raise ValueError("future local snapshot")
            if (ready.get("host") != host or ready.get("profile") != args.profile
                    or ready.get("generation") != repository.name
                    or ready.get("snapshotId") + ".json" != manifest.name):
                raise ValueError("READY identity mismatch")
            run(["ssh-keygen", "-q", "-Y", "verify", "-f", signers, "-I", host,
                 "-n", "deniz-dr-ready", "-s", str(manifest) + ".sig"], input=body)
            capture = dt.datetime.strptime(ready["snapshotId"][len(host) + 1:], "%Y%m%dT%H%M%SZ").replace(tzinfo=UTC)
            newest_capture = max(capture, newest_capture or capture)
            if snapshot["id"] not in existing:
                pending += 1
                if args.execute:
                    run([*base, "copy", "--from-repo", str(repository),
                         "--from-password-file", local_password, snapshot["id"]], env=env)
                    existing.add(snapshot["id"])
                    copied += 1
            if args.execute:
                # Generations share one drive repository, so the generation
                # prefixes the name. The signature goes first: a manifest
                # without one does not count.
                name = f"{repository.name}.{manifest.name}"
                signature = Path(str(manifest) + ".sig").read_bytes()
                wrote = False
                for remote_name, data in [(name + ".sig", signature), (name, body)]:
                    if not target.manifest_present(remote_name, data):
                        target.put_manifest(remote_name, data)
                        wrote = True
                published += wrote
    if newest_capture is None or now - newest_capture > dt.timedelta(hours=36):
        raise ValueError("no authenticated capture in the last 36 hours; offsite heartbeat withheld")
    final = listing
    if args.execute:
        final = json.loads(run([*base, "snapshots", "--json", "--no-lock"], env=env))
        if not existing.issubset({s.get("original", s["id"]) for s in final}):
            raise ValueError("offsite copy verification failed")
    print(json.dumps({"writes": args.execute, "host": host, "target": "local-drive" if args.local_drive else "drive",
                      "wouldCopy": pending, "snapshotsCopied": copied, "manifestsPublished": published,
                      "newestCapture": newest_capture.isoformat()}))
    if args.execute:
        label = f'profile="{args.profile}"'
        lines = ["# TYPE deniz_dr_offsite_last_push_timestamp_seconds gauge",
                 f"deniz_dr_offsite_last_push_timestamp_seconds{{{label}}} {int(now.timestamp())}"]
        try:
            ratio = target.free_ratio()
        except (urllib.error.URLError, TimeoutError, OSError, ValueError):
            ratio = None
        if ratio is not None:
            lines += ["# TYPE deniz_dr_offsite_free_ratio gauge",
                      f"deniz_dr_offsite_free_ratio{{{label}}} {ratio:.4f}"]
        write_textfile(f"deniz_dr_offsite_{args.profile}", lines)
        print("DR_STATUS " + json.dumps({"phase": "completed", "capturedAt": newest_capture.isoformat(),
              "snapshotCount": len(final), "snapshotsCopied": copied,
              "verification": "offsite-drive-snapshots-and-signatures"}))
    return 0


if __name__ == "__main__":
    os.umask(0o077)
    try:
        sys.exit(main())
    except (ValueError, RuntimeError, KeyError, TypeError, OSError, subprocess.CalledProcessError) as error:
        sys.exit(f"STOP: {error}")
