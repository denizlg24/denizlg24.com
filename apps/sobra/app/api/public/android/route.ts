import { latestAndroidRelease } from "@/lib/app-release";
export async function GET() {
  try {
    const latest = await latestAndroidRelease();
    return Response.json(latest ? { version: latest.version } : null, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return Response.json(null, { status: 502 });
  }
}
