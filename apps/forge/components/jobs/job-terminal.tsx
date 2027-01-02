"use client";

import "@xterm/xterm/css/xterm.css";
import { terminalTheme } from "@repo/agent-terminal";
import { HOST_JOB_TERMINAL } from "@repo/schemas/cloud";
import { Terminal } from "@xterm/xterm";
import { useEffect, useRef, useState } from "react";
import { hostJobs } from "@/lib/host-jobs";
import { followLog, inputSender } from "@/lib/job-log";
import { LogDownload } from "./job-log";

const PACE_MS = 20;

/** Mount with the job's id as its key. */
export default function JobTerminal({
  jobId,
  running,
  label,
}: {
  jobId: string;
  running: boolean;
  label: string;
}) {
  const container = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Output replayed from before asks the terminal questions (cursor position,
  // colours) whose answers would reach the job as input, so nothing is sent
  // until the first page, which reaches up to now, is through.
  const [caughtUp, setCaughtUp] = useState(false);
  const writable = running && caughtUp;

  useEffect(() => {
    const host = container.current;
    if (!host) return;
    const abort = new AbortController();
    const term = new Terminal({
      ...HOST_JOB_TERMINAL,
      allowProposedApi: true,
      disableStdin: true,
      cursorInactiveStyle: "outline",
      fontSize: 12,
      fontFamily: '"SF Mono", SFMono-Regular, ui-monospace, Menlo, monospace',
      lineHeight: 1.12,
      macOptionIsMeta: true,
      scrollback: 10_000,
      theme: terminalTheme,
    });
    terminal.current = term;
    term.open(host);
    for (const name of ["autocorrect", "autocapitalize", "autocomplete"]) {
      term.textarea?.setAttribute(name, "off");
    }
    const report = (cause: Error) => {
      if (!abort.signal.aborted) setError(cause.message);
    };
    const input = term.onData(
      inputSender((data) => hostJobs.input(jobId, data), report),
    );
    void followLog({
      read: (after, signal) => hostJobs.log(jobId, after, signal),
      onPage: async (page) => {
        setError(null);
        if (page.truncated) term.reset();
        if (page.data) {
          await new Promise<void>((resolve) => term.write(page.data, resolve));
        }
        if (abort.signal.aborted) return;
        setCaughtUp(true);
      },
      onError: report,
      signal: abort.signal,
      paceMs: PACE_MS,
    });
    return () => {
      abort.abort();
      input.dispose();
      terminal.current = null;
      term.dispose();
    };
  }, [jobId]);

  useEffect(() => {
    const term = terminal.current;
    if (!term) return;
    term.options.disableStdin = !writable;
    term.options.cursorBlink = writable;
    if (writable && matchMedia("(pointer: fine)").matches) term.focus();
  }, [writable]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-4 text-xs text-muted-foreground md:px-8">
        <span className="tabular-nums">
          {HOST_JOB_TERMINAL.cols} × {HOST_JOB_TERMINAL.rows}
        </span>
        {running ? null : <span>read-only</span>}
        <span className="min-w-0 flex-1 truncate text-right text-status-critical">
          {error ? <span role="alert">{error}</span> : null}
        </span>
        <LogDownload jobId={jobId} />
      </div>
      <div
        className="min-h-0 flex-1 overflow-auto overscroll-contain"
        style={{ background: terminalTheme.background }}
      >
        <div
          ref={container}
          role="region"
          aria-label={label}
          className="w-max px-4 py-3 md:px-8"
        />
      </div>
    </div>
  );
}
