"use client";

import type { HostJob } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { SearchField } from "@repo/ui/toolbar";
import { cn } from "@repo/ui/utils";
import { formatCount } from "@repo/vivado-ui/format";
import { LinesView } from "@repo/vivado-ui/lines-view";
import {
  appendLog,
  EMPTY_LOG,
  filterLines,
  type LogState,
  visibleLines,
} from "@repo/vivado-ui/log";
import { useAction } from "@repo/vivado-ui/marks";
import { ArrowDownToLine, Download } from "lucide-react";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { downloadHostFile } from "@/lib/download";
import { hostJobs, jobLogPath } from "@/lib/host-jobs";
import { followLog } from "@/lib/job-log";

const PACE_MS = 250;

function useJobLog(jobId: string) {
  const [log, setLog] = useState<LogState>(EMPTY_LOG);
  const [state, setState] = useState<"reading" | "live" | "done">("reading");
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const abort = new AbortController();
    setLog(EMPTY_LOG);
    setState("reading");
    setError(null);
    void followLog({
      read: (after, signal) => hostJobs.log(jobId, after, signal),
      onPage: (page) => {
        setError(null);
        setState(page.done ? "done" : "live");
        setLog((current) => appendLog(current, page));
      },
      onError: (cause) => setError(cause.message),
      signal: abort.signal,
      paceMs: PACE_MS,
    });
    return () => abort.abort();
  }, [jobId]);
  return { log, state, error };
}

export function LogDownload({ jobId }: { jobId: string }) {
  const { pending, run } = useAction();
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      aria-label="Download log"
      title="Download log"
      disabled={pending}
      onClick={() =>
        void run(() =>
          downloadHostFile(jobLogPath(jobId), `${jobId.slice(0, 8)}.log`, null),
        )
      }
    >
      <Download />
    </Button>
  );
}

/** Mount with the job's id as its key. */
export function JobLog({ job }: { job: Pick<HostJob, "id" | "status"> }) {
  const { log, state, error } = useJobLog(job.id);
  const [follow, setFollow] = useState(true);
  const [query, setQuery] = useState("");
  const needle = useDeferredValue(query);
  const all = useMemo(() => visibleLines(log), [log]);
  const lines = useMemo(
    () => filterLines(all, { query: needle, level: "all" }),
    [all, needle],
  );
  const empty =
    state === "done" ? "No output" : job.status === "queued" ? "Queued" : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-10 shrink-0 items-center gap-1 border-b px-4 md:px-8">
        <SearchField
          value={query}
          onChange={setQuery}
          placeholder="Search log"
          className="min-w-0 flex-1 sm:w-56 sm:flex-none"
        />
        <span className="hidden flex-1 sm:block" />
        {error ? (
          <span
            role="alert"
            className="truncate pl-2 text-xs text-status-critical"
          >
            {error}
          </span>
        ) : all.length > 0 ? (
          <span className="hidden pr-1 text-xs tabular-nums text-muted-foreground sm:inline">
            {lines.length === all.length
              ? null
              : `${formatCount(lines.length)} of `}
            {log.truncated || log.dropped > 0 ? "last " : ""}
            {formatCount(all.length)} lines
          </span>
        ) : null}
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
        <LogDownload jobId={job.id} />
      </div>
      {all.length === 0 && empty ? (
        <p className="px-4 py-4 text-[13px] text-muted-foreground md:px-8">
          {empty}
        </p>
      ) : (
        <LinesView
          lines={lines}
          width={log.width}
          label="Job log"
          gutter={!log.truncated}
          follow={follow}
          onFollowChange={setFollow}
        />
      )}
    </div>
  );
}
