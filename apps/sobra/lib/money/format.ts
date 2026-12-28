/** Euros without cents once the figure is big enough not to need them. */
export function money(
  minor: number,
  currency: string,
  options: { cents?: boolean } = {},
): string {
  const digits = minorDigits(currency);
  const value = minor / 10 ** digits;
  const cents = options.cents ?? false;
  return new Intl.NumberFormat("en-IE", {
    style: "currency",
    currency,
    minimumFractionDigits: cents ? digits : 0,
    maximumFractionDigits: cents ? digits : 0,
  }).format(value);
}

export function minorDigits(currency: string): number {
  return (
    new Intl.NumberFormat("en", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

/** A bank's decimal string to minor units, refusing anything it cannot hold. */
export function toMinor(amount: string, currency: string): number {
  const match = amount.trim().match(/^([+-]?)(\d+)(?:\.(\d+))?$/);
  if (!match) throw new Error("invalid_amount");
  const digits = minorDigits(currency);
  const [, sign, whole = "0", fraction = ""] = match;
  if (/[1-9]/.test(fraction.slice(digits))) throw new Error("invalid_amount");
  const minor =
    Number(whole) * 10 ** digits +
    Number(fraction.slice(0, digits).padEnd(digits, "0") || "0");
  if (!Number.isSafeInteger(minor)) throw new Error("invalid_amount");
  return sign === "-" && minor !== 0 ? -minor : minor;
}

export function longDate(date: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(new Date(`${date}T00:00:00Z`));
}
