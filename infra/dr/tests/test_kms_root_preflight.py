import os
from pathlib import Path
import subprocess
import tempfile
import unittest

DR_ROOT = Path(__file__).parents[1]
PREFLIGHT = DR_ROOT / "lib" / "kms-root-preflight"


class KmsRootPreflightTests(unittest.TestCase):
    def setUp(self):
        self.work = tempfile.TemporaryDirectory()
        self.dir = Path(self.work.name)
        os.chmod(self.dir, 0o700)

    def tearDown(self):
        self.work.cleanup()

    def key(self, name, size=32, mode=0o600):
        path = self.dir / f"{name}.key"
        path.write_bytes(os.urandom(size))
        os.chmod(path, mode)
        return path

    def run_preflight(self, *ids, directory=None):
        return subprocess.run(
            [str(PREFLIGHT), str(directory or self.dir), *ids],
            text=True,
            capture_output=True,
        )

    def assert_refuses(self, result, key_id):
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(key_id, result.stdout + result.stderr)

    def test_no_ids_passes_on_an_empty_directory(self):
        self.assertEqual(self.run_preflight().returncode, 0)

    def test_no_ids_passes_even_when_the_directory_is_missing(self):
        result = self.run_preflight(directory=self.dir / "absent")
        self.assertEqual(result.returncode, 0)

    def test_all_listed_keys_present_and_valid_passes(self):
        self.key("root-1")
        self.key("root-2", mode=0o400)
        self.assertEqual(self.run_preflight("root-1", "root-2").returncode, 0)

    def test_a_missing_key_is_refused_by_name(self):
        self.key("root-1")
        self.assert_refuses(self.run_preflight("root-1", "root-2"), "root-2")

    def test_a_missing_directory_with_ids_is_refused(self):
        result = self.run_preflight("root-1", directory=self.dir / "absent")
        self.assert_refuses(result, "root-1")

    def test_a_31_byte_key_is_refused(self):
        self.key("root-1", size=31)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_a_33_byte_key_is_refused(self):
        self.key("root-1", size=33)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_an_empty_key_is_refused(self):
        self.key("root-1", size=0)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_a_group_readable_key_is_refused(self):
        self.key("root-1", mode=0o640)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_an_other_readable_key_is_refused(self):
        self.key("root-1", mode=0o604)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_a_group_writable_key_is_refused(self):
        self.key("root-1", mode=0o620)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")

    def test_one_bad_key_among_good_ones_is_refused_by_its_name(self):
        self.key("root-1")
        self.key("root-2", mode=0o644)
        self.key("root-3")
        self.assert_refuses(self.run_preflight("root-1", "root-2", "root-3"), "root-2")

    def test_unlisted_bad_files_do_not_matter(self):
        self.key("root-1")
        self.key("root-9", size=5, mode=0o644)
        self.assertEqual(self.run_preflight("root-1").returncode, 0)

    def test_the_key_must_be_named_exactly_id_dot_key(self):
        (self.dir / "root-1").write_bytes(os.urandom(32))
        os.chmod(self.dir / "root-1", 0o600)
        self.assert_refuses(self.run_preflight("root-1"), "root-1")


class KmsAllowlistTests(unittest.TestCase):
    def test_the_pi_allowlist_carries_the_kms_directory(self):
        lines = (DR_ROOT / "config" / "pi.allowlist").read_text().splitlines()
        paths = [line.split("|", 1)[0].strip() for line in lines
                 if line.strip() and not line.lstrip().startswith("#")]
        self.assertIn("/etc/deniz-kms", paths)


if __name__ == "__main__":
    unittest.main()
