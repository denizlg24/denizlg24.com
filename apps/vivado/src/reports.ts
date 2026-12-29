import type {
  VivadoMetrics,
  VivadoRule,
  VivadoTiming,
  VivadoUtilization,
} from "@repo/schemas/cloud";

type DesignState = NonNullable<VivadoMetrics["from"]>;

export interface ReportHeader {
  command: string;
  state: DesignState | null;
}

/** The banner every Vivado report opens with; null for any other text. */
export function readHeader(text: string): ReportHeader | null {
  const head = text.slice(0, 4_000);
  if (!/^\| Tool Version\s*:/m.test(head)) {
    return head.includes("Design Route Status")
      ? { command: "report_route_status", state: "route" }
      : null;
  }
  const command = /^\| Command\s*:\s*(\S+)/m.exec(head)?.[1];
  const state = /^\| Design State\s*:\s*(.+?)\s*$/m.exec(head)?.[1] ?? "";
  return {
    command:
      command ?? (head.includes("RTL Linter Report") ? "report_lint" : ""),
    state: /routed/i.test(state)
      ? "route"
      : /placed/i.test(state)
        ? "place"
        : /synth/i.test(state)
          ? "synth"
          : null,
  };
}

function number(value: string | undefined): number | null {
  if (value === undefined) return null;
  const parsed = Number(value.replace(/^</, ""));
  return value.trim() !== "" && Number.isFinite(parsed) ? parsed : null;
}

/** The rows of a dash-underlined table: `lines[at]` is its header. */
function rowsBelow(lines: readonly string[], at: number): string[] {
  const rows: string[] = [];
  for (const line of lines.slice(at + 2)) {
    if (line.trim() === "") break;
    rows.push(line);
  }
  return rows;
}

function fmax(periodNs: number, wnsNs: number | null): number | null {
  if (wnsNs === null) return null;
  const achieved = periodNs - wnsNs;
  return achieved > 0 ? 1_000 / achieved : null;
}

export function parseTiming(text: string): VivadoTiming | null {
  const lines = text.split("\n");
  const summary = lines.findIndex((line) => /^\s+WNS\(ns\)/.test(line));
  if (summary < 0) return null;
  const cells = (rowsBelow(lines, summary)[0] ?? "").trim().split(/\s+/);
  if (cells.length < 12) return null;

  const slacks = new Map<string, number | null>();
  const intra = lines.findIndex((line) => /^Clock\s+WNS\(ns\)/.test(line));
  if (intra >= 0) {
    const column = lines[intra]?.indexOf("WNS(ns)") ?? 0;
    for (const row of rowsBelow(lines, intra)) {
      const name = row.trim().split(/\s+/)[0];
      // The slack sits right-aligned under its heading, and is blank for a
      // clock without a setup path, so position decides and not word order.
      const slack = row.slice(0, column + "WNS(ns)".length).trim();
      const last = slack.split(/\s+/).at(-1);
      if (name) slacks.set(name, last === name ? null : number(last));
    }
  }

  const clocks: VivadoTiming["clocks"] = [];
  const clockTable = lines.findIndex((line) =>
    /^Clock\s+Waveform\(ns\)/.test(line),
  );
  if (clockTable >= 0) {
    for (const row of rowsBelow(lines, clockTable)) {
      const match = /^\s*(\S+)\s+\{[^}]*\}\s+([\d.]+)\s+[\d.]+/.exec(row);
      const periodNs = number(match?.[2]);
      if (!match?.[1] || periodNs === null) continue;
      const wnsNs = slacks.get(match[1]) ?? null;
      clocks.push({
        name: match[1],
        periodNs,
        wnsNs,
        fmaxMhz: fmax(periodNs, wnsNs),
      });
    }
  }

  return {
    wnsNs: number(cells[0]),
    tnsNs: number(cells[1]),
    setupFailing: number(cells[2]) ?? 0,
    whsNs: number(cells[4]),
    thsNs: number(cells[5]),
    holdFailing: number(cells[6]) ?? 0,
    wpwsNs: number(cells[8]),
    clocks,
  };
}

interface TableRow {
  [column: string]: string | undefined;
}

/** Every `+---+` bordered table, as rows keyed by column heading. */
function borderedTables(text: string): TableRow[][] {
  const tables: TableRow[][] = [];
  let header: string[] | null = null;
  let rows: TableRow[] = [];
  let borders = 0;
  for (const line of text.split("\n")) {
    if (/^\+[-+]+\+\s*$/.test(line)) {
      borders += 1;
      if (borders === 3) {
        tables.push(rows);
        header = null;
        rows = [];
        borders = 0;
      }
      continue;
    }
    if (borders === 0) continue;
    if (!line.startsWith("|")) {
      header = null;
      rows = [];
      borders = 0;
      continue;
    }
    const cells = line
      .replace(/^\|/, "")
      .replace(/\|\s*$/, "")
      .split("|")
      .map((cell) => cell.trim());
    if (borders === 1) {
      header = cells;
      continue;
    }
    if (header) {
      rows.push(
        Object.fromEntries(
          header.map((column, index) => [column, cells[index]]),
        ),
      );
    }
  }
  return tables;
}

/** Site names across 7-series, UltraScale and Versal, first match winning. */
const SITES: Record<VivadoUtilization["resource"], readonly string[]> = {
  LUT: ["Slice LUTs", "Slice LUTs*", "CLB LUTs", "CLB LUTs*"],
  LUTRAM: ["LUT as Memory"],
  FF: ["Slice Registers", "CLB Registers"],
  BRAM: ["Block RAM Tile"],
  URAM: ["URAM"],
  DSP: ["DSPs", "DSP Slices"],
  IO: ["Bonded IOB", "Bonded I/O"],
  BUFG: ["BUFGCTRL", "GLOBAL CLOCK BUFFERs", "BUFGCE"],
  MMCM: ["MMCME2_ADV", "MMCM"],
  PLL: ["PLLE2_ADV", "PLL"],
};

export function parseUtilization(text: string): VivadoUtilization[] {
  const sites = new Map<string, TableRow>();
  for (const row of borderedTables(text).flat()) {
    const site = row["Site Type"];
    if (site && !sites.has(site)) sites.set(site, row);
  }
  const found: VivadoUtilization[] = [];
  for (const [resource, names] of Object.entries(SITES)) {
    const row = names.map((name) => sites.get(name)).find(Boolean);
    const used = number(row?.Used);
    const available = number(row?.Available);
    if (used === null || available === null) continue;
    if (available === 0 && used === 0) continue;
    found.push({
      resource: resource as VivadoUtilization["resource"],
      used,
      available,
    });
  }
  return found;
}

export function parsePower(text: string): VivadoMetrics["power"] {
  const value = (label: string) =>
    number(
      new RegExp(`^\\| ${label}\\s*\\|\\s*([\\d.]+)`, "m").exec(text)?.[1],
    );
  const totalW = value("Total On-Chip Power \\(W\\)");
  if (totalW === null) return null;
  return {
    totalW,
    dynamicW: value("Dynamic \\(W\\)") ?? 0,
    staticW: value("Device Static \\(W\\)") ?? 0,
    junctionC: value("Junction Temperature \\(C\\)"),
  };
}

/** The summary table of a DRC, methodology or lint report. */
export function parseRules(text: string): VivadoRule[] {
  const rules: VivadoRule[] = [];
  for (const row of borderedTables(text).flat()) {
    const rule = row.Rule ?? row["Rule ID"];
    const count = number(row.Checks ?? row["# Violations"]);
    if (!rule || count === null || !row.Severity) continue;
    rules.push({
      rule,
      severity: row.Severity,
      description: row.Description ?? row["Message Template"] ?? "",
      count,
    });
  }
  return rules;
}

export function parseUnrouted(text: string): number | null {
  const total = number(
    /# of nets with routing errors\.*\s*:\s*(\d+)/.exec(text)?.[1],
  );
  const unrouted = number(/# of unrouted nets\.*\s*:\s*(\d+)/.exec(text)?.[1]);
  return total === null ? null : Math.max(total, unrouted ?? 0);
}

export interface ReportText {
  text: string;
  modifiedAt: number;
}

const STATE_RANK: Record<DesignState, number> = {
  synth: 1,
  place: 2,
  route: 3,
};

/** The furthest design state wins, then the newest file. */
export function collectMetrics(
  reports: readonly ReportText[],
): VivadoMetrics | null {
  const ranked = reports
    .flatMap((report) => {
      const header = readHeader(report.text);
      return header ? [{ ...report, ...header }] : [];
    })
    .sort(
      (left, right) =>
        (right.state ? STATE_RANK[right.state] : 0) -
          (left.state ? STATE_RANK[left.state] : 0) ||
        right.modifiedAt - left.modifiedAt,
    );
  const first = <T>(
    command: string,
    parse: (text: string) => T | null,
  ): { value: T; state: DesignState | null } | null => {
    for (const report of ranked) {
      if (report.command !== command) continue;
      const value = parse(report.text);
      if (value !== null) return { value, state: report.state };
    }
    return null;
  };
  const timing = first("report_timing_summary", parseTiming);
  const utilization = first("report_utilization", (text) => {
    const rows = parseUtilization(text);
    return rows.length > 0 ? rows : null;
  });
  const metrics: VivadoMetrics = {
    from: timing?.state ?? utilization?.state ?? null,
    timing: timing?.value ?? null,
    utilization: utilization?.value ?? [],
    power: first("report_power", parsePower)?.value ?? null,
    drc: first("report_drc", parseRules)?.value ?? null,
    methodology: first("report_methodology", parseRules)?.value ?? null,
    lint: first("report_lint", parseRules)?.value ?? null,
    unroutedNets: first("report_route_status", parseUnrouted)?.value ?? null,
  };
  const empty =
    metrics.utilization.length === 0 &&
    Object.entries(metrics).every(
      ([key, value]) => key === "utilization" || value === null,
    );
  return empty ? null : metrics;
}
