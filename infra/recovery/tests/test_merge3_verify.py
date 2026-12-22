"""merge3 verify: a candidate export C checked against the ledger, over hand-written exports."""
from __future__ import annotations

import unittest
from typing import Dict, Optional

from merge3_harness import (UNREADABLE, Dataset, Run, Scratch, digest, files_dataset, merge3, parse_table,
                            write_export)

# key -> (B, P, H); None is absent.
CASES: Dict[str, tuple[Optional[str], Optional[str], Optional[str]]] = {
    "k-change": ("x", "y", "x"),
    "k-delete": ("x", None, "x"),
    "k-add": (None, "y", None),
    "k-same": ("x", "x", "x"),
    "k-live": ("x", "x", "z"),
    "k-collide": (None, "y", "z"),
    "k-conflict": ("x", "y", "z"),
}
PLANNED = {"k-change", "k-delete", "k-add"}


def side_rows(index: int) -> Dict[str, str]:
    return {key: digest(sides[index]) for key, sides in CASES.items() if sides[index] is not None}


def merged_rows() -> Dict[str, str]:
    """H with every planned key applied: pi-change keys take P's hash, pi-delete keys are gone."""
    rows = side_rows(2)
    for key in PLANNED:
        pi = CASES[key][1]
        if pi is None:
            rows.pop(key, None)
        else:
            rows[key] = digest(pi)
    return rows


PG_B = {"[1]": digest("r1"), "[2]": digest("r2")}
PG_P = {"[1]": digest("r1-pi"), "[2]": digest("r2")}
PG_H = {"[1]": digest("r1"), "[2]": digest("r2")}
PG_MERGED = {"[1]": digest("r1-pi"), "[2]": digest("r2")}


class VerifyCase(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.dir = self.scratch.path("dir")
        for index, label in enumerate("BPH"):
            pg_rows = (PG_B, PG_P, PG_H)[index]
            write_export(self.dir, label, [files_dataset("ns", side_rows(index)),
                                           Dataset("pg", "app", "public.t", pg_rows)])
        ledger = merge3("ledger", str(self.dir))
        self.assertEqual(ledger.status, 0, ledger.output)
        self.ledger = self.dir / "ledger"

    def verify(self, files_rows: Optional[Dict[str, str]], pg_rows: Optional[Dict[str, str]] = None) -> Run:
        datasets = []
        if files_rows is not None:
            datasets.append(files_dataset("ns", files_rows))
        datasets.append(Dataset("pg", "app", "public.t", PG_MERGED if pg_rows is None else pg_rows))
        write_export(self.dir, "C", datasets)
        return merge3("verify", str(self.dir), str(self.ledger), "--label", "C")

    def counts(self, run: Run, dataset: str = "files/-/ns") -> Dict[str, int]:
        table = parse_table(run.stdout)
        self.assertIsNotNone(table, run.output)
        assert table is not None
        self.assertIn(dataset, table, run.output)
        return {column: table[dataset][column] for column in ("applied", "pending", "unexpected")}

    def assert_fails(self, run: Run) -> None:
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL verify", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)


class VerifyPasses(VerifyCase):
    def test_every_planned_key_applied_and_nothing_else_passes(self) -> None:
        run = self.verify(merged_rows())
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS verify", run.output)

    def test_counts_applied_keys_per_dataset(self) -> None:
        run = self.verify(merged_rows())
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 0})
        self.assertEqual(self.counts(run, "pg/app/public.t"), {"applied": 1, "pending": 0, "unexpected": 0})

    def test_prints_no_key_or_hash(self) -> None:
        run = self.verify(merged_rows())
        printed = run.stdout + run.stderr
        for key in CASES:
            self.assertNotIn(key, printed)
        for value in ("x", "y", "z", "r1", "r1-pi"):
            self.assertNotIn(digest(value), printed)


class VerifyPending(VerifyCase):
    def test_candidate_equal_to_live_leaves_every_planned_key_pending(self) -> None:
        run = self.verify(side_rows(2))
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 0, "pending": 3, "unexpected": 0})

    def test_a_pi_delete_key_still_present_is_pending(self) -> None:
        rows = merged_rows()
        rows["k-delete"] = digest("x")
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 2, "pending": 1, "unexpected": 0})

    def test_a_pi_change_key_holding_a_third_value_is_pending(self) -> None:
        rows = merged_rows()
        rows["k-change"] = digest("neither")
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 2, "pending": 1, "unexpected": 0})

    def test_a_pi_added_key_missing_from_the_candidate_is_pending(self) -> None:
        rows = merged_rows()
        del rows["k-add"]
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 2, "pending": 1, "unexpected": 0})

    def test_pending_in_one_dataset_fails_even_when_the_other_is_clean(self) -> None:
        run = self.verify(merged_rows(), pg_rows=PG_H)
        self.assert_fails(run)
        self.assertEqual(self.counts(run, "pg/app/public.t"), {"applied": 0, "pending": 1, "unexpected": 0})
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 0})


class VerifyUnexpected(VerifyCase):
    def test_a_key_that_appears_in_the_candidate_is_unexpected(self) -> None:
        rows = merged_rows()
        rows["k-new"] = digest("fresh")
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 1})

    def test_an_unplanned_key_that_disappears_is_unexpected(self) -> None:
        rows = merged_rows()
        del rows["k-same"]
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 1})

    def test_an_unchanged_key_whose_hash_moves_is_unexpected(self) -> None:
        rows = merged_rows()
        rows["k-live"] = digest("x")
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 1})

    def test_a_collision_resolved_to_pi_is_unexpected(self) -> None:
        rows = merged_rows()
        rows["k-collide"] = digest("y")
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 1})

    def test_a_conflict_key_deleted_is_unexpected(self) -> None:
        rows = merged_rows()
        del rows["k-conflict"]
        run = self.verify(rows)
        self.assert_fails(run)
        self.assertEqual(self.counts(run), {"applied": 3, "pending": 0, "unexpected": 1})

    def test_collision_and_conflict_keys_left_at_live_are_not_unexpected(self) -> None:
        rows = merged_rows()
        self.assertEqual(rows["k-collide"], digest("z"))
        self.assertEqual(rows["k-conflict"], digest("z"))
        run = self.verify(rows)
        self.assertEqual(self.counts(run)["unexpected"], 0, run.output)


class VerifyMissingDataset(VerifyCase):
    def test_a_dataset_missing_from_the_candidate_fails(self) -> None:
        run = self.verify(None)
        self.assert_fails(run)

    def test_the_failure_names_the_missing_dataset(self) -> None:
        run = self.verify(None)
        self.assertEqual(run.status, 1, run.output)
        self.assertIn("ns", run.stderr, run.output)


class VerifyExtraDataset(VerifyCase):
    def test_a_dataset_in_the_candidate_but_not_in_the_ledger_fails(self) -> None:
        datasets = [files_dataset("ns", merged_rows()), Dataset("pg", "app", "public.t", PG_MERGED),
                    files_dataset("stray", {".": digest("root"), "x": digest("x")})]
        write_export(self.dir, "C", datasets)
        run = merge3("verify", str(self.dir), str(self.ledger), "--label", "C")
        self.assert_fails(run)

    def test_a_pg_table_in_the_candidate_but_not_in_the_ledger_fails(self) -> None:
        datasets = [files_dataset("ns", merged_rows()), Dataset("pg", "app", "public.t", PG_MERGED),
                    Dataset("pg", "app", "public.stray", {"[1]": digest("s")})]
        write_export(self.dir, "C", datasets)
        run = merge3("verify", str(self.dir), str(self.ledger), "--label", "C")
        self.assert_fails(run)


class VerifyDigestFormat(unittest.TestCase):
    """A files dataset whose candidate was hashed in another digest format than H cannot be verified."""

    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.dir = self.scratch.path("dir")
        for index, label in enumerate("BPH"):
            write_export(self.dir, label, [files_dataset("ns", side_rows(index), digest_format="v2")])
        ledger = merge3("ledger", str(self.dir))
        self.assertEqual(ledger.status, 0, ledger.output)
        self.ledger = self.dir / "ledger"

    def verify(self, digest_format: str) -> Run:
        write_export(self.dir, "C", [files_dataset("ns", merged_rows(), digest_format=digest_format)])
        return merge3("verify", str(self.dir), str(self.ledger), "--label", "C")

    def test_the_same_format_as_h_passes(self) -> None:
        run = self.verify("v2")
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS verify", run.output)

    def test_a_candidate_in_another_format_than_h_fails(self) -> None:
        run = self.verify("v2-noxattr")
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL verify", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)


class VerifyUnreadable(unittest.TestCase):
    """B and P read the key; H could not, so the ledger decides `unknown`. C unreadable too is not a pass."""

    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.dir = self.scratch.path("dir")
        sides = {"B": {"k-same": digest("x"), "k-blind": digest("v")},
                 "P": {"k-same": digest("x"), "k-blind": digest("v")},
                 "H": {"k-same": digest("x"), "k-blind": UNREADABLE}}
        for label, rows in sides.items():
            write_export(self.dir, label, [files_dataset("ns", rows)])
        ledger = merge3("ledger", str(self.dir))
        self.assertEqual(ledger.status, 0, ledger.output)
        self.ledger = self.dir / "ledger"

    def verify(self, blind: str) -> Run:
        write_export(self.dir, "C", [files_dataset("ns", {"k-same": digest("x"), "k-blind": blind})])
        return merge3("verify", str(self.dir), str(self.ledger), "--label", "C")

    def test_a_path_unreadable_in_both_h_and_c_is_unexpected(self) -> None:
        run = self.verify(UNREADABLE)
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL verify", run.output)
        table = parse_table(run.stdout)
        self.assertIsNotNone(table, run.output)
        assert table is not None
        self.assertEqual(table["files/-/ns"]["unexpected"], 1, run.output)


if __name__ == "__main__":
    unittest.main()
