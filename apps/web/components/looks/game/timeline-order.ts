/** Sort key for free-form dates such as "Sep 2021" or "2021": year, then month when one parses. */
export function dateKey(value: string): number {
  const year = value.match(/\d{4}/);
  if (!year) return Number.POSITIVE_INFINITY;
  const parsed = Date.parse(value);
  const month = Number.isNaN(parsed) ? 0 : new Date(parsed).getMonth();
  return Number(year[0]) * 12 + month;
}
