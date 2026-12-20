"""merge3 export, ledger, plan, apply and verify against real Postgres servers in Docker.

Three postgres:16-alpine servers (B, P, H), each with database `app`, plus H2, a second
copy of H for the concurrent-edit case. They sit on a user-defined network that merge3's
tool containers join through MERGE3_DOCKER_NETWORK. `docker` on merge3's PATH is a
pass-through that records argv and runs the real binary, so the test can check that the
password never travels in argv. Skipped when Docker is unavailable.

merge3 refuses a DSN carrying a password on its own argv, so every DSN reaches it as `env:NAME`
(the env var set in the environment merge3 runs with) or through a `--config` file. T is a fifth
server with trust auth, for a password-less DSN on argv. The `g_*` databases hold the cascade-guard
scenarios, one database per scenario because a failure rolls back a whole database.

Expected decisions are worked out by hand from the edits below, not read from merge3.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import time
import unittest
import uuid
from typing import Dict, List, Mapping, Optional, Tuple

from merge3_harness import (DECISIONS, Run, Scratch, merge3, parse_table, read_jsonl, read_summary,
                            read_tsv, staging_dirs, tree_snapshot)

IMAGE = os.environ.get("MERGE3_TEST_PG_IMAGE", "postgres:16-alpine")
DOCKER = shutil.which("docker")
TABLES = ("parent", "child", "pair", "gen", "loose", "ex", "drift")
SEQUENCES = ("parent_id_seq", "child_id_seq")
EXCLUDE = "app.public.ex.touched"

SCHEMA = """
create table parent (id serial primary key, name text not null, note text);
create table child (id serial primary key, parent_id int not null references parent(id), label text not null);
create table pair (a int not null, b text not null, val text, primary key (a, b));
create table gen (id int primary key, x int not null, y int not null,
                  total int generated always as (x + y) stored);
create table loose (v text, w int);
create table ex (id int primary key, payload text not null, touched timestamptz);
"""
# A second database for an excluded column that is NOT NULL, kept apart so a failure there
# cannot mask the main scenario's apply.
STAMPED_EXCLUDE = "app2.public.stamped.touched"
STAMPED_SEED = """
create table stamped (id int primary key, payload text not null, touched timestamptz not null);
insert into stamped values (1, 's1', '2026-01-01T00:00:00Z'), (2, 's2', '2026-01-01T00:00:00Z');
"""
STAMPED_PI = "update stamped set payload = 's1-pi' where id = 1;"
STAMPED_LIVE = "update stamped set touched = '2026-06-01T00:00:00Z' where id = 2;"
IDENTITY_EXCLUDE = "app3.public.ident.id"
IDENTITY_SEED = """
create table ident (id int generated always as identity, code int primary key, v text not null);
insert into ident (code, v) values (1, 'i1'), (2, 'i2');
"""
IDENTITY_PI = "insert into ident (code, v) values (3, 'i3-pi');"
PREVIOUS_PLAN = "-- an earlier plan, still under review\nselect 1;\n"
DRIFT_BY_ID = "create table drift (id int not null, code int not null, v text, primary key (id));"
DRIFT_BY_CODE = "create table drift (id int not null, code int not null, v text, primary key (code));"
SEED = """
insert into parent (name) values ('p1'), ('p2'), ('p3'), ('p4'), ('p5'), ('p6');
insert into child (parent_id, label) values (1, 'c1'), (1, 'c2'), (2, 'c3'), (6, 'c4');
insert into pair values (1, 'a', 'v1'), (1, 'b', 'v2'), (2, 'a', 'v3'), (2, 'b', 'v4');
insert into gen (id, x, y) values (1, 1, 1), (2, 2, 2), (3, 3, 3);
insert into loose values ('l1', 1), ('l1', 1), ('l2', 2);
insert into ex values (1, 'e1', '2026-01-01T00:00:00Z'), (2, 'e2', '2026-01-01T00:00:00Z');
insert into drift values (1, 1, 'd1'), (2, 2, 'd2');
"""
PI_EDITS = """
update parent set name = 'p2-pi' where id = 2;
delete from parent where id = 3;
update parent set name = 'p4-pi' where id = 4;
delete from parent where id = 5;
update parent set note = 'both' where id = 6;
insert into parent (name) values ('pi-new-7'), ('pi-new-8');
insert into child (parent_id, label) values (8, 'c5-pi');
delete from child where id = 4;
update pair set val = 'v1-pi' where a = 1 and b = 'a';
delete from pair where a = 2 and b = 'b';
insert into pair values (3, 'a', 'v5-pi');
update gen set x = 20 where id = 2;
insert into gen (id, x, y) values (4, 4, 40);
insert into loose values ('l3-pi', 3);
update ex set payload = 'e1-pi' where id = 1;
update drift set v = 'd1-pi' where id = 1;
"""
LIVE_EDITS = """
update parent set note = 'live' where id = 1;
update parent set name = 'p4-live' where id = 4;
update parent set note = 'live-edit' where id = 5;
update parent set note = 'both' where id = 6;
insert into parent (name) values ('live-new-7');
update pair set val = 'v3-live' where a = 2 and b = 'a';
update gen set y = 30 where id = 3;
update ex set touched = '2026-06-01T00:00:00Z' where id = 2;
"""

# Worked out from PI_EDITS and LIVE_EDITS against SEED, key by key.
EXPECTED_DECISIONS: Dict[str, Dict[str, str]] = {
    "public.parent": {"[1]": "unchanged", "[2]": "pi-change", "[3]": "pi-delete", "[4]": "conflict",
                      "[5]": "conflict", "[6]": "unchanged", "[7]": "collision", "[8]": "pi-change"},
    "public.child": {"[1]": "unchanged", "[2]": "unchanged", "[3]": "unchanged", "[4]": "pi-delete",
                     "[5]": "pi-change"},
    "public.pair": {'[1, "a"]': "pi-change", '[1, "b"]': "unchanged", '[2, "a"]': "unchanged",
                    '[2, "b"]': "pi-delete", '[3, "a"]': "pi-change"},
    "public.gen": {"[1]": "unchanged", "[2]": "pi-change", "[3]": "unchanged", "[4]": "pi-change"},
    "public.ex": {"[1]": "pi-change", "[2]": "unchanged"},
    "public.drift": {"[1]": "unknown", "[2]": "unknown"},
}

GUARD_PARENT = "create table parent (id int primary key, name text not null);"
# db -> (schema, seed, Pi edits, live edits); each a cascade-guard scenario of its own.
GUARD_SCENARIOS: Dict[str, Tuple[str, str, str, str]] = {
    # An H-only child of a parent the plan deletes, ON DELETE CASCADE; a pi-change rides along.
    "g_cascade": (
        GUARD_PARENT + "create table kid (id int primary key, parent_id int not null "
                       "references parent(id) on delete cascade, label text not null);",
        "insert into parent values (1, 'p1'), (2, 'p2');",
        "update parent set name = 'p1-pi' where id = 1; delete from parent where id = 2;",
        "insert into kid values (10, 2, 'h-only');",
    ),
    # The plan deletes the child too; an H-only child of a parent the plan keeps.
    "g_cascade_ok": (
        GUARD_PARENT + "create table kid (id int primary key, parent_id int not null "
                       "references parent(id) on delete cascade, label text not null);",
        "insert into parent values (1, 'p1'), (2, 'p2'); insert into kid values (10, 2, 'k10');",
        "delete from kid where id = 10; delete from parent where id = 2;",
        "insert into kid values (11, 1, 'h-only');",
    ),
    "g_setnull": (
        GUARD_PARENT + "create table kid (id int primary key, parent_id int "
                       "references parent(id) on delete set null, label text not null);",
        "insert into parent values (1, 'p1'), (2, 'p2');",
        "delete from parent where id = 2;",
        "insert into kid values (10, 2, 'h-only');",
    ),
    "g_setdefault": (
        GUARD_PARENT + "create table kid (id int primary key, parent_id int not null default 1 "
                       "references parent(id) on delete set default, label text not null);",
        "insert into parent values (1, 'p1'), (2, 'p2');",
        "delete from parent where id = 2;",
        "insert into kid values (10, 2, 'h-only');",
    ),
    # NO ACTION and RESTRICT dependents everywhere except on the rows the plan deletes.
    "g_noaction_ok": (
        GUARD_PARENT + "create table kid_na (id int primary key, parent_id int not null references parent(id));"
                       "create table kid_r (id int primary key, parent_id int not null "
                       "references parent(id) on delete restrict);",
        "insert into parent values (1, 'p1'), (2, 'p2'), (3, 'p3');"
        "insert into kid_na values (20, 1), (22, 3); insert into kid_r values (30, 1);",
        "delete from kid_na where id = 22; delete from parent where id in (2, 3);",
        "insert into kid_na values (21, 1); insert into kid_r values (31, 1);",
    ),
    # H-only NO ACTION and RESTRICT dependents of the deleted parent: Postgres refuses, not the guard.
    "g_noaction_blocked": (
        GUARD_PARENT + "create table kid_na (id int primary key, parent_id int not null references parent(id));"
                       "create table kid_r (id int primary key, parent_id int not null "
                       "references parent(id) on delete restrict);",
        "insert into parent values (1, 'p1'), (2, 'p2');",
        "delete from parent where id = 2;",
        "insert into kid_na values (21, 2); insert into kid_r values (31, 2);",
    ),
}
# Worked out from each scenario's edits; keys absent here are unchanged.
GUARD_DECISIONS: Dict[str, Dict[str, Dict[str, str]]] = {
    "g_cascade": {"public.parent": {"[1]": "pi-change", "[2]": "pi-delete"}, "public.kid": {}},
    "g_cascade_ok": {"public.parent": {"[2]": "pi-delete"}, "public.kid": {"[10]": "pi-delete"}},
    "g_setnull": {"public.parent": {"[2]": "pi-delete"}, "public.kid": {}},
    "g_setdefault": {"public.parent": {"[2]": "pi-delete"}, "public.kid": {}},
    "g_noaction_ok": {"public.parent": {"[2]": "pi-delete", "[3]": "pi-delete"},
                      "public.kid_na": {"[22]": "pi-delete"}, "public.kid_r": {}},
    "g_noaction_blocked": {"public.parent": {"[2]": "pi-delete"}, "public.kid_na": {}, "public.kid_r": {}},
}
GUARD_MARKER = "-- merge3:guard"
CASCADE_MESSAGE = re.compile(r"would cascade-delete rows of(.*?)that the plan does not delete", re.DOTALL)

# Runs refused for a password on argv: run name -> the flag that carried it.
REFUSALS: Dict[str, str] = {
    "refuse-export-pg-uri": "--pg",
    "refuse-export-pg-keyword": "--pg",
    "refuse-export-pg-query": "--pg",
    "refuse-plan-pi": "--pi-dsn",
    "refuse-plan-candidate": "--candidate-dsn",
    "refuse-apply-candidate": "--candidate-dsn",
}
UNSET_VAR = "MERGE3_TEST_NEVER_SET_DSN"
EMPTY_VAR = "MERGE3_TEST_EMPTY_DSN"


def canonical_key(text: str) -> str:
    return json.dumps(json.loads(text))


def docker(*args: str, stdin: Optional[str] = None, check: bool = True) -> subprocess.CompletedProcess[str]:
    assert DOCKER is not None
    return subprocess.run([DOCKER, *args], input=stdin, capture_output=True, text=True, check=check,
                          timeout=600)


def docker_usable() -> bool:
    if DOCKER is None or os.environ.get("MERGE3_TEST_SKIP_DOCKER"):
        return False
    try:
        return docker("info", check=False).returncode == 0
    except (OSError, subprocess.TimeoutExpired):
        return False


@unittest.skipUnless(docker_usable(), "Docker is not available")
class PostgresMerge(unittest.TestCase):
    scratch: Scratch
    network: str
    containers: Dict[str, str]
    password: str
    env: Dict[str, str]
    argv_log: Path
    runs: Dict[str, Run]
    snapshots: Dict[str, Dict[str, List[str]]]
    sequences: Dict[str, Dict[str, str]]
    after_merge_inserts: Dict[str, subprocess.CompletedProcess[str]]
    dir: Path
    unexcluded: Path
    ledger: Path
    plan_file: Path
    race_plan: Path
    stamped_dir: Path
    stamped_plan: Path
    only_dir: Path
    nowhere_dir: Path
    failed_plan: Path
    kept_plan: Path
    identity_dir: Path
    identity_plan: Path
    refs: Dict[str, str]
    config_dir: Path
    config_plan: Path
    refused_out: Dict[str, Path]
    kept_export: Path
    dir_snapshots: Dict[str, Dict[str, Tuple[str, bytes, int]]]
    guard_dir: Path
    guard_plans: Dict[str, Path]
    guard_before: Dict[str, Dict[str, List[str]]]
    guard_after: Dict[str, Dict[str, List[str]]]
    unguarded_plan: Path

    # --- Docker plumbing -------------------------------------------------------------------------

    @classmethod
    def psql(cls, role: str, sql: str, check: bool = True, db: str = "app") -> subprocess.CompletedProcess[str]:
        return docker("exec", "-i", cls.containers[role], "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1",
                      "-U", "postgres", "-d", db, "-At", "-f", "-", stdin=sql, check=check)

    @classmethod
    def query(cls, role: str, sql: str, db: str = "app") -> List[str]:
        return [line for line in cls.psql(role, sql, db=db).stdout.splitlines() if line]

    @classmethod
    def dsn(cls, role: str, db: str = "app") -> str:
        """The literal DSN, password included: only for config files and the argv-refusal runs."""
        return f"postgresql://postgres:{cls.password}@{cls.containers[role]}:5432/{db}"

    @classmethod
    def ref(cls, role: str, db: str = "app") -> str:
        """`env:NAME` for the role's DSN, NAME set in the environment merge3 runs with."""
        name = f"MERGE3_TEST_DSN_{role.upper()}_{db.upper()}"
        cls.env[name] = cls.dsn(role, db)
        return f"env:{name}"

    @classmethod
    def config(cls, name: str, values: Mapping[str, str]) -> Path:
        path = cls.config_dir / f"{name}.json"
        path.write_text(json.dumps(dict(values)))
        path.chmod(0o600)
        return path

    @classmethod
    def guard_snapshot(cls, db: str) -> Dict[str, List[str]]:
        tables = cls.query("h", "select tablename from pg_tables where schemaname = 'public' order by 1;", db=db)
        return {table: cls.query("h", f"select row_to_json(t)::text from {table} t order by 1;", db=db)
                for table in tables}

    @classmethod
    def wait_ready(cls, role: str) -> None:
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            probe = docker("exec", cls.containers[role], "pg_isready", "-h", "127.0.0.1", "-U", "postgres",
                           "-d", "app", check=False)
            if probe.returncode == 0:
                return
            time.sleep(0.5)
        raise RuntimeError(f"{role} never became ready: {docker('logs', cls.containers[role], check=False).stderr}")

    @classmethod
    def snapshot(cls, role: str) -> Dict[str, List[str]]:
        return {table: cls.query(role, f"select row_to_json(t)::text from {table} t order by 1;")
                for table in TABLES}

    @classmethod
    def sequence_state(cls, role: str) -> Dict[str, str]:
        return {seq: cls.query(role, f"select last_value || ':' || is_called from {seq};")[0]
                for seq in SEQUENCES}

    @classmethod
    def invoke(cls, name: str, *args: str) -> Run:
        result = merge3(*args, env=cls.env)
        cls.runs[name] = result
        return result

    @classmethod
    def export(cls, name: str, label: str, role: str, out: Path, *extra: str, db: str = "app") -> Run:
        return cls.invoke(name, "export", "--label", label, "--out", str(out), "--pg", cls.ref(role, db),
                          "--pg-db", db, "--tool-image-pg", IMAGE, *extra)

    # --- the whole pipeline, run once ------------------------------------------------------------

    @classmethod
    def setUpClass(cls) -> None:
        cls.scratch = Scratch()
        cls.addClassCleanup(cls.scratch.cleanup)
        suffix = uuid.uuid4().hex[:8]
        cls.network = f"merge3-test-{suffix}"
        cls.containers = {role: f"merge3-test-{suffix}-{role}" for role in ("b", "p", "h", "h2", "t")}
        cls.password = f"pw{uuid.uuid4().hex}"
        cls.runs = {}
        cls.snapshots = {}
        cls.sequences = {}
        cls.refused_out = {}
        cls.dir_snapshots = {}
        cls.guard_plans = {}
        cls.guard_before = {}
        cls.guard_after = {}

        if docker("image", "inspect", IMAGE, check=False).returncode != 0:
            docker("pull", IMAGE)
        docker("network", "create", cls.network)
        cls.addClassCleanup(docker, "network", "rm", cls.network, check=False)
        for role, container in cls.containers.items():
            cls.addClassCleanup(docker, "rm", "-f", "-v", container, check=False)
            trust = ["-e", "POSTGRES_HOST_AUTH_METHOD=trust"] if role == "t" else []
            subprocess.run([str(DOCKER), "run", "-d", "--name", container, "--network", cls.network,
                            "-e", "POSTGRES_PASSWORD", "-e", "POSTGRES_DB=app", *trust, IMAGE],
                           env={**os.environ, "POSTGRES_PASSWORD": cls.password},
                           capture_output=True, text=True, check=True, timeout=600)
        for role in cls.containers:
            cls.wait_ready(role)

        cls.psql("b", SCHEMA + DRIFT_BY_ID + SEED)
        cls.psql("p", SCHEMA + DRIFT_BY_ID + SEED + PI_EDITS)
        for role in ("h", "h2"):
            cls.psql(role, SCHEMA + DRIFT_BY_CODE + SEED + LIVE_EDITS)
        cls.psql("t", SCHEMA + DRIFT_BY_ID + SEED)

        shim_dir = cls.scratch.path("shim")
        shim_dir.mkdir()
        cls.argv_log = cls.scratch.path("docker-argv.log")
        shim = shim_dir / "docker"
        shim.write_text(f'#!/bin/sh\nprintf "%s\\n" "$*" >> "{cls.argv_log}"\nexec "{DOCKER}" "$@"\n')
        shim.chmod(0o755)
        cls.env = {**os.environ, "PATH": f"{shim_dir}{os.pathsep}{os.environ.get('PATH', '')}",
                   "MERGE3_DOCKER_NETWORK": cls.network, EMPTY_VAR: ""}
        cls.env.pop(UNSET_VAR, None)
        cls.config_dir = cls.scratch.path("config")
        cls.config_dir.mkdir()

        cls.dir = cls.scratch.path("dir")
        cls.export("export-B", "B", "b", cls.dir, "--exclude", EXCLUDE)
        cls.export("export-P", "P", "p", cls.dir, "--exclude", EXCLUDE)
        cls.export("export-H", "H", "h", cls.dir, "--exclude", EXCLUDE)
        cls.unexcluded = cls.scratch.path("unexcluded")
        cls.export("export-B-unexcluded", "B", "b", cls.unexcluded)
        cls.export("export-H-unexcluded", "H", "h", cls.unexcluded)
        cls.ledger = cls.dir / "ledger"
        cls.invoke("ledger", "ledger", str(cls.dir))

        cls.plan_file = cls.scratch.path("merge.sql")
        cls.snapshots["h-before-plan"] = cls.snapshot("h")
        cls.sequences["h-before-plan"] = cls.sequence_state("h")
        cls.invoke("plan", "plan", str(cls.ledger), "--pi-dsn", cls.ref("p"), "--candidate-dsn", cls.ref("h"),
                "--out", str(cls.plan_file), "--tool-image-pg", IMAGE)
        cls.snapshots["h-after-plan"] = cls.snapshot("h")
        cls.sequences["h-after-plan"] = cls.sequence_state("h")

        cls.secrets_and_config_runs()

        cls.invoke("apply-dry", "apply", str(cls.plan_file), "--candidate-dsn", cls.ref("h"),
                "--tool-image-pg", IMAGE)
        cls.snapshots["h-after-dry-apply"] = cls.snapshot("h")
        cls.sequences["h-after-dry-apply"] = cls.sequence_state("h")

        cls.invoke("apply", "apply", str(cls.plan_file), "--candidate-dsn", cls.ref("h"), "--execute",
                "--tool-image-pg", IMAGE)
        cls.snapshots["h-after-apply"] = cls.snapshot("h")
        cls.snapshots["p"] = cls.snapshot("p")

        cls.invoke("reapply", "apply", str(cls.plan_file), "--candidate-dsn", cls.ref("h"), "--execute",
                "--tool-image-pg", IMAGE)
        cls.snapshots["h-after-reapply"] = cls.snapshot("h")

        cls.export("export-C", "C", "h", cls.dir, "--exclude", EXCLUDE)
        cls.invoke("verify", "verify", str(cls.dir), str(cls.ledger), "--label", "C")

        cls.after_merge_inserts = {
            "parent": cls.psql("h", "insert into parent (name) values ('after-merge') returning id;", check=False),
            "child": cls.psql("h", "insert into child (parent_id, label) values (1, 'after-merge') returning id;",
                              check=False),
        }

        cls.race_plan = cls.scratch.path("merge-h2.sql")
        cls.invoke("plan-h2", "plan", str(cls.ledger), "--pi-dsn", cls.ref("p"), "--candidate-dsn", cls.ref("h2"),
                "--out", str(cls.race_plan), "--tool-image-pg", IMAGE)
        cls.psql("h2", "update pair set val = 'v1-raced' where a = 1 and b = 'a';")
        cls.snapshots["h2-after-race-edit"] = cls.snapshot("h2")
        cls.invoke("apply-h2", "apply", str(cls.race_plan), "--candidate-dsn", cls.ref("h2"), "--execute",
                "--tool-image-pg", IMAGE)
        cls.snapshots["h2-after-apply"] = cls.snapshot("h2")

        for role, edits in (("b", ""), ("p", STAMPED_PI), ("h", STAMPED_LIVE)):
            cls.psql(role, "create database app2;")
            cls.psql(role, STAMPED_SEED + edits, db="app2")
        cls.stamped_dir = cls.scratch.path("stamped")
        for label in "BPH":
            cls.export(f"stamped-export-{label}", label, label.lower(), cls.stamped_dir,
                       "--exclude", STAMPED_EXCLUDE, db="app2")
        cls.invoke("stamped-ledger", "ledger", str(cls.stamped_dir))
        cls.stamped_plan = cls.scratch.path("stamped.sql")
        cls.invoke("stamped-plan", "plan", str(cls.stamped_dir / "ledger"), "--pi-dsn", cls.ref("p", "app2"),
                   "--candidate-dsn", cls.ref("h", "app2"), "--out", str(cls.stamped_plan),
                   "--tool-image-pg", IMAGE)
        wrong_candidate = cls.config("stamped-apply-wrong-candidate", {
            "candidate_dsn": f"postgresql://postgres:not-{cls.password}@{cls.containers['h']}:5432/app2",
            "tool_image_pg": IMAGE})
        cls.invoke("stamped-apply", "apply", str(cls.stamped_plan), "--config", str(wrong_candidate),
                   "--candidate-dsn", cls.ref("h", "app2"), "--execute")

        # --pg-db across several servers: `only_b` exists on B alone.
        cls.psql("b", "create database only_b;")
        cls.psql("b", "create table t (id int primary key, v text); insert into t values (1, 'x');", db="only_b")
        cls.only_dir = cls.scratch.path("only")
        cls.invoke("export-db-on-one-server", "export", "--label", "B", "--out", str(cls.only_dir),
                   "--pg", cls.ref("b"), "--pg", cls.ref("h2"), "--pg-db", "only_b", "--tool-image-pg", IMAGE)
        cls.nowhere_dir = cls.scratch.path("nowhere")
        cls.invoke("export-db-on-no-server", "export", "--label", "B", "--out", str(cls.nowhere_dir),
                   "--pg", cls.ref("b"), "--pg", cls.ref("h2"), "--pg-db", "not_anywhere", "--tool-image-pg", IMAGE)
        cls.kept_export = cls.scratch.path("kept-export")
        cls.export("export-kept-first", "B", "b", cls.kept_export, "--exclude", EXCLUDE)
        cls.dir_snapshots["kept-before"] = tree_snapshot(cls.kept_export / "B")
        cls.invoke("export-nowhere-over-previous", "export", "--label", "B", "--out", str(cls.kept_export),
                   "--pg", cls.ref("b"), "--pg-db", "not_anywhere", "--tool-image-pg", IMAGE)
        cls.dir_snapshots["kept-after"] = tree_snapshot(cls.kept_export / "B")

        # A plan whose Pi side cannot be read: nothing may be published at --out.
        cls.env["MERGE3_TEST_WRONG_PI"] = f"postgresql://postgres:not-{cls.password}@{cls.containers['p']}:5432/app"
        wrong_pi = "env:MERGE3_TEST_WRONG_PI"
        cls.failed_plan = cls.scratch.path("failed.sql")
        cls.invoke("plan-fails", "plan", str(cls.ledger), "--pi-dsn", wrong_pi, "--candidate-dsn", cls.ref("h"),
                   "--out", str(cls.failed_plan), "--tool-image-pg", IMAGE)
        cls.kept_plan = cls.scratch.path("kept.sql")
        cls.kept_plan.write_text(PREVIOUS_PLAN)
        cls.kept_plan.chmod(0o600)
        cls.invoke("plan-fails-over-previous", "plan", str(cls.ledger), "--pi-dsn", wrong_pi,
                   "--candidate-dsn", cls.ref("h"), "--out", str(cls.kept_plan), "--tool-image-pg", IMAGE)

        # An excluded GENERATED ALWAYS identity column, inserted for a Pi-added row.
        for role, edits in (("b", ""), ("p", IDENTITY_PI), ("h", "")):
            cls.psql(role, "create database app3;")
            cls.psql(role, IDENTITY_SEED + edits, db="app3")
        cls.identity_dir = cls.scratch.path("identity")
        for label in "BPH":
            cls.export(f"identity-export-{label}", label, label.lower(), cls.identity_dir,
                       "--exclude", IDENTITY_EXCLUDE, db="app3")
        cls.invoke("identity-ledger", "ledger", str(cls.identity_dir))
        cls.identity_plan = cls.scratch.path("identity.sql")
        cls.invoke("identity-plan", "plan", str(cls.identity_dir / "ledger"), "--pi-dsn", cls.ref("p", "app3"),
                   "--candidate-dsn", cls.ref("h", "app3"), "--out", str(cls.identity_plan),
                   "--tool-image-pg", IMAGE)
        identity_config = cls.config("identity-apply", {"candidate_dsn": cls.dsn("h", "app3"), "tool_image_pg": IMAGE})
        cls.invoke("identity-apply", "apply", str(cls.identity_plan), "--config", str(identity_config), "--execute")

        cls.guard_runs()

    @classmethod
    def secrets_and_config_runs(cls) -> None:
        """Runs against the main ledger and plan, after `plan` and before any apply touches H."""
        cls.config_plan = cls.scratch.path("merge-config.sql")
        cls.invoke("plan-config", "plan", str(cls.ledger), "--config", str(cls.config("plan", {
            "pi_dsn": cls.dsn("p"), "candidate_dsn": cls.dsn("h"), "tool_image_pg": IMAGE})),
            "--out", str(cls.config_plan))
        cls.invoke("plan-config-env", "plan", str(cls.ledger), "--config", str(cls.config("plan-env", {
            "pi_dsn": cls.ref("p"), "candidate_dsn": cls.ref("h"), "tool_image_pg": IMAGE})),
            "--out", str(cls.scratch.path("merge-config-env.sql")))
        wrong_pi = cls.config("plan-wrong-pi", {
            "pi_dsn": f"postgresql://postgres:not-{cls.password}@{cls.containers['p']}:5432/app",
            "candidate_dsn": cls.dsn("h"), "tool_image_pg": IMAGE})
        cls.invoke("plan-config-wrong-pi", "plan", str(cls.ledger), "--config", str(wrong_pi),
                   "--out", str(cls.scratch.path("merge-config-wrong.sql")))
        cls.invoke("plan-config-overridden", "plan", str(cls.ledger), "--config", str(wrong_pi),
                   "--pi-dsn", cls.ref("p"), "--out", str(cls.scratch.path("merge-config-overridden.sql")))
        cls.refused_out["plan-config-missing-candidate"] = cls.scratch.path("merge-no-candidate.sql")
        cls.invoke("plan-config-missing-candidate", "plan", str(cls.ledger), "--config", str(cls.config(
            "plan-no-candidate", {"pi_dsn": cls.dsn("p"), "tool_image_pg": IMAGE})),
            "--out", str(cls.refused_out["plan-config-missing-candidate"]))
        cls.refused_out["plan-config-unset-env"] = cls.scratch.path("merge-unset-env.sql")
        cls.invoke("plan-config-unset-env", "plan", str(cls.ledger), "--config", str(cls.config(
            "plan-unset-env", {"pi_dsn": cls.dsn("p"), "candidate_dsn": f"env:{UNSET_VAR}", "tool_image_pg": IMAGE})),
            "--out", str(cls.refused_out["plan-config-unset-env"]))
        cls.refused_out["plan-argv-unset-env"] = cls.scratch.path("merge-argv-unset.sql")
        cls.invoke("plan-argv-unset-env", "plan", str(cls.ledger), "--pi-dsn", f"env:{UNSET_VAR}",
                   "--candidate-dsn", cls.ref("h"), "--out", str(cls.refused_out["plan-argv-unset-env"]),
                   "--tool-image-pg", IMAGE)

        host, password = cls.containers["b"], cls.password
        for name, value in (("refuse-export-pg-uri", cls.dsn("b")),
                            ("refuse-export-pg-keyword",
                             f"host={host} port=5432 user=postgres password={password} dbname=app"),
                            ("refuse-export-pg-query", f"postgresql://postgres@{host}:5432/app?password={password}")):
            cls.refused_out[name] = cls.scratch.path(f"out-{name}")
            cls.invoke(name, "export", "--label", "B", "--out", str(cls.refused_out[name]), "--pg", value,
                       "--pg-db", "app", "--tool-image-pg", IMAGE)
        cls.refused_out["refuse-plan-pi"] = cls.scratch.path("refused-pi.sql")
        cls.invoke("refuse-plan-pi", "plan", str(cls.ledger), "--pi-dsn", cls.dsn("p"), "--candidate-dsn",
                   cls.ref("h"), "--out", str(cls.refused_out["refuse-plan-pi"]), "--tool-image-pg", IMAGE)
        cls.refused_out["refuse-plan-candidate"] = cls.scratch.path("refused-candidate.sql")
        cls.invoke("refuse-plan-candidate", "plan", str(cls.ledger), "--pi-dsn", cls.ref("p"), "--candidate-dsn",
                   cls.dsn("h"), "--out", str(cls.refused_out["refuse-plan-candidate"]), "--tool-image-pg", IMAGE)

        cls.snapshots["h-before-refused-apply"] = cls.snapshot("h")
        cls.invoke("refuse-apply-candidate", "apply", str(cls.plan_file), "--candidate-dsn", cls.dsn("h"),
                   "--execute", "--tool-image-pg", IMAGE)
        cls.invoke("apply-empty-env", "apply", str(cls.plan_file), "--candidate-dsn", f"env:{EMPTY_VAR}",
                   "--execute", "--tool-image-pg", IMAGE)
        cls.invoke("apply-config-missing-candidate", "apply", str(cls.plan_file), "--config",
                   str(cls.config("apply-no-candidate", {"tool_image_pg": IMAGE})), "--execute")
        cls.invoke("apply-config-dry", "apply", str(cls.plan_file), "--config",
                   str(cls.config("apply-dry", {"candidate_dsn": cls.dsn("h"), "tool_image_pg": IMAGE})))
        cls.snapshots["h-after-refused-apply"] = cls.snapshot("h")

        cls.refused_out["export-no-password"] = cls.scratch.path("trust")
        cls.invoke("export-no-password", "export", "--label", "B", "--out", str(cls.refused_out["export-no-password"]),
                   "--pg", f"postgresql://postgres@{cls.containers['t']}:5432/app", "--pg-db", "app",
                   "--tool-image-pg", IMAGE)

    @classmethod
    def guard_runs(cls) -> None:
        cls.guard_dir = cls.scratch.path("guard")
        for db, (schema, seed, pi, live) in GUARD_SCENARIOS.items():
            for role, edits in (("b", ""), ("p", pi), ("h", live)):
                cls.psql(role, f"create database {db};")
                cls.psql(role, schema + seed + edits, db=db)
            out = cls.guard_dir / db
            for label in "BPH":
                cls.export(f"{db}-export-{label}", label, label.lower(), out, db=db)
            cls.invoke(f"{db}-ledger", "ledger", str(out))
            plan = cls.guard_dir / f"{db}.sql"
            cls.guard_plans[db] = plan
            cls.invoke(f"{db}-plan", "plan", str(out / "ledger"), "--pi-dsn", cls.ref("p", db),
                       "--candidate-dsn", cls.ref("h", db), "--out", str(plan), "--tool-image-pg", IMAGE)
            cls.guard_before[db] = cls.guard_snapshot(db)
            if db == "g_cascade_ok":
                cls.unguarded_runs(db, plan)
            cls.invoke(f"{db}-apply", "apply", str(plan), "--candidate-dsn", cls.ref("h", db), "--execute",
                       "--tool-image-pg", IMAGE)
            cls.guard_after[db] = cls.guard_snapshot(db)

    @classmethod
    def unguarded_runs(cls, db: str, plan: Path) -> None:
        """The same plan with its guard marker lines removed, as an older merge3 would have written it."""
        cls.unguarded_plan = cls.guard_dir / f"{db}-unguarded.sql"
        if not plan.is_file():
            return
        lines = plan.read_text().splitlines(keepends=True)
        cls.unguarded_plan.write_text("".join(line for line in lines if not line.startswith(GUARD_MARKER)))
        cls.unguarded_plan.chmod(0o600)
        cls.invoke("unguarded-apply-dry", "apply", str(cls.unguarded_plan), "--candidate-dsn", cls.ref("h", db),
                   "--tool-image-pg", IMAGE)
        cls.invoke("unguarded-apply", "apply", str(cls.unguarded_plan), "--candidate-dsn", cls.ref("h", db),
                   "--execute", "--tool-image-pg", IMAGE)
        cls.guard_before[f"{db}-after-unguarded"] = cls.guard_snapshot(db)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.doClassCleanups()

    # --- helpers ----------------------------------------------------------------------------------

    def assert_passed(self, name: str) -> Run:
        run = self.runs[name]
        self.assertEqual(run.status, 0, run.output)
        self.assertEqual(run.last_stdout_line, f"RESULT PASS {run.args[0]}", run.output)
        return run

    def manifest(self, root: Path, label: str) -> Dict[str, Dict[str, object]]:
        datasets = json.loads((root / label / "manifest.json").read_text())["datasets"]
        self.assertIsInstance(datasets, dict)
        return datasets

    def hashes(self, root: Path, label: str, table: str) -> Dict[str, str]:
        return {canonical_key(k): v for k, v in read_tsv(root / label / "pg" / "app" / f"{table}.tsv")}

    def row(self, role: str, table: str, key_columns: List[str], key: str) -> List[str]:
        literal = key.replace("'", "''")
        columns = ", ".join(key_columns)
        return self.query(role, f"select row_to_json(t)::text from {table} t "
                                f"where jsonb_build_array({columns}) = '{literal}'::jsonb;")

    def row_dict(self, role: str, sql: str) -> Dict[str, object]:
        rows = self.query(role, sql)
        self.assertEqual(len(rows), 1, rows)
        value = json.loads(rows[0])
        self.assertIsInstance(value, dict)
        return value

    # --- export -----------------------------------------------------------------------------------

    def test_every_export_passes(self) -> None:
        for name in ("export-B", "export-P", "export-H", "export-C", "export-B-unexcluded",
                     "export-H-unexcluded"):
            with self.subTest(export=name):
                self.assert_passed(name)

    def test_tables_become_pg_app_schema_table_datasets(self) -> None:
        self.assert_passed("export-B")
        self.assertEqual({k for k in self.manifest(self.dir, "B") if k.startswith("pg/app/")},
                         {f"pg/app/public.{t}" for t in TABLES})

    def test_a_table_without_any_key_is_nokey_and_has_no_tsv(self) -> None:
        self.assert_passed("export-B")
        entry = self.manifest(self.dir, "B")["pg/app/public.loose"]
        self.assertIs(entry.get("nokey"), True)
        self.assertFalse((self.dir / "B" / "pg" / "app" / "public.loose.tsv").exists())

    def test_keyed_tables_are_not_nokey(self) -> None:
        manifest = self.manifest(self.dir, "B")
        for table in ("parent", "child", "pair", "gen", "ex", "drift"):
            with self.subTest(table=table):
                self.assertNotEqual(manifest[f"pg/app/public.{table}"].get("nokey"), True)

    def test_manifest_records_key_columns(self) -> None:
        manifest = self.manifest(self.dir, "B")
        self.assertEqual(manifest["pg/app/public.pair"]["key_columns"], ["a", "b"])
        self.assertEqual(manifest["pg/app/public.parent"]["key_columns"], ["id"])
        self.assertEqual(self.manifest(self.dir, "H")["pg/app/public.drift"]["key_columns"], ["code"])

    def test_manifest_row_counts_match_the_tables(self) -> None:
        manifest = self.manifest(self.dir, "B")
        for table, count in (("parent", 6), ("child", 4), ("pair", 4), ("gen", 3), ("ex", 2), ("drift", 2)):
            with self.subTest(table=table):
                self.assertEqual(manifest[f"pg/app/public.{table}"]["rows"], count)
                self.assertEqual(len(self.hashes(self.dir, "B", f"public.{table}")), count)

    def test_tsv_keys_are_json_arrays_of_the_primary_key(self) -> None:
        self.assertEqual(set(self.hashes(self.dir, "B", "public.pair")),
                         {canonical_key(k) for k in ('[1, "a"]', '[1, "b"]', '[2, "a"]', '[2, "b"]')})

    def test_tsv_keys_are_in_byte_order(self) -> None:
        for label in "BPH":
            for table in ("parent", "child", "pair", "gen", "ex", "drift"):
                with self.subTest(label=label, table=table):
                    keys = [k for k, _ in read_tsv(self.dir / label / "pg" / "app" / f"public.{table}.tsv")]
                    self.assertEqual(keys, sorted(keys, key=lambda k: k.encode()))

    def test_generated_columns_are_excluded_automatically(self) -> None:
        self.assertIn("total", self.manifest(self.dir, "B")["pg/app/public.gen"]["excluded_columns"])

    def test_exclude_is_recorded_in_the_manifest(self) -> None:
        self.assertIn("touched", self.manifest(self.dir, "B")["pg/app/public.ex"]["excluded_columns"])

    def test_an_excluded_column_does_not_change_the_hash(self) -> None:
        self.assertEqual(self.hashes(self.dir, "B", "public.ex")["[2]"],
                         self.hashes(self.dir, "H", "public.ex")["[2]"])

    def test_without_the_exclude_the_same_edit_does_change_the_hash(self) -> None:
        self.assert_passed("export-H-unexcluded")
        self.assertNotEqual(self.hashes(self.unexcluded, "B", "public.ex")["[2]"],
                            self.hashes(self.unexcluded, "H", "public.ex")["[2]"])

    def test_identical_rows_in_different_databases_hash_identically(self) -> None:
        b, p, h = (self.hashes(self.dir, label, "public.pair") for label in "BPH")
        key = canonical_key('[1, "b"]')
        self.assertEqual(b[key], p[key])
        self.assertEqual(b[key], h[key])
        parent_p, parent_h = self.hashes(self.dir, "P", "public.parent"), self.hashes(self.dir, "H", "public.parent")
        self.assertEqual(parent_p["[6]"], parent_h["[6]"])

    def test_different_rows_hash_differently(self) -> None:
        b, p = self.hashes(self.dir, "B", "public.parent"), self.hashes(self.dir, "P", "public.parent")
        self.assertNotEqual(b["[2]"], p["[2]"])

    def test_no_password_or_dsn_is_written_or_printed(self) -> None:
        leaks = []
        for root in (self.dir, self.unexcluded, self.plan_file, self.race_plan):
            paths = [root] if root.is_file() else [p for p in root.rglob("*") if p.is_file()]
            for path in paths:
                text = path.read_text(errors="replace")
                if self.password in text or "postgresql://" in text:
                    leaks.append(str(path))
        for name, run in self.runs.items():
            if self.password in run.stdout + run.stderr:
                leaks.append(f"output of {name}")
        self.assertEqual(leaks, [])

    def test_password_never_travels_in_docker_argv(self) -> None:
        self.assertTrue(self.argv_log.exists(), "merge3 never ran docker through PATH")
        self.assertNotIn(self.password, self.argv_log.read_text())

    # --- ledger -----------------------------------------------------------------------------------

    def test_ledger_decides_every_key_as_worked_out_by_hand(self) -> None:
        self.assert_passed("ledger")
        mismatches = []
        for table, expected in EXPECTED_DECISIONS.items():
            written = {canonical_key(str(e["key"])): str(e["decision"])
                       for e in read_jsonl(self.ledger, "pg", "app", table)}
            for key, decision in expected.items():
                actual = written.get(canonical_key(key), "unchanged")
                if actual != decision:
                    mismatches.append(f"{table} {key}: expected {decision}, got {actual}")
            extra = set(written) - {canonical_key(k) for k in expected}
            if extra:
                mismatches.append(f"{table}: unexpected keys {sorted(extra)}")
        self.assertEqual(mismatches, [], "\n".join(mismatches))

    def test_ledger_summary_counts_each_table(self) -> None:
        summary = read_summary(self.ledger)
        for table, expected in EXPECTED_DECISIONS.items():
            with self.subTest(table=table):
                row = summary[f"pg/app/{table}"]
                for decision in DECISIONS:
                    self.assertEqual(row[decision], sum(1 for d in expected.values() if d == decision), decision)
                self.assertEqual(row["total_keys"], len(expected))

    # --- plan -------------------------------------------------------------------------------------

    def test_plan_passes_and_writes_sql(self) -> None:
        self.assert_passed("plan")
        self.assertTrue(self.plan_file.is_file())
        statements = [l for l in self.plan_file.read_text().splitlines() if l.strip() and not l.lstrip().startswith("--")]
        self.assertTrue(statements, "plan holds no SQL")

    def test_plan_changes_nothing_on_the_candidate(self) -> None:
        self.assertEqual(self.snapshots["h-after-plan"], self.snapshots["h-before-plan"])
        self.assertEqual(self.sequences["h-after-plan"], self.sequences["h-before-plan"])

    def test_collision_conflict_and_unknown_appear_only_as_comments(self) -> None:
        for line in self.plan_file.read_text().splitlines():
            if re.search(r"(?<!ON )\b(collision|conflict|unknown)\b", line, re.IGNORECASE):
                with self.subTest(line=line):
                    self.assertTrue(line.lstrip().startswith("--"), line)

    def test_plan_comments_count_collisions_conflicts_and_unknowns(self) -> None:
        comments = [l for l in self.plan_file.read_text().splitlines() if l.lstrip().startswith("--")]
        for word, count in (("collision", 1), ("conflict", 2), ("unknown", 2)):
            with self.subTest(decision=word):
                self.assertTrue(any(word in l and re.search(rf"(?<!\d){count}(?!\d)", l) for l in comments),
                                "\n".join(comments))

    # --- apply ------------------------------------------------------------------------------------

    def test_apply_without_execute_passes_and_changes_nothing(self) -> None:
        self.assert_passed("apply-dry")
        self.assertEqual(self.snapshots["h-after-dry-apply"], self.snapshots["h-before-plan"])
        self.assertEqual(self.sequences["h-after-dry-apply"], self.sequences["h-before-plan"])

    def test_apply_execute_passes(self) -> None:
        self.assert_passed("apply")

    def test_after_apply_every_pi_change_row_equals_pis_row(self) -> None:
        mismatches = []
        manifest = self.manifest(self.dir, "H")
        for table in EXPECTED_DECISIONS:
            columns = manifest[f"pg/app/{table}"]["key_columns"]
            self.assertIsInstance(columns, list)
            assert isinstance(columns, list)
            key_columns = [str(c) for c in columns]
            for entry in read_jsonl(self.ledger, "pg", "app", table):
                if entry["decision"] != "pi-change":
                    continue
                key = str(entry["key"])
                live, pi = self.row("h", table, key_columns, key), self.row("p", table, key_columns, key)
                if live != pi or len(pi) != 1:
                    mismatches.append(f"{table} {key}: H {live} vs P {pi}")
        self.assertEqual(mismatches, [], "\n".join(mismatches))

    def test_after_apply_the_hand_picked_pi_changes_hold(self) -> None:
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 2;")["name"], "p2-pi")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 8;")["name"], "pi-new-8")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from child t where id = 5;"),
                         {"id": 5, "parent_id": 8, "label": "c5-pi"})
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from pair t where a = 1 and b = 'a';")["val"],
                         "v1-pi")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from pair t where a = 3;")["val"], "v5-pi")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from gen t where id = 2;"),
                         {"id": 2, "x": 20, "y": 2, "total": 22})
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from gen t where id = 4;"),
                         {"id": 4, "x": 4, "y": 40, "total": 44})
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from ex t where id = 1;")["payload"], "e1-pi")

    def test_after_apply_every_pi_delete_row_is_gone(self) -> None:
        self.assertEqual(self.query("h", "select id from parent where id = 3;"), [])
        self.assertEqual(self.query("h", "select id from child where id = 4;"), [])
        self.assertEqual(self.query("h", "select a from pair where a = 2 and b = 'b';"), [])

    def test_after_apply_collision_and_conflict_rows_keep_live_values(self) -> None:
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 7;")["name"], "live-new-7")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 4;")["name"], "p4-live")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 5;"),
                         {"id": 5, "name": "p5", "note": "live-edit"})

    def test_after_apply_unchanged_and_unknown_rows_keep_live_values(self) -> None:
        before, after = self.snapshots["h-before-plan"], self.snapshots["h-after-apply"]
        for table in ("drift", "loose"):
            with self.subTest(table=table):
                self.assertEqual(after[table], before[table])
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from parent t where id = 1;")["note"], "live")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from pair t where a = 2 and b = 'a';")["val"],
                         "v3-live")
        self.assertEqual(self.row_dict("h", "select row_to_json(t) from gen t where id = 3;")["y"], 30)

    def test_inserting_through_the_serial_after_apply_does_not_collide(self) -> None:
        for table, result in self.after_merge_inserts.items():
            with self.subTest(table=table):
                self.assertEqual(result.returncode, 0, result.stderr)

    # --- re-apply ---------------------------------------------------------------------------------

    def test_reapplying_the_same_plan_fails(self) -> None:
        run = self.runs["reapply"]
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL apply", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)

    def test_reapplying_leaves_the_candidate_as_the_first_apply_left_it(self) -> None:
        self.assertEqual(self.snapshots["h-after-reapply"], self.snapshots["h-after-apply"])

    # --- concurrent edit --------------------------------------------------------------------------

    def test_race_plan_was_made(self) -> None:
        self.assert_passed("plan-h2")

    def test_apply_fails_when_a_planned_row_moved_after_the_plan(self) -> None:
        run = self.runs["apply-h2"]
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL apply", run.output)
        self.assertTrue(run.stderr.startswith("merge3: "), run.output)

    def test_a_moved_row_rolls_back_the_whole_databases_changes(self) -> None:
        self.assertEqual(self.snapshots["h2-after-apply"], self.snapshots["h2-after-race-edit"])

    # --- only show prints keys or hashes ---------------------------------------------------------

    def test_no_command_prints_a_hash(self) -> None:
        for name, run in self.runs.items():
            with self.subTest(run=name):
                self.assertIsNone(re.search(r"(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])", run.stdout + run.stderr),
                                  run.output)

    def test_a_failed_apply_does_not_print_the_key(self) -> None:
        run = self.runs["apply-h2"]
        self.assertNotIn('[1, "a"]', run.stdout + run.stderr, run.output)

    # --- excluded NOT NULL column ---------------------------------------------------------------

    def test_stamped_ledger_plans_one_pi_change(self) -> None:
        self.assert_passed("stamped-ledger")
        self.assertEqual({canonical_key(str(e["key"])): e["decision"]
                          for e in read_jsonl(self.stamped_dir / "ledger", "pg", "app2", "public.stamped")},
                         {"[1]": "pi-change"})

    def test_apply_passes_when_an_excluded_column_is_not_null(self) -> None:
        self.assert_passed("stamped-plan")
        self.assert_passed("stamped-apply")

    def test_apply_copies_pis_row_into_a_table_with_an_excluded_not_null_column(self) -> None:
        live = self.query("h", "select row_to_json(t)::text from stamped t where id = 1;", db="app2")
        pi = self.query("p", "select row_to_json(t)::text from stamped t where id = 1;", db="app2")
        self.assertEqual(live, pi)

    # --- --pg-db over several servers ----------------------------------------------------------

    def test_a_pg_db_on_only_one_of_several_servers_passes(self) -> None:
        self.assert_passed("export-db-on-one-server")
        self.assertIn("pg/only_b/public.t", self.manifest(self.only_dir, "B"))

    def test_a_pg_db_on_no_server_fails_naming_the_problem(self) -> None:
        run = self.runs["export-db-on-no-server"]
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, "RESULT FAIL export", run.output)
        self.assertIn("not on any server", run.stderr, run.output)

    def test_a_pg_db_on_no_server_leaves_no_manifest(self) -> None:
        self.assertFalse((self.nowhere_dir / "B" / "manifest.json").exists(), self.runs["export-db-on-no-server"].output)

    # --- plan publication -----------------------------------------------------------------------

    def test_a_plan_is_written_owner_read_write_only(self) -> None:
        self.assert_passed("plan")
        self.assertEqual(stat.S_IMODE(self.plan_file.stat().st_mode), 0o600)

    def test_a_failed_plan_fails(self) -> None:
        for name in ("plan-fails", "plan-fails-over-previous"):
            with self.subTest(run=name):
                run = self.runs[name]
                self.assertEqual(run.status, 1, run.output)
                self.assertEqual(run.last_stdout_line, "RESULT FAIL plan", run.output)

    def test_a_failed_plan_leaves_no_file_at_out(self) -> None:
        self.assertFalse(self.failed_plan.exists(), self.runs["plan-fails"].output)
        self.assertEqual(sorted(p.name for p in self.failed_plan.parent.glob(f"{self.failed_plan.name}*")), [],
                         self.runs["plan-fails"].output)

    def test_a_failed_plan_leaves_a_previous_plan_untouched(self) -> None:
        self.assertEqual(self.kept_plan.read_text(), PREVIOUS_PLAN, self.runs["plan-fails-over-previous"].output)
        self.assertEqual(stat.S_IMODE(self.kept_plan.stat().st_mode), 0o600)

    # --- excluded identity column -----------------------------------------------------------------

    def test_identity_ledger_plans_the_pi_added_row(self) -> None:
        self.assert_passed("identity-ledger")
        self.assertEqual({canonical_key(str(e["key"])): e["decision"]
                          for e in read_jsonl(self.identity_dir / "ledger", "pg", "app3", "public.ident")},
                         {"[3]": "pi-change"})

    def test_inserting_an_excluded_generated_always_identity_column_overrides_system_value(self) -> None:
        self.assert_passed("identity-plan")
        text = self.identity_plan.read_text()
        sql = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("--"))
        inserts = [statement for statement in sql.split(";") if re.search(r"\binsert\s+into\b", statement, re.I)]
        self.assertTrue(inserts, text)
        for statement in inserts:
            with self.subTest(statement=statement.strip()):
                self.assertRegex(statement, re.compile(r"overriding\s+system\s+value", re.IGNORECASE))

    def test_the_identity_insert_applies_and_copies_pis_row(self) -> None:
        self.assert_passed("identity-apply")
        live = self.query("h", "select row_to_json(t)::text from ident t where code = 3;", db="app3")
        pi = self.query("p", "select row_to_json(t)::text from ident t where code = 3;", db="app3")
        self.assertEqual(live, pi)
        self.assertEqual(len(pi), 1)

    # --- verify -----------------------------------------------------------------------------------

    def test_verify_of_the_merged_candidate_passes(self) -> None:
        self.assert_passed("verify")

    def test_verify_counts_every_planned_key_as_applied(self) -> None:
        table = parse_table(self.runs["verify"].stdout)
        self.assertIsNotNone(table, self.runs["verify"].output)
        assert table is not None
        for name, expected in EXPECTED_DECISIONS.items():
            planned = sum(1 for d in expected.values() if d in ("pi-change", "pi-delete"))
            with self.subTest(table=name):
                self.assertEqual({c: table[f"pg/app/{name}"][c] for c in ("applied", "pending", "unexpected")},
                                 {"applied": planned, "pending": 0, "unexpected": 0})


    # --- secrets off argv -------------------------------------------------------------------------

    def assert_failed(self, name: str) -> Run:
        run = self.runs[name]
        self.assertEqual(run.status, 1, run.output)
        self.assertEqual(run.last_stdout_line, f"RESULT FAIL {run.args[0]}", run.output)
        return run

    def test_a_password_dsn_on_argv_is_refused(self) -> None:
        for name in REFUSALS:
            with self.subTest(run=name):
                self.assert_failed(name)

    def test_the_refusal_names_the_flag_and_the_password_on_the_command_line(self) -> None:
        for name, flag in REFUSALS.items():
            with self.subTest(run=name):
                run = self.runs[name]
                message = run.stderr.lower()
                self.assertIn(flag, run.stderr, run.output)
                self.assertIn("password", message, run.output)
                self.assertIn("command line", message, run.output)

    def test_a_refused_export_writes_nothing(self) -> None:
        for name in ("refuse-export-pg-uri", "refuse-export-pg-keyword", "refuse-export-pg-query"):
            with self.subTest(run=name):
                out = self.refused_out[name]
                self.assertFalse((out / "B").exists(), self.runs[name].output)
                self.assertEqual(staging_dirs(out), [], self.runs[name].output)

    def test_a_refused_plan_writes_nothing(self) -> None:
        for name in ("refuse-plan-pi", "refuse-plan-candidate"):
            with self.subTest(run=name):
                out = self.refused_out[name]
                self.assertEqual(sorted(p.name for p in out.parent.glob(f"{out.name}*")), [], self.runs[name].output)

    def test_a_refused_apply_changes_nothing_on_the_candidate(self) -> None:
        self.assert_failed("refuse-apply-candidate")
        self.assertEqual(self.snapshots["h-after-refused-apply"], self.snapshots["h-before-refused-apply"])

    def test_a_dsn_without_a_password_is_accepted_on_argv(self) -> None:
        self.assert_passed("export-no-password")
        self.assertIn("pg/app/public.parent", self.manifest(self.refused_out["export-no-password"], "B"))

    def test_env_dsns_run_the_whole_pipeline(self) -> None:
        for name in ("export-B", "export-P", "export-H", "plan", "apply"):
            with self.subTest(run=name):
                run = self.assert_passed(name)
                self.assertTrue(any(arg.startswith("env:") for arg in run.args), run.args)

    def test_an_unset_env_variable_on_argv_fails_naming_it(self) -> None:
        run = self.assert_failed("plan-argv-unset-env")
        self.assertIn(UNSET_VAR, run.stderr, run.output)
        self.assertFalse(self.refused_out["plan-argv-unset-env"].exists(), run.output)

    def test_an_empty_env_variable_fails_naming_it(self) -> None:
        run = self.assert_failed("apply-empty-env")
        self.assertIn(EMPTY_VAR, run.stderr, run.output)

    def test_an_unset_env_variable_in_a_config_fails_naming_it(self) -> None:
        run = self.assert_failed("plan-config-unset-env")
        self.assertIn(UNSET_VAR, run.stderr, run.output)
        self.assertFalse(self.refused_out["plan-config-unset-env"].exists(), run.output)

    def test_the_failed_env_and_config_applies_change_nothing(self) -> None:
        self.assert_failed("apply-empty-env")
        self.assert_failed("apply-config-missing-candidate")
        self.assertEqual(self.snapshots["h-after-refused-apply"], self.snapshots["h-before-refused-apply"])

    # --- --config ---------------------------------------------------------------------------------

    def statements(self, path: Path) -> List[str]:
        return [line for line in path.read_text().splitlines() if line.strip() and not line.lstrip().startswith("--")]

    def test_plan_reads_both_dsns_and_the_tool_image_from_a_config_with_passwords(self) -> None:
        self.assert_passed("plan-config")
        self.assert_passed("plan")
        self.assertEqual(self.statements(self.config_plan), self.statements(self.plan_file))

    def test_plan_accepts_env_references_inside_a_config(self) -> None:
        self.assert_passed("plan-config-env")

    def test_plan_uses_the_configs_pi_dsn(self) -> None:
        self.assert_failed("plan-config-wrong-pi")

    def test_an_argv_pi_dsn_overrides_the_config(self) -> None:
        self.assert_passed("plan-config-overridden")

    def test_plan_without_a_candidate_dsn_anywhere_fails_naming_it(self) -> None:
        run = self.assert_failed("plan-config-missing-candidate")
        self.assertTrue("--candidate-dsn" in run.stderr or "candidate_dsn" in run.stderr, run.output)
        self.assertFalse(self.refused_out["plan-config-missing-candidate"].exists(), run.output)

    def test_apply_without_a_candidate_dsn_anywhere_fails_naming_it(self) -> None:
        run = self.assert_failed("apply-config-missing-candidate")
        self.assertTrue("--candidate-dsn" in run.stderr or "candidate_dsn" in run.stderr, run.output)

    def test_a_dry_apply_reads_its_candidate_from_a_config(self) -> None:
        self.assert_passed("apply-config-dry")

    def test_apply_execute_reads_candidate_dsn_and_tool_image_from_a_config(self) -> None:
        self.assert_passed("identity-apply")
        self.assertNotIn("--candidate-dsn", self.runs["identity-apply"].args)
        self.assertNotIn("--tool-image-pg", self.runs["identity-apply"].args)

    def test_an_argv_candidate_dsn_overrides_the_config_for_apply(self) -> None:
        self.assert_passed("stamped-apply")

    # --- staged export ------------------------------------------------------------------------------

    def test_an_export_of_an_unknown_pg_db_leaves_the_previous_export_byte_identical(self) -> None:
        self.assert_passed("export-kept-first")
        self.assert_failed("export-nowhere-over-previous")
        self.assertIn("manifest.json", self.dir_snapshots["kept-before"])
        self.assertEqual(self.dir_snapshots["kept-after"], self.dir_snapshots["kept-before"],
                         self.runs["export-nowhere-over-previous"].output)

    def test_a_failed_pg_export_leaves_no_staging(self) -> None:
        for out in (self.kept_export, self.nowhere_dir):
            with self.subTest(out=out.name):
                self.assertEqual(staging_dirs(out), [])

    def test_a_failed_first_pg_export_leaves_no_label_directory(self) -> None:
        self.assertFalse((self.nowhere_dir / "B").exists(), self.runs["export-db-on-no-server"].output)

    def test_a_successful_pg_export_leaves_no_staging(self) -> None:
        self.assertEqual(staging_dirs(self.dir), [])

    # --- cascade guard ------------------------------------------------------------------------------

    def guard_rows(self, snapshot: Mapping[str, List[str]], table: str) -> Dict[int, Dict[str, object]]:
        rows: Dict[int, Dict[str, object]] = {}
        for text in snapshot[table]:
            row = json.loads(text)
            self.assertIsInstance(row, dict)
            ident = row["id"]
            self.assertIsInstance(ident, int)
            rows[ident] = row
        return rows

    def test_guard_scenario_ledgers_decide_as_worked_out_by_hand(self) -> None:
        for db, tables in GUARD_DECISIONS.items():
            self.assert_passed(f"{db}-ledger")
            for table, expected in tables.items():
                with self.subTest(db=db, table=table):
                    written = {canonical_key(str(e["key"])): str(e["decision"])
                               for e in read_jsonl(self.guard_dir / db / "ledger", "pg", db, table)}
                    self.assertEqual(written, {canonical_key(k): v for k, v in expected.items()})

    def test_guard_scenario_plans_pass(self) -> None:
        for db in GUARD_SCENARIOS:
            with self.subTest(db=db):
                self.assert_passed(f"{db}-plan")

    def test_a_plan_with_deletes_carries_a_guard_line_for_its_database(self) -> None:
        for path, db in [(self.plan_file, "app"), *((self.guard_plans[d], d) for d in GUARD_SCENARIOS)]:
            with self.subTest(db=db):
                self.assertIn(f"{GUARD_MARKER}\t{db}", path.read_text().splitlines(), path.read_text())

    def test_an_h_only_cascade_child_of_a_deleted_parent_fails_apply(self) -> None:
        self.assert_failed("g_cascade-apply")

    def test_the_cascade_failure_says_what_would_be_deleted(self) -> None:
        run = self.runs["g_cascade-apply"]
        self.assertRegex(run.stderr, CASCADE_MESSAGE, run.output)

    def test_the_cascade_failure_names_the_dependent_table(self) -> None:
        run = self.runs["g_cascade-apply"]
        match = CASCADE_MESSAGE.search(run.stderr)
        self.assertIsNotNone(match, run.output)
        assert match is not None
        self.assertIn("kid", match.group(1), run.output)

    def test_a_cascade_guard_failure_commits_nothing_in_that_database(self) -> None:
        before, after = self.guard_before["g_cascade"], self.guard_after["g_cascade"]
        self.assertEqual(after, before)
        self.assertEqual(self.guard_rows(after, "parent"), {1: {"id": 1, "name": "p1"}, 2: {"id": 2, "name": "p2"}})
        self.assertEqual(self.guard_rows(after, "kid"), {10: {"id": 10, "parent_id": 2, "label": "h-only"}})

    def test_a_cascade_child_the_plan_also_deletes_lets_apply_pass(self) -> None:
        self.assert_passed("g_cascade_ok-apply")

    def test_a_planned_child_and_its_parent_are_both_gone(self) -> None:
        after = self.guard_after["g_cascade_ok"]
        self.assertEqual(self.guard_rows(after, "parent"), {1: {"id": 1, "name": "p1"}})
        self.assertEqual(self.guard_rows(after, "kid"), {11: {"id": 11, "parent_id": 1, "label": "h-only"}})

    def test_a_set_null_dependent_aborts_apply_and_commits_nothing(self) -> None:
        self.assert_failed("g_setnull-apply")
        self.assertEqual(self.guard_after["g_setnull"], self.guard_before["g_setnull"])
        self.assertEqual(self.guard_rows(self.guard_after["g_setnull"], "kid")[10]["parent_id"], 2)

    def test_a_set_default_dependent_aborts_apply_and_commits_nothing(self) -> None:
        self.assert_failed("g_setdefault-apply")
        self.assertEqual(self.guard_after["g_setdefault"], self.guard_before["g_setdefault"])
        self.assertEqual(self.guard_rows(self.guard_after["g_setdefault"], "kid")[10]["parent_id"], 2)

    def test_no_action_and_restrict_dependents_do_not_trip_the_guard(self) -> None:
        self.assert_passed("g_noaction_ok-apply")
        after = self.guard_after["g_noaction_ok"]
        self.assertEqual(sorted(self.guard_rows(after, "parent")), [1])
        self.assertEqual(sorted(self.guard_rows(after, "kid_na")), [20, 21])
        self.assertEqual(sorted(self.guard_rows(after, "kid_r")), [30, 31])

    def test_an_h_only_no_action_dependent_fails_in_postgres_not_in_the_guard(self) -> None:
        run = self.assert_failed("g_noaction_blocked-apply")
        self.assertNotIn("would cascade-delete", run.stdout + run.stderr, run.output)
        self.assertEqual(self.guard_after["g_noaction_blocked"], self.guard_before["g_noaction_blocked"])

    def test_a_plan_with_deletes_but_no_guard_marker_is_refused_even_dry(self) -> None:
        run = self.assert_failed("unguarded-apply-dry")
        self.assertIn("regenerate", run.stderr.lower(), run.output)

    def test_a_plan_with_deletes_but_no_guard_marker_is_refused_on_execute(self) -> None:
        run = self.assert_failed("unguarded-apply")
        self.assertIn("regenerate", run.stderr.lower(), run.output)

    def test_a_refused_unguarded_plan_changes_nothing(self) -> None:
        self.assertNotIn(GUARD_MARKER, self.unguarded_plan.read_text())
        self.assertEqual(self.guard_before["g_cascade_ok-after-unguarded"], self.guard_before["g_cascade_ok"])


if __name__ == "__main__":
    unittest.main()
