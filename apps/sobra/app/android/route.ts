import { latestAndroidRelease } from "@/lib/app-release";
import { reason } from "@/lib/log";

export const dynamic = "force-dynamic";

const plain = (text: string, status: number) =>
  new Response(text, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });

export async function GET() {
  try {
    const release = await latestAndroidRelease();
    if (!release) return plain("The Android app is not out yet", 404);
    return new Response(null, {
      status: 302,
      headers: { location: release.apkUrl, "cache-control": "no-store" },
    });
  } catch (error) {
    console.error("[android] release lookup failed", reason(error));
    return plain("The download is not available right now", 502);
  }
}
