"use client";

import type { VivadoLogPage } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { FilterTabs, SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { ArrowDownToLine, Download } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { download } from "./download";
import { formatCount } from "./format";
import { useVivado } from "./host";
import { LinesView } from "./lines-view";
import {
  appendLog,
  EMPTY_LOG,
  filterLines,
  type LogLevel,
  type LogState,
  visibleLines,
} from "./log";
import { useAction } from "./marks";
import { errorMessage } from "./query";

const RETRY_MS = 2_000;
/** Between reads that brought nothing, should the server not hold one open. */
const QUIET_MS = 500;

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      resolve();
    });
  });

function useJobLog(jobId: string) {
  const { client } = useVivado();
  const [log, setLog] = useState<LogState>(EMPTY_LOG);
  const [state, setState] = useState<"reading" | "live" | "done">("reading");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    const { signal } = abort;
    const read = async () => {
      let after: number | null = null;
      while (!signal.aborted) {
        try {
          const page: VivadoLogPage = await client.get<VivadoLogPage>(
            `jobs/${jobId}/log?${after === null ? "" : `after=${after}&`}wait=1`,
            { signal },
          );
          if (signal.aborted) return;
          after = page.cursor;
          setError(null);
          setState(page.done ? "done" : "live");
          setLog((current) => appendLog(current, page));
          if (page.done) return;
          if (!page.data) await wait(QUIET_MS, signal);
        } catch (cause) {
          if (signal.aborted) return;
          setError(errorMessage(cause));
          await wait(RETRY_MS, signal);
        }
      }
    };
    setLog(EMPTY_LOG);
    setState("reading");
    void read();
    return () => abort.abort();
  }, [client, jobId]);
  return { log, state, error };
}

const LEVELS: { value: LogLevel; label: string }[] = [
  { value: "all", label: "All" },
  { value: "warning", label: "Warnings" },
  { value: "critical", label: "Critical" },
  { value: "error", label: "Errors" },
];

export function LogView({ jobId }: { jobId: string }) {
  const { client, downloadFile } = useVivado();
  const { log, state, error } = useJobLog(jobId);
  const [follow, setFollow] = useState(true);
  const [level, setLevel] = useState<LogLevel>("all");
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query);
  const { pending, run } = useAction();
  const all = useMemo(() => visibleLines(log), [log]);
  const lines = useMemo(
    () => filterLines(all, { query: needle, level }),
    [all, needle, level],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b px-3 py-1.5">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search log"
          className="w-full sm:w-56"
        />
        <FilterTabs value={level} onChange={setLevel} options={LEVELS} />
        <span className="flex-1" />
        {error ? (
          <span role="alert" className="text-xs text-status-critical">
            {error}
          </span>
        ) : (
          <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
            {lines.length === all.length
              ? null
              : `${formatCount(lines.length)} of `}
            {log.truncated || log.dropped > 0 ? "last " : ""}
            {formatCount(all.length)} lines
          </span>
        )}
        {state === "done" ? null : (
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={follow}
            onClick={() => setFollow(!follow)}
            className={cn(follow && "bg-surface text-accent-strong")}
          >
            <ArrowDownToLine />
            Follow
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Download log"
          title="Download log"
          disabled={pending}
          onClick={() =>
            void run(() =>
              download(
                { client, downloadFile },
                `jobs/${jobId}/log/raw`,
                `${jobId.slice(0, 8)}.log`,
              ),
            )
          }
        >
          <Download />
        </Button>
      </div>
      <LinesView
        lines={lines}
        width={log.width}
        label="Job log"
        gutter={!log.truncated}
        follow={follow}
        onFollowChange={setFollow}
      />
    </div>
  );
}
