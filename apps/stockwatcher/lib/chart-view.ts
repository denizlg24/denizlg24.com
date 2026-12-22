import { type BarSize, isIntraday } from "./chart-interval";

/** Bars [from, to) of the loaded history that are on screen. */
export type ChartWindow = { from: number; to: number };

export const MIN_BARS = 12;

export function clampWindow(
  from: number,
  count: number,
  total: number,
): ChartWindow {
  const size = Math.round(
    Math.min(total, Math.max(Math.min(MIN_BARS, total), count)),
  );
  const start = Math.round(Math.min(total - size, Math.max(0, from)));
  return { from: start, to: start + size };
}

/**
 * Scales the window by `factor` (below 1 zooms in) and keeps the bar at
 * `fraction` of the plot width in place.
 */
export function zoomWindow(
  window: ChartWindow,
  total: number,
  factor: number,
  fraction = 0.5,
): ChartWindow {
  const span = window.to - window.from;
  let count = Math.round(span * factor);
  // Rounding must not swallow a small zoom step.
  if (count === span && factor !== 1) count += factor > 1 ? 1 : -1;
  count = Math.min(total, Math.max(Math.min(MIN_BARS, total), count));
  return clampWindow(
    window.from + span * fraction - count * fraction,
    count,
    total,
  );
}

/** Moves the window by whole bars; positive is towards the latest bar. */
export const panWindow = (
  window: ChartWindow,
  total: number,
  bars: number,
): ChartWindow =>
  clampWindow(window.from + bars, window.to - window.from, total);

export type BarGeometry = {
  /** Odd whole pixels, so the body centres on a one-pixel wick. */
  body: number;
  /** Too narrow to tell body from gap: draw one-pixel bars. */
  thin: boolean;
};

export function barGeometry(slot: number, widest = 21): BarGeometry {
  if (slot < 3) return { body: 1, thin: true };
  const gap = slot >= 12 ? Math.round(slot * 0.25) : 1;
  const body = Math.min(widest, Math.max(1, Math.floor(slot) - gap));
  return { body: body % 2 ? body : body - 1, thin: false };
}

const step = (span: number, count: number) => {
  const raw = span / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / magnitude;
  return (
    (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 2.5 ? 2.5 : unit <= 5 ? 5 : 10) *
    magnitude
  );
};

export function linearTicks(low: number, high: number, count: number) {
  if (!(high > low)) return [low];
  const size = step(high - low, count);
  const ticks: number[] = [];
  for (let i = Math.ceil(low / size); i * size <= high + size * 1e-9; i++)
    ticks.push(Number((i * size).toPrecision(12)));
  return ticks;
}

/** Linear steps while the span is short, then 1-2-5 per decade. */
export function logTicks(low: number, high: number, count: number) {
  if (!(low > 0) || high / low < 4) return linearTicks(low, high, count);
  const all: number[] = [];
  for (
    let power = Math.floor(Math.log10(low));
    power <= Math.ceil(Math.log10(high));
    power++
  )
    for (const unit of [1, 2, 5]) {
      const value = Number((unit * 10 ** power).toPrecision(12));
      if (value >= low && value <= high) all.push(value);
    }
  const keep = Math.ceil(all.length / (count + 2));
  return all.filter((_, i) => i % keep === 0);
}

/** Calendar fields of a bar on the exchange's clock. */
export type BarClock = {
  year: number;
  month: number;
  day: number;
  /** Minutes since midnight. */
  minutes: number;
};

export function barClocks(times: number[], timeZone?: string): BarClock[] {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  });
  const offsets = new Map<number, number>();
  const offsetAt = (time: number) => {
    const hour = Math.floor(time / 3600);
    const known = offsets.get(hour);
    if (known !== undefined) return known;
    const part = Object.fromEntries(
      format
        .formatToParts(hour * 3_600_000)
        .map(({ type, value }) => [type, Number(value)]),
    );
    const offset =
      Date.UTC(part.year, part.month - 1, part.day, part.hour, part.minute) /
        1000 -
      hour * 3600;
    offsets.set(hour, offset);
    return offset;
  };
  return times.map((time) => {
    const date = new Date((time + offsetAt(time)) * 1000);
    return {
      year: date.getUTCFullYear(),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      minutes: date.getUTCHours() * 60 + date.getUTCMinutes(),
    };
  });
}

const monthNames = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
const clockSteps = [360, 180, 120, 60, 30, 15, 5, 1];

const time = ({ minutes }: BarClock) =>
  `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

export type TimeTick = { index: number; label: string; major: boolean };

/**
 * Axis labels for the bars in a window. Each bar is ranked by the largest
 * calendar unit it opens (decade, year, quarter, month, day, then hours), and
 * labels are placed from the highest rank down wherever `gap` pixels are
 * free. Bars sit in equal slots, so closed hours never take space.
 */
export function timeTicks(
  clocks: BarClock[],
  window: ChartWindow,
  slot: number,
  gap = 64,
): TimeTick[] {
  const ranked: { index: number; rank: number }[] = [];
  for (let index = window.from; index < window.to; index++) {
    const now = clocks[index];
    const before = clocks[index - 1];
    if (!now) continue;
    let rank = 0;
    if (!before) {
      // The oldest bar has nothing before it; only a true start is labelled.
      if (now.day === 1) rank = now.month === 1 ? 20 : 15;
    } else if (now.year !== before.year)
      rank =
        Math.floor(now.year / 10) !== Math.floor(before.year / 10)
          ? 22
          : Math.floor(now.year / 5) !== Math.floor(before.year / 5)
            ? 21
            : 20;
    else if (now.month !== before.month) rank = now.month % 3 === 1 ? 16 : 15;
    else if (now.day !== before.day) rank = 12;
    else {
      const at = clockSteps.findIndex(
        (size) =>
          Math.floor(now.minutes / size) !== Math.floor(before.minutes / size),
      );
      if (at >= 0) rank = clockSteps.length - at;
    }
    if (rank) ranked.push({ index, rank });
  }
  ranked.sort((a, b) => b.rank - a.rank || a.index - b.index);
  const spacing = Math.max(1, gap / slot);
  const chosen: { index: number; rank: number }[] = [];
  for (const item of ranked)
    if (chosen.every(({ index }) => Math.abs(index - item.index) >= spacing))
      chosen.push(item);
  // Once enough months label the axis, a stray day between them only
  // confuses; the same goes for an hour between days.
  const months = chosen.filter((item) => item.rank >= 15);
  const dates = chosen.filter((item) => item.rank >= 12);
  const shown = (
    months.length >= 4 ? months : dates.length >= 3 ? dates : chosen
  ).sort((a, b) => a.index - b.index);
  const hours = shown.some((item) => item.rank < 12);
  return shown.map(({ index, rank }) => {
    const clock = clocks[index];
    return {
      index,
      major: rank >= 20 || (rank >= 12 && hours),
      label:
        rank >= 20
          ? String(clock.year)
          : rank >= 15 && !hours
            ? monthNames[clock.month - 1]
            : rank >= 12
              ? `${clock.day} ${monthNames[clock.month - 1]}`
              : time(clock),
    };
  });
}

/** Full date of one bar for the readout, in the words its size calls for. */
export function barDate(clock: BarClock, size: BarSize): string {
  const date = `${clock.day} ${monthNames[clock.month - 1]} ${clock.year}`;
  if (size === "1mo") return `${monthNames[clock.month - 1]} ${clock.year}`;
  if (size === "1wk") return `Week of ${date}`;
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][
    new Date(Date.UTC(clock.year, clock.month - 1, clock.day)).getUTCDay()
  ];
  return isIntraday(size)
    ? `${weekday} ${clock.day} ${monthNames[clock.month - 1]} ${time(clock)}`
    : `${weekday} ${date}`;
}

type Candle = { open: number; high: number; low: number; close: number };
export type CandlePaths = {
  upWick: string;
  downWick: string;
  upBody: string;
  downBody: string;
};

const box = (x: number, y: number, width: number, height: number) =>
  `M${x} ${y}h${width}v${height}h${-width}z`;
const ring = (x: number, y: number, width: number, height: number) =>
  height <= 2 || width <= 2
    ? box(x, y, width, height)
    : `${box(x, y, width, height)}M${x + 1} ${y + 1}v${height - 2}h${width - 2}v${2 - height}z`;

/**
 * Every candle of a window as four filled paths on whole pixels, so the
 * browser paints four elements however many bars are on screen.
 */
export function candlePaths(
  bars: Candle[],
  window: ChartWindow,
  slot: number,
  toY: (price: number) => number,
  mode: "candles" | "hollow" | "bars" = "candles",
): CandlePaths {
  const out: CandlePaths = {
    upWick: "",
    downWick: "",
    upBody: "",
    downBody: "",
  };
  const { body, thin } = barGeometry(slot);
  const arm = (body - 1) / 2;
  const y = (price: number) => Math.round(toY(price));
  for (let i = window.from; i < window.to; i++) {
    const bar = bars[i];
    if (!bar) continue;
    const up = bar.close >= bar.open;
    const x = Math.floor((i - window.from + 0.5) * slot);
    const high = y(bar.high);
    const low = Math.max(high + 1, y(bar.low));
    const top = y(Math.max(bar.open, bar.close));
    const bottom = Math.max(top + 1, y(Math.min(bar.open, bar.close)));
    let wick: string;
    let shape: string;
    if (mode === "bars" && !thin) {
      const tick = Math.max(1, arm);
      wick = box(x, high, 1, low - high);
      shape =
        box(x - tick, y(bar.open), tick, 1) + box(x + 1, y(bar.close), tick, 1);
    } else if (mode === "hollow" && up && !thin) {
      wick =
        (top > high ? box(x, high, 1, top - high) : "") +
        (low > bottom ? box(x, bottom, 1, low - bottom) : "");
      shape = ring(x - arm, top, body, bottom - top);
    } else {
      wick = box(x, high, 1, low - high);
      shape = box(x - arm, top, body, bottom - top);
    }
    if (up) {
      out.upWick += wick;
      out.upBody += shape;
    } else {
      out.downWick += wick;
      out.downBody += shape;
    }
  }
  return out;
}

/** Polyline through the window plus one bar either side; gaps break it. */
export function linePath(
  value: (index: number) => number | null,
  window: ChartWindow,
  total: number,
  slot: number,
  toY: (value: number) => number,
): string {
  let path = "";
  let pen = false;
  for (
    let i = Math.max(0, window.from - 1);
    i < Math.min(total, window.to + 1);
    i++
  ) {
    const at = value(i);
    if (at == null || !Number.isFinite(at)) {
      pen = false;
      continue;
    }
    const x = (i - window.from + 0.5) * slot;
    path += `${pen ? "L" : "M"}${x.toFixed(1)} ${toY(at).toFixed(1)}`;
    pen = true;
  }
  return path;
}

/** Bars from a baseline as two filled paths, split by sign or direction. */
export function histogramPaths(
  value: (index: number) => number | null,
  isUp: (index: number) => boolean,
  window: ChartWindow,
  slot: number,
  toY: (value: number) => number,
  widest?: number,
): { up: string; down: string } {
  const { body } = barGeometry(slot, widest);
  const zero = Math.round(toY(0));
  const out = { up: "", down: "" };
  for (let i = window.from; i < window.to; i++) {
    const at = value(i);
    if (at == null || at === 0) continue;
    const end = Math.round(toY(at));
    const top = Math.min(zero, end);
    const x = Math.floor((i - window.from + 0.5) * slot) - (body - 1) / 2;
    out[isUp(i) ? "up" : "down"] += box(
      x,
      top,
      body,
      Math.max(1, Math.abs(zero - end)),
    );
  }
  return out;
}

/** Smallest and largest finite value, or null when there is none. */
export function extent(values: Iterable<number | null>) {
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (const value of values) {
    if (value == null || !Number.isFinite(value)) continue;
    if (value < low) low = value;
    if (value > high) high = value;
  }
  return low <= high ? { low, high } : null;
}
