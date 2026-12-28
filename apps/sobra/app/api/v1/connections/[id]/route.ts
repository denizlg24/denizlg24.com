import { after } from "next/server";
import { z } from "zod";

import { listAccounts } from "@/lib/api/accounts";
import { disconnect } from "@/lib/bank/connect";
import { settleQuietly } from "@/lib/refresh";
import { ownId, Refusal, route } from "@/lib/session";

const query = z.object({ forget: z.enum(["0", "1"]).default("0") });

export const DELETE = route<{ id: string }>(async (call) => {
  const { member, params } = call;
  const { forget } = call.query(query);
  if (!(await disconnect(member.subject, ownId(params.id), forget === "1"))) {
    throw new Refusal(404, "not_found");
  }
  after(() => settleQuietly(member.subject));
  return listAccounts(member);
});
