import type { StudyKey } from "@/lib/indicators";

/** Stable colours so a study keeps its colour across charts and the legend. */
export const studyColors: Partial<Record<StudyKey, string>> = {
  sma20: "var(--chart-3)",
  sma50: "var(--chart-2)",
  sma100: "var(--chart-4)",
  sma200: "var(--chart-6)",
  ema9: "var(--chart-5)",
  ema21: "var(--chart-4)",
  ema50: "var(--chart-1)",
  bollinger: "var(--chart-3)",
  keltner: "var(--chart-5)",
  donchian: "var(--chart-4)",
  ichimoku: "var(--chart-2)",
  vwap: "var(--chart-2)",
  psar: "var(--chart-4)",
  prevClose: "var(--muted-foreground)",
  volume: "var(--chart-3)",
  volumeRoc: "var(--chart-2)",
  relVolume: "var(--chart-5)",
};

export type LineSpec = {
  key: string;
  color: string;
  width?: number;
  dash?: string;
  opacity?: number;
};
export type Overlay = {
  lines: LineSpec[];
  band?: { key: string; color: string; opacity: number };
  dots?: { key: string; color: string };
};

export function overlayOf(key: StudyKey): Overlay {
  const color = studyColors[key] ?? "var(--chart-1)";
  switch (key) {
    case "sma20":
    case "sma50":
    case "sma100":
    case "sma200":
    case "ema9":
    case "ema21":
    case "ema50":
      return { lines: [{ key, color, width: key === "sma200" ? 1.6 : 1.2 }] };
    case "vwap":
      return { lines: [{ key, color, dash: "4 2" }] };
    case "bollinger":
      return {
        band: { key: "bbBand", color, opacity: 0.07 },
        lines: [
          { key: "bbUpper", color, width: 1 },
          { key: "bbLower", color, width: 1 },
          { key: "bbMid", color, width: 1, dash: "3 3", opacity: 0.8 },
        ],
      };
    case "keltner":
      return {
        lines: [
          { key: "kcUpper", color, width: 1, dash: "5 3" },
          { key: "kcLower", color, width: 1, dash: "5 3" },
          { key: "kcMid", color, width: 1, opacity: 0.6 },
        ],
      };
    case "donchian":
      return {
        band: { key: "dcBand", color, opacity: 0.05 },
        lines: [
          { key: "dcUpper", color, width: 1 },
          { key: "dcLower", color, width: 1 },
        ],
      };
    case "ichimoku":
      return {
        band: { key: "ichiCloud", color, opacity: 0.1 },
        lines: [
          { key: "ichiConversion", color: "var(--chart-3)", width: 1 },
          { key: "ichiBase", color: "var(--chart-6)", width: 1 },
          { key: "ichiSpanA", color: "var(--gain)", width: 0.8, opacity: 0.6 },
          { key: "ichiSpanB", color: "var(--loss)", width: 0.8, opacity: 0.6 },
        ],
      };
    case "psar":
      return { lines: [], dots: { key: "psar", color } };
    default:
      return { lines: [] };
  }
}

export type PaneSpec = {
  key: string;
  label?: string;
  domain?: [number, number];
  levels?: number[];
  lines: { key: string; color: string; label: string }[];
  histogram?: string;
  /** How the pane's values read on its axis and in its legend. */
  format?: "compact" | "percent" | "times";
};

export const paneSpecs: Partial<Record<StudyKey, PaneSpec>> = {
  volume: { key: "volume", lines: [], histogram: "volume", format: "compact" },
  volumeRoc: {
    key: "volumeRoc",
    levels: [0],
    format: "percent",
    lines: [{ key: "volumeRoc", color: "var(--chart-2)", label: "" }],
  },
  relVolume: {
    key: "relVolume",
    levels: [1],
    format: "times",
    lines: [{ key: "relVolume", color: "var(--chart-5)", label: "" }],
  },
  rsi: {
    key: "rsi",
    domain: [0, 100],
    levels: [70, 30],
    lines: [{ key: "rsi", color: "var(--chart-4)", label: "RSI" }],
  },
  macd: {
    key: "macd",
    levels: [0],
    histogram: "macdHist",
    lines: [
      { key: "macd", color: "var(--chart-2)", label: "MACD" },
      { key: "macdSignal", color: "var(--chart-3)", label: "Signal" },
    ],
  },
  stoch: {
    key: "stoch",
    domain: [0, 100],
    levels: [80, 20],
    lines: [
      { key: "stochK", color: "var(--chart-2)", label: "%K" },
      { key: "stochD", color: "var(--chart-3)", label: "%D" },
    ],
  },
  atr: {
    key: "atr",
    lines: [{ key: "atr", color: "var(--chart-5)", label: "ATR" }],
  },
  adx: {
    key: "adx",
    levels: [25],
    lines: [
      { key: "adx", color: "var(--chart-3)", label: "ADX" },
      { key: "plusDI", color: "var(--gain)", label: "+DI" },
      { key: "minusDI", color: "var(--loss)", label: "−DI" },
    ],
  },
  obv: {
    key: "obv",
    format: "compact",
    lines: [{ key: "obv", color: "var(--chart-2)", label: "OBV" }],
  },
  cci: {
    key: "cci",
    levels: [100, -100],
    lines: [{ key: "cci", color: "var(--chart-4)", label: "CCI" }],
  },
  williams: {
    key: "williams",
    domain: [-100, 0],
    levels: [-20, -80],
    lines: [{ key: "williams", color: "var(--chart-5)", label: "%R" }],
  },
  mfi: {
    key: "mfi",
    domain: [0, 100],
    levels: [80, 20],
    lines: [{ key: "mfi", color: "var(--chart-6)", label: "MFI" }],
  },
};

export const readoutLines: Partial<
  Record<StudyKey, { key: string; label: string }[]>
> = {
  bollinger: [
    { key: "bbUpper", label: "BB↑" },
    { key: "bbLower", label: "BB↓" },
  ],
  keltner: [
    { key: "kcUpper", label: "KC↑" },
    { key: "kcLower", label: "KC↓" },
  ],
  donchian: [
    { key: "dcUpper", label: "DC↑" },
    { key: "dcLower", label: "DC↓" },
  ],
  ichimoku: [
    { key: "ichiConversion", label: "Tenkan" },
    { key: "ichiBase", label: "Kijun" },
  ],
};
