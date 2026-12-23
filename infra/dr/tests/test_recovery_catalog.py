"""Selecting and authenticating recovery points on the drive, against real restic and ssh-keygen."""
import datetime as dt
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from drive_fixture import RecoveryDrive, UTC
import recovery_catalog
from recovery_catalog import Catalog, select
from recovery_packages import resolve
from recovery_plan import plan

HOUR = dt.timedelta(hours=1)
DAY = dt.timedelta(days=1)
SECOND = dt.timedelta(seconds=1)
STOPS = (RuntimeError, ValueError)


class TimestampTests(unittest.TestCase):
    def test_restic_fractional_precision_is_portable_to_system_python(self):
        for digits in ("1", "12", "123", "12345", "123456", "123456789"):
            for zone in ("Z", "+00:00", "+02:00"):
                with self.subTest(digits=digits, zone=zone):
                    value = recovery_catalog.timestamp(f"2026-10-22T20:32:30.{digits}{zone}")
                    self.assertEqual(value.microsecond, int(digits[:6].ljust(6, "0")))
                    self.assertEqual(value.astimezone(UTC).hour, 18 if zone == "+02:00" else 20)

    def test_timezone_is_required(self):
        with self.assertRaises(ValueError):
            recovery_catalog.timestamp("2026-10-22T20:32:30.123456")


class RecoveryPackageTests(unittest.TestCase):
    def test_known_arm_and_x86_sources_resolve_to_forge_target(self):
        old = {"docker-ce": "5:29.3.0-1~ubuntu.24.04~noble", "samba": "2:4.19.5+dfsg-4ubuntu9.7"}
        new = {"docker-ce": "5:29.7.2-1~ubuntu.24.04~noble"}
        result = resolve([old, new])
        self.assertEqual(result["docker-ce"], new["docker-ce"])
        self.assertEqual(result["samba"], old["samba"])
        self.assertEqual(old["docker-ce"], "5:29.3.0-1~ubuntu.24.04~noble")

    def test_unknown_versions_and_unlisted_conflicts_stop(self):
        for inventories in [[{"docker-ce": "5:30.0.0"}], [{"samba": "1"}, {"samba": "2"}]]:
            with self.subTest(inventories=inventories), self.assertRaises(ValueError):
                resolve(inventories)


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class DriveTestCase(unittest.TestCase):
    """The drive keeps its repositories for the whole class; READY files are per test."""

    @classmethod
    def setUpClass(cls):
        root = tempfile.mkdtemp(prefix="dr-catalog.")
        cls.addClassCleanup(shutil.rmtree, root, ignore_errors=True)
        cls.drive = RecoveryDrive(root)
        cls.addClassCleanup(cls.drive.close)
        cls.moment = dt.datetime.now(UTC).replace(microsecond=0) - 12 * HOUR

    def setUp(self):
        self.drive.forget_ready()
        self.drive.requests.clear()
        self.drive.restic_log.write_text("")
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.work = Path(directory.name)

    @classmethod
    def next_moment(cls):
        cls.moment += dt.timedelta(minutes=5)
        return cls.moment

    def catalogs(self, *profiles):
        return {profile: Catalog(profile, self.work / profile).load() for profile in profiles}

    def simulate(self, *profiles):
        """Load, select and plan as `recover --simulate` does."""
        with patch.dict(os.environ, self.drive.environment()):
            catalogs = self.catalogs(*profiles)
            return plan(catalogs, select(catalogs), "simulate")

    def selected(self, *profiles):
        with patch.dict(os.environ, self.drive.environment()):
            return [item["ready"]["snapshotId"] for item in select(self.catalogs(*profiles))]

    def assert_stops(self, *profiles):
        with self.assertRaises(STOPS):
            self.simulate(*(profiles or ("pi",)))


class AuthenticatedDriveTests(DriveTestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.older = cls.drive.capture("pi", cls.next_moment())
        cls.newer = cls.drive.capture("pi", cls.next_moment())

    # What a sound drive gives

    def test_a_signed_snapshot_is_planned_from_metadata_alone(self):
        self.drive.publish("pi", self.newer)
        result = self.simulate("pi")
        self.assertEqual(result["source"], "drive")
        self.assertTrue(result["metadataVerified"])
        self.assertFalse(result["restoreVerified"])
        self.assertFalse(result["writes"])
        self.assertGreaterEqual(result["requiredTargetDiskBytes"], 300_000_000_000)
        commands = self.drive.restic_commands()
        self.assertTrue(commands)
        for command in commands:
            self.assertFalse({"restore", "prune", "forget"} & set(command), command)
            self.assertFalse([word for word in command if "payload.bin" in word], command)
        self.assertEqual({method for method, _ in self.drive.requests} - {"GET", "HEAD"}, set())

    def test_the_newest_ready_snapshot_is_the_latest(self):
        self.drive.publish("pi", self.newer)
        self.drive.publish("pi", self.older)
        self.assertEqual(self.selected("pi"), [self.newer["snapshotId"]])

    def test_a_drive_without_ready_files_stops(self):
        self.assert_stops()

    def test_a_ready_file_whose_snapshot_was_never_copied_stops(self):
        self.drive.publish("pi", self.drive.capture("pi", self.next_moment(), on_drive=False))
        self.assert_stops()

    # Signatures. An older sound snapshot is always there to fall back to; it must not be used.

    def test_a_ready_file_changed_after_signing_stops_the_run(self):
        self.drive.publish("pi", self.older)
        name = self.drive.publish("pi", self.newer)
        files = self.drive.ready["pi"]
        changed = files[name].replace(b'"schemaVersion": 1', b'"schemaVersion":  1')
        self.assertNotEqual(changed, files[name])
        files[name] = changed
        self.assert_stops()

    def test_a_ready_file_signed_by_an_unknown_key_stops_the_run(self):
        stranger = self.drive.root / "stranger"
        if not stranger.exists():
            self.drive.signing_key("stranger")
        self.drive.publish("pi", self.older)
        self.drive.publish("pi", self.newer, key=stranger)
        self.assert_stops()

    def test_a_ready_file_carrying_another_files_signature_stops_the_run(self):
        older = self.drive.publish("pi", self.older)
        newer = self.drive.publish("pi", self.newer)
        files = self.drive.ready["pi"]
        files[f"{newer}.sig"] = files[f"{older}.sig"]
        self.assert_stops()

    # Identity: validly signed, but not the snapshot its name and repository say it is

    def assert_identity_stops(self, **changes):
        name = f"{self.newer['generation']}.{self.newer['snapshotId']}.json"
        self.drive.publish("pi", {**self.newer, **changes}, name=name)
        self.assert_stops()

    def test_a_ready_file_naming_another_snapshot_stops_the_run(self):
        self.assert_identity_stops(snapshotId=self.older["snapshotId"])

    def test_a_ready_file_from_another_generation_stops_the_run(self):
        year, quarter = self.newer["generation"].split("-Q")
        self.assert_identity_stops(generation=f"{int(year) - 1}-Q{quarter}")

    def test_a_ready_file_for_another_host_stops_the_run(self):
        self.assert_identity_stops(host="forge")

    def test_a_ready_file_for_another_profile_stops_the_run(self):
        self.assert_identity_stops(profile="forge")

    # The snapshot manifest READY vouches for

    def test_a_snapshot_manifest_with_another_hash_stops_the_run(self):
        self.drive.publish("pi", {**self.newer, "snapshotManifest": {
            **self.newer["snapshotManifest"], "sha256": self.older["snapshotManifest"]["sha256"]}})
        self.assert_stops()

    def assert_manifest_edit_stops(self, edit):
        self.drive.publish("pi", self.drive.capture("pi", self.next_moment(), edit=edit))
        self.assert_stops()

    # restic's snapshot time against the capture time in the signed snapshot id: one day is allowed

    def publish_taken(self, offset):
        # Three days back, so that a restic time after the capture is still in the past.
        moment = self.next_moment() - dt.timedelta(days=3)
        ready = self.drive.capture("pi", moment, taken=moment + offset)
        self.drive.forget_ready()
        self.drive.publish("pi", ready)
        return ready["snapshotId"]

    def test_a_restic_time_up_to_a_day_from_the_capture_is_accepted(self):
        for offset in (-DAY, DAY):
            with self.subTest(offset=offset):
                sid = self.publish_taken(offset)
                self.assertEqual(self.selected("pi"), [sid])
                self.assertTrue(self.simulate("pi")["metadataVerified"])

    def test_a_restic_time_more_than_a_day_from_the_capture_stops_the_run(self):
        for offset in (-DAY - SECOND, DAY + SECOND):
            with self.subTest(offset=offset):
                self.publish_taken(offset)
                self.assert_stops()

    def test_size_totals_that_do_not_add_up_stop_the_run(self):
        # The fixture's parts sum to 128, 246 and 1024 bytes.
        for total, stated in (("artifactBytes", 127), ("restoredBytes", 247), ("imageBytes", 0)):
            with self.subTest(total=total):
                self.drive.forget_ready()
                self.assert_manifest_edit_stops(
                    lambda manifest, total=total, stated=stated: manifest["totals"].update({total: stated}))


class CombinedSelectionTests(DriveTestCase):
    """The two hosts capture at different times, so their newest snapshots need not belong together."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.pi_old = cls.drive.capture("pi", cls.next_moment(), apps="old")
        cls.forge_old = cls.drive.capture("forge", cls.next_moment(), apps="old")
        cls.pi_new = cls.drive.capture("pi", cls.next_moment(), apps="new")
        cls.forge_newest = cls.drive.capture("forge", cls.next_moment(), apps="newest")

    def test_the_forge_snapshot_matching_the_pi_control_plane_is_picked_over_a_newer_one(self):
        self.drive.publish("pi", self.pi_old)
        self.drive.publish("forge", self.forge_old)
        self.drive.publish("forge", self.forge_newest)
        self.assertEqual(self.selected("pi", "forge"),
                         [self.pi_old["snapshotId"], self.forge_old["snapshotId"]])

    def test_the_pi_snapshot_matching_the_forge_control_plane_is_picked_over_a_newer_one(self):
        self.drive.publish("pi", self.pi_old)
        self.drive.publish("pi", self.pi_new)
        self.drive.publish("forge", self.forge_old)
        self.assertEqual(self.selected("pi", "forge"),
                         [self.pi_old["snapshotId"], self.forge_old["snapshotId"]])

    def test_a_matching_pair_is_planned(self):
        self.drive.publish("pi", self.pi_old)
        self.drive.publish("forge", self.forge_old)
        self.assertEqual(self.simulate("pi", "forge")["source"], "drive")

    def test_hosts_without_a_matching_pair_stop(self):
        self.drive.publish("pi", self.pi_new)
        self.drive.publish("forge", self.forge_old)
        self.drive.publish("forge", self.forge_newest)
        self.assert_stops("pi", "forge")


@unittest.skipUnless(sys.platform == "darwin", "recover runs only on macOS")
class RecoverSimulationTests(DriveTestCase):
    """The operator's command, with hosts whose local and drive repositories have different passwords."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.pi = cls.drive.capture("pi", cls.next_moment())
        cls.local_password = cls.drive.secret("local")

    def recover(self, *args):
        config = self.work / "config.env"
        config.write_text("\n".join((
            f"DR_LOCAL_CACHE={self.work / 'cache'}", f"DR_REPORT_ROOT={self.work / 'reports'}",
            f"DR_ALLOWED_SIGNERS={self.drive.signers}", f"DR_OFFSITE_URL={self.drive.url}",
            f"DR_RESTIC_PASSWORD_FILE_PI={self.local_password}",
            f"DR_OFFSITE_RESTIC_PASSWORD_FILE_PI={self.drive.passwords['pi']}")) + "\n")
        config.chmod(0o600)
        home = self.work / "home"
        home.mkdir()
        env = {"PATH": self.drive.path, "HOME": str(home), "TMPDIR": str(self.work),
               "DR_ICLOUD_HELPER": "/usr/bin/true"}
        return subprocess.run(["bash", str(Path(__file__).resolve().parents[1] / "recover"), "--config",
                               str(config), "--profile", "pi", "--snapshot", "latest", "--simulate", *args],
                              env=env, capture_output=True, text=True, timeout=120, stdin=subprocess.DEVNULL)

    def test_simulation_reads_the_drive_with_the_drives_own_password(self):
        self.drive.publish("pi", self.pi)
        result = self.recover()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(self.pi["snapshotId"], result.stdout)

    def test_simulation_stops_on_a_ready_file_signed_by_an_unknown_key(self):
        name = self.drive.publish("pi", self.pi, key=self.drive.signing_key("intruder"))
        result = self.recover()
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn(("GET", f"/pi/ready/{name}.sig"), self.drive.requests)


if __name__ == "__main__":
    unittest.main()
