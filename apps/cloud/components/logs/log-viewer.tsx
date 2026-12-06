"use client";

import { Button } from "@repo/ui/button";
import { useCopy } from "@repo/ui/copy-button";
import { cn } from "@repo/ui/utils";
import {
  ArrowDown,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ListTree,
  Pause,
  Play,
  RotateCcw,
  SearchIcon,
  WrapText,
  X,
} from "lucide-react";
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSlashFocus } from "@/components/console/use-url-state";
import { ansiCss } from "@/lib/console/ansi";
import { runtimeErrorMessage } from "@/lib/console/console-session";
import {
  clockTime,
  LOG_LEVELS,
  type LogLevel,
  type LogLine,
  linesToText,
  toLogLine,
} from "@/lib/console/log-lines";
import {
  detectPhases,
  PHASE_LABEL,
  type PhaseSpan,
  phaseAt,
} from "@/lib/console/log-phases";
import {
  findMatches,
  MATCH_CAP,
  type MarkedSegment,
  markSegments,
  nearestMatch,
  stepMatch,
} from "@/lib/console/log-search";
import { RowHeights } from "@/lib/console/row-heights";
import { type LogSource, streamLog } from "@/lib/runtime";

const ROW_PX = 20;
const OVERSCAN = 30;
/** Distance from the bottom still counted as following the tail. */
const STICK_PX = 24;
const FLUSH_MS = 80;
/** Lines kept on screen; past this the oldest go, in chunks, so trimming is rare. */
const MAX_LINES = 50_000;
const TRIM_TO = 45_000;

type StreamStatus = "connecting" | "live" | "ended" | "error";

const LEVEL_LABEL: Record<LogLevel, string> = {
  error: "Error",
  warn: "Warn",
  info: "Info",
  debug: "Debug",
};

const LEVEL_ROW: Record<LogLevel, string> = {
  error: "bg-status-critical/[0.07]",
  warn: "bg-status-warning/[0.08]",
  info: "",
  debug: "",
};

const LEVEL_GUTTER: Record<LogLevel, string> = {
  error: "text-status-critical",
  warn: "text-status-warning",
  info: "",
  debug: "",
};

function useStoredToggle(key: string, initial: boolean) {
  const [value, setValue] = useState(() => {
    if (typeof window === "undefined") return initial;
    try {
      const stored = window.localStorage.getItem(key);
      return stored === null ? initial : stored === "1";
    } catch {
      return initial;
    }
  });
  const toggle = useCallback(() => {
    setValue((current) => {
      const next = !current;
      try {
        window.localStorage.setItem(key, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, [key]);
  return [value, toggle] as const;
}

function segmentStyle(segment: MarkedSegment): CSSProperties | undefined {
  if (
    !segment.fg &&
    !segment.bg &&
    !segment.bold &&
    !segment.dim &&
    !segment.italic &&
    !segment.underline
  ) {
    return undefined;
  }
  return {
    color: segment.fg ? ansiCss(segment.fg) : undefined,
    backgroundColor: segment.bg ? ansiCss(segment.bg) : undefined,
    fontWeight: segment.bold ? 600 : undefined,
    opacity: segment.dim ? 0.7 : undefined,
    fontStyle: segment.italic ? "italic" : undefined,
    textDecoration: segment.underline ? "underline" : undefined,
  };
}

function LineContent({
  line,
  ranges,
}: {
  line: LogLine;
  ranges: readonly { start: number; end: number; current: boolean }[];
}) {
  const segments = markSegments(line.segments, ranges);
  if (segments.length === 0) return <>{"​"}</>;
  return (
    <>
      {segments.map((segment, index) => {
        const style = segmentStyle(segment);
        const key = `${index}-${segment.text.length}`;
        if (segment.mark === "none") {
          return style ? (
            <span key={key} style={style}>
              {segment.text}
            </span>
          ) : (
            segment.text
          );
        }
        return (
          <mark
            key={key}
            data-current={segment.mark === "current" ? "" : undefined}
            style={segment.mark === "current" ? undefined : style}
            className={cn(
              "rounded-[2px] text-inherit",
              segment.mark === "current"
                ? "bg-accent-strong text-background"
                : "bg-status-warning/35",
            )}
          >
            {segment.text}
          </mark>
        );
      })}
    </>
  );
}

function ToolButton({
  label,
  pressed,
  onClick,
  disabled,
  children,
}: {
  label: string;
  pressed?: boolean;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "size-7 text-muted-foreground",
        pressed && "bg-surface text-accent-strong dark:bg-muted/70",
      )}
    >
      {children}
    </Button>
  );
}

function StatusLine({
  status,
  error,
  frozen,
  count,
  trimmed,
  onRetry,
}: {
  status: StreamStatus;
  error: string | null;
  frozen: boolean;
  count: number;
  trimmed: number;
  onRetry: () => void;
}) {
  const word = frozen
    ? "paused"
    : status === "connecting"
      ? "connecting"
      : status === "live"
        ? "live"
        : status === "ended"
          ? "ended"
          : "failed";
  return (
    <span className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          frozen
            ? "bg-status-warning"
            : status === "live"
              ? "bg-status-good motion-safe:animate-pulse"
              : status === "error"
                ? "bg-status-critical"
                : status === "connecting"
                  ? "bg-muted-foreground/50 motion-safe:animate-pulse"
                  : "bg-muted-foreground/50",
        )}
      />
      <span className="shrink-0">{word}</span>
      {status === "error" && error ? (
        <span
          role="alert"
          title={error}
          className="min-w-0 truncate text-status-critical"
        >
          {error}
        </span>
      ) : null}
      {count > 0 ? (
        <span className="shrink-0 tabular-nums">
          {count.toLocaleString()} lines
          {trimmed > 0 ? ` · ${trimmed.toLocaleString()} trimmed` : ""}
        </span>
      ) : null}
      {status === "error" || status === "ended" ? (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex shrink-0 items-center gap-1 rounded-sm text-muted-foreground hover:text-accent-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
        >
          <RotateCcw className="size-3" />
          {status === "error" ? "Retry" : "Reload"}
        </button>
      ) : null}
    </span>
  );
}

function Outline({
  phases,
  activeIndex,
  status,
  failed,
  onJump,
}: {
  phases: readonly PhaseSpan[];
  activeIndex: number;
  status: StreamStatus;
  failed: boolean;
  onJump: (row: number) => void;
}) {
  const last = phases.length - 1;
  return (
    <nav
      aria-label="Steps"
      className="hidden w-40 shrink-0 flex-col border-r border-border/60 py-1.5 md:flex"
    >
      {phases.map((span, index) => {
        const running = index === last && status === "live";
        const broken = index === last && failed && status !== "live";
        return (
          <button
            key={span.phase}
            type="button"
            onClick={() => onJump(span.start)}
            aria-current={index === activeIndex ? "step" : undefined}
            className={cn(
              "flex h-7 items-center gap-2 px-3 text-left text-xs transition-colors hover:bg-surface hover:text-accent-strong focus-visible:bg-surface focus-visible:outline-none dark:hover:bg-muted/50",
              index === activeIndex
                ? "font-medium text-accent-strong"
                : "text-muted-foreground",
            )}
          >
            <span className="flex size-3 shrink-0 items-center justify-center">
              {broken ? (
                <X
                  className="size-3 text-status-critical"
                  aria-label="failed"
                />
              ) : running ? (
                <span
                  role="img"
                  aria-label="running"
                  className="size-1.5 rounded-full bg-status-warning motion-safe:animate-pulse"
                />
              ) : (
                <Check className="size-3 text-status-good" aria-label="done" />
              )}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {PHASE_LABEL[span.phase]}
            </span>
            <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground/80">
              {span.end - span.start}
            </span>
          </button>
        );
      })}
    </nav>
  );
}

export interface LogViewerProps {
  /** Null shows the empty label and opens nothing. */
  source: LogSource | null;
  /** Changing this restarts the stream and clears the view. */
  sourceKey: string;
  label: ReactNode;
  /** Extra controls in the header: pickers for what to stream. */
  controls?: ReactNode;
  /** Detect build steps and show them as an outline. */
  outline?: boolean;
  /** The run failed: its last step is marked as where it broke. */
  failed?: boolean;
  /** Offer level filters when lines carry levels. */
  levels?: boolean;
  /** Offer Pause, which holds incoming lines until resumed. */
  pausable?: boolean;
  /** Download name, without the extension. */
  fileName: string;
  emptyLabel?: string;
  /** The server ended the stream (`end`), e.g. a build finished. */
  onEnd?: () => void;
  heightClassName?: string;
  className?: string;
}

/**
 * A live log in the CodeBlock's look: a height-capped, virtualised view over
 * one SSE stream that follows the tail while you are at the bottom, stops when
 * you scroll up (with a pill to jump back), searches with highlights, colours
 * ANSI, and outlines build steps when it recognises them.
 */
export function LogViewer({
  source,
  sourceKey,
  label,
  controls,
  outline = false,
  failed = false,
  levels = false,
  pausable = false,
  fileName,
  emptyLabel = "No output",
  onEnd,
  heightClassName = "h-[60vh] min-h-80",
  className,
}: LogViewerProps) {
  const [lines, setLines] = useState<LogLine[]>([]);
  const [received, setReceived] = useState(0);
  const [status, setStatus] = useState<StreamStatus>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [frozen, setFrozen] = useState(false);
  const [following, setFollowing] = useState(true);
  const [pausedAt, setPausedAt] = useState(0);
  const [wrap, toggleWrap] = useStoredToggle("cloud:log-wrap", false);
  const [showTime, toggleTime] = useStoredToggle("cloud:log-time", false);
  const [outlineOpen, toggleOutline] = useStoredToggle(
    "cloud:log-outline",
    true,
  );
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState(-1);
  const [levelFilter, setLevelFilter] = useState<LogLevel[]>([]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(600);
  const [, setLayoutTick] = useState(0);

  const scroller = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const followingRef = useRef(true);
  const frozenRef = useRef(false);
  const held = useRef<LogLine[]>([]);
  const heights = useRef(new RowHeights(ROW_PX));
  const firstNumber = useRef<number | null>(null);
  const measureFrame = useRef<number | null>(null);
  const observer = useRef<ResizeObserver | null>(null);
  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;
  const { copied, copy } = useCopy();

  useSlashFocus(searchInput);

  const setFollow = useCallback((next: boolean, receivedNow: number) => {
    if (followingRef.current === next) return;
    followingRef.current = next;
    setFollowing(next);
    if (!next) setPausedAt(receivedNow);
  }, []);

  const receivedRef = useRef(0);

  // One stream per source and attempt; lines are batched so a replayed build
  // log of thousands of lines costs a handful of renders, not thousands.
  // `source` is rebuilt by callers on every render; `sourceKey` names it.
  useEffect(() => {
    setLines([]);
    setReceived(0);
    receivedRef.current = 0;
    setError(null);
    setFrozen(false);
    frozenRef.current = false;
    held.current = [];
    followingRef.current = true;
    setFollowing(true);
    setPausedAt(0);
    setCurrent(-1);
    if (!source) {
      setStatus("ended");
      return;
    }
    setStatus("connecting");
    const controller = new AbortController();
    let pending: LogLine[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null;
    let number = 0;

    const drain = () => {
      timer = null;
      const batch = pending;
      pending = [];
      if (batch.length === 0) return;
      receivedRef.current += batch.length;
      setReceived(receivedRef.current);
      if (frozenRef.current) {
        held.current.push(...batch);
        return;
      }
      setLines((previous) => appendCapped(previous, batch));
    };

    streamLog(
      source,
      {
        onLine: (raw) => {
          number += 1;
          pending.push(toLogLine(raw, number, Date.now()));
          setStatus((value) => (value === "connecting" ? "live" : value));
          if (timer === null) timer = setTimeout(drain, FLUSH_MS);
        },
        onEnd: () => {
          onEndRef.current?.();
        },
      },
      controller.signal,
    )
      .then(() => {
        if (controller.signal.aborted) return;
        if (timer !== null) clearTimeout(timer);
        drain();
        setStatus("ended");
      })
      .catch((thrown: unknown) => {
        if (controller.signal.aborted) return;
        if (timer !== null) clearTimeout(timer);
        drain();
        setStatus("error");
        setError(runtimeErrorMessage(thrown));
      });
    return () => {
      controller.abort();
      if (timer !== null) clearTimeout(timer);
    };
  }, [sourceKey, attempt]);

  const levelCounts = useMemo(() => {
    const counts: Record<LogLevel, number> = {
      error: 0,
      warn: 0,
      info: 0,
      debug: 0,
    };
    if (!levels) return counts;
    for (const line of lines) if (line.level) counts[line.level] += 1;
    return counts;
  }, [lines, levels]);

  const rows = useMemo(
    () =>
      levelFilter.length === 0
        ? lines
        : lines.filter(
            (line) => line.level !== null && levelFilter.includes(line.level),
          ),
    [lines, levelFilter],
  );

  const texts = useMemo(() => rows.map((line) => line.text), [rows]);
  const phases = useMemo(
    () => (outline ? detectPhases(texts) : []),
    [outline, texts],
  );
  const matches = useMemo(() => findMatches(texts, query), [texts, query]);

  const rangesByRow = useMemo(() => {
    const map = new Map<
      number,
      { start: number; end: number; current: boolean }[]
    >();
    matches.forEach((match, index) => {
      const list = map.get(match.row) ?? [];
      list.push({
        start: match.start,
        end: match.end,
        current: index === current,
      });
      map.set(match.row, list);
    });
    return map;
  }, [matches, current]);

  const maxChars = useMemo(() => {
    let max = 0;
    for (const line of rows) if (line.text.length > max) max = line.text.length;
    return max;
  }, [rows]);
  const lastNumber = rows.at(-1)?.number ?? 0;
  // Line numbers count from the stream's start, so the first kept one says how many went.
  const trimmed = Math.max(0, (lines[0]?.number ?? 1) - 1);
  const gutterCh = Math.max(3, String(lastNumber).length) + 1;

  // Keep the height model aligned with the rows: appends grow it, anything
  // that changes which line sits at the top (a filter, a trim) starts over.
  const model = heights.current;
  const first = rows[0]?.number ?? null;
  if (first !== firstNumber.current || rows.length < model.count) {
    model.reset(rows.length);
    firstNumber.current = first;
  } else if (rows.length !== model.count) {
    model.resize(rows.length);
  }

  useEffect(() => {
    // Unwrapped rows are exactly one line tall; measurements from a wrapped
    // view would be wrong for them.
    heights.current.reset(heights.current.count);
    setLayoutTick((tick) => tick + 1);
  }, [wrap]);

  useEffect(() => {
    if (!wrap) return;
    const resize = new ResizeObserver((entries) => {
      let changed = false;
      for (const entry of entries) {
        const element = entry.target;
        if (!(element instanceof HTMLElement)) continue;
        const row = Number(element.dataset.row);
        if (!Number.isInteger(row)) continue;
        const height = Math.round(
          entry.borderBoxSize[0]?.blockSize ?? element.offsetHeight,
        );
        if (heights.current.set(row, height)) changed = true;
      }
      if (changed && measureFrame.current === null) {
        measureFrame.current = requestAnimationFrame(() => {
          measureFrame.current = null;
          setLayoutTick((tick) => tick + 1);
        });
      }
    });
    observer.current = resize;
    return () => {
      resize.disconnect();
      observer.current = null;
      if (measureFrame.current !== null) {
        cancelAnimationFrame(measureFrame.current);
        measureFrame.current = null;
      }
    };
  }, [wrap]);

  const observeRow = useCallback((element: HTMLDivElement | null) => {
    if (element) observer.current?.observe(element);
  }, []);

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const resize = new ResizeObserver(() =>
      setViewportHeight(element.clientHeight),
    );
    resize.observe(element);
    setViewportHeight(element.clientHeight);
    return () => resize.disconnect();
  }, []);

  const total = model.total;
  const start = Math.max(0, model.indexAt(scrollTop) - OVERSCAN);
  const end = Math.min(
    rows.length,
    model.indexAt(scrollTop + viewportHeight) + OVERSCAN + 1,
  );
  const topPad = model.offsetOf(start);
  const bottomPad = Math.max(0, total - model.offsetOf(end));
  const topRow = model.indexAt(scrollTop);
  const activePhase = phaseAt(phases, topRow);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !followingRef.current) return;
    element.scrollTop = element.scrollHeight;
  });

  const onScroll = () => {
    const element = scroller.current;
    if (!element) return;
    setScrollTop(element.scrollTop);
    const atBottom =
      element.scrollHeight - element.scrollTop - element.clientHeight <
      STICK_PX;
    if (frozenRef.current) return;
    setFollow(atBottom, receivedRef.current);
  };

  const scrollToRow = useCallback(
    (row: number, align: "start" | "center") => {
      const element = scroller.current;
      if (!element) return;
      setFollow(false, receivedRef.current);
      const offset = heights.current.offsetOf(row);
      element.scrollTop =
        align === "center"
          ? Math.max(0, offset - element.clientHeight / 2 + ROW_PX)
          : offset;
    },
    [setFollow],
  );

  const goToMatch = (index: number) => {
    setCurrent(index);
    const match = matches[index];
    if (match) scrollToRow(match.row, "center");
  };

  // A new query lands on the first hit at or below what is on screen.
  useEffect(() => {
    if (query.trim() === "") {
      setCurrent(-1);
      return;
    }
    const index = nearestMatch(matches, topRow);
    setCurrent(index);
    const match = matches[index];
    if (match) scrollToRow(match.row, "center");
  }, [query]);

  // Unwrapped lines scroll sideways; bring the focused hit into view.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || wrap || current < 0) return;
    const mark = element.querySelector<HTMLElement>("[data-current]");
    if (!mark) return;
    const box = element.getBoundingClientRect();
    const hit = mark.getBoundingClientRect();
    if (hit.left < box.left + 40 || hit.right > box.right - 16) {
      element.scrollLeft += hit.left - box.left - box.width / 3;
    }
  }, [current, wrap]);

  const jumpToLive = () => {
    if (frozenRef.current) {
      frozenRef.current = false;
      setFrozen(false);
      const batch = held.current;
      held.current = [];
      if (batch.length > 0) {
        setLines((previous) => appendCapped(previous, batch));
      }
    }
    followingRef.current = true;
    setFollowing(true);
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  const toggleFrozen = () => {
    if (frozenRef.current) {
      jumpToLive();
      return;
    }
    frozenRef.current = true;
    setFrozen(true);
    followingRef.current = false;
    setFollowing(false);
    setPausedAt(receivedRef.current);
  };

  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      goToMatch(stepMatch(current, matches.length, event.shiftKey ? -1 : 1));
    } else if (event.key === "Escape") {
      if (query) {
        event.stopPropagation();
        setQuery("");
      } else {
        searchInput.current?.blur();
      }
    }
  };

  const download = () => {
    const blob = new Blob([`${linesToText(lines, true)}\n`], {
      type: "text/plain;charset=utf-8",
    });
    const href = URL.createObjectURL(blob);
    try {
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = `${fileName}.log`;
      anchor.click();
    } finally {
      setTimeout(() => URL.revokeObjectURL(href), 1_000);
    }
  };

  const fresh = Math.max(0, received - pausedAt);
  const showPill =
    (!following || frozen) && (fresh > 0 || frozen || status === "live");
  const presentLevels = LOG_LEVELS.filter((level) => levelCounts[level] > 0);
  const hasPhases = phases.length > 0;
  const matchLabel =
    query.trim() === ""
      ? null
      : matches.length === 0
        ? "0"
        : `${current + 1}/${matches.length >= MATCH_CAP ? `${MATCH_CAP}+` : matches.length}`;

  return (
    <section
      aria-label={typeof label === "string" ? label : "Log"}
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-sm bg-surface/70 dark:bg-surface/80",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border/60 py-1.5 pr-1.5 pl-3">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <span className="shrink-0 font-mono text-[11px] text-accent-strong">
            {label}
          </span>
          <StatusLine
            status={status}
            error={error}
            frozen={frozen}
            count={lines.length}
            trimmed={trimmed}
            onRetry={() => setAttempt((value) => value + 1)}
          />
        </div>
        {controls ? (
          <div className="flex shrink-0 flex-wrap items-center gap-1">
            {controls}
          </div>
        ) : null}
        <div className="flex w-full items-center gap-1 sm:w-auto">
          <div className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md bg-background/70 px-2 transition-colors focus-within:bg-background focus-within:ring-2 focus-within:ring-ring/30 sm:w-52 sm:flex-none dark:bg-background/40">
            <SearchIcon
              aria-hidden
              className="size-3.5 shrink-0 text-muted-foreground"
            />
            <input
              ref={searchInput}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={onSearchKey}
              placeholder="Search log"
              aria-label="Search log"
              spellCheck={false}
              className="h-full min-w-0 flex-1 bg-transparent text-xs text-accent-strong outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {matchLabel !== null ? (
              <span
                aria-live="polite"
                className={cn(
                  "shrink-0 font-mono text-[10px] tabular-nums",
                  matches.length === 0
                    ? "text-status-critical"
                    : "text-muted-foreground",
                )}
              >
                {matchLabel}
              </span>
            ) : (
              <kbd className="hidden shrink-0 rounded border border-border/80 px-1 font-mono text-[10px] text-muted-foreground sm:inline">
                /
              </kbd>
            )}
          </div>
          <ToolButton
            label="Previous match"
            disabled={matches.length === 0}
            onClick={() => goToMatch(stepMatch(current, matches.length, -1))}
          >
            <ChevronUp />
          </ToolButton>
          <ToolButton
            label="Next match"
            disabled={matches.length === 0}
            onClick={() => goToMatch(stepMatch(current, matches.length, 1))}
          >
            <ChevronDown />
          </ToolButton>
          <span aria-hidden className="mx-0.5 h-4 w-px bg-border" />
          {hasPhases ? (
            <span className="hidden md:inline-flex">
              <ToolButton
                label="Steps"
                pressed={outlineOpen}
                onClick={toggleOutline}
              >
                <ListTree />
              </ToolButton>
            </span>
          ) : null}
          <ToolButton
            label="Timestamps"
            pressed={showTime}
            onClick={toggleTime}
          >
            <Clock />
          </ToolButton>
          <ToolButton label="Wrap lines" pressed={wrap} onClick={toggleWrap}>
            <WrapText />
          </ToolButton>
          {pausable ? (
            <ToolButton
              label={frozen ? "Resume" : "Pause"}
              pressed={frozen}
              onClick={toggleFrozen}
            >
              {frozen ? <Play /> : <Pause />}
            </ToolButton>
          ) : null}
          <ToolButton
            label={copied ? "Copied" : "Copy log"}
            disabled={lines.length === 0}
            onClick={() => void copy(linesToText(lines))}
          >
            {copied ? <Check className="text-status-good" /> : <Copy />}
          </ToolButton>
          <ToolButton
            label="Download .log"
            disabled={lines.length === 0}
            onClick={download}
          >
            <Download />
          </ToolButton>
        </div>
        {presentLevels.length > 0 ? (
          <div
            role="group"
            aria-label="Levels"
            className="flex w-full items-center gap-1 pb-0.5"
          >
            {presentLevels.map((level) => {
              const on = levelFilter.includes(level);
              return (
                <button
                  key={level}
                  type="button"
                  aria-pressed={on}
                  onClick={() =>
                    setLevelFilter((currentLevels) =>
                      on
                        ? currentLevels.filter((entry) => entry !== level)
                        : [...currentLevels, level],
                    )
                  }
                  className={cn(
                    "flex h-6 items-center gap-1.5 rounded-sm px-2 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40",
                    on
                      ? "bg-background text-accent-strong dark:bg-muted/70"
                      : "text-muted-foreground hover:bg-background/60 hover:text-accent-strong",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "size-1.5 rounded-full",
                      level === "error"
                        ? "bg-status-critical"
                        : level === "warn"
                          ? "bg-status-warning"
                          : level === "info"
                            ? "bg-status-info"
                            : "bg-muted-foreground/50",
                    )}
                  />
                  {LEVEL_LABEL[level]}
                  <span className="tabular-nums text-muted-foreground">
                    {levelCounts[level]}
                  </span>
                </button>
              );
            })}
            {levelFilter.length > 0 ? (
              <button
                type="button"
                onClick={() => setLevelFilter([])}
                className="ml-1 text-[11px] text-muted-foreground hover:text-accent-strong"
              >
                Clear
              </button>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={cn("relative flex min-h-0", heightClassName)}>
        {hasPhases && outlineOpen ? (
          <Outline
            phases={phases}
            activeIndex={activeIndex(activePhase, following, phases.length)}
            status={status}
            failed={failed}
            onJump={(row) => scrollToRow(row, "start")}
          />
        ) : null}
        <div
          ref={scroller}
          onScroll={onScroll}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region takes focus so it scrolls by keyboard
          tabIndex={0}
          role="log"
          aria-live="off"
          aria-label={typeof label === "string" ? label : "Log output"}
          className="min-w-0 flex-1 overflow-auto overscroll-contain py-2 font-mono text-xs leading-5 text-accent-strong [scrollbar-width:thin] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30 focus-visible:ring-inset"
        >
          {rows.length === 0 ? (
            <p className="px-3 text-muted-foreground">
              {status === "connecting" || status === "live" ? (
                <span className="motion-safe:animate-pulse">
                  Waiting for output
                </span>
              ) : status === "error" ? (
                "—"
              ) : levelFilter.length > 0 ? (
                "No lines at these levels"
              ) : (
                emptyLabel
              )}
            </p>
          ) : (
            <div
              className={cn(wrap ? "w-full" : "w-max min-w-full")}
              style={
                wrap
                  ? undefined
                  : {
                      minWidth: `max(100%, calc(${maxChars + gutterCh + (showTime ? 14 : 0)}ch + 2rem))`,
                    }
              }
            >
              <div style={{ height: topPad }} />
              {rows.slice(start, end).map((line, offset) => {
                const row = start + offset;
                const ranges = rangesByRow.get(row) ?? [];
                return (
                  <div
                    key={line.number}
                    ref={wrap ? observeRow : undefined}
                    data-row={row}
                    className={cn(
                      "flex pr-4 hover:bg-background/50 dark:hover:bg-background/25",
                      wrap ? "min-h-5" : "h-5",
                      line.level ? LEVEL_ROW[line.level] : "",
                    )}
                  >
                    <span
                      aria-hidden
                      style={{ width: `${gutterCh}ch` }}
                      className={cn(
                        "shrink-0 pr-3 text-right tabular-nums text-muted-foreground/55 select-none",
                        line.level ? LEVEL_GUTTER[line.level] : "",
                      )}
                    >
                      {line.number}
                    </span>
                    {showTime ? (
                      <span
                        className={cn(
                          "w-[14ch] shrink-0 pr-3 tabular-nums select-none",
                          line.stamped
                            ? "text-muted-foreground"
                            : "text-muted-foreground/50",
                        )}
                        title={new Date(line.at).toISOString()}
                      >
                        {clockTime(line.at)}
                      </span>
                    ) : null}
                    <span
                      className={cn(
                        "min-w-0 pl-1",
                        wrap
                          ? "break-words whitespace-pre-wrap [overflow-wrap:anywhere]"
                          : "whitespace-pre",
                      )}
                    >
                      <LineContent line={line} ranges={ranges} />
                    </span>
                  </div>
                );
              })}
              <div style={{ height: bottomPad }} />
            </div>
          )}
        </div>
        {showPill ? (
          <button
            type="button"
            onClick={jumpToLive}
            className="absolute bottom-3 left-1/2 z-10 flex h-7 -translate-x-1/2 items-center gap-1.5 rounded-full bg-accent-strong px-3 text-xs font-medium text-background shadow-md shadow-black/10 transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            Jump to live
            <ArrowDown className="size-3.5" />
            {fresh > 0 ? (
              <span className="tabular-nums opacity-75">
                {fresh.toLocaleString()} new
              </span>
            ) : null}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** While following a live build, the outline marks the newest step, not the one at the top. */
function activeIndex(atTop: number, following: boolean, count: number): number {
  return following ? count - 1 : atTop;
}

function appendCapped(previous: LogLine[], batch: LogLine[]): LogLine[] {
  const next = previous.concat(batch);
  return next.length <= MAX_LINES ? next : next.slice(next.length - TRIM_TO);
}
