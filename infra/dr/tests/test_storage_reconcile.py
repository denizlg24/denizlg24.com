import os
from pathlib import Path
import subprocess
import tempfile
import unittest


ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "infra/scripts/ensure-storage-boundary.sh"


class StorageReconcileTests(unittest.TestCase):
    def run_case(self, **settings):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            stub = path / "systemctl"
            stub.write_text("""#!/usr/bin/env bash
echo "$*" >> "$CALLS"
case "$1" in
  show)
    if [[ "$*" == *LoadState* ]]; then echo "${LOAD:-loaded}";
    else echo "${WATCHDOG_EXIT:-0}"; fi ;;
  is-enabled) [[ "${ENABLED:-yes}" == yes ]] ;;
  start) touch "$STARTED" ;;
  is-active) [[ "$*" != *"${BROKEN:-none}"* ]] ;;
esac
""")
            stub.chmod(0o755)
            dig = path / "dig"
            dig.write_text('#!/usr/bin/env bash\nprintf \'"%s"\\n\' "${LEASE:-home}"\n')
            dig.chmod(0o755)
            env = {**os.environ, "PATH": f"{path}:{os.environ['PATH']}",
                   "CALLS": str(path / "calls"), "STARTED": str(path / "started"), **settings}
            (path / "site.env").write_text("DR_ACTIVE_SITE_VALUE=" + settings.get("EXPECTED", "home") + "\n")
            script = SCRIPT.read_text().replace("/etc/deniz-dr/pi.env", str(path / "site.env"))
            result = subprocess.run(["bash"], input=script, env=env, capture_output=True, text=True)
            return result, (path / "started").exists(), (path / "calls").read_text()

    def test_enabled_boundary_is_started_and_every_component_checked(self):
        result, started, calls = self.run_case()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(started)
        for component in ("namespace", "metadata", "watchdog"):
            self.assertIn(f"is-active --quiet deniz-cloud-storage-{component}.service", calls)

    def test_removed_samba_components_are_not_checked(self):
        result, _, calls = self.run_case()
        self.assertEqual(result.returncode, 0, result.stderr)
        for component in ("smb", "api-broker", "firewall"):
            self.assertNotIn(f"deniz-cloud-storage-{component}.service", calls)

    def test_removed_samba_components_cannot_fail_the_reconcile(self):
        for component in ("smb", "api-broker", "firewall"):
            with self.subTest(component=component):
                result, started, _ = self.run_case(BROKEN=f"deniz-cloud-storage-{component}.service")
                self.assertTrue(started)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_missing_or_disabled_boundary_is_untouched(self):
        for settings in ({"LOAD": "not-found"}, {"ENABLED": "no"}):
            result, started, _ = self.run_case(**settings)
            self.assertEqual(result.returncode, 0)
            self.assertFalse(started)

    def test_deliberate_fail_close_is_preserved(self):
        result, started, _ = self.run_case(WATCHDOG_EXIT="20")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(started)

    def test_recovery_site_ownership_is_preserved(self):
        result, started, _ = self.run_case(LEASE="recovery")
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(started)

    def test_only_the_configured_active_site_can_reconcile(self):
        for lease, expected, allowed in [("home", "home", True), ("dr", "dr", True),
                                         ("dr", "home", False), ("home", "dr", False),
                                         ("dr", "dr=invalid", False), ("home", "", False)]:
            with self.subTest(lease=lease, expected=expected):
                result, started, _ = self.run_case(LEASE=lease, EXPECTED=expected)
                self.assertEqual(result.returncode == 0, allowed, result.stderr)
                self.assertEqual(started, allowed)

    def test_unhealthy_component_cannot_report_success(self):
        for component in ("namespace", "metadata", "watchdog"):
            with self.subTest(component=component):
                result, started, _ = self.run_case(BROKEN=f"deniz-cloud-storage-{component}.service")
                self.assertTrue(started)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotEqual((result.stdout + result.stderr).strip(), "")


if __name__ == "__main__":
    unittest.main()
