import type { HostFileEntry } from "@repo/schemas/cloud";
import { hostPathSchema } from "@repo/schemas/cloud";
import { basename } from "@repo/vivado-ui/files";

export interface PathCrumb {
  name: string;
  path: string;
}

/** Every directory on the way to `path`, without the workspace's root. */
export function pathCrumbs(path: string): PathCrumb[] {
  const parts = path.split("/").filter(Boolean);
  return parts.map((name, index) => ({
    name,
    path: parts.slice(0, index + 1).join("/"),
  }));
}

const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

/** The media type of an image a browser can show, by its extension. */
export function imageType(path: string): string | null {
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot < 0
    ? null
    : (IMAGE_TYPES[name.slice(dot + 1).toLowerCase()] ?? null);
}

/** Null when the path may be written. */
export function pathIssue(path: string): string | null {
  const result = hostPathSchema.safeParse(path);
  return result.success ? null : (result.error.issues[0]?.message ?? "Invalid");
}

/** The names an upload would replace. */
export function replacedNames(
  names: readonly string[],
  entries: readonly HostFileEntry[],
): string[] {
  const present = new Set(entries.map((entry) => entry.name));
  return names.filter((name) => present.has(name));
}
