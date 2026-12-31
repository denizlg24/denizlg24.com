import { z } from "zod";
import { type Desk, type Widget, widgetSchema } from "./desk";
import { symbolPattern } from "./universes";

export const choices = [
  "economy",
  "compute",
  "chart",
  "watchlist",
  "news",
  "holdings",
  "alerts",
  "fearGreed",
  "catalysts",
] as const;
export const proposal = z
  .array(
    z.object({
      kind: z.enum(choices),
      symbol: z.string().optional(),
      wide: z.boolean().optional(),
    }),
  )
  .min(1)
  .max(10);

export function proposedDesk(
  items: z.infer<typeof proposal>,
  id: () => string,
): Desk {
  const seen = new Set<string>();
  const widgets: Widget[] = [];
  for (const item of items) {
    const symbol = item.symbol?.trim().toUpperCase();
    const key = item.kind === "chart" ? symbol : item.kind;
    if (!key || seen.has(key)) continue;
    const widget = widgetSchema.safeParse({
      kind: item.kind,
      id: id(),
      span: item.wide ? 2 : 1,
      symbol,
    });
    if (widget.success) {
      widgets.push(widget.data);
      seen.add(key);
    }
  }
  if (!widgets.length) throw new Error("No usable widgets");
  return { widgets };
}

export const starters = [
  "Track GDPNow, Fed decisions and the S&P 500",
  "Compare AI infrastructure, GPU rents, NVDA and AMD",
  "Show my holdings, watchlist, earnings and alerts",
];
export function localDesk(prompt: string, id: () => string) {
  const picks: z.infer<typeof proposal> = [];
  if (/gdp|rate|fed|econom|inflation|macro/i.test(prompt))
    picks.push({ kind: "economy" });
  if (/\bai\b|gpu|token|compute/i.test(prompt)) picks.push({ kind: "compute" });
  if (/holding|portfolio|position/i.test(prompt))
    picks.push({ kind: "holdings" });
  if (/watch/i.test(prompt)) picks.push({ kind: "watchlist" });
  if (/earn|calendar/i.test(prompt)) picks.push({ kind: "catalysts" });
  if (/alert/i.test(prompt)) picks.push({ kind: "alerts" });
  if (/news|headline/i.test(prompt)) picks.push({ kind: "news" });
  if (/fear|sentiment/i.test(prompt)) picks.push({ kind: "fearGreed" });
  if (/s&p/i.test(prompt))
    picks.push({ kind: "chart", symbol: "^GSPC", wide: true });
  for (const symbol of prompt.match(
    /(?<![\w.^=-])\^?[A-Z0-9]+(?:[.=-][A-Z0-9]+)*(?![\w^=-])/g,
  ) ?? []) {
    if (
      ![
        "S",
        "P",
        "AI",
        "GPU",
        "I",
        "GDP",
        "US",
        "ETF",
        "CPI",
        "FED",
        "PMI",
      ].includes(symbol) &&
      /[A-Z]/.test(symbol) &&
      symbolPattern.test(symbol)
    )
      picks.push({ kind: "chart", symbol });
  }
  return proposedDesk(
    picks.length
      ? picks.slice(0, 10)
      : [{ kind: "economy" }, { kind: "watchlist" }, { kind: "news" }],
    id,
  );
}
