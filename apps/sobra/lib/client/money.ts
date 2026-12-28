import { minorDigits, money } from "@/lib/money/format";

/** "€1,078", or "€46.20" with cents. */
export function euros(
  minor: number,
  currency: string,
  options: { cents?: boolean } = {},
): string {
  const cents = options.cents ?? false;
  const unit = 10 ** minorDigits(currency);
  const shown = cents ? minor : Math.round(minor / unit) * unit;
  // A sum that rounds to nothing must not read "-€0".
  return money(shown === 0 ? 0 : shown, currency, { cents }).replace("-", "−");
}

/** Over by enough to show: cents that round away are not worth an alarm. */
export function isOver(leftMinor: number): boolean {
  return leftMinor <= -50;
}

/** The figure alone, for an axis: "1,500". */
export function plain(minor: number, currency: string): string {
  return new Intl.NumberFormat("en-IE", { maximumFractionDigits: 0 }).format(
    minor / 10 ** minorDigits(currency),
  );
}

/** A payment as people read it: spending is plain, money back has a plus. */
export function paid(
  payment: {
    amountMinor: number;
    currency: string;
    baseMinor: number | null;
  },
  currency: string,
): string {
  const [minor, unit] =
    payment.baseMinor === null
      ? [payment.amountMinor, payment.currency]
      : [payment.baseMinor, currency];
  const text = euros(Math.abs(minor), unit, { cents: true });
  return minor > 0 ? `+${text}` : text;
}

/** The same words inside a line: "Forecast on budget". */
export const forecastLine = (text: string) =>
  `Forecast ${text === "On budget" ? "on budget" : text}`;

/** "€28 over", "€55 under" or "On budget". */
export function against(
  forecastMinor: number,
  availableMinor: number,
  currency: string,
): { text: string; over: boolean } {
  const unit = 10 ** minorDigits(currency);
  const gap = Math.round((forecastMinor - availableMinor) / unit) * unit;
  if (gap === 0) return { text: "On budget", over: false };
  return {
    text: `${euros(Math.abs(gap), currency)} ${gap > 0 ? "over" : "under"}`,
    over: gap > 0,
  };
}

/**
 * What someone typed, in minor units; null when it is not an amount. Takes
 * "12,50", "12.50", "1.234,50", "1,234.50", "1 234" and a currency sign.
 */
export function parseMoney(text: string, currency: string): number | null {
  const digits = minorDigits(currency);
  const bare = text
    .replace(/[\s'’]/g, "")
    .replace(/^(\p{Sc}|\p{L}{2,3}\$?)|(\p{Sc}|\p{L}{2,3})$/gu, "");
  if (!/^\d+([.,]\d+)*$/.test(bare)) return null;
  const last = Math.max(bare.lastIndexOf("."), bare.lastIndexOf(","));
  const tail = last < 0 ? "" : bare.slice(last + 1);
  const marks = bare.replace(/\d/g, "");
  const mixed = marks.includes(".") && marks.includes(",");
  // One mark before three digits groups thousands, unless the other kind came
  // first or the currency really has three decimals.
  const grouped =
    last >= 0 &&
    !mixed &&
    tail.length === 3 &&
    !(digits === 3 && marks.length === 1);
  const whole = last < 0 || grouped ? bare : bare.slice(0, last);
  const fraction = last < 0 || grouped ? "" : tail;
  if (fraction.length > digits) return null;
  if (!/^\d+$/.test(whole) && !/^[1-9]\d{0,2}([.,]\d{3})+$/.test(whole))
    return null;
  const wholeMarks = new Set(whole.replace(/\d/g, ""));
  if (wholeMarks.size > 1) return null;
  if (fraction && wholeMarks.has(bare.charAt(last))) return null;
  const minor =
    Number(whole.replace(/[.,]/g, "")) * 10 ** digits +
    Number(fraction.padEnd(digits, "0") || "0");
  return Number.isSafeInteger(minor) ? minor : null;
}

/** Back into a field: "640", or "12.50" when there are cents. */
export function typed(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  const value = minor / 10 ** digits;
  return Number.isInteger(value) ? String(value) : value.toFixed(digits);
}
