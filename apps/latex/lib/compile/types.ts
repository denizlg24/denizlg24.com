import type { LatexCompileDiagnostic } from "@repo/schemas";

export type Diagnostic = LatexCompileDiagnostic;

export interface BuildSummary {
  id: string;
  ok: boolean;
  pages: number;
  diagnostics: Diagnostic[];
  log: string;
  by: string;
  ms: number;
  at: string;
}

/** One line of the compile response, newline-delimited JSON. */
export type CompileEvent =
  | { type: "queued"; ahead: number }
  | { type: "running" }
  | { type: "log"; text: string }
  | { type: "done"; build: BuildSummary; reused: boolean }
  | { type: "failed"; message: string };
