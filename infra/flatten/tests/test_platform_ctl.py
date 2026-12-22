"""infra/systemd/deniz-platform-ctl compose, driven as a subprocess.

Boundary replaced: `docker` is a PATH shim that records its argv (NUL-separated, so
spaces and empty arguments survive) and exits with a fixed status. PLATFORM_COMPOSE_DIR
and PLATFORM_CONFIG_DIR point at temporary directories; PLATFORM_STATE_DIR points at an
empty temporary directory. Every case runs under each bash in BASHES: FLATTEN_TEST_BASH
when set, else the `bash` on PATH and /bin/bash.
"""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from flatten_harness import REPO_ROOT, TIMEOUT

CTL = REPO_ROOT / "infra" / "systemd" / "deniz-platform-ctl"
DEFAULT_COMPOSE_DIR = Path("/opt/deniz-cloud/infra/compose")
DEFAULT_CONFIG_DIR = Path("/etc/deniz-platform")


def bashes():
    chosen = os.environ.get("FLATTEN_TEST_BASH")
    if chosen:
        return (chosen,)
    found = ["bash"]
    if Path("/bin/bash").exists():
        found.append("/bin/bash")
    return tuple(found)


BASHES = bashes()


class Invocation:
    def __init__(self, status, stderr, calls, argv):
        self.status = status
        self.stderr = stderr
        self.calls = calls
        self.argv = argv


class ComposeCase(unittest.TestCase):
    docker_status = 0
    root_prefix = "platform-ctl-test-"

    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix=self.root_prefix)
        self.addCleanup(directory.cleanup)
        self.root = Path(os.path.realpath(directory.name))
        self.compose_dir = self.root / "compose"
        self.config_dir = self.root / "config"
        self.state_dir = self.root / "state"
        self.shim_dir = self.root / "shims"
        for path in (self.compose_dir, self.config_dir, self.state_dir, self.shim_dir):
            path.mkdir()
        self.argv_log = self.root / "docker.argv"
        self.call_log = self.root / "docker.calls"
        shim = self.shim_dir / "docker"
        shim.write_text(f"""#!/bin/sh
printf 'call\\n' >> '{self.call_log}'
: > '{self.argv_log}'
for arg in "$@"; do printf '%s\\0' "$arg" >> '{self.argv_log}'; done
exit {self.docker_status}
""")
        shim.chmod(0o755)

    def env_pi(self):
        return self.compose_dir / ".env.pi"

    def platform_env(self):
        return self.config_dir / "platform.env"

    def images_env(self):
        return self.config_dir / "images.env"

    def pi_yml(self):
        return self.compose_dir / "docker-compose.pi.yml"

    def posix_yml(self):
        return self.compose_dir / "docker-compose.posix.yml"

    def walg_yml(self):
        return self.compose_dir / "docker-compose.walg.yml"

    def platform_yml(self):
        return self.compose_dir / "docker-compose.platform.yml"

    def walg_marker(self):
        return self.config_dir / "walg.enabled"

    def write_base(self):
        for path in (self.env_pi(), self.platform_env(), self.images_env(), self.pi_yml(), self.platform_yml()):
            path.write_text("")

    def environment(self, project=None, compose_dir=True, config_dir=True):
        env = {key: value for key, value in os.environ.items() if not key.startswith("PLATFORM_")}
        env["PATH"] = f"{self.shim_dir}{os.pathsep}{env.get('PATH', '/usr/bin:/bin')}"
        env["PLATFORM_STATE_DIR"] = str(self.state_dir)
        if compose_dir:
            env["PLATFORM_COMPOSE_DIR"] = str(self.compose_dir)
        if config_dir:
            env["PLATFORM_CONFIG_DIR"] = str(self.config_dir)
        if project is not None:
            env["PLATFORM_PROJECT"] = project
        return env

    def run_compose(self, bash, *args, env=None):
        if self.call_log.exists():
            self.call_log.unlink()
        if self.argv_log.exists():
            self.argv_log.unlink()
        result = subprocess.run([bash, str(CTL), "compose", *args], env=env or self.environment(),
                                cwd=str(self.root), capture_output=True, text=True, timeout=TIMEOUT)
        calls = len(self.call_log.read_text().splitlines()) if self.call_log.exists() else 0
        argv = None
        if self.argv_log.exists():
            raw = self.argv_log.read_bytes()
            argv = [part.decode() for part in raw.split(b"\0")[:-1]] if raw else []
        return Invocation(result.returncode, result.stderr, calls, argv)

    def expected(self, files, args, project="deniz-cloud"):
        prefix = ["compose", "-p", project,
                  "--env-file", str(self.env_pi()),
                  "--env-file", str(self.platform_env()),
                  "--env-file", str(self.images_env())]
        for path in files:
            prefix += ["-f", str(path)]
        return prefix + list(args)

    def assert_invoked(self, run, expected):
        self.assertEqual(run.status, 0, run.stderr)
        self.assertEqual(run.calls, 1, "docker should run exactly once")
        self.assertEqual(run.argv, expected)


class ComposeFiles(ComposeCase):
    """-f files: pi always, posix if it exists, walg only if the marker exists, platform always and last."""

    def test_base_only_passes_pi_then_platform(self):
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], ["ps"]))

    def test_walg_file_alone_does_not_enable_walg(self):
        self.write_base()
        self.walg_yml().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], ["ps"]))

    def test_walg_marker_adds_walg_before_platform(self):
        self.write_base()
        self.walg_yml().write_text("")
        self.walg_marker().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.walg_yml(), self.platform_yml()],
                                                       ["ps"]))

    def test_posix_file_adds_posix_after_pi(self):
        self.write_base()
        self.posix_yml().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.posix_yml(), self.platform_yml()],
                                                       ["ps"]))

    def test_posix_and_walg_keep_pi_posix_walg_platform_order(self):
        self.write_base()
        self.posix_yml().write_text("")
        self.walg_yml().write_text("")
        self.walg_marker().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected(
                    [self.pi_yml(), self.posix_yml(), self.walg_yml(), self.platform_yml()], ["ps"]))

    def test_posix_present_walg_file_present_marker_absent(self):
        self.write_base()
        self.posix_yml().write_text("")
        self.walg_yml().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.posix_yml(), self.platform_yml()],
                                                       ["ps"]))

    def test_marker_removed_between_runs_drops_walg(self):
        self.write_base()
        self.walg_yml().write_text("")
        self.walg_marker().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                self.walg_marker().write_text("")
                on = self.run_compose(bash, "ps")
                self.assert_invoked(on, self.expected([self.pi_yml(), self.walg_yml(), self.platform_yml()],
                                                      ["ps"]))
                self.walg_marker().unlink()
                off = self.run_compose(bash, "ps")
                self.assert_invoked(off, self.expected([self.pi_yml(), self.platform_yml()], ["ps"]))


class ComposeProject(ComposeCase):
    def test_project_defaults_to_deniz_cloud(self):
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], ["ps"],
                                                       project="deniz-cloud"))

    def test_project_override_replaces_project_name(self):
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps", env=self.environment(project="other-project"))
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], ["ps"],
                                                       project="other-project"))


class ComposeArgs(ComposeCase):
    def test_args_pass_through_verbatim_after_options(self):
        self.write_base()
        args = ["--profile", "tools", "up", "-d", "--no-deps", "service one", "*", "$HOME", "--env=a b",
                "-f", "x.yml"]
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, *args)
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], args))

    def test_empty_string_argument_survives(self):
        self.write_base()
        args = ["exec", "postgres", "sh", "-c", ""]
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, *args)
                self.assert_invoked(run, self.expected([self.pi_yml(), self.platform_yml()], args))

    def test_args_follow_walg_and_posix_files(self):
        self.write_base()
        self.posix_yml().write_text("")
        self.walg_yml().write_text("")
        self.walg_marker().write_text("")
        args = ["logs", "--tail", "10", "api"]
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, *args)
                self.assert_invoked(run, self.expected(
                    [self.pi_yml(), self.posix_yml(), self.walg_yml(), self.platform_yml()], args))


class ComposeDirWithSpaces(ComposeCase):
    root_prefix = "platform ctl test "

    def test_paths_with_spaces_stay_single_arguments(self):
        self.write_base()
        self.posix_yml().write_text("")
        self.walg_yml().write_text("")
        self.walg_marker().write_text("")
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps")
                self.assert_invoked(run, self.expected(
                    [self.pi_yml(), self.posix_yml(), self.walg_yml(), self.platform_yml()], ["ps"]))


class MissingEnvFiles(ComposeCase):
    """A missing env file prints `missing <path>` on stderr, runs no docker and exits non-zero."""

    def assert_refused(self, run, path):
        self.assertNotEqual(run.status, 0)
        self.assertEqual(run.calls, 0, "docker must not run")
        self.assertIn(f"missing {path}", run.stderr)

    def check_missing(self, path):
        self.write_base()
        path.unlink()
        for bash in BASHES:
            with self.subTest(bash=bash):
                self.assert_refused(self.run_compose(bash, "ps"), path)

    def test_missing_env_pi_refuses(self):
        self.check_missing(self.env_pi())

    def test_missing_platform_env_refuses(self):
        self.check_missing(self.platform_env())

    def test_missing_images_env_refuses(self):
        self.check_missing(self.images_env())

    def test_missing_env_file_refuses_even_with_walg_enabled(self):
        self.walg_marker().write_text("")
        self.walg_yml().write_text("")
        self.check_missing(self.images_env())

    def test_compose_dir_defaults_to_opt_deniz_cloud(self):
        default = DEFAULT_COMPOSE_DIR / ".env.pi"
        if default.exists():
            self.skipTest(f"{default} exists on this machine")
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps", env=self.environment(compose_dir=False))
                self.assert_refused(run, default)

    def test_config_dir_defaults_to_etc_deniz_platform(self):
        defaults = [DEFAULT_CONFIG_DIR / "platform.env", DEFAULT_CONFIG_DIR / "images.env"]
        if all(path.exists() for path in defaults):
            self.skipTest(f"{DEFAULT_CONFIG_DIR} env files exist on this machine")
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "ps", env=self.environment(config_dir=False))
                self.assertNotEqual(run.status, 0)
                self.assertEqual(run.calls, 0, "docker must not run")
                named = [path for path in defaults if not path.exists() and f"missing {path}" in run.stderr]
                self.assertTrue(named, f"stderr names no missing default config file: {run.stderr!r}")


class DockerStatus(ComposeCase):
    docker_status = 3

    def test_docker_failure_makes_the_command_fail(self):
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "up", "-d")
                self.assertEqual(run.calls, 1)
                self.assertNotEqual(run.status, 0, "docker exited 3 but the command succeeded")

    def test_docker_status_is_propagated_unchanged(self):
        self.write_base()
        for bash in BASHES:
            with self.subTest(bash=bash):
                run = self.run_compose(bash, "up", "-d")
                self.assertEqual(run.status, 3)


if __name__ == "__main__":
    unittest.main()
