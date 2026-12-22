/**
 * A signal that fires when any position in a book drifts from its saved
 * target weight by at least `threshold` percentage points. It reads targets
 * and positions live (data.portfolio), so later trades and edited targets are
 * picked up without recreating it. Weights are measured within the book's
 * largest currency. Targets are long weights: short positions stay out, as
 * they do in the rebalancer.
 */
export function driftSignalCode(bookId: string, threshold: number) {
  return `const book = (data.portfolio || []).find((item) => item.id === ${JSON.stringify(bookId)});
if (!book) return { trigger: false, message: "Portfolio not found" };
const targets = book.targets || {};
if (!Object.keys(targets).length) return { trigger: false, message: "No target weights saved" };
const byCurrency = {};
const shorted = new Set((book.shorts || []).map((position) => position.symbol));
for (const position of book.positions) {
  const quote = data.quotes[position.symbol];
  if (!quote || !(quote.price > 0)) continue;
  if (!(position.quantity > 0)) continue;
  const factor = quote.currency === position.currency ? 1
    : quote.currency.toUpperCase() === position.currency.toUpperCase()
      ? (quote.currency === "GBp" || quote.currency === "ZAc" || quote.currency === "ILA" ? 0.01 : 100)
      : null;
  if (factor === null) continue;
  const value = position.quantity * quote.price * factor;
  (byCurrency[position.currency] = byCurrency[position.currency] || []).push({ symbol: position.symbol, value });
}
const groups = Object.values(byCurrency).sort((a, b) =>
  b.reduce((s, r) => s + r.value, 0) - a.reduce((s, r) => s + r.value, 0));
const rows = groups[0] || [];
const nav = rows.reduce((s, r) => s + r.value, 0);
if (!nav) return { trigger: false, message: "No priced positions" };
const drifts = Object.keys(targets).filter((symbol) => !shorted.has(symbol) || rows.some((r) => r.symbol === symbol)).map((symbol) => {
  const row = rows.find((r) => r.symbol === symbol);
  return { symbol, drift: (row ? (row.value / nav) * 100 : 0) - targets[symbol] };
}).sort((a, b) => Math.abs(b.drift) - Math.abs(a.drift));
const off = drifts.filter((d) => Math.abs(d.drift) >= ${threshold});
const worst = drifts[0];
return {
  trigger: off.length > 0,
  value: worst ? Math.round(Math.abs(worst.drift) * 10) / 10 : 0,
  message: off.length
    ? off.slice(0, 4).map((d) => d.symbol + " " + (d.drift > 0 ? "+" : "") + d.drift.toFixed(1) + "pp").join(", ") + " from target in " + book.name
    : null,
};`;
}

export const driftNote = (bookId: string) => `drift:${bookId}`;
