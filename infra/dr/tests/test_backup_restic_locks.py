"""`backup --profile forge --execute` against leftover and live restic locks.

Every test runs the real command in its own disposable container (see
backup-host/), on a real restic repository, once with the restic 0.16 that
Ubuntu 24.04 ships and once with a current release: they report a locked
repository with different exit codes.

Replaced inside the container: `dig` (the active-site lease), `curl` (the
control plane's image inventory), `docker` (the running deployments) and
`dpkg-query` (package versions). `restic` is a pass-through to the real binary
that can run a hook around one subcommand; only the tests of failures other
than locks answer in restic's place, and they say so.

No two tests share a container, so they run a few at a time (see load_tests).
"""
import concurrent.futures
import dataclasses
import datetime as dt
import functools
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import threading
import unittest

DR_ROOT = Path(__file__).resolve().parents[1]
FIXTURE = Path(__file__).resolve().parent / "backup-host"
HOST = "forge"
WORKERS = 4
PASSWORD_FILE = "/etc/deniz-dr/forge-restic-password"
UTC = dt.timezone.utc
# CI must never pass by skipping this file.
HAVE_DOCKER = bool(os.environ.get("CI")) or (
    shutil.which("docker") is not None
    and subprocess.run(["docker", "info"], capture_output=True).returncode == 0)


@dataclasses.dataclass(frozen=True)
class Seed:
    """A snapshot that is in the repository before the backup runs."""
    name: str
    snapshot: str
    packs: frozenset
    data_pack: str
    kept: bool


@dataclasses.dataclass(frozen=True)
class Seeded:
    generation: str
    archive: bytes
    seeds: tuple


def docker(*argv):
    result = subprocess.run(["docker", *argv], capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(f"docker {argv[0]} failed:\n{result.stderr}")
    return result.stdout.strip()


@functools.cache
def image():
    """Tagged by content: a build of a shared tag deletes the image under another run of this file."""
    digest = hashlib.sha256()
    for path in sorted(path for path in FIXTURE.rglob("*") if path.is_file()):
        digest.update(f"{path.relative_to(FIXTURE)}\0".encode() + path.read_bytes() + b"\0")
    tag = f"deniz-dr-backup-host-test:{digest.hexdigest()[:16]}"
    if subprocess.run(["docker", "image", "inspect", tag], capture_output=True).returncode != 0:
        docker("build", "-q", "--provenance=false", "-t", tag, str(FIXTURE))
    return tag


class Container:
    def __init__(self, release, hostname=HOST, volumes_from=None, cpus="0"):
        volumes = (["--volumes-from", volumes_from] if volumes_from else
                   ["-v", "/var/lib/deniz-dr", "-v", f"{DR_ROOT}:/opt/deniz-cloud/infra/dr:ro"])
        # --init reaps killed restic processes; a zombie would still look alive.
        self.id = docker("run", "-d", "--rm", "--init", "--network", "none", "--hostname", hostname,
                         "--cpus", cpus, *volumes, image())
        self.sh(f"ln -s /opt/restic/{release} /opt/restic/selected")

    def remove(self):
        subprocess.run(["docker", "rm", "-fv", self.id], capture_output=True)

    def exec(self, *argv, data=None, env=None, text=True):
        options = [item for name, value in (env or {}).items() for item in ("-e", f"{name}={value}")]
        return subprocess.run(["docker", "exec", "-i", *options, self.id, *argv],
                              input=data, capture_output=True, text=text, timeout=60)

    def sh(self, script, data=None, env=None):
        result = self.exec("bash", "-euo", "pipefail", "-c", script, data=data, env=env)
        if result.returncode != 0:
            raise RuntimeError(f"fixture command failed: {script}\n{result.stdout}{result.stderr}")
        return result.stdout


class Repository:
    """The forge repository of the current quarter, seen from inside a container."""

    def __init__(self, container, generation):
        self.container = container
        self.path = f"/var/lib/deniz-dr/repositories/{HOST}/{generation}"

    def restic(self, *argv):
        return self.container.sh(" ".join(("restic", *argv)), env={
            "RESTIC_REPOSITORY": self.path, "RESTIC_PASSWORD_FILE": PASSWORD_FILE,
            "RESTIC_CACHE_DIR": "/tmp/test-cache"})

    def files(self, *directories):
        paths = " ".join(f"{self.path}/{directory}" for directory in directories)
        return frozenset(self.container.sh(f"find {paths} -type f -printf '%P\\n'").split())

    def packs(self):
        return self.files("data")

    def locks(self):
        return self.files("locks")

    def snapshots(self):
        return {snapshot["id"] for snapshot in json.loads(self.restic("snapshots", "--json", "--no-lock"))}


@functools.cache
def seeded():
    """Seven snapshots of 300 KB of unique data each.

    docs/dr keeps every snapshot within 14 days and then one a day, so of two
    snapshots on an old day only the earlier is outside the policy. The oldest
    of all stands alone: restic keeps it whenever a policy is not yet full.
    They carry the profile's tag and their own quarter's, as earlier runs would.
    """
    now = dt.datetime.now(UTC)
    generation = f"{now.year}-Q{(now.month - 1) // 3 + 1}"
    # restic sizes its key derivation to the CPU it sees at init; a slow CPU then
    # makes every later command in the tests about half a second cheaper.
    container = Container("ubuntu", cpus="0.2")
    try:
        repository = Repository(container, generation)
        container.sh(f"install -d -m 0750 $(dirname {repository.path})")
        repository.restic("init")
        docker("update", "--cpus", "1", container.id)
        seeds = []
        for days_ago, hour, kept in ((60, 9, True), (40, 3, False), (40, 9, True), (20, 3, False),
                                     (20, 9, True), (3, 3, True), (3, 9, True)):
            name = f"d{days_ago}-{hour:02d}"
            moment = (now - dt.timedelta(days=days_ago)).replace(hour=hour, minute=0, second=0)
            quarter = f"{moment.year}-Q{(moment.month - 1) // 3 + 1}"
            before = repository.packs()
            container.sh(f"mkdir -p /seed/{name}; head -c 300000 /dev/urandom > /seed/{name}/{name}")
            output = container.sh(
                f"cd /seed/{name}; restic backup . --json --host {HOST} --tag dr-forge --tag {quarter} "
                f"--time '{moment:%Y-%m-%d %H:%M:%S}'",
                env={"RESTIC_REPOSITORY": repository.path, "RESTIC_PASSWORD_FILE": PASSWORD_FILE})
            summary = json.loads(output.splitlines()[-1])
            packs = repository.packs() - before
            # The other pack holds only the directory tree, a few hundred bytes.
            data_pack = container.sh(f"cd {repository.path}/data; ls -S {' '.join(packs)}").split()[0]
            seeds.append(Seed(name, summary["snapshot_id"], packs, data_pack, kept))
        archive = container.exec("tar", "-C", "/var/lib/deniz-dr", "-cf", "-", "repositories", text=False).stdout
        return Seeded(generation, archive, tuple(seeds))
    finally:
        container.remove()


SEEDING = threading.Lock()


class LockContract:
    """Run once per restic release by the classes at the end."""
    release = ""

    def setUp(self):
        self.fresh_host()

    def fresh_host(self):
        with SEEDING:
            self.seeded = seeded()
        self.host = Container(self.release)
        self.addCleanup(self.host.remove)
        self.repository = Repository(self.host, self.seeded.generation)
        self.host.exec("tar", "-C", "/var/lib/deniz-dr", "-xf", "-", data=self.seeded.archive, text=False)
        self.expired = [seed for seed in self.seeded.seeds if not seed.kept]
        self.kept = [seed for seed in self.seeded.seeds if seed.kept]

    # -- driving ---------------------------------------------------------------

    def backup(self):
        return self.host.exec("bash", "-c", "set -a; . /etc/deniz-dr/forge.env; set +a; "
                              "exec /opt/deniz-cloud/infra/dr/backup --profile forge --execute",
                              # The quarter may turn between seeding and this run.
                              env={"DR_GENERATION": self.seeded.generation})

    def hook(self, name, body):
        self.host.sh(f"cat > /hooks/{name}; chmod +x /hooks/{name}", data=f"#!/usr/bin/env bash\nset -e\n{body}\n")

    def assertHookRan(self, name):
        self.assertEqual(self.host.exec("test", "-e", f"/hooks/{name}.ran").returncode, 0,
                         f"the backup never reached {name}")

    def hold(self, mode, container=None):
        return json.loads((container or self.host).sh(f"hold-lock {mode} {self.repository.path}"))

    def held(self, mode):
        """The lock a hook took during the run."""
        return json.loads(self.host.sh(f"cat /tmp/held-{mode}.json"))

    def end(self, pid, awaited, signal="KILL"):
        self.host.sh(f"kill -{signal} {pid}; timeout 10 bash -c 'while [[ -e /proc/{awaited} ]]; do sleep 0.05; done'")

    # -- outcomes --------------------------------------------------------------

    def ready(self):
        return sorted(self.host.sh(
            "mkdir -p /var/lib/deniz-dr/ready; find /var/lib/deniz-dr/ready -type f").split())

    def assertPublished(self, result):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        files = self.ready()
        self.assertEqual(len(files), 2, files)
        manifest_path, signature = files
        self.assertEqual(signature, manifest_path + ".sig")
        manifest = json.loads(self.host.sh(f"cat {manifest_path}"))
        self.assertIn(manifest["resticSnapshotId"], self.repository.snapshots())
        self.assertNotIn(manifest["resticSnapshotId"], {seed.snapshot for seed in self.seeded.seeds})
        present = self.repository.files(".")
        self.assertLessEqual({entry["path"] for entry in manifest["objects"]}, present)

    def assertFailedUnpublished(self, result):
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(self.ready(), [])

    def assertRetained(self):
        """Retention and reclaiming both happened, and cost no snapshot that is kept."""
        snapshots, packs = self.repository.snapshots(), self.repository.packs()
        for seed in self.expired:
            self.assertNotIn(seed.snapshot, snapshots, seed.name)
            self.assertEqual(seed.packs & packs, frozenset(), f"{seed.name} still takes space")
        for seed in self.kept:
            self.assertIn(seed.snapshot, snapshots, seed.name)
        self.repository.restic("check", "--read-data", "--no-lock")

    def assertNothingRemoved(self, before):
        self.assertEqual(before - self.repository.files("snapshots", "data", "index"), frozenset())

    def deferrals(self, result):
        return [line for line in result.stderr.splitlines() if re.search("defer", line, re.I)]

    def assertDeferred(self, result):
        self.assertTrue(any(re.search("retention", line, re.I) and re.search("locked", line, re.I)
                            for line in self.deferrals(result)), result.stderr)

    def assertLockUntouched(self, held, container=None):
        self.assertIn(held["lock"], self.repository.locks())
        self.assertEqual((container or self.host).exec("test", "-e", f"/proc/{held['pid']}").returncode, 0,
                         "the lock's owner died, so the test proves nothing")

    # -- no locks --------------------------------------------------------------

    def test_without_locks_old_snapshots_go_their_space_is_reclaimed_and_nothing_is_deferred(self):
        result = self.backup()
        self.assertPublished(result)
        self.assertRetained()
        self.assertEqual(self.deferrals(result), [])
        self.assertEqual(self.repository.locks(), frozenset())

    # -- dead owner ------------------------------------------------------------

    def test_a_lock_whose_process_was_killed_is_cleared_and_retention_still_happens(self):
        held = self.hold("shared")
        self.end(held["pid"], held["pid"])
        self.assertEqual(self.repository.locks(), {held["lock"]})
        result = self.backup()
        self.assertPublished(result)
        self.assertRetained()
        self.assertEqual(self.deferrals(result), [])
        self.assertEqual(self.repository.locks(), frozenset())

    def test_an_exclusive_lock_left_by_a_killed_process_before_the_run_is_cleared(self):
        held = self.hold("exclusive")
        self.end(held["pid"], held["pid"])
        self.assertEqual(self.repository.locks(), {held["lock"]})
        result = self.backup()
        self.assertPublished(result)
        self.assertRetained()
        self.assertEqual(self.deferrals(result), [])
        self.assertEqual(self.repository.locks(), frozenset())

    def test_an_exclusive_lock_whose_process_was_killed_is_cleared_and_retention_still_happens(self):
        self.hook("after-backup", f"hold-lock exclusive {self.repository.path}\n"
                                  "pid=$(jq .pid /tmp/held-exclusive.json)\n"
                                  "kill -9 $pid; while [[ -e /proc/$pid ]]; do sleep 0.05; done")
        result = self.backup()
        self.assertHookRan("after-backup")
        self.assertPublished(result)
        self.assertRetained()
        self.assertEqual(self.repository.locks(), frozenset())

    # -- live owner ------------------------------------------------------------

    def test_a_running_backup_elsewhere_in_the_repository_defers_retention_and_can_finish(self):
        held = self.hold("shared")
        before = self.repository.files("snapshots", "data", "index")
        result = self.backup()
        self.assertPublished(result)
        self.assertDeferred(result)
        self.assertNothingRemoved(before)
        self.assertLockUntouched(held)
        self.assertEqual(self.repository.locks(), {held["lock"]})
        self.end(held["feeder"], held["pid"])
        snapshots = json.loads(self.repository.restic("snapshots", "--json", "--no-lock", "--host", "holder"))
        self.assertEqual(len(snapshots), 1, "the other backup could not finish")
        self.assertEqual(self.repository.locks(), frozenset())

    def test_a_live_exclusive_lock_before_the_run_fails_the_backup_and_stays_in_place(self):
        """No snapshot can be written under it, so there is nothing to publish."""
        held = self.hold("exclusive")
        before = self.repository.files("snapshots", "data", "index")
        snapshots = self.repository.snapshots()
        result = self.backup()
        self.assertFailedUnpublished(result)
        self.assertIn("repository is already locked exclusively", result.stderr)
        self.assertNothingRemoved(before)
        self.assertEqual(self.repository.snapshots(), snapshots)
        self.assertLockUntouched(held)
        self.assertEqual(self.repository.locks(), {held["lock"]})

    def test_an_exclusive_lock_taken_after_the_snapshot_defers_retention(self):
        before = self.repository.files("snapshots", "data", "index")
        self.hook("after-backup", f"hold-lock exclusive {self.repository.path}")
        result = self.backup()
        self.assertHookRan("after-backup")
        self.assertPublished(result)
        self.assertDeferred(result)
        self.assertNothingRemoved(before)
        self.assertLockUntouched(self.held("exclusive"))

    def test_a_live_lock_from_another_host_is_not_mistaken_for_a_dead_one(self):
        other = Container(self.release, hostname="elsewhere", volumes_from=self.host.id)
        self.addCleanup(other.remove)
        held = self.hold("shared", other)
        before = self.repository.files("snapshots", "data", "index")
        result = self.backup()
        self.assertPublished(result)
        self.assertDeferred(result)
        self.assertNothingRemoved(before)
        self.assertLockUntouched(held, other)

    def test_a_dead_lock_beside_a_live_one_does_not_cost_the_live_one(self):
        dead = self.hold("shared")
        self.end(dead["pid"], dead["pid"])
        held = self.hold("shared")
        before = self.repository.files("snapshots", "data", "index")
        result = self.backup()
        self.assertPublished(result)
        self.assertDeferred(result)
        self.assertNothingRemoved(before)
        self.assertLockUntouched(held)

    def test_a_lock_taken_between_removing_snapshots_and_reclaiming_space_defers_the_rest(self):
        for mode in ("shared", "exclusive"):
            with self.subTest(mode=mode):
                self.fresh_host()
                self.hook("after-forget", f"hold-lock {mode} {self.repository.path}")
                result = self.backup()
                self.assertHookRan("after-forget")
                self.assertPublished(result)
                self.assertDeferred(result)
                self.assertLockUntouched(self.held(mode))
                packs = self.repository.packs()
                for seed in self.seeded.seeds:
                    self.assertLessEqual(seed.packs, packs, f"{seed.name} was reclaimed under a live lock")

    def test_a_lock_taken_after_space_was_reclaimed_does_not_stop_verification_or_publication(self):
        self.hook("after-prune", f"hold-lock exclusive {self.repository.path}")
        result = self.backup()
        self.assertHookRan("after-prune")
        self.assertPublished(result)
        self.assertRetained()
        self.assertLockUntouched(self.held("exclusive"))

    # -- other failures --------------------------------------------------------

    def test_a_real_failure_while_removing_snapshots_fails_the_backup_with_restics_status_and_error(self):
        """The repository's config vanishes; restic 0.17 gave that its own status."""
        self.hook("before-forget", f"mv {self.repository.path}/config /tmp/config")
        result = self.backup()
        self.assertHookRan("before-forget")
        self.assertFailedUnpublished(result)
        self.assertEqual(result.returncode, {"ubuntu": 1, "current": 10}[self.release], result.stderr)
        self.assertIn("unable to open config file", result.stderr)
        self.assertEqual(self.deferrals(result), [])

    def test_a_failure_while_removing_snapshots_fails_the_backup_with_its_status_and_error(self):
        """Faked: `restic forget` answers status 3."""
        self.hook("instead-forget", "echo 'Fatal: injected forget failure' >&2; exit 3")
        result = self.backup()
        self.assertHookRan("instead-forget")
        self.assertFailedUnpublished(result)
        self.assertEqual(result.returncode, 3, result.stderr)
        self.assertIn("Fatal: injected forget failure", result.stderr)
        self.assertEqual(self.deferrals(result), [])

    def test_a_failure_while_reclaiming_space_fails_the_backup_with_its_status_and_error(self):
        """Faked: `restic prune` answers status 1, which restic 0.16 also uses for a locked repository."""
        self.hook("instead-prune", "echo 'Fatal: injected prune failure' >&2; exit 1")
        result = self.backup()
        self.assertHookRan("instead-prune")
        self.assertFailedUnpublished(result)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("Fatal: injected prune failure", result.stderr)
        self.assertEqual(self.deferrals(result), [])

    # -- verification ----------------------------------------------------------

    def test_damage_found_by_verification_fails_the_backup_and_publishes_nothing(self):
        self.hook("before-check", f"rm {self.repository.path}/data/{self.kept[0].data_pack}")
        result = self.backup()
        self.assertHookRan("before-check")
        self.assertFailedUnpublished(result)

    def test_damage_fails_the_backup_while_another_process_holds_a_lock(self):
        for mode, moment in (("shared", "before the run"), ("exclusive", "after the snapshot")):
            with self.subTest(lock=mode, taken=moment):
                self.fresh_host()
                self.host.sh(f"rm {self.repository.path}/data/{self.kept[0].data_pack}")
                if mode == "shared":
                    held = self.hold(mode)
                    result = self.backup()
                else:
                    self.hook("after-backup", f"hold-lock {mode} {self.repository.path}")
                    result = self.backup()
                    self.assertHookRan("after-backup")
                    held = self.held(mode)
                self.assertFailedUnpublished(result)
                self.assertLockUntouched(held)


@unittest.skipUnless(HAVE_DOCKER, "needs docker")
class UbuntuResticTest(LockContract, unittest.TestCase):
    release = "ubuntu"


@unittest.skipUnless(HAVE_DOCKER, "needs docker")
class CurrentResticTest(LockContract, unittest.TestCase):
    release = "current"


class Recording(unittest.TestResult):
    """Keeps one test's events so they can be reported from the main thread."""

    def __init__(self):
        super().__init__()
        self.events = []

    def replay(self, result):
        for name, arguments in self.events:
            if hasattr(result, name):
                getattr(result, name)(*arguments)


def recorder(name):
    def record(self, *arguments):
        self.events.append((name, arguments))
    return record


for event in ("startTest", "stopTest", "addSuccess", "addFailure", "addError", "addSkip", "addSubTest",
              "addExpectedFailure", "addUnexpectedSuccess", "addDuration"):
    setattr(Recording, event, recorder(event))


class ParallelSuite(unittest.TestSuite):
    def run(self, result, debug=False):
        def record(test):
            recording = Recording()
            test.run(recording)
            return recording

        with concurrent.futures.ThreadPoolExecutor(WORKERS) as pool:
            for recording in pool.map(record, list(self)):
                recording.replay(result)
        return result


def load_tests(loader, _standard, _pattern):
    return ParallelSuite(test for case in (UbuntuResticTest, CurrentResticTest)
                         for test in loader.loadTestsFromTestCase(case))


if __name__ == "__main__":
    unittest.main()
