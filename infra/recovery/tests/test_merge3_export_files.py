"""merge3 export --files: hashing a file tree, no database involved."""
from __future__ import annotations

import json
import os
from pathlib import Path
import unittest
from typing import Dict

from merge3_harness import (Run, Scratch, UNREADABLE, byte_sorted, merge3, read_tsv, staging_dirs, tree_snapshot,
                            unprivileged)

FILE_MODE = 0o644
DIR_MODE = 0o755


def build_tree(root: Path, *, stamp: int) -> None:
    """a.txt, b.txt, sub/c.txt, link-file -> a.txt, link-dir -> sub; every mode and mtime set explicitly."""
    root.mkdir(parents=True)
    (root / "sub").mkdir()
    (root / "a.txt").write_bytes(b"alpha\n")
    (root / "b.txt").write_bytes(b"bravo\n")
    (root / "sub" / "c.txt").write_bytes(b"charlie\n")
    os.symlink("a.txt", root / "link-file")
    os.symlink("sub", root / "link-dir")
    for path in (root / "a.txt", root / "b.txt", root / "sub" / "c.txt"):
        path.chmod(FILE_MODE)
    for path in (root, root / "sub"):
        path.chmod(DIR_MODE)
    for path in (root / "a.txt", root / "b.txt", root / "sub" / "c.txt", root / "sub", root):
        os.utime(path, (stamp, stamp))


TREE_KEYS = {".", "a.txt", "b.txt", "sub", "sub/c.txt", "link-file", "link-dir"}


class FilesExportCase(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.exports = 0

    def export(self, tree: Path, label: str = "B", name: str = "ns") -> tuple[Run, Path]:
        self.exports += 1
        out = self.scratch.path(f"out{self.exports}")
        run = merge3("export", "--label", label, "--out", str(out), "--files", f"{name}={tree}")
        return run, out

    def export_ok(self, tree: Path, label: str = "B", name: str = "ns") -> Dict[str, str]:
        run, out = self.export(tree, label, name)
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS export", run.output)
        tsv = out / label / "files" / f"{name}.tsv"
        self.assertTrue(tsv.is_file(), f"{tsv} not written\n{run.output}")
        pairs = read_tsv(tsv)
        hashes = dict(pairs)
        self.assertEqual(len(hashes), len(pairs), f"duplicate keys in {tsv}")
        return hashes

    def changed_keys(self, before: Dict[str, str], after: Dict[str, str]) -> set[str]:
        return {key for key in set(before) | set(after) if before.get(key) != after.get(key)}


class FilesExportLayout(FilesExportCase):
    def test_writes_one_tsv_keyed_by_relative_path_with_the_root_as_dot(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        hashes = self.export_ok(tree)
        self.assertEqual(set(hashes), TREE_KEYS)

    def test_every_hash_is_a_non_empty_value(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        for key, value in self.export_ok(tree).items():
            with self.subTest(key=key):
                self.assertTrue(value.strip(), f"{key} has an empty hash")
                self.assertNotEqual(value, UNREADABLE)

    def test_keys_are_sorted_in_plain_byte_order(self) -> None:
        tree = self.scratch.path("tree")
        tree.mkdir()
        (tree / "a").mkdir()
        for name in ("B", "_x", "a/b", "a-b", "a.b", "~t", "é", "Z9"):
            (tree / name).write_bytes(name.encode())
        run, out = self.export(tree)
        self.assertEqual(run.status, 0, run.output)
        keys = [key for key, _ in read_tsv(out / "B" / "files" / "ns.tsv")]
        self.assertEqual(set(keys), {".", "a", "B", "_x", "a/b", "a-b", "a.b", "~t", "é", "Z9"})
        self.assertEqual(keys, byte_sorted(keys))

    def test_manifest_names_the_label_and_the_files_dataset(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        run, out = self.export(tree, label="P", name="family")
        self.assertEqual(run.status, 0, run.output)
        manifest = json.loads((out / "P" / "manifest.json").read_text())
        self.assertEqual(manifest["label"], "P")
        entry = manifest["datasets"]["files/-/family"]
        self.assertEqual(entry["kind"], "files")
        self.assertEqual(entry["db"], "-")
        self.assertEqual(entry["name"], "family")
        self.assertEqual(entry["rows"], len(TREE_KEYS))
        self.assertIsInstance(entry["key_columns"], list)
        self.assertIsInstance(entry["excluded_columns"], list)
        self.assertNotEqual(entry.get("nokey"), True)

    def test_label_c_is_accepted(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        self.assertEqual(set(self.export_ok(tree, label="C")), TREE_KEYS)

    def test_prints_no_key_or_hash(self) -> None:
        tree = self.scratch.path("tree")
        tree.mkdir()
        (tree / "zebra-quokka-unique-name.txt").write_bytes(b"x")
        run, out = self.export(tree)
        self.assertEqual(run.status, 0, run.output)
        printed = run.stdout + run.stderr
        self.assertNotIn("zebra-quokka-unique-name", printed)
        for _, value in read_tsv(out / "B" / "files" / "ns.tsv"):
            self.assertNotIn(value, printed)


class FilesExportHashing(FilesExportCase):
    def setUp(self) -> None:
        super().setUp()
        self.tree = self.scratch.path("tree")
        build_tree(self.tree, stamp=1_700_000_000)
        self.before = self.export_ok(self.tree)

    def test_identical_trees_produce_identical_tsvs(self) -> None:
        twin = self.scratch.path("elsewhere", "twin")
        twin.parent.mkdir()
        build_tree(twin, stamp=1_600_000_000)
        run_a, out_a = self.export(self.tree)
        run_b, out_b = self.export(twin)
        self.assertEqual(run_a.status, 0, run_a.output)
        self.assertEqual(run_b.status, 0, run_b.output)
        self.assertEqual((out_a / "B" / "files" / "ns.tsv").read_bytes(),
                         (out_b / "B" / "files" / "ns.tsv").read_bytes())

    def test_changing_a_files_bytes_changes_only_that_entry(self) -> None:
        target = self.tree / "sub" / "c.txt"
        target.write_bytes(b"charlie, edited\n")
        os.utime(target, (1_700_000_000, 1_700_000_000))
        os.utime(self.tree / "sub", (1_700_000_000, 1_700_000_000))
        self.assertEqual(self.changed_keys(self.before, self.export_ok(self.tree)), {"sub/c.txt"})

    def test_same_length_content_change_is_detected(self) -> None:
        target = self.tree / "a.txt"
        target.write_bytes(b"ALPHA\n")
        os.utime(target, (1_700_000_000, 1_700_000_000))
        self.assertEqual(self.changed_keys(self.before, self.export_ok(self.tree)), {"a.txt"})

    def test_changing_a_files_mode_changes_only_that_entry(self) -> None:
        (self.tree / "b.txt").chmod(0o600)
        self.assertEqual(self.changed_keys(self.before, self.export_ok(self.tree)), {"b.txt"})

    def test_changing_a_directorys_mode_changes_only_that_entry(self) -> None:
        (self.tree / "sub").chmod(0o750)
        self.assertEqual(self.changed_keys(self.before, self.export_ok(self.tree)), {"sub"})

    def test_retargeting_a_symlink_changes_only_that_entry(self) -> None:
        link = self.tree / "link-file"
        link.unlink()
        os.symlink("b.txt", link)
        os.utime(self.tree, (1_700_000_000, 1_700_000_000))
        self.assertEqual(self.changed_keys(self.before, self.export_ok(self.tree)), {"link-file"})

    def test_directory_mtime_alone_changes_nothing(self) -> None:
        os.utime(self.tree / "sub", (1_800_000_000, 1_800_000_000))
        os.utime(self.tree, (1_800_000_000, 1_800_000_000))
        self.assertEqual(self.export_ok(self.tree), self.before)

    def test_symlink_to_a_directory_is_one_entry_and_not_followed(self) -> None:
        self.assertIn("link-dir", self.before)
        self.assertFalse([key for key in self.before if key.startswith("link-dir/")], self.before)

    def test_symlink_to_a_directory_outside_the_root_is_not_followed(self) -> None:
        outside = self.scratch.path("outside")
        outside.mkdir()
        (outside / "secret.txt").write_bytes(b"not part of the tree")
        os.symlink(str(outside), self.tree / "escape")
        os.utime(self.tree, (1_700_000_000, 1_700_000_000))
        after = self.export_ok(self.tree)
        self.assertIn("escape", after)
        self.assertFalse([key for key in after if key.startswith("escape/")], after)
        self.assertEqual(self.changed_keys(self.before, after), {"escape"})

    def test_editing_a_symlinked_directorys_contents_does_not_change_the_link(self) -> None:
        (self.tree / "sub" / "c.txt").write_bytes(b"changed behind the link\n")
        after = self.export_ok(self.tree)
        self.assertEqual(after["link-dir"], self.before["link-dir"])
        self.assertEqual(after["link-file"], self.before["link-file"])


@unittest.skipUnless(unprivileged(), "root reads every file; an unreadable file cannot be arranged")
class FilesExportUnreadable(FilesExportCase):
    def test_a_file_the_user_cannot_read_hashes_as_unreadable(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        before = self.export_ok(tree)
        (tree / "b.txt").chmod(0o000)
        self.addCleanup((tree / "b.txt").chmod, 0o600)
        after = self.export_ok(tree)
        self.assertEqual(after["b.txt"], UNREADABLE)
        for key in TREE_KEYS - {"b.txt"}:
            with self.subTest(key=key):
                self.assertEqual(after[key], before[key])


@unittest.skipUnless(unprivileged(), "root lists every directory; an unlistable one cannot be arranged")
class FilesExportUnlistable(FilesExportCase):
    def unlistable_tree(self) -> Path:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        (tree / "sub").chmod(0o000)
        self.addCleanup((tree / "sub").chmod, DIR_MODE)
        return tree

    def test_a_directory_that_cannot_be_listed_fails_the_export(self) -> None:
        run, _ = self.export(self.unlistable_tree())
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL export", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)

    def test_a_failed_export_leaves_no_manifest(self) -> None:
        run, out = self.export(self.unlistable_tree())
        self.assertNotEqual(run.status, 0, run.output)
        self.assertFalse((out / "B" / "manifest.json").exists(), run.output)

    def test_a_failed_export_leaves_no_label_directory_and_no_staging(self) -> None:
        run, out = self.export(self.unlistable_tree())
        self.assertEqual(run.status, 1, run.output)
        self.assertFalse((out / "B").exists(), run.output)
        self.assertEqual(staging_dirs(out), [], run.output)

    def test_a_failed_export_over_an_earlier_one_leaves_it_byte_identical(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        out = self.scratch.path("reused")
        first = merge3("export", "--label", "B", "--out", str(out), "--files", f"ns={tree}")
        self.assertEqual(first.status, 0, first.output)
        self.assertTrue((out / "B" / "manifest.json").is_file(), first.output)
        before = tree_snapshot(out / "B")
        (tree / "sub").chmod(0o000)
        self.addCleanup((tree / "sub").chmod, DIR_MODE)
        second = merge3("export", "--label", "B", "--out", str(out), "--files", f"ns={tree}")
        self.assertEqual(second.status, 1, second.output)
        self.assertEqual(second.last_stdout_line, "RESULT FAIL export", second.output)
        self.assertEqual(tree_snapshot(out / "B"), before, second.output)
        self.assertEqual(staging_dirs(out), [], second.output)


class FilesExportStaging(FilesExportCase):
    """An export replaces OUT/LABEL as a whole on success and leaves it alone on failure."""

    def first_export(self, out: Path) -> Path:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"old={tree}")
        self.assertEqual(run.status, 0, run.output)
        self.assertTrue((out / "B" / "manifest.json").is_file(), run.output)
        return tree

    def test_a_successful_export_replaces_the_label_directory_completely(self) -> None:
        out = self.scratch.path("out")
        tree = self.first_export(out)
        (out / "B" / "stale.txt").write_bytes(b"left by hand\n")
        (out / "B" / "files" / "stale.tsv").write_bytes(b"x\ty\n")
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"new={tree}")
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS export", run.output)
        self.assertEqual(sorted(tree_snapshot(out / "B")), ["files", "files/new.tsv", "manifest.json"], run.output)

    def test_a_successful_export_drops_datasets_of_the_previous_run_from_the_manifest(self) -> None:
        out = self.scratch.path("out")
        tree = self.first_export(out)
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"new={tree}")
        self.assertEqual(run.status, 0, run.output)
        manifest = json.loads((out / "B" / "manifest.json").read_text())
        self.assertEqual(sorted(manifest["datasets"]), ["files/-/new"])

    def test_a_successful_export_leaves_no_staging_directory(self) -> None:
        out = self.scratch.path("out")
        tree = self.first_export(out)
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"new={tree}")
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(staging_dirs(out), [], run.output)

    def test_a_successful_export_leaves_other_labels_alone(self) -> None:
        out = self.scratch.path("out")
        tree = self.first_export(out)
        first_p = merge3("export", "--label", "P", "--out", str(out), "--files", f"old={tree}")
        self.assertEqual(first_p.status, 0, first_p.output)
        before = tree_snapshot(out / "P")
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"new={tree}")
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(tree_snapshot(out / "P"), before, run.output)

    def test_a_missing_files_path_fails_and_leaves_the_previous_export_byte_identical(self) -> None:
        out = self.scratch.path("out")
        self.first_export(out)
        before = tree_snapshot(out / "B")
        run = merge3("export", "--label", "B", "--out", str(out),
                     "--files", f"new={self.scratch.path('does-not-exist')}")
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL export", run.output)
        self.assertEqual(tree_snapshot(out / "B"), before, run.output)

    def test_a_missing_files_path_leaves_no_staging_directory(self) -> None:
        out = self.scratch.path("out")
        self.first_export(out)
        run = merge3("export", "--label", "B", "--out", str(out),
                     "--files", f"new={self.scratch.path('does-not-exist')}")
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(staging_dirs(out), [], run.output)

    def test_a_failed_first_export_leaves_no_label_directory(self) -> None:
        out = self.scratch.path("out")
        out.mkdir()
        run = merge3("export", "--label", "B", "--out", str(out),
                     "--files", f"new={self.scratch.path('does-not-exist')}")
        self.assertEqual(run.status, 1, run.output)
        self.assertFalse((out / "B").exists(), run.output)
        self.assertEqual(staging_dirs(out), [], run.output)

    def test_one_bad_files_path_among_good_ones_fails_the_whole_export(self) -> None:
        out = self.scratch.path("out")
        tree = self.first_export(out)
        before = tree_snapshot(out / "B")
        run = merge3("export", "--label", "B", "--out", str(out), "--files", f"good={tree}",
                     "--files", f"bad={self.scratch.path('does-not-exist')}")
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(tree_snapshot(out / "B"), before, run.output)
        self.assertEqual(staging_dirs(out), [], run.output)


class FilesExportDatasetNames(FilesExportCase):
    def test_a_slash_and_its_percent_encoding_are_different_datasets_in_different_files(self) -> None:
        slash, encoded = self.scratch.path("slash"), self.scratch.path("encoded")
        for root, name in ((slash, "only-in-slash"), (encoded, "only-in-encoded")):
            root.mkdir()
            (root / name).write_bytes(name.encode())
        out = self.scratch.path("out")
        run = merge3("export", "--label", "B", "--out", str(out),
                     "--files", f"ns/x={slash}", "--files", f"ns%2Fx={encoded}")
        self.assertEqual(run.status, 0, run.output)
        manifest = json.loads((out / "B" / "manifest.json").read_text())
        self.assertIn("files/-/ns/x", manifest["datasets"], manifest)
        self.assertIn("files/-/ns%2Fx", manifest["datasets"], manifest)
        tsvs = sorted(path for path in (out / "B").rglob("*.tsv"))
        self.assertEqual(len(tsvs), 2, tsvs)
        keys = {frozenset(key for key, _ in read_tsv(path)) for path in tsvs}
        self.assertEqual(keys, {frozenset({".", "only-in-slash"}), frozenset({".", "only-in-encoded"})}, tsvs)


class FilesExportRejectsBadLabel(FilesExportCase):
    def test_a_label_outside_b_p_h_c_fails_and_writes_nothing(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        run, out = self.export(tree, label="X")
        self.assertNotEqual(run.status, 0, run.output)
        self.assertFalse((out / "X").exists(), run.output)

    def test_a_bad_label_follows_the_failure_contract(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        run, _ = self.export(tree, label="X")
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL export", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)

    def test_a_lowercase_label_is_not_accepted(self) -> None:
        tree = self.scratch.path("tree")
        build_tree(tree, stamp=1_700_000_000)
        run, out = self.export(tree, label="b")
        self.assertNotEqual(run.status, 0, run.output)
        self.assertFalse((out / "b").exists(), run.output)


if __name__ == "__main__":
    unittest.main()
