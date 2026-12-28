import type { SobraAlert } from "@repo/schemas/sobra";
import { sobraAlertKind } from "@repo/schemas/sobra";
import { z } from "zod";

import { listAlerts, markRead } from "@/lib/alerts";
import { route } from "@/lib/session";

export const GET = route(async ({ member }): Promise<SobraAlert[]> => {
  const rows = await listAlerts(member.subject);
  return rows.map((row) => ({
    id: row.id,
    kind: sobraAlertKind.parse(row.kind),
    title: row.title,
    body: row.body,
    href: row.href,
    createdAt: row.createdAt.toISOString(),
    read: row.readAt !== null,
    resolved: row.resolvedAt !== null,
  }));
});

/** Without ids, all of them. */
const read = z.object({ ids: z.array(z.uuid()).max(100).optional() });

export const POST = route(async ({ member, body }) => {
  await markRead(member.subject, (await body(read)).ids ?? null);
});
