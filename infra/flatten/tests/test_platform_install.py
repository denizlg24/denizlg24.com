"""infra/systemd/forge-platform-install, unprivileged.

Boundaries replaced: systemctl, LVM, mkfs, mount, docker and sudo are PATH shims
that record their argv and fail, so a run that tried to act is caught without
acting (the dry-run cases also shim install and chown). PLATFORM_CONFIG_DIR and
PLATFORM_COMPOSE_DIR point at temporary directories; the system paths the
installer targets are only stat()ed before and after.
"""
from datetime import datetime, timedelta
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from flatten_harness import BASH, INSTALLER, REPO_ROOT, run_bounded, snapshot, unprivileged

BOUNDARY_SHIMS = ("systemctl", "lvcreate", "lvextend", "lvremove", "vgs", "mkfs.ext4", "mount", "docker",
                  "sudo", "useradd", "groupadd")
DRY_RUN_SHIMS = BOUNDARY_SHIMS + ("install", "chown")
READ_ONLY_CALLS = ("systemctl is-", "systemctl show", "systemctl cat", "systemctl status", "vgs",
                   "docker image inspect", "docker info")
TARGET_PATHS = ("/etc/systemd/system/platform.slice", "/etc/systemd/system/deniz-platform.target",
                "/etc/systemd/system/deniz-platform.service", "/etc/systemd/system/forge-apps-gate.service",
                "/usr/local/sbin/deniz-platform-ctl", "/opt/deniz-cloud/infra/compose", "/etc/deniz-platform",
                "/var/lib/deniz-platform", "/mnt/ssd/db", "/mnt/ssd/deniz-cloud")
NEW_ARTIFACTS = ("platform.slice", "deniz-platform.target", "deniz-platform.service", "forge-apps-gate.service",
                 "deniz-platform-ctl", "docker-compose.platform.yml")
BACKUP_NAME = re.compile(r"^\.env\.pi\.pre-flatten\.(\d{14})$")


def target_state():
    state = {}
    for name in TARGET_PATHS:
        try:
            info = os.lstat(name)
            state[name] = (info.st_mode, info.st_size, info.st_mtime_ns)
        except FileNotFoundError:
            state[name] = None
    return state


def checkout():
    infra = REPO_ROOT / "infra"
    return {name: snapshot(infra / name, ignore=("tests",)) for name in ("systemd", "compose", "flatten")}


class InstallerCase(unittest.TestCase):
    shims = BOUNDARY_SHIMS

    def setUp(self):
        if not unprivileged():
            self.skipTest("refuses to run as root: a run that acted would change this machine")
        directory = tempfile.TemporaryDirectory(prefix="platform-install-test-")
        self.addCleanup(directory.cleanup)
        self.root = Path(os.path.realpath(directory.name))
        self.config_dir = self.root / "config"
        self.compose_dir = self.root / "compose"
        self.config_dir.mkdir()
        self.compose_dir.mkdir()
        self.shim_dir = self.root / "shims"
        self.shim_dir.mkdir()
        self.log = self.root / "shim.log"
        self.log.write_text("")
        for name in self.shims:
            shim = self.shim_dir / name
            shim.write_text(f"""#!/bin/sh
{{ printf '%s' '{name}'; for arg in "$@"; do printf ' %s' "$arg"; done; printf '\\n'; }} >> '{self.log}'
exit 1
""")
            shim.chmod(0o755)

    def run_installer(self, *args):
        env = dict(os.environ)
        env["PATH"] = f"{self.shim_dir}{os.pathsep}{env.get('PATH', '/usr/bin:/bin')}"
        env["PLATFORM_CONFIG_DIR"] = str(self.config_dir)
        env["PLATFORM_COMPOSE_DIR"] = str(self.compose_dir)
        before_system = target_state()
        before_repo = checkout()
        run = run_bounded([BASH, str(INSTALLER), *args], env, self.root)
        invocation = "forge-platform-install " + " ".join(args)
        self.assertEqual(target_state(), before_system, f"{invocation} changed a system path\n{run.output}")
        self.assertEqual(checkout(), before_repo, f"{invocation} changed the checkout\n{run.output}")
        acted = [line for line in self.log.read_text().splitlines() if not line.startswith(READ_ONLY_CALLS)]
        self.assertEqual(acted, [], f"{invocation} ran a boundary command\n{run.output}")
        return run


class DryRunCase(InstallerCase):
    shims = DRY_RUN_SHIMS

    def dry_run(self, *args):
        before = snapshot(self.root, ignore=("shim.log",))
        run = self.run_installer(*args)
        invocation = "forge-platform-install " + " ".join(args)
        self.assertEqual(snapshot(self.root, ignore=("shim.log",)), before,
                         f"{invocation} changed the config or compose dir\n{run.output}")
        self.assertEqual(run.status, 0, f"{invocation} failed\n{run.output}")
        self.assertNotRegex(run.output.lower(), r"\b(run as root|must be root|requires root)\b")
        self.assertTrue(run.stdout.strip(), f"{invocation} printed no plan")
        return run


class InstallerDryRun(DryRunCase):
    def test_install_dry_run_prints_every_new_platform_artifact_without_root(self):
        run = self.dry_run("install", "--dry-run")
        for artifact in NEW_ARTIFACTS:
            with self.subTest(artifact=artifact):
                self.assertIn(artifact, run.stdout)

    def test_deactivate_dry_run_prints_the_boot_ordering_removal_without_root(self):
        run = self.dry_run("deactivate", "--dry-run")
        self.assertIn("deniz-platform.target", run.stdout)

    def test_lvm_plan_dry_run_prints_the_volume_commands_and_runs_none(self):
        run = self.dry_run("lvm-plan", "--dry-run")
        self.assertIn("lvcreate", run.stdout)
        for mount in ("/mnt/ssd/db", "/mnt/ssd/deniz-cloud"):
            with self.subTest(mount=mount):
                self.assertIn(mount, run.stdout)

    def test_lvm_plan_without_dry_run_still_only_prints(self):
        run = self.dry_run("lvm-plan")
        self.assertIn("lvcreate", run.stdout)

    def test_installer_parses_under_the_test_bash(self):
        for script in (INSTALLER, INSTALLER.parent / "deniz-platform-ctl"):
            with self.subTest(script=script.name):
                result = subprocess.run([BASH, "-n", str(script)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)


class ActivateDryRun(DryRunCase):
    """activate --dry-run prints a CHECK line per config file and mount, then the plan anyway, exits 0 and
    ends with RESULT DRY-RUN activate, saying failed checks would refuse a real run."""

    def check_line(self, run, pattern):
        return [line for line in run.stdout.splitlines() if line.lstrip().startswith("CHECK")
                and re.search(pattern, line)]

    def test_prints_a_check_line_for_each_config_file_and_mount(self):
        run = self.dry_run("activate", "--dry-run")
        for name, pattern in (
                ("platform.env", re.escape(str(self.config_dir / "platform.env"))),
                ("images.env", re.escape(str(self.config_dir / "images.env"))),
                ("/mnt/ssd", r"/mnt/ssd(\s|$)"),
                ("/mnt/ssd/db", r"/mnt/ssd/db(\s|$)")):
            with self.subTest(check=name):
                self.assertEqual(len(self.check_line(run, pattern)), 1,
                                 f"expected one CHECK line for {name}\n{run.output}")

    def test_does_not_check_the_storage_namespace_directory_as_a_mount(self):
        run = self.dry_run("activate", "--dry-run")
        self.assertTrue(self.check_line(run, r"/mnt/ssd(\s|$)"), run.output)
        self.assertEqual(self.check_line(run, r"/mnt/ssd/deniz-cloud"), [], run.output)

    def test_prints_the_plan_including_enabling_the_platform_target(self):
        run = self.dry_run("activate", "--dry-run")
        planned = [line for line in run.stdout.splitlines() if line.lstrip().startswith("DRY-RUN")
                   and "enable" in line and "deniz-platform.target" in line]
        self.assertTrue(planned, f"no DRY-RUN line enabling deniz-platform.target\n{run.output}")

    def test_ends_in_a_dry_run_result_that_says_the_failed_checks_would_refuse(self):
        run = self.dry_run("activate", "--dry-run")
        last = run.last_stdout_line
        self.assertTrue(last.startswith("RESULT DRY-RUN activate"), run.output)
        self.assertRegex(last.lower(), r"refus", f"failed checks not called out\n{run.output}")

    def test_with_both_config_files_present_still_ends_in_a_dry_run_result(self):
        (self.config_dir / "platform.env").write_text("PLATFORM_REPL_BIND_ADDRESS=192.0.2.1\n")
        (self.config_dir / "images.env").write_text("POSTGRES_IMAGE=postgres:16-alpine\n")
        run = self.dry_run("activate", "--dry-run")
        self.assertTrue(run.last_stdout_line.startswith("RESULT DRY-RUN activate"), run.output)


class ActivateUnprivileged(InstallerCase):
    def test_a_real_activate_run_unprivileged_fails_and_changes_nothing(self):
        before = snapshot(self.root, ignore=("shim.log",))
        run = self.run_installer("activate")
        self.assertNotEqual(run.status, 0, run.output)
        self.assertEqual(snapshot(self.root, ignore=("shim.log",)), before, run.output)


ENV_PI = (
    "# deniz cloud production env\n"
    "POSTGRES_PASSWORD=pg-secret\n"
    "POSTGRES_IMAGE=postgres:16-alpine\n"
    "POSTGRES_IMAGE_OLD=postgres:15-alpine\n"
    "XPOSTGRES_IMAGE=untouched\n"
    "\n"
    "API_IMAGE=ghcr.io/denizlg24/deniz-cloud-api:latest\n"
    "GREETING=\"hello world\"   \n"
    "# platform\n"
    "PLATFORM_REPL_BIND_ADDRESS=10.0.0.1\n"
    "REDIS_PASSWORD=r=with=equals\n"
    "lower_key=keep\n"
)
PLATFORM_ENV = (
    "# written by forge-platform-install\n"
    "# POSTGRES_PASSWORD=from-a-comment\n"
    "PLATFORM_REPL_BIND_ADDRESS=192.168.122.1\n"
    "\n"
    "PLATFORM_CGROUP_PARENT=platform.slice\n"
    "REDIS_PASSWORD=new=pass==\n"
    "SHARED_KEY=from-platform\n"
    "POSTGRES_IMAGE=postgres:15\n"
)
DIGEST = "sha256:" + "cd" * 32
IMAGES_ENV = (
    "# pinned by pin-images\n"
    f"POSTGRES_IMAGE=postgres:16-alpine@{DIGEST}\n"
    "SHARED_KEY=from-images\n"
    f"MEILI_IMAGE=getmeili/meilisearch:v1.38@{DIGEST}\n"
)
# Derived by hand from the rules: replaced keys keep their position, everything else byte for byte,
# keys .env.pi lacked are appended (order among them unspecified), images.env wins on shared keys.
FOLDED_PREFIX = (
    "# deniz cloud production env\n"
    "POSTGRES_PASSWORD=pg-secret\n"
    f"POSTGRES_IMAGE=postgres:16-alpine@{DIGEST}\n"
    "POSTGRES_IMAGE_OLD=postgres:15-alpine\n"
    "XPOSTGRES_IMAGE=untouched\n"
    "\n"
    "API_IMAGE=ghcr.io/denizlg24/deniz-cloud-api:latest\n"
    "GREETING=\"hello world\"   \n"
    "# platform\n"
    "PLATFORM_REPL_BIND_ADDRESS=192.168.122.1\n"
    "REDIS_PASSWORD=new=pass==\n"
    "lower_key=keep\n"
)
FOLDED_APPENDED = {
    "PLATFORM_CGROUP_PARENT=platform.slice",
    "SHARED_KEY=from-images",
    f"MEILI_IMAGE=getmeili/meilisearch:v1.38@{DIGEST}",
}


class FoldEnv(InstallerCase):
    """fold-env folds platform.env then images.env keys into <compose>/.env.pi."""

    def setUp(self):
        super().setUp()
        self.env_pi = self.compose_dir / ".env.pi"
        self.env_pi.write_text(ENV_PI)
        (self.config_dir / "platform.env").write_text(PLATFORM_ENV)
        (self.config_dir / "images.env").write_text(IMAGES_ENV)

    def fold(self, *args):
        return self.run_installer("fold-env", *args)

    def backups(self):
        return sorted(p for p in self.compose_dir.iterdir() if BACKUP_NAME.match(p.name))

    def assert_folded(self, content, prefix=FOLDED_PREFIX, appended=FOLDED_APPENDED):
        self.assertTrue(content.startswith(prefix), f"original lines not kept in place:\n{content}")
        tail = content[len(prefix):]
        self.assertTrue(tail == "" or tail.endswith("\n"), repr(tail))
        self.assertEqual(sorted(tail.splitlines()), sorted(appended), content)

    def test_folds_source_keys_in_place_and_appends_missing_ones(self):
        run = self.fold()
        self.assertEqual(run.status, 0, run.output)
        self.assert_folded(self.env_pi.read_text())

    def test_a_shared_key_takes_the_images_env_value(self):
        self.fold()
        lines = self.env_pi.read_text().splitlines()
        self.assertEqual([l for l in lines if l.startswith("SHARED_KEY=")], ["SHARED_KEY=from-images"])
        self.assertEqual([l for l in lines if l.startswith("POSTGRES_IMAGE=")],
                         [f"POSTGRES_IMAGE=postgres:16-alpine@{DIGEST}"])

    def test_commented_source_keys_are_not_folded(self):
        self.fold()
        self.assertIn("POSTGRES_PASSWORD=pg-secret\n", self.env_pi.read_text())
        self.assertNotIn("from-a-comment", self.env_pi.read_text())

    def test_source_lines_whose_key_is_not_upper_case_are_not_folded(self):
        (self.config_dir / "platform.env").write_text(
            "lower_key=changed\n1BAD=digit-first\n_UNDERSCORE=first\nMixed_Case=x\nGOOD_KEY=yes\n")
        (self.config_dir / "images.env").unlink()
        run = self.fold()
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(self.env_pi.read_text(), ENV_PI + "GOOD_KEY=yes\n")

    def test_prints_a_unified_diff_of_the_change(self):
        run = self.fold()
        lines = run.stdout.splitlines()
        self.assertTrue(any(l.startswith("@@") for l in lines), run.output)
        self.assertTrue(any(l.startswith("---") for l in lines) and any(l.startswith("+++") for l in lines),
                        run.output)
        for expected in ("-PLATFORM_REPL_BIND_ADDRESS=10.0.0.1", "+PLATFORM_REPL_BIND_ADDRESS=192.168.122.1",
                         "-REDIS_PASSWORD=r=with=equals", "+REDIS_PASSWORD=new=pass==",
                         "+SHARED_KEY=from-images", "+PLATFORM_CGROUP_PARENT=platform.slice"):
            with self.subTest(line=expected):
                self.assertIn(expected, lines)

    def test_a_real_run_writes_a_dated_backup_of_the_original_and_names_it(self):
        started = datetime.now()
        run = self.fold()
        backups = self.backups()
        self.assertEqual(len(backups), 1, sorted(p.name for p in self.compose_dir.iterdir()))
        self.assertEqual(backups[0].read_text(), ENV_PI)
        stamp = datetime.strptime(BACKUP_NAME.match(backups[0].name).group(1), "%Y%m%d%H%M%S")
        self.assertLess(abs(stamp - started), timedelta(days=1), "timestamp is not today")
        self.assertTrue(run.last_stdout_line.startswith("RESULT PASS fold-env"), run.output)
        self.assertIn(backups[0].name, run.last_stdout_line)

    def test_dry_run_prints_the_diff_and_changes_nothing(self):
        before = snapshot(self.root, ignore=("shim.log",))
        run = self.fold("--dry-run")
        self.assertEqual(run.status, 0, run.output)
        self.assertIn("+PLATFORM_REPL_BIND_ADDRESS=192.168.122.1", run.stdout.splitlines())
        self.assertEqual(self.env_pi.read_text(), ENV_PI)
        self.assertEqual(self.backups(), [])
        self.assertEqual(snapshot(self.root, ignore=("shim.log",)), before)
        self.assertTrue(run.last_stdout_line.startswith("RESULT DRY-RUN fold-env"), run.output)

    def test_a_second_run_changes_no_content(self):
        self.assertEqual(self.fold().status, 0)
        folded = self.env_pi.read_text()
        run = self.fold()
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(self.env_pi.read_text(), folded)
        self.assertTrue(run.last_stdout_line.startswith("RESULT PASS fold-env"), run.output)

    def test_works_with_only_platform_env(self):
        (self.config_dir / "images.env").unlink()
        run = self.fold()
        self.assertEqual(run.status, 0, run.output)
        prefix = FOLDED_PREFIX.replace(f"POSTGRES_IMAGE=postgres:16-alpine@{DIGEST}\n", "POSTGRES_IMAGE=postgres:15\n")
        self.assert_folded(self.env_pi.read_text(), prefix,
                           {"PLATFORM_CGROUP_PARENT=platform.slice", "SHARED_KEY=from-platform"})

    def test_works_with_only_images_env(self):
        (self.config_dir / "platform.env").unlink()
        run = self.fold()
        self.assertEqual(run.status, 0, run.output)
        prefix = ENV_PI.replace("POSTGRES_IMAGE=postgres:16-alpine\n", f"POSTGRES_IMAGE=postgres:16-alpine@{DIGEST}\n")
        self.assert_folded(self.env_pi.read_text(), prefix,
                           {"SHARED_KEY=from-images", f"MEILI_IMAGE=getmeili/meilisearch:v1.38@{DIGEST}"})

    def test_a_missing_env_pi_fails_naming_it_and_changes_nothing(self):
        self.env_pi.unlink()
        before = snapshot(self.root, ignore=("shim.log",))
        run = self.fold()
        self.assertNotEqual(run.status, 0, run.output)
        self.assertIn(str(self.env_pi), run.output)
        self.assertEqual(snapshot(self.root, ignore=("shim.log",)), before)

    def test_an_unwritable_env_pi_fails_and_changes_nothing(self):
        self.env_pi.chmod(0o444)
        before = snapshot(self.root, ignore=("shim.log",))
        run = self.fold()
        self.assertNotEqual(run.status, 0, run.output)
        self.assertEqual(self.env_pi.read_text(), ENV_PI)
        self.assertEqual(snapshot(self.root, ignore=("shim.log",)), before)

    def test_an_unwritable_env_pi_still_dry_runs(self):
        self.env_pi.chmod(0o444)
        run = self.fold("--dry-run")
        self.assertEqual(run.status, 0, run.output)
        self.assertIn("+PLATFORM_REPL_BIND_ADDRESS=192.168.122.1", run.stdout.splitlines())
        self.assertEqual(self.env_pi.read_text(), ENV_PI)

    def test_sources_are_left_untouched(self):
        self.fold()
        self.assertEqual((self.config_dir / "platform.env").read_text(), PLATFORM_ENV)
        self.assertEqual((self.config_dir / "images.env").read_text(), IMAGES_ENV)


if __name__ == "__main__":
    unittest.main()
