import type { SobraPayment } from "@repo/schemas/sobra";
import { memo } from "react";
import { shortDay } from "@/lib/dates";
import { money } from "@/lib/money";
import { Row } from "@/ui";

/** Money out is the usual thing, so only money in carries a sign. */
export function paymentAmount({ amountMinor, currency }: SobraPayment): string {
  const text = money(Math.abs(amountMinor), currency, true);
  return amountMinor > 0 ? `+${text}` : text;
}

function placed(payment: SobraPayment): string {
  if (payment.transfer) return "Between accounts";
  if (payment.excluded) return "Not spending";
  if (!payment.category) return payment.toCheck ? "To check" : "No category";
  return payment.toCheck ? `${payment.category.name}?` : payment.category.name;
}

export const PaymentRow = memo(function PaymentRow({
  payment,
  currency,
  dated,
  onOpen,
}: {
  payment: SobraPayment;
  /** The member's own, to show what a foreign amount comes to. */
  currency: string;
  dated: boolean;
  onOpen: (id: string) => void;
}) {
  return (
    <Row
      title={payment.shop}
      detail={[
        dated ? shortDay(payment.date) : null,
        placed(payment),
        payment.account.name,
        payment.pending ? "pending" : null,
      ]
        .filter(Boolean)
        .join(", ")}
      detailTone={payment.toCheck ? "over" : "muted"}
      value={paymentAmount(payment)}
      valueTone={
        payment.excluded || payment.transfer
          ? "muted"
          : payment.amountMinor > 0
            ? "primary"
            : "ink"
      }
      valueDetail={
        payment.currency === currency
          ? null
          : payment.baseMinor === null
            ? "no rate"
            : money(Math.abs(payment.baseMinor), currency, true)
      }
      onPress={() => onOpen(payment.id)}
    />
  );
});
