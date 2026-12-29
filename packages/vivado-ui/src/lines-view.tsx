"use client";

import type { VivadoMessageSeverity } from "@repo/schemas/cloud";
import { cn } from "@repo/ui/utils";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { LogLine } from "./log";
import { SERIOUS_TEXT, WARNING_TEXT } from "./marks";

const ROW_PX = 18;
const OVERSCAN = 30;
/** Closer to the end than this counts as being at it. */
const END_PX = ROW_PX * 2;

const SEVERITY_TEXT: Record<VivadoMessageSeverity, string> = {
  error: "text-status-critical",
  critical: SERIOUS_TEXT,
  warning: WARNING_TEXT,
  info: "text-muted-foreground",
};

/** Fixed-height monospace lines; only the ones on screen are in the page. */
export function LinesView({
  lines,
  width,
  label,
  gutter = true,
  follow = false,
  onFollowChange,
}: {
  lines: readonly LogLine[];
  /** Longest line in characters, so scrolling sideways does not jump. */
  width: number;
  label: string;
  gutter?: boolean;
  follow?: boolean;
  onFollowChange?: (follow: boolean) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const lastTop = useRef(0);
  const [view, setView] = useState({ top: 0, height: 600 });

  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setView((current) => ({ ...current, height: element.clientHeight })),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element || !follow) return;
    element.scrollTop = element.scrollHeight;
    lastTop.current = element.scrollTop;
  }, [follow, lines, view.height]);

  const first = Math.max(0, Math.floor(view.top / ROW_PX) - OVERSCAN);
  const last = Math.min(
    lines.length,
    Math.ceil((view.top + view.height) / ROW_PX) + OVERSCAN,
  );
  const digits = String(lines.at(-1)?.number ?? 1).length;

  return (
    <div
      ref={scroller}
      role="log"
      aria-label={label}
      aria-live="off"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scroll area has to be reachable by keyboard
      tabIndex={0}
      onScroll={(event) => {
        const { scrollTop, clientHeight, scrollHeight } = event.currentTarget;
        setView({ top: scrollTop, height: clientHeight });
        const atEnd = scrollHeight - scrollTop - clientHeight < END_PX;
        if (follow && scrollTop < lastTop.current && !atEnd) {
          onFollowChange?.(false);
        } else if (!follow && atEnd && scrollTop > lastTop.current) {
          onFollowChange?.(true);
        }
        lastTop.current = scrollTop;
      }}
      className="min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-xs text-accent-strong outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/40"
    >
      <div
        className="relative min-w-full"
        style={{
          height: lines.length * ROW_PX + 16,
          width: `calc(${width + (gutter ? digits : 0)}ch + 3rem)`,
        }}
      >
        <div className="absolute inset-x-0" style={{ top: first * ROW_PX + 8 }}>
          {lines.slice(first, last).map((line) => (
            <div
              key={line.number}
              className="flex whitespace-pre"
              style={{ height: ROW_PX, lineHeight: `${ROW_PX}px` }}
            >
              {gutter ? (
                <span
                  aria-hidden
                  className="shrink-0 select-none pr-3 pl-3 text-right text-muted-foreground/60 tabular-nums"
                  style={{ width: `calc(${digits}ch + 1.5rem)` }}
                >
                  {line.number}
                </span>
              ) : (
                <span className="w-3 shrink-0" />
              )}
              <span
                className={cn(line.severity && SEVERITY_TEXT[line.severity])}
              >
                {line.text}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
