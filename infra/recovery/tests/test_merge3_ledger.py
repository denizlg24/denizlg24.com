"""merge3 ledger and show over hand-written exports; no database involved."""
from __future__ import annotations

from itertools import product
import json
from pathlib import Path
import re
import unittest
from typing import Dict, List, Mapping, Optional

from merge3_harness import (DECISIONS, UNREADABLE, WRITTEN_DECISIONS, Dataset, Run, Scratch, digest,
                            files_dataset, merge3, parse_table, read_jsonl, read_summary,
                            reference_decision, write_export, write_raw_tsv)

Side = Optional[str]


def side_hash(value: Side) -> Optional[str]:
    if value is None:
        return None
    return UNREADABLE if value == UNREADABLE else digest(value)


def rows_for(cases: Mapping[str, tuple[Side, Side, Side]], index: int) -> Dict[str, str]:
    rows: Dict[str, str] = {}
    for key, sides in cases.items():
        hashed = side_hash(sides[index])
        if hashed is not None:
            rows[key] = hashed
    return rows


class LedgerCase(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.dir = self.scratch.path("dir")

    def export_cases(self, cases: Mapping[str, tuple[Side, Side, Side]], name: str = "ns") -> None:
        for index, label in enumerate("BPH"):
            write_export(self.dir, label, [files_dataset(name, rows_for(cases, index))])

    def ledger_ok(self, *extra: str) -> Run:
        run = merge3("ledger", str(self.dir), *extra)
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS ledger", run.output)
        return run

    def decisions(self, ledger: Path, kind: str = "files", db: str = "-", name: str = "ns") -> Dict[str, str]:
        return {str(entry["key"]): str(entry["decision"]) for entry in read_jsonl(ledger, kind, db, name)}

    def decide(self, base: Side, pi: Side, live: Side) -> str:
        """Ledger decision for one key, read back from a fresh ledger; absent from the JSONL means unchanged."""
        self.export_cases({"k": (base, pi, live)})
        self.ledger_ok()
        return self.decisions(self.dir / "ledger").get("k", "unchanged")


class LedgerDecisions(LedgerCase):
    def test_pi_equal_to_base_is_unchanged(self) -> None:
        self.assertEqual(self.decide("x", "x", "y"), "unchanged")

    def test_pi_equal_to_live_is_unchanged(self) -> None:
        self.assertEqual(self.decide("x", "y", "y"), "unchanged")

    def test_all_three_equal_is_unchanged(self) -> None:
        self.assertEqual(self.decide("x", "x", "x"), "unchanged")

    def test_key_only_live_added_is_unchanged(self) -> None:
        self.assertEqual(self.decide(None, None, "y"), "unchanged")

    def test_key_both_deleted_is_unchanged(self) -> None:
        self.assertEqual(self.decide("x", None, None), "unchanged")

    def test_pi_edit_with_live_untouched_is_pi_change(self) -> None:
        self.assertEqual(self.decide("x", "y", "x"), "pi-change")

    def test_key_only_pi_added_is_pi_change(self) -> None:
        self.assertEqual(self.decide(None, "y", None), "pi-change")

    def test_pi_delete_with_live_untouched_is_pi_delete(self) -> None:
        self.assertEqual(self.decide("x", None, "x"), "pi-delete")

    def test_key_added_differently_on_both_sides_is_collision(self) -> None:
        self.assertEqual(self.decide(None, "y", "z"), "collision")

    def test_key_added_identically_on_both_sides_is_unchanged(self) -> None:
        self.assertEqual(self.decide(None, "y", "y"), "unchanged")

    def test_three_different_values_is_conflict(self) -> None:
        self.assertEqual(self.decide("x", "y", "z"), "conflict")

    def test_pi_delete_against_live_edit_is_conflict(self) -> None:
        self.assertEqual(self.decide("x", None, "z"), "conflict")

    def test_pi_edit_against_live_delete_is_conflict(self) -> None:
        self.assertEqual(self.decide("x", "y", None), "conflict")

    def test_unreadable_pi_is_unknown(self) -> None:
        self.assertEqual(self.decide("x", UNREADABLE, "x"), "unknown")

    def test_unreadable_live_is_unknown(self) -> None:
        self.assertEqual(self.decide("x", "y", UNREADABLE), "unknown")

    def test_unreadable_base_is_unknown(self) -> None:
        self.assertEqual(self.decide(UNREADABLE, "y", "x"), "unknown")

    def test_unreadable_on_every_side_is_unknown(self) -> None:
        self.assertEqual(self.decide(UNREADABLE, UNREADABLE, UNREADABLE), "unknown")

    def test_every_combination_of_sides_matches_the_decision_table(self) -> None:
        values: tuple[Side, ...] = (None, "x", "y", "z", UNREADABLE)
        cases = {}
        for base, pi, live in product(values, repeat=3):
            if base is None and pi is None and live is None:
                continue
            cases["k-" + "-".join(v or "absent" for v in (base, pi, live))] = (base, pi, live)
        self.export_cases(cases)
        self.ledger_ok()
        written = self.decisions(self.dir / "ledger")
        mismatches = []
        for key, sides in cases.items():
            expected = reference_decision(*sides)
            actual = written.get(key, "unchanged")
            if actual != expected:
                mismatches.append(f"{key}: expected {expected}, got {actual}")
        self.assertEqual(mismatches, [], "\n".join(mismatches))
        summary = read_summary(self.dir / "ledger")["files/-/ns"]
        for decision in DECISIONS:
            with self.subTest(decision=decision):
                self.assertEqual(summary[decision],
                                 sum(1 for sides in cases.values() if reference_decision(*sides) == decision))
        self.assertEqual(summary["total_keys"], len(cases))


class LedgerOutput(LedgerCase):
    CASES = {
        "a-change": ("x", "y", "x"),
        "b-delete": ("x", None, "x"),
        "c-pi-add": (None, "y", None),
        "d-collide": (None, "y", "z"),
        "e-conflict": ("x", "y", "z"),
        "f-same": ("x", "x", "x"),
        "g-live": ("x", "x", "z"),
    }

    def test_writes_one_jsonl_object_per_non_unchanged_key(self) -> None:
        self.export_cases(self.CASES)
        self.ledger_ok()
        entries = read_jsonl(self.dir / "ledger", "files", "-", "ns")
        self.assertEqual(sorted(str(e["key"]) for e in entries),
                         ["a-change", "b-delete", "c-pi-add", "d-collide", "e-conflict"])
        for entry in entries:
            with self.subTest(key=entry["key"]):
                self.assertEqual(set(entry), {"key", "base", "pi", "live", "decision"})
                self.assertIn(entry["decision"], WRITTEN_DECISIONS)

    def test_each_side_carries_its_hash_and_null_when_absent(self) -> None:
        self.export_cases(self.CASES)
        self.ledger_ok()
        for entry in read_jsonl(self.dir / "ledger", "files", "-", "ns"):
            base, pi, live = self.CASES[str(entry["key"])]
            with self.subTest(key=entry["key"]):
                self.assertEqual(entry["base"], side_hash(base))
                self.assertEqual(entry["pi"], side_hash(pi))
                self.assertEqual(entry["live"], side_hash(live))

    def test_ledger_defaults_to_dir_slash_ledger(self) -> None:
        self.export_cases(self.CASES)
        self.ledger_ok()
        self.assertTrue((self.dir / "ledger" / "summary.tsv").is_file())
        self.assertTrue((self.dir / "ledger" / "files" / "-" / "ns.jsonl").is_file())

    def test_out_writes_the_ledger_where_asked(self) -> None:
        self.export_cases(self.CASES)
        elsewhere = self.scratch.path("elsewhere", "ledger")
        self.ledger_ok("--out", str(elsewhere))
        self.assertTrue((elsewhere / "summary.tsv").is_file())
        self.assertEqual(len(read_jsonl(elsewhere, "files", "-", "ns")), 5)
        self.assertFalse((self.dir / "ledger").exists())

    def test_summary_counts_every_decision_and_the_total(self) -> None:
        self.export_cases(self.CASES)
        self.ledger_ok()
        row = read_summary(self.dir / "ledger")["files/-/ns"]
        self.assertEqual(row, {"unchanged": 2, "pi-change": 2, "pi-delete": 1, "collision": 1,
                               "conflict": 1, "unknown": 0, "total_keys": 7})

    def test_summary_is_printed_as_a_table(self) -> None:
        self.export_cases(self.CASES)
        run = self.ledger_ok()
        printed = parse_table(run.stdout)
        self.assertIsNotNone(printed, run.output)
        assert printed is not None
        self.assertEqual(printed["files/-/ns"], read_summary(self.dir / "ledger")["files/-/ns"])

    def test_summary_has_one_row_per_dataset_across_kinds(self) -> None:
        pg = Dataset("pg", "app", "public.t", {"[1]": digest("r1")})
        mongo = Dataset("mongo", "app", "events", {'"id-1"': digest("m1")}, key_columns=("_id",))
        for label in "BPH":
            write_export(self.dir, label, [files_dataset("ns", {"a": digest("a")}), pg, mongo])
        self.ledger_ok()
        self.assertEqual(set(read_summary(self.dir / "ledger")),
                         {"files/-/ns", "pg/app/public.t", "mongo/app/events"})

    def test_pg_and_mongo_ledgers_live_under_kind_db_name(self) -> None:
        pg_rows = {"B": {"[1]": digest("r1")}, "P": {"[1]": digest("r1-pi")}, "H": {"[1]": digest("r1")}}
        mongo_rows = {"B": {"a": digest("m")}, "P": {}, "H": {"a": digest("m")}}
        for label in "BPH":
            write_export(self.dir, label, [Dataset("pg", "app", "public.t", pg_rows[label]),
                                           Dataset("mongo", "app", "events", mongo_rows[label],
                                                   key_columns=("_id",))])
        self.ledger_ok()
        self.assertEqual([e["decision"] for e in read_jsonl(self.dir / "ledger", "pg", "app", "public.t")],
                         ["pi-change"])
        self.assertEqual([e["decision"] for e in read_jsonl(self.dir / "ledger", "mongo", "app", "events")],
                         ["pi-delete"])

    def test_prints_no_key_or_hash(self) -> None:
        cases = {"walrus-key-one": ("x", "y", "x"), "walrus-key-two": ("x", None, "x")}
        self.export_cases(cases)
        run = self.ledger_ok()
        printed = run.stdout + run.stderr
        self.assertNotIn("walrus-key", printed)
        for value in ("x", "y"):
            self.assertNotIn(digest(value), printed)


class LedgerDatasetLevelUnknowns(LedgerCase):
    """Every key of a dataset is unknown when a label can't be compared at all."""

    B_ROWS = {"same": digest("s"), "edited": digest("e")}
    P_ROWS = {"same": digest("s"), "edited": digest("e-pi"), "added": digest("a")}
    H_ROWS = {"same": digest("s"), "edited": digest("e")}
    UNION = {"same", "edited", "added"}

    def assert_all_unknown(self) -> None:
        self.ledger_ok()
        ledger = self.dir / "ledger"
        decisions = self.decisions(ledger)
        self.assertEqual(decisions, {key: "unknown" for key in self.UNION})
        row = read_summary(ledger)["files/-/ns"]
        self.assertEqual(row["unknown"], len(self.UNION))
        self.assertEqual(row["total_keys"], len(self.UNION))
        for decision in DECISIONS:
            if decision != "unknown":
                self.assertEqual(row[decision], 0, decision)

    def test_dataset_missing_from_one_labels_export(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS)])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS)])
        write_export(self.dir, "H", [files_dataset("other", {"z": digest("z")})])
        self.assert_all_unknown()

    def test_dataset_only_one_label_has(self) -> None:
        write_export(self.dir, "B", [])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS)])
        write_export(self.dir, "H", [])
        self.assert_all_unknown()

    def test_dataset_flagged_nokey_in_one_label(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS)])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS)])
        write_export(self.dir, "H", [files_dataset("ns", None)])
        self.assert_all_unknown()

    def test_key_columns_differ_between_labels(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS)])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS)])
        write_export(self.dir, "H", [files_dataset("ns", self.H_ROWS, key_columns=("other",))])
        self.assert_all_unknown()

    def test_excluded_columns_differ_between_labels(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS)])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS, excluded_columns=("mtime",))])
        write_export(self.dir, "H", [files_dataset("ns", self.H_ROWS)])
        self.assert_all_unknown()

    def test_digest_format_differs_between_labels(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS, digest_format="v2")])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS, digest_format="v2-noxattr")])
        write_export(self.dir, "H", [files_dataset("ns", self.H_ROWS, digest_format="v2")])
        self.assert_all_unknown()

    def test_digest_format_differs_only_in_h(self) -> None:
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS, digest_format="v2-noxattr")])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS, digest_format="v2-noxattr")])
        write_export(self.dir, "H", [files_dataset("ns", self.H_ROWS, digest_format="v2")])
        self.assert_all_unknown()

    def test_the_same_digest_format_on_every_label_is_decided_normally(self) -> None:
        for label, rows in (("B", self.B_ROWS), ("P", self.P_ROWS), ("H", self.H_ROWS)):
            write_export(self.dir, label, [files_dataset("ns", rows, digest_format="v2")])
        self.ledger_ok()
        self.assertEqual(self.decisions(self.dir / "ledger"), {"edited": "pi-change", "added": "pi-change"})

    def test_a_digest_format_mismatch_leaves_other_datasets_decided(self) -> None:
        good = {"B": {"k": digest("1")}, "P": {"k": digest("2")}, "H": {"k": digest("1")}}
        formats = {"B": "v2", "P": "v2", "H": "v2-noxattr"}
        rows = {"B": self.B_ROWS, "P": self.P_ROWS, "H": self.H_ROWS}
        for label in "BPH":
            write_export(self.dir, label, [files_dataset("ns", rows[label], digest_format=formats[label]),
                                           files_dataset("good", good[label], digest_format="v2")])
        self.ledger_ok()
        self.assertEqual(self.decisions(self.dir / "ledger"), {key: "unknown" for key in self.UNION})
        self.assertEqual(self.decisions(self.dir / "ledger", name="good"), {"k": "pi-change"})

    def test_an_incomparable_dataset_leaves_other_datasets_decided(self) -> None:
        good = {"B": {"k": digest("1")}, "P": {"k": digest("2")}, "H": {"k": digest("1")}}
        write_export(self.dir, "B", [files_dataset("ns", self.B_ROWS), files_dataset("good", good["B"])])
        write_export(self.dir, "P", [files_dataset("ns", self.P_ROWS), files_dataset("good", good["P"])])
        write_export(self.dir, "H", [files_dataset("ns", None), files_dataset("good", good["H"])])
        self.ledger_ok()
        self.assertEqual(self.decisions(self.dir / "ledger", name="good"), {"k": "pi-change"})


class LedgerRejectsBadInput(LedgerCase):
    """A malformed, duplicated or out-of-order TSV stops the ledger, naming the file and the line."""

    def write_good(self, label: str) -> None:
        write_export(self.dir, label, [files_dataset("ns", {"a": digest("a"), "b": digest("b"),
                                                            "c": digest("c")})])

    def assert_rejected(self, text: str, line: int) -> None:
        self.write_good("B")
        write_raw_tsv(self.dir, "P", files_dataset("ns", {"a": "", "b": "", "c": ""}), text)
        self.write_good("H")
        run = merge3("ledger", str(self.dir))
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL ledger", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)
        self.assertIn("ns.tsv", run.stderr, run.output)
        self.assertRegex(run.stderr, rf"(?<!\d){line}(?!\d)", run.output)

    def test_line_without_a_tab_is_rejected(self) -> None:
        self.assert_rejected(f"a\t{digest('a')}\nb\t{digest('b')}\nc {digest('c')}\n", 3)

    def test_duplicate_key_is_rejected(self) -> None:
        self.assert_rejected(f"a\t{digest('a')}\nb\t{digest('b')}\nb\t{digest('b2')}\n", 3)

    def test_keys_out_of_byte_order_are_rejected(self) -> None:
        self.assert_rejected(f"a\t{digest('a')}\nc\t{digest('c')}\nb\t{digest('b')}\n", 3)

    def test_case_insensitive_order_is_not_byte_order(self) -> None:
        self.assert_rejected(f"_\t{digest('_')}\na\t{digest('a')}\nB\t{digest('B')}\n", 3)

    def test_byte_order_that_a_locale_would_reorder_is_accepted(self) -> None:
        rows = {key: digest(key) for key in ("B", "Z", "_x", "a", "a-b", "a.b", "a/b", "~", "é")}
        for label in "BPH":
            write_export(self.dir, label, [files_dataset("ns", rows)])
        self.ledger_ok()
        self.assertEqual(read_summary(self.dir / "ledger")["files/-/ns"]["total_keys"], len(rows))

    def test_failure_does_not_print_keys_or_hashes(self) -> None:
        text = f"duplicate-walrus\t{digest('one')}\nduplicate-walrus\t{digest('two')}\n"
        write_export(self.dir, "B", [files_dataset("ns", {})])
        write_raw_tsv(self.dir, "P", files_dataset("ns", {"x": "", "y": ""}), text)
        write_export(self.dir, "H", [files_dataset("ns", {})])
        run = merge3("ledger", str(self.dir))
        self.assertEqual(run.status, 1, run.output)
        printed = run.stdout + run.stderr
        self.assertNotIn("duplicate-walrus", printed)
        self.assertNotIn(digest("one"), printed)
        self.assertNotIn(digest("two"), printed)


class LedgerScale(LedgerCase):
    KEYS = 300_000

    def test_a_few_hundred_thousand_keys_complete_with_exact_counts(self) -> None:
        cases: Dict[str, tuple[Side, Side, Side]] = {}
        for i in range(self.KEYS):
            key = f"row/{i:07d}"
            if i % 97 == 0:
                cases[key] = ("v", "v-pi", "v")
            elif i % 89 == 0:
                cases[key] = ("v", None, "v")
            elif i % 83 == 0:
                cases[key] = ("v", "v-pi", "v-live")
            elif i % 79 == 0:
                cases[key] = (None, "v-pi", "v-live")
            else:
                cases[key] = ("v", "v", "v-live" if i % 2 else "v")
        hashes = {value: digest(value) for value in ("v", "v-pi", "v-live")}
        for index, label in enumerate("BPH"):
            rows = {key: hashes[sides[index]] for key, sides in cases.items() if sides[index] is not None}
            write_export(self.dir, label, [files_dataset("big", rows)])
        run = merge3("ledger", str(self.dir), timeout=300)
        self.assertEqual(run.status, 0, run.output)
        self.assertLess(run.elapsed, 120, f"ledger over {self.KEYS} keys took {run.elapsed:.1f}s")
        expected = {decision: 0 for decision in DECISIONS}
        for sides in cases.values():
            expected[reference_decision(*sides)] += 1
        row = read_summary(self.dir / "ledger")["files/-/big"]
        self.assertEqual({d: row[d] for d in DECISIONS}, expected)
        self.assertEqual(row["total_keys"], self.KEYS)
        self.assertEqual(len(read_jsonl(self.dir / "ledger", "files", "-", "big")),
                         self.KEYS - expected["unchanged"])


class Show(LedgerCase):
    CASES = {
        "k1": ("x", "y", "x"),
        "k2": ("x", "y2", "x"),
        "k3": (None, "y", None),
        "k4": ("x", None, "x"),
        "k5": ("x", "y", "z"),
        "k6": ("x", None, "z"),
        "k7": ("x", "x", "x"),
    }

    def setUp(self) -> None:
        super().setUp()
        other = {"B": {"[9]": digest("o")}, "P": {"[9]": digest("o-pi")}, "H": {"[9]": digest("o")}}
        for index, label in enumerate("BPH"):
            write_export(self.dir, label, [files_dataset("ns", rows_for(self.CASES, index)),
                                           Dataset("pg", "app", "public.other", other[label])])
        self.ledger_ok()
        self.ledger = self.dir / "ledger"
        self.written = read_jsonl(self.ledger, "files", "-", "ns")

    def show(self, *args: str) -> List[Dict[str, object]]:
        run = merge3("show", str(self.ledger), *args)
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT PASS show", run.output)
        return [json.loads(line) for line in run.stdout.splitlines() if line.lstrip().startswith("{")]

    @staticmethod
    def by_key(entries: List[Dict[str, object]]) -> List[Dict[str, object]]:
        return sorted(entries, key=lambda e: str(e["key"]))

    def test_prints_every_ledger_line_of_the_dataset(self) -> None:
        self.assertEqual(self.by_key(self.show("--dataset", "files/-/ns")), self.by_key(self.written))

    def test_prints_only_the_named_dataset(self) -> None:
        shown = self.show("--dataset", "pg/app/public.other")
        self.assertEqual([e["key"] for e in shown], ["[9]"])

    def test_filters_by_decision(self) -> None:
        shown = self.show("--dataset", "files/-/ns", "--decision", "conflict")
        self.assertEqual(sorted(str(e["key"]) for e in shown), ["k5", "k6"])

    def test_limit_caps_the_lines(self) -> None:
        shown = self.show("--dataset", "files/-/ns", "--limit", "2")
        self.assertEqual(len(shown), 2)
        for entry in shown:
            self.assertIn(entry, self.written)

    def test_limit_applies_after_the_decision_filter(self) -> None:
        shown = self.show("--dataset", "files/-/ns", "--decision", "pi-change", "--limit", "2")
        self.assertEqual(len(shown), 2)
        self.assertTrue(all(e["decision"] == "pi-change" for e in shown), shown)

    def test_limit_above_the_count_prints_everything(self) -> None:
        shown = self.show("--dataset", "files/-/ns", "--decision", "pi-delete", "--limit", "50")
        self.assertEqual([e["key"] for e in shown], ["k4"])

    def test_files_name_is_accepted_for_files_dash_name(self) -> None:
        self.assertEqual(self.by_key(self.show("--dataset", "files/ns")),
                         self.by_key(self.show("--dataset", "files/-/ns")))

    def test_shows_hashes_and_keys(self) -> None:
        shown = self.show("--dataset", "files/-/ns", "--decision", "pi-delete")
        self.assertEqual(shown, [{"key": "k4", "base": digest("x"), "pi": None, "live": digest("x"),
                                  "decision": "pi-delete"}])


if __name__ == "__main__":
    unittest.main()
