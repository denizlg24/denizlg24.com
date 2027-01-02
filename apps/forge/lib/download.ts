import { hostJobs, hostJobsUrl } from "./host-jobs";

/** Beyond this a file goes straight to disk instead of through the tab's memory. */
const BLOB_LIMIT = 100 * 1024 * 1024;

function follow(href: string, filename: string): void {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
}

export function saveBlob(filename: string, data: Blob): void {
  const href = URL.createObjectURL(data);
  follow(href, filename);
  setTimeout(() => URL.revokeObjectURL(href), 1_000);
}

/** `path` has to answer as an attachment; `bytes` null when it is not known. */
export async function downloadHostFile(
  path: string,
  filename: string,
  bytes: number | null,
): Promise<void> {
  if (bytes !== null && bytes > BLOB_LIMIT) {
    follow(hostJobsUrl(path).href, filename);
    return;
  }
  const response = await hostJobs.raw(path);
  saveBlob(filename, await response.blob());
}
