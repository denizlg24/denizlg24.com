"""route-probe, black box: sheets, stages, output, and every probe kind against local fixtures."""
from __future__ import annotations

import math
import os
from pathlib import Path
import re
import socket
import subprocess
import time
import unittest
from typing import Callable, Dict, List, Optional, Sequence

from route_probe_harness import (
    BLACKHOLE,
    HEADER,
    ROW_KEYS,
    TOP_KEYS,
    CaChain,
    Cert,
    Container,
    DnsServer,
    HttpServer,
    Listener,
    Row,
    Run,
    Scratch,
    ScriptedServer,
    SpoofingDnsServer,
    StallingDnsServer,
    TlsServer,
    Zone,
    ca_signed_localhost,
    datagram_from_reaches_loopback,
    docker_available,
    drip,
    env_without_ca_overrides,
    first_present,
    free_port,
    have_openssl,
    hold,
    mongo_reply,
    not_yet_valid,
    openssl_sets_validity_dates,
    other_local_ipv4,
    read_http_request,
    read_mongo_request,
    route_probe,
    row,
    same,
    self_signed,
    ssl_cert_file_is_honoured,
    start_container,
    txt_strings,
    wait_until,
)

STAGES = ("current", "new", "rollback")


class ProbeCase(unittest.TestCase):
    maxDiff = None

    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)

    def run_sheet(self, rows: Sequence[Row], stage: str = "current", *extra: str,
                  env: Optional[Dict[str, str]] = None) -> Run:
        sheet = self.scratch.sheet(rows)
        return route_probe(str(sheet), "--stage", stage, *extra, env=env)

    def run_json(self, rows: Sequence[Row], stage: str = "current", *extra: str,
                 env: Optional[Dict[str, str]] = None) -> Run:
        return self.run_sheet(rows, stage, "--json", *extra, env=env)

    def assert_row(self, run: Run, name: str, status: str, observed: Optional[str] = None) -> Dict[str, object]:
        entry = run.json_row(name)
        self.assertEqual(entry["status"], status, run.output)
        if observed is not None:
            self.assertEqual(entry["observed"], observed, run.output)
        return entry

    def assert_error_observed(self, run: Run, name: str) -> None:
        entry = self.assert_row(run, name, "FAIL")
        observed = entry["observed"]
        self.assertIsInstance(observed, str, run.output)
        assert isinstance(observed, str)
        self.assertTrue(observed.startswith("error: "), run.output)
        message = observed[len("error: "):]
        self.assertGreater(len(message.strip()), 0, run.output)
        self.assertLessEqual(len(message), 80, run.output)
        self.assertNotIn("\n", observed, run.output)
        self.assertNotIn("\r", observed, run.output)

    def assert_exit(self, run: Run, status: int) -> None:
        self.assertEqual(run.status, status, run.output)


def listener(case: unittest.TestCase) -> Listener:
    server = Listener()
    case.addCleanup(server.stop)
    return server


# =========================================================================== sheet validation

class SheetValidationTests(ProbeCase):
    """A malformed sheet exits 2 before probing anything, with `route-probe: PATH:LINE: message`."""

    def preamble(self, target: str) -> List[str]:
        return [
            "# a comment",
            "name\tkind\ttarget\texpect_current\texpect_new\texpect_rollback\tnote",
            "",
            "\t".join(("ok", "tcp", target, "open", "open", "open", "valid row")),
        ]

    def assert_sheet_error(self, bad_line: str, stage: str = "current") -> None:
        watched = listener(self)
        lines = self.preamble(f"127.0.0.1:{watched.port}") + [bad_line]
        sheet = self.scratch.raw_sheet(lines)
        run = route_probe(str(sheet), "--stage", stage)
        time.sleep(0.4)
        self.assert_exit(run, 2)
        pattern = re.compile(rf"^route-probe: {re.escape(str(sheet))}:5: \S", re.MULTILINE)
        self.assertRegex(run.stderr, pattern, run.output)
        self.assertNotRegex(run.stdout, re.compile(r"^RESULT", re.MULTILINE), run.output)
        self.assertEqual(watched.accepted, 0, f"a probe ran before the sheet error\n{run.output}")

    def test_six_columns_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\topen\topen\topen")

    def test_eight_columns_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\topen\topen\topen\tnote\textra")

    def test_unknown_kind_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tudp\t127.0.0.1:1\topen\topen\topen\tnote")

    def test_empty_name_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("   \ttcp\t127.0.0.1:1\topen\topen\topen\tnote")

    def test_name_with_whitespace_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("two words\ttcp\t127.0.0.1:1\topen\topen\topen\tnote")

    def test_duplicate_name_is_reported_on_the_second_occurrence(self) -> None:
        self.assert_sheet_error("ok\ttcp\t127.0.0.1:1\topen\topen\topen\tnote")

    def test_tcp_target_without_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1\topen\topen\topen\tnote")

    def test_tcp_target_with_non_numeric_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:http\topen\topen\topen\tnote")

    def test_tcp_target_with_out_of_range_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:70000\topen\topen\topen\tnote")

    def test_empty_target_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t \topen\topen\topen\tnote")

    def test_tls_target_with_non_numeric_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttls\texample.test:abc\texample.test\texample.test\texample.test\tnote")

    def test_pg_target_with_non_numeric_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tpg\t127.0.0.1:pg\tup\tup\tup\tnote")

    def test_redis_target_with_non_numeric_port_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tredis\t127.0.0.1:x\tup\tup\tup\tnote")

    def test_empty_value_for_the_selected_stage_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\t\topen\topen\tnote")

    def test_empty_value_for_another_stage_is_still_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\topen\topen\t\tnote", stage="current")

    def test_unparseable_tcp_expectation_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\tajar\topen\topen\tnote")

    def test_unparseable_tcp_expectation_on_an_unselected_stage_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\ttcp\t127.0.0.1:1\topen\tajar\topen\tnote", stage="current")

    def test_non_numeric_https_code_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\thttps\thttp://127.0.0.1:1/\tok\t200\t200\tnote")

    def test_https_substring_without_code_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\thttps\thttp://127.0.0.1:1/\t~healthy\t200\t200\tnote")

    def test_pg_expectation_other_than_up_or_down_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tpg\t127.0.0.1:1\topen\tup\tup\tnote")

    def test_redis_expectation_other_than_up_or_down_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tredis\t127.0.0.1:1\tup\tyes\tup\tnote")

    def test_mongo_expectation_other_than_up_or_down_is_a_sheet_error(self) -> None:
        self.assert_sheet_error("bad\tmongo\t127.0.0.1:1\tup\tup\tclosed\tnote")

    def test_sheet_error_with_json_prints_no_result(self) -> None:
        watched = listener(self)
        lines = self.preamble(f"127.0.0.1:{watched.port}") + ["bad\tudp\t127.0.0.1:1\topen\topen\topen\tnote"]
        sheet = self.scratch.raw_sheet(lines)
        run = route_probe(str(sheet), "--stage", "current", "--json")
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertIn(f"route-probe: {sheet}:5: ", run.stderr, run.output)
        self.assertNotIn('"result"', run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def test_line_number_counts_comments_and_blank_lines(self) -> None:
        sheet = self.scratch.raw_sheet(["", "# one", "", "# two", "", "", "x\tnope\th:1\topen\topen\topen\tn"])
        run = route_probe(str(sheet), "--stage", "new")
        self.assert_exit(run, 2)
        self.assertIn(f"route-probe: {sheet}:7: ", run.stderr, run.output)

    def test_invalid_utf8_in_the_sheet_is_exit_2(self) -> None:
        watched = listener(self)
        sheet = self.scratch.root / "latin1.tsv"
        sheet.write_bytes(f"ok\ttcp\t127.0.0.1:{watched.port}\topen\topen\topen\tcaf".encode() + b"\xe9\n")
        run = route_probe(str(sheet), "--stage", "current")
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertTrue(run.stderr.startswith("route-probe:"), run.output)
        self.assertNotIn("RESULT", run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def test_missing_sheet_file_is_exit_2(self) -> None:
        missing = self.scratch.root / "does-not-exist.tsv"
        run = route_probe(str(missing), "--stage", "current")
        self.assert_exit(run, 2)
        self.assertTrue(run.stderr.startswith("route-probe:"), run.output)
        self.assertNotIn("RESULT", run.stdout, run.output)


class SheetParsingTests(ProbeCase):
    """Valid sheets that look unusual: stripped fields, header, comments, CRLF, an empty note."""

    def test_fields_are_whitespace_stripped(self) -> None:
        open_port = listener(self).port
        sheet = self.scratch.raw_sheet([
            f"  spaced \t tcp \t 127.0.0.1:{open_port} \t open \t open \t open \t a note ",
        ])
        run = route_probe(str(sheet), "--stage", "current", "--json")
        self.assert_exit(run, 0)
        entry = self.assert_row(run, "spaced", "PASS", "open")
        self.assertEqual(entry["kind"], "tcp", run.output)
        self.assertEqual(entry["target"], f"127.0.0.1:{open_port}", run.output)
        self.assertEqual(entry["expected"], "open", run.output)
        self.assertEqual(entry["note"], "a note", run.output)

    def test_header_comments_and_blank_lines_are_not_rows(self) -> None:
        open_port = listener(self).port
        sheet = self.scratch.raw_sheet([
            "name\tkind\ttarget\texpect_current\texpect_new\texpect_rollback\tnote",
            "# just a comment",
            "",
            "#another\tcomment",
            f"only\ttcp\t127.0.0.1:{open_port}\topen\topen\topen\tn",
            "",
        ])
        run = route_probe(str(sheet), "--stage", "current", "--json")
        self.assert_exit(run, 0)
        rows = run.json_rows()
        self.assertEqual([r["name"] for r in rows], ["only"], run.output)
        self.assertEqual(rows[0]["line"], 5, run.output)

    def test_crlf_line_endings_are_accepted(self) -> None:
        open_port = listener(self).port
        sheet = self.scratch.raw_sheet([HEADER, f"crlf\ttcp\t127.0.0.1:{open_port}\topen\topen\topen\tnote"],
                                       newline="\r\n")
        run = route_probe(str(sheet), "--stage", "current", "--json")
        self.assert_exit(run, 0)
        entry = self.assert_row(run, "crlf", "PASS", "open")
        self.assertEqual(entry["note"], "note", run.output)

    def test_empty_note_column_is_valid(self) -> None:
        open_port = listener(self).port
        sheet = self.scratch.raw_sheet([f"quiet\ttcp\t127.0.0.1:{open_port}\topen\topen\topen\t"])
        run = route_probe(str(sheet), "--stage", "current", "--json")
        self.assert_exit(run, 0)
        entry = self.assert_row(run, "quiet", "PASS", "open")
        self.assertEqual(entry["note"], "", run.output)


# =========================================================================== usage

class UsageTests(ProbeCase):

    def sheet(self, watched: Listener) -> Path:
        return self.scratch.sheet([same("a", "tcp", f"127.0.0.1:{watched.port}", "open"),
                                   same("b", "tcp", f"127.0.0.1:{watched.port}", "open")])

    def test_missing_stage_is_a_usage_error(self) -> None:
        watched = listener(self)
        run = route_probe(str(self.sheet(watched)))
        self.assert_exit(run, 2)
        self.assertNotIn("RESULT", run.stdout, run.output)

    def test_unknown_stage_is_a_usage_error(self) -> None:
        watched = listener(self)
        run = route_probe(str(self.sheet(watched)), "--stage", "staging")
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertNotIn("RESULT", run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def test_only_with_an_unknown_name_is_exit_2(self) -> None:
        watched = listener(self)
        run = route_probe(str(self.sheet(watched)), "--stage", "current", "--only", "nope")
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertNotIn("RESULT", run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def test_only_with_one_unknown_name_among_known_ones_is_exit_2(self) -> None:
        watched = listener(self)
        run = route_probe(str(self.sheet(watched)), "--stage", "current", "--only", "a,nope")
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertNotIn("RESULT", run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def assert_usage_error(self, *extra: str) -> None:
        watched = listener(self)
        run = route_probe(str(self.sheet(watched)), "--stage", "current", *extra)
        time.sleep(0.4)
        self.assert_exit(run, 2)
        self.assertNotIn("RESULT", run.stdout, run.output)
        self.assertEqual(watched.accepted, 0, run.output)

    def test_only_naming_no_row_at_all_is_exit_2(self) -> None:
        self.assert_usage_error("--only", ",")

    def test_timeout_nan_is_exit_2(self) -> None:
        self.assert_usage_error("--timeout", "nan")

    def test_timeout_inf_is_exit_2(self) -> None:
        self.assert_usage_error("--timeout", "inf")


# =========================================================================== output

class OutputTests(ProbeCase):

    def setUp(self) -> None:
        super().setUp()
        self.open = listener(self)
        self.skipped_target = listener(self)
        self.closed = free_port()
        self.rows = [
            row("open-row", "tcp", f"127.0.0.1:{self.open.port}", "open", "open", "open", "first note"),
            row("closed-row", "tcp", f"127.0.0.1:{self.closed}", "closed", "closed", "closed", "second"),
            row("skip-row", "tcp", f"127.0.0.1:{self.skipped_target.port}", "-", "-", "-", "third"),
            row("wrong-row", "tcp", f"127.0.0.1:{self.closed}", "open", "open", "open", "fourth"),
        ]

    def test_text_mode_prints_one_line_per_row_in_sheet_order_then_result(self) -> None:
        run = self.run_sheet(self.rows)
        self.assert_exit(run, 1)
        lines = run.text_lines()
        self.assertEqual(len(lines), 5, run.output)
        self.assertEqual(run.text_rows(), [
            ["PASS", "open-row", "tcp", f"127.0.0.1:{self.open.port}", "open", "(open)"],
            ["PASS", "closed-row", "tcp", f"127.0.0.1:{self.closed}", "closed", "(closed)"],
            ["SKIP", "skip-row", "tcp", f"127.0.0.1:{self.skipped_target.port}", "-", "(-)"],
            ["FAIL", "wrong-row", "tcp", f"127.0.0.1:{self.closed}", "closed", "(open)"],
        ], run.output)
        self.assertEqual(lines[-1].strip(), "RESULT FAIL route-probe current (2 passed, 1 failed, 1 skipped)",
                         run.output)

    def test_skipped_rows_are_not_probed(self) -> None:
        run = self.run_sheet(self.rows)
        time.sleep(0.4)
        self.assertEqual(self.skipped_target.accepted, 0, run.output)

    def test_json_mode_prints_only_one_object_with_the_documented_keys(self) -> None:
        run = self.run_json(self.rows)
        self.assert_exit(run, 1)
        top = run.json()
        self.assertTrue(TOP_KEYS.issubset(top.keys()), run.output)
        self.assertEqual(top["tool"], "route-probe", run.output)
        self.assertEqual(top["stage"], "current", run.output)
        self.assertEqual(top["result"], "FAIL", run.output)
        self.assertEqual((top["passed"], top["failed"], top["skipped"]), (2, 1, 1), run.output)
        rows = run.json_rows()
        self.assertEqual([r["name"] for r in rows], ["open-row", "closed-row", "skip-row", "wrong-row"], run.output)
        for entry in rows:
            self.assertTrue(ROW_KEYS.issubset(entry.keys()), run.output)

    def test_json_rows_carry_line_number_note_kind_target_and_expectation(self) -> None:
        run = self.run_json(self.rows)
        rows = run.json_rows()
        self.assertEqual([r["line"] for r in rows], [2, 3, 4, 5], run.output)
        self.assertEqual([r["note"] for r in rows], ["first note", "second", "third", "fourth"], run.output)
        self.assertEqual([r["status"] for r in rows], ["PASS", "PASS", "SKIP", "FAIL"], run.output)
        self.assertEqual([r["expected"] for r in rows], ["open", "closed", "-", "open"], run.output)
        self.assertEqual([r["observed"] for r in rows[:2]] + [rows[3]["observed"]], ["open", "closed", "closed"],
                         run.output)
        self.assertTrue(all(r["kind"] == "tcp" for r in rows), run.output)
        self.assertEqual(rows[1]["target"], f"127.0.0.1:{self.closed}", run.output)

    def test_json_line_numbers_follow_the_file_including_gaps(self) -> None:
        sheet = self.scratch.raw_sheet([
            HEADER,
            "",
            "\t".join(self.rows[0]),
            "# between",
            "",
            "\t".join(self.rows[1]),
        ])
        run = route_probe(str(sheet), "--stage", "current", "--json")
        self.assert_exit(run, 0)
        self.assertEqual([(r["name"], r["line"]) for r in run.json_rows()], [("open-row", 3), ("closed-row", 6)],
                         run.output)

    def test_only_restricts_printed_and_counted_rows_keeping_sheet_order(self) -> None:
        run = self.run_sheet(self.rows, "current", "--only", "closed-row,open-row")
        self.assert_exit(run, 0)
        self.assertEqual([fields[1] for fields in run.text_rows()], ["open-row", "closed-row"], run.output)
        self.assertEqual(run.result(), ("PASS", "current", 2, 0, 0), run.output)

    def test_only_excludes_a_failing_row_from_result_and_exit_code(self) -> None:
        run = self.run_json(self.rows, "current", "--only", "open-row,skip-row")
        self.assert_exit(run, 0)
        top = run.json()
        self.assertEqual((top["result"], top["passed"], top["failed"], top["skipped"]), ("PASS", 1, 0, 1), run.output)
        self.assertEqual([r["name"] for r in run.json_rows()], ["open-row", "skip-row"], run.output)

    def test_exit_code_result_and_counts_agree_in_both_modes(self) -> None:
        flipping = [
            row("a", "tcp", f"127.0.0.1:{self.open.port}", "open", "closed", "-"),
            row("b", "tcp", f"127.0.0.1:{self.closed}", "closed", "-", "open"),
            row("c", "tcp", f"127.0.0.1:{self.open.port}", "-", "open", "open"),
        ]
        for stage in STAGES:
            with self.subTest(stage=stage):
                text = self.run_sheet(flipping, stage)
                result, printed_stage, passed, failed, skipped = text.result()
                statuses = [fields[0] for fields in text.text_rows()]
                self.assertEqual(printed_stage, stage, text.output)
                self.assertEqual((passed, failed, skipped),
                                 (statuses.count("PASS"), statuses.count("FAIL"), statuses.count("SKIP")), text.output)
                self.assertEqual(passed + failed + skipped, 3, text.output)
                self.assertEqual(result, "FAIL" if failed else "PASS", text.output)
                self.assert_exit(text, 1 if failed else 0)

                js = self.run_json(flipping, stage)
                top = js.json()
                self.assertEqual((top["passed"], top["failed"], top["skipped"]), (passed, failed, skipped), js.output)
                self.assertEqual(top["result"], result, js.output)
                self.assert_exit(js, text.status)


class StageSelectionTests(ProbeCase):

    def test_stage_picks_the_expectation_column(self) -> None:
        open_port = listener(self).port
        rows = [row("flip", "tcp", f"127.0.0.1:{open_port}", "open", "closed", "-")]

        current = self.run_sheet(rows, "current")
        self.assert_exit(current, 0)
        self.assertEqual(current.text_row("flip")[0], "PASS", current.output)
        self.assertEqual(current.result(), ("PASS", "current", 1, 0, 0), current.output)

        new = self.run_sheet(rows, "new")
        self.assert_exit(new, 1)
        self.assertEqual(new.text_row("flip"), ["FAIL", "flip", "tcp", f"127.0.0.1:{open_port}", "open", "(closed)"],
                         new.output)
        self.assertEqual(new.result(), ("FAIL", "new", 0, 1, 0), new.output)

        rollback = self.run_sheet(rows, "rollback")
        self.assert_exit(rollback, 0)
        self.assertEqual(rollback.text_row("flip")[0], "SKIP", rollback.output)
        self.assertEqual(rollback.result(), ("PASS", "rollback", 0, 0, 1), rollback.output)

    def test_json_reports_the_stage_and_its_expectation(self) -> None:
        open_port = listener(self).port
        rows = [row("flip", "tcp", f"127.0.0.1:{open_port}", "open", "closed", "-")]
        for stage, expected in (("current", "open"), ("new", "closed"), ("rollback", "-")):
            with self.subTest(stage=stage):
                run = self.run_json(rows, stage)
                self.assertEqual(run.json()["stage"], stage, run.output)
                self.assertEqual(run.json_row("flip")["expected"], expected, run.output)


# =========================================================================== tcp

class TcpTests(ProbeCase):

    def test_listening_port_observes_open(self) -> None:
        port = listener(self).port
        run = self.run_json([same("t", "tcp", f"127.0.0.1:{port}", "open")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "open")

    def test_refused_port_observes_closed(self) -> None:
        port = free_port()
        run = self.run_json([same("t", "tcp", f"127.0.0.1:{port}", "closed")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "closed")

    def test_expecting_open_on_a_refused_port_fails_with_observed_closed(self) -> None:
        port = free_port()
        run = self.run_json([same("t", "tcp", f"127.0.0.1:{port}", "open")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "closed")

    def test_expecting_closed_on_a_listening_port_fails_with_observed_open(self) -> None:
        port = listener(self).port
        run = self.run_json([same("t", "tcp", f"127.0.0.1:{port}", "closed")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "open")

    def test_unreachable_address_observes_closed_within_the_timeout(self) -> None:
        run = self.run_json([same("t", "tcp", f"{BLACKHOLE}:9", "closed")], "current", "--timeout", "1")
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "closed")
        self.assertLess(run.elapsed, 6, run.output)

    def test_hostname_targets_are_resolved(self) -> None:
        port = listener(self).port
        run = self.run_json([same("t", "tcp", f"localhost:{port}", "open")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "open")


# =========================================================================== https over plain http

class HttpTests(ProbeCase):

    @classmethod
    def setUpClass(cls) -> None:
        cls.http = HttpServer()
        cls.addClassCleanup(cls.http.stop)
        cls.base = f"http://127.0.0.1:{cls.http.port}"

    def test_status_code_match_passes(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/ok", "200")])
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200")

    def test_substring_found_in_body_passes(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/ok", "200~healthy")])
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200 body~found")

    def test_substring_with_spaces_found_in_body_passes(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/ok", "200~systems healthy")])
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200 body~found")

    def test_substring_missing_from_body_fails(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/ok", "200~degraded")])
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL", "200 body~missing")

    def test_wrong_code_fails_even_when_the_substring_is_present(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/missing", "200~healthy")])
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL")

    def test_wrong_code_fails_with_the_observed_code(self) -> None:
        run = self.run_json([same("h", "https", f"{self.base}/missing", "200")])
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL", "404")

    def test_non_2xx_codes_can_be_expected(self) -> None:
        run = self.run_json([same("nf", "https", f"{self.base}/missing", "404"),
                             same("boom", "https", f"{self.base}/boom", "500")])
        self.assert_exit(run, 0)
        self.assert_row(run, "nf", "PASS", "404")
        self.assert_row(run, "boom", "PASS", "500")

    def test_redirects_are_not_followed(self) -> None:
        run = self.run_json([same("moved", "https", f"{self.base}/redirect", "301"),
                             same("found", "https", f"{self.base}/found", "302")])
        self.assert_exit(run, 0)
        self.assert_row(run, "moved", "PASS", "301")
        self.assert_row(run, "found", "PASS", "302")

    def test_expecting_the_redirect_target_code_fails(self) -> None:
        run = self.run_json([same("moved", "https", f"{self.base}/redirect", "200")])
        self.assert_exit(run, 1)
        self.assert_row(run, "moved", "FAIL", "301")

    def test_text_mode_shows_code_and_body_marker(self) -> None:
        run = self.run_sheet([same("h", "https", f"{self.base}/ok", "200~healthy")])
        self.assertEqual(run.text_row("h"), ["PASS", "h", "https", f"{self.base}/ok", "200 body~found",
                                             "(200~healthy)"], run.output)

    def test_bare_host_is_probed_over_https(self) -> None:
        # The port speaks plain HTTP; with https:// prepended the TLS handshake cannot succeed.
        run = self.run_json([same("bare", "https", f"127.0.0.1:{self.http.port}", "200")], "current",
                            "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "bare")

    def test_refused_connection_is_a_fail_with_a_short_error(self) -> None:
        port = free_port()
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200")])
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "h")

    def test_silent_server_is_a_fail_with_a_short_error(self) -> None:
        port = listener(self).port
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200")], "current", "--timeout", "1")
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "h")
        self.assertLess(run.elapsed, 8, run.output)


def http_reply(body: bytes, content_length: int) -> Callable[[socket.socket], None]:
    """A 200 whose headers announce `content_length` bytes, followed by `body`, then the connection closes."""
    def script(conn: socket.socket) -> None:
        read_http_request(conn)
        conn.sendall(b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"
                     + f"Content-Length: {content_length}\r\nConnection: close\r\n\r\n".encode() + body)
    return script


class HttpBodyLengthTests(ProbeCase):
    """A body that ends before its Content-Length is a failed probe, not a short success."""

    BODY = b"all systems healthy\n"

    def serve(self, content_length: int) -> int:
        server = ScriptedServer(http_reply(self.BODY, content_length))
        self.addCleanup(server.stop)
        return server.port

    def test_complete_body_passes(self) -> None:
        port = self.serve(len(self.BODY))
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200~healthy")])
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200 body~found")

    def test_body_shorter_than_content_length_fails_even_when_the_substring_arrived(self) -> None:
        port = self.serve(len(self.BODY) + 80)
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200~healthy")], "current",
                            "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL")

    def test_body_shorter_than_content_length_fails_a_code_only_expectation(self) -> None:
        port = self.serve(len(self.BODY) + 80)
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200")], "current", "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL")

    def test_body_one_byte_short_fails(self) -> None:
        port = self.serve(len(self.BODY) + 1)
        run = self.run_json([same("h", "https", f"http://127.0.0.1:{port}/", "200~healthy")], "current",
                            "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL")


# =========================================================================== https over tls

@unittest.skipUnless(have_openssl(), "openssl not installed")
class HttpsTlsTests(ProbeCase):

    @classmethod
    def setUpClass(cls) -> None:
        cls.certs = Scratch()
        cls.addClassCleanup(cls.certs.cleanup)
        cls.chain: CaChain = ca_signed_localhost(cls.certs.root)
        cls.server = HttpServer(cls.chain.leaf.cert, cls.chain.leaf.key)
        cls.addClassCleanup(cls.server.stop)
        selfsigned = self_signed(cls.certs.root, "selfsigned", 30, ["localhost"], cn="localhost")
        cls.selfsigned_server = HttpServer(selfsigned.cert, selfsigned.key)
        cls.addClassCleanup(cls.selfsigned_server.stop)
        cls.trusted_env = env_without_ca_overrides()
        cls.trusted_env["SSL_CERT_FILE"] = str(cls.chain.ca)
        cls.ca_env_works = ssl_cert_file_is_honoured(cls.chain.ca, cls.server.port)

    def test_self_signed_certificate_fails_verification(self) -> None:
        run = self.run_json([same("h", "https", f"https://localhost:{self.selfsigned_server.port}/ok", "200")],
                            env=env_without_ca_overrides())
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "h")

    def test_certificate_from_an_untrusted_ca_fails_verification(self) -> None:
        run = self.run_json([same("h", "https", f"https://localhost:{self.server.port}/ok", "200")],
                            env=env_without_ca_overrides())
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "h")

    def test_trusted_certificate_passes(self) -> None:
        if not self.ca_env_works:
            self.skipTest("this python does not honour SSL_CERT_FILE; cannot build a trusted chain")
        run = self.run_json([same("h", "https", f"https://localhost:{self.server.port}/ok", "200~healthy")],
                            env=self.trusted_env)
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200 body~found")

    def test_bare_host_gets_https_prepended(self) -> None:
        if not self.ca_env_works:
            self.skipTest("this python does not honour SSL_CERT_FILE; cannot build a trusted chain")
        run = self.run_json([same("h", "https", f"localhost:{self.server.port}", "200~root ok")],
                            env=self.trusted_env)
        self.assert_exit(run, 0)
        self.assert_row(run, "h", "PASS", "200 body~found")

    def test_redirects_are_not_followed_over_https(self) -> None:
        if not self.ca_env_works:
            self.skipTest("this python does not honour SSL_CERT_FILE; cannot build a trusted chain")
        run = self.run_json([same("h", "https", f"https://localhost:{self.server.port}/redirect", "200")],
                            env=self.trusted_env)
        self.assert_exit(run, 1)
        self.assert_row(run, "h", "FAIL", "301")


# =========================================================================== tls

@unittest.skipUnless(have_openssl(), "openssl not installed")
class TlsTests(ProbeCase):

    @classmethod
    def setUpClass(cls) -> None:
        cls.certs = Scratch()
        cls.addClassCleanup(cls.certs.cleanup)
        specs = {
            "multi": (30, ["alpha.rp.test", "beta.rp.test"]),
            "wild": (30, ["*.wild.rp.test"]),
            "many": (30, ["a.many.test", "b.many.test", "c.many.test", "d.many.test", "e.many.test",
                          "f.many.test", "g.many.test"]),
            "nosan": (30, []),
            "fourteen": (14, ["short.rp.test"]),
            "fifteen": (15, ["enough.rp.test"]),
            "one": (1, ["tiny.rp.test"]),
            "dotted": (30, ["dotted.rp.test."]),
        }
        cls.cert: Dict[str, Cert] = {}
        cls.port: Dict[str, int] = {}
        for stem, (days, sans) in specs.items():
            cert = self_signed(cls.certs.root, stem, days, sans, cn=f"{stem}.rp.test")
            server = TlsServer(cert.cert, cert.key)
            cls.addClassCleanup(server.stop)
            cls.cert[stem] = cert
            cls.port[stem] = server.port

    def tls_row(self, name: str, stem: str, expect: str) -> Row:
        return same(name, "tls", f"127.0.0.1:{self.port[stem]}", expect)

    def run_tls(self, rows: Sequence[Row]) -> Run:
        return self.run_json(rows)

    def assert_days_and_sans(self, run: Run, name: str, stem: str, san_text: str) -> None:
        # Read after the run: if a day boundary passed mid-run the tool may have seen one more day.
        days_now = self.cert[stem].days_left_now()
        allowed = {f"days={d} san={san_text}" for d in (days_now, days_now + 1)}
        self.assertIn(run.json_row(name)["observed"], allowed, run.output)

    def test_name_among_the_sans_passes_and_observed_lists_days_and_sans(self) -> None:
        run = self.run_tls([self.tls_row("t", "multi", "beta.rp.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")
        self.assert_days_and_sans(run, "t", "multi", "alpha.rp.test,beta.rp.test")

    def test_days_are_whole_days_rounded_down(self) -> None:
        # Minted for 30 days a moment ago: 29 days and change remain.
        run = self.run_tls([self.tls_row("t", "multi", "alpha.rp.test")])
        observed = run.json_row("t")["observed"]
        self.assertIsInstance(observed, str, run.output)
        assert isinstance(observed, str)
        self.assertTrue(observed.startswith("days=29 "), run.output)

    def test_name_not_among_the_sans_fails(self) -> None:
        run = self.run_tls([self.tls_row("t", "multi", "gamma.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")
        self.assert_days_and_sans(run, "t", "multi", "alpha.rp.test,beta.rp.test")

    def test_self_signed_chain_is_not_a_failure(self) -> None:
        run = self.run_tls([self.tls_row("t", "multi", "alpha.rp.test")])
        self.assert_exit(run, 0)

    def test_wildcard_san_matches_one_label(self) -> None:
        run = self.run_tls([self.tls_row("t", "wild", "api.wild.rp.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_wildcard_san_does_not_match_two_labels(self) -> None:
        run = self.run_tls([self.tls_row("t", "wild", "a.b.wild.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")

    def test_wildcard_san_does_not_match_the_bare_parent(self) -> None:
        run = self.run_tls([self.tls_row("t", "wild", "wild.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")

    def test_expectation_with_a_trailing_dot_matches_a_san_without_one(self) -> None:
        run = self.run_tls([self.tls_row("t", "multi", "beta.rp.test.")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_expectation_without_a_trailing_dot_matches_a_san_with_one(self) -> None:
        run = self.run_tls([self.tls_row("t", "dotted", "dotted.rp.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_trailing_dot_on_both_sides_matches(self) -> None:
        run = self.run_tls([self.tls_row("t", "dotted", "dotted.rp.test.")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_a_trailing_dot_does_not_make_another_name_match(self) -> None:
        run = self.run_tls([self.tls_row("t", "multi", "gamma.rp.test.")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")

    def test_at_most_five_sans_are_listed_then_a_count_of_the_rest(self) -> None:
        run = self.run_tls([self.tls_row("t", "many", "a.many.test")])
        observed = run.json_row("t")["observed"]
        self.assertIsInstance(observed, str, run.output)
        assert isinstance(observed, str)
        self.assertRegex(observed, r"^days=29 san=", run.output)
        for listed in ("a.many.test", "b.many.test", "c.many.test", "d.many.test", "e.many.test"):
            self.assertIn(listed, observed, run.output)
        for hidden in ("f.many.test", "g.many.test"):
            self.assertNotIn(hidden, observed, run.output)
        self.assertIn("+2", observed, run.output)

    def test_a_san_beyond_the_listed_five_still_matches(self) -> None:
        run = self.run_tls([self.tls_row("t", "many", "g.many.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_certificate_without_sans_observes_san_none_and_fails(self) -> None:
        run = self.run_tls([self.tls_row("t", "nosan", "nosan.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")
        self.assert_days_and_sans(run, "t", "nosan", "none")

    def test_less_than_fourteen_days_left_fails(self) -> None:
        run = self.run_tls([self.tls_row("t", "fourteen", "short.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")
        self.assert_days_and_sans(run, "t", "fourteen", "short.rp.test")

    def test_fourteen_whole_days_left_passes(self) -> None:
        run = self.run_tls([self.tls_row("t", "fifteen", "enough.rp.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")
        self.assert_days_and_sans(run, "t", "fifteen", "enough.rp.test")

    def test_one_day_left_fails(self) -> None:
        run = self.run_tls([self.tls_row("t", "one", "tiny.rp.test")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")
        self.assert_days_and_sans(run, "t", "one", "tiny.rp.test")

    def test_refused_port_is_a_fail_with_a_short_error(self) -> None:
        run = self.run_json([same("t", "tls", f"127.0.0.1:{free_port()}", "example.test")])
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "t")

    def test_plain_tcp_server_is_a_fail_with_a_short_error(self) -> None:
        http = HttpServer()
        self.addCleanup(http.stop)
        run = self.run_json([same("t", "tls", f"127.0.0.1:{http.port}", "example.test")], "current",
                            "--timeout", "2")
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "t")

    def test_target_without_port_uses_443(self) -> None:
        cert = self.cert["multi"]
        try:
            server = TlsServer(cert.cert, cert.key, bind=("0.0.0.0", 443))
        except OSError as error:
            self.skipTest(f"cannot bind port 443 here: {error}")
        self.addCleanup(server.stop)
        run = self.run_json([same("t", "tls", "127.0.0.1", "beta.rp.test")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_chain_from_an_untrusted_ca_is_accepted(self) -> None:
        certs = Scratch()
        self.addCleanup(certs.cleanup)
        chain = ca_signed_localhost(certs.root)
        server = HttpServer(chain.leaf.cert, chain.leaf.key)
        self.addCleanup(server.stop)
        run = self.run_json([same("t", "tls", f"127.0.0.1:{server.port}", "localhost")],
                            env=env_without_ca_overrides())
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")


@unittest.skipUnless(openssl_sets_validity_dates(), "openssl cannot set a future notBefore (needs 3.4+)")
class TlsNotYetValidTests(ProbeCase):
    """A certificate whose notBefore is still ahead fails, whatever its SANs and remaining days."""

    def test_future_not_before_fails_and_shows_not_yet_valid(self) -> None:
        certs = Scratch()
        self.addCleanup(certs.cleanup)
        cert = not_yet_valid(certs.root, "future", starts_in_days=2, lasts_days=90, sans=["future.rp.test"])
        server = TlsServer(cert.cert, cert.key)
        self.addCleanup(server.stop)
        run = self.run_json([same("t", "tls", f"127.0.0.1:{server.port}", "future.rp.test")])
        self.assert_exit(run, 1)
        entry = self.assert_row(run, "t", "FAIL")
        observed = entry["observed"]
        self.assertIsInstance(observed, str, run.output)
        assert isinstance(observed, str)
        self.assertIn("not-yet-valid", observed, run.output)

    def test_text_mode_shows_not_yet_valid(self) -> None:
        certs = Scratch()
        self.addCleanup(certs.cleanup)
        cert = not_yet_valid(certs.root, "future", starts_in_days=1, lasts_days=90, sans=["future.rp.test"])
        server = TlsServer(cert.cert, cert.key)
        self.addCleanup(server.stop)
        run = self.run_sheet([same("t", "tls", f"127.0.0.1:{server.port}", "future.rp.test")])
        self.assert_exit(run, 1)
        fields = run.text_row("t")
        self.assertEqual(fields[0], "FAIL", run.output)
        self.assertIn("not-yet-valid", fields[4], run.output)


# =========================================================================== pg / redis / mongo, no server

class DatabaseDownTests(ProbeCase):
    """Nothing speaking the protocol answers: always `down`, never an error string."""

    KINDS = ("pg", "redis", "mongo")

    def test_refused_port_is_down(self) -> None:
        port = free_port()
        rows = [same(kind, kind, f"127.0.0.1:{port}", "down") for kind in self.KINDS]
        run = self.run_json(rows)
        self.assert_exit(run, 0)
        for kind in self.KINDS:
            self.assert_row(run, kind, "PASS", "down")

    def test_expecting_up_on_a_refused_port_fails_with_observed_down(self) -> None:
        port = free_port()
        rows = [same(kind, kind, f"127.0.0.1:{port}", "up") for kind in self.KINDS]
        run = self.run_json(rows)
        self.assert_exit(run, 1)
        for kind in self.KINDS:
            self.assert_row(run, kind, "FAIL", "down")

    def test_http_server_is_not_a_database(self) -> None:
        http = HttpServer()
        self.addCleanup(http.stop)
        rows = [same(kind, kind, f"127.0.0.1:{http.port}", "up") for kind in self.KINDS]
        run = self.run_json(rows, "current", "--timeout", "2")
        self.assert_exit(run, 1)
        for kind in self.KINDS:
            self.assert_row(run, kind, "FAIL", "down")

    def test_silent_server_is_down(self) -> None:
        port = listener(self).port
        rows = [same(kind, kind, f"127.0.0.1:{port}", "down") for kind in self.KINDS]
        run = self.run_json(rows, "current", "--timeout", "1")
        self.assert_exit(run, 0)
        for kind in self.KINDS:
            self.assert_row(run, kind, "PASS", "down")

    def test_text_mode_shows_down_not_an_error(self) -> None:
        port = free_port()
        run = self.run_sheet([same("p", "pg", f"127.0.0.1:{port}", "up")])
        self.assertEqual(run.text_row("p"), ["FAIL", "p", "pg", f"127.0.0.1:{port}", "down", "(up)"], run.output)


def mongo_server(cut: Callable[[bytes], bytes]) -> Callable[[socket.socket], None]:
    """Answers every request with `cut` applied to a well-formed hello reply."""
    def script(conn: socket.socket) -> None:
        while True:
            request = read_mongo_request(conn)
            reply = cut(mongo_reply(request))
            conn.sendall(reply)
            if len(reply) < len(mongo_reply(request)):
                return
    return script


def resp_command(data: bytes) -> Optional[List[bytes]]:
    """The first complete command in `data` (RESP array or inline), or None if more bytes are needed."""
    if not data.startswith(b"*"):
        if b"\r\n" not in data:
            return None
        return data.split(b"\r\n", 1)[0].split()
    head, sep, rest = data.partition(b"\r\n")
    if not sep:
        return None
    parts: List[bytes] = []
    for _ in range(int(head[1:])):
        size_line, sep, rest = rest.partition(b"\r\n")
        if not sep:
            return None
        size = int(size_line[1:])
        if len(rest) < size + 2:
            return None
        parts.append(rest[:size])
        rest = rest[size + 2:]
    return parts


def resp_length(data: bytes) -> int:
    """Byte length of the first command in `data`, which resp_command already found complete."""
    if not data.startswith(b"*"):
        return data.index(b"\r\n") + 2
    head, _, rest = data.partition(b"\r\n")
    used = len(head) + 2
    for _ in range(int(head[1:])):
        size_line, _, rest = rest.partition(b"\r\n")
        size = int(size_line[1:])
        used += len(size_line) + 2 + size + 2
        rest = rest[size + 2:]
    return used


def redis_server(piece_size: int) -> Callable[[socket.socket], None]:
    """Answers PING with +PONG and anything else with -NOAUTH, `piece_size` bytes per write, 50 ms apart."""
    def script(conn: socket.socket) -> None:
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        buffered = b""
        while True:
            command = resp_command(buffered)
            if command is None:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                buffered += chunk
                continue
            buffered = buffered[resp_length(buffered):]
            name = command[0].upper() if command else b""
            reply = b"+PONG\r\n" if name == b"PING" else b"-NOAUTH Authentication required.\r\n"
            for start in range(0, len(reply), piece_size):
                conn.sendall(reply[start:start + piece_size])
                time.sleep(0.05)
    return script


class WireReplyTests(ProbeCase):
    """Hand-built mongo and redis replies: complete, truncated, or delivered in pieces."""

    def serve(self, script: Callable[[socket.socket], None]) -> str:
        server = ScriptedServer(script)
        self.addCleanup(server.stop)
        return f"127.0.0.1:{server.port}"

    def test_complete_mongo_hello_reply_is_up(self) -> None:
        target = self.serve(mongo_server(lambda reply: reply))
        run = self.run_json([same("m", "mongo", target, "up")], "current", "--timeout", "3")
        self.assert_exit(run, 0)
        self.assert_row(run, "m", "PASS", "up")

    def test_mongo_reply_cut_in_half_is_down(self) -> None:
        target = self.serve(mongo_server(lambda reply: reply[:len(reply) // 2]))
        run = self.run_json([same("m", "mongo", target, "up")], "current", "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "m", "FAIL", "down")

    def test_mongo_reply_missing_its_last_byte_is_down(self) -> None:
        target = self.serve(mongo_server(lambda reply: reply[:-1]))
        run = self.run_json([same("m", "mongo", target, "up")], "current", "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "m", "FAIL", "down")

    def test_mongo_reply_cut_inside_the_header_is_down(self) -> None:
        target = self.serve(mongo_server(lambda reply: reply[:10]))
        run = self.run_json([same("m", "mongo", target, "up")], "current", "--timeout", "3")
        self.assert_exit(run, 1)
        self.assert_row(run, "m", "FAIL", "down")

    def test_redis_reply_in_one_piece_is_up(self) -> None:
        target = self.serve(redis_server(piece_size=1 << 16))
        run = self.run_json([same("r", "redis", target, "up")], "current", "--timeout", "3")
        self.assert_exit(run, 0)
        self.assert_row(run, "r", "PASS", "up")

    def test_redis_reply_arriving_a_byte_at_a_time_is_read_in_full(self) -> None:
        target = self.serve(redis_server(piece_size=1))
        run = self.run_json([same("r", "redis", target, "up")], "current", "--timeout", "5")
        self.assert_exit(run, 0)
        self.assert_row(run, "r", "PASS", "up")

    def test_redis_reply_arriving_three_bytes_at_a_time_is_read_in_full(self) -> None:
        target = self.serve(redis_server(piece_size=3))
        run = self.run_json([same("r", "redis", target, "up")], "current", "--timeout", "5")
        self.assert_exit(run, 0)
        self.assert_row(run, "r", "PASS", "up")


# =========================================================================== pg / redis / mongo, docker

PG_IMAGES = ("postgres:16-alpine",)
REDIS_IMAGES = ("redis:7-alpine",)
MONGO_IMAGES = ("mongo:8.2.11",)


@unittest.skipUnless(docker_available(), "docker unavailable")
class DatabaseUpTests(ProbeCase):

    @classmethod
    def setUpClass(cls) -> None:
        pg_image = first_present(PG_IMAGES)
        redis_image = first_present(REDIS_IMAGES)
        mongo_image = first_present(MONGO_IMAGES)
        if pg_image is None or redis_image is None or mongo_image is None:
            raise unittest.SkipTest("postgres/redis/mongo images not present locally (not pulling)")
        prefix = f"route-probe-test-{os.getpid()}"
        cls.containers: Dict[str, Container] = {}
        specs = {
            "pg": (pg_image, 5432, {"POSTGRES_PASSWORD": "route-probe"}, ()),
            "redis": (redis_image, 6379, {}, ()),
            "redis-pw": (redis_image, 6379, {}, ("redis-server", "--requirepass", "s3cret")),
            "mongo": (mongo_image, 27017, {}, ()),
        }
        for key, (image, port, env, command) in specs.items():
            container = start_container(f"{prefix}-{key}", image, port, env, command)
            cls.addClassCleanup(container.remove)
            cls.containers[key] = container
        wait_until(cls.containers["pg"], ["pg_isready", "-h", "127.0.0.1", "-U", "postgres"], "accepting")
        wait_until(cls.containers["redis"], ["redis-cli", "ping"], "PONG")
        wait_until(cls.containers["redis-pw"], ["redis-cli", "-a", "s3cret", "--no-auth-warning", "ping"], "PONG")
        wait_until(cls.containers["mongo"], ["mongosh", "--quiet", "--eval", "db.runCommand({ping:1}).ok"], "1")

    def target(self, key: str) -> str:
        return f"127.0.0.1:{self.containers[key].port}"

    def test_postgres_is_up(self) -> None:
        run = self.run_json([same("p", "pg", self.target("pg"), "up")])
        self.assert_exit(run, 0)
        self.assert_row(run, "p", "PASS", "up")

    def test_expecting_down_on_a_live_postgres_fails(self) -> None:
        run = self.run_json([same("p", "pg", self.target("pg"), "down")])
        self.assert_exit(run, 1)
        self.assert_row(run, "p", "FAIL", "up")

    def test_redis_is_up(self) -> None:
        run = self.run_json([same("r", "redis", self.target("redis"), "up")])
        self.assert_exit(run, 0)
        self.assert_row(run, "r", "PASS", "up")

    def test_redis_with_a_password_is_up(self) -> None:
        run = self.run_json([same("r", "redis", self.target("redis-pw"), "up")])
        self.assert_exit(run, 0)
        self.assert_row(run, "r", "PASS", "up")

    def test_mongo_is_up(self) -> None:
        run = self.run_json([same("m", "mongo", self.target("mongo"), "up")])
        self.assert_exit(run, 0)
        self.assert_row(run, "m", "PASS", "up")

    def test_a_different_database_on_the_port_is_down(self) -> None:
        pairs = [("pg", "redis"), ("pg", "mongo"), ("redis", "pg"), ("redis", "mongo"),
                 ("mongo", "pg"), ("mongo", "redis")]
        rows = [same(f"{kind}-on-{other}", kind, self.target(other), "down") for kind, other in pairs]
        run = self.run_json(rows, "current", "--timeout", "3")
        for kind, other in pairs:
            with self.subTest(kind=kind, listening=other):
                self.assert_row(run, f"{kind}-on-{other}", "PASS", "down")
        self.assert_exit(run, 0)

    def test_all_three_up_in_one_run(self) -> None:
        run = self.run_sheet([same("p", "pg", self.target("pg"), "up"),
                              same("r", "redis", self.target("redis-pw"), "up"),
                              same("m", "mongo", self.target("mongo"), "up")])
        self.assert_exit(run, 0)
        self.assertEqual(run.result(), ("PASS", "current", 3, 0, 0), run.output)


# =========================================================================== dns / txt

ZONE: Zone = {
    "two.rp.test": [("A", "10.0.0.1"), ("A", "10.0.0.2")],
    "dual.rp.test": [("A", "10.0.0.3"), ("AAAA", "2001:db8::3")],
    "v6.rp.test": [("AAAA", "2001:db8::6")],
    "alias.rp.test": [("CNAME", "host.rp.test")],
    "host.rp.test": [("A", "10.0.0.5")],
    "textonly.rp.test": [("TXT", "hello")],
    "_active-site.rp.test": [("TXT", "v=spf1 -all"), ("TXT", "home")],
    "split.rp.test": [("TXT", txt_strings("part-one", "part-two"))],
    "dkim.rp.test": [("TXT", txt_strings("v=DKIM1;k=rsa;", "p=MIGfMA0GCSqGSIb3")), ("TXT", "other")],
    "newline.rp.test": [("TXT", "line1\nline2")],
}


class DnsCase(ProbeCase):
    dns: DnsServer

    @classmethod
    def setUpClass(cls) -> None:
        try:
            cls.dns = DnsServer(ZONE)
        except OSError as error:
            raise unittest.SkipTest(f"cannot bind port 53 locally: {error}")
        cls.addClassCleanup(cls.dns.stop)

    def resolve(self, rows: Sequence[Row], stage: str = "current", json: bool = True) -> Run:
        extra = ("--resolver", "127.0.0.1", "--timeout", "3")
        return self.run_json(rows, stage, *extra) if json else self.run_sheet(rows, stage, *extra)


class DnsTests(DnsCase):

    def dns_case(self, name: str, expect: str, status: str, observed: Optional[str] = None) -> None:
        run = self.resolve([same("d", "dns", name, expect)])
        self.assert_row(run, "d", status, observed)
        self.assert_exit(run, 0 if status == "PASS" else 1)

    def test_exact_ipv4_set_passes_and_observed_is_sorted(self) -> None:
        self.dns_case("two.rp.test", "10.0.0.1,10.0.0.2", "PASS", "10.0.0.1,10.0.0.2")

    def test_expected_order_does_not_matter(self) -> None:
        self.dns_case("two.rp.test", "10.0.0.2,10.0.0.1", "PASS")

    def test_missing_one_observed_ip_fails(self) -> None:
        self.dns_case("two.rp.test", "10.0.0.1", "FAIL", "10.0.0.1,10.0.0.2")

    def test_expecting_an_extra_ip_fails(self) -> None:
        self.dns_case("two.rp.test", "10.0.0.1,10.0.0.2,10.0.0.3", "FAIL")

    def test_family_not_named_is_not_compared(self) -> None:
        self.dns_case("dual.rp.test", "10.0.0.3", "PASS", "10.0.0.3,2001:db8::3")

    def test_ipv6_only_expectation_ignores_ipv4(self) -> None:
        self.dns_case("dual.rp.test", "2001:db8::3", "PASS")

    def test_both_families_must_match_when_both_named(self) -> None:
        self.dns_case("dual.rp.test", "10.0.0.3,2001:db8::4", "FAIL")
        self.dns_case("dual.rp.test", "2001:db8::3,10.0.0.3", "PASS")

    def test_named_family_with_no_observed_addresses_fails(self) -> None:
        self.dns_case("v6.rp.test", "10.0.0.6", "FAIL")

    def test_expected_cname_among_observed_passes(self) -> None:
        self.dns_case("alias.rp.test", "host.rp.test", "PASS")

    def test_cname_and_its_address_together_pass(self) -> None:
        self.dns_case("alias.rp.test", "host.rp.test,10.0.0.5", "PASS")

    def test_address_behind_a_cname_is_compared(self) -> None:
        self.dns_case("alias.rp.test", "10.0.0.5", "PASS")

    def test_wrong_cname_fails(self) -> None:
        self.dns_case("alias.rp.test", "elsewhere.rp.test", "FAIL")

    def test_cname_observed_lists_name_and_address(self) -> None:
        run = self.resolve([same("d", "dns", "alias.rp.test", "host.rp.test")])
        observed = run.json_row("d")["observed"]
        self.assertIsInstance(observed, str, run.output)
        assert isinstance(observed, str)
        items = observed.split(",")
        self.assertEqual({item.rstrip(".") for item in items}, {"host.rp.test", "10.0.0.5"}, run.output)
        self.assertEqual(items, sorted(items), run.output)

    def test_nxdomain_satisfies_none(self) -> None:
        self.dns_case("missing.rp.test", "none", "PASS", "none")

    def test_name_with_no_address_records_satisfies_none(self) -> None:
        self.dns_case("textonly.rp.test", "none", "PASS", "none")

    def test_none_fails_when_there_are_answers(self) -> None:
        self.dns_case("two.rp.test", "none", "FAIL", "10.0.0.1,10.0.0.2")

    def test_nxdomain_fails_an_address_expectation(self) -> None:
        self.dns_case("missing.rp.test", "10.0.0.1", "FAIL", "none")

    def test_text_row_for_dns(self) -> None:
        run = self.resolve([same("d", "dns", "two.rp.test", "10.0.0.2,10.0.0.1")], json=False)
        self.assertEqual(run.text_row("d"), ["PASS", "d", "dns", "two.rp.test", "10.0.0.1,10.0.0.2",
                                             "(10.0.0.2,10.0.0.1)"], run.output)


class TxtTests(DnsCase):

    def test_value_among_the_records_passes_and_observed_is_sorted_and_piped(self) -> None:
        run = self.resolve([same("t", "txt", "_active-site.rp.test", "home")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "home|v=spf1 -all")

    def test_value_with_spaces_passes(self) -> None:
        run = self.resolve([same("t", "txt", "_active-site.rp.test", "v=spf1 -all")])
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS")

    def test_value_not_among_the_records_fails(self) -> None:
        run = self.resolve([same("t", "txt", "_active-site.rp.test", "forge")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "home|v=spf1 -all")

    def test_a_prefix_of_a_record_is_not_a_match(self) -> None:
        run = self.resolve([same("t", "txt", "_active-site.rp.test", "hom")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL")

    def test_nxdomain_observes_none_and_fails(self) -> None:
        run = self.resolve([same("t", "txt", "missing.rp.test", "home")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "none")

    def test_name_without_txt_records_observes_none(self) -> None:
        run = self.resolve([same("t", "txt", "two.rp.test", "home")])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "none")

    def test_active_site_flip_across_stages(self) -> None:
        rows = [row("active-site", "txt", "_active-site.rp.test", "home", "forge", "home")]
        expectations = {"current": ("PASS", 0), "new": ("FAIL", 1), "rollback": ("PASS", 0)}
        for stage, (status, code) in expectations.items():
            with self.subTest(stage=stage):
                run = self.resolve(rows, stage, json=False)
                self.assertEqual(run.text_row("active-site")[0], status, run.output)
                self.assert_exit(run, code)


class TxtStringsTests(DnsCase):
    """One TXT record of several character-strings: each string, or all of them concatenated, matches."""

    def txt_case(self, name: str, expect: str, status: str) -> None:
        run = self.resolve([same("t", "txt", name, expect)])
        self.assert_row(run, "t", status)
        self.assert_exit(run, 0 if status == "PASS" else 1)

    def test_the_first_string_alone_matches(self) -> None:
        self.txt_case("split.rp.test", "part-one", "PASS")

    def test_the_second_string_alone_matches(self) -> None:
        self.txt_case("split.rp.test", "part-two", "PASS")

    def test_the_concatenation_of_the_strings_matches(self) -> None:
        self.txt_case("split.rp.test", "part-onepart-two", "PASS")

    def test_the_strings_joined_with_a_space_do_not_match(self) -> None:
        self.txt_case("split.rp.test", "part-one part-two", "FAIL")

    def test_the_strings_concatenated_out_of_order_do_not_match(self) -> None:
        self.txt_case("split.rp.test", "part-twopart-one", "FAIL")

    def test_a_long_record_split_into_strings_matches_whole(self) -> None:
        self.txt_case("dkim.rp.test", "v=DKIM1;k=rsa;p=MIGfMA0GCSqGSIb3", "PASS")

    def test_strings_of_different_records_are_not_concatenated(self) -> None:
        self.txt_case("dkim.rp.test", "p=MIGfMA0GCSqGSIb3other", "FAIL")


class ObservedEscapingTests(DnsCase):
    """An observed value holding a newline stays on one text line; JSON keeps the real character."""

    ROW = same("t", "txt", "newline.rp.test", "something-else")

    def test_text_mode_renders_an_embedded_newline_as_backslash_x0a(self) -> None:
        run = self.resolve([self.ROW], json=False)
        self.assert_exit(run, 1)
        self.assertEqual(len(run.text_lines()), 2, run.output)
        self.assertEqual(run.text_row("t"), ["FAIL", "t", "txt", "newline.rp.test", "line1\\x0aline2",
                                             "(something-else)"], run.output)

    def test_json_mode_keeps_the_newline(self) -> None:
        run = self.resolve([self.ROW])
        self.assert_exit(run, 1)
        self.assert_row(run, "t", "FAIL", "line1\nline2")


class DnsReplySourceTests(ProbeCase):
    """A UDP reply that does not come from the resolver's address is not taken as the answer."""

    server: SpoofingDnsServer
    REAL: Zone = {"spoof.rp.test": [("A", "10.0.0.1")], "_site.rp.test": [("TXT", "home")]}
    FORGED: Zone = {"spoof.rp.test": [("A", "10.6.6.6")], "_site.rp.test": [("TXT", "forged")]}

    @classmethod
    def setUpClass(cls) -> None:
        source = other_local_ipv4()
        if source is None:
            raise unittest.SkipTest("no non-loopback IPv4 address to send a forged reply from")
        if not datagram_from_reaches_loopback(source):
            raise unittest.SkipTest(f"datagrams from {source} do not reach 127.0.0.1 here")
        try:
            cls.server = SpoofingDnsServer(cls.REAL, cls.FORGED, source)
        except OSError as error:
            raise unittest.SkipTest(f"cannot bind port 53 locally: {error}")
        cls.addClassCleanup(cls.server.stop)

    def resolve(self, rows: Sequence[Row]) -> Run:
        return self.run_json(rows, "current", "--resolver", "127.0.0.1", "--timeout", "3")

    def test_dns_answer_comes_from_the_resolver_not_the_forged_reply(self) -> None:
        sent = self.server.spoofed
        run = self.resolve([same("d", "dns", "spoof.rp.test", "10.0.0.1")])
        self.assertGreater(self.server.spoofed, sent, "no forged reply was sent")
        self.assert_exit(run, 0)
        self.assert_row(run, "d", "PASS", "10.0.0.1")

    def test_txt_answer_comes_from_the_resolver_not_the_forged_reply(self) -> None:
        sent = self.server.spoofed
        run = self.resolve([same("t", "txt", "_site.rp.test", "home")])
        self.assertGreater(self.server.spoofed, sent, "no forged reply was sent")
        self.assert_exit(run, 0)
        self.assert_row(run, "t", "PASS", "home")


class ResolverFailureTests(ProbeCase):
    """A resolver that never answers is a probe error, not an empty answer."""

    def test_dns_none_is_not_satisfied_by_an_unreachable_resolver(self) -> None:
        run = self.run_json([same("d", "dns", "missing.rp.test", "none")], "current",
                            "--resolver", BLACKHOLE, "--timeout", "1")
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "d")

    def test_txt_against_an_unreachable_resolver_is_an_error(self) -> None:
        run = self.run_json([same("t", "txt", "_active-site.rp.test", "home")], "current",
                            "--resolver", BLACKHOLE, "--timeout", "1")
        self.assert_exit(run, 1)
        self.assert_error_observed(run, "t")


# =========================================================================== concurrency

class ConcurrencyTests(ProbeCase):

    def test_many_hanging_probes_finish_in_about_one_timeout(self) -> None:
        silent = listener(self).port
        timeout = 2
        rows = [
            same("h1", "https", f"http://127.0.0.1:{silent}/", "200"),
            same("h2", "https", f"http://127.0.0.1:{silent}/other", "200"),
            same("t1", "tls", f"127.0.0.1:{silent}", "example.test"),
            same("t2", "tls", f"127.0.0.1:{silent}", "other.test"),
            same("p", "pg", f"127.0.0.1:{silent}", "down"),
            same("r", "redis", f"127.0.0.1:{silent}", "down"),
            same("m", "mongo", f"127.0.0.1:{silent}", "down"),
            same("c", "tcp", f"{BLACKHOLE}:9", "closed"),
        ]
        run = self.run_json(rows, "current", "--timeout", str(timeout))
        self.assertLess(run.elapsed, 4 * timeout,
                        f"8 probes of up to {timeout}s each took {run.elapsed:.1f}s\n{run.output}")
        for name in ("h1", "h2", "t1", "t2"):
            self.assert_error_observed(run, name)
        for name in ("p", "r", "m"):
            self.assert_row(run, name, "PASS", "down")
        self.assert_row(run, "c", "PASS", "closed")
        self.assertEqual([r["name"] for r in run.json_rows()], [r[0] for r in rows], run.output)

    def test_output_stays_in_sheet_order_when_the_first_row_is_slowest(self) -> None:
        silent = listener(self).port
        open_port = listener(self).port
        closed = free_port()
        rows = [
            same("slow", "https", f"http://127.0.0.1:{silent}/", "200"),
            same("fast-open", "tcp", f"127.0.0.1:{open_port}", "open"),
            same("fast-closed", "tcp", f"127.0.0.1:{closed}", "closed"),
        ]
        run = self.run_sheet(rows, "current", "--timeout", "2")
        self.assertEqual([fields[1] for fields in run.text_rows()], ["slow", "fast-open", "fast-closed"], run.output)
        self.assertEqual(run.result(), ("FAIL", "current", 2, 1, 0), run.output)
        self.assert_exit(run, 1)


# =========================================================================== one deadline per probe

DEADLINE = 1
# Each read in a dripping fixture arrives this soon, well inside DEADLINE, so only a budget that spans
# every stage of a probe (not one that restarts per read or per stage) can stop it in time.
DRIP = 0.4
# "Roughly T + 1 s": the deadline itself plus process start-up and scheduling.
DEADLINE_SLACK = 1.0
# A probe still running this long after its deadline has no overall deadline at all.
RUNAWAY = 20
TIMED_OUT = re.compile(r"(?i)\btimed?[ -]?out\b")

def redis_drip(delay: float) -> Callable[[socket.socket], None]:
    """Answers PING with +PONG and anything else with -NOAUTH, one byte per `delay` seconds."""
    def script(conn: socket.socket) -> None:
        buffered = b""
        while True:
            command = resp_command(buffered)
            if command is None:
                chunk = conn.recv(4096)
                if not chunk:
                    return
                buffered += chunk
                continue
            buffered = buffered[resp_length(buffered):]
            name = command[0].upper() if command else b""
            drip(conn, b"+PONG\r\n" if name == b"PING" else b"-NOAUTH Authentication required.\r\n", delay)
    return script


def mongo_drip(delay: float) -> Callable[[socket.socket], None]:
    """Answers every request with a well-formed hello reply, one byte per `delay` seconds."""
    def script(conn: socket.socket) -> None:
        while True:
            drip(conn, mongo_reply(read_mongo_request(conn)), delay)
    return script


DB_DRIPS: Dict[str, Callable[[float], Callable[[socket.socket], None]]] = {
    "redis": redis_drip, "mongo": mongo_drip,
}

HTTP_HEAD = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n"


def http_header_drip(delay: float) -> Callable[[socket.socket], None]:
    """A status line and an endless run of header lines, one byte per `delay` seconds; no blank line in time."""
    def script(conn: socket.socket) -> None:
        read_http_request(conn)
        drip(conn, HTTP_HEAD + b"".join(f"X-Pad-{i}: x\r\n".encode() for i in range(90)), delay)
        hold(conn)
    return script


def http_body_drip(delay: float) -> Callable[[socket.socket], None]:
    """Headers and the first body line at once, then the rest of a 4 KiB body one byte per `delay` seconds."""
    def script(conn: socket.socket) -> None:
        read_http_request(conn)
        first = b"all systems healthy\n"
        conn.sendall(HTTP_HEAD + b"Content-Length: 4096\r\nConnection: close\r\n\r\n" + first)
        drip(conn, b"a" * (4096 - len(first)), delay)
    return script


def http_chunked_drip(delay: float) -> Callable[[socket.socket], None]:
    """A chunked 200 whose one-byte chunks keep coming every `delay` seconds and never reach the last chunk."""
    def script(conn: socket.socket) -> None:
        read_http_request(conn)
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        conn.sendall(HTTP_HEAD + b"Transfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                     + b"14\r\nall systems healthy\n\r\n")
        started = time.monotonic()
        while time.monotonic() - started < 60:
            time.sleep(delay)
            conn.sendall(b"1\r\na\r\n")
    return script


def tls_server_hello_drip(delay: float) -> Callable[[socket.socket], None]:
    """Reads the ClientHello, then sends a handshake record header and body one byte per `delay` seconds."""
    def script(conn: socket.socket) -> None:
        conn.recv(4096)
        drip(conn, b"\x16\x03\x03\x00\x7a\x02\x00\x00\x76\x03\x03" + b"\x00" * 118, delay)
        hold(conn)
    return script


class DeadlineCase(ProbeCase):
    """Every probe has one deadline of --timeout seconds covering all of its stages."""

    def serve(self, script: Callable[[socket.socket], None]) -> int:
        server = ScriptedServer(script)
        self.addCleanup(server.stop)
        return server.port

    def run_deadline(self, rows: Sequence[Row], *extra: str, timeout: float = DEADLINE) -> Run:
        sheet = self.scratch.sheet(rows)
        args = (str(sheet), "--stage", "current", "--json", "--timeout", str(timeout), *extra)
        try:
            return route_probe(*args, timeout=RUNAWAY)
        except subprocess.TimeoutExpired:
            self.fail(f"route-probe with --timeout {timeout} was still running after {RUNAWAY}s: "
                      f"no overall deadline\nargs: {' '.join(args)}")

    def assert_within_deadline(self, run: Run, timeout: float = DEADLINE) -> None:
        self.assertLess(run.elapsed, timeout + DEADLINE_SLACK,
                        f"--timeout {timeout} run took {run.elapsed:.2f}s\n{run.output}")

    def assert_timed_out(self, run: Run, name: str) -> None:
        self.assert_error_observed(run, name)
        self.assertRegex(str(run.json_row(name)["observed"]), TIMED_OUT, run.output)


class DnsDeadlineTests(DeadlineCase):
    """dns and txt rows against a local resolver on port 53 that stalls."""

    def resolver(self, mode: str) -> StallingDnsServer:
        try:
            server = StallingDnsServer(mode, DRIP)
        except OSError as error:
            raise unittest.SkipTest(f"cannot bind port 53 locally: {error}")
        self.addCleanup(server.stop)
        return server

    def assert_resolver_timeout(self, mode: str, row_: Row) -> StallingDnsServer:
        server = self.resolver(mode)
        run = self.run_deadline([row_], "--resolver", "127.0.0.1")
        self.assert_exit(run, 1)
        self.assert_timed_out(run, row_[0])
        self.assert_within_deadline(run)
        return server

    def test_dns_row_against_a_resolver_that_never_answers_times_out(self) -> None:
        self.assert_resolver_timeout("silent", same("d", "dns", "missing.rp.test", "none"))

    def test_txt_row_against_a_resolver_that_never_answers_times_out(self) -> None:
        self.assert_resolver_timeout("silent", same("t", "txt", "_active-site.rp.test", "home"))

    def test_dns_row_whose_tcp_fallback_is_never_answered_times_out(self) -> None:
        server = self.assert_resolver_timeout("truncate-hold", same("d", "dns", "missing.rp.test", "none"))
        self.assertGreaterEqual(server.tcp_connections, 1, "the probe never retried over TCP after TC")

    def test_txt_row_whose_tcp_fallback_is_never_answered_times_out(self) -> None:
        server = self.assert_resolver_timeout("truncate-hold", same("t", "txt", "_active-site.rp.test", "home"))
        self.assertGreaterEqual(server.tcp_connections, 1, "the probe never retried over TCP after TC")

    def test_dns_row_whose_tcp_fallback_trickles_times_out(self) -> None:
        server = self.assert_resolver_timeout("truncate-trickle", same("d", "dns", "missing.rp.test", "none"))
        self.assertGreaterEqual(server.tcp_connections, 1, "the probe never retried over TCP after TC")

    def test_txt_row_whose_tcp_fallback_trickles_times_out(self) -> None:
        server = self.assert_resolver_timeout("truncate-trickle", same("t", "txt", "_active-site.rp.test", "home"))
        self.assertGreaterEqual(server.tcp_connections, 1, "the probe never retried over TCP after TC")


class DatabaseDeadlineTests(DeadlineCase):
    """A database that accepts and stalls is `down` within the deadline, never an error."""

    def assert_down(self, kind: str, target: str, expect: str) -> None:
        run = self.run_deadline([same("db", kind, target, expect)])
        if expect == "down":
            self.assert_exit(run, 0)
            self.assert_row(run, "db", "PASS", "down")
        else:
            self.assert_exit(run, 1)
            self.assert_row(run, "db", "FAIL", "down")
        self.assert_within_deadline(run)

    def silent(self) -> str:
        return f"127.0.0.1:{listener(self).port}"

    def dripping(self, kind: str) -> str:
        return f"127.0.0.1:{self.serve(DB_DRIPS[kind](DRIP))}"

    def test_silent_postgres_is_down_within_the_deadline(self) -> None:
        self.assert_down("pg", self.silent(), "down")

    def test_silent_redis_is_down_within_the_deadline(self) -> None:
        self.assert_down("redis", self.silent(), "down")

    def test_silent_mongo_is_down_within_the_deadline(self) -> None:
        self.assert_down("mongo", self.silent(), "down")

    def test_silent_postgres_fails_an_up_expectation_within_the_deadline(self) -> None:
        self.assert_down("pg", self.silent(), "up")

    def test_silent_redis_fails_an_up_expectation_within_the_deadline(self) -> None:
        self.assert_down("redis", self.silent(), "up")

    def test_silent_mongo_fails_an_up_expectation_within_the_deadline(self) -> None:
        self.assert_down("mongo", self.silent(), "up")

    def test_redis_dripping_its_reply_is_down(self) -> None:
        self.assert_down("redis", self.dripping("redis"), "down")

    def test_mongo_dripping_its_hello_reply_is_down(self) -> None:
        self.assert_down("mongo", self.dripping("mongo"), "down")

    def test_redis_dripping_its_reply_fails_an_up_expectation(self) -> None:
        self.assert_down("redis", self.dripping("redis"), "up")

    def test_mongo_dripping_its_hello_reply_fails_an_up_expectation(self) -> None:
        self.assert_down("mongo", self.dripping("mongo"), "up")

    def test_tls_wrapped_redis_whose_handshake_stalls_is_down(self) -> None:
        self.assert_down("redis", f"tls://{self.silent()}", "down")

    def test_tls_wrapped_mongo_whose_handshake_stalls_is_down(self) -> None:
        self.assert_down("mongo", f"tls://{self.silent()}", "down")


class TlsDeadlineTests(DeadlineCase):

    def test_handshake_that_never_starts_times_out(self) -> None:
        run = self.run_deadline([same("t", "tls", f"127.0.0.1:{listener(self).port}", "example.test")])
        self.assert_exit(run, 1)
        self.assert_timed_out(run, "t")
        self.assert_within_deadline(run)

    def test_server_hello_dripping_past_the_deadline_times_out(self) -> None:
        port = self.serve(tls_server_hello_drip(DRIP))
        run = self.run_deadline([same("t", "tls", f"127.0.0.1:{port}", "example.test")])
        self.assert_exit(run, 1)
        self.assert_timed_out(run, "t")
        self.assert_within_deadline(run)


class HttpDeadlineTests(DeadlineCase):

    def assert_http_timeout(self, target: str, expect: str = "200") -> None:
        run = self.run_deadline([same("h", "https", target, expect)])
        self.assert_exit(run, 1)
        self.assert_timed_out(run, "h")
        self.assert_within_deadline(run)

    def test_http_headers_that_never_arrive_time_out(self) -> None:
        self.assert_http_timeout(f"http://127.0.0.1:{listener(self).port}/")

    def test_https_handshake_that_never_completes_times_out(self) -> None:
        self.assert_http_timeout(f"https://127.0.0.1:{listener(self).port}/")

    def test_bare_host_whose_handshake_never_completes_times_out(self) -> None:
        self.assert_http_timeout(f"127.0.0.1:{listener(self).port}")

    def test_headers_dripping_past_the_deadline_time_out(self) -> None:
        self.assert_http_timeout(f"http://127.0.0.1:{self.serve(http_header_drip(DRIP))}/")

    def test_body_dripping_past_the_deadline_times_out_even_after_the_substring_arrived(self) -> None:
        self.assert_http_timeout(f"http://127.0.0.1:{self.serve(http_body_drip(0.1))}/", "200~healthy")

    def test_body_dripping_past_the_deadline_fails_a_code_only_expectation(self) -> None:
        self.assert_http_timeout(f"http://127.0.0.1:{self.serve(http_body_drip(0.1))}/", "200")

    def test_chunked_body_that_keeps_coming_times_out(self) -> None:
        self.assert_http_timeout(f"http://127.0.0.1:{self.serve(http_chunked_drip(0.1))}/", "200~healthy")


class DeadlineConcurrencyTests(DeadlineCase):

    def test_forty_rows_with_thirty_four_hanging_finish_in_ceil_n_over_16_rounds(self) -> None:
        silent = listener(self).port
        header_drip = self.serve(http_header_drip(DRIP))
        http = HttpServer()
        self.addCleanup(http.stop)
        open_port = listener(self).port
        refused = free_port()

        hanging_fail: List[Row] = (
            [same(f"h{i}", "https", f"http://127.0.0.1:{silent}/{i}", "200") for i in range(8)]
            + [same(f"hd{i}", "https", f"http://127.0.0.1:{header_drip}/{i}", "200") for i in range(6)]
            + [same(f"t{i}", "tls", f"127.0.0.1:{silent}", "example.test") for i in range(6)]
        )
        hanging_down: List[Row] = [same(f"{kind}{i}", kind, f"127.0.0.1:{silent}", "down")
                                   for kind in ("pg", "redis", "mongo") for i in range(4)]
        blackholed: List[Row] = [same(f"c{i}", "tcp", f"{BLACKHOLE}:{9 + i}", "closed") for i in range(2)]
        quick: Dict[str, Row] = {
            "q-open": same("q-open", "tcp", f"127.0.0.1:{open_port}", "open"),
            "q-refused": same("q-refused", "tcp", f"127.0.0.1:{refused}", "open"),
            "q-ok": same("q-ok", "https", f"http://127.0.0.1:{http.port}/ok", "200~healthy"),
            "q-missing": same("q-missing", "https", f"http://127.0.0.1:{http.port}/missing", "200"),
            "q-closed": same("q-closed", "tcp", f"127.0.0.1:{refused}", "closed"),
            "q-moved": same("q-moved", "https", f"http://127.0.0.1:{http.port}/redirect", "301"),
        }
        slow = hanging_fail + hanging_down + blackholed
        rows: List[Row] = []
        quick_rows = list(quick.values())
        for index, entry in enumerate(slow):
            rows.append(entry)
            if index % 6 == 5 and quick_rows:
                rows.append(quick_rows.pop(0))
        rows += quick_rows
        self.assertEqual(len(rows), 40)

        run = self.run_deadline(rows)
        bound = math.ceil(len(rows) / 16) * (DEADLINE + 0.5)
        self.assertLess(run.elapsed, bound,
                        f"{len(rows)} rows with --timeout {DEADLINE} took {run.elapsed:.2f}s (bound {bound}s)\n"
                        f"{run.output}")
        self.assert_exit(run, 1)
        for entry in hanging_fail:
            self.assert_timed_out(run, entry[0])
        for entry in hanging_down:
            self.assert_row(run, entry[0], "PASS", "down")
        for entry in blackholed:
            self.assert_row(run, entry[0], "PASS", "closed")
        self.assert_row(run, "q-open", "PASS", "open")
        self.assert_row(run, "q-refused", "FAIL", "closed")
        self.assert_row(run, "q-ok", "PASS", "200 body~found")
        self.assert_row(run, "q-missing", "FAIL", "404")
        self.assert_row(run, "q-closed", "PASS", "closed")
        self.assert_row(run, "q-moved", "PASS", "301")
        self.assertEqual([r["name"] for r in run.json_rows()], [r[0] for r in rows], run.output)

    def test_one_timed_out_row_makes_the_run_exit_1_while_the_others_pass(self) -> None:
        silent = listener(self).port
        open_port = listener(self).port
        run = self.run_deadline([
            same("ok", "tcp", f"127.0.0.1:{open_port}", "open"),
            same("hang", "tls", f"127.0.0.1:{silent}", "example.test"),
        ])
        self.assert_exit(run, 1)
        self.assert_row(run, "ok", "PASS", "open")
        self.assert_timed_out(run, "hang")
        top = run.json()
        self.assertEqual((top["result"], top["passed"], top["failed"]), ("FAIL", 1, 1), run.output)


# =========================================================================== composite

@unittest.skipUnless(have_openssl(), "openssl not installed")
class CompositeTests(ProbeCase):
    """A sheet shaped like route-sheet.example.tsv, against local stand-ins."""

    def test_realistic_sheet_across_all_three_stages(self) -> None:
        certs = Scratch()
        self.addCleanup(certs.cleanup)
        cert = self_signed(certs.root, "forge", 90, ["forge.rp.test", "*.forge.rp.test"])
        tls = TlsServer(cert.cert, cert.key)
        self.addCleanup(tls.stop)
        http = HttpServer()
        self.addCleanup(http.stop)
        smb = listener(self).port
        gone = free_port()
        rows = [
            same("api", "https", f"http://127.0.0.1:{http.port}/ok", "200~healthy", "tunnel hostname"),
            row("api-dns", "dns", "api.rp.test", "-", "-", "-", "filled in per stage from the private sheet"),
            row("pg", "pg", f"127.0.0.1:{gone}", "down", "down", "up", "direct Postgres"),
            row("smb", "tcp", f"127.0.0.1:{smb}", "open", "open", "closed", "SMB"),
            row("forge", "https", f"http://127.0.0.1:{http.port}/redirect", "301", "200", "301", "Forge app"),
            row("forge-cert", "tls", f"127.0.0.1:{tls.port}", "forge.rp.test", "app.forge.rp.test", "-",
                "certificate SAN and expiry"),
        ]
        expected = {
            "current": ({"api": "PASS", "api-dns": "SKIP", "pg": "PASS", "smb": "PASS", "forge": "PASS",
                         "forge-cert": "PASS"}, (5, 0, 1)),
            "new": ({"api": "PASS", "api-dns": "SKIP", "pg": "PASS", "smb": "PASS", "forge": "FAIL",
                     "forge-cert": "PASS"}, (4, 1, 1)),
            "rollback": ({"api": "PASS", "api-dns": "SKIP", "pg": "FAIL", "smb": "FAIL", "forge": "PASS",
                          "forge-cert": "SKIP"}, (2, 2, 2)),
        }
        for stage, (statuses, counts) in expected.items():
            with self.subTest(stage=stage):
                run = self.run_json(rows, stage)
                self.assertEqual({str(r["name"]): r["status"] for r in run.json_rows()}, statuses, run.output)
                top = run.json()
                self.assertEqual((top["passed"], top["failed"], top["skipped"]), counts, run.output)
                self.assertEqual(top["result"], "FAIL" if counts[1] else "PASS", run.output)
                self.assertEqual(top["stage"], stage, run.output)
                self.assertEqual(run.json_row("smb")["note"], "SMB", run.output)
                self.assertEqual(run.json_row("forge-cert")["line"], 7, run.output)
                self.assert_exit(run, 1 if counts[1] else 0)


if __name__ == "__main__":
    unittest.main()
