"""offsite_sync.py's select/copy phases, its push timestamp, and the offsite-sync wrapper.

Boundaries replaced: `restic` and `curl` are shimmed on PATH. The restic shim
always delegates to the real binary and only adds a delay or a lock probe
around `restic copy`; the curl shim records its argv and never touches the
network.
"""
import datetime as dt
import json
import math
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import tempfile
import time
import unittest
from urllib.parse import urlsplit

from test_offsite_sync import World, generation_of, now, status_lines, tree
from test_dr_textfile import FREE, PUSH, DriveStub, drive_status, series

DR_ROOT = Path(__file__).resolve().parents[1]
WRAPPER = DR_ROOT / "offsite-sync"
COMMON = DR_ROOT / "lib" / "common.sh"
REAL_RESTIC = shutil.which("restic")
HAVE_TOOLS = bool(REAL_RESTIC and shutil.which("ssh-keygen"))
TEMP_PREFIX = ".deniz_dr_offsite_"


def write_executable(path, body):
    path.write_text(body)
    path.chmod(0o755)
    return path


def drive_snapshots(world, drive):
    env = world.restic_env(drive / "restic" / world.profile, world.offsite_password)
    output = subprocess.run([REAL_RESTIC, "snapshots", "--json", "--no-lock"], env=env,
                            check=True, capture_output=True, text=True).stdout
    return json.loads(output)


def snapshot_identities(snapshots):
    """What a copied snapshot is, independent of the repository it landed in."""
    return sorted((s["time"], s["hostname"], tuple(sorted(s.get("tags") or [])), s["tree"])
                  for s in snapshots)


def fresh_drive(path):
    path.mkdir(parents=True)
    (path / ".deniz-recovery-drive").write_text("recovery-test\n")
    return path


@unittest.skipUnless(HAVE_TOOLS, "needs restic and ssh-keygen")
class PhaseBase(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.plan = self.base / "plan.json"

    def world(self, profile="pi", name="world"):
        return World(self.base / name, profile)

    def select(self, world, *extra, env=None):
        return world.run("--phase", "select", "--plan-file", str(self.plan), *extra, env=env)

    def copy(self, world, *extra, env=None):
        return world.run("--phase", "copy", "--plan-file", str(self.plan), *extra, env=env)

    def assertOk(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


class SelectPhaseTest(PhaseBase):
    def test_select_exits_zero_and_writes_a_plan_with_repositories_and_items(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertOk(self.select(world))
        plan = json.loads(self.plan.read_text())
        self.assertIsInstance(plan, dict)
        self.assertIn("repositories", plan)
        self.assertIn("items", plan)

    def test_select_prints_nothing_on_success(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = self.select(world)
        self.assertOk(result)
        self.assertEqual(result.stdout, "")
        self.assertEqual(result.stderr, "")

    def test_select_writes_nothing_to_the_drive(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=2))
        world.ready(now() - dt.timedelta(hours=1))
        before = tree(world.drive)
        self.assertOk(self.select(world))
        self.assertEqual(tree(world.drive), before)

    def test_select_without_a_plan_file_is_refused(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run("--phase", "select")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_select_with_the_drive_offline_exits_3(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        (world.drive / ".deniz-recovery-drive").unlink()
        result = self.select(world)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)

    def test_select_stops_on_a_tampered_ready_manifest(self):
        world = self.world()
        path = world.ready(now() - dt.timedelta(hours=1))
        path.write_text(path.read_text() + " \n")
        result = self.select(world)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("STOP:", result.stdout + result.stderr)

    def test_select_stops_on_an_unsigned_ready_manifest(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1), sign=False)
        result = self.select(world)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("STOP:", result.stdout + result.stderr)


class CopyPhaseTest(PhaseBase):
    def test_copy_without_a_plan_file_is_refused(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertOk(self.select(world))
        result = world.run("--phase", "copy")
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_copy_after_select_copies_the_snapshots_and_publishes_their_manifests(self):
        world = self.world()
        moment = now() - dt.timedelta(hours=2)
        sources = [world.ready(moment), world.ready(moment + dt.timedelta(hours=1))]
        self.assertOk(self.select(world))
        self.assertOk(self.copy(world))
        self.assertEqual(len(world.drive_snapshots()), 2)
        ready = world.drive / "restic" / "pi" / "ready"
        for source in sources:
            published = ready / f"{generation_of(moment)}.{source.name}"
            self.assertEqual(published.read_bytes(), source.read_bytes())
            self.assertEqual(Path(str(published) + ".sig").read_bytes(),
                             Path(str(source) + ".sig").read_bytes())

    def test_copy_with_the_drive_offline_exits_3(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertOk(self.select(world))
        (world.drive / ".deniz-recovery-drive").unlink()
        result = self.copy(world)
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)

    def test_select_then_copy_leaves_the_drive_as_the_default_phase_does(self):
        world = self.world()
        moment = now() - dt.timedelta(hours=3)
        world.ready(moment)
        world.ready(moment + dt.timedelta(hours=1))
        world.ready(moment + dt.timedelta(hours=2))
        phased = world.drive
        single = fresh_drive(world.root / "drive-all")

        self.assertOk(self.select(world))
        self.assertOk(self.copy(world))
        self.assertOk(world.run("--local-drive", str(single), local=False))

        self.assertEqual(snapshot_identities(drive_snapshots(world, phased)),
                         snapshot_identities(drive_snapshots(world, single)))
        self.assertEqual(len(drive_snapshots(world, phased)), 3)
        self.assertEqual(tree(phased / "restic" / "pi" / "ready"),
                         tree(single / "restic" / "pi" / "ready"))


# ---------------------------------------------------------------------------
# Push timestamp and drive capacity
# ---------------------------------------------------------------------------


@unittest.skipUnless(HAVE_TOOLS, "needs restic and ssh-keygen")
class PushTimestampTest(unittest.TestCase):
    COPY_DELAY_SECONDS = 2

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.textfile = self.base / "textfile"
        self.textfile.mkdir()
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.copy_finished = self.base / "copy-finished"

    def metrics(self, profile="pi"):
        return self.textfile / f"deniz_dr_offsite_{profile}.prom"

    def push_timestamp(self, text):
        found = series(text, PUSH)
        self.assertEqual(len(found), 1, text)
        labels, value = found[0]
        self.assertEqual(labels, {"profile": "pi"})
        self.assertRegex(value, r"^\d+$")
        return int(value)

    def slow_copy_restic(self):
        """restic that, after a real `restic copy`, waits and records when the copy ended."""
        write_executable(self.bin / "restic", f"""#!/usr/bin/env bash
{shlex.quote(REAL_RESTIC)} "$@"
rc=$?
for argument in "$@"; do
  if [[ "$argument" == copy ]]; then
    sleep {self.COPY_DELAY_SECONDS}
    date +%s > {shlex.quote(str(self.copy_finished))}
    break
  fi
done
exit $rc
""")

    def env(self, world, **overrides):
        values = {"DR_TEXTFILE_DIR": str(self.textfile)}
        values.update(overrides)
        return world.env(**values)

    def test_the_push_timestamp_lies_within_the_run(self):
        world = World(self.base / "world")
        world.ready(now() - dt.timedelta(hours=1))
        started = math.floor(time.time())
        result = world.run(env=self.env(world))
        ended = math.ceil(time.time())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        value = self.push_timestamp(self.metrics().read_text())
        self.assertGreaterEqual(value, started)
        self.assertLessEqual(value, ended)

    def test_the_push_timestamp_is_taken_after_the_copy_not_at_scan_start(self):
        self.slow_copy_restic()
        world = World(self.base / "world")
        world.ready(now() - dt.timedelta(hours=1))
        started = math.floor(time.time())
        env = self.env(world, PATH=f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}")
        result = world.run(env=env)
        ended = math.ceil(time.time())
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue(self.copy_finished.exists(), "the run never invoked `restic copy`")
        copy_ended = int(self.copy_finished.read_text().strip())
        self.assertGreaterEqual(copy_ended - started, self.COPY_DELAY_SECONDS)
        value = self.push_timestamp(self.metrics().read_text())
        self.assertGreaterEqual(value, copy_ended)
        self.assertLessEqual(value, ended)

    def test_a_textfile_target_that_is_a_directory_leaves_the_copy_intact_and_no_temp_file(self):
        target = self.metrics()
        target.mkdir()
        (target / "keep").write_text("occupied\n")
        world = World(self.base / "world")
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(env=self.env(world))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(len(world.drive_snapshots()), 1)
        leftovers = [p.name for p in self.textfile.iterdir() if p.name.startswith(TEMP_PREFIX)]
        self.assertEqual(leftovers, [])
        self.assertTrue(target.is_dir())


class BrokenStatusDrive(DriveStub):
    """Serves a good status until a snapshot lands, then a broken one."""

    def __init__(self, root, status, breakage):
        super().__init__(root, status)
        self.breakage = breakage

    def handle(self, request, method):
        if urlsplit(request.path).path.rstrip("/") == "/_drive/status" and method in ("GET", "HEAD"):
            with self.lock:
                broken = self.snapshot_written
            if broken:
                return self.breakage(request, method == "HEAD")
        return super().handle(request, method)


def truncated_body(request, head):
    full = json.dumps(drive_status(freeBytes=250, totalBytes=1000)).encode()
    request.send_response(200)
    request.send_header("Content-Type", "application/json")
    request.send_header("Content-Length", str(len(full)))
    request.end_headers()
    if not head:
        request.wfile.write(full[: len(full) // 2])
        request.wfile.flush()
    request.close_connection = True


def truncated_json(request, head):
    payload = json.dumps(drive_status(freeBytes=250, totalBytes=1000)).encode()
    payload = payload[: len(payload) // 2]
    DriveStub.reply(request, 200, payload, "application/json", head)


def not_json(request, head):
    DriveStub.reply(request, 200, b"<html>gateway</html>", "text/html", head)


@unittest.skipUnless(HAVE_TOOLS, "needs restic and ssh-keygen")
class UnreadableCapacityTest(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.textfile = self.base / "textfile"
        self.textfile.mkdir()

    def push(self, breakage):
        stub = BrokenStatusDrive(self.base / "served", drive_status(freeBytes=250, totalBytes=1000),
                                 breakage).start()
        self.addCleanup(stub.stop)
        world = World(self.base / "world")
        world.ready(now() - dt.timedelta(hours=1))
        started = math.floor(time.time())
        result = world.run(local=False, env=world.env(DR_TEXTFILE_DIR=str(self.textfile),
                                                      DR_OFFSITE_URL=stub.url))
        ended = math.ceil(time.time())
        self.assertTrue(stub.snapshot_written, result.stdout + result.stderr)
        return result, started, ended

    def assertTimestampWithoutFreeRatio(self, result, started, ended):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        text = (self.textfile / "deniz_dr_offsite_pi.prom").read_text()
        self.assertEqual(series(text, FREE), [], text)
        found = series(text, PUSH)
        self.assertEqual(len(found), 1, text)
        self.assertGreaterEqual(int(found[0][1]), started)
        self.assertLessEqual(int(found[0][1]), ended)

    def test_a_status_body_cut_short_of_its_content_length_still_records_the_push(self):
        self.assertTimestampWithoutFreeRatio(*self.push(truncated_body))

    def test_a_status_body_of_truncated_json_still_records_the_push(self):
        self.assertTimestampWithoutFreeRatio(*self.push(truncated_json))

    def test_a_status_body_that_is_not_json_still_records_the_push(self):
        self.assertTimestampWithoutFreeRatio(*self.push(not_json))


# ---------------------------------------------------------------------------
# The offsite-sync wrapper
# ---------------------------------------------------------------------------


@unittest.skipUnless(HAVE_TOOLS, "needs restic and ssh-keygen")
class WrapperTest(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.bin = self.base / "bin"
        self.bin.mkdir()
        self.curl_calls = self.base / "curl-calls"
        write_executable(self.bin / "curl", f"""#!/usr/bin/env bash
printf '%s\\n' "$*" >> {shlex.quote(str(self.curl_calls))}
exit 0
""")
        self.world = World(self.base / "world")
        (self.world.remote / "locks").mkdir(parents=True, exist_ok=True)
        self.world.ready(now() - dt.timedelta(hours=1))
        self.lock = self.world.remote / "locks" / f"{self.world.host}.lock"

    def run_wrapper(self, **overrides):
        values = {"DR_TEXTFILE_DIR": str(self.base / "no-textfile"),
                  "PATH": f"{self.bin}{os.pathsep}{os.environ.get('PATH', '')}"}
        values.update(overrides)
        return subprocess.run(["bash", str(WRAPPER), "--profile", self.world.profile, "--execute",
                               "--local-drive", str(self.world.drive)],
                              env=self.world.env(**values), capture_output=True, text=True, timeout=300)

    def curl_invocations(self):
        return self.curl_calls.read_text().splitlines() if self.curl_calls.exists() else []

    def assertCopied(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        statuses = status_lines(result.stdout)
        self.assertTrue(statuses, result.stdout)
        self.assertEqual(statuses[-1].get("phase"), "completed", result.stdout)
        self.assertEqual(len(self.world.drive_snapshots()), 1)

    def test_a_well_formed_heartbeat_url_is_pinged_after_a_successful_run(self):
        """Control for the malformed case: proves the heartbeat is read from this variable."""
        result = self.run_wrapper(DR_OFFSITE_HEARTBEAT_URL="https://uptime.betterstack.com/api/v1/heartbeat/abc123")
        self.assertCopied(result)
        self.assertTrue(self.curl_invocations(), "curl was never invoked for a valid heartbeat URL")

    def test_a_malformed_heartbeat_url_never_reaches_curl_and_the_run_still_succeeds(self):
        for url in ("not a url", "uptime.betterstack.com/api/v1/heartbeat/abc123", "https://",
                    "-o/tmp/heartbeat-injected"):
            with self.subTest(url=url):
                if self.curl_calls.exists():
                    self.curl_calls.unlink()
                result = self.run_wrapper(DR_OFFSITE_HEARTBEAT_URL=url)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                self.assertEqual(self.curl_invocations(), [])

    def test_the_host_lock_is_free_while_the_copy_runs(self):
        probe = self.base / "lock-probe"
        write_executable(self.bin / "restic", f"""#!/usr/bin/env bash
for argument in "$@"; do
  if [[ "$argument" == copy ]]; then
    (
      source {shlex.quote(str(COMMON))}
      if dr_try_lock {shlex.quote(str(self.lock))}; then
        echo free >> {shlex.quote(str(probe))}
        rm -rf -- {shlex.quote(str(self.lock))}
      else
        echo held >> {shlex.quote(str(probe))}
      fi
    )
    break
  fi
done
exec {shlex.quote(REAL_RESTIC)} "$@"
""")
        result = self.run_wrapper()
        self.assertCopied(result)
        self.assertTrue(probe.exists(), "`restic copy` was never invoked under the wrapper")
        self.assertEqual(set(probe.read_text().split()), {"free"})


if __name__ == "__main__":
    unittest.main()
