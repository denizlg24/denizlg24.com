"""drive-enrol, drive-maintenance, dr_textfile's failure path, and recover's drive-source preflight.

Boundaries replaced: child commands of drive-enrol are wrapped on PATH by
shims that record argv and exec the real binary; `rm` is shimmed to fail for
dr_textfile; drive-maintenance talks to a local HTTP stand-in for the
Recovery Drive app. recover only runs with --check-only, a private config in
a temporary directory, and a closed loopback drive URL.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest

DR_ROOT = Path(__file__).resolve().parents[1]
DRIVE_ENROL = DR_ROOT / "drive-enrol"
DRIVE_MAINTENANCE = DR_ROOT / "drive-maintenance"
RECOVER = DR_ROOT / "recover"
TELEMETRY = DR_ROOT / "lib" / "telemetry.sh"

AUTH_KEY = "tskey-auth-kTESTSECRETauthkey0123456789"
BETTER_STACK_URL = "https://uptime.betterstack.com/api/v1/heartbeat/TESTSECRETheartbeat42"
CONTROL_TOKEN = "cp-token-TESTSECRETcontrol9876543210"

# Every external command drive-enrol could plausibly hand a value to.
WRAPPED_COMMANDS = ("jq", "openssl", "base64", "ssh-keygen", "cat", "cp", "mv", "install", "chmod",
                    "mkdir", "tee", "sed", "awk", "tr", "head", "tail", "python3", "curl", "date",
                    "mktemp", "rm", "ln", "touch", "dd", "find", "env", "xargs", "printf", "echo",
                    "shasum", "sha256sum", "uuidgen", "od", "hexdump", "stat", "sync", "tailscale")


def clean_env(**overrides):
    env = {k: v for k, v in os.environ.items() if not k.startswith("DR_")}
    for name, value in overrides.items():
        if value is None:
            env.pop(name, None)
        else:
            env[name] = value
    return env


def string_values(value):
    if isinstance(value, str):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from string_values(item)
    elif isinstance(value, list):
        for item in value:
            yield from string_values(item)


def listing(root):
    return sorted(str(p.relative_to(root)) for p in Path(root).rglob("*"))


# ---------------------------------------------------------------------------
# drive-enrol
# ---------------------------------------------------------------------------


@unittest.skipUnless(shutil.which("ssh-keygen") and shutil.which("jq") and shutil.which("openssl"),
                     "needs ssh-keygen, jq and openssl")
class DriveEnrolTest(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.volume = self.base / "volume"
        self.volume.mkdir()
        self.key = self.base / "signing"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(self.key)], check=True)
        self.auth_key_file = self.secret("auth-key", AUTH_KEY)
        self.control_token_file = self.secret("control-token", CONTROL_TOKEN)

    def secret(self, name, value):
        path = self.base / name
        path.write_text(value + "\n")
        path.chmod(0o600)
        return path

    def enrol(self, *extra, env=None):
        args = ["bash", str(DRIVE_ENROL), "--volume", str(self.volume), "--signing-key", str(self.key),
                *extra]
        return subprocess.run(args, env=env or clean_env(), capture_output=True, text=True, timeout=120)

    def with_secrets(self, *extra):
        return ("--auth-key-file", str(self.auth_key_file), "--better-stack-url", BETTER_STACK_URL,
                "--control-plane-url", "https://forge.example.com",
                "--control-plane-token-file", str(self.control_token_file), *extra)

    def config(self):
        found = [p for p in self.volume.rglob("config.json") if p.is_file()]
        self.assertEqual(len(found), 1, listing(self.volume))
        return json.loads(found[0].read_text())

    def test_the_default_port_is_accepted(self):
        result = self.enrol()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.config()

    def test_an_explicit_port_8000_is_accepted(self):
        result = self.enrol("--port", "8000")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.config()

    def test_any_other_port_is_refused_naming_tcp_8000_and_writes_nothing(self):
        for port in ("8443", "80", "443", "9000", "0", "65536", "-1", "abc", "8000abc", ""):
            with self.subTest(port=port):
                result = self.enrol("--port", port)
                output = result.stdout + result.stderr
                self.assertEqual(result.returncode, 1, output)
                self.assertIn("TCP", output)
                self.assertIn("8000", output)
                self.assertEqual(listing(self.volume), [])

    def recording_path(self, log):
        """A PATH whose commands log their argv (NUL-separated) and exec the real binary."""
        shims = self.base / "shims"
        shims.mkdir()
        original = os.environ.get("PATH", "")
        for name in WRAPPED_COMMANDS:
            real = shutil.which(name, path=original)
            if not real:
                continue
            shim = shims / name
            shim.write_text(f"""#!/bin/bash
{{ printf '%s\\0' {shlex.quote(name)} "$@"; printf '\\n'; }} >> {shlex.quote(str(log))}
exec {shlex.quote(real)} "$@"
""")
            shim.chmod(0o755)
        return f"{shims}{os.pathsep}{original}"

    def test_secrets_never_appear_on_a_child_process_argv(self):
        log = self.base / "argv.log"
        result = self.enrol(*self.with_secrets(), env=clean_env(PATH=self.recording_path(log)))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        recorded = log.read_bytes().decode() if log.exists() else ""
        self.assertIn("jq", [part.strip() for part in recorded.split("\0")], "the argv recorder never saw jq run")
        for secret in (AUTH_KEY, BETTER_STACK_URL, CONTROL_TOKEN):
            self.assertNotIn(secret, recorded)

    def test_secrets_are_written_into_config_json(self):
        result = self.enrol(*self.with_secrets())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        values = list(string_values(self.config()))
        for secret in (AUTH_KEY, BETTER_STACK_URL, CONTROL_TOKEN):
            self.assertTrue(any(secret in value for value in values), f"{secret[:12]}... missing")

    def test_secrets_reach_config_json_while_their_commands_are_recorded(self):
        log = self.base / "argv.log"
        result = self.enrol(*self.with_secrets(), env=clean_env(PATH=self.recording_path(log)))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        values = list(string_values(self.config()))
        for secret in (AUTH_KEY, BETTER_STACK_URL, CONTROL_TOKEN):
            self.assertTrue(any(secret in value for value in values), f"{secret[:12]}... missing")


# ---------------------------------------------------------------------------
# drive-maintenance
# ---------------------------------------------------------------------------


class AppStub:
    """GET /_drive/status answers like the Recovery Drive app; every other request gets `answer`."""

    STATUS = {"driveId": "recovery-test", "mode": "append-only", "lastSnapshot": {},
              "freeBytes": 250, "totalBytes": 1000}

    def __init__(self, code, body, content_type):
        self.answer = (code, body, content_type)
        self.requests = []
        stub = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def respond(self):
                length = int(self.headers.get("Content-Length") or 0)
                body = self.rfile.read(length) if length else b""
                stub.requests.append((self.command, self.path, body))
                if self.command == "GET" and self.path.split("?")[0].rstrip("/") == "/_drive/status":
                    code, payload, kind = 200, json.dumps(stub.STATUS).encode(), "application/json"
                else:
                    code, payload, kind = stub.answer
                self.send_response(code)
                self.send_header("Content-Type", kind)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            do_GET = do_POST = do_PUT = do_DELETE = respond

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    def posts(self):
        return [r for r in self.requests if r[0] == "POST"]


def json_documents(text):
    decoder = json.JSONDecoder()
    found = []
    position = 0
    while True:
        start = text.find("{", position)
        if start < 0:
            return found
        try:
            value, end = decoder.raw_decode(text, start)
        except ValueError:
            position = start + 1
            continue
        found.append(value)
        position = end


@unittest.skipUnless(shutil.which("ssh-keygen") and shutil.which("curl"), "needs ssh-keygen and curl")
class DriveMaintenanceTest(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.key = self.base / "owner"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(self.key)], check=True)

    def app(self, code, body, content_type):
        stub = AppStub(code, body, content_type)
        self.addCleanup(stub.stop)
        return stub

    def open_window(self, stub):
        return subprocess.run(["bash", str(DRIVE_MAINTENANCE), "--url", stub.url, "--key", str(self.key)],
                              env=clean_env(), capture_output=True, text=True, timeout=120)

    def test_a_502_with_a_plain_text_body_exits_1_reporting_the_status(self):
        stub = self.app(502, b"Bad Gateway: upstream recovery-drive unreachable\n", "text/plain")
        result = self.open_window(stub)
        self.assertTrue(stub.posts(), "the grant was never posted")
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn("(HTTP 502)", result.stdout + result.stderr)

    def test_a_200_json_answer_is_printed_and_exits_0(self):
        answer = {"mode": "maintenance", "maintenanceUntil": "2026-12-04T12:00:00Z", "driveId": "recovery-test"}
        stub = self.app(200, json.dumps(answer).encode(), "application/json")
        result = self.open_window(stub)
        self.assertTrue(stub.posts(), "the grant was never posted")
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(answer, json_documents(result.stdout), result.stdout)

    def test_a_non_200_json_answer_exits_1(self):
        for code in (400, 403, 409, 500):
            with self.subTest(code=code):
                stub = self.app(code, json.dumps({"error": "grant refused"}).encode(), "application/json")
                result = self.open_window(stub)
                self.assertTrue(stub.posts(), "the grant was never posted")
                self.assertEqual(result.returncode, 1, result.stdout + result.stderr)


# ---------------------------------------------------------------------------
# dr_textfile when publication and cleanup both fail
# ---------------------------------------------------------------------------


@unittest.skipIf(os.geteuid() == 0, "root ignores directory permissions")
class TextfileDoubleFailureTest(unittest.TestCase):
    CONTENT = "# TYPE deniz_test_gauge gauge\ndeniz_test_gauge 42\n"

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.textfile = self.base / "textfile"
        self.textfile.mkdir()
        # A sealed, non-empty directory where the .prom file belongs: nothing can be renamed onto or into it.
        self.target = self.textfile / "deniz_test.prom"
        self.target.mkdir()
        (self.target / "occupant").write_text("occupied\n")
        self.target.chmod(0o555)
        self.addCleanup(self.target.chmod, 0o755)
        self.shims = self.base / "shims"
        self.shims.mkdir()
        rm = self.shims / "rm"
        rm.write_text("#!/bin/sh\nexit 1\n")
        rm.chmod(0o755)

    def test_returns_zero_under_set_e_when_publish_and_temp_removal_both_fail(self):
        script = (f"set -Eeuo pipefail\nsource {shlex.quote(str(TELEMETRY))}\n"
                  "dr_textfile deniz_test\necho \"rc=$?\"\necho reached\n")
        env = clean_env(DR_TEXTFILE_DIR=str(self.textfile),
                        PATH=f"{self.shims}{os.pathsep}{os.environ.get('PATH', '')}")
        result = subprocess.run(["bash", "-c", script], input=self.CONTENT, env=env,
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.split(), ["rc=0", "reached"], result.stderr)
        self.assertTrue(self.target.is_dir())
        self.assertEqual(sorted(p.name for p in self.target.iterdir()), ["occupant"])


# ---------------------------------------------------------------------------
# recover --source drive: which offsite password files a profile needs
# ---------------------------------------------------------------------------


PI_VAR = "DR_OFFSITE_RESTIC_PASSWORD_FILE_PI"
FORGE_VAR = "DR_OFFSITE_RESTIC_PASSWORD_FILE_FORGE"
BREAK_GLASS_KEYS = ("TAILSCALE_OAUTH_CLIENT_ID", "TAILSCALE_OAUTH_CLIENT_SECRET", "GHCR_USERNAME",
                    "GHCR_TOKEN", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_ZONE_ID",
                    "CLOUDFLARE_DR_TUNNEL_ID", "CLOUDFLARE_DR_TUNNEL_TOKEN", "BETTERSTACK_API_TOKEN",
                    "HETZNER_TOKEN", "DIGITALOCEAN_TOKEN", "DEPLOY_AGENT_TOKEN")


IS_MACOS = sys.platform == "darwin"


class RecoverFixture(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.home = self.base / "home"
        self.home.mkdir()
        self.passwords = {PI_VAR: self.private("offsite-pi", "pi-offsite"),
                          FORGE_VAR: self.private("offsite-forge", "forge-offsite")}
        lines = [f"DR_RESTIC_PASSWORD_FILE_PI={self.private('t1-pi', 'pi')}",
                 f"DR_RESTIC_PASSWORD_FILE_FORGE={self.private('t1-forge', 'forge')}",
                 "DR_HETZNER_SSH_KEY_ID=123456"]
        lines += [f"DR_{key}=placeholder" for key in BREAK_GLASS_KEYS]
        self.break_glass = self.private("break-glass.env", "\n".join(lines))

    def private(self, name, text):
        path = self.base / name
        path.write_text(text + "\n")
        path.chmod(0o600)
        return path

    def recover(self, profile, *configured, source=("--source", "drive")):
        lines = [f"DR_LOCAL_CACHE={self.base / 'cache'}", f"DR_BREAK_GLASS_FILE={self.break_glass}"]
        lines += [f"{name}={self.passwords[name]}" for name in configured]
        config = self.private("config.env", "\n".join(lines))
        env = {"PATH": os.environ.get("PATH", ""), "HOME": str(self.home),
               "TMPDIR": str(self.base), "DR_ICLOUD_HELPER": "/usr/bin/true"}
        return subprocess.run(["bash", str(RECOVER), "--config", str(config), "--profile", profile,
                               *source, "--drive-url", "http://127.0.0.1:9", "--check-only"],
                              env=env, capture_output=True, text=True, timeout=120)


@unittest.skipUnless(IS_MACOS, "recover runs only on macOS; elsewhere it stops before the password check")
class RecoverDrivePasswordTest(RecoverFixture):
    def assertDiesNaming(self, result, variable):
        output = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, output)
        self.assertIn(variable, output)

    def assertDoesNotAskFor(self, result, variable):
        self.assertNotIn(variable, result.stdout + result.stderr)

    def test_pi_without_its_offsite_password_dies_naming_it(self):
        self.assertDiesNaming(self.recover("pi", FORGE_VAR), PI_VAR)

    def test_the_drive_is_the_default_source(self):
        self.assertDiesNaming(self.recover("pi", FORGE_VAR, source=()), PI_VAR)

    def test_an_icloud_recovery_asks_for_no_offsite_password(self):
        result = self.recover("pi", source=("--source", "icloud"))
        self.assertDoesNotAskFor(result, PI_VAR)

    def test_pi_does_not_require_the_forge_offsite_password(self):
        self.assertDoesNotAskFor(self.recover("pi", PI_VAR), FORGE_VAR)

    def test_forge_without_its_offsite_password_dies_naming_it(self):
        self.assertDiesNaming(self.recover("forge", PI_VAR), FORGE_VAR)

    def test_forge_does_not_require_the_pi_offsite_password(self):
        self.assertDoesNotAskFor(self.recover("forge", FORGE_VAR), PI_VAR)

    def test_all_without_the_pi_offsite_password_dies_naming_it(self):
        self.assertDiesNaming(self.recover("all", FORGE_VAR), PI_VAR)

    def test_all_without_the_forge_offsite_password_dies_naming_it(self):
        self.assertDiesNaming(self.recover("all", PI_VAR), FORGE_VAR)

    def test_all_with_both_offsite_passwords_asks_for_neither(self):
        result = self.recover("all", PI_VAR, FORGE_VAR)
        self.assertDoesNotAskFor(result, PI_VAR)
        self.assertDoesNotAskFor(result, FORGE_VAR)


@unittest.skipIf(IS_MACOS, "only meaningful off macOS")
class RecoverOutsideMacosTest(RecoverFixture):
    def test_stops_with_a_non_zero_exit_saying_it_must_run_on_macos(self):
        result = self.recover("all", PI_VAR, FORGE_VAR)
        output = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, output)
        self.assertIn("recover must run on macOS", output)


if __name__ == "__main__":
    unittest.main()
