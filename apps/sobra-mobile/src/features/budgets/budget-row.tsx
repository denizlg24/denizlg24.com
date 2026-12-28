import type { SobraBudgetStatus, SobraPeriod } from "@repo/schemas/sobra";
import { useMember } from "@/features/shell/member";
import { money } from "@/lib/money";
import { Meter, Row } from "@/ui";

export const progress = (period: SobraPeriod) => period.day / period.days;

/** "€252 left" or "€13 over", and with cents when that is all there is. */
export function leftText(leftMinor: number, currency: string): string {
  const cents = leftMinor !== 0 && Math.abs(leftMinor) < 100;
  return leftMinor < 0
    ? `${money(-leftMinor, currency, cents)} over`
    : `${money(leftMinor, currency, cents)} left`;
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
      value={leftText(budget.leftMinor, currency)}
      valueTone={budget.leftMinor < 0 ? "over" : "ink"}
      detail={detailed ? spent : null}
      valueDetail={
        detailed && budget.leftMinor >= 0 && over > 0
          ? `forecast ${money(over, currency)} over`
          : null
      }
      label={`${budget.name}, ${leftText(budget.leftMinor, currency)}, ${spent}`}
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
