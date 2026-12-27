import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";

import { db } from "@/db";
import type { ProjectNotice } from "./protocol";

export const CHANNEL = "latex_sync";
export const INSTANCE = randomUUID();

export type BusMessage = { from: string; project: string } & (
  | { kind: "log"; head: number }
  | { kind: "awareness"; body: string }
  | { kind: "notice"; notice: ProjectNotice }
  | { kind: "access" }
);

type Body = BusMessage extends infer M
  ? M extends BusMessage
    ? Omit<M, "from">
    : never
  : never;

/** Postgres refuses a notification of 8000 bytes or more. */
const LIMIT = 7_900;

export function packMessage(body: Body): string | null {
  const text = JSON.stringify({ ...body, from: INSTANCE });
  return Buffer.byteLength(text) < LIMIT ? text : null;
}

export async function publish(body: Body): Promise<void> {
  const text = packMessage(body);
  if (text) await db.execute(sql`select pg_notify(${CHANNEL}, ${text})`);
}
