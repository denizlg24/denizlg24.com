import { relayToService, serviceTarget } from "@repo/utils/service-relay";
import type { NextRequest } from "next/server";
import { requireAdmin } from "@/lib/require-admin";

export const dynamic = "force-dynamic";

const MOUNT_PATH = "/api/admin/vivado";

async function relay(request: NextRequest): Promise<Response> {
  await requireAdmin(request);
  return relayToService(request, {
    target: serviceTarget(process.env.VIVADO_URL, process.env.VIVADO_TOKEN),
    // Not the route's own params, which arrive decoded.
    path: request.nextUrl.pathname.slice(MOUNT_PATH.length),
    name: "Vivado",
  });
}

export {
  relay as DELETE,
  relay as GET,
  relay as PATCH,
  relay as POST,
  relay as PUT,
};
