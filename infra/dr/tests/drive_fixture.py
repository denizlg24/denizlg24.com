"""A recovery drive for tests: real restic repositories and signed READY files behind a local HTTP server.

The server answers what the Recovery Drive app does for a reader: `/<profile>/ready/` lists the
manifest names as a JSON array, `/<profile>/ready/<name>` returns one, and the rest of
`/<profile>/` is restic's REST protocol. `/_drive/status` reports a healthy drive. It is read-only
and records every request.

Snapshots are captured into a source repository and copied, as the offsite sync does, so the drive
holds its own snapshot ids and READY names the source's.
"""
import datetime as dt
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import threading

UTC = dt.timezone.utc
HOSTS = {"pi": "pi-cloud", "forge": "forge"}
TESTS = Path(__file__).resolve().parent
RESTIC_TYPES = ("data", "index", "keys", "locks", "snapshots")
STAGING = "/var/lib/deniz-dr/staging/"

# Captures run from /var/lib/deniz-dr/staging/<snapshot id>, which a test cannot create. The restic
# on PATH reports the fixture's stage under that prefix and is otherwise the real one.
RESTIC_SHIM = """#!{python}
import json, os, subprocess, sys
with open({log!r}, "a") as log:
    log.write(json.dumps(sys.argv[1:]) + "\\n")
if "snapshots" not in sys.argv:
    os.execv({restic!r}, [{restic!r}, *sys.argv[1:]])
result = subprocess.run([{restic!r}, *sys.argv[1:]], stdout=subprocess.PIPE)
output = result.stdout
if result.returncode == 0 and "--json" in sys.argv:
    snapshots = json.loads(output)
    for snapshot in snapshots:
        snapshot["paths"] = [{staging!r} + path.split({staging!r}, 1)[1] for path in snapshot["paths"]]
    output = json.dumps(snapshots).encode()
sys.stdout.buffer.write(output)
sys.exit(result.returncode)
"""


def generation_of(moment):
    return f"{moment.year}-Q{(moment.month - 1) // 3 + 1}"


def iso(moment):
    return moment.strftime("%Y-%m-%dT%H:%M:%SZ")


def snapshot_id(profile, moment):
    return f"{HOSTS[profile]}-{moment:%Y%m%dT%H%M%SZ}"


def control_plane(name):
    """One Forge deployment and the digest a manifest records for that inventory."""
    entries = json.loads((TESTS / "fixtures/snapshot-manifest.valid.json").read_text())["forgeControlPlane"]
    entries[0]["hostname"] = f"{name}.denizlg24.com"
    canonical = json.dumps(entries, sort_keys=True, separators=(",", ":")) + "\n"
    return entries, hashlib.sha256(canonical.encode()).hexdigest()


class RecoveryDrive:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.repositories = self.root / "drive"
        self.ready = {profile: {} for profile in HOSTS}
        self.requests = []
        self.restic_log = self.root / "restic.log"
        self.restic_log.touch()
        self.passwords = {profile: self.secret(f"{profile}-drive") for profile in HOSTS}
        self.source_password = self.secret("source")
        self.key = self.signing_key("signing")
        public = Path(f"{self.key}.pub").read_text()
        self.signers = self.root / "allowed_signers"
        self.signers.write_text("".join(f"{host} {public}" for host in HOSTS.values()))
        binaries = self.root / "bin"
        binaries.mkdir()
        self.real_restic = shutil.which("restic")
        shim = binaries / "restic"
        shim.write_text(RESTIC_SHIM.format(python=sys.executable, log=str(self.restic_log),
                                           restic=self.real_restic, staging=STAGING))
        shim.chmod(0o755)
        self.path = f"{binaries}{os.pathsep}{os.environ['PATH']}"
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), self.handler())
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def environment(self):
        """What the catalog module reads; `recover` fills it in from the operator's DR_OFFSITE_* settings."""
        return {"PATH": self.path, "DR_OFFSITE_URL": self.url, "DR_ALLOWED_SIGNERS": str(self.signers),
                "DR_RESTIC_PASSWORD_FILE_PI": str(self.passwords["pi"]),
                "DR_RESTIC_PASSWORD_FILE_FORGE": str(self.passwords["forge"])}

    def secret(self, name):
        path = self.root / f"{name}-password"
        path.write_text(f"{name}-fixture")
        path.chmod(0o600)
        return path

    def signing_key(self, name):
        path = self.root / name
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(path)], check=True)
        return path

    def forget_ready(self):
        for files in self.ready.values():
            files.clear()

    def restic(self, repository, password, *args, cwd=None, **extra):
        env = {k: v for k, v in os.environ.items() if not k.startswith("RESTIC_")}
        env.update(RESTIC_REPOSITORY=str(repository), RESTIC_PASSWORD_FILE=str(password),
                   RESTIC_CACHE_DIR=str(self.root / "cache"), TZ="UTC", **extra)
        if cwd:
            env["PWD"] = str(cwd)
        return subprocess.run([self.real_restic, *args], cwd=cwd, env=env, check=True,
                              capture_output=True, text=True).stdout

    def capture(self, profile, moment, *, apps="app", edit=None, on_drive=True, taken=None):
        """Capture a snapshot, copy it to the drive and return the READY document describing it.

        `edit` changes the snapshot manifest before it is captured; READY hashes the edited file.
        `taken` is the time restic records, when it is not `moment`.
        """
        sid = snapshot_id(profile, moment)
        host = HOSTS[profile]
        stage = self.root / STAGING.strip("/") / sid
        (stage / "meta").mkdir(parents=True)
        versions = (TESTS.parent / "versions.lock.json").read_bytes()
        (stage / "meta/versions.lock.json").write_bytes(versions)
        (stage / "meta/host-packages.json").write_text('{"restic":"0.19.1"}')
        (stage / "payload.bin").write_bytes(b"never part of a metadata read" * 1000)
        entries, digest = control_plane(apps)
        manifest = json.loads((TESTS / "fixtures/snapshot-manifest.valid.json").read_text())
        manifest.update(host=host, profile=profile, snapshotId=sid, generation=generation_of(moment),
                        createdAt=iso(moment), versionLockSha256=hashlib.sha256(versions).hexdigest(),
                        forgeControlPlane=entries, forgeControlPlaneSha256=digest)
        # READY states what the capture meant to write, so an edit leaves the two disagreeing.
        ready = {name: manifest[name] for name in ("schemaVersion", "createdAt", "snapshotId", "host", "profile",
                                                   "generation", "forgeControlPlaneSha256")}
        if edit:
            edit(manifest)
        payload = json.dumps(manifest).encode()
        (stage / "snapshot-manifest.json").write_bytes(payload)

        source = self.root / "source" / profile
        drive = self.repositories / profile
        if not source.exists():
            source.parent.mkdir(exist_ok=True)
            self.restic(source, self.source_password, "init")
            drive.parent.mkdir(exist_ok=True)
            self.restic(drive, self.passwords[profile], "init", "--from-repo", str(source),
                        "--from-password-file", str(self.source_password), "--copy-chunker-params")
        output = self.restic(source, self.source_password, "backup", ".", "--json", "--host", host,
                             "--tag", f"dr-{profile}", "--time", f"{taken or moment:%Y-%m-%d %H:%M:%S}", cwd=stage)
        captured = [json.loads(line) for line in output.splitlines() if '"summary"' in line][-1]["snapshot_id"]
        if on_drive:
            self.restic(drive, self.passwords[profile], "copy", "--from-repo", str(source),
                        "--from-password-file", str(self.source_password), captured)
        ready.update(resticSnapshotId=captured,
                     snapshotManifest={"path": "snapshot-manifest.json",
                                       "sha256": hashlib.sha256(payload).hexdigest()},
                     objects=[{"path": "config", "bytes": 128, "sha256": "b" * 64}])
        return ready

    def publish(self, profile, ready, *, name=None, key=None, sign=True):
        """Put a READY document and its signature on the drive, named for what it was captured as."""
        name = name or f"{ready['generation']}.{ready['snapshotId']}.json"
        path = self.root / "signed" / name
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(ready))
        signature = Path(f"{path}.sig")
        signature.unlink(missing_ok=True)
        self.ready[profile][name] = path.read_bytes()
        if sign:
            subprocess.run(["ssh-keygen", "-q", "-Y", "sign", "-f", str(key or self.key),
                            "-n", "deniz-dr-ready", str(path)], check=True, capture_output=True)
            self.ready[profile][f"{name}.sig"] = signature.read_bytes()
        return name

    def restic_commands(self):
        return [json.loads(line) for line in self.restic_log.read_text().splitlines()]

    def answer(self, path, v2):
        """The body for a GET of `path`, or None for a 404."""
        if path == "/_drive/status":
            return json.dumps({"driveId": "recovery-test", "mode": "append-only", "lastSnapshot": {},
                               "freeBytes": 10**12, "totalBytes": 2 * 10**12}).encode()
        profile, _, rest = path.lstrip("/").partition("/")
        if profile not in HOSTS:
            return None
        if rest == "ready/":
            return json.dumps(sorted(self.ready[profile])).encode()
        if rest.startswith("ready/"):
            return self.ready[profile].get(rest.removeprefix("ready/"))
        repository = self.repositories / profile
        kind, _, name = rest.partition("/")
        if rest == "config":
            target = repository / "config"
        elif kind in RESTIC_TYPES and not name:
            files = [f for f in sorted((repository / kind).rglob("*")) if f.is_file()]
            return json.dumps([{"name": f.name, "size": f.stat().st_size} for f in files]
                              if v2 else [f.name for f in files]).encode()
        elif kind in RESTIC_TYPES and re.fullmatch(r"[0-9a-f]{64}", name):
            target = repository / kind / (Path(name[:2]) / name if kind == "data" else name)
        else:
            return None
        return target.read_bytes() if target.is_file() else None

    def handler(self):
        drive = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def reply(self, status, body=b"", content_type="application/octet-stream", **headers):
                self.send_response(status)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(body)))
                for header, value in headers.items():
                    self.send_header(header.replace("_", "-"), value)
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(body)

            def do_GET(self):
                path = self.path.split("?", 1)[0]
                drive.requests.append((self.command, path))
                v2 = "application/vnd.x.restic.rest.v2" in self.headers.get("Accept", "")
                body = drive.answer(path, v2)
                if body is None:
                    return self.reply(404)
                if path == "/_drive/status" or path.endswith("/ready/"):
                    return self.reply(200, body, "application/json")
                if path.endswith("/"):
                    return self.reply(200, body, f"application/vnd.x.restic.rest.v{2 if v2 else 1}")
                span = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
                if not span:
                    return self.reply(200, body, Accept_Ranges="bytes")
                start = int(span[1])
                part = body[start:int(span[2]) + 1 if span[2] else None]
                return self.reply(206, part, Content_Range=f"bytes {start}-{start + len(part) - 1}/{len(body)}")

            do_HEAD = do_GET

            def refuse(self):
                self.rfile.read(int(self.headers.get("Content-Length") or 0))
                drive.requests.append((self.command, self.path))
                self.reply(403)

            do_POST = do_PUT = do_DELETE = refuse

            def log_message(self, *_):
                pass

        return Handler
