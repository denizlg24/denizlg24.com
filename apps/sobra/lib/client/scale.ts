/** Round steps from zero that clear `top`, five lines at most. */
export function ticks(top: number, unit: number): number[] {
  const wanted = Math.max(top, unit) / 4;
  const power = 10 ** Math.floor(Math.log10(wanted));
  const step =
    [1, 2, 2.5, 5, 10]
      .map((factor) => factor * power)
      .find((candidate) => candidate >= wanted) ?? wanted;
  const count = Math.ceil(Math.max(top, unit) / step);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}
