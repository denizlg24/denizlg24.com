import { sobraPaymentInput, sobraPaymentsQuery } from "@repo/schemas/sobra";
import { after } from "next/server";

import { addPayment, searchPayments } from "@/lib/api/payments";
import { settleQuietly } from "@/lib/refresh";
import { route } from "@/lib/session";

export const GET = route(({ member, query }) =>
  searchPayments(member, query(sobraPaymentsQuery)),
);

export const POST = route(async ({ member, body }) => {
  const payment = await addPayment(member, await body(sobraPaymentInput));
  after(() => settleQuietly(member.subject));
  return payment;
});
