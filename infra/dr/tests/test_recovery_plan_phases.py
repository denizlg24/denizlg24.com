"""The recovery plan's phase list, standalone and co-resident, over a real tiny recovery drive."""
import datetime as dt
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from drive_fixture import RecoveryDrive, UTC
from recovery_catalog import Catalog, select
from recovery_plan import plan

CORESIDENT_RESTORE = "restore Pi databases, storage and configuration"
CORESIDENT_PULL = "pull immutable GHCR images for the Pi profile"
SHARED_PHASES = ("select and authenticate compatible snapshots",
                 "verify signed capacity, package and image inventories")


def phase_names(result):
    phases = result["phases"]
    names = []
    for phase in phases:
        names.append(phase["name"] if isinstance(phase, dict) else phase)
    for name in names:
        if not isinstance(name, str):
            raise AssertionError(f"a phase is not named by a string: {phases!r}")
    return names


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class RecoveryPlanPhaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = tempfile.mkdtemp(prefix="dr-plan-phases.")
        cls.addClassCleanup(shutil.rmtree, root, ignore_errors=True)
        drive = RecoveryDrive(root)
        cls.addClassCleanup(drive.close)
        cls.environment = drive.environment()
        moment = dt.datetime.now(UTC).replace(microsecond=0) - dt.timedelta(hours=1)
        drive.publish("pi", drive.capture("pi", moment))
        with patch.dict(os.environ, cls.environment):
            cls.catalog = Catalog("pi", Path(root) / "work").load()
            cls.items = select({"pi": cls.catalog})

    def plan(self, **options):
        with patch.dict(os.environ, self.environment):
            return plan({"pi": self.catalog}, self.items, "simulate", **options)

    def phases(self, coresident):
        return phase_names(self.plan(coresident=coresident))

    def test_the_plan_names_the_drive_as_its_source(self):
        for coresident in (True, False):
            with self.subTest(coresident=coresident):
                self.assertEqual(self.plan(coresident=coresident)["source"], "drive")

    def test_both_plans_begin_with_the_two_shared_phases(self):
        for coresident in (True, False):
            with self.subTest(coresident=coresident):
                self.assertEqual(self.phases(coresident)[:2], list(SHARED_PHASES))

    def test_coresident_plan_has_the_two_shared_and_four_coresident_phases(self):
        phases = self.phases(True)
        self.assertEqual(len(phases), 6, phases)

    def test_coresident_plan_restores_the_pi_and_pulls_its_images(self):
        phases = self.phases(True)
        self.assertIn(CORESIDENT_RESTORE, phases)
        self.assertIn(CORESIDENT_PULL, phases)

    def test_coresident_plan_bootstraps_and_verifies_services(self):
        phases = self.phases(True)
        self.assertTrue([p for p in phases if re.search("bootstrap", p, re.IGNORECASE)], phases)
        self.assertTrue([p for p in phases if re.search(r"verify.*services", p, re.IGNORECASE)], phases)

    def test_coresident_plan_has_no_forge_environment_fencing_dns_or_public_app_phase(self):
        for phase in self.phases(True):
            with self.subTest(phase=phase):
                self.assertNotRegex(phase, re.compile(r"forge environments|fenc|dns|lease|public", re.IGNORECASE))

    def test_standalone_plan_has_the_two_shared_and_all_seven_standalone_phases(self):
        phases = self.phases(False)
        self.assertEqual(len(phases), 9, phases)

    def test_standalone_plan_still_fences_and_switches_dns(self):
        phases = " | ".join(self.phases(False))
        self.assertRegex(phases, re.compile(r"fenc", re.IGNORECASE))
        self.assertRegex(phases, re.compile(r"dns|lease", re.IGNORECASE))

    def test_coresident_flag_defaults_to_standalone(self):
        self.assertEqual(phase_names(self.plan()), self.phases(False))


if __name__ == "__main__":
    unittest.main()
