import type { SobraBudgetStatus, SobraPeriod } from "@repo/schemas/sobra";
import { useMember } from "@/features/shell/member";
import { money } from "@/lib/money";
import { Meter, Row } from "@/ui";

export const progress = (period: SobraPeriod) => period.day / period.days;

/** "€252 left" or "€13 over", and with cents when that is all there is. */
export function leftText(afterBillsMinor: number, currency: string): string {
  const cents = afterBillsMinor !== 0 && Math.abs(afterBillsMinor) < 100;
  return afterBillsMinor < 0
    ? `${money(-afterBillsMinor, currency, cents)} over`
    : `${money(afterBillsMinor, currency, cents)} left`;
}

export function BudgetRow({
  budget,
  period,
  detailed = false,
  onPress,
}: {
  budget: SobraBudgetStatus;
  period: SobraPeriod;
  detailed?: boolean;
  onPress: () => void;
}) {
  const { currency } = useMember();
  const over = budget.forecastMinor - budget.availableMinor;
  const spent = `${money(budget.spentMinor, currency)} of ${money(budget.availableMinor, currency)}`;
  return (
    <Row
      title={budget.name}
      value={leftText(budget.afterBillsMinor, currency)}
      valueTone={budget.afterBillsMinor < 0 ? "over" : "ink"}
      detail={
        budget.billsMinor
          ? `${spent}, ${money(budget.billsMinor, currency)} due`
          : detailed
            ? spent
            : null
      }
      valueDetail={
        detailed && budget.afterBillsMinor >= 0 && over > 0
          ? `forecast ${money(over, currency)} over`
          : null
      }
      label={`${budget.name}, ${leftText(budget.afterBillsMinor, currency)} after bills, ${spent}`}
      onPress={onPress}
    >
      <Meter
        spent={budget.spentMinor}
        available={budget.availableMinor}
        today={progress(period)}
      />
    </Row>
  );
}
