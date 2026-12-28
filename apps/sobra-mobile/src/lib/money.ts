const formats = new Map<string, Intl.NumberFormat>();

function format(currency: string, digits: number): Intl.NumberFormat {
  const key = `${currency}${digits}`;
  let held = formats.get(key);
  if (!held) {
    held = new Intl.NumberFormat("en-IE", {
      style: "currency",
      currency,
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    formats.set(key, held);
  }
  return held;
}

export function minorDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** "€1,078", or "€1,078.40" with cents. A negative carries a real minus sign. */
export function money(minor: number, currency: string, cents = false): string {
  const digits = minorDigits(currency);
  const text = format(currency, cents ? digits : 0).format(
    Math.abs(minor) / 10 ** digits,
  );
  const zero = !/[1-9]/.test(text);
  return minor < 0 && !zero ? `−${text}` : text;
}

const GROUPED = /^\d{1,3}([.,]\d{3})+$/;

/**
 * What a person typed, in minor units: "12,50", "12.50", "1.250,00", "1 250".
 * The last separator is the decimal one unless three digits follow it.
 * Null when it is not an amount.
 */
export function parseMoney(text: string, currency: string): number | null {
  const plain = text.replace(/[\s\u00a0'€$£]/g, "");
  const digits = minorDigits(currency);
  const cut = Math.max(plain.lastIndexOf("."), plain.lastIndexOf(","));
  const tail = cut === -1 ? "" : plain.slice(cut + 1);
  const decimal = cut !== -1 && tail.length <= digits;
  const whole = decimal ? plain.slice(0, cut) || "0" : plain;
  if (!/^\d+$/.test(whole) && !GROUPED.test(whole)) return null;
  if (!/^\d*$/.test(decimal ? tail : "")) return null;
  const minor =
    Number(whole.replace(/[.,]/g, "")) * 10 ** digits +
    Number(decimal ? tail.padEnd(digits, "0") : 0);
  return Number.isSafeInteger(minor) ? minor : null;
}

/** For an input that already holds an amount: "1250.00" as "1250", "12.50" kept. */
export function editable(minor: number, currency: string): string {
  const digits = minorDigits(currency);
  const text = (Math.abs(minor) / 10 ** digits).toFixed(digits);
  return digits > 0 && Number(text) % 1 === 0
    ? String(Math.trunc(Number(text)))
    : text;
}

export function currencySign(currency: string): string {
  return format(currency, 0)
    .format(0)
    .replace(/[\d\s\u00a0]/g, "");
}
