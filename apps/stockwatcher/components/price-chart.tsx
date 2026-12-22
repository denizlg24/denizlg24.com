"use client";

import { BellPlus, Minus, Plus } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { tidyPrice } from "@/lib/alerts";
import { type BarSize, inferBarSize, isIntraday } from "@/lib/chart-interval";
import {
  alignOnto,
  averageKey,
  computeAverages,
  computePanes,
  paneGuides,
  paneKey,
  paneLabel,
} from "@/lib/chart-studio";
import { barClocks, barDate, timeTicks } from "@/lib/chart-view";
import {
  computeStudies,
  heikinAshi,
  type StudyKey,
  studyInfo,
} from "@/lib/indicators";
import {
  type ChartAppearance,
  type ChartPoint,
  type ChartScale,
  type ChartStyle,
  type CorporateEvent,
  type CustomAverage,
  type CustomPane,
  type Drawing,
  defaultAppearance,
  type VolumePanePeriod,
} from "@/lib/models";
import type { Range } from "@/lib/universes";
import { amount } from "@/lib/utils";
import type { Tool } from "./chart/drawing-layer";
import { AXIS_WIDTH, type ChartFrame, useSize } from "./chart/frame";
import { createHoverStore } from "./chart/hover";
import { Overview } from "./chart/overview";
import {
  type AlertLevel,
  type CompareLine,
  type DrawingProps,
  PricePane,
} from "./chart/price-pane";
import { Readout } from "./chart/readout";
import { StudyPane } from "./chart/study-pane";
import { overlayOf, type PaneSpec, paneSpecs } from "./chart/study-specs";
import { useChartView } from "./chart/use-chart-view";
import { VolumePane } from "./chart/volume-pane";
import { PromptDialog } from "./ui/prompt-dialog";

export type CompareSeries = {
  symbol: string;
  points: ChartPoint[];
  color: string;
};

const none: never[] = [];

function zoneName(timeZone: string | undefined, time: number | undefined) {
  if (!timeZone || time == null) return undefined;
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "short",
  })
    .formatToParts(time * 1000)
    .find((part) => part.type === "timeZoneName")?.value;
}

export default function PriceChart({
  points,
  lead = 0,
  range,
  rangeLabel,
  interval,
  timeZone,
  style,
  studies = none,
  log = false,
  scale: scaleMode,
  averages = none,
  customPanes = none,
  appearance = defaultAppearance,
  compare = none,
  drawings = none,
  tool = "cursor",
  drawColor = "#e0a030",
  symbol = "",
  onAddDrawing,
  onRemoveDrawing,
  zoomable = false,
  events = none,
  alertLevels = none,
  onAlert,
  previousClose,
  currency,
  daily,
  sessionClosed = false,
  volumePeriod = "bar",
  onVolumePeriod,
  controls,
  compact: small = false,
}: {
  /** Every loaded bar; the first `lead` precede the chosen range. */
  points: ChartPoint[];
  lead?: number;
  range: Range;
  /** Replaces the range's name, for charts that start on a given date. */
  rangeLabel?: string;
  /** Bar size of `points`; worked out from their spacing when absent. */
  interval?: BarSize;
  /** Exchange zone for dates and times; the browser's when absent. */
  timeZone?: string;
  style: ChartStyle;
  studies?: StudyKey[];
  log?: boolean;
  scale?: ChartScale;
  averages?: CustomAverage[];
  customPanes?: CustomPane[];
  appearance?: ChartAppearance;
  compare?: CompareSeries[];
  drawings?: Drawing[];
  tool?: Tool;
  drawColor?: string;
  symbol?: string;
  onAddDrawing?: (drawing: Drawing) => void;
  onRemoveDrawing?: (id: string) => void;
  zoomable?: boolean;
  events?: CorporateEvent[];
  alertLevels?: AlertLevel[];
  onAlert?: (price: number) => void;
  previousClose?: number | null;
  currency?: string;
  /** Daily bars behind the volume pane's totals on an intraday chart. */
  daily?: ChartPoint[];
  sessionClosed?: boolean;
  volumePeriod?: VolumePanePeriod;
  onVolumePeriod?: (period: VolumePanePeriod) => void;
  /** Extra controls at the end of the zoom bar. */
  controls?: ReactNode;
  compact?: boolean;
}) {
  const [hover] = useState(createHoverStore);
  const [noteDraft, setNoteDraft] = useState<{ t: number; p: number }[] | null>(
    null,
  );
  const locator = useRef<((clientY: number) => number | null) | null>(null);
  const [menu, setMenu] = useState<{
    x: number;
    y: number;
    price: number;
  } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: Event) => {
      if (
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !(event.target instanceof Element) ||
            !event.target.closest(".chart-menu")
      )
        setMenu(null);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", dismiss);
    window.addEventListener("wheel", dismiss, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", dismiss);
      window.removeEventListener("wheel", dismiss);
    };
  }, [menu]);

  const [stack, { width: full }] = useSize<HTMLDivElement>();
  const width = Math.max(0, full - AXIS_WIDTH);
  const times = useMemo(() => points.map((point) => point.time), [points]);
  const size = useMemo(
    () => interval ?? inferBarSize(times),
    [interval, times],
  );
  const intraday = isIntraday(size);
  const view = useChartView({
    stack,
    times,
    lead,
    width,
    enabled: zoomable && tool === "cursor",
    onHover: hover.set,
  });
  const { window: shown, slot } = view;

  const clocks = useMemo(() => barClocks(times, timeZone), [times, timeZone]);
  const bars = useMemo(
    () => (style === "heikin" ? heikinAshi(points) : points),
    [style, points],
  );
  const rows = useMemo(() => {
    const computed = computeStudies(points, studies);
    computeAverages(points, averages).forEach((series, index) => {
      series.forEach((value, i) => {
        computed[i][averageKey(index)] = value;
      });
    });
    computePanes(points, customPanes).forEach((series, index) => {
      series.forEach((value, i) => {
        computed[i][paneKey(index)] = value;
      });
    });
    return computed;
  }, [points, studies, averages, customPanes]);
  const compareLines = useMemo(
    () =>
      compare.map(
        (item): CompareLine => ({
          symbol: item.symbol,
          color: item.color,
          values: alignOnto(points, item.points, intraday ? 0 : 43200),
        }),
      ),
    [compare, points, intraday],
  );
  const frame = useMemo<ChartFrame>(
    () => ({
      points,
      bars,
      rows,
      times,
      clocks,
      size,
      window: shown,
      width,
      slot,
      ticks: timeTicks(clocks, shown, slot),
      hover,
      crosshair: appearance.crosshair,
      grid: appearance.grid,
    }),
    [
      points,
      bars,
      rows,
      times,
      clocks,
      size,
      shown,
      width,
      slot,
      hover,
      appearance.crosshair,
      appearance.grid,
    ],
  );
  const priceStudies = useMemo(
    () => studies.filter((key) => studyInfo.get(key)?.pane === "price"),
    [studies],
  );
  const overlays = useMemo(
    () => [
      ...priceStudies.map(overlayOf),
      ...averages.map((average, index) => ({
        lines: [{ key: averageKey(index), color: average.color, width: 1.3 }],
      })),
    ],
    [priceStudies, averages],
  );
  const panes = useMemo<PaneSpec[]>(
    () =>
      small
        ? []
        : [
            ...studies.flatMap((key) => {
              const spec = paneSpecs[key];
              return spec ? [spec] : [];
            }),
            ...customPanes.map(
              (pane, index): PaneSpec => ({
                key: paneKey(index),
                label: paneLabel(pane),
                ...paneGuides[pane.kind],
                format:
                  pane.kind === "vroc"
                    ? "percent"
                    : pane.kind === "rvol"
                      ? "times"
                      : undefined,
                lines: [{ key: paneKey(index), color: pane.color, label: "" }],
              }),
            ),
          ],
    [small, studies, customPanes],
  );
  const visibleDrawings = useMemo(
    () => drawings.filter((item) => item.symbol === symbol),
    [drawings, symbol],
  );
  const drawing: DrawingProps | undefined =
    onAddDrawing && onRemoveDrawing && !small
      ? {
          drawings: visibleDrawings,
          tool,
          color: drawColor,
          symbol,
          onAdd: onAddDrawing,
          onRemove: onRemoveDrawing,
          onAlert,
          onNote: setNoteDraft,
          locatorRef: locator,
        }
      : undefined;
  const appearanceStyle: CSSProperties & Record<`--${string}`, string> = {
    ...(appearance.up ? { "--gain": appearance.up } : {}),
    ...(appearance.down ? { "--loss": appearance.down } : {}),
  };
  const label = rangeLabel ?? range;
  const lastPane = panes.at(-1)?.key;
  const count = shown.to - shown.from;
  const span =
    clocks.length > shown.from
      ? `${barDate(clocks[shown.from], size)} – ${barDate(clocks[shown.to - 1], size)}`
      : "";

  return (
    <>
      {noteDraft && onAddDrawing ? (
        <PromptDialog
          title="Chart note"
          description="The note is pinned to this date and price."
          label="Text"
          placeholder="e.g. Breakout above resistance"
          maxLength={200}
          confirmLabel="Add note"
          onSubmit={(text) =>
            onAddDrawing({
              id: crypto.randomUUID(),
              symbol,
              kind: "text",
              points: noteDraft,
              color: drawColor,
              text,
            })
          }
          onClose={() => setNoteDraft(null)}
        />
      ) : null}
      <Readout
        frame={frame}
        range={label}
        moved={view.moved}
        studies={priceStudies}
        averages={averages}
        compare={compareLines}
        currency={currency}
        zone={intraday ? zoneName(timeZone, times.at(-1)) : undefined}
      />
      <div
        ref={stack}
        className="price-chart-stack"
        data-panes={panes.length}
        data-tool={tool}
        data-zoomable={zoomable || undefined}
        style={appearanceStyle}
        role="group"
        tabIndex={zoomable ? 0 : undefined}
        aria-label={`${label} price chart, ${count} bars, ${span}`}
        aria-keyshortcuts={
          zoomable ? "+ - ArrowLeft ArrowRight Home End 0" : undefined
        }
        {...view.handlers}
      >
        <div
          className="price-pane"
          onContextMenu={(event) => {
            if (tool !== "cursor" || small || !(onAlert || onAddDrawing))
              return;
            const price = locator.current?.(event.clientY);
            if (price == null) return;
            event.preventDefault();
            const box = event.currentTarget.getBoundingClientRect();
            setMenu({
              x: Math.max(
                0,
                Math.min(event.clientX - box.left, box.width - 230),
              ),
              y: event.clientY - box.top,
              price: tidyPrice(price),
            });
          }}
        >
          {menu ? (
            <div
              className="chart-menu"
              role="menu"
              aria-label={`Actions at ${amount(menu.price)}`}
              style={{ left: menu.x, top: menu.y }}
            >
              <p className="chart-menu-head">
                {symbol} at {amount(menu.price)}
                {currency ? ` ${currency}` : ""}
              </p>
              {onAlert ? (
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    onAlert(menu.price);
                    setMenu(null);
                  }}
                >
                  <BellPlus size={14} /> Set alert at this price…
                </button>
              ) : null}
              {onAddDrawing ? (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    onAddDrawing({
                      id: crypto.randomUUID(),
                      symbol,
                      kind: "hline",
                      points: [{ t: times.at(-1) ?? 0, p: menu.price }],
                      color: drawColor,
                    });
                    setMenu(null);
                  }}
                >
                  <Minus size={14} /> Draw horizontal line here
                </button>
              ) : null}
            </div>
          ) : null}
          <PricePane
            frame={frame}
            style={style}
            scale={scaleMode ?? (log ? "log" : "linear")}
            overlays={overlays}
            compare={compareLines}
            appearance={appearance}
            events={events}
            alertLevels={alertLevels}
            previousClose={
              studies.includes("prevClose") && previousClose
                ? previousClose
                : null
            }
            small={small}
            showTime={!lastPane}
            volumeStrip={small && studies.includes("volume")}
            drawing={drawing}
          />
        </div>
        {panes.map((pane) =>
          pane.key === "volume" ? (
            <VolumePane
              key={pane.key}
              frame={frame}
              daily={daily}
              timeZone={timeZone}
              sessionClosed={sessionClosed}
              period={volumePeriod}
              onPeriod={onVolumePeriod}
              showTime={pane.key === lastPane}
            />
          ) : (
            <StudyPane
              key={pane.key}
              frame={frame}
              spec={pane}
              showTime={pane.key === lastPane}
            />
          ),
        )}
        {view.selection ? (
          <div
            className="chart-selection"
            style={{
              left: Math.min(...view.selection),
              width: Math.abs(view.selection[1] - view.selection[0]),
            }}
          />
        ) : null}
      </div>
      {zoomable ? (
        <>
          <Overview points={points} window={shown} onSelect={view.select} />
          <div className="chart-zoom">
            <div className="seg seg-tight" role="group" aria-label="Zoom">
              <button
                type="button"
                aria-label="Zoom in"
                title="Zoom in (+)"
                disabled={count <= 12}
                onClick={() => view.zoomBy(0.6)}
              >
                <Plus aria-hidden />
              </button>
              <button
                type="button"
                aria-label="Zoom out"
                title="Zoom out (-)"
                disabled={count >= points.length}
                onClick={() => view.zoomBy(1 / 0.6)}
              >
                <Minus aria-hidden />
              </button>
              <button
                type="button"
                title={`Back to ${label} (0, or double-click the chart)`}
                disabled={!view.moved}
                onClick={view.reset}
              >
                Reset
              </button>
              <button
                type="button"
                title={`Show all ${points.length} loaded bars`}
                disabled={count >= points.length}
                onClick={view.showAll}
              >
                All
              </button>
            </div>
            <span className="chart-span" role="status">
              {span} · {count.toLocaleString("en-US")} × {size}
            </span>
            {controls}
          </div>
        </>
      ) : null}
    </>
  );
}
