import { sobraPushDevice, sobraPushForget } from "@repo/schemas/sobra";
import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { pushDevices } from "@/db/schema";
import { isPushService, vapidPublicKey } from "@/lib/push/web";
import { Refusal, route } from "@/lib/session";

export const GET = route(async () => ({ publicKey: vapidPublicKey() }));

/** Sent on every launch. A phone handed on belongs to whoever signed in last. */
export const POST = route(async ({ member, body }) => {
  const device = await body(sobraPushDevice);
  if (device.platform === "web" && !isPushService(device.endpoint)) {
    throw new Refusal(400, "unknown_push_service");
  }
  const row = {
    subject: member.subject,
    platform: device.platform,
    address: device.platform === "web" ? device.endpoint : device.token,
    environment: device.platform === "ios" ? device.environment : null,
    keys: device.platform === "web" ? device.keys : null,
  };
  await db.insert(pushDevices).values(row).onConflictDoUpdate({
    target: pushDevices.address,
    set: row,
  });
});

export const DELETE = route(async ({ member, body }) => {
  const { address } = await body(sobraPushForget);
  await db
    .delete(pushDevices)
    .where(
      and(
        eq(pushDevices.address, address),
        eq(pushDevices.subject, member.subject),
      ),
    );
});
