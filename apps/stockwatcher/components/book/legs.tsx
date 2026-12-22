import type { Exposure } from "@/lib/portfolio";
import { amount, percent, tone } from "@/lib/utils";
import { signed } from "../shared";

export type LegFigures = {
  dayChange: number;
  dayPercent: number | null;
  unrealized: number;
  unrealizedPercent: number | null;
};

/** Long, short, gross and net exposure, with today and open P&L for each leg. */
export function ExposureLegs({
  currency,
  exposure,
  long,
  short,
}: {
  currency: string;
  exposure: Exposure;
  long?: LegFigures;
  short?: LegFigures;
}) {
  const figures = [
    ["Long", exposure.long],
    ["Short", exposure.short],
    ["Gross", exposure.gross],
    ["Net", exposure.net],
  ] as const;
  const legs = [
    ["Long book", long],
    ["Short book", short],
  ] as const;
  return (
    <div className="book-legs">
      <dl className="book-metrics">
        {figures.map(([label, value]) => (
          <div className="book-metric" key={label}>
            <dt>
              {label} · {currency}
            </dt>
            <dd>{amount(value)}</dd>
          </div>
        ))}
      </dl>
      {long && short ? (
        <table className="data-table">
          <thead>
            <tr>
              <th>Leg</th>
              <th className="num">Day P/L</th>
              <th className="num">Day %</th>
              <th className="num">Unrealized</th>
              <th className="num">Return</th>
            </tr>
          </thead>
          <tbody>
            {legs.map(([label, leg]) =>
              leg ? (
                <tr key={label}>
                  <td>{label}</td>
                  <td className={`num ${tone(leg.dayChange)}`}>
                    {signed(leg.dayChange)}
                  </td>
                  <td className={`num ${tone(leg.dayPercent)}`}>
                    {percent(leg.dayPercent)}
                  </td>
                  <td className={`num ${tone(leg.unrealized)}`}>
                    {signed(leg.unrealized)}
                  </td>
                  <td className={`num ${tone(leg.unrealizedPercent)}`}>
                    {percent(leg.unrealizedPercent)}
                  </td>
                </tr>
              ) : null,
            )}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
