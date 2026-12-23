import { connection } from "next/server";

const REQUIRED = [
  "DATABASE_URL",
  "DENIZ_AUTH_CLIENT_ID",
  "DENIZ_AUTH_CLIENT_SECRET",
  "DENIZ_AUTH_SECRET",
  "LLMS_GATEWAY_URL",
  "LLMS_INTERNAL_TOKEN",
];

/** Forge promotes a release on this answer, so one without settings must fail it. */
export async function GET() {
  await connection();
  const missing = REQUIRED.filter((name) => !process.env[name]);
  if (missing.length > 0)
    console.error("Missing settings:", missing.join(", "));
  return Response.json(
    {
      service: "ai-gateway",
      status: missing.length === 0 ? "ok" : "misconfigured",
    },
    {
      status: missing.length === 0 ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
