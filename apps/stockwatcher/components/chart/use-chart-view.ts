"use client";

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { nearestIndex } from "@/lib/chart-studio";
import {
  type ChartWindow,
  clampWindow,
  panWindow,
  zoomWindow,
} from "@/lib/chart-view";

/**
 * The window by size and first bar time, not by index: a refresh appends
 * bars and can drop the oldest. No start time means it follows the last bar.
 */
type View = { count: number; start: number | null };
type Gesture =
  | { kind: "pan"; x: number; window: ChartWindow; moved: boolean }
  | { kind: "select"; x: number }
  | { kind: "pinch"; distance: number; center: number; window: ChartWindow };

const interactive = "button, input, select, a, .chart-menu";

export function useChartView({
  stack,
  times,
  lead,
  width,
  enabled,
  onHover,
}: {
  stack: RefObject<HTMLDivElement | null>;
  times: number[];
  lead: number;
  width: number;
  enabled: boolean;
  onHover: (index: number | null) => void;
}) {
  const total = times.length;
  const [view, setView] = useState<View | null>(null);
  const [selection, setSelection] = useState<[number, number] | null>(null);
  const resolve = (value: View | null): ChartWindow => {
    if (!value)
      return { from: Math.min(lead, Math.max(0, total - 2)), to: total };
    return clampWindow(
      value.start == null
        ? total - value.count
        : nearestIndex(times, value.start),
      value.count,
      total,
    );
  };
  const { from, to } = resolve(view);
  const window = useMemo<ChartWindow>(() => ({ from, to }), [from, to]);
  const slot = Math.max(1, width) / Math.max(1, to - from);

  const update = (change: (window: ChartWindow) => ChartWindow) =>
    setView((current) => {
      const before = resolve(current);
      const next = change(before);
      if (next.from === before.from && next.to === before.to) return current;
      return {
        count: next.to - next.from,
        start: next.to >= total ? null : times[next.from],
      };
    });
  const zoomBy = (factor: number, fraction = 1) =>
    update((current) => zoomWindow(current, total, factor, fraction));
  const select = (a: number, b: number) =>
    update(() => clampWindow(Math.min(a, b), Math.abs(b - a), total));

  const wheel = useRef<(event: WheelEvent) => void>(() => {});
  const drift = useRef(0);
  useEffect(() => {
    wheel.current = (event) => {
      event.preventDefault();
      const box = stack.current?.getBoundingClientRect();
      if (!box) return;
      if (Math.abs(event.deltaX) > Math.abs(event.deltaY) || event.shiftKey) {
        drift.current += (event.deltaX || event.deltaY) / slot;
        const bars = Math.trunc(drift.current);
        drift.current -= bars;
        if (bars) update((current) => panWindow(current, total, bars));
        return;
      }
      const fraction = Math.min(
        1,
        Math.max(0, (event.clientX - box.left) / Math.max(1, width)),
      );
      zoomBy(Math.exp(event.deltaY * 0.002), fraction);
    };
  });
  useEffect(() => {
    const element = stack.current;
    if (!element || !enabled) return;
    const listener = (event: WheelEvent) => wheel.current(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, [stack, enabled]);

  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, number>());
  const plotX = (event: ReactPointerEvent<HTMLElement>) =>
    event.clientX - event.currentTarget.getBoundingClientRect().left;
  const indexAt = (x: number) =>
    Math.min(to - 1, Math.max(from, from + Math.floor(x / slot)));

  function finish(event: ReactPointerEvent<HTMLElement>) {
    pointers.current.delete(event.pointerId);
    const current = gesture.current;
    gesture.current = null;
    setSelection(null);
    if (current?.kind === "select" && event.type === "pointerup") {
      const x = plotX(event);
      if (Math.abs(x - current.x) > 6)
        select(indexAt(current.x), indexAt(x) + (x > current.x ? 1 : 0));
    }
  }

  const handlers = {
    onPointerDown(event: ReactPointerEvent<HTMLElement>) {
      if (!enabled || event.button !== 0) return;
      if (event.target instanceof Element && event.target.closest(interactive))
        return;
      const x = plotX(event);
      if (event.pointerType === "touch") {
        pointers.current.set(event.pointerId, x);
        onHover(indexAt(x));
        if (pointers.current.size === 2) {
          const [a, b] = [...pointers.current.values()];
          gesture.current = {
            kind: "pinch",
            distance: Math.max(20, Math.abs(a - b)),
            center: (a + b) / 2,
            window,
          };
          return;
        }
      }
      if (event.shiftKey) {
        event.currentTarget.setPointerCapture(event.pointerId);
        gesture.current = { kind: "select", x };
        return;
      }
      gesture.current = { kind: "pan", x, window, moved: false };
    },
    onPointerMove(event: ReactPointerEvent<HTMLElement>) {
      const x = plotX(event);
      const current = gesture.current;
      if (pointers.current.has(event.pointerId))
        pointers.current.set(event.pointerId, x);
      if (!current) {
        onHover(x >= 0 && x < width ? indexAt(x) : null);
        return;
      }
      if (current.kind === "select") {
        setSelection([current.x, Math.min(width, Math.max(0, x))]);
        return;
      }
      const base = current.window;
      const span = base.to - base.from;
      if (current.kind === "pinch") {
        const [a, b] = [...pointers.current.values()];
        if (a === undefined || b === undefined) return;
        const count = Math.min(
          total,
          span * (current.distance / Math.max(20, Math.abs(a - b))),
        );
        const anchor = base.from + (span * current.center) / width;
        update(() =>
          clampWindow(anchor - (count * (a + b)) / 2 / width, count, total),
        );
        return;
      }
      if (!(event.buttons & 1)) {
        gesture.current = null;
        return;
      }
      if (!current.moved) {
        if (Math.abs(x - current.x) < 4) return;
        current.moved = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        onHover(null);
      }
      const bars = Math.round(((current.x - x) / width) * span);
      update(() => panWindow(base, total, bars));
    },
    onPointerUp: finish,
    onPointerCancel: finish,
    onPointerLeave() {
      if (!gesture.current) onHover(null);
    },
    onDoubleClick() {
      if (enabled) setView(null);
    },
    onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
      if (!enabled || event.target !== event.currentTarget) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const stride = Math.max(
        1,
        Math.round((to - from) * (event.shiftKey ? 0.5 : 0.1)),
      );
      switch (event.key) {
        case "+":
        case "=":
          zoomBy(0.75);
          break;
        case "-":
        case "_":
          zoomBy(1 / 0.75);
          break;
        case "ArrowLeft":
          update((current) => panWindow(current, total, -stride));
          break;
        case "ArrowRight":
          update((current) => panWindow(current, total, stride));
          break;
        case "Home":
          update((current) => panWindow(current, total, -total));
          break;
        case "End":
          update((current) => panWindow(current, total, total));
          break;
        case "0":
          setView(null);
          break;
        default:
          return;
      }
      event.preventDefault();
    },
  };

  return {
    window,
    slot,
    moved: view !== null,
    selection,
    handlers,
    zoomBy,
    select,
    reset: () => setView(null),
    showAll: () => update(() => ({ from: 0, to: total })),
  };
}
