import { connection } from "next/server";

export async function GET() {
  await connection();
  return Response.json(
    { status: "ok", service: "sobra" },
    { headers: { "Cache-Control": "no-store" } },
  );
}
