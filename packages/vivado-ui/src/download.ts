import type { VivadoHost } from "./host";

/** Through the host's client, since a plain link carries no desktop token. */
export async function download(
  host: Pick<VivadoHost, "client" | "downloadFile">,
  path: string,
  filename: string,
): Promise<void> {
  const response = await host.client.raw(path);
  await host.downloadFile(filename, await response.blob());
}
