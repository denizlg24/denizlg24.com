import "server-only";

import { createHash } from "node:crypto";
import {
  importOverleafTemplate,
  OverleafTemplateImportError,
} from "@repo/latex-editor/overleaf";
import { strToU8, unzipSync, zipSync } from "fflate";

import { HttpError } from "@/lib/http/route";
import type { Manifest } from "@/lib/project/doc";
import {
  baseName,
  extension,
  isTextPath,
  normalizePath,
} from "@/lib/project/paths";
import { type TemplateId, templateForSource } from "@/lib/templates";

export const MAX_ARCHIVE = 50 * 1024 * 1024;
const MAX_UNPACKED = 100 * 1024 * 1024;
const MAX_FILES = 1_000;
const MAX_TEXT = 4 * 1024 * 1024;

export interface Imported {
  name: string;
  template: TemplateId;
  manifest: Manifest;
  assets: { sha: string; body: Uint8Array }[];
}

const SKIP = /(?:^|\/)(?:__MACOSX|\.git|\.DS_Store|Thumbs\.db)(?:\/|$)/;

function decode(body: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    // Older LaTeX sources are often Latin-1, which every byte is valid in.
    return body.includes(0) ? null : new TextDecoder("latin1").decode(body);
  }
}

export function readArchive(archive: Uint8Array, name: string): Imported {
  let size = 0;
  let count = 0;
  let unpacked: Record<string, Uint8Array>;
  try {
    unpacked = unzipSync(archive, {
      filter: (file) => {
        if (file.name.endsWith("/") || SKIP.test(file.name)) return false;
        count += 1;
        size += file.originalSize;
        if (count > MAX_FILES || size > MAX_UNPACKED)
          throw new HttpError(
            413,
            `The ZIP holds more than ${MAX_FILES} files or 100 MB`,
          );
        return true;
      },
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(422, "That file is not a readable ZIP");
  }
  let entries = Object.entries(unpacked).flatMap(([raw, body]) => {
    const path = normalizePath(raw);
    return path ? [{ path, body }] : [];
  });
  const roots = new Set(entries.map(({ path }) => path.split("/")[0]));
  if (roots.size === 1 && entries.every(({ path }) => path.includes("/")))
    entries = entries.map(({ path, body }) => ({
      path: path.slice(path.indexOf("/") + 1),
      body,
    }));

  const manifest: Manifest = { main: null, files: [] };
  const assets: Imported["assets"] = [];
  for (const { path, body } of entries) {
    const text =
      isTextPath(path) && body.byteLength <= MAX_TEXT ? decode(body) : null;
    const id = crypto.randomUUID();
    if (text !== null) {
      manifest.files.push({ id, path, text: text.replaceAll("\r\n", "\n") });
      continue;
    }
    const sha = createHash("sha256").update(body).digest("hex");
    assets.push({ sha, body });
    manifest.files.push({ id, path, asset: { sha, size: body.byteLength } });
  }
  const sources = manifest.files.filter(
    (file) => file.text !== undefined && extension(file.path) === "tex",
  );
  const rank = (file: { path: string; text?: string }) =>
    (/^[^%\n]*\\documentclass/m.test(file.text ?? "") ? 0 : 4) +
    (baseName(file.path).toLowerCase() === "main.tex" ? 0 : 2) +
    (file.path.includes("/") ? 1 : 0);
  const main = sources.sort((a, b) => rank(a) - rank(b))[0];
  if (!main) throw new HttpError(422, "There is no .tex file in that ZIP");
  manifest.main = main.path;
  return {
    name,
    template: templateForSource(main.text ?? ""),
    manifest,
    assets,
  };
}

export async function readOverleafLink(url: string): Promise<Imported> {
  try {
    const { name, project } = await importOverleafTemplate(url);
    const files = project.entries.flatMap((entry) =>
      entry.kind === "file" && entry.encoding === "utf8"
        ? [{ id: entry.id, path: entry.path, text: entry.content }]
        : [],
    );
    return {
      name,
      template: templateForSource(
        files.find((file) => file.path === project.mainFile)?.text ?? "",
      ),
      manifest: { main: project.mainFile, files },
      assets: [],
    };
  } catch (error) {
    if (error instanceof OverleafTemplateImportError)
      throw new HttpError(error.status, error.message);
    throw error;
  }
}

export function writeArchive(
  manifest: Manifest,
  assets: ReadonlyMap<string, Uint8Array>,
): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const file of manifest.files) {
    const body =
      file.text !== undefined
        ? strToU8(file.text)
        : file.asset && assets.get(file.asset.sha);
    if (body) entries[file.path] = body;
  }
  for (const folder of manifest.folders ?? [])
    entries[`${folder}/`] = new Uint8Array();
  return zipSync(entries, { level: 6 });
}
