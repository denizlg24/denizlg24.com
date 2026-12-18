"""infra/flatten commands, run with no engine reachable.

Covers what needs no database engine: dry-run is the default, finishes promptly
and changes nothing; every run ends in a RESULT line on stdout; gates print GATE
lines; missing config and missing preconditions stop a command with GATE FAIL /
RESULT FAIL before it acts; promote refuses without the markers fence,
sync-files --final and snapshot-counts leave behind. Engine behaviour is covered
only by infra/flatten/rehearse.sh. Harness notes in flatten_harness.py.
"""
import re
import subprocess
import unittest

from flatten_harness import BASH, FLATTEN, PLAN_LINE, PROMPT_SECONDS, Workspace, unprivileged

COMMANDS = ("catchup-check", "fence", "pin-images", "preflight", "promote", "replicate", "rollback",
            "snapshot-counts", "sync-files", "unfence", "verify-counts")
GATE_LINE = re.compile(r"^\s*GATE (PASS|FAIL|SKIP)\b", re.MULTILINE)
GATE_FAIL = re.compile(r"^\s*GATE FAIL\b")
RESULT_LINE = re.compile(r"^\s*RESULT\b")
RESULT_FAIL = re.compile(r"^\s*RESULT\s+FAIL\b")


class FlattenCase(unittest.TestCase):
    def setUp(self):
        if not unprivileged():
            self.skipTest("refuses to run as root: these commands must never reach real system paths")
        self.work = Workspace()
        self.addCleanup(self.work.cleanup)

    def assert_ends_in_result(self, run, invocation):
        self.assertRegex(run.last_stdout_line, RESULT_LINE,
                         f"{invocation}: last stdout line is not RESULT\n{run.output}")

    def assert_ends_in_result_fail(self, run, invocation):
        self.assertRegex(run.last_stdout_line, RESULT_FAIL,
                         f"{invocation}: last stdout line is not RESULT FAIL\n{run.output}")

    def assert_prompt(self, run, invocation):
        self.assertLess(run.elapsed, PROMPT_SECONDS,
                        f"{invocation} took {run.elapsed:.0f}s without engines\n{run.output}")

    def assert_nothing_mutated(self, before, invocation, run):
        self.assertEqual(self.work.mutations(), [],
                         f"{invocation} attempted a write/stop/promotion\n{run.output}\n{self.work.shim_calls()}")
        self.assertEqual(self.work.files(), before, f"{invocation} changed files on disk\n{run.output}")

    def assert_gate_fail_then_result_fail(self, run, invocation):
        lines = [line for line in run.stdout.splitlines() if line.strip()]
        self.assertTrue(any(GATE_FAIL.match(line) for line in lines[:-1]),
                        f"{invocation}: no GATE FAIL before the RESULT line\n{run.output}")
        self.assert_ends_in_result_fail(run, invocation)
        self.assertNotEqual(run.status, 0, run.output)


class ScriptsParse(unittest.TestCase):
    def test_every_flatten_script_parses_under_the_test_bash(self):
        scripts = [FLATTEN / name for name in COMMANDS] + [
            FLATTEN / "lib.sh", FLATTEN / "rehearse.sh", FLATTEN / "rehearsal" / "writer.sh"]
        for script in scripts:
            with self.subTest(script=script.name):
                result = subprocess.run([BASH, "-n", str(script)], capture_output=True, text=True)
                self.assertEqual(result.returncode, 0, result.stderr)


class DryRunIsTheDefault(FlattenCase):
    """Mutating commands are dry-run until --execute. A dry run finishes promptly, changes nothing, prints
    DRY-RUN plan lines and ends in RESULT. Commands without read-only precondition checks also exit 0;
    replicate and rollback --after-writes read the live source, so with no engine they may end RESULT FAIL."""

    def dry_run(self, command, *args, plan_lines=True):
        invocation = " ".join((command,) + args)
        before = self.work.files()
        run = self.work.run(command, *args)
        self.assert_prompt(run, invocation)
        self.assert_nothing_mutated(before, invocation, run)
        if plan_lines:
            self.assertRegex(run.stdout, PLAN_LINE, f"{invocation} printed no DRY-RUN plan\n{run.output}")
        self.assert_ends_in_result(run, invocation)
        return run

    def clean_dry_run(self, command, *args, plan_lines=True):
        run = self.dry_run(command, *args, plan_lines=plan_lines)
        self.assertEqual(run.status, 0, f"{' '.join((command,) + args)} dry run failed\n{run.output}")
        return run

    def test_replicate_all_dry_run_plans_promptly_and_changes_nothing(self):
        self.dry_run("replicate", "all")

    def test_replicate_each_engine_dry_run_plans_promptly_and_changes_nothing(self):
        for engine in ("pg", "mongo", "redis"):
            with self.subTest(engine=engine):
                self.dry_run("replicate", engine)

    def test_replicate_dry_run_creates_no_file_in_the_state_dir(self):
        for engine in ("pg", "mongo", "redis", "all"):
            with self.subTest(engine=engine):
                before = self.work.state_files()
                run = self.work.run("replicate", engine)
                self.assertEqual(self.work.state_files(), before, run.output)

    def test_replicate_with_wipe_dest_dry_run_leaves_the_destination_data_in_place(self):
        (self.work.path("host", "postgres") / "PG_VERSION").write_text("16\n")
        self.dry_run("replicate", "pg", "--wipe-dest")
        self.assertTrue((self.work.path("host", "postgres") / "PG_VERSION").exists())

    def test_reverse_replicate_dry_run_leaves_the_guest_data_in_place(self):
        self.dry_run("replicate", "all", "--from", "host", "--to", "guest", "--wipe-dest")
        self.assertTrue((self.work.path("guest", "postgres") / "sentinel").exists())

    def test_fence_dry_run_on_the_guest_stops_nothing(self):
        self.clean_dry_run("fence")

    def test_fence_dry_run_on_the_host_stops_nothing(self):
        self.clean_dry_run("fence", "--on", "host")

    def test_fence_dry_run_leaves_no_fence_state_behind(self):
        self.clean_dry_run("fence")
        leftovers = sorted(p.name for p in self.work.state.iterdir() if p.name != "timings.tsv")
        self.assertEqual(leftovers, [])

    def test_unfence_dry_run_on_the_guest_starts_nothing(self):
        self.clean_dry_run("unfence")

    def test_unfence_dry_run_on_the_host_starts_nothing(self):
        self.clean_dry_run("unfence", "--on", "host")

    def test_rollback_before_writes_dry_run_changes_nothing(self):
        self.clean_dry_run("rollback", "--before-writes")

    def test_rollback_before_writes_with_wipe_host_dry_run_keeps_host_data(self):
        (self.work.path("host", "postgres") / "PG_VERSION").write_text("16\n")
        self.clean_dry_run("rollback", "--before-writes", "--wipe-host")
        self.assertTrue((self.work.path("host", "postgres") / "PG_VERSION").exists())

    def test_rollback_after_writes_dry_run_plans_promptly_and_changes_nothing(self):
        self.dry_run("rollback", "--after-writes")

    # sync-files' header: its dry run runs rsync with -n and prints what a real pass would move, so its
    # plan is rsync's own output (one -n pass per tree), not DRY-RUN lines.

    def test_sync_files_live_pass_dry_run_only_runs_rsync_with_n(self):
        self.clean_dry_run("sync-files", plan_lines=False)
        calls = self.work.rsync_calls()
        self.assertTrue(calls, "sync-files dry run never ran rsync (its header says it runs rsync -n)")
        for call in calls:
            arguments = call.split()[1:]
            short = [a for a in arguments if a.startswith("-") and not a.startswith("--")]
            self.assertTrue("--dry-run" in arguments or any("n" in flag[1:] for flag in short),
                            f"rsync ran without -n/--dry-run: {call}")

    def test_sync_files_live_pass_dry_run_covers_every_tree(self):
        self.clean_dry_run("sync-files", plan_lines=False)
        calls = self.work.rsync_calls()
        for tree in ("ssd", "hdd"):
            with self.subTest(tree=tree):
                source = f"{self.work.path('guest', tree)}/"
                destination = f"{self.work.path('host', tree)}/"
                self.assertTrue([c for c in calls if source in c.split() and destination in c.split()],
                                f"no rsync pass for {tree}:\n" + "\n".join(calls))

    def test_sync_files_dry_run_copies_nothing_into_the_host_trees(self):
        self.clean_dry_run("sync-files", plan_lines=False)
        self.assertEqual(list(self.work.path("host", "ssd").iterdir()), [])
        self.assertEqual(list(self.work.path("host", "hdd").iterdir()), [])

    def test_pin_images_dry_run_does_not_write_the_pin_file(self):
        out = self.work.root / "pins.env"
        before = self.work.files()
        run = self.work.run("pin-images", "--out", str(out))
        self.assertFalse(out.exists(), run.output)
        self.assert_nothing_mutated(before, "pin-images", run)
        self.assert_ends_in_result(run, "pin-images")


class ResultAndGateLines(FlattenCase):
    """Every command prints GATE PASS|FAIL|SKIP lines and a final RESULT."""

    def check_failing_gate(self, command, *args):
        invocation = " ".join((command,) + args)
        before = self.work.files()
        run = self.work.run(command, *args)
        self.assertRegex(run.stdout, GATE_LINE, f"{invocation}: no GATE line\n{run.output}")
        self.assert_ends_in_result_fail(run, invocation)
        self.assertNotEqual(run.status, 0, f"{invocation} passed with every engine unreachable\n{run.output}")
        self.assertEqual(self.work.mutations(), [], self.work.shim_calls())
        return before, run

    def test_preflight_fails_its_gates_when_no_engine_is_reachable(self):
        self.check_failing_gate("preflight")

    def test_preflight_without_capacity_still_fails_its_engine_gates(self):
        self.check_failing_gate("preflight", "--skip-capacity")

    def test_catchup_check_fails_its_gate_when_replicas_are_unreachable(self):
        self.check_failing_gate("catchup-check", "--timeout", "2")

    def test_catchup_check_is_read_only(self):
        before, run = self.check_failing_gate("catchup-check", "--timeout", "2")
        self.assertEqual(self.work.files(), before, run.output)

    def test_replicate_status_ends_in_a_result_line(self):
        run = self.work.run("replicate", "status")
        self.assert_ends_in_result(run, "replicate status")
        self.assertEqual(self.work.mutations(), [], self.work.shim_calls())


class MissingConfigStops(FlattenCase):
    """A stop ends in RESULT FAIL on stdout, exits non-zero and does nothing; the STOP message goes to stderr
    and names the missing path or variable."""

    def test_every_command_stops_naming_a_config_file_that_does_not_exist(self):
        missing = self.work.root / "absent" / "flatten.env"
        for command in COMMANDS:
            with self.subTest(command=command):
                self.work.log.write_text("")
                run = self.work.run(command, config=missing)
                self.assertNotEqual(run.status, 0, run.output)
                self.assertIn(str(missing), run.stderr, run.output)
                self.assert_ends_in_result_fail(run, command)
                self.assertEqual(self.work.shim_calls(), "", f"{command} acted without config")

    def check_stops_naming(self, variable, command, *args, override=None):
        if override is None:
            self.work.write_config(drop=(variable,))
        else:
            self.work.write_config(override=override)
        before = self.work.files()
        run = self.work.run(command, *args)
        invocation = " ".join((command,) + args)
        self.assertNotEqual(run.status, 0, f"{invocation} ran without {variable}\n{run.output}")
        self.assertIn(variable, run.stderr, f"{invocation}: stderr does not name {variable}\n{run.output}")
        self.assert_ends_in_result_fail(run, invocation)
        self.assert_prompt(run, invocation)
        self.assertEqual(self.work.mutations(), [], self.work.shim_calls())
        if command == "preflight":
            # Its header: read-only apart from writing the client inventory under STATE_DIR.
            before = {k: v for k, v in before.items() if not k.startswith("state/client-inventory")}
            after = {k: v for k, v in self.work.files().items() if not k.startswith("state/client-inventory")}
            self.assertEqual(after, before, run.output)
        else:
            self.assertEqual(self.work.files(), before, run.output)

    def test_replicate_pg_stops_without_the_guest_postgres_host(self):
        self.check_stops_naming("GUEST_PG_HOST", "replicate", "pg")

    def test_replicate_pg_stops_when_the_guest_postgres_host_is_blank(self):
        self.check_stops_naming("GUEST_PG_HOST", "replicate", "pg", override={"GUEST_PG_HOST": ""})

    def test_replicate_all_stops_without_the_guest_postgres_host(self):
        self.check_stops_naming("GUEST_PG_HOST", "replicate", "all")

    def test_fence_stops_without_the_guest_postgres_host(self):
        self.check_stops_naming("GUEST_PG_HOST", "fence")

    def test_catchup_check_stops_without_the_host_postgres_host(self):
        self.check_stops_naming("HOST_PG_HOST", "catchup-check", "--timeout", "2")

    def test_preflight_stops_without_the_guest_postgres_host(self):
        self.check_stops_naming("GUEST_PG_HOST", "preflight")


class PreconditionsStopWithGates(FlattenCase):
    """verify-counts without recorded counts, snapshot-counts without the fence marker, and sync-files
    --state/--meili/--final without the fence marker report GATE FAIL then RESULT FAIL, exit non-zero and
    do nothing."""

    def check_precondition_stop(self, command, *args):
        invocation = " ".join((command,) + args)
        before = self.work.files()
        run = self.work.run(command, *args)
        self.assert_gate_fail_then_result_fail(run, invocation)
        self.assert_nothing_mutated(before, invocation, run)
        return run

    def test_verify_counts_stops_without_recorded_counts(self):
        self.check_precondition_stop("verify-counts", "--on", "host")

    def test_snapshot_counts_stops_without_the_fence_marker(self):
        self.check_precondition_stop("snapshot-counts", "--execute")
        self.assertFalse((self.work.state / "counts.recorded.tsv").exists())

    def test_sync_files_under_the_fence_stops_without_the_fence_marker(self):
        for mode in ("--state", "--meili", "--final"):
            with self.subTest(mode=mode):
                self.work.log.write_text("")
                self.check_precondition_stop("sync-files", mode, "--execute")
                self.assertEqual(self.work.rsync_calls(), [], f"sync-files {mode} ran rsync")
                self.assertNotIn("state-prepare", self.work.shim_calls())
                self.assertEqual(list(self.work.path("host", "ssd").iterdir()), [])
                self.assertEqual(list(self.work.path("host", "meilisearch").iterdir()), [])
                self.assertEqual(list(self.work.path("host", "pi-env").iterdir()), [])


class PromoteRefusesWithoutMarkers(FlattenCase):
    """promote refuses unless the old primary is fenced, the final file pass finished and counts were
    recorded; --force is the only override (not exercised). A refusal skips the catch-up re-check (GATE
    SKIP), writes nothing to the state dir, finishes promptly and ends in RESULT FAIL."""

    def check_refuses(self, *args):
        invocation = " ".join(("promote",) + args)
        before_state = self.work.state_files()
        before = self.work.files()
        run = self.work.run("promote", *args)
        self.assertNotEqual(run.status, 0, f"{invocation} ran without its markers\n{run.output}")
        self.assertRegex(run.stdout, re.compile(r"^\s*GATE FAIL\b.*fence", re.IGNORECASE | re.MULTILINE),
                         run.output)
        self.assertRegex(run.stdout, re.compile(r"^\s*GATE SKIP\b.*catch", re.IGNORECASE | re.MULTILINE),
                         f"{invocation}: catch-up re-check not reported as skipped\n{run.output}")
        self.assert_ends_in_result_fail(run, invocation)
        self.assert_prompt(run, invocation)
        self.assertEqual(self.work.state_files(), before_state, f"{invocation} wrote to the state dir")
        self.assert_nothing_mutated(before, invocation, run)

    def test_refuses_with_an_empty_state_dir(self):
        self.check_refuses()

    def test_refuses_with_an_empty_state_dir_even_with_execute(self):
        self.check_refuses("--execute")

    def test_refuses_with_only_recorded_counts_present(self):
        (self.work.state / "counts.recorded.tsv").write_text("postgres\tdenizcloud.public.users\t3\n")
        self.check_refuses("--execute")

    def test_refuses_in_the_rollback_direction_with_an_empty_state_dir(self):
        self.check_refuses("--from", "host", "--to", "guest", "--execute")


if __name__ == "__main__":
    unittest.main()
