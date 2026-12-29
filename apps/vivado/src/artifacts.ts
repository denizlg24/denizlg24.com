import { join } from "node:path";
import type { VivadoArtifact, VivadoMetrics } from "@repo/schemas/cloud";
import { readTextIfSmall, walk } from "./files";
import { collectMetrics, type ReportText } from "./reports";

const KINDS: Record<string, VivadoArtifact["kind"]> = {
  rpt: "report",
  csv: "report",
  bit: "bitstream",
  bin: "bitstream",
  mcs: "bitstream",
  ltx: "bitstream",
  xsa: "bitstream",
  dcp: "checkpoint",
  edf: "checkpoint",
  vcd: "waveform",
  wdb: "waveform",
  log: "log",
  jou: "log",
};

const MAX_FILES = 20_000;
const MAX_REPORT_BYTES = 8 * 1024 * 1024;
const MAX_REPORTS = 200;

export function artifactKind(path: string): VivadoArtifact["kind"] | null {
  const extension = path.split(".").at(-1)?.toLowerCase() ?? "";
  const kind = Object.hasOwn(KINDS, extension) ? KINDS[extension] : undefined;
  return kind ?? (path.startsWith("results/") ? "other" : null);
}

export async function listArtifacts(work: string): Promise<VivadoArtifact[]> {
  const { files } = await walk(work, {
    limit: MAX_FILES,
    includeGenerated: true,
  });
  return files.flatMap((file) => {
    const kind = artifactKind(file.path);
    return kind ? [{ ...file, kind }] : [];
  });
}

/** Only files this job wrote: a repository may carry somebody's old reports. */
export async function readMetrics(
  work: string,
  since: number,
): Promise<VivadoMetrics | null> {
  const reports: ReportText[] = [];
  for (const file of await listArtifacts(work)) {
    const modifiedAt = Date.parse(file.modifiedAt);
    if (!file.path.endsWith(".rpt") || modifiedAt < since) continue;
    if (reports.length >= MAX_REPORTS) break;
    // A running job may have replaced it since it was listed.
    const text = await readTextIfSmall(
      join(work, file.path),
      MAX_REPORT_BYTES,
    ).catch(() => null);
    if (text !== null) reports.push({ text, modifiedAt });
  }
  return collectMetrics(reports);
}
