"""node_exporter textfile metrics: the shell helper and the offsite push's gauges."""
import datetime as dt
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from urllib.parse import parse_qs, urlsplit

from test_offsite_sync import World, documents, status_lines

TELEMETRY = Path(__file__).resolve().parents[1] / "lib" / "telemetry.sh"
DEFAULT_TEXTFILE_DIR = Path("/var/lib/observability/textfile")
PUSH = "deniz_dr_offsite_last_push_timestamp_seconds"
FREE = "deniz_dr_offsite_free_ratio"
METRIC_NAME = re.compile(r'[a-zA-Z_:][a-zA-Z0-9_:]*')
LABEL = re.compile(r'\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"((?:[^"\\\n]|\\.)*)"\s*')
LABEL_SEPARATOR = re.compile(r',|(?=\s*\})')
LABELS_END = re.compile(r'\s*\}')
VALUE = re.compile(r'\s+(\S+)(?:\s+\S+)?$')
RESTIC_TYPES = {"data", "keys", "locks", "snapshots", "index"}
REPOSITORIES = {"pi", "forge", "pi-archive"}


def parse_labels(line, position):
    """Labels from just after '{' up to and including '}': (labels, offset after '}').

    Each label must start exactly where the previous one (and its comma) ended,
    so stray text anywhere in the set is rejected rather than skipped."""
    labels = {}
    while True:
        closing = LABELS_END.match(line, position)
        if closing:
            return labels, closing.end()
        label = LABEL.match(line, position)
        if not label:
            raise AssertionError(f"malformed labels at offset {position}: {line!r}")
        if label.group(1) in labels:
            raise AssertionError(f"duplicate label {label.group(1)!r}: {line!r}")
        labels[label.group(1)] = label.group(2)
        separator = LABEL_SEPARATOR.match(line, label.end())
        if not separator:
            raise AssertionError(f"malformed labels at offset {label.end()}: {line!r}")
        position = separator.end()


def parse_sample(line):
    """(name, labels, value) for one sample line; AssertionError if it is malformed."""
    name = METRIC_NAME.match(line)
    if not name:
        raise AssertionError(f"not a Prometheus sample line: {line!r}")
    labels, position = {}, name.end()
    if line.startswith("{", position):
        labels, position = parse_labels(line, position + 1)
    value = VALUE.match(line, position)
    if not value:
        raise AssertionError(f"not a Prometheus sample line: {line!r}")
    return name.group(0), labels, value.group(1)


def parse_prometheus(text):
    """(types, samples): name -> (line, type) and [(line, name, labels, value)]."""
    types = {}
    samples = []
    for number, line in enumerate(text.splitlines()):
        if not line.strip():
            continue
        if line.startswith("#"):
            parts = line.split()
            if len(parts) >= 4 and parts[1] == "TYPE":
                types[parts[2]] = (number, parts[3])
            continue
        samples.append((number, *parse_sample(line)))
    return types, samples


def series(text, name):
    _, samples = parse_prometheus(text)
    return [(labels, value) for _, sample_name, labels, value in samples if sample_name == name]


def rounded_ratio(free, total):
    """free/total rounded half-up to 4 decimal places, as text."""
    scaled = math.floor(free * 10000 / total + 0.5)
    return f"{scaled // 10000}.{scaled % 10000:04d}"


def now():
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def clean_env(**overrides):
    env = {k: v for k, v in os.environ.items() if not k.startswith("DR_")}
    for name, value in overrides.items():
        if value is None:
            env.pop(name, None)
        else:
            env[name] = value
    return env


# ---------------------------------------------------------------------------
# dr_textfile (infra/dr/lib/telemetry.sh)
# ---------------------------------------------------------------------------


class SampleParserTest(unittest.TestCase):
    """The assertion parser itself: a lenient parser would let malformed exposition pass."""

    def test_parses_a_sample_without_labels(self):
        self.assertEqual(parse_sample("metric 1"), ("metric", {}, "1"))

    def test_parses_a_single_label(self):
        self.assertEqual(parse_sample('metric{profile="pi"} 1'), ("metric", {"profile": "pi"}, "1"))

    def test_parses_multiple_labels(self):
        self.assertEqual(parse_sample('metric{a="x",b="y"} 1'), ("metric", {"a": "x", "b": "y"}, "1"))

    def test_parses_an_escaped_quote_and_brace_inside_a_value(self):
        self.assertEqual(parse_sample('metric{a="q\\"}"} 1'), ("metric", {"a": 'q\\"}'}, "1"))

    def test_accepts_a_trailing_timestamp(self):
        self.assertEqual(parse_sample('metric{a="x"} 1 1700000000000'), ("metric", {"a": "x"}, "1"))

    def test_rejects_a_leading_comma_in_the_label_set(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{,profile="pi"} 1')

    def test_rejects_stray_text_before_the_first_label(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{junk profile="pi"} 1')

    def test_rejects_stray_text_between_labels(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x",junk,b="y"} 1')

    def test_rejects_labels_without_a_separating_comma(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x" b="y"} 1')

    def test_rejects_a_doubled_comma(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x",,b="y"} 1')

    def test_rejects_an_unterminated_label_set(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x" 1')

    def test_rejects_a_duplicate_label(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x",a="y"} 1')

    def test_rejects_a_sample_without_a_value(self):
        with self.assertRaises(AssertionError):
            parse_sample('metric{a="x"}')

    def test_parse_prometheus_fails_on_a_malformed_label_set(self):
        with self.assertRaises(AssertionError):
            parse_prometheus('# TYPE metric gauge\nmetric{,profile="pi"} 1\n')


class TextfileHelperTest(unittest.TestCase):
    CONTENT = ('# TYPE deniz_test_gauge gauge\n'
               'deniz_test_gauge{profile="pi"} 42\n')

    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.textfile = self.base / "textfile"
        self.textfile.mkdir()

    def bash(self, body, *, directory=None, stdin=None, env=None):
        script = f"source {str(TELEMETRY)!r}\n{body}\n"
        environment = env if env is not None else clean_env(
            DR_TEXTFILE_DIR=str(directory if directory is not None else self.textfile))
        return subprocess.run(["bash", "-c", script], input=stdin, env=environment,
                              capture_output=True, text=True, timeout=60)

    def listing(self, directory=None):
        return sorted(p.name for p in (directory or self.textfile).iterdir())

    def test_writes_stdin_verbatim_to_name_dot_prom(self):
        result = self.bash("dr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.textfile / "deniz_test.prom").read_text(), self.CONTENT)

    def test_replaces_the_previous_file(self):
        (self.textfile / "deniz_test.prom").write_text("# TYPE old gauge\nold 1\n")
        result = self.bash("dr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.textfile / "deniz_test.prom").read_text(), self.CONTENT)

    def test_leaves_no_temporary_files_behind(self):
        (self.textfile / "deniz_test.prom").write_text("old 1\n")
        result = self.bash("dr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.listing(), ["deniz_test.prom"])

    def test_does_not_touch_other_metric_files(self):
        (self.textfile / "other.prom").write_text("other 1\n")
        self.bash("dr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual((self.textfile / "other.prom").read_text(), "other 1\n")
        self.assertEqual(self.listing(), ["deniz_test.prom", "other.prom"])

    def test_the_file_is_0644_under_a_restrictive_umask(self):
        result = self.bash("umask 077\ndr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.textfile / "deniz_test.prom").stat().st_mode & 0o777, 0o644)

    def test_a_replaced_0600_file_becomes_0644(self):
        previous = self.textfile / "deniz_test.prom"
        previous.write_text("old 1\n")
        previous.chmod(0o600)
        result = self.bash("umask 077\ndr_textfile deniz_test", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(previous.stat().st_mode & 0o777, 0o644)

    def test_returns_zero_on_success(self):
        result = self.bash('dr_textfile deniz_test\necho "rc=$?"', stdin=self.CONTENT)
        self.assertEqual(result.stdout.strip().splitlines()[-1], "rc=0", result.stderr)

    def test_consumes_stdin_on_success(self):
        result = self.bash("{ dr_textfile deniz_test; cat; }", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")

    def test_empty_stdin_writes_an_empty_file(self):
        result = self.bash("dr_textfile deniz_test", stdin="")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual((self.textfile / "deniz_test.prom").read_text(), "")

    def test_no_partial_file_is_ever_observable(self):
        old = "# TYPE deniz_test_gauge gauge\n" + "deniz_test_gauge 1\n" * 2000
        first = "# TYPE deniz_test_gauge gauge\n" + "deniz_test_gauge 2\n" * 20000
        second = "deniz_test_gauge_tail 3\n" * 20000
        target = self.textfile / "deniz_test.prom"
        target.write_text(old)
        # Linux caps a single argv/env string at 128 KiB (MAX_ARG_STRLEN), so the payloads
        # travel as files outside the textfile directory, not as environment values.
        first_file = self.base / "first.payload"
        second_file = self.base / "second.payload"
        first_file.write_text(first)
        second_file.write_text(second)
        script = (f"source {str(TELEMETRY)!r}\n"
                  "{ cat \"$FIRST_FILE\"; sleep 1; cat \"$SECOND_FILE\"; } | dr_textfile deniz_test\n")
        writer = subprocess.Popen(
            ["bash", "-c", script],
            env=clean_env(DR_TEXTFILE_DIR=str(self.textfile),
                          FIRST_FILE=str(first_file), SECOND_FILE=str(second_file)),
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        observed = []
        deadline = time.monotonic() + 30
        while writer.poll() is None and time.monotonic() < deadline:
            try:
                observed.append(target.read_text())
            except FileNotFoundError:
                observed.append(None)
            time.sleep(0.01)
        writer.communicate(timeout=30)
        observed.append(target.read_text())
        allowed = {old, first + second}
        bad = [len(text) if text is not None else "missing" for text in observed if text not in allowed]
        self.assertEqual(bad, [], "observed a partial or missing metrics file (sizes listed)")
        self.assertEqual(observed[-1], first + second)

    def test_a_missing_directory_writes_nothing_and_returns_zero(self):
        missing = self.base / "absent"
        result = self.bash('set -Eeuo pipefail\ndr_textfile deniz_test\necho "rc=$?"', directory=missing,
                           stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "rc=0")
        self.assertFalse(missing.exists())

    def test_a_missing_directory_still_consumes_stdin(self):
        missing = self.base / "absent"
        result = self.bash("{ dr_textfile deniz_test; cat; }", directory=missing, stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")

    def test_a_missing_directory_never_breaks_a_pipefail_producer(self):
        missing = self.base / "absent"
        body = ("set -Eeuo pipefail\n"
                "awk 'BEGIN { for (i = 0; i < 200000; i++) print \"# filler line\" }' | dr_textfile deniz_test\n"
                "echo reached")
        result = self.bash(body, directory=missing)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "reached")

    def test_a_path_that_is_a_file_is_treated_as_missing(self):
        not_a_directory = self.base / "plain-file"
        not_a_directory.write_text("untouched\n")
        result = self.bash('dr_textfile deniz_test\necho "rc=$?"', directory=not_a_directory,
                           stdin=self.CONTENT)
        self.assertEqual(result.stdout.strip(), "rc=0", result.stderr)
        self.assertEqual(not_a_directory.read_text(), "untouched\n")

    @unittest.skipIf(os.geteuid() == 0, "root ignores directory permissions")
    def test_an_unwritable_directory_writes_nothing_and_returns_zero(self):
        self.textfile.chmod(0o555)
        self.addCleanup(self.textfile.chmod, 0o755)
        result = self.bash('set -Eeuo pipefail\ndr_textfile deniz_test\necho "rc=$?"', stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "rc=0")
        self.assertEqual(self.listing(), [])

    @unittest.skipIf(os.geteuid() == 0, "root ignores directory permissions")
    def test_an_unwritable_directory_keeps_the_previous_file_and_consumes_stdin(self):
        (self.textfile / "deniz_test.prom").write_text("old 1\n")
        self.textfile.chmod(0o555)
        self.addCleanup(self.textfile.chmod, 0o755)
        result = self.bash("{ dr_textfile deniz_test; cat; }", stdin=self.CONTENT)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "")
        self.assertEqual((self.textfile / "deniz_test.prom").read_text(), "old 1\n")
        self.assertEqual(self.listing(), ["deniz_test.prom"])

    @unittest.skipIf(DEFAULT_TEXTFILE_DIR.exists(), "default textfile directory exists on this machine")
    def test_without_the_variable_the_absent_default_directory_is_a_silent_noop(self):
        result = self.bash('set -Eeuo pipefail\n{ dr_textfile deniz_test; cat; }\necho "rc=$?"',
                           stdin=self.CONTENT, env=clean_env())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "rc=0")
        self.assertFalse(DEFAULT_TEXTFILE_DIR.exists())


# ---------------------------------------------------------------------------
# offsite_sync.py gauges
# ---------------------------------------------------------------------------


class OffsiteMetricsBase(unittest.TestCase):
    def setUp(self):
        self._directory = tempfile.TemporaryDirectory()
        self.addCleanup(self._directory.cleanup)
        self.base = Path(self._directory.name)
        self.textfile = self.base / "textfile"
        self.textfile.mkdir()

    def world(self, profile="pi", name="world"):
        return World(self.base / name, profile)

    def env(self, world, **overrides):
        values = {"DR_TEXTFILE_DIR": str(self.textfile)}
        values.update(overrides)
        return world.env(**values)

    def metrics_file(self, profile="pi"):
        return self.textfile / f"deniz_dr_offsite_{profile}.prom"

    def timed(self, call):
        before = math.floor(time.time())
        result = call()
        after = math.ceil(time.time())
        return result, before, after

    def assertCompleted(self, result, copied=1):
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        found = documents(result.stdout, "snapshotsCopied")
        self.assertTrue(found, result.stdout)
        self.assertEqual(found[0]["snapshotsCopied"], copied)
        statuses = status_lines(result.stdout)
        self.assertTrue(statuses, result.stdout)
        self.assertEqual(statuses[-1]["phase"], "completed")
        return found[0]

    def assertPushTimestamp(self, text, profile, before, after):
        found = series(text, PUSH)
        self.assertEqual(len(found), 1, text)
        labels, value = found[0]
        self.assertEqual(labels, {"profile": profile})
        self.assertRegex(value, r"^\d+$", "timestamp must be whole seconds")
        self.assertGreaterEqual(int(value), before)
        self.assertLessEqual(int(value), after)

    def freeRatio(self, text, profile):
        found = series(text, FREE)
        self.assertEqual(len(found), 1, text)
        labels, value = found[0]
        self.assertEqual(labels, {"profile": profile})
        self.assertRegex(value, r"^\d\.\d{4}$", "free ratio must carry exactly 4 decimal places")
        ratio = float(value)
        self.assertGreaterEqual(ratio, 0.0)
        self.assertLessEqual(ratio, 1.0)
        return value

    def assertTypedGauges(self, text):
        types, samples = parse_prometheus(text)
        for number, name, _, _ in samples:
            self.assertIn(name, types, f"{name} has no # TYPE line")
            type_line, kind = types[name]
            self.assertEqual(kind, "gauge", name)
            self.assertLess(type_line, number, f"# TYPE {name} must precede its sample")


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class LocalDriveMetricsTest(OffsiteMetricsBase):
    def test_a_successful_push_writes_the_profile_metrics_file(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertCompleted(world.run(env=self.env(world)))
        self.assertTrue(self.metrics_file("pi").is_file())

    def test_the_push_timestamp_is_the_run_time_in_whole_seconds(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result, before, after = self.timed(lambda: world.run(env=self.env(world)))
        self.assertCompleted(result)
        self.assertPushTimestamp(self.metrics_file("pi").read_text(), "pi", before, after)

    def test_the_free_ratio_is_the_drive_filesystems_free_over_total(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        usage_before = shutil.disk_usage(world.drive)
        self.assertCompleted(world.run(env=self.env(world)))
        usage_after = shutil.disk_usage(world.drive)
        value = float(self.freeRatio(self.metrics_file("pi").read_text(), "pi"))
        ratios = [usage.free / usage.total for usage in (usage_before, usage_after)]
        # 4 dp rounding plus whatever else the machine wrote meanwhile.
        self.assertGreaterEqual(value, min(ratios) - 0.0005)
        self.assertLessEqual(value, max(ratios) + 0.0005)

    def test_each_series_is_preceded_by_a_gauge_type_line(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertCompleted(world.run(env=self.env(world)))
        text = self.metrics_file("pi").read_text()
        self.assertTypedGauges(text)
        _, samples = parse_prometheus(text)
        self.assertEqual(sorted({name for _, name, _, _ in samples}), sorted([FREE, PUSH]))

    def test_the_textfile_directory_holds_only_the_metrics_file_afterwards(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.assertCompleted(world.run(env=self.env(world)))
        self.assertEqual(sorted(p.name for p in self.textfile.iterdir()), ["deniz_dr_offsite_pi.prom"])

    def test_a_later_push_replaces_the_previous_metrics(self):
        world = self.world()
        stale = ('# TYPE deniz_dr_offsite_last_push_timestamp_seconds gauge\n'
                 'deniz_dr_offsite_last_push_timestamp_seconds{profile="pi"} 1000\n')
        self.metrics_file("pi").write_text(stale)
        world.ready(now() - dt.timedelta(hours=1))
        result, before, after = self.timed(lambda: world.run(env=self.env(world)))
        self.assertCompleted(result)
        self.assertPushTimestamp(self.metrics_file("pi").read_text(), "pi", before, after)

    def test_forge_writes_its_own_file_labelled_forge(self):
        world = self.world("forge")
        world.ready(now() - dt.timedelta(hours=1))
        result, before, after = self.timed(lambda: world.run(env=self.env(world)))
        self.assertCompleted(result)
        self.assertFalse(self.metrics_file("pi").exists())
        text = self.metrics_file("forge").read_text()
        self.assertPushTimestamp(text, "forge", before, after)
        self.freeRatio(text, "forge")


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class NoMetricsTest(OffsiteMetricsBase):
    SEEDED = "# seeded by the test\n"

    def seed(self, profile="pi"):
        self.metrics_file(profile).write_text(self.SEEDED)

    def assertUntouched(self, profile="pi"):
        self.assertEqual(self.metrics_file(profile).read_text(), self.SEEDED)
        self.assertEqual(sorted(p.name for p in self.textfile.iterdir()), [f"deniz_dr_offsite_{profile}.prom"])

    def test_a_dry_run_without_execute_writes_no_metrics(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.seed()
        result = world.run(execute=False, env=self.env(world))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertUntouched()

    def test_check_only_writes_no_metrics(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        self.seed()
        result = world.run("--check-only", execute=False, env=self.env(world))
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertUntouched()

    def test_a_dry_run_into_an_empty_directory_creates_no_file(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        world.run(execute=False, env=self.env(world))
        self.assertEqual(list(self.textfile.iterdir()), [])

    def test_an_offline_drive_writes_no_metrics(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        (world.drive / ".deniz-recovery-drive").unlink()
        self.seed()
        result = world.run(env=self.env(world))
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertUntouched()

    def test_a_stopped_run_writes_no_metrics(self):
        world = self.world()
        path = world.ready(now() - dt.timedelta(hours=1))
        path.write_text(path.read_text() + " \n")
        self.seed()
        result = world.run(env=self.env(world))
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("STOP:", result.stdout + result.stderr)
        self.assertUntouched()

    def test_a_stale_capture_failure_writes_no_metrics(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=40))
        self.seed()
        result = world.run(env=self.env(world))
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertUntouched()


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class TextfileDirectoryUnavailableTest(OffsiteMetricsBase):
    def baseline(self):
        world = self.world(name="baseline")
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(env=self.env(world))
        return self.assertCompleted(result), status_lines(result.stdout)

    def assertSameOutcome(self, result, baseline):
        summary_doc = self.assertCompleted(result)
        expected_summary, expected_statuses = baseline
        self.assertEqual(sorted(summary_doc), sorted(expected_summary))
        for key in ("snapshotsCopied", "manifestsPublished"):
            self.assertEqual(summary_doc.get(key), expected_summary.get(key), key)
        self.assertEqual([s.get("phase") for s in status_lines(result.stdout)],
                         [s.get("phase") for s in expected_statuses])

    def test_a_missing_textfile_directory_changes_nothing_about_the_run(self):
        baseline = self.baseline()
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(env=self.env(world, DR_TEXTFILE_DIR=str(self.base / "absent")))
        self.assertSameOutcome(result, baseline)
        self.assertEqual(len(world.drive_snapshots()), 1)

    @unittest.skipIf(os.geteuid() == 0, "root ignores directory permissions")
    def test_an_unwritable_textfile_directory_changes_nothing_about_the_run(self):
        baseline = self.baseline()
        locked = self.base / "locked"
        locked.mkdir()
        locked.chmod(0o555)
        self.addCleanup(locked.chmod, 0o755)
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(env=self.env(world, DR_TEXTFILE_DIR=str(locked)))
        self.assertSameOutcome(result, baseline)
        self.assertEqual(list(locked.iterdir()), [])

    @unittest.skipIf(DEFAULT_TEXTFILE_DIR.exists(), "default textfile directory exists on this machine")
    def test_the_absent_default_directory_changes_nothing_about_the_run(self):
        baseline = self.baseline()
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        result = world.run(env=self.env(world, DR_TEXTFILE_DIR=None))
        self.assertSameOutcome(result, baseline)


# ---------------------------------------------------------------------------
# HTTP drive: a stand-in for the Recovery Drive app (restic REST + /_drive)
# ---------------------------------------------------------------------------


class DriveStub:
    """restic's REST protocol, append-only, plus /<repo>/ready/<name> and GET /_drive/status."""

    def __init__(self, root, status):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.status = status
        self.fail_status_after_snapshot = False
        self.snapshot_written = False
        self.status_reads = 0
        self.lock = threading.Lock()
        stub = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, *args):
                pass

            def do_GET(self):
                stub.handle(self, "GET")

            def do_HEAD(self):
                stub.handle(self, "HEAD")

            def do_POST(self):
                stub.handle(self, "POST")

            def do_PUT(self):
                stub.handle(self, "PUT")

            def do_DELETE(self):
                stub.handle(self, "DELETE")

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.daemon_threads = True
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)

    @property
    def url(self):
        return f"http://127.0.0.1:{self.server.server_address[1]}"

    def start(self):
        self.thread.start()
        return self

    def stop(self):
        self.server.shutdown()
        self.server.server_close()

    @staticmethod
    def body(request):
        if request.headers.get("Transfer-Encoding", "").lower() == "chunked":
            chunks = []
            while True:
                size = int(request.rfile.readline().split(b";")[0].strip(), 16)
                if size == 0:
                    while request.rfile.readline() not in (b"\r\n", b"\n", b""):
                        pass
                    return b"".join(chunks)
                chunks.append(request.rfile.read(size))
                request.rfile.readline()
        length = int(request.headers.get("Content-Length") or 0)
        return request.rfile.read(length) if length else b""

    @staticmethod
    def reply(request, code, payload=b"", content_type="application/octet-stream", head=False, headers=()):
        request.send_response(code)
        request.send_header("Content-Type", content_type)
        request.send_header("Content-Length", str(len(payload)))
        for name, value in headers:
            request.send_header(name, value)
        request.end_headers()
        if not head and payload:
            request.wfile.write(payload)

    def serve_file(self, request, path, head):
        if not path.is_file():
            return self.reply(request, 404, head=head)
        data = path.read_bytes()
        match = re.match(r"bytes=(\d+)-(\d*)$", request.headers.get("Range", "").strip())
        if match and not head:
            start = int(match.group(1))
            end = int(match.group(2)) if match.group(2) else len(data) - 1
            end = min(end, len(data) - 1)
            part = data[start:end + 1]
            return self.reply(request, 206, part, head=head,
                              headers=[("Content-Range", f"bytes {start}-{end}/{len(data)}")])
        return self.reply(request, 200, data, head=head)

    def store(self, request, path, payload):
        if path.exists():
            if path.read_bytes() == payload:
                return self.reply(request, 200)
            return self.reply(request, 403)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(path.name + ".partial")
        temporary.write_bytes(payload)
        temporary.replace(path)
        return self.reply(request, 200)

    def handle(self, request, method):
        split = urlsplit(request.path)
        segments = [s for s in split.path.split("/") if s]
        head = method == "HEAD"
        payload = self.body(request) if method in ("POST", "PUT") else b""
        with self.lock:
            if segments == ["_drive", "status"] and method in ("GET", "HEAD"):
                self.status_reads += 1
                if self.fail_status_after_snapshot and self.snapshot_written:
                    return self.reply(request, 500, b"status unavailable", "text/plain", head)
                return self.reply(request, 200, json.dumps(self.status).encode(), "application/json", head)
            if not segments or segments[0] not in REPOSITORIES:
                return self.reply(request, 404, head=head)
            repo = self.root / segments[0]
            rest = segments[1:]
            if not rest:
                if method == "POST" and parse_qs(split.query).get("create") == ["true"]:
                    for kind in RESTIC_TYPES:
                        (repo / kind).mkdir(parents=True, exist_ok=True)
                    return self.reply(request, 200)
                return self.reply(request, 403 if method == "DELETE" else 405, head=head)
            if rest == ["config"]:
                if method in ("GET", "HEAD"):
                    return self.serve_file(request, repo / "config", head)
                if method == "POST":
                    return self.store(request, repo / "config", payload)
                return self.reply(request, 403)
            if rest[0] == "ready":
                if len(rest) == 1 and method in ("GET", "HEAD"):
                    directory = repo / "ready"
                    names = sorted(p.name for p in directory.iterdir()) if directory.is_dir() else []
                    return self.reply(request, 200, json.dumps(names).encode(), "application/json", head)
                if len(rest) == 2:
                    if method in ("GET", "HEAD"):
                        return self.serve_file(request, repo / "ready" / rest[1], head)
                    if method in ("PUT", "POST"):
                        return self.store(request, repo / "ready" / rest[1], payload)
                    return self.reply(request, 403)
                return self.reply(request, 404, head=head)
            if rest[0] not in RESTIC_TYPES:
                return self.reply(request, 404, head=head)
            directory = repo / rest[0]
            if len(rest) == 1:
                if method not in ("GET", "HEAD"):
                    return self.reply(request, 405, head=head)
                entries = sorted(directory.iterdir()) if directory.is_dir() else []
                if "application/vnd.x.restic.rest.v2" in request.headers.get("Accept", ""):
                    listing = [{"name": p.name, "size": p.stat().st_size} for p in entries]
                    return self.reply(request, 200, json.dumps(listing).encode(),
                                      "application/vnd.x.restic.rest.v2", head)
                return self.reply(request, 200, json.dumps([p.name for p in entries]).encode(),
                                  "application/vnd.x.restic.rest.v1", head)
            if len(rest) != 2:
                return self.reply(request, 404, head=head)
            path = directory / rest[1]
            if method in ("GET", "HEAD"):
                return self.serve_file(request, path, head)
            if method == "POST":
                if rest[0] == "snapshots":
                    self.snapshot_written = True
                return self.store(request, path, payload)
            if method == "DELETE":
                if rest[0] != "locks":
                    return self.reply(request, 403)
                path.unlink(missing_ok=True)
                return self.reply(request, 200)
            return self.reply(request, 405)


def drive_status(**fields):
    status = {"driveId": "recovery-test", "mode": "append-only", "lastSnapshot": {}}
    status.update(fields)
    return status


@unittest.skipUnless(shutil.which("restic") and shutil.which("ssh-keygen"), "needs restic and ssh-keygen")
class HttpDriveMetricsTest(OffsiteMetricsBase):
    def drive(self, status):
        stub = DriveStub(self.base / "served", status).start()
        self.addCleanup(stub.stop)
        return stub

    def push(self, stub, profile="pi"):
        world = self.world(profile)
        world.ready(now() - dt.timedelta(hours=1))
        result, before, after = self.timed(
            lambda: world.run(local=False, env=self.env(world, DR_OFFSITE_URL=stub.url)))
        return result, before, after

    def test_the_free_ratio_comes_from_the_apps_status(self):
        stub = self.drive(drive_status(freeBytes=250, totalBytes=1000))
        result, before, after = self.push(stub)
        self.assertCompleted(result)
        text = self.metrics_file("pi").read_text()
        self.assertEqual(self.freeRatio(text, "pi"), "0.2500")
        self.assertPushTimestamp(text, "pi", before, after)
        self.assertTypedGauges(text)

    def test_the_free_ratio_is_rounded_to_four_decimal_places(self):
        stub = self.drive(drive_status(freeBytes=2, totalBytes=3))
        result, _, _ = self.push(stub)
        self.assertCompleted(result)
        self.assertEqual(self.freeRatio(self.metrics_file("pi").read_text(), "pi"), rounded_ratio(2, 3))

    def test_a_realistic_two_terabyte_drive(self):
        total = 2_000_398_934_016
        free = 1_234_567_890_123
        stub = self.drive(drive_status(freeBytes=free, totalBytes=total))
        result, _, _ = self.push(stub, "forge")
        self.assertCompleted(result)
        text = self.metrics_file("forge").read_text()
        self.assertEqual(self.freeRatio(text, "forge"), rounded_ratio(free, total))

    def test_a_full_drive_reports_zero(self):
        stub = self.drive(drive_status(freeBytes=0, totalBytes=1000))
        result, _, _ = self.push(stub)
        self.assertCompleted(result)
        self.assertEqual(self.freeRatio(self.metrics_file("pi").read_text(), "pi"), "0.0000")

    def test_zero_total_bytes_omits_the_free_ratio_but_keeps_the_timestamp(self):
        stub = self.drive(drive_status(freeBytes=0, totalBytes=0))
        result, before, after = self.push(stub)
        self.assertCompleted(result)
        text = self.metrics_file("pi").read_text()
        self.assertEqual(series(text, FREE), [])
        self.assertPushTimestamp(text, "pi", before, after)

    def test_absent_total_bytes_omits_the_free_ratio_but_keeps_the_timestamp(self):
        stub = self.drive(drive_status(freeBytes=100))
        result, before, after = self.push(stub)
        self.assertCompleted(result)
        text = self.metrics_file("pi").read_text()
        self.assertEqual(series(text, FREE), [])
        self.assertPushTimestamp(text, "pi", before, after)

    def test_a_failed_status_read_after_the_push_omits_the_free_ratio_but_keeps_the_timestamp(self):
        stub = self.drive(drive_status(freeBytes=250, totalBytes=1000))
        stub.fail_status_after_snapshot = True
        result, before, after = self.push(stub)
        self.assertCompleted(result)
        self.assertTrue(stub.snapshot_written)
        text = self.metrics_file("pi").read_text()
        self.assertEqual(series(text, FREE), [])
        self.assertPushTimestamp(text, "pi", before, after)

    def test_an_unreachable_drive_is_offline_and_writes_no_metrics(self):
        world = self.world()
        world.ready(now() - dt.timedelta(hours=1))
        stub = self.drive(drive_status(freeBytes=1, totalBytes=2))
        url = stub.url
        stub.stop()
        result = world.run(local=False, env=self.env(world, DR_OFFSITE_URL=url))
        self.assertEqual(result.returncode, 3, result.stdout + result.stderr)
        self.assertEqual(list(self.textfile.iterdir()), [])


if __name__ == "__main__":
    unittest.main()
