import { sql } from "drizzle-orm";
import { connection } from "next/server";

import { db } from "@/db";
import { canConfine } from "@/lib/compile/sandbox";

export async function GET() {
  await connection();
  if (!(await canConfine()))
    return Response.json({ status: "no sandbox" }, { status: 503 });
  try {
    await db.execute(sql`select 1`);
    return Response.json({ status: "ok", service: "latex" });
  } catch {
    return Response.json({ status: "no database" }, { status: 503 });
  }
}
