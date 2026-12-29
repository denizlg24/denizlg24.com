import {
  type VivadoDesign,
  type VivadoDesignPatch,
  type VivadoFlow,
  type VivadoOverview,
  type VivadoProjectFiles,
  vivadoDesignPatchSchema,
} from "@repo/schemas/cloud";

/** The design fields a flow needs and the project lacks, as their form labels. */
export function missingFields(
  design: Pick<
    VivadoDesign,
    "xpr" | "top" | "part" | "simTop" | "script" | "sources" | "ip"
  >,
  flow: VivadoFlow,
): string[] {
  if (flow === "script") return design.script ? [] : ["script"];
  if (flow === "sim") return design.simTop ? [] : ["simulation top"];
  if (design.xpr) return [];
  return [
    design.top ? null : "top",
    design.part ? null : "part",
    design.sources.length + design.ip.length > 0 ? null : "sources",
  ].filter((field) => field !== null);
}

/** A top left open is no obstacle when the job can only mean one. */
export function withOnlyCandidates(
  design: VivadoDesign,
  files: Pick<VivadoProjectFiles, "tops" | "simTops"> | undefined,
): VivadoDesign {
  const only = (names: readonly string[] | undefined) =>
    names?.length === 1 ? (names[0] ?? null) : null;
  return {
    ...design,
    top: design.top ?? only(files?.tops),
    simTop: design.simTop ?? only(files?.simTops),
  };
}

/** Why the design itself rules a flow out, or null. */
export function designBlocker(
  design: VivadoDesign,
  flow: VivadoFlow,
): string | null {
  const missing = missingFields(design, flow);
  if (missing.length > 0) return `No ${missing.join(" or ")}`;
  if (flow === "bitstream" && design.outOfContext && !design.xpr) {
    return "Out of context has no bitstream";
  }
  return null;
}

/** Why a job cannot be queued, or null. */
export function runBlocker(
  design: VivadoDesign,
  flow: VivadoFlow,
  overview: Pick<VivadoOverview, "installed" | "disk"> | undefined,
): string | null {
  const blocker = designBlocker(design, flow);
  if (blocker) return blocker;
  if (overview && !overview.installed) return "Vivado not installed";
  if (overview && overview.disk.freeBytes < overview.disk.reserveBytes) {
    return "Disk full";
  }
  return null;
}

const FLOW_PREFERENCE: readonly VivadoFlow[] = [
  "synth",
  "sim",
  "script",
  "lint",
];

/** The last flow run while it is still possible, else the first that is. */
export function defaultFlow(
  design: VivadoDesign,
  last: VivadoFlow | null,
): VivadoFlow {
  const possible = (flow: VivadoFlow) => designBlocker(design, flow) === null;
  if (last && possible(last)) return last;
  return FLOW_PREFERENCE.find(possible) ?? "synth";
}

export function designPatchError(patch: VivadoDesignPatch): string | null {
  const result = vivadoDesignPatchSchema.safeParse(patch);
  return result.success ? null : (result.error.issues[0]?.message ?? "Invalid");
}

export function parseLines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

export interface PairRow {
  name: string;
  value: string;
}

export function pairsFromRecord(record: Record<string, string>): PairRow[] {
  return Object.entries(record).map(([name, value]) => ({ name, value }));
}

/** Blank rows are dropped; a value without a name or a repeated name is an error. */
export function recordFromPairs(
  rows: readonly PairRow[],
): { record: Record<string, string> } | { error: string } {
  const record: Record<string, string> = {};
  for (const row of rows) {
    const name = row.name.trim();
    if (!name) {
      if (row.value) return { error: "Name missing" };
      continue;
    }
    if (Object.hasOwn(record, name)) return { error: `${name} repeated` };
    record[name] = row.value;
  }
  return { record };
}

/** `owner/name`, `https://…/name.git` and `git@host:owner/name.git` → `name`. */
export function projectIdFromRepository(repository: string): string {
  const name = repository
    .trim()
    .replace(/[/\s]+$/, "")
    .replace(/\.git$/, "")
    .split(/[/:]/)
    .at(-1);
  return (name ?? "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(0, 100);
}

/** Where a remote lives on the web; null for one that has no page. */
export function remoteWebUrl(remote: string | null): string | null {
  if (!remote) return null;
  const ssh = remote.match(/^(?:ssh:\/\/)?git@([^:/]+)[:/](.+)$/);
  const url = ssh ? `https://${ssh[1]}/${ssh[2]}` : remote;
  return url.startsWith("https://") ? url.replace(/\.git$/, "") : null;
}

/** The last two segments of a remote. */
export function remoteName(remote: string | null): string | null {
  const url = remoteWebUrl(remote);
  if (!url) return remote;
  return url.split("/").slice(-2).join("/");
}
