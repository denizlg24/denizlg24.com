import { authLoginUrl } from "@repo/cloud-auth-client/redirect";
import {
  type FolderContents,
  folderContentsSchema,
  paginationSchema,
  type RootFolders,
  rootFoldersSchema,
  type SearchHit,
  searchResultsSchema,
  storageFileDetailSchema,
} from "@repo/schemas/cloud";
import { z } from "zod";

import { MAX_UPLOAD_BYTES } from "@/lib/contract";

/**
 * The family drive, read with the visitor's own session at the cloud API. The
 * browser asks directly, so the drive decides what each person may open and
 * this app's server never holds access to it.
 */
const API_URL =
  process.env.NEXT_PUBLIC_CLOUD_API_URL ?? "http://localhost:3001";

export class DriveError extends Error {
  constructor(
    message: string,
    readonly signedOut = false,
  ) {
    super(message);
  }
}

/** Comes back to the file that was being opened, if there was one. */
export function driveSignInUrl(fileId?: string): string {
  const back = new URL("/", location.href);
  if (fileId) back.searchParams.set("file", fileId);
  return authLoginUrl(back.toString());
}

async function read(path: string, timeoutMs = 20_000): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(new URL(path, API_URL), {
      credentials: "include",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new DriveError("We couldn’t reach the family drive. Try again soon.");
  }
  if (response.status === 401) {
    throw new DriveError(
      "Sign in to the family drive to see your files.",
      true,
    );
  }
  if (response.status === 403) {
    throw new DriveError("Your account can’t open this on the family drive.");
  }
  if (response.status === 404) {
    throw new DriveError("That is no longer on the family drive.");
  }
  if (!response.ok) {
    throw new DriveError("The family drive had a problem. Try again soon.");
  }
  return response;
}

const envelope = <T extends z.ZodType>(data: T) => z.object({ data });

export interface DrivePlace {
  id: string;
  name: string;
}

export async function drivePlaces(): Promise<DrivePlace[]> {
  const response = await read("/api/storage/folders/roots");
  const roots: RootFolders = envelope(rootFoldersSchema).parse(
    await response.json(),
  ).data;
  return "projectRoot" in roots
    ? [{ id: roots.projectRoot.id, name: roots.projectRoot.name }]
    : [
        { id: roots.userRoot.id, name: "My files" },
        { id: roots.sharedRoot.id, name: "Family" },
      ];
}

const PAGE_SIZE = 100;

export async function driveFolder(
  id: string,
  page: number,
): Promise<{ contents: FolderContents; more: boolean }> {
  const response = await read(
    `/api/storage/folders/${id}/contents?page=${page}&limit=${PAGE_SIZE}`,
  );
  const { data, pagination } = z
    .object({ data: folderContentsSchema, pagination: paginationSchema })
    .parse(await response.json());
  return { contents: data, more: page * PAGE_SIZE < pagination.total };
}

export async function searchDrive(query: string): Promise<SearchHit[]> {
  const params = new URLSearchParams({ q: query, limit: "50" });
  const response = await read(`/api/search?${params}`);
  return envelope(searchResultsSchema)
    .parse(await response.json())
    .data.hits.filter(({ type }) => type === "file");
}

export async function driveFile(
  id: string,
): Promise<{ name: string; body: Blob }> {
  const detail = envelope(storageFileDetailSchema).parse(
    await (await read(`/api/storage/files/${id}`)).json(),
  ).data;
  if (detail.sizeBytes > MAX_UPLOAD_BYTES) {
    throw new DriveError(
      `“${detail.filename}” is too large. The limit is 50 MB.`,
    );
  }
  const response = await read(`/api/storage/files/${id}/download`, 120_000);
  return { name: detail.filename, body: await response.blob() };
}
