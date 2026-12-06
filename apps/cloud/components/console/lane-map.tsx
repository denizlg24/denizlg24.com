"use client";

import { cn } from "@repo/ui/utils";
import Link from "next/link";
import { useLayoutEffect, useRef, useState } from "react";
import type { MapNodeMeta } from "@/lib/console/group-model";
import {
  KIND_LABEL,
  KINDS,
  type Kind,
  LANE_OF_KIND,
  LANES,
} from "@/lib/console/kinds";
import {
  type LaneLayout,
  type LaneSlot,
  neighbourhood,
  type RoutedEdge,
} from "@/lib/console/lanes";
import { resourceHref } from "@/lib/console/routes";
import { KindIcon, StateDot } from "./glyphs";

const ROW = 28;
const HEADER = 30;
const BLOCK_GAP = 18;
const CORNER = 6;
const EXIT_PAD = 6;

interface Placed {
  slot: LaneSlot;
  column: number;
  y: number;
}

/** Vertical positions: rows stack, a new block opens with a labelled gap. */
function place(layout: LaneLayout): {
  placed: Map<string, Placed>;
  height: number;
  gaps: { column: number; y: number; block: number }[];
} {
  const placed = new Map<string, Placed>();
  const gaps: { column: number; y: number; block: number }[] = [];
  let height = HEADER;
  layout.columns.forEach((column, index) => {
    let y = HEADER;
    let previous: number | null = null;
    for (const slot of column.slots) {
      if (previous !== null && slot.block !== previous) {
        gaps.push({ column: index, y, block: slot.block });
        y += BLOCK_GAP;
      }
      previous = slot.block;
      placed.set(slot.id, { slot, column: index, y: y + ROW / 2 });
      y += ROW;
    }
    height = Math.max(height, y);
  });
  return { placed, height, gaps };
}

function laneTitle(kinds: Kind[]): string {
  return (
    KINDS.filter((kind) => kinds.includes(kind) && kind !== "external")
      .map((kind) => KIND_LABEL[kind])
      .join(" · ") || "External"
  );
}

/** A horizontal–vertical–horizontal run with rounded corners. */
function elbow(
  x1: number,
  y1: number,
  xm: number,
  y2: number,
  x2: number,
): string {
  const dy = y2 - y1;
  if (Math.abs(dy) < 0.5) return `H ${x2}`;
  const sx = Math.sign(xm - x1) || 1;
  const sx2 = Math.sign(x2 - xm) || 1;
  const sy = Math.sign(dy);
  const r = Math.min(
    CORNER,
    Math.abs(dy) / 2,
    Math.abs(xm - x1),
    Math.abs(x2 - xm),
  );
  return [
    `H ${xm - sx * r}`,
    `Q ${xm} ${y1} ${xm} ${y1 + sy * r}`,
    `V ${y2 - sy * r}`,
    `Q ${xm} ${y2} ${xm + sx2 * r} ${y2}`,
    `H ${x2}`,
  ].join(" ");
}

export function LaneMap({
  layout,
  meta,
  hovered,
  onHover,
}: {
  layout: LaneLayout;
  meta: ReadonlyMap<string, MapNodeMeta>;
  hovered: string | null;
  onHover: (id: string | null) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const nodeRefs = useRef(new Map<string, HTMLAnchorElement>());
  const [width, setWidth] = useState(0);
  const [nodeWidths, setNodeWidths] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Edges leave from the end of each label, so measure the rendered labels
  // once their column width is known.
  useLayoutEffect(() => {
    if (width === 0) return;
    const next = new Map<string, number>();
    for (const [id, element] of nodeRefs.current) {
      next.set(id, element.offsetWidth);
    }
    setNodeWidths((previous) =>
      previous.size === next.size &&
      [...next].every(([id, value]) => previous.get(id) === value)
        ? previous
        : next,
    );
  }, [width, layout]);

  const columns = layout.columns.length;
  const gutter = width < 480 ? 28 : 44;
  // Columns share the width by their longest label, within limits, so a lane
  // of long database names is not truncated to make room for a short one.
  const weights = layout.columns.map((column) => {
    const longest = column.slots.reduce((max, slot) => {
      const node = slot.kind === "node" ? meta.get(slot.id) : undefined;
      const length = node ? (node.ghost ? node.group : node.name).length : 0;
      return Math.max(max, length);
    }, 0);
    return Math.min(30, Math.max(10, longest)) + 5;
  });
  const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
  const available = Math.max(0, width - gutter * (columns - 1));
  const widthOf = (column: number) =>
    totalWeight === 0 ? 0 : (available * (weights[column] ?? 0)) / totalWeight;
  const left = (column: number) => {
    let x = 0;
    for (let index = 0; index < column; index += 1)
      x += widthOf(index) + gutter;
    return x;
  };
  const right = (column: number) => left(column) + widthOf(column);
  const { placed, height, gaps } = place(layout);

  // One vertical track per (gutter, target), so edges into one node merge
  // into a single bus and different targets never share a vertical line.
  const tracks = new Map<string, number>();
  const gutterTargets = new Map<number, { target: string; y: number }[]>();
  for (const edge of layout.edges) {
    if (edge.sameLane) continue;
    for (let index = 0; index < edge.path.length - 1; index += 1) {
      const a = placed.get(edge.path[index] ?? "");
      const b = placed.get(edge.path[index + 1] ?? "");
      if (!a || !b) continue;
      const gutterIndex = Math.min(a.column, b.column);
      const list = gutterTargets.get(gutterIndex) ?? [];
      const target = edge.path[index + 1] ?? "";
      if (!list.some((entry) => entry.target === target)) {
        list.push({ target, y: b.y });
      }
      gutterTargets.set(gutterIndex, list);
    }
  }
  for (const [gutterIndex, list] of gutterTargets) {
    list.sort((a, b) => a.y - b.y || (a.target < b.target ? -1 : 1));
    list.forEach((entry, index) => {
      const start = right(gutterIndex);
      tracks.set(
        `${gutterIndex}:${entry.target}`,
        start + (gutter * (index + 1)) / (list.length + 1),
      );
    });
  }

  const exitX = (id: string, column: number, rightward: boolean): number => {
    const slot = placed.get(id)?.slot;
    if (slot?.kind === "pass") {
      return rightward ? right(column) : left(column);
    }
    if (!rightward) return left(column);
    const measured = nodeWidths.get(id);
    return Math.min(
      right(column),
      left(column) + (measured ?? widthOf(column)) + EXIT_PAD,
    );
  };

  const pathFor = (edge: RoutedEdge): string | null => {
    const first = placed.get(edge.from);
    if (!first) return null;
    if (edge.sameLane) {
      const last = placed.get(edge.to);
      if (!last) return null;
      const x = right(first.column);
      return `M ${x} ${first.y} C ${x + 18} ${first.y}, ${x + 18} ${last.y}, ${x} ${last.y}`;
    }
    const rightward =
      (placed.get(edge.to)?.column ?? first.column) > first.column;
    let d = `M ${exitX(edge.from, first.column, rightward)} ${first.y}`;
    let current = first;
    for (let index = 1; index < edge.path.length; index += 1) {
      const id = edge.path[index] ?? "";
      const next = placed.get(id);
      if (!next) return null;
      const gutterIndex = Math.min(current.column, next.column);
      const track =
        tracks.get(`${gutterIndex}:${id}`) ?? right(gutterIndex) + gutter / 2;
      const entry = rightward ? left(next.column) : right(next.column);
      const startX = exitX(
        edge.path[index - 1] ?? "",
        current.column,
        rightward,
      );
      d += ` ${elbow(startX, current.y, track, next.y, entry)}`;
      if (next.slot.kind === "pass") {
        d += ` H ${exitX(id, next.column, rightward)}`;
      }
      current = next;
    }
    return d;
  };

  const focus = hovered ? neighbourhood(layout.edges, hovered) : null;
  const ordered = focus
    ? [...layout.edges].sort(
        (a, b) => Number(focus.edges.has(a.id)) - Number(focus.edges.has(b.id)),
      )
    : layout.edges;

  const laneKinds = layout.columns.map((column) =>
    column.slots.flatMap((slot) => {
      const node = slot.kind === "node" ? meta.get(slot.id) : null;
      return node && !node.ghost ? [node.kind] : [];
    }),
  );

  return (
    <div
      ref={containerRef}
      className="relative w-full"
      style={{ height }}
      onMouseLeave={() => onHover(null)}
    >
      {width > 0 ? (
        <>
          {layout.columns.map((column, index) => (
            <span
              key={column.lane}
              className="absolute top-0 truncate text-[11px] font-medium uppercase tracking-[0.08em] text-muted-foreground"
              style={{ left: left(index), width: widthOf(index) }}
            >
              {laneTitle(
                laneKinds[index]?.length
                  ? (laneKinds[index] ?? [])
                  : KINDS.filter(
                      (kind) =>
                        LANES.indexOf(LANE_OF_KIND[kind]) === column.lane,
                    ),
              )}
            </span>
          ))}
          {gaps.map((gap) => (
            <span
              key={`${gap.column}-${gap.block}`}
              className="absolute text-[10px] uppercase tracking-[0.08em] text-muted-foreground/70"
              style={{
                left: left(gap.column),
                top: gap.y + 2,
                width: widthOf(gap.column),
              }}
            >
              {gap.block === 1 ? "External" : "Other groups"}
            </span>
          ))}
          <svg
            aria-hidden
            className="pointer-events-none absolute inset-0 overflow-visible"
            width={width}
            height={height}
          >
            {ordered.map((edge) => {
              const d = pathFor(edge);
              if (!d) return null;
              const lit = focus?.edges.has(edge.id) ?? false;
              const end = placed.get(edge.to);
              const endX = end
                ? edge.sameLane
                  ? right(end.column)
                  : (placed.get(edge.from)?.column ?? 0) < end.column
                    ? left(end.column)
                    : right(end.column)
                : 0;
              return (
                <g
                  key={edge.id}
                  className={cn(
                    "transition-opacity duration-150",
                    focus && !lit && "opacity-30",
                  )}
                >
                  <path
                    d={d}
                    fill="none"
                    strokeWidth={lit ? 1.5 : 1.25}
                    strokeLinecap="round"
                    className={cn(
                      "transition-colors duration-150",
                      lit
                        ? "stroke-accent-strong"
                        : "stroke-muted-foreground/35",
                    )}
                  />
                  {end ? (
                    <circle
                      cx={endX}
                      cy={end.y}
                      r={2}
                      className={
                        lit ? "fill-accent-strong" : "fill-muted-foreground/50"
                      }
                    />
                  ) : null}
                </g>
              );
            })}
          </svg>
        </>
      ) : null}
      {layout.columns.flatMap((column, index) =>
        column.slots.flatMap((slot) => {
          if (slot.kind !== "node") return [];
          const node = meta.get(slot.id);
          const at = placed.get(slot.id);
          if (!node || !at) return [];
          const href = resourceHref(node.id);
          const dim = focus !== null && !focus.nodes.has(node.id);
          const active = hovered === node.id;
          return [
            <Link
              key={node.id}
              href={href ?? "#"}
              ref={(element) => {
                if (element) nodeRefs.current.set(node.id, element);
                else nodeRefs.current.delete(node.id);
              }}
              onMouseEnter={() => onHover(node.id)}
              onFocus={() => onHover(node.id)}
              onBlur={() => onHover(null)}
              title={node.ghost ? `${node.group}/${node.name}` : node.name}
              className={cn(
                "absolute flex items-center gap-1.5 border-l pr-1.5 pl-2 text-xs transition-[opacity,color,border-color,background-color] duration-150 focus-visible:outline-none",
                node.ghost
                  ? "border-dashed border-muted-foreground/50"
                  : "border-border",
                active && "border-accent-strong bg-surface/70",
                dim && "opacity-40",
              )}
              style={{
                left: left(index),
                top: at.y - ROW / 2 + 3,
                height: ROW - 6,
                maxWidth: widthOf(index),
                visibility: width > 0 ? "visible" : "hidden",
              }}
            >
              <KindIcon
                kind={node.kind}
                className="size-3 text-muted-foreground"
              />
              <span
                className={cn(
                  "min-w-0 truncate",
                  node.ghost ? "text-muted-foreground" : "text-accent-strong",
                )}
              >
                {node.ghost ? (
                  <span className="font-mono text-[11px]">{node.group}</span>
                ) : (
                  node.name
                )}
              </span>
              {node.resource &&
              node.resource.provisioningState !== "Succeeded" ? (
                <StateDot state={node.resource.provisioningState} />
              ) : null}
            </Link>,
          ];
        }),
      )}
    </div>
  );
}
