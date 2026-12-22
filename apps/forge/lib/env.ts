export { API_BASE_URL } from "@repo/cloud-ui/api-client";

export const CLOUD_URL = (
  process.env.NEXT_PUBLIC_CLOUD_URL ?? "https://cloud.denizlg24.com"
).replace(/\/$/, "");
