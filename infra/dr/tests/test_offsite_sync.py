"""Recovery-drive offsite copy, exercised against real restic repositories on a local drive."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "lib" / "offsite_sync.py"
UTC = dt.timezone.utc
HOSTS = {"pi": "pi-cloud", "forge": "forge"}


def generation_of(moment):
    return f"{moment.year}-Q{(moment.month - 1) // 3 + 1}"


def stamp_of(moment):
    return moment.strftime("%Y%m%dT%H%M%SZ")


def documents(stdout, key):
    """Every JSON object printed at the start of a line that carries `key`."""
    decoder = json.JSONDecoder()
    found = []
    offset = 0
    for line in stdout.splitlines(keepends=True):
        if line.startswith("{"):
            try:
                value, _ = decoder.raw_decode(stdout, offset)
            except ValueError:
                value = None
            if isinstance(value, dict) and key in value:
                found.append(value)
        offset += len(line)
    return found


def status_lines(stdout):
    return [json.loads(line[len("DR_STATUS "):]) for line in stdout.splitlines()
            if line.startswith("DR_STATUS ")]


def tree(root):
    """Relative path -> sha256 for every file under root, so any write shows up."""
    result = {}
    for path in sorted(Path(root).rglob("*")):
        if path.is_file():
            result[str(path.relative_to(root))] = hashlib.sha256(path.read_bytes()).hexdigest()
        elif path.is_dir():
            result[str(path.relative_to(root)) + "/"] = "dir"
    return result


class World:
    """A T1 root, a signing key, password files and a drive mount for one profile."""

    def __init__(self, root, profile="pi"):
        self.root = Path(root)
        self.profile = profile
        self.host = HOSTS[profile]
        self.remote = self.root / "remote"
        self.drive = self.root / "drive"
        self.drive.mkdir(parents=True)
        (self.drive / ".deniz-recovery-drive").write_text("recovery-test\n")
        self.cache = self.root / "cache"
        self.t1_password = self.secret("t1-password", "t1-fixture-password")
        self.offsite_password = self.secret("offsite-password", "offsite-fixture-password")
        self.key = self.root / "signing"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(self.key)], check=True)
        self.signers = self.root / "allowed_signers"
        self.signers.write_text(f"{self.host} {Path(str(self.key) + '.pub').read_text()}")
        self.source = self.root / "source"
        self.source.mkdir()

    def secret(self, name, value, mode=0o600):
        path = self.root / name
        path.write_text(value + "\n")
        path.chmod(mode)
        return path

    def restic_env(self, repository, password):
        return dict(os.environ, RESTIC_REPOSITORY=str(repository), RESTIC_PASSWORD_FILE=str(password),
                    RESTIC_CACHE_DIR=str(self.cache), XDG_CACHE_HOME=str(self.cache))

    def t1_repository(self, generation):
        return self.remote / "repositories" / self.host / generation

    def drive_repository(self):
        return self.drive / "restic" / self.profile

    def ready_dir(self, generation):
        return self.remote / "ready" / self.host / generation

    def capture(self, moment):
        """A real restic snapshot in T1's quarterly repository; returns (generation, snapshotId, resticId)."""
        generation = generation_of(moment)
        repository = self.t1_repository(generation)
        # restic reads --time in the local zone; pin it so the UTC moment is the snapshot time.
        env = dict(self.restic_env(repository, self.t1_password), TZ="UTC")
        if not (repository / "config").exists():
            repository.parent.mkdir(parents=True, exist_ok=True)
            subprocess.run(["restic", "init"], env=env, check=True, capture_output=True)
        snapshot_id = f"{self.host}-{stamp_of(moment)}"
        (self.source / "payload.txt").write_text(snapshot_id)
        output = subprocess.run(
            ["restic", "backup", "--json", "--host", self.host, "--tag", f"dr-{self.profile}",
             "--time", moment.astimezone(UTC).strftime("%Y-%m-%d %H:%M:%S"), "."],
            cwd=self.source, env=env, check=True, capture_output=True, text=True).stdout
        summary = [json.loads(line) for line in output.splitlines() if '"summary"' in line][-1]
        return generation, snapshot_id, summary["snapshot_id"]

    def ready(self, moment, *, sign=True, key=None, **overrides):
        """Capture a snapshot and write its READY manifest (signed unless told otherwise)."""
        generation, snapshot_id, restic_id = self.capture(moment)
        manifest = {"host": self.host, "profile": self.profile, "generation": generation,
                    "snapshotId": snapshot_id, "resticSnapshotId": restic_id}
        manifest.update(overrides)
        directory = self.ready_dir(generation)
        directory.mkdir(parents=True, exist_ok=True)
        path = directory / f"{snapshot_id}.json"
        path.write_text(json.dumps(manifest, indent=2) + "\n")
        if sign:
            subprocess.run(["ssh-keygen", "-q", "-Y", "sign", "-f", str(key or self.key),
                            "-n", "deniz-dr-ready", str(path)], check=True, capture_output=True)
        return path

    def env(self, **overrides):
        base = {k: v for k, v in os.environ.items()
                if not k.startswith("DR_") and not k.startswith("RESTIC_")}
        base.update(DR_REMOTE_ROOT=str(self.remote), DR_RESTIC_PASSWORD_FILE=str(self.t1_password),
                    DR_ALLOWED_SIGNERS=str(self.signers), RESTIC_CACHE_DIR=str(self.cache),
                    XDG_CACHE_HOME=str(self.cache))
        base[f"DR_OFFSITE_RESTIC_PASSWORD_FILE_{self.profile.upper()}"] = str(self.offsite_password)
        for name, value in overrides.items():
            if value is None:
                base.pop(name, None)
            else:
                base[name] = value
        return base

    def run(self, *extra, execute=True, local=True, env=None):
        args = [sys.executable, str(SCRIPT), "--profile", self.profile]
        if execute:
            args.append("--execute")
        if local:
            args += ["--local-drive", str(self.drive)]
        args += list(extra)
        return subprocess.run(args, env=env or self.env(), capture_output=True, text=True, timeout=300)

    def drive_snapshots(self, password=None):
        env = self.restic_env(self.drive_repository(), password or self.offsite_password)
        output = subprocess.run(["restic", "snapshots", "--json", "--no-lock"], env=env,
                                check=True, capture_output=True, text=True).stdout
        return json.loads(output)


def summary(test, result):
    test.assertEqual(result.returncode, 0, result.stdout + result.stderr)
    found = documents(result.stdout, "snapshotsCopied")
    test.assertTrue(found, f"no JSON summary with snapshotsCopied in:\n{result.stdout}")
    return found[0]


def now():
    return dt.datetime.now(UTC).replace(microsecond=0)


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class OffsiteSyncTest(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)

    def world(self, profile="pi", name="world"):
        return World(self.base / name, profile)

    def assertStops(self, result, *fragments):
        output = result.stdout + result.stderr
        self.assertNotEqual(result.returncode, 0, output)
        self.assertIn("STOP:", output)
        for fragment in fragments:
            self.assertIn(fragment, output)


class DriveOnlineTest(OffsiteSyncTest):
    def test_a_drive_without_the_marker_is_skipped_as_offline_with_exit_3(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        (world.drive / ".deniz-recovery-drive").unlink()
        result = world.run()
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        skipped = documents(result.stdout, "skipped")
        self.assertTrue(skipped, result.stdout)
        self.assertEqual(skipped[0]["skipped"], "drive-offline")

    def test_an_offline_drive_is_never_written(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        (world.drive / ".deniz-recovery-drive").unlink()
        world.run()
        self.assertEqual(list(world.drive.iterdir()), [])


class CopyTest(OffsiteSyncTest):
    def test_execute_copies_every_signed_snapshot_across_generations(self):
        world = self.world()
        current = now() - dt.timedelta(hours=1)
        previous_quarter = dt.datetime(current.year, 1, 15, 12, tzinfo=UTC) \
            if current.month > 3 else dt.datetime(current.year - 1, 11, 15, 12, tzinfo=UTC)
        world.ready(previous_quarter)
        world.ready(current)
        result = summary(self, world.run())
        self.assertEqual(result["snapshotsCopied"], 2)
        self.assertEqual(result["manifestsPublished"], 2)
        self.assertEqual(len(world.drive_snapshots()), 2)

    def test_execute_reports_a_completed_dr_status(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        statuses = status_lines(result.stdout)
        self.assertTrue(statuses, result.stdout)
        self.assertEqual(statuses[-1]["phase"], "completed")
        last = result.stdout.splitlines()
        summary_at = next(i for i, line in enumerate(last) if line.startswith("{"))
        status_at = max(i for i, line in enumerate(last) if line.startswith("DR_STATUS "))
        self.assertLess(summary_at, status_at)

    def test_execute_initialises_the_drive_repository_under_restic_profile(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        summary(self, world.run())
        self.assertTrue((world.drive / "restic" / "pi" / "config").is_file())

    def test_the_drive_repository_is_opened_with_the_offsite_password_not_t1s(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        summary(self, world.run())
        self.assertEqual(len(world.drive_snapshots(world.offsite_password)), 1)
        with self.assertRaises(subprocess.CalledProcessError):
            world.drive_snapshots(world.t1_password)

    def test_manifests_are_published_with_their_exact_source_bytes(self):
        world = self.world()
        moment = now() - dt.timedelta(hours=1)
        source = world.ready(moment)
        summary(self, world.run())
        published = world.drive / "restic" / "pi" / "ready" / f"{generation_of(moment)}.{source.name}"
        self.assertEqual(published.read_bytes(), source.read_bytes())
        self.assertEqual(Path(str(published) + ".sig").read_bytes(), Path(str(source) + ".sig").read_bytes())

    def test_a_snapshot_without_a_signed_ready_is_not_copied(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=2))
        world.capture(now() - dt.timedelta(hours=1))
        result = summary(self, world.run())
        self.assertEqual(result["snapshotsCopied"], 1)
        self.assertEqual(len(world.drive_snapshots()), 1)

    def test_a_second_run_copies_nothing_and_leaves_the_drive_unchanged(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=2))
        world.ready(now() - dt.timedelta(hours=1))
        summary(self, world.run())
        before = tree(world.drive)
        again = summary(self, world.run())
        self.assertEqual(again["snapshotsCopied"], 0)
        self.assertEqual(tree(world.drive), before)

    def test_only_the_new_snapshot_is_copied_after_an_earlier_run(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=3))
        summary(self, world.run())
        newer = world.ready(now() - dt.timedelta(hours=1))
        result = summary(self, world.run())
        self.assertEqual(result["snapshotsCopied"], 1)
        self.assertEqual(result["manifestsPublished"], 1)
        self.assertEqual(len(world.drive_snapshots()), 2)
        generation = json.loads(newer.read_text())["generation"]
        self.assertTrue((world.drive / "restic" / "pi" / "ready" / f"{generation}.{newer.name}").is_file())

    def test_forge_copies_into_its_own_drive_repository(self):
        world = self.world("forge")
        moment = now() - dt.timedelta(hours=1)
        source = world.ready(moment)
        result = summary(self, world.run())
        self.assertEqual(result["snapshotsCopied"], 1)
        self.assertTrue(source.name.startswith("forge-"))
        published = world.drive / "restic" / "forge" / "ready" / f"{generation_of(moment)}.{source.name}"
        self.assertEqual(published.read_bytes(), source.read_bytes())
        self.assertFalse((world.drive / "restic" / "pi").exists())
        self.assertEqual(len(world.drive_snapshots()), 1)


class CheckOnlyTest(OffsiteSyncTest):
    def test_check_only_counts_pending_snapshots_and_writes_nothing(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=2))
        world.ready(now() - dt.timedelta(hours=1))
        before = tree(world.drive)
        result = summary(self, world.run(execute=False))
        self.assertEqual(result["wouldCopy"], 2)
        self.assertEqual(result["snapshotsCopied"], 0)
        self.assertEqual(tree(world.drive), before)

    def test_check_only_counts_only_what_the_drive_lacks(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=3))
        summary(self, world.run())
        world.ready(now() - dt.timedelta(hours=1))
        before = tree(world.drive)
        result = summary(self, world.run(execute=False))
        self.assertEqual(result["wouldCopy"], 1)
        self.assertEqual(tree(world.drive), before)


class ManifestTrustTest(OffsiteSyncTest):
    def test_a_tampered_manifest_stops_the_run(self):
        world = self.world()
        path = world.ready(now() - dt.timedelta(hours=1))
        path.write_text(path.read_text() + " \n")
        self.assertStops(world.run())

    def test_a_manifest_signed_by_an_unlisted_key_stops_the_run(self):
        world = self.world()
        stranger = world.root / "stranger"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(stranger)], check=True)
        world.ready(now() - dt.timedelta(hours=1), key=stranger)
        self.assertStops(world.run())

    def test_a_tampered_manifest_is_never_published(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=2))
        bad = world.ready(now() - dt.timedelta(hours=1))
        bad.write_text(bad.read_text() + " \n")
        result = world.run()
        self.assertNotEqual(result.returncode, 0)
        ready = world.drive / "restic" / "pi" / "ready"
        names = [p.name for p in ready.iterdir()] if ready.exists() else []
        self.assertFalse(any(bad.name in name for name in names), names)

    def test_a_manifest_disagreeing_with_its_location_is_an_identity_mismatch(self):
        moment = now() - dt.timedelta(hours=1)
        other_generation = "2020-Q1"
        earlier = f"pi-cloud-{stamp_of(moment - dt.timedelta(seconds=1))}"
        cases = {"host": "forge", "profile": "forge", "generation": other_generation, "snapshotId": earlier}
        for field, value in cases.items():
            with self.subTest(field=field):
                world = self.world(name=f"mismatch-{field}")
                # The key is trusted for every host, so only the identity check can refuse it.
                pub = Path(str(world.key) + ".pub").read_text()
                world.signers.write_text(f"pi-cloud {pub}forge {pub}")
                world.ready(moment, **{field: value})
                self.assertStops(world.run(), "READY identity mismatch")

    def test_a_malformed_restic_snapshot_id_stops_the_run(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1), resticSnapshotId="abc1234")
        result = world.run()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)


class FreshnessTest(OffsiteSyncTest):
    def test_no_signed_capture_in_36_hours_fails(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=40))
        result = world.run()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("36 hours", result.stdout + result.stderr)

    def test_a_capture_35_hours_old_is_recent_enough(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=35))
        self.assertEqual(summary(self, world.run())["snapshotsCopied"], 1)

    def test_a_recent_capture_without_a_ready_does_not_count_as_fresh(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=40))
        world.capture(now() - dt.timedelta(hours=1))
        result = world.run()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("36 hours", result.stdout + result.stderr)


class DriveConflictTest(OffsiteSyncTest):
    def test_a_different_file_under_the_same_ready_name_fails(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=3))
        summary(self, world.run())
        moment = now() - dt.timedelta(hours=1)
        source = world.ready(moment)
        ready = world.drive / "restic" / "pi" / "ready"
        (ready / f"{generation_of(moment)}.{source.name}").write_text('{"host":"someone-else"}\n')
        result = world.run()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)


class ConfigurationTest(OffsiteSyncTest):
    def test_password_files_must_be_private_regular_files(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        loose = world.secret("loose-password", "offsite-fixture-password", 0o644)
        directory = world.root / "password-directory"
        directory.mkdir(mode=0o700)
        cases = {
            "offsite world-readable": {"DR_OFFSITE_RESTIC_PASSWORD_FILE_PI": str(loose)},
            "offsite directory": {"DR_OFFSITE_RESTIC_PASSWORD_FILE_PI": str(directory)},
            "t1 world-readable": {"DR_RESTIC_PASSWORD_FILE": str(loose)},
        }
        for name, overrides in cases.items():
            with self.subTest(name):
                self.assertStops(world.run(env=world.env(**overrides)))
        self.assertFalse((world.drive / "restic").exists())

    def test_a_read_only_0400_password_file_is_accepted(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        world.offsite_password.chmod(0o400)
        self.assertEqual(summary(self, world.run())["snapshotsCopied"], 1)

    def test_the_shared_offsite_password_variable_is_the_fallback(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        env = world.env(DR_OFFSITE_RESTIC_PASSWORD_FILE_PI=None,
                        DR_OFFSITE_RESTIC_PASSWORD_FILE=str(world.offsite_password))
        self.assertEqual(summary(self, world.run(env=env))["snapshotsCopied"], 1)
        self.assertEqual(len(world.drive_snapshots()), 1)

    def test_the_profile_password_wins_over_the_shared_one(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        other = world.secret("other-offsite-password", "a-different-password")
        env = world.env(DR_OFFSITE_RESTIC_PASSWORD_FILE=str(other))
        summary(self, world.run(env=env))
        self.assertEqual(len(world.drive_snapshots(world.offsite_password)), 1)

    def test_without_a_local_drive_the_offsite_url_is_required(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(local=False, env=world.env(DR_OFFSITE_URL=None))
        self.assertNotIn(result.returncode, (0, 3), result.stdout + result.stderr)

    def test_an_offsite_url_must_be_a_bare_http_origin(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        for url in ("ftp://127.0.0.1:9", "http://127.0.0.1:9/pi/", "http://user:secret@127.0.0.1:9",
                    "127.0.0.1:9", "http://127.0.0.1:9?x=1"):
            with self.subTest(url=url):
                result = world.run(local=False, env=world.env(DR_OFFSITE_URL=url))
                self.assertNotIn(result.returncode, (0, 3), result.stdout + result.stderr)

    def test_an_unknown_profile_is_refused(self):
        world = self.world()
        result = subprocess.run([sys.executable, str(SCRIPT), "--profile", "mac", "--local-drive", str(world.drive)],
                                env=world.env(), capture_output=True, text=True, timeout=60)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(sorted(p.name for p in world.drive.iterdir()), [".deniz-recovery-drive"])


if __name__ == "__main__":
    unittest.main()
