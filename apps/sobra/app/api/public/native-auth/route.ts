import type { DesktopAuthConfig } from "@repo/schemas/cloud";

import { authIssuer, practiceSignIn, resource } from "@/lib/config";
import { PRACTICE_PEOPLE } from "@/lib/practice";

export const dynamic = "force-dynamic";

/** Installed apps learn their sign-in here, so a new client is an env change. */
export function GET() {
  if (practiceSignIn()) {
    return Response.json({ practice: true, people: PRACTICE_PEOPLE });
  }
  const clientId = process.env.SOBRA_NATIVE_OAUTH_CLIENT_ID;
  if (!clientId) {
    return Response.json({ error: "not_configured" }, { status: 503 });
  }
  const config: DesktopAuthConfig = {
    issuer: authIssuer(),
    clientId,
    resource: resource(),
  };
  return Response.json(config, {
    headers: { "Cache-Control": "public, max-age=300" },
  });
}
