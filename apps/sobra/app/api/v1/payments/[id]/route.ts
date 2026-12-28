import { sobraPaymentPatch } from "@repo/schemas/sobra";
import { after } from "next/server";

import { editPayment, findPayment, removePayment } from "@/lib/api/payments";
import { settleQuietly } from "@/lib/refresh";
import { ownId, route } from "@/lib/session";

type Params = { id: string };

export const GET = route<Params>(({ member, params }) =>
  findPayment(member.subject, ownId(params.id)),
);

export const PATCH = route<Params>(async ({ member, params, body }) => {
  const payment = await editPayment(
    member.subject,
    ownId(params.id),
    await body(sobraPaymentPatch),
  );
  after(() => settleQuietly(member.subject));
  return payment;
});

export const DELETE = route<Params>(async ({ member, params }) => {
  await removePayment(member.subject, ownId(params.id));
  after(() => settleQuietly(member.subject));
});
