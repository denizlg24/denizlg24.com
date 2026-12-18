"""Shared fixtures for the flatten tooling's offline tests.

Boundaries replaced: every way the commands reach a machine or an engine is a
shim that records its argv and stdin and fails as an unreachable engine would:
the <SIDE>_DOCKER / _COMPOSE / _SH adapters, `docker`, `sudo`, `ssh`,
`systemctl` and friends on PATH. RSYNC_BIN is a shim that records and succeeds
without copying. The config file is private to a temporary directory and handed
over through FLATTEN_ENV, the variable rehearse.sh uses. Nothing runs as root.
"""
import os
from pathlib import Path
import re
import signal
import socket
import stat
import subprocess
import tempfile
import time

REPO_ROOT = Path(__file__).resolve().parents[3]
FLATTEN = REPO_ROOT / "infra" / "flatten"
INSTALLER = REPO_ROOT / "infra" / "systemd" / "forge-platform-install"
BASH = os.environ.get("FLATTEN_TEST_BASH", "bash")
TIMEOUT = int(os.environ.get("FLATTEN_TEST_TIMEOUT", "60"))

FAILING_SHIMS = ("docker", "sudo", "ssh", "systemctl", "virsh", "lvcreate", "lvextend", "lvremove",
                 "mkfs.ext4", "mount", "umount", "psql", "pg_ctl", "pg_basebackup", "mongosh", "mongo",
                 "redis-cli", "guest-docker", "host-docker",
                 "guest-compose", "host-compose", "guest-sh", "host-sh", "state-prepare")
SUCCEEDING_SHIMS = ("rsync",)

# What a write, a stop or a promotion looks like on any adapter or tool.
MUTATING = re.compile(
    r"\b(compose\b.*\b(stop|start|up|down|restart|rm|kill)\b"
    r"|systemctl\s+(start|stop|restart|enable|disable|mask|unmask|daemon-reload)"
    r"|alter\s+system|pg_promote|pg_ctl\s+promote|pg_basebackup|pg_drop_replication_slot"
    r"|drop\s+role|create\s+role|replicaof|slaveof|fsynclock|fsyncunlock|client\s+(un)?pause"
    r"|rs\.reconfig|replsetreconfig|rs\.add|rs\.remove|autostart|rm\s+-r|lvcreate|lvremove|mkfs"
    r"|flushall|flushdb)",
    re.IGNORECASE,
)
PLAN_LINE = re.compile(r"^\s*DRY-RUN\b", re.MULTILINE)
PROMPT_SECONDS = 30
FAKE_DIGEST = "sha256:" + "ab" * 32


def unprivileged():
    return hasattr(os, "geteuid") and os.geteuid() != 0


def closed_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


def snapshot(root, ignore=()):
    """Every path under root with its mode, and for files and links their size and mtime. A directory's
    own size and mtime are left out: they move when an ignored entry inside it is written."""
    root = Path(root)
    found = {}
    for path in sorted(root.rglob("*")):
        relative = str(path.relative_to(root))
        if any(relative == item or relative.startswith(item + os.sep) for item in ignore):
            continue
        info = path.lstat()
        kind = stat.S_IFMT(info.st_mode)
        if kind == stat.S_IFDIR:
            found[relative] = (kind, stat.S_IMODE(info.st_mode))
        else:
            found[relative] = (kind, info.st_size, info.st_mtime_ns, stat.S_IMODE(info.st_mode))
    return found


class Run:
    def __init__(self, status, stdout, stderr, elapsed):
        self.status = status
        self.stdout = stdout
        self.stderr = stderr
        self.elapsed = elapsed

    @property
    def output(self):
        return f"--- stdout\n{self.stdout}--- stderr\n{self.stderr}"

    @property
    def last_stdout_line(self):
        return last_line(self.stdout)


def run_bounded(argv, env, cwd, timeout=TIMEOUT):
    """Runs argv in its own process group, stdout and stderr kept apart; a run that outlives the timeout has
    its whole group killed and fails the test as a hang."""
    with tempfile.TemporaryFile(mode="w+") as out, tempfile.TemporaryFile(mode="w+") as err:
        started = time.monotonic()
        process = subprocess.Popen(argv, env=env, cwd=cwd, stdin=subprocess.DEVNULL, stdout=out, stderr=err,
                                   text=True, start_new_session=True)
        try:
            status = process.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait()
            out.seek(0)
            err.seek(0)
            raise AssertionError(f"{' '.join(argv[1:])} still running after {timeout}s:\n"
                                 f"--- stdout\n{out.read()}--- stderr\n{err.read()}")
        elapsed = time.monotonic() - started
        out.seek(0)
        err.seek(0)
        return Run(status, out.read(), err.read(), elapsed)


def last_line(output):
    lines = [line for line in output.splitlines() if line.strip()]
    return lines[-1] if lines else ""


class Workspace:
    """A private config, state dir, data dirs and shims in one temporary directory."""

    def __init__(self):
        self._directory = tempfile.TemporaryDirectory(prefix="flatten-test-")
        self.root = Path(os.path.realpath(self._directory.name))
        self.shims = self.root / "shims"
        self.log = self.root / "shim.log"
        self.state = self.root / "state"
        self.data = self.root / "data"
        self.config = self.root / "flatten.env"
        self.images = self.root / "images.env"
        self.shims.mkdir()
        self.state.mkdir()
        self.log.write_text("")
        for name in FAILING_SHIMS:
            self._shim(name, 1, reads_stdin=True)
        for name in SUCCEEDING_SHIMS:
            self._shim(name, 0, reads_stdin=False)
        self._data_dirs()
        self.images.write_text("".join(
            f"{name}={image}@{FAKE_DIGEST}\n" for name, image in (
                ("POSTGRES_IMAGE", "postgres:16-alpine"),
                ("MONGO_IMAGE", "mongo:8.2.11"),
                ("MONGOT_IMAGE", "mongodb/mongodb-community-search:1.70.1"),
                ("REDIS_IMAGE", "redis:7-alpine"),
                ("MEILI_IMAGE", "getmeili/meilisearch:v1.38"),
            )))
        self.write_config()

    def cleanup(self):
        self._directory.cleanup()

    def _shim(self, name, status, reads_stdin):
        # Adapters and docker take scripts on stdin; rsync never reads it, and a shim that did would eat the
        # input of a `while read` loop over the trees.
        read = f"if [ ! -t 0 ]; then sed 's/^/    stdin: /' >> '{self.log}'; fi" if reads_stdin else ""
        path = self.shims / name
        path.write_text(f"""#!/bin/sh
{{ printf '%s' '{name}'; for arg in "$@"; do printf ' %s' "$arg"; done; printf '\\n'; }} >> '{self.log}'
{read}
if [ {status} -ne 0 ]; then echo '{name}: not reachable in this test' >&2; fi
exit {status}
""")
        path.chmod(0o755)

    def _data_dirs(self):
        for side in ("guest", "host"):
            for name in ("postgres", "mongo", "redis", "meilisearch", "ssd", "hdd", "pi-env", "markets"):
                directory = self.data / side / name
                directory.mkdir(parents=True)
                if side == "guest":
                    (directory / "sentinel").write_text(f"{side} {name}\n")

    def path(self, side, name):
        return self.data / side / name

    def values(self):
        port = closed_port()
        guest, host = "guest", "host"
        return {
            "STATE_DIR": str(self.state),
            "PLATFORM_IMAGES_FILE": str(self.images),
            "GUEST_TOOL_NETWORK": "host",
            "HOST_TOOL_NETWORK": "host",
            "GUEST_DOCKER": str(self.shims / "guest-docker"),
            "HOST_DOCKER": str(self.shims / "host-docker"),
            "GUEST_COMPOSE": str(self.shims / "guest-compose"),
            "HOST_COMPOSE": str(self.shims / "host-compose"),
            "GUEST_SH": str(self.shims / "guest-sh"),
            "HOST_SH": str(self.shims / "host-sh"),
            "GUEST_PG_HOST": "127.0.0.1", "GUEST_PG_PORT": str(port), "GUEST_PG_USER": "denizcloud",
            "GUEST_PG_PASSWORD": "guest-pg-secret", "GUEST_PG_DB": "denizcloud",
            "HOST_PG_HOST": "127.0.0.1", "HOST_PG_PORT": str(port), "HOST_PG_USER": "denizcloud",
            "HOST_PG_PASSWORD": "host-pg-secret", "HOST_PG_DB": "denizcloud",
            "HOST_PG_REPL_HOST": "127.0.0.1",
            "GUEST_PGDATA_MOUNT": str(self.path(guest, "postgres")),
            "HOST_PGDATA_MOUNT": str(self.path(host, "postgres")),
            "HOST_PG_REPL_CIDR": "127.0.0.1/32", "GUEST_PG_REPL_CIDR": "127.0.0.1/32",
            "GUEST_MONGO_HOST": "127.0.0.1", "GUEST_MONGO_PORT": str(port), "GUEST_MONGO_USER": "root",
            "GUEST_MONGO_PASSWORD": "guest-mongo-secret",
            "HOST_MONGO_HOST": "127.0.0.1", "HOST_MONGO_PORT": str(port), "HOST_MONGO_USER": "root",
            "HOST_MONGO_PASSWORD": "host-mongo-secret",
            "GUEST_MONGO_MEMBER": f"127.0.0.1:{port}", "HOST_MONGO_MEMBER": f"127.0.0.1:{port}",
            "GUEST_MONGO_INTERNAL_MEMBER": "mongodb:27017", "HOST_MONGO_INTERNAL_MEMBER": "mongodb:27017",
            "GUEST_MONGO_DATA_MOUNT": str(self.path(guest, "mongo")),
            "HOST_MONGO_DATA_MOUNT": str(self.path(host, "mongo")),
            "GUEST_REDIS_HOST": "127.0.0.1", "GUEST_REDIS_PORT": str(port),
            "GUEST_REDIS_PASSWORD": "guest-redis-secret",
            "HOST_REDIS_HOST": "127.0.0.1", "HOST_REDIS_PORT": str(port),
            "HOST_REDIS_PASSWORD": "host-redis-secret",
            "HOST_REDIS_REPL_HOST": "127.0.0.1",
            "GUEST_REDIS_DATA_MOUNT": str(self.path(guest, "redis")),
            "HOST_REDIS_DATA_MOUNT": str(self.path(host, "redis")),
            "GUEST_MEILI_HOST": "127.0.0.1", "GUEST_MEILI_PORT": str(port), "GUEST_MEILI_KEY": "guest-meili",
            "HOST_MEILI_HOST": "127.0.0.1", "HOST_MEILI_PORT": str(port), "HOST_MEILI_KEY": "host-meili",
            "GUEST_MEILI_DATA_DIR": str(self.path(guest, "meilisearch")),
            "HOST_MEILI_DATA_DIR": str(self.path(host, "meilisearch")),
            "RSYNC_BIN": str(self.shims / "rsync"),
            "RSYNC_SSH": "ssh -o BatchMode=yes",
            "RSYNC_REMOTE_PATH": "rsync",
            "GUEST_RSYNC_PREFIX": "",
            "HOST_RSYNC_PREFIX": "",
            "SYNC_TREES": "\n".join(
                f"{name}|{self.path(guest, name)}/|{self.path(host, name)}/" for name in ("ssd", "hdd")),
            "SYNC_EXCLUDES": ".s3-v2-temp .tus-partial .archives",
            "SYNC_STATE": f"pi-env|{self.path(guest, 'pi-env')}/|{self.path(host, 'pi-env')}/",
            "GUEST_STATE_PREPARE": str(self.shims / "state-prepare"),
            "MEILI_SYNC": "1",
            "GUEST_FENCE_UNITS": "picron.service nutrition-api.service smbd.service nmbd.service",
            "GUEST_FENCE_SERVICES": "api",
            "GUEST_FENCE_MARKETS_DIR": str(self.path(guest, "markets")),
            "HOST_FENCE_UNITS": "picron.service",
            "HOST_FENCE_SERVICES": "api",
            "GUEST_VIRSH_DOMAIN": "cloud-home-test",
            "GUEST_TUNNEL_UNIT": "cloudflared.service",
            "HOST_TUNNEL_UNIT": "cloudflared-platform.service",
            "HOST_LAN_IP": "192.0.2.10",
            "FORGE_AGENT_ENV": str(self.root / "agent.env"),
            "CONTROL_PLANE_LOOPBACK_URL": f"http://127.0.0.1:{port}",
            "HOST_FREE_BYTES_CMD": "echo 999999999999999",
            "CAPACITY_MARGIN_PERCENT": "15",
        }

    def write_config(self, drop=(), override=None):
        values = self.values()
        values.update(override or {})
        lines = [f'{key}="{value}"' for key, value in values.items() if key not in drop]
        self.config.write_text("\n".join(lines) + "\n")
        self.config.chmod(0o600)

    def env(self, config=None):
        env = {key: value for key, value in os.environ.items()
               if not key.startswith(("GUEST_", "HOST_", "FLATTEN", "PLATFORM_", "STATE_DIR", "SYNC_",
                                      "RSYNC_", "MEILI_", "DOCKER_"))}
        env["PATH"] = f"{self.shims}{os.pathsep}{env.get('PATH', '/usr/bin:/bin')}"
        env["FLATTEN_ENV"] = str(config or self.config)
        return env

    def run(self, command, *args, config=None, timeout=TIMEOUT):
        return run_bounded([BASH, str(FLATTEN / command), *args], self.env(config), self.root, timeout)

    def shim_calls(self):
        return self.log.read_text()

    def mutations(self):
        """Adapter calls and script lines that would act; a script line that only prints is not one."""
        found = []
        for line in self.shim_calls().splitlines():
            body = line.split("stdin: ", 1)[1].lstrip() if "    stdin: " in line else line
            if body.startswith(("echo ", "printf ", "#")):
                continue
            if MUTATING.search(body):
                found.append(line)
        return found

    def rsync_calls(self):
        return [line for line in self.shim_calls().splitlines() if line.startswith("rsync ")]

    def files(self):
        """The workspace minus the shim log and the step timings the README says accumulate."""
        return snapshot(self.root, ignore=("shim.log", os.path.join("state", "timings.tsv")))

    def state_files(self):
        """Everything in the state dir, timings included."""
        return snapshot(self.state)
