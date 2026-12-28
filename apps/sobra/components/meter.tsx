import { euros, isOver } from "@/lib/client/money";

/** Share of a budget used, with a mark where today falls in the month. */
export function Meter({
  spentMinor,
  availableMinor,
  today,
  thick = false,
}: {
  spentMinor: number;
  availableMinor: number;
  /** 0 to 1; left out when the month is somebody else's. */
  today?: number;
  thick?: boolean;
}) {
  const used =
    availableMinor > 0
      ? Math.max(0, spentMinor / availableMinor)
      : spentMinor > 0
        ? 1
        : 0;
  const over = isOver(availableMinor - spentMinor);
  return (
    <span
      role="img"
      aria-label={
        availableMinor > 0
          ? `${Math.round(used * 100)}% used`
          : over
            ? "Over"
            : "Nothing used"
      }
      className={`relative block rounded-[2px] bg-track ${thick ? "h-2.5" : "h-2"}`}
    >
      <span
        className={`absolute inset-y-0 left-0 rounded-[2px] ${over ? "bg-over" : "bg-primary"}`}
        style={{ width: `${Math.min(1, used) * 100}%` }}
      />
      {today === undefined ? null : (
        <span
          className="absolute -inset-y-1 w-0.5 bg-ink shadow-[0_0_0_1px_var(--ground)]"
          style={{ left: `min(${today * 100}%, 100% - 2px)` }}
        />
      )}
    </span>
  );
}

const WIDTH = 11;
const GAP = 3;
const HEIGHT = 30;

/** Six small columns, this month last and in colour. */
export function MonthBars({
  months,
  currency,
}: {
  months: readonly { label: string; spentMinor: number }[];
  currency: string;
}) {
  const top = Math.max(1, ...months.map((month) => month.spentMinor));
  const width = months.length * (WIDTH + GAP) - GAP;
  return (
    <svg
      role="img"
      aria-label={`By month: ${months
        .map((month) => `${month.label} ${euros(month.spentMinor, currency)}`)
        .join(", ")}`}
      width={width}
      height={HEIGHT}
      viewBox={`0 0 ${width} ${HEIGHT}`}
      className="inline-block align-middle"
    >
      {months.map((month, index) => {
        const height = Math.max(
          1,
          (Math.max(0, month.spentMinor) / top) * HEIGHT,
        );
        const x = index * (WIDTH + GAP);
        const round = Math.min(2, height);
        const y = HEIGHT - height;
        return (
          <path
            key={month.label}
            d={`M${x} ${HEIGHT}V${y + round}q0 ${-round} ${round} ${-round}h${WIDTH - 2 * round}q${round} 0 ${round} ${round}V${HEIGHT}z`}
            className={
              index === months.length - 1 ? "fill-primary" : "fill-before"
            }
          />
        );
      })}
    </svg>
  );
}
