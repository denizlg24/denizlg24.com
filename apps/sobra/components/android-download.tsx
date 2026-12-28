import { latestAndroidRelease } from "@/lib/app-release";
import { reason } from "@/lib/log";
import { buttonClass } from "./button-class";

/** Nothing until there is an app to download. */
export async function AndroidDownload() {
  const release = await latestAndroidRelease().catch((error: unknown) => {
    console.error("[android] release lookup failed", reason(error));
    return null;
  });
  if (!release) return null;
  return (
    <a href="/android" className={buttonClass()}>
      Download for Android
    </a>
  );
}
