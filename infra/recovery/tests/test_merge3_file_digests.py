"""merge3 export --files: the v2 digest's coverage of extended attributes, POSIX ACLs and hard links.

Extended attributes need Linux (`os.listxattr`). On a host without it (macOS) the Linux-only
classes are skipped natively and `FilesDigestsInLinuxContainer` re-runs this whole module inside a
Linux container (MERGE3_TEST_PY_IMAGE, default python:3.12-alpine) with the scratch space on a Docker
volume, so a host without xattrs still exercises them. Inside that run MERGE3_TEST_REQUIRE_XATTRS=1
turns a filesystem without xattr/ACL support into a failure instead of a skip.

POSIX ACLs are written as their `system.posix_acl_*` attribute blobs (struct posix_acl_xattr_header,
version 2, followed by {u16 tag, u16 perm, u32 id} entries), so no setfacl binary is needed.
"""
from __future__ import annotations

import errno
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import unittest
from typing import Dict, List, Tuple

from test_merge3_export_files import FILE_MODE, FilesExportCase, build_tree

HAS_XATTR = hasattr(os, "listxattr") and hasattr(os, "setxattr")
LINUX_XATTRS = HAS_XATTR and sys.platform.startswith("linux")
EXPECTED_FORMAT = "v2" if HAS_XATTR else "v2-noxattr"
REQUIRE_XATTRS = os.environ.get("MERGE3_TEST_REQUIRE_XATTRS") == "1"
PY_IMAGE = os.environ.get("MERGE3_TEST_PY_IMAGE", "python:3.12-alpine")
DOCKER = shutil.which("docker")
RECOVERY = Path(__file__).resolve().parents[1]
STAMP = 1_700_000_000

ACL_USER_OBJ, ACL_USER, ACL_GROUP_OBJ, ACL_MASK, ACL_OTHER = 0x01, 0x02, 0x04, 0x10, 0x20
ACL_UNDEFINED_ID = 0xFFFFFFFF


def acl_blob(named_user: int, named_perm: int = 4) -> bytes:
    """An extended ACL equivalent to mode 0644 plus one named-user entry; the mask keeps group at r--."""
    entries: List[Tuple[int, int, int]] = [
        (ACL_USER_OBJ, 6, ACL_UNDEFINED_ID),
        (ACL_USER, named_perm, named_user),
        (ACL_GROUP_OBJ, 4, ACL_UNDEFINED_ID),
        (ACL_MASK, 4, ACL_UNDEFINED_ID),
        (ACL_OTHER, 4, ACL_UNDEFINED_ID),
    ]
    return struct.pack("<I", 2) + b"".join(struct.pack("<HHI", tag, perm, ident) for tag, perm, ident in entries)


def docker_usable() -> bool:
    if DOCKER is None or os.environ.get("MERGE3_TEST_SKIP_DOCKER"):
        return False
    try:
        return subprocess.run([DOCKER, "info"], capture_output=True, timeout=60).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


class FilesDigestFormat(FilesExportCase):
    def test_the_files_manifest_entry_records_the_digest_format(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=STAMP)
        run, out = self.export(tree)
        self.assertEqual(run.status, 0, run.output)
        entry = json.loads((out / "B" / "manifest.json").read_text())["datasets"]["files/-/ns"]
        self.assertEqual(entry.get("digest"), EXPECTED_FORMAT, entry)


class FilesDigestHardLinks(FilesExportCase):
    """Hard-link structure is the set of in-tree paths sharing an inode; it is part of every member's digest."""

    def setUp(self) -> None:
        super().setUp()
        self.tree = self.scratch.path("tree")
        build_tree(self.tree, stamp=STAMP)

    def replace_with_copy(self, path: Path) -> None:
        content = path.read_bytes()
        path.unlink()
        path.write_bytes(content)
        path.chmod(FILE_MODE)
        os.utime(path, (STAMP, STAMP))

    def test_creating_a_hard_link_changes_both_members_and_nothing_else(self) -> None:
        before = self.export_ok(self.tree)
        os.link(self.tree / "a.txt", self.tree / "sub" / "a-link")
        after = self.export_ok(self.tree)
        self.assertIn("sub/a-link", after)
        self.assertEqual(self.changed_keys(before, after), {"a.txt", "sub/a-link"})

    def test_adding_a_third_link_changes_every_member_of_the_group(self) -> None:
        os.link(self.tree / "a.txt", self.tree / "a2.txt")
        before = self.export_ok(self.tree)
        os.link(self.tree / "a.txt", self.tree / "sub" / "a3.txt")
        after = self.export_ok(self.tree)
        self.assertEqual(self.changed_keys(before, after), {"a.txt", "a2.txt", "sub/a3.txt"})

    def test_replacing_a_link_with_a_copy_changes_every_member_of_the_group(self) -> None:
        os.link(self.tree / "a.txt", self.tree / "a2.txt")
        os.link(self.tree / "a.txt", self.tree / "sub" / "a3.txt")
        before = self.export_ok(self.tree)
        self.replace_with_copy(self.tree / "a2.txt")
        after = self.export_ok(self.tree)
        self.assertEqual(self.changed_keys(before, after), {"a.txt", "a2.txt", "sub/a3.txt"})

    def test_replacing_the_only_other_link_with_a_copy_changes_both(self) -> None:
        os.link(self.tree / "b.txt", self.tree / "sub" / "b-link")
        before = self.export_ok(self.tree)
        self.replace_with_copy(self.tree / "sub" / "b-link")
        after = self.export_ok(self.tree)
        self.assertEqual(self.changed_keys(before, after), {"b.txt", "sub/b-link"})

    def test_a_copy_hashes_like_the_file_it_was_copied_from_once_unlinked(self) -> None:
        before = self.export_ok(self.tree)
        os.link(self.tree / "a.txt", self.tree / "a2.txt")
        self.replace_with_copy(self.tree / "a2.txt")
        after = self.export_ok(self.tree)
        self.assertEqual(after["a.txt"], before["a.txt"])
        self.assertEqual(self.changed_keys(before, after), {"a2.txt"})

    def test_removing_a_link_changes_the_remaining_members(self) -> None:
        os.link(self.tree / "a.txt", self.tree / "a2.txt")
        os.link(self.tree / "a.txt", self.tree / "sub" / "a3.txt")
        before = self.export_ok(self.tree)
        (self.tree / "sub" / "a3.txt").unlink()
        after = self.export_ok(self.tree)
        self.assertNotIn("sub/a3.txt", after)
        self.assertEqual(self.changed_keys(before, after), {"a.txt", "a2.txt", "sub/a3.txt"})

    def test_link_groups_do_not_affect_an_unrelated_group(self) -> None:
        os.link(self.tree / "b.txt", self.tree / "b2.txt")
        before = self.export_ok(self.tree)
        os.link(self.tree / "a.txt", self.tree / "a2.txt")
        after = self.export_ok(self.tree)
        self.assertEqual(after["b.txt"], before["b.txt"])
        self.assertEqual(after["b2.txt"], before["b2.txt"])
        self.assertEqual(self.changed_keys(before, after), {"a.txt", "a2.txt"})

    def test_the_same_link_structure_in_twin_trees_hashes_identically(self) -> None:
        twin = self.scratch.path("elsewhere", "twin")
        twin.parent.mkdir()
        build_tree(twin, stamp=STAMP - 100_000)
        for root in (self.tree, twin):
            os.link(root / "a.txt", root / "sub" / "a-link")
            os.link(root / "b.txt", root / "b-link")
        run_a, out_a = self.export(self.tree)
        run_b, out_b = self.export(twin)
        self.assertEqual(run_a.status, 0, run_a.output)
        self.assertEqual(run_b.status, 0, run_b.output)
        self.assertEqual((out_a / "B" / "files" / "ns.tsv").read_bytes(),
                         (out_b / "B" / "files" / "ns.tsv").read_bytes())

    def test_different_link_partitions_of_the_same_files_hash_differently(self) -> None:
        twin = self.scratch.path("elsewhere", "twin")
        twin.parent.mkdir()
        build_tree(twin, stamp=STAMP)
        (self.tree / "b.txt").unlink()
        (twin / "b.txt").unlink()
        os.link(self.tree / "a.txt", self.tree / "b.txt")
        os.link(twin / "a.txt", twin / "b.txt")
        os.link(self.tree / "a.txt", self.tree / "x.txt")
        twin_x = twin / "x.txt"
        twin_x.write_bytes((twin / "a.txt").read_bytes())
        twin_x.chmod(FILE_MODE)
        os.utime(twin_x, (STAMP, STAMP))
        a, b = self.export_ok(self.tree), self.export_ok(twin)
        self.assertEqual(self.changed_keys(a, b), {"a.txt", "b.txt", "x.txt"})


@unittest.skipUnless(LINUX_XATTRS, "extended attributes need Linux; see FilesDigestsInLinuxContainer")
class FilesDigestXattrs(FilesExportCase):
    def setUp(self) -> None:
        super().setUp()
        self.tree = self.scratch.path("tree")
        build_tree(self.tree, stamp=STAMP)
        probe = self.tree / "a.txt"
        try:
            os.setxattr(probe, "user.merge3-probe", b"1")
            os.removexattr(probe, "user.merge3-probe")
        except OSError as error:
            if error.errno not in (errno.ENOTSUP, errno.EOPNOTSUPP) or REQUIRE_XATTRS:
                raise
            self.skipTest(f"{self.tree} does not support user xattrs")

    def set_acl(self, path: Path, name: str, blob: bytes) -> None:
        try:
            os.setxattr(path, name, blob)
        except OSError as error:
            if error.errno not in (errno.ENOTSUP, errno.EOPNOTSUPP) or REQUIRE_XATTRS:
                raise
            self.skipTest(f"{path} does not support POSIX ACLs")

    def test_adding_an_xattr_to_a_file_changes_only_that_file(self) -> None:
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "a.txt", "user.note", b"tagged")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"a.txt"})

    def test_changing_an_xattr_value_changes_only_that_file(self) -> None:
        os.setxattr(self.tree / "a.txt", "user.note", b"first")
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "a.txt", "user.note", b"second")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"a.txt"})

    def test_an_empty_xattr_value_is_still_an_xattr(self) -> None:
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "b.txt", "user.flag", b"")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"b.txt"})

    def test_adding_an_xattr_to_a_directory_changes_only_that_directory(self) -> None:
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "sub", "user.note", b"dir")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"sub"})

    def test_removing_the_xattr_again_restores_the_original_digest(self) -> None:
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "a.txt", "user.note", b"tagged")
        self.export_ok(self.tree)
        os.removexattr(self.tree / "a.txt", "user.note")
        self.assertEqual(self.export_ok(self.tree), before)

    def test_xattr_set_order_does_not_matter(self) -> None:
        twin = self.scratch.path("elsewhere", "twin")
        twin.parent.mkdir()
        build_tree(twin, stamp=STAMP)
        for name in ("user.alpha", "user.beta", "user.gamma"):
            os.setxattr(self.tree / "a.txt", name, name.encode())
        for name in ("user.gamma", "user.alpha", "user.beta"):
            os.setxattr(twin / "a.txt", name, name.encode())
        run_a, out_a = self.export(self.tree)
        run_b, out_b = self.export(twin)
        self.assertEqual(run_a.status, 0, run_a.output)
        self.assertEqual(run_b.status, 0, run_b.output)
        self.assertEqual((out_a / "B" / "files" / "ns.tsv").read_bytes(),
                         (out_b / "B" / "files" / "ns.tsv").read_bytes())

    def test_moving_a_value_between_two_xattr_names_changes_the_digest(self) -> None:
        os.setxattr(self.tree / "a.txt", "user.one", b"x")
        os.setxattr(self.tree / "a.txt", "user.two", b"y")
        before = self.export_ok(self.tree)
        os.setxattr(self.tree / "a.txt", "user.one", b"y")
        os.setxattr(self.tree / "a.txt", "user.two", b"x")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"a.txt"})

    def test_an_access_acl_on_a_file_changes_only_that_file_with_its_mode_unchanged(self) -> None:
        target = self.tree / "b.txt"
        before = self.export_ok(self.tree)
        mode = target.stat().st_mode
        self.set_acl(target, "system.posix_acl_access", acl_blob(named_user=4242))
        self.assertEqual(target.stat().st_mode, mode, "the ACL must not move the mode bits for this test to mean anything")
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"b.txt"})

    def test_changing_an_acl_entry_changes_only_that_file(self) -> None:
        target = self.tree / "b.txt"
        self.set_acl(target, "system.posix_acl_access", acl_blob(named_user=4242))
        before = self.export_ok(self.tree)
        mode = target.stat().st_mode
        self.set_acl(target, "system.posix_acl_access", acl_blob(named_user=4343))
        self.assertEqual(target.stat().st_mode, mode)
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"b.txt"})

    def test_a_default_acl_on_a_directory_changes_only_that_directory(self) -> None:
        before = self.export_ok(self.tree)
        self.set_acl(self.tree / "sub", "system.posix_acl_default", acl_blob(named_user=4242))
        self.assertEqual(self.changed_keys(before, self.export_ok(self.tree)), {"sub"})


@unittest.skipUnless(not LINUX_XATTRS and docker_usable(), "runs only where the host lacks Linux xattrs and Docker works")
class FilesDigestsInLinuxContainer(unittest.TestCase):
    """This module, re-run inside Linux so the xattr and ACL cases are exercised from a macOS host."""

    def test_the_digest_suite_passes_inside_linux(self) -> None:
        assert DOCKER is not None
        if subprocess.run([DOCKER, "image", "inspect", PY_IMAGE], capture_output=True).returncode != 0:
            subprocess.run([DOCKER, "pull", PY_IMAGE], capture_output=True, check=True, timeout=600)
        result = subprocess.run(
            [DOCKER, "run", "--rm", "-v", f"{RECOVERY}:/repo/infra/recovery:ro",
             "--mount", "type=volume,dst=/work", "-w", "/repo/infra/recovery/tests",
             "-e", "TMPDIR=/work", "-e", "PYTHONDONTWRITEBYTECODE=1", "-e", "MERGE3_TEST_REQUIRE_XATTRS=1",
             PY_IMAGE, "python3", "-m", "unittest", "-v", "test_merge3_file_digests"],
            capture_output=True, text=True, timeout=900)
        self.assertEqual(result.returncode, 0, f"--- stdout\n{result.stdout}--- stderr\n{result.stderr}")
        self.assertRegex(result.stderr, r"\nOK", result.stderr)
        self.assertNotIn("skipped 'extended attributes need Linux", result.stderr, result.stderr)


if __name__ == "__main__":
    unittest.main()
