"use client";

import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { heatScale, heatTone } from "@/lib/heat";
import { squarify } from "@/lib/treemap";
import {
  type PerformanceWindow,
  performanceOf,
  type StockRow,
} from "@/lib/universe";
import { cn, compact, percent } from "@/lib/utils";

const HEAD = 16;
const GAP = 1;
const capOf = (row: StockRow) => row.marketCap ?? 0;
const totalCap = (rows: StockRow[]) =>
  rows.reduce((sum, row) => sum + capOf(row), 0);

/** Rectangles sized by market cap and tinted by return, one block per group. */
export function CapTreemap({
  rows,
  by,
  window,
  limit,
  select,
  selectGroup,
}: {
  rows: StockRow[];
  by?: "sector" | "industry";
  window: PerformanceWindow;
  limit: number;
  select: (symbol: string) => void;
  selectGroup?: (name: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: Math.round(entry.contentRect.width),
        height: Math.round(entry.contentRect.height),
      }),
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const sized = useMemo(
    () =>
      rows
        .filter((row) => capOf(row) > 0)
        .toSorted((a, b) => capOf(b) - capOf(a)),
    [rows],
  );
  const shown = useMemo(() => sized.slice(0, limit), [sized, limit]);
  const groups = useMemo(() => {
    const members = new Map<string, StockRow[]>();
    for (const row of shown) {
      const key = by ? (row[by] ?? "Other") : "";
      const list = members.get(key);
      if (list) list.push(row);
      else members.set(key, [row]);
    }
    return squarify(
      [...members],
      ([, list]) => totalCap(list),
      size.width,
      size.height,
    ).map((group) => {
      const [name, list] = group.item;
      const head = name && group.height > 44 && group.width > 40 ? HEAD : 0;
      return {
        ...group,
        name,
        head,
        tiles: squarify(list, capOf, group.width - 2, group.height - head - 2),
      };
    });
  }, [shown, by, size]);
  const strong = heatScale[window];
  const label = (text: string): ReactNode =>
    selectGroup ? (
      <button type="button" onClick={() => selectGroup(text)}>
        {text}
      </button>
    ) : (
      <span>{text}</span>
    );
  return (
    <div>
      <div
        ref={box}
        className="treemap"
        role="group"
        aria-label={`Market cap map, tinted by ${window} return. The table lists the same stocks.`}
      >
        {groups.map((group) => (
          <div
            key={group.name}
            className="treemap-group"
            style={{
              left: group.x,
              top: group.y,
              width: group.width,
              height: group.height,
            }}
          >
            {group.head ? <h4>{label(group.name)}</h4> : null}
            {group.tiles.map(({ item: row, ...tile }) => {
              const value = performanceOf(row, window);
              const width = tile.width - GAP;
              const height = tile.height - GAP;
              const font = Math.max(
                9,
                Math.min(22, width / (row.symbol.length * 0.9), height / 2.4),
              );
              return (
                <button
                  key={row.symbol}
                  type="button"
                  tabIndex={-1}
                  className={cn("treemap-tile", heatTone(value, strong))}
                  title={`${row.symbol} · ${row.name}\n${window} ${percent(value)} · market cap $${compact(row.marketCap)}`}
                  style={{
                    left: tile.x,
                    top: tile.y + group.head,
                    width: Math.max(1, width),
                    height: Math.max(1, height),
                    fontSize: font,
                  }}
                  onClick={() => select(row.symbol)}
                >
                  {width > row.symbol.length * 7.2 && height > 13 ? (
                    <strong>{row.symbol}</strong>
                  ) : null}
                  {width > 44 && height > 32 ? (
                    <span>{percent(value)}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className="map-foot">
        <span className="treemap-scale">
          <span>
            <i className="heat-loss-strong" /> −{strong}% or worse
          </span>
          <span>
            <i className="heat-flat" /> Flat
          </span>
          <span>
            <i className="heat-gain-strong" /> +{strong}% or better
          </span>
        </span>
        <span>
          {shown.length < sized.length
            ? `Largest ${shown.length} of ${sized.length} stocks`
            : `${shown.length} stocks`}
          {rows.length > sized.length
            ? ` · ${rows.length - sized.length} without a market cap left out`
            : ""}
        </span>
      </div>
    </div>
  );
}
