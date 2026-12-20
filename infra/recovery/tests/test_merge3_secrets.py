"""merge3 keeps passwords off its own argv; no database involved.

Every refusal here would also fail later for want of a server (the hosts are unreachable), so each
test pins the refusal by its message, and the password must never be echoed back. The Docker-backed
counterparts, where a missing refusal would really write, live in test_merge3_postgres.py.
"""
from __future__ import annotations

import os
from pathlib import Path
import unittest
from typing import Dict, Optional

from merge3_harness import Dataset, Run, Scratch, digest, merge3, staging_dirs, write_export

SECRET = "s3cr3t-merge3-test-pw"
UNSET_VAR = "MERGE3_TEST_NEVER_SET_SECRET"
EMPTY_VAR = "MERGE3_TEST_EMPTY_SECRET"

PG_WITH_PASSWORD: Dict[str, str] = {
    "postgresql uri": f"postgresql://postgres:{SECRET}@127.0.0.1:1/app",
    "postgres uri": f"postgres://postgres:{SECRET}@127.0.0.1:1/app",
    "uri with password query parameter": f"postgresql://postgres@127.0.0.1:1/app?password={SECRET}",
    "keyword dsn": f"host=127.0.0.1 port=1 user=postgres password={SECRET} dbname=app",
    "keyword dsn, password first": f"password={SECRET} host=127.0.0.1 port=1 dbname=app",
    "keyword dsn, quoted password": f"host=127.0.0.1 port=1 password='{SECRET} x' dbname=app",
    "keyword dsn, spaces around =": f"host=127.0.0.1 port=1 password = {SECRET} dbname=app",
}
MONGO_WITH_PASSWORD: Dict[str, str] = {
    "mongodb uri": f"mongodb://root:{SECRET}@127.0.0.1:1/app?authSource=admin",
    "mongodb+srv uri": f"mongodb+srv://root:{SECRET}@cluster.invalid/app",
    "mongodb uri, several hosts": f"mongodb://root:{SECRET}@127.0.0.1:1,127.0.0.1:2/app?replicaSet=rs0",
}


def env_with(extra: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    env = {key: value for key, value in os.environ.items() if key != UNSET_VAR}
    env[EMPTY_VAR] = ""
    env.update(extra or {})
    return env


class SecretsCase(unittest.TestCase):
    def setUp(self) -> None:
        self.scratch = Scratch()
        self.addCleanup(self.scratch.cleanup)
        self.tree = self.scratch.path("tree")
        self.tree.mkdir()
        (self.tree / "a.txt").write_bytes(b"a\n")
        self.out = self.scratch.path("out")

    def assert_refused(self, run: Run, flag: str) -> None:
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, f"RESULT FAIL {run.args[0]}", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)
        self.assertIn(flag, run.stderr, run.output)
        self.assertIn("password", run.stderr.lower(), run.output)
        self.assertIn("command line", run.stderr.lower(), run.output)

    def assert_not_echoed(self, run: Run) -> None:
        self.assertNotIn(SECRET, run.stdout + run.stderr, run.output)

    def assert_failed_naming(self, run: Run, name: str) -> None:
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, f"RESULT FAIL {run.args[0]}", run.output)
        self.assertIn(name, run.stderr, run.output)

    def export(self, *args: str) -> Run:
        return merge3("export", "--label", "B", "--out", str(self.out), "--files", f"ns={self.tree}", *args,
                      env=env_with())


class ExportRefusesPasswordsOnArgv(SecretsCase):
    def test_a_pg_dsn_with_a_password_is_refused(self) -> None:
        for form, dsn in PG_WITH_PASSWORD.items():
            with self.subTest(form=form):
                self.assert_refused(self.export("--pg", dsn), "--pg")

    def test_a_refused_pg_dsn_writes_nothing(self) -> None:
        for form, dsn in PG_WITH_PASSWORD.items():
            with self.subTest(form=form):
                run = self.export("--pg", dsn)
                self.assertFalse((self.out / "B").exists(), run.output)
                self.assertEqual(staging_dirs(self.out), [], run.output)

    def test_a_refused_pg_dsn_is_not_echoed(self) -> None:
        for form, dsn in PG_WITH_PASSWORD.items():
            with self.subTest(form=form):
                self.assert_not_echoed(self.export("--pg", dsn))

    def test_a_mongo_uri_with_a_password_is_refused(self) -> None:
        for form, uri in MONGO_WITH_PASSWORD.items():
            with self.subTest(form=form):
                self.assert_refused(self.export("--mongo", uri), "--mongo")

    def test_a_refused_mongo_uri_writes_nothing_and_is_not_echoed(self) -> None:
        for form, uri in MONGO_WITH_PASSWORD.items():
            with self.subTest(form=form):
                run = self.export("--mongo", uri)
                self.assertFalse((self.out / "B").exists(), run.output)
                self.assert_not_echoed(run)

    def test_a_password_in_a_second_pg_flag_is_refused(self) -> None:
        run = self.export("--pg", "postgresql://postgres@127.0.0.1:1/app", "--pg",
                          PG_WITH_PASSWORD["postgresql uri"])
        self.assert_refused(run, "--pg")
        self.assertFalse((self.out / "B").exists(), run.output)

    def test_a_refusal_keeps_an_earlier_export_untouched(self) -> None:
        first = merge3("export", "--label", "B", "--out", str(self.out), "--files", f"ns={self.tree}")
        self.assertEqual(first.status, 0, first.output)
        manifest = (self.out / "B" / "manifest.json").read_bytes()
        run = self.export("--pg", PG_WITH_PASSWORD["postgresql uri"])
        self.assert_refused(run, "--pg")
        self.assertEqual((self.out / "B" / "manifest.json").read_bytes(), manifest)


class ExportEnvReferences(SecretsCase):
    def test_an_unset_pg_env_reference_fails_naming_the_variable(self) -> None:
        run = self.export("--pg", f"env:{UNSET_VAR}")
        self.assert_failed_naming(run, UNSET_VAR)
        self.assertFalse((self.out / "B").exists(), run.output)

    def test_an_empty_pg_env_reference_fails_naming_the_variable(self) -> None:
        run = self.export("--pg", f"env:{EMPTY_VAR}")
        self.assert_failed_naming(run, EMPTY_VAR)
        self.assertFalse((self.out / "B").exists(), run.output)

    def test_an_unset_mongo_env_reference_fails_naming_the_variable(self) -> None:
        run = self.export("--mongo", f"env:{UNSET_VAR}")
        self.assert_failed_naming(run, UNSET_VAR)
        self.assertFalse((self.out / "B").exists(), run.output)

    def test_an_empty_mongo_env_reference_fails_naming_the_variable(self) -> None:
        run = self.export("--mongo", f"env:{EMPTY_VAR}")
        self.assert_failed_naming(run, EMPTY_VAR)


class PlanRefusesPasswordsOnArgv(SecretsCase):
    """A hand-written ledger with one pi-change, so plan has a reason to reach both servers."""

    def setUp(self) -> None:
        super().setUp()
        self.dir = self.scratch.path("dir")
        rows = {"B": {"[1]": digest("r1")}, "P": {"[1]": digest("r1-pi")}, "H": {"[1]": digest("r1")}}
        for label in "BPH":
            write_export(self.dir, label, [Dataset("pg", "app", "public.t", rows[label])])
        ledger = merge3("ledger", str(self.dir))
        self.assertEqual(ledger.status, 0, ledger.output)
        self.ledger = self.dir / "ledger"
        self.plan_out = self.scratch.path("merge.sql")
        self.no_password = "postgresql://postgres@127.0.0.1:1/app"

    def plan(self, *args: str) -> Run:
        return merge3("plan", str(self.ledger), "--out", str(self.plan_out), *args, env=env_with())

    def written(self) -> list[str]:
        return sorted(path.name for path in self.plan_out.parent.glob(f"{self.plan_out.name}*"))

    def test_a_pi_dsn_with_a_password_is_refused_and_nothing_is_written(self) -> None:
        for form, dsn in PG_WITH_PASSWORD.items():
            with self.subTest(form=form):
                run = self.plan("--pi-dsn", dsn, "--candidate-dsn", self.no_password)
                self.assert_refused(run, "--pi-dsn")
                self.assert_not_echoed(run)
                self.assertEqual(self.written(), [], run.output)

    def test_a_candidate_dsn_with_a_password_is_refused_and_nothing_is_written(self) -> None:
        for form, dsn in PG_WITH_PASSWORD.items():
            with self.subTest(form=form):
                run = self.plan("--pi-dsn", self.no_password, "--candidate-dsn", dsn)
                self.assert_refused(run, "--candidate-dsn")
                self.assert_not_echoed(run)
                self.assertEqual(self.written(), [], run.output)

    def test_an_unset_env_reference_fails_naming_the_variable(self) -> None:
        run = self.plan("--pi-dsn", self.no_password, "--candidate-dsn", f"env:{UNSET_VAR}")
        self.assert_failed_naming(run, UNSET_VAR)
        self.assertEqual(self.written(), [], run.output)

    def test_an_empty_env_reference_fails_naming_the_variable(self) -> None:
        run = self.plan("--pi-dsn", f"env:{EMPTY_VAR}", "--candidate-dsn", self.no_password)
        self.assert_failed_naming(run, EMPTY_VAR)

    def test_a_config_env_reference_that_is_unset_fails_naming_the_variable(self) -> None:
        config = self.scratch.path("merge3.json")
        config.write_text(f'{{"pi_dsn": "env:{UNSET_VAR}", "candidate_dsn": "{self.no_password}"}}')
        config.chmod(0o600)
        run = self.plan("--config", str(config))
        self.assert_failed_naming(run, UNSET_VAR)

    def test_a_missing_candidate_dsn_fails_naming_the_flag(self) -> None:
        run = self.plan("--pi-dsn", self.no_password)
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL plan", run.output)
        self.assertTrue("--candidate-dsn" in run.stderr or "candidate_dsn" in run.stderr, run.output)

    def test_a_missing_pi_dsn_with_a_config_lacking_it_fails_naming_it(self) -> None:
        config = self.scratch.path("merge3.json")
        config.write_text(f'{{"candidate_dsn": "{self.no_password}"}}')
        config.chmod(0o600)
        run = self.plan("--config", str(config))
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL plan", run.output)
        self.assertTrue("--pi-dsn" in run.stderr or "pi_dsn" in run.stderr, run.output)


if __name__ == "__main__":
    unittest.main()
