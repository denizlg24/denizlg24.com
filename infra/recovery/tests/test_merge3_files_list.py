"""merge3 files-list: the NUL-delimited copy and delete lists for one files dataset.

Hand-written exports cover the decision filter, ordering, counts and failures. Names that export has to
escape (newline, backslash, control bytes) only ever go through a real export, so the tests never assume
the escape format. The end-to-end case copies with rsync and is skipped when rsync is not on PATH.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import unittest
from typing import Dict, List, Mapping, Optional

from merge3_harness import (UNREADABLE, Dataset, Run, Scratch, digest, files_dataset, merge3, parse_table,
                            write_export)

Side = Optional[str]


def nul_list(paths: List[bytes]) -> bytes:
    return b"".join(path + b"\0" for path in sorted(paths))


def deletes_of(out: Path) -> Path:
    return Path(f"{out}.deletes")


class FilesListCase(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.dir = self.scratch.path("dir")
        self.ledger = self.dir / "ledger"
        self.out = self.scratch.path("lists", "ns.list")
        self.out.parent.mkdir()

    def export_cases(self, cases: Mapping[str, tuple[Side, Side, Side]], name: str = "ns",
                     extra: Optional[Dict[str, List[Dataset]]] = None) -> None:
        for index, label in enumerate("BPH"):
            rows = {}
            for key, sides in cases.items():
                value = sides[index]
                if value is not None:
                    rows[key] = UNREADABLE if value == UNREADABLE else digest(value)
            write_export(self.dir, label, [files_dataset(name, rows), *(extra or {}).get(label, [])])
        run = merge3("ledger", str(self.dir))
        self.assertEqual(run.status, 0, run.output)

    def files_list(self, dataset: str = "files/ns", out: Optional[Path] = None) -> Run:
        return merge3("files-list", str(self.ledger), "--dataset", dataset, "--out", str(out or self.out))

    def files_list_ok(self, dataset: str = "files/ns") -> Run:
        run = self.files_list(dataset)
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS files-list", run.output)
        return run

    def assert_fails(self, run: Run) -> None:
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL files-list", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)

    def counts(self, run: Run) -> Dict[str, int]:
        found = {name: re.search(rf"\b{name}=(\d+)\b", run.stdout) for name in ("copy", "delete")}
        result = {}
        for name, match in found.items():
            self.assertIsNotNone(match, f"no {name}=N on stdout\n{run.output}")
            assert match is not None
            result[name] = int(match.group(1))
        return result


class FilesListDecisions(FilesListCase):
    CASES = {
        ".": ("root", "root-pi", "root"),
        "Z-upper": ("z", "z-pi", "z"),
        "a-change": ("a", "a-pi", "a"),
        "b-dir": (None, "dir", None),
        "b-dir-x": (None, "x", None),
        "b-dir/c": (None, "c", None),
        "d-delete": ("d", None, "d"),
        "e-dir": ("e", None, "e"),
        "e-dir/f": ("f", None, "f"),
        "g-collide": (None, "g-pi", "g-live"),
        "h-conflict": ("h", "h-pi", "h-live"),
        "h-conflict-del": ("h", None, "h-live"),
        "i-same": ("i", "i", "i"),
        "j-live": ("j", "j", "j-live"),
        "k-unreadable": ("k", UNREADABLE, "k"),
    }
    COPY = [b"Z-upper", b"a-change", b"b-dir", b"b-dir-x", b"b-dir/c"]
    DELETE = [b"d-delete", b"e-dir", b"e-dir/f"]

    def setUp(self) -> None:
        super().setUp()
        self.export_cases(self.CASES)

    def test_file_holds_every_pi_change_path_nul_terminated_in_byte_order(self) -> None:
        self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), nul_list(self.COPY))

    def test_deletes_file_holds_every_pi_delete_path_nul_terminated_in_byte_order(self) -> None:
        self.files_list_ok()
        self.assertEqual(deletes_of(self.out).read_bytes(), nul_list(self.DELETE))

    def test_the_root_is_never_listed(self) -> None:
        self.files_list_ok()
        for path in (self.out, deletes_of(self.out)):
            self.assertNotIn(b".", path.read_bytes().split(b"\0"))

    def test_collision_conflict_unknown_and_unchanged_are_never_listed(self) -> None:
        self.files_list_ok()
        listed = set(self.out.read_bytes().split(b"\0")) | set(deletes_of(self.out).read_bytes().split(b"\0"))
        for key in ("g-collide", "h-conflict", "h-conflict-del", "i-same", "j-live", "k-unreadable"):
            with self.subTest(key=key):
                self.assertNotIn(key.encode(), listed)

    def test_stdout_carries_copy_and_delete_counts(self) -> None:
        run = self.files_list_ok()
        self.assertEqual(self.counts(run), {"copy": len(self.COPY), "delete": len(self.DELETE)})

    def test_stdout_and_stderr_never_show_a_path(self) -> None:
        run = self.files_list_ok()
        printed = run.stdout + run.stderr
        for key in self.CASES:
            if key != ".":
                with self.subTest(key=key):
                    self.assertNotIn(key, printed)

    def test_files_name_and_files_dash_name_give_the_same_lists(self) -> None:
        self.files_list_ok("files/ns")
        short = (self.out.read_bytes(), deletes_of(self.out).read_bytes())
        self.out.unlink()
        deletes_of(self.out).unlink()
        self.files_list_ok("files/-/ns")
        self.assertEqual((self.out.read_bytes(), deletes_of(self.out).read_bytes()), short)


class FilesListEmpty(FilesListCase):
    def test_no_pi_change_writes_an_empty_file(self) -> None:
        self.export_cases({"gone": ("x", None, "x"), "same": ("x", "x", "x")})
        self.files_list_ok()
        self.assertTrue(self.out.is_file())
        self.assertEqual(self.out.read_bytes(), b"")
        self.assertEqual(deletes_of(self.out).read_bytes(), b"gone\0")

    def test_no_pi_delete_writes_an_empty_deletes_file(self) -> None:
        self.export_cases({"new": (None, "x", None), "same": ("x", "x", "x")})
        self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), b"new\0")
        self.assertTrue(deletes_of(self.out).is_file())
        self.assertEqual(deletes_of(self.out).read_bytes(), b"")

    def test_nothing_planned_writes_both_empty_and_counts_zero(self) -> None:
        self.export_cases({"same": ("x", "x", "x"), "live": ("x", "x", "y")})
        run = self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), b"")
        self.assertEqual(deletes_of(self.out).read_bytes(), b"")
        self.assertEqual(self.counts(run), {"copy": 0, "delete": 0})

    def test_a_dataset_that_is_all_unknown_lists_nothing(self) -> None:
        for label in "BP":
            write_export(self.dir, label, [files_dataset("ns", {"a": digest(label)})])
        write_export(self.dir, "H", [files_dataset("ns", None)])
        self.assertEqual(merge3("ledger", str(self.dir)).status, 0)
        self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), b"")
        self.assertEqual(deletes_of(self.out).read_bytes(), b"")


class FilesListRoot(FilesListCase):
    """The root (`.`) is never a list entry; a change to it is reported as a note instead."""

    @staticmethod
    def root_notes(run: Run) -> List[str]:
        return [line for line in (run.stdout + run.stderr).splitlines() if line.strip().startswith("root:")]

    def test_a_change_only_to_the_root_prints_a_root_note(self) -> None:
        self.export_cases({".": ("root", "root-pi", "root"), "same": ("x", "x", "x")})
        run = self.files_list_ok()
        self.assertEqual(len(self.root_notes(run)), 1, run.output)

    def test_a_change_only_to_the_root_writes_nothing_to_the_list(self) -> None:
        self.export_cases({".": ("root", "root-pi", "root"), "same": ("x", "x", "x")})
        run = self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), b"")
        self.assertEqual(deletes_of(self.out).read_bytes(), b"")
        self.assertEqual(self.counts(run), {"copy": 0, "delete": 0})

    def test_no_root_note_when_the_root_is_unchanged(self) -> None:
        self.export_cases({".": ("root", "root", "root"), "new": (None, "x", None)})
        run = self.files_list_ok()
        self.assertEqual(self.root_notes(run), [], run.output)


class FilesListRsyncCommand(FilesListCase):
    def test_the_printed_rsync_command_does_not_create_implied_directories(self) -> None:
        self.export_cases({"new": (None, "x", None)})
        run = self.files_list_ok()
        commands = [line for line in run.stdout.splitlines() if "rsync" in line]
        self.assertTrue(commands, f"no rsync command printed\n{run.output}")
        for command in commands:
            with self.subTest(command=command):
                self.assertIn("--no-implied-dirs", command.split(), run.output)


class FilesListFailures(FilesListCase):
    def setUp(self) -> None:
        super().setUp()
        pg = {"B": [Dataset("pg", "app", "public.t", {"[1]": digest("r")})],
              "P": [Dataset("pg", "app", "public.t", {"[1]": digest("r-pi")})],
              "H": [Dataset("pg", "app", "public.t", {"[1]": digest("r")})]}
        self.export_cases({"placeholder": ("x", "y", "x")}, extra=pg)

    def rewrite_key(self, key: str) -> None:
        """Hand-edits the files ledger so its one pi-change line carries `key`."""
        path = self.ledger / "files" / "-" / "ns.jsonl"
        entries = [json.loads(line) for line in path.read_text().splitlines() if line.strip()]
        self.assertEqual([e["key"] for e in entries], ["placeholder"])
        entries[0]["key"] = key
        path.write_text("".join(json.dumps(e) + "\n" for e in entries))

    def test_a_non_files_dataset_fails(self) -> None:
        self.assert_fails(self.files_list("pg/app/public.t"))

    def test_a_dataset_with_no_ledger_fails(self) -> None:
        self.assert_fails(self.files_list("files/missing"))

    def test_a_missing_ledger_directory_fails(self) -> None:
        run = merge3("files-list", str(self.scratch.path("nowhere")), "--dataset", "files/ns",
                     "--out", str(self.out))
        self.assert_fails(run)

    def test_a_missing_out_fails(self) -> None:
        self.assert_fails(merge3("files-list", str(self.ledger), "--dataset", "files/ns"))

    def test_an_absolute_key_fails(self) -> None:
        self.rewrite_key("/etc/passwd")
        self.assert_fails(self.files_list())

    def test_a_dot_dot_component_fails(self) -> None:
        self.rewrite_key("sub/../../outside")
        self.assert_fails(self.files_list())

    def test_a_leading_dot_dot_fails(self) -> None:
        self.rewrite_key("../outside")
        self.assert_fails(self.files_list())

    def test_a_bare_dot_dot_fails(self) -> None:
        self.rewrite_key("..")
        self.assert_fails(self.files_list())

    def test_a_name_merely_containing_dots_is_accepted(self) -> None:
        self.rewrite_key("a..b")
        self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), b"a..b\0")


# Real names that an export must escape, and neighbours that tell real-byte order from escaped order.
ODD_NAMES = ["a\nb", "a b", "aZ", "a\\b", "ctl\x01x", "tab\there", "é"]


def write_file(path: Path, content: bytes, mode: int = 0o644) -> None:
    path.write_bytes(content)
    path.chmod(mode)


class FilesListRealNames(FilesListCase):
    """Escaped names come back as the original bytes, in real-byte order."""

    def export_tree(self, label: str, root: Path) -> None:
        run = merge3("export", "--label", label, "--out", str(self.dir), "--files", f"ns={root}")
        self.assertEqual(run.status, 0, run.output)

    def test_escaped_names_are_listed_as_their_real_bytes(self) -> None:
        roots = {label: self.scratch.path("trees", label) for label in "BPH"}
        for label, root in roots.items():
            root.mkdir(parents=True)
            root.chmod(0o755)
            write_file(root / "keep", b"k")
            for name in ("del\nme", "del\\me"):
                if label != "P":
                    write_file(root / name, b"d")
            for name in ODD_NAMES:
                if label == "P":
                    write_file(root / name, name.encode())
        for label, root in roots.items():
            self.export_tree(label, root)
        self.assertEqual(merge3("ledger", str(self.dir)).status, 0)
        run = self.files_list_ok()
        self.assertEqual(self.out.read_bytes(), nul_list([name.encode() for name in ODD_NAMES]))
        self.assertEqual(deletes_of(self.out).read_bytes(), nul_list([b"del\nme", b"del\\me"]))
        self.assertEqual(self.counts(run), {"copy": len(ODD_NAMES), "delete": 2})


@unittest.skipUnless(shutil.which("rsync"), "rsync is not on PATH")
class FilesListEndToEnd(FilesListCase):
    """B, P and H trees on disk -> export x3 -> ledger -> files-list -> C = H + rsync from P - deletes ->
    export C -> verify passes."""

    def build(self, root: Path, label: str) -> None:
        root.mkdir(parents=True)
        (root / "sub").mkdir()
        (root / "gone-dir").mkdir()
        write_file(root / "keep.txt", b"keep")
        write_file(root / "edit.txt", b"v1")
        write_file(root / "gone.txt", b"gone")
        write_file(root / "gone-dir" / "inner.txt", b"inner")
        write_file(root / "live-edit.txt", b"l1")
        write_file(root / "clash.txt", b"c")
        write_file(root / "sub" / "deep.txt", b"d1")
        write_file(root / "back\\slash.txt", b"b1")
        write_file(root / "mode.txt", b"m")
        os.symlink("keep.txt", root / "link")
        if label == "P":
            write_file(root / "edit.txt", b"v2")
            (root / "gone.txt").unlink()
            shutil.rmtree(root / "gone-dir")
            write_file(root / "clash.txt", b"c-pi")
            write_file(root / "sub" / "deep.txt", b"d2")
            write_file(root / "new\nline.txt", b"n")
            (root / "fresh").mkdir()
            write_file(root / "fresh" / "ctl\x01.txt", b"f")
            write_file(root / "back\\slash.txt", b"b2")
            (root / "mode.txt").chmod(0o600)
            (root / "link").unlink()
            os.symlink("edit.txt", root / "link")
            write_file(root / "both-new.txt", b"p")
        if label == "H":
            write_file(root / "live-edit.txt", b"l2")
            write_file(root / "clash.txt", b"c-live")
            write_file(root / "both-new.txt", b"h")
            write_file(root / "live-new.txt", b"live only")
        for directory in (root, root / "sub", *([root / "fresh"] if (root / "fresh").exists() else []),
                          *([root / "gone-dir"] if (root / "gone-dir").exists() else [])):
            directory.chmod(0o755)
        # The copies were taken long ago and P's edits are recent, as in a real recovery. Without this the
        # trees share one second and rsync's size+mtime quick check skips same-length edits.
        for path in root.rglob("*"):
            if path.is_file() and not path.is_symlink():
                os.utime(path, (1_600_000_000, 1_600_000_000))
        if label == "P":
            for name in ("edit.txt", "clash.txt", "sub/deep.txt", "back\\slash.txt", "new\nline.txt",
                         "fresh/ctl\x01.txt", "both-new.txt"):
                os.utime(root / name, (1_700_000_000, 1_700_000_000))

    def test_rsync_from_the_list_then_deleting_makes_verify_pass(self) -> None:
        roots = {label: self.scratch.path("trees", label) for label in "BPHC"}
        for label in "BPH":
            self.build(roots[label], label)
            run = merge3("export", "--label", label, "--out", str(self.dir), "--files", f"ns={roots[label]}")
            self.assertEqual(run.status, 0, run.output)
        self.assertEqual(merge3("ledger", str(self.dir)).status, 0)

        run = self.files_list_ok()
        expected_copy = [b"back\\slash.txt", b"edit.txt", b"fresh", b"fresh/ctl\x01.txt", b"link",
                         b"mode.txt", b"new\nline.txt", b"sub/deep.txt"]
        expected_delete = [b"gone-dir", b"gone-dir/inner.txt", b"gone.txt"]
        self.assertEqual(self.out.read_bytes(), nul_list(expected_copy))
        self.assertEqual(deletes_of(self.out).read_bytes(), nul_list(expected_delete))
        self.assertEqual(self.counts(run), {"copy": 8, "delete": 3})

        shutil.copytree(roots["H"], roots["C"], symlinks=True)
        rsync = subprocess.run(["rsync", "--from0", f"--files-from={self.out}", "-R", "-a",
                                f"{roots['P']}/", f"{roots['C']}/"], capture_output=True, text=True, timeout=120)
        self.assertEqual(rsync.returncode, 0, rsync.stderr)
        listed = [entry for entry in deletes_of(self.out).read_bytes().split(b"\0") if entry]
        for entry in sorted(listed, reverse=True):
            target = roots["C"] / os.fsdecode(entry)
            if target.is_dir() and not target.is_symlink():
                target.rmdir()
            else:
                target.unlink()

        run = merge3("export", "--label", "C", "--out", str(self.dir), "--files", f"ns={roots['C']}")
        self.assertEqual(run.status, 0, run.output)
        verify = merge3("verify", str(self.dir), str(self.ledger), "--label", "C")
        self.assertEqual(verify.status, 0, verify.output)
        self.assertEqual(verify.last_stdout_line, "RESULT PASS verify", verify.output)
        table = parse_table(verify.stdout)
        self.assertIsNotNone(table, verify.output)
        assert table is not None
        self.assertEqual(table["files/-/ns"], {"applied": 11, "pending": 0, "unexpected": 0})


if __name__ == "__main__":
    unittest.main()
