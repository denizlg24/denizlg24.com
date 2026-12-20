"""The recovery plan's phase list, standalone and co-resident, over a real tiny restic catalog.

The catalog is built the way test_r2's metadata rehearsal builds it: a signed ready manifest
for one Pi snapshot in a local restic repository, with R2 stood in for by the transport.
"""
from contextlib import ExitStack
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "lib"))
import r2_catalog as catalog_module
from r2_catalog import Catalog, UTC, select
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
        root = Path(tempfile.mkdtemp(prefix="dr-plan-phases."))
        cls.addClassCleanup(shutil.rmtree, root, ignore_errors=True)
        password = root / "password"
        password.write_text("fixture-password")
        password.chmod(0o600)
        key = root / "signing"
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", str(key)], check=True)
        signers = root / "signers"
        signers.write_text("pi-cloud " + Path(str(key) + ".pub").read_text())
        stage = root / "stage"
        (stage / "meta").mkdir(parents=True)
        manifest = json.loads((Path(__file__).parent / "fixtures/snapshot-manifest.valid.json").read_text())
        now = dt.datetime.now(UTC)
        sid = "pi-cloud-" + now.strftime("%Y%m%dT%H%M%SZ")
        manifest.update(host="pi-cloud", profile="pi", snapshotId=sid,
                        generation=f"{now.year}-Q{(now.month - 1) // 3 + 1}",
                        createdAt=now.strftime("%Y-%m-%dT%H:%M:%SZ"))
        versions = (Path(__file__).parents[1] / "versions.lock.json").read_bytes()
        (stage / "meta/versions.lock.json").write_bytes(versions)
        manifest["versionLockSha256"] = hashlib.sha256(versions).hexdigest()
        (stage / "meta/host-packages.json").write_text('{"restic":"0.19.1"}')
        payload = json.dumps(manifest).encode()
        (stage / "snapshot-manifest.json").write_bytes(payload)
        repository = root / "repo"
        env = dict(os.environ, RESTIC_REPOSITORY=str(repository), RESTIC_PASSWORD_FILE=str(password))
        subprocess.run(["restic", "init"], env=env, check=True, capture_output=True)
        subprocess.run(["restic", "backup", ".", "--host", "pi-cloud", "--tag", "dr-pi"], cwd=stage,
                       env=env, check=True, capture_output=True)
        snapshot = json.loads(subprocess.check_output(["restic", "snapshots", "--json"], env=env))[0]
        ready = {k: manifest[k] for k in ("schemaVersion", "host", "profile", "generation", "snapshotId",
                                          "forgeControlPlaneSha256", "createdAt")}
        ready.update(resticSnapshotId=snapshot["id"],
                     snapshotManifest={"path": "snapshot-manifest.json",
                                       "sha256": hashlib.sha256(payload).hexdigest()})
        ready_path = root / "ready.json"
        ready_path.write_text(json.dumps(ready))
        subprocess.run(["ssh-keygen", "-q", "-Y", "sign", "-f", str(key), "-n", "deniz-dr-ready", str(ready_path)],
                       check=True)
        object_key = f"pi-cloud/{manifest['generation']}/ready/{sid}.json"
        original_run = catalog_module.run

        def transport(args, *, env=None, input=None):
            if Path(args[0]).name == "r2-object":
                if args[1] == "list":
                    return f"{ready_path.stat().st_size}\t{object_key}\n".encode()
                suffix = ".sig" if str(args[2]).endswith(".sig") else ""
                Path(args[3]).write_bytes(Path(str(ready_path) + suffix).read_bytes())
                return b""
            if args[0] == "restic":
                result = original_run(args, env=dict(env, RESTIC_REPOSITORY=str(repository)), input=input)
                if "snapshots" in args:
                    snapshots = json.loads(result)
                    for entry in snapshots:
                        entry["paths"] = [f"/var/lib/deniz-dr/staging/{sid}"]
                    return json.dumps(snapshots).encode()
                return result
            return original_run(args, env=env, input=input)

        cls.patches = [
            patch.dict(os.environ, R2_ENDPOINT="https://fixture.example", R2_BUCKET="dr-fixture",
                       AWS_ACCESS_KEY_ID="fixture", AWS_SECRET_ACCESS_KEY="fixture",
                       DR_RESTIC_PASSWORD_FILE_PI=str(password), DR_ALLOWED_SIGNERS=str(signers)),
            patch.object(catalog_module, "run", side_effect=transport),
        ]
        with cls.patched():
            cls.catalog = Catalog("pi", root / "work").load()
            cls.items = select({"pi": cls.catalog})

    @classmethod
    def patched(cls):
        stack = ExitStack()
        for patcher in cls.patches:
            stack.enter_context(patcher)
        return stack

    def phases(self, coresident):
        with self.patched():
            result = plan({"pi": self.catalog}, self.items, "simulate", coresident=coresident)
        return phase_names(result)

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
        with self.patched():
            result = plan({"pi": self.catalog}, self.items, "simulate")
        self.assertEqual(phase_names(result), self.phases(False))


if __name__ == "__main__":
    unittest.main()
