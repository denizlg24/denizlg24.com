import { revalidateTag } from "next/cache";
import { validBearer } from "@/lib/auth";
import { driveReportSchema } from "@/lib/contracts";
import { collections } from "@/lib/db";
import type { RecoveryDrive } from "@/lib/model";

const MAX_BYTES = 16_384;

// The Recovery Drive app reports here every five minutes from whatever PC the
// offsite drive is plugged into (bearer STATUS_RECOVERY_DRIVE_TOKEN).
export async function POST(request: Request) {
  if (
    !validBearer(
      request.headers.get("authorization"),
      process.env.STATUS_RECOVERY_DRIVE_TOKEN,
    )
  )
    return new Response("Unauthorized", { status: 401 });
  const text = await request.text();
  if (text.length > MAX_BYTES)
    return new Response("Too large", { status: 413 });
  let body: unknown;
  try {
    body = JSON.parse(text || "null");
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const parsed = driveReportSchema.safeParse(body);
  if (!parsed.success) return new Response("Invalid report", { status: 400 });
  const { state, version, os } = parsed.data;
  const row: RecoveryDrive = {
    _id: state.driveId,
    phase: state.phase,
    problem: state.problem ?? null,
    health: state.health ?? null,
    mode: state.server?.mode ?? null,
    maintenanceUntil: state.server?.maintenanceUntil ?? null,
    lastSnapshot: state.server?.lastSnapshot ?? {},
    freeBytes: state.server?.freeBytes ?? null,
    totalBytes: state.server?.totalBytes ?? null,
    appVersion: version,
    os,
    reportedAt: new Date().toISOString(),
  };
  const c = await collections();
  await c.drives.replaceOne({ _id: row._id }, row, { upsert: true });
  revalidateTag("status-public", { expire: 0 });
  return Response.json({ accepted: true });
}
