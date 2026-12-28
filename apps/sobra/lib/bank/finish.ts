import { after } from "next/server";

import { whileBusy } from "@/lib/busy";
import { reason } from "@/lib/log";
import { findMember } from "@/lib/members";
import { todayIn } from "@/lib/money/dates";
import { settleQuietly } from "@/lib/refresh";
import {
  dropLink,
  type findLink,
  finishLink,
  NoAccountsError,
} from "./connect";
import type { Attended } from "./enable-banking";
import { syncConnection } from "./sync";

type Link = NonNullable<Awaited<ReturnType<typeof findLink>>>;

/** Only call once the person asking is known to be `link.subject`. */
export async function finishAndSync(
  link: Link,
  code: string,
  present: Attended,
): Promise<"connected" | "no_accounts" | "failed"> {
  try {
    const connectionId = await finishLink(link, code);
    after(() =>
      whileBusy(link.subject, async () => {
        const member = await findMember(link.subject);
        if (!member) return;
        await syncConnection(connectionId, todayIn(member.timezone), present);
        await settleQuietly(link.subject);
      }),
    );
    return "connected";
  } catch (error) {
    if (error instanceof NoAccountsError) {
      await dropLink(link.stateHash);
      return "no_accounts";
    }
    console.error("[bank] linking failed:", reason(error));
    return "failed";
  }
}
