import json
import os
from pathlib import Path
import stat
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
PIN = ROOT / "infra/scripts/pin-platform-api.sh"
CHECK_MOUNTS = ROOT / "infra/scripts/check-database-mounts.py"

IMAGE = "ghcr.io/denizlg24/deniz-cloud-api:sha-0587be5"
DIGEST_IMAGE = "ghcr.io/denizlg24/deniz-cloud-api@sha256:" + "0123456789abcdef" * 4
VERSION = "2026.12.22-0587be5_1"
PINNED_KEYS = (b"API_IMAGE=", b"API_VERSION=")

UNRELATED_LINES = (
    b"# Images pinned by the release\n"
    b"\n"
    b"API_IMAGE_PULL_POLICY=always\n"
    b"API_VERSION_FILE=/etc/version\n"
    b"MY_API_IMAGE=untouched:1\n"
    b"#API_IMAGE=commented:1\n"
    b"DATABASE_URL=postgres://u:p=w@db:5432/x?a=1&b=2\n"
    b"DOUBLE=\"two words\"\n"
    b"SINGLE='it is $HOME'\n"
    b"DOLLAR=$2b$10$abc${NOT_EXPANDED}$(false)`false`\n"
    b"BACKSLASH=C:\\new\\table\\1\\\\end\\\n"
    b"SPACES=  leading and trailing  \n"
    b"\tINDENTED=tab\n"
    b"EMPTY=\n"
    b"\n"
    b"\n"
    b"# end\n"
)


def other_lines(content):
    return [line for line in content.splitlines(keepends=True)
            if not line.startswith(PINNED_KEYS)]


def pinned_lines(content):
    return [line for line in content.splitlines() if line.startswith(PINNED_KEYS)]


class PinPlatformApiTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.config = root / "platform config"
        self.compose = root / "compose"
        self.config.mkdir()
        self.compose.mkdir()
        self.images = self.config / "images.env"
        self.previous = self.config / "images.env.previous"
        self.env_pi = self.compose / ".env.pi"
        self.images.write_bytes(b"API_IMAGE=old:1\nAPI_VERSION=1\n")
        self.env_pi.write_bytes(b"API_IMAGE=old:1\nAPI_VERSION=1\n")

    def pin(self, *arguments, bash="bash", umask=-1):
        environment = {
            **os.environ,
            "PLATFORM_CONFIG_DIR": str(self.config),
            "PLATFORM_COMPOSE_DIR": str(self.compose),
        }
        return subprocess.run([bash, str(PIN), *arguments], env=environment, umask=umask,
                              text=True, errors="backslashreplace", capture_output=True, timeout=10)

    def assert_pinned(self, path, image=IMAGE, version=VERSION):
        self.assertCountEqual(
            pinned_lines(path.read_bytes()),
            [f"API_IMAGE={image}".encode(), f"API_VERSION={version}".encode()],
            path.name,
        )

    def assert_refused(self, *arguments):
        before = (self.images.read_bytes(), self.env_pi.read_bytes())
        result = self.pin(*arguments)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual((self.images.read_bytes(), self.env_pi.read_bytes()), before)

    def test_leaves_one_line_per_key_whatever_was_there_before(self):
        states = {
            "present": b"A=1\nAPI_IMAGE=old:1\nB=2\nAPI_VERSION=1\nC=3\n",
            "absent": b"A=1\nB=2\nC=3\n",
            "duplicated": b"API_IMAGE=old:1\nA=1\nAPI_VERSION=1\nAPI_IMAGE=old:2\nB=2\n"
                          b"API_VERSION=2\nC=3\nAPI_IMAGE=old:3\n",
            "only image present": b"A=1\nAPI_IMAGE=old:1\nB=2\nC=3\n",
            "only version present": b"A=1\nB=2\nAPI_VERSION=1\nC=3\n",
            "empty values": b"API_IMAGE=\nA=1\nB=2\nAPI_VERSION=\nC=3\n",
        }
        for state, content in states.items():
            with self.subTest(state=state):
                self.images.write_bytes(content)
                self.env_pi.write_bytes(content)
                result = self.pin(IMAGE, VERSION)
                self.assertEqual(result.returncode, 0, result.stderr)
                for path in (self.images, self.env_pi):
                    self.assert_pinned(path)
                    self.assertEqual(other_lines(path.read_bytes()), [b"A=1\n", b"B=2\n", b"C=3\n"])

    def test_pins_files_in_different_states_together(self):
        self.images.write_bytes(b"API_IMAGE=old:1\nAPI_IMAGE=old:2\n")
        self.env_pi.write_bytes(b"SECRET=x\n")
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_pinned(self.images)
        self.assert_pinned(self.env_pi)
        self.assertEqual(other_lines(self.env_pi.read_bytes()), [b"SECRET=x\n"])

    def test_pins_an_empty_file(self):
        self.images.write_bytes(b"")
        self.env_pi.write_bytes(b"")
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in (self.images, self.env_pi):
            self.assert_pinned(path)
            self.assertEqual(other_lines(path.read_bytes()), [])

    def test_accepts_a_digest_reference(self):
        result = self.pin(DIGEST_IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_pinned(self.images, image=DIGEST_IMAGE)
        self.assert_pinned(self.env_pi, image=DIGEST_IMAGE)

    def test_every_other_line_survives_byte_for_byte_and_in_order(self):
        lines = UNRELATED_LINES.splitlines(keepends=True)
        content = b"".join([*lines[:4], b"API_VERSION=1\n", *lines[4:9], b"API_IMAGE=old:1\n",
                            *lines[9:], b"API_IMAGE=old:2\n"])
        self.images.write_bytes(content)
        self.env_pi.write_bytes(content)
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in (self.images, self.env_pi):
            with self.subTest(path=path.name):
                self.assert_pinned(path)
                self.assertEqual(other_lines(path.read_bytes()), lines)

    def test_non_utf8_and_carriage_return_bytes_survive(self):
        content = b"LATIN=caf\xe9\nCRLF=value\r\nUTF8=\xc3\xa9\n"
        self.images.write_bytes(content)
        self.env_pi.write_bytes(content)
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in (self.images, self.env_pi):
            with self.subTest(path=path.name):
                self.assert_pinned(path)
                self.assertEqual(b"".join(other_lines(path.read_bytes())), content)

    def test_last_line_without_newline_is_not_joined_or_lost(self):
        self.images.write_bytes(b"A=1\nLAST=2")
        self.env_pi.write_bytes(b"A=1\nLAST=2")
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        for path in (self.images, self.env_pi):
            with self.subTest(path=path.name):
                self.assert_pinned(path)
                self.assertEqual([line.rstrip(b"\n") for line in other_lines(path.read_bytes())],
                                 [b"A=1", b"LAST=2"])

    def test_permissions_are_unchanged_under_any_umask(self):
        for images_mode, env_mode, umask in ((0o600, 0o640, 0o022), (0o644, 0o600, 0o077),
                                             (0o664, 0o644, 0o022)):
            with self.subTest(images=oct(images_mode), env=oct(env_mode), umask=oct(umask)):
                self.images.chmod(images_mode)
                self.env_pi.chmod(env_mode)
                result = self.pin(IMAGE, VERSION, umask=umask)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(oct(stat.S_IMODE(self.images.stat().st_mode)), oct(images_mode))
                self.assertEqual(oct(stat.S_IMODE(self.env_pi.stat().st_mode)), oct(env_mode))

    def test_previous_holds_the_images_file_from_before_each_run(self):
        original = UNRELATED_LINES + b"API_IMAGE=old:1\nAPI_IMAGE=old:2\nLAST=no newline"
        self.images.write_bytes(original)
        result = self.pin(IMAGE, VERSION)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.previous.read_bytes(), original)

        first = self.images.read_bytes()
        result = self.pin(DIGEST_IMAGE, "next")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.previous.read_bytes(), first)
        self.assert_pinned(self.images, image=DIGEST_IMAGE, version="next")

    def test_a_second_identical_run_changes_nothing(self):
        for start in (UNRELATED_LINES, b"API_VERSION=1\n" + UNRELATED_LINES + b"API_IMAGE=old:1\n"):
            with self.subTest(start=start[:20]):
                self.images.write_bytes(start)
                self.env_pi.write_bytes(start)
                self.assertEqual(self.pin(IMAGE, VERSION).returncode, 0)
                once = (self.images.read_bytes(), self.env_pi.read_bytes())
                self.assertEqual(self.pin(IMAGE, VERSION).returncode, 0)
                self.assertEqual((self.images.read_bytes(), self.env_pi.read_bytes()), once)

    def test_runs_under_the_system_bash(self):
        self.images.write_bytes(UNRELATED_LINES)
        result = self.pin(IMAGE, VERSION, bash="/bin/bash")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_pinned(self.images)
        self.assertEqual(b"".join(other_lines(self.images.read_bytes())), UNRELATED_LINES)

    def test_refuses_a_missing_argument(self):
        for arguments in ((), (IMAGE,), (IMAGE, ""), ("", VERSION)):
            with self.subTest(arguments=arguments):
                self.assert_refused(*arguments)

    def test_refuses_an_image_without_tag_or_digest(self):
        for image in ("deniz-cloud-api", "ghcr.io/denizlg24/deniz-cloud-api",
                      "ghcr.io/denizlg24/deniz-cloud-api:", "localhost:5000/deniz-cloud-api",
                      "repo/name@sha256:" + "a" * 63, "repo/name@sha256:" + "g" * 64):
            with self.subTest(image=image):
                self.assert_refused(image, VERSION)

    def test_refuses_an_image_with_unsafe_characters(self):
        for image in ("repo/na me:tag", "repo/name:tag ", "repo/name:tag\nEVIL=1", "repo/name:tag\n",
                      "EVIL=1\nrepo/name:tag", "repo/name:ta\"g", "repo/name:ta'g", "repo/name:tag;id"):
            with self.subTest(image=image):
                self.assert_refused(image, VERSION)

    def test_refuses_a_version_with_unsafe_characters(self):
        for version in ("1 2", "1/2", "1:2", "1+2", "1;2", "$HOME", "1\n2", "1\n", "v1=2", "1&2", "\u00e91"):
            with self.subTest(version=version):
                self.assert_refused(IMAGE, version)

    def test_accepts_every_allowed_version_character(self):
        version = "azAZ09._-"
        result = self.pin(IMAGE, version)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assert_pinned(self.images, version=version)
        self.assert_pinned(self.env_pi, version=version)

    def test_a_missing_file_leaves_the_other_unchanged(self):
        for missing, remaining in ((self.images, self.env_pi), (self.env_pi, self.images)):
            with self.subTest(missing=missing.name):
                saved = missing.read_bytes()
                before = remaining.read_bytes()
                missing.unlink()
                result = self.pin(IMAGE, VERSION)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(remaining.read_bytes(), before)
                self.assertFalse(missing.exists())
                missing.write_bytes(saved)


DATA_PATHS = {
    "postgres": "/var/lib/postgresql/data",
    "mongodb": "/data/db",
    "redis": "/data",
    "meilisearch": "/meili_data",
    "mongot": "/data/mongot",
}
COMPOSE_ARGUMENTS = ("--env-file", "/opt/deniz cloud/.env.pi", "-f", "docker-compose.pi.yml")

FAKE_COMMAND = f"#!{sys.executable}\n" + '''import json, os, pathlib, sys
state = pathlib.Path(os.environ["TEST_STATE"])
name = pathlib.Path(sys.argv[0]).name
arguments = sys.argv[1:]
with (state / "calls").open("a") as log:
    log.write(json.dumps([name, *arguments]) + "\\n")
containers = json.loads((state / "containers.json").read_text())
if name == "docker" and arguments[:1] == ["inspect"]:
    known = {container["Id"]: container for container in containers.values()}
    wanted = [argument for argument in arguments[1:] if not argument.startswith("-")]
    if not wanted or any(identifier not in known for identifier in wanted):
        sys.exit("fake docker: no such container")
    print(json.dumps([known[identifier] for identifier in wanted]))
elif name != os.environ["TEST_COMPOSE_PROGRAM"]:
    sys.exit("fake " + name + ": unexpected call")
elif "config" in arguments:
    print((state / "config.json").read_text())
elif "ps" in arguments:
    if arguments[-1] in containers:
        print(containers[arguments[-1]]["Id"])
else:
    sys.exit("fake " + name + ": unexpected call")
'''


def host_directory(service):
    return f"/mnt/nvme/databases/{service}"


def rendered_service(service, source, kind="bind"):
    return {
        "image": f"{service}:1",
        "volumes": [
            {"type": "bind", "source": f"/opt/new/{service}.conf", "target": f"/etc/{service}.conf",
             "read_only": True},
            {"type": kind, "source": source, "target": DATA_PATHS[service]},
        ],
    }


def container(service, source):
    return {
        "Id": f"{list(DATA_PATHS).index(service) + 1:064x}",
        "Name": f"/deniz-cloud-{service}-1",
        "Config": {"Labels": {"com.docker.compose.service": service}},
        "Mounts": [
            {"Type": "bind", "Source": f"/opt/old/{service}.conf", "Destination": f"/etc/{service}.conf",
             "Mode": "ro", "RW": False},
            {"Type": "bind", "Source": source, "Destination": DATA_PATHS[service], "Mode": "rw", "RW": True},
        ],
    }


class CheckDatabaseMountsTests(unittest.TestCase):
    MODES = (
        (None, ["docker", "compose"]),
        ("my-ctl compose", ["my-ctl", "compose"]),
        ("my-ctl --host pi compose", ["my-ctl", "--host", "pi", "compose"]),
    )

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.bin = self.root / "bin"
        self.bin.mkdir()
        for name in ("docker", "my-ctl"):
            command = self.bin / name
            command.write_text(FAKE_COMMAND)
            command.chmod(0o755)
        self.services = {service: rendered_service(service, host_directory(service))
                         for service in DATA_PATHS}
        self.containers = {service: container(service, host_directory(service))
                           for service in DATA_PATHS}

    def check(self, compose_command=None, arguments=COMPOSE_ARGUMENTS):
        (self.root / "config.json").write_text(json.dumps({"name": "deniz-cloud", "services": self.services}))
        (self.root / "containers.json").write_text(json.dumps(self.containers))
        (self.root / "calls").write_text("")
        environment = {
            **os.environ,
            "PATH": f"{self.bin}:{os.environ['PATH']}",
            "TEST_STATE": str(self.root),
            "TEST_COMPOSE_PROGRAM": compose_command.split()[0] if compose_command else "docker",
        }
        environment.pop("COMPOSE_COMMAND", None)
        if compose_command is not None:
            environment["COMPOSE_COMMAND"] = compose_command
        return subprocess.run([sys.executable, str(CHECK_MOUNTS), *arguments], env=environment,
                              text=True, capture_output=True, timeout=10)

    def calls(self):
        return [json.loads(line) for line in (self.root / "calls").read_text().splitlines()]

    def assert_refused(self, result):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertNotEqual(result.stderr.strip(), "")
        self.assertNotIn("Traceback", result.stderr)

    def test_passes_when_every_database_keeps_its_directory(self):
        for compose_command, _ in self.MODES:
            with self.subTest(compose_command=compose_command):
                result = self.check(compose_command)
                self.assertEqual(result.returncode, 0, result.stderr)

    def test_fails_when_any_single_database_would_move(self):
        for compose_command, _ in self.MODES[:2]:
            for service in DATA_PATHS:
                with self.subTest(compose_command=compose_command, service=service):
                    self.services[service] = rendered_service(service, f"/mnt/hdd/{service}")
                    self.assert_refused(self.check(compose_command))
                    self.services[service] = rendered_service(service, host_directory(service))

    def test_fails_when_a_bind_becomes_a_named_volume(self):
        self.services["postgres"] = rendered_service("postgres", "postgres-data", kind="volume")
        self.assert_refused(self.check())

    def test_compose_calls_use_the_configured_command_then_the_script_arguments(self):
        for compose_command, words in self.MODES:
            with self.subTest(compose_command=compose_command):
                result = self.check(compose_command)
                self.assertEqual(result.returncode, 0, result.stderr)
                prefix = [*words, *COMPOSE_ARGUMENTS]
                compose_calls = [call for call in self.calls() if call[:2] != ["docker", "inspect"]]
                self.assertIn([*prefix, "config", "--format", "json"], compose_calls)
                for service in DATA_PATHS:
                    self.assertIn([*prefix, "ps", "-a", "-q", service], compose_calls)
                for call in compose_calls:
                    self.assertEqual(call[:len(prefix)], prefix)

    def test_runs_without_script_arguments(self):
        for compose_command, words in self.MODES[:2]:
            with self.subTest(compose_command=compose_command):
                result = self.check(compose_command, arguments=())
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn([*words, "config", "--format", "json"], self.calls())

    def test_inspect_always_goes_to_docker(self):
        for compose_command, _ in self.MODES:
            with self.subTest(compose_command=compose_command):
                result = self.check(compose_command)
                self.assertEqual(result.returncode, 0, result.stderr)
                inspects = [call for call in self.calls() if "inspect" in call]
                self.assertEqual({tuple(call[:2]) for call in inspects}, {("docker", "inspect")})
                inspected = {argument for call in inspects for argument in call[2:]}
                self.assertLessEqual({item["Id"] for item in self.containers.values()}, inspected)

    def test_services_absent_from_the_config_are_not_checked(self):
        self.services = {"postgres": self.services["postgres"]}
        self.containers["redis"] = container("redis", "/mnt/elsewhere/redis")
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_other_services_may_move(self):
        self.services["api"] = {"image": "api:2", "volumes": [
            {"type": "bind", "source": "/mnt/new/data", "target": "/data"}]}
        self.containers["api"] = {"Id": "f" * 64, "Name": "/deniz-cloud-api-1", "Mounts": [
            {"Type": "bind", "Source": "/mnt/old/data", "Destination": "/data", "RW": True}]}
        result = self.check()
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_fails_closed_when_a_database_has_no_container(self):
        for compose_command, _ in self.MODES[:2]:
            for service in DATA_PATHS:
                with self.subTest(compose_command=compose_command, service=service):
                    existing = self.containers.pop(service)
                    self.assert_refused(self.check(compose_command))
                    self.containers[service] = existing


if __name__ == "__main__":
    unittest.main()
