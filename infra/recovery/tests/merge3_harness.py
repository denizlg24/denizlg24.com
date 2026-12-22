"""Shared fixtures for the merge3 black-box tests.

Exports for ledger, show and verify are hand-written in the documented layout
(DIR/<LABEL>/{pg,mongo,files}/..., manifest.json), so those commands run with
no database. Expected decisions come from `reference_decision`, the decision
table written out from the spec, never from merge3's own output.
"""
from __future__ import annotations

from dataclasses import dataclass, field
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from typing import Dict, Iterable, List, Mapping, Optional, Tuple

REPO_ROOT = Path(__file__).resolve().parents[3]
MERGE3 = REPO_ROOT / "infra" / "recovery" / "merge3"
TIMEOUT = int(os.environ.get("MERGE3_TEST_TIMEOUT", "600"))

UNREADABLE = "unreadable"
DECISIONS = ("unchanged", "pi-change", "pi-delete", "collision", "conflict", "unknown")
WRITTEN_DECISIONS = tuple(d for d in DECISIONS if d != "unchanged")


@dataclass
class Run:
    args: Tuple[str, ...]
    status: int
    stdout: str
    stderr: str
    elapsed: float

    @property
    def last_stdout_line(self) -> str:
        lines = [line for line in self.stdout.splitlines() if line.strip()]
        return lines[-1].strip() if lines else ""

    @property
    def output(self) -> str:
        return f"$ merge3 {' '.join(self.args)}\nexit={self.status}\n--- stdout\n{self.stdout}--- stderr\n{self.stderr}"


def merge3(*args: str, env: Optional[Mapping[str, str]] = None, timeout: int = TIMEOUT) -> Run:
    started = time.monotonic()
    result = subprocess.run([str(MERGE3), *args], capture_output=True, text=True, timeout=timeout,
                            env=dict(env) if env is not None else None)
    return Run(tuple(args), result.returncode, result.stdout, result.stderr, time.monotonic() - started)


def digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def byte_sorted(keys: Iterable[str]) -> List[str]:
    return sorted(keys, key=lambda key: key.encode())


def reference_decision(base: Optional[str], pi: Optional[str], live: Optional[str]) -> str:
    """The spec's decision table. None is absence; UNREADABLE is an unreadable entry."""
    if UNREADABLE in (base, pi, live):
        return "unknown"
    if pi == base or pi == live:
        return "unchanged"
    if live == base:
        return "pi-change" if pi is not None else "pi-delete"
    if base is None and pi is not None and live is not None:
        return "collision"
    return "conflict"


@dataclass(frozen=True)
class Dataset:
    kind: str
    db: str
    name: str
    rows: Optional[Mapping[str, str]]
    key_columns: Tuple[str, ...] = ("id",)
    excluded_columns: Tuple[str, ...] = ()
    digest_format: Optional[str] = None

    @property
    def id(self) -> str:
        return f"{self.kind}/{self.db}/{self.name}"


def files_dataset(name: str, rows: Optional[Mapping[str, str]], *, key_columns: Tuple[str, ...] = ("path",),
                  excluded_columns: Tuple[str, ...] = (), digest_format: Optional[str] = None) -> Dataset:
    return Dataset("files", "-", name, rows, key_columns=key_columns, excluded_columns=excluded_columns,
                   digest_format=digest_format)


def tsv_path(root: Path, label: str, kind: str, db: str, name: str) -> Path:
    if kind == "files":
        return root / label / "files" / f"{name}.tsv"
    return root / label / kind / db / f"{name}.tsv"


def write_export(root: Path, label: str, datasets: Iterable[Dataset]) -> Path:
    label_dir = root / label
    label_dir.mkdir(parents=True, exist_ok=True)
    manifest: Dict[str, object] = {"label": label}
    entries: Dict[str, Dict[str, object]] = {}
    for dataset in datasets:
        entry: Dict[str, object] = {
            "kind": dataset.kind,
            "db": dataset.db,
            "name": dataset.name,
            "rows": len(dataset.rows) if dataset.rows is not None else 0,
            "key_columns": list(dataset.key_columns),
            "excluded_columns": list(dataset.excluded_columns),
        }
        if dataset.digest_format is not None:
            entry["digest"] = dataset.digest_format
        if dataset.rows is None:
            entry["nokey"] = True
        else:
            path = tsv_path(root, label, dataset.kind, dataset.db, dataset.name)
            path.parent.mkdir(parents=True, exist_ok=True)
            lines = [f"{key}\t{dataset.rows[key]}\n" for key in byte_sorted(dataset.rows)]
            path.write_text("".join(lines), encoding="utf-8")
        entries[dataset.id] = entry
    manifest["datasets"] = entries
    (label_dir / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return label_dir


def write_raw_tsv(root: Path, label: str, dataset: Dataset, text: str) -> Path:
    """Writes an export whose one TSV holds exactly `text`; the manifest row count is the line count."""
    write_export(root, label, [dataset])
    path = tsv_path(root, label, dataset.kind, dataset.db, dataset.name)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")
    return path


def read_tsv(path: Path) -> List[Tuple[str, str]]:
    pairs = []
    for line in path.read_text(encoding="utf-8").splitlines():
        key, _, value = line.partition("\t")
        pairs.append((key, value))
    return pairs


def read_jsonl(ledger: Path, kind: str, db: str, name: str) -> List[Dict[str, object]]:
    path = ledger / kind / db / f"{name}.jsonl"
    if not path.exists():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def read_summary(ledger: Path) -> Dict[str, Dict[str, int]]:
    lines = (ledger / "summary.tsv").read_text(encoding="utf-8").splitlines()
    header = lines[0].split("\t")
    rows: Dict[str, Dict[str, int]] = {}
    for line in lines[1:]:
        if not line.strip():
            continue
        cells = dict(zip(header, line.split("\t")))
        dataset_id = f"{cells['kind']}/{cells['db']}/{cells['name']}"
        rows[dataset_id] = {column: int(value) for column, value in cells.items()
                            if column not in ("kind", "db", "name")}
    return rows


def parse_table(stdout: str) -> Optional[Dict[str, Dict[str, int]]]:
    """Reads the first whitespace table headed `kind db name ...` from a command's stdout."""
    lines = stdout.splitlines()
    for index, line in enumerate(lines):
        header = line.split()
        if header[:3] != ["kind", "db", "name"]:
            continue
        rows: Dict[str, Dict[str, int]] = {}
        for row in lines[index + 1:]:
            cells = row.split()
            if len(cells) != len(header):
                break
            try:
                counts = {column: int(value) for column, value in zip(header[3:], cells[3:])}
            except ValueError:
                break
            rows[f"{cells[0]}/{cells[1]}/{cells[2]}"] = counts
        return rows
    return None


@dataclass
class Scratch:
    root: Path = field(default_factory=lambda: Path(tempfile.mkdtemp(prefix="merge3-test-")))

    def cleanup(self) -> None:
        for path in [self.root, *self.root.rglob("*")]:
            if path.is_dir() and not path.is_symlink():
                try:
                    path.chmod(0o700)
                except OSError:
                    pass
        shutil.rmtree(self.root, ignore_errors=True)

    def path(self, *parts: str) -> Path:
        return self.root.joinpath(*parts)


STAGE_PREFIX = ".merge3-stage-"


def staging_dirs(out: Path) -> List[str]:
    """Names of export staging directories left in an --out directory."""
    if not out.is_dir():
        return []
    return sorted(path.name for path in out.iterdir() if path.name.startswith(STAGE_PREFIX))


def tree_snapshot(root: Path) -> Dict[str, Tuple[str, bytes, int]]:
    """Every path under root as (type, bytes or link target, mode), for byte-identical comparison."""
    snapshot: Dict[str, Tuple[str, bytes, int]] = {}
    for path in sorted(root.rglob("*")):
        relative = str(path.relative_to(root))
        mode = path.lstat().st_mode & 0o7777
        if path.is_symlink():
            snapshot[relative] = ("link", os.readlink(path).encode(), mode)
        elif path.is_dir():
            snapshot[relative] = ("dir", b"", mode)
        else:
            snapshot[relative] = ("file", path.read_bytes(), mode)
    return snapshot


def unprivileged() -> bool:
    return hasattr(os, "geteuid") and os.geteuid() != 0
