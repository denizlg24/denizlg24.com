import { sobraRecurringPatch } from "@repo/schemas/sobra";

import {
  editRecurring,
  listRecurring,
  removeRecurring,
} from "@/lib/api/recurring";
import { settle } from "@/lib/refresh";
import { ownId, route } from "@/lib/session";

type Params = { id: string };

export const PATCH = route<Params>(async ({ member, params, body }) => {
  await editRecurring(
    member,
    ownId(params.id),
    await body(sobraRecurringPatch),
  );
  await settle(member.subject);
  return listRecurring(member);
});

export const DELETE = route<Params>(async ({ member, params }) => {
  await removeRecurring(member.subject, ownId(params.id));
  await settle(member.subject);
  return listRecurring(member);
});
