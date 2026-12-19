"use client";

import { Button } from "@repo/ui/button";
import { cn } from "@repo/ui/utils";
import { ArrowDownToLine, Download, Pause, Play, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/api";

const MAX_LINES = 5_000;
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escapes start with ESC
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
const ERROR_LINE = /\b(error|fatal|panic|exception|failed|uncaught)\b/i;
const WARN_LINE = /\b(warn|warning|deprecated)\b/i;

interface LogLine {
  id: number;
  text: string;
}

/** Splits Docker's RFC3339 prefix off a line, when it carries one. */
function split(text: string): { at: string | null; message: string } {
  const space = text.indexOf(" ");
  if (space > 0 && /^\d{4}-\d{2}-\d{2}T/.test(text)) {
    const at = new Date(text.slice(0, space));
    if (!Number.isNaN(at.getTime())) {
      return {
        at: at.toLocaleTimeString(undefined, { hour12: false }),
        message: text.slice(space + 1),
      };
    }
  }
  return { at: null, message: text };
}

/**
 * A container's stdout and stderr as they arrive: follow pins the view to the
 * newest line until you scroll up, pause stops the stream, the filter keeps
 * only lines containing its text.
 */
export function LiveLog({
  open,
  name,
}: {
  open: (onLine: (line: string) => void, signal: AbortSignal) => Promise<void>;
  name: string;
}) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [paused, setPaused] = useState(false);
  const [follow, setFollow] = useState(true);
  const [filter, setFilter] = useState("");
  const [state, setState] = useState<
    "connecting" | "live" | "ended" | "failed"
  >("connecting");
  const [failure, setFailure] = useState<string | null>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const counter = useRef(0);
  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });

  useEffect(() => {
    if (paused) return;
    const controller = new AbortController();
    let buffer: LogLine[] = [];
    const flush = setInterval(() => {
      if (buffer.length === 0) return;
      const batch = buffer;
      buffer = [];
      setLines((current) => [...current, ...batch].slice(-MAX_LINES));
    }, 120);
    setState("connecting");
    setFailure(null);
    openRef
      .current((line) => {
        setState("live");
        counter.current += 1;
        buffer.push({ id: counter.current, text: line.replace(ANSI, "") });
      }, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) setState("ended");
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState("failed");
        setFailure(errorMessage(error));
      });
    return () => {
      controller.abort();
      clearInterval(flush);
    };
  }, [paused]);

  const shown = filter
    ? lines.filter((line) =>
        line.text.toLowerCase().includes(filter.toLowerCase()),
      )
    : lines;

  useEffect(() => {
    if (!follow || shown.length === 0) return;
    const element = viewport.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [shown.length, follow]);

  const download = () => {
    const blob = new Blob([lines.map((line) => line.text).join("\n")], {
      type: "text/plain",
    });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = `${name}.log`;
    anchor.click();
    URL.revokeObjectURL(href);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex h-7 w-full items-center gap-1.5 rounded-md bg-surface/70 px-2 sm:w-64 dark:bg-surface">
          <Search className="size-3.5 text-muted-foreground" />
          <span className="sr-only">Filter lines</span>
          <input
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter lines"
            className="h-full min-w-0 flex-1 bg-transparent font-mono text-xs text-accent-strong outline-none placeholder:font-sans placeholder:text-muted-foreground"
          />
        </label>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <span
            className={cn(
              "size-1.5 rounded-full",
              state === "live" && !paused
                ? "animate-pulse bg-status-good"
                : state === "failed"
                  ? "bg-status-critical"
                  : "bg-muted-foreground/40",
            )}
          />
          {paused ? "paused" : state}
          <span className="font-mono tabular-nums">
            · {filter ? `${shown.length}/` : ""}
            {lines.length}
          </span>
        </span>
        <span className="flex-1" />
        <Button
          size="sm"
          variant="ghost"
          onClick={() => setPaused((value) => !value)}
        >
          {paused ? <Play /> : <Pause />}
          {paused ? "Resume" : "Pause"}
        </Button>
        <Button
          size="sm"
          variant={follow ? "secondary" : "ghost"}
          onClick={() => setFollow((value) => !value)}
          aria-pressed={follow}
        >
          <ArrowDownToLine />
          Follow
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={download}
          disabled={lines.length === 0}
        >
          <Download />
          Save
        </Button>
      </div>
      <div
        ref={viewport}
        onWheel={(event) => {
          if (event.deltaY < 0 && follow) setFollow(false);
        }}
        className="h-[28rem] overflow-auto rounded-md border border-border/70 bg-surface/40 py-2 font-mono text-xs leading-5 [scrollbar-width:thin] dark:bg-surface/30"
      >
        {failure ? (
          <p className="px-3 text-status-critical">{failure}</p>
        ) : shown.length === 0 ? (
          <p className="px-3 text-muted-foreground">
            {state === "connecting"
              ? "Connecting"
              : filter
                ? "No matching lines"
                : "No output"}
          </p>
        ) : (
          shown.map((line) => {
            const { at, message } = split(line.text);
            return (
              <div
                key={line.id}
                className={cn(
                  "flex gap-3 px-3 hover:bg-surface/70",
                  ERROR_LINE.test(message)
                    ? "text-status-critical"
                    : WARN_LINE.test(message)
                      ? "text-status-warning"
                      : "text-accent-strong",
                )}
              >
                {at ? (
                  <span className="shrink-0 tabular-nums text-muted-foreground/70 select-none">
                    {at}
                  </span>
                ) : null}
                <span className="break-all whitespace-pre-wrap">{message}</span>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
