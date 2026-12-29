import type { VivadoArtifact } from "@repo/schemas/cloud";

export function dirname(path: string): string {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? "" : path.slice(0, cut);
}

export function basename(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function joinPath(directory: string, name: string): string {
  const clean = directory.replace(/^\/+|\/+$/g, "");
  return clean ? `${clean}/${name}` : name;
}

export interface Directory<T> {
  /** Empty for the root. */
  path: string;
  files: T[];
}

/** Files under their directory, both in path order, the root first. */
export function byDirectory<T extends { path: string }>(
  files: readonly T[],
): Directory<T>[] {
  const directories = new Map<string, T[]>();
  for (const file of files) {
    const directory = dirname(file.path);
    const list = directories.get(directory);
    if (list) list.push(file);
    else directories.set(directory, [file]);
  }
  return [...directories]
    .map(([path, list]) => ({
      path,
      files: list.sort((left, right) => left.path.localeCompare(right.path)),
    }))
    .sort((left, right) => left.path.localeCompare(right.path));
}

const KIND_LABEL: Record<VivadoArtifact["kind"], string> = {
  report: "Reports",
  bitstream: "Bitstream",
  checkpoint: "Checkpoints",
  waveform: "Waveforms",
  log: "Logs",
  other: "Other",
};

const KIND_ORDER: readonly VivadoArtifact["kind"][] = [
  "bitstream",
  "report",
  "checkpoint",
  "waveform",
  "log",
  "other",
];

export function groupArtifacts(
  artifacts: readonly VivadoArtifact[],
): { kind: VivadoArtifact["kind"]; label: string; files: VivadoArtifact[] }[] {
  return KIND_ORDER.map((kind) => ({
    kind,
    label: KIND_LABEL[kind],
    files: artifacts
      .filter((artifact) => artifact.kind === kind)
      .sort((left, right) => left.path.localeCompare(right.path)),
  })).filter((group) => group.files.length > 0);
}

const TEXT_EXTENSION =
  /\.(rpt|log|jou|txt|csv|json|xml|html|tcl|xdc|sdc|v|vh|sv|svh|vhd|vhdl|md|ltx|mem|coe|hex|sh|ya?ml|do|f)$/i;
/** Beyond this a report is a download, not a page. */
const VIEW_LIMIT = 20 * 1024 * 1024;

export function isViewable(artifact: VivadoArtifact): boolean {
  if (artifact.bytes > VIEW_LIMIT) return false;
  return (
    artifact.kind === "report" ||
    artifact.kind === "log" ||
    TEXT_EXTENSION.test(artifact.path)
  );
}
