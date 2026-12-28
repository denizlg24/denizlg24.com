import type * as Y from "yjs";

import { getJson } from "@/lib/api";
import {
  addAsset,
  addText,
  files,
  listFiles,
  rewrite,
} from "@/lib/project/doc";
import { assertFree, placeIn } from "@/lib/project/folders";
import { extension, isTextPath, normalizePath } from "@/lib/project/paths";

const FIGURES = ["png", "jpg", "jpeg", "pdf"];
const DRAWN = ["svg", "webp", "gif", "avif"];

/** TeX reads PNG, JPEG and PDF, so any other picture is redrawn as a PNG here. */
async function asPng(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const vector = extension(file.name) === "svg";
    const longest = Math.max(image.naturalWidth, image.naturalHeight) || 1;
    const scale = vector ? 2400 / longest : Math.min(1, 6000 / longest);
    const canvas = document.createElement("canvas");
    canvas.width = Math.round((image.naturalWidth || 1) * scale);
    canvas.height = Math.round((image.naturalHeight || 1) * scale);
    canvas
      .getContext("2d")
      ?.drawImage(image, 0, 0, canvas.width, canvas.height);
    const png = await new Promise<Blob | null>((done) =>
      canvas.toBlob(done, "image/png"),
    );
    if (!png) throw new Error();
    return png;
  } catch {
    throw new Error(`${file.name} could not be read as a picture`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Puts a file into the project; one already at that path is replaced. */
export async function addUpload(
  doc: Y.Doc,
  project: string,
  file: File,
  folder: string,
): Promise<string> {
  const kind = extension(file.name);
  const drawn = DRAWN.includes(kind);
  const name = drawn ? file.name.replace(/\.[^.]+$/, ".png") : file.name;
  const wanted = normalizePath(folder ? `${folder}/${name}` : name);
  if (!wanted) throw new Error(`${file.name} is not a usable file name`);
  const path = placeIn(doc, wanted);
  const existing = listFiles(doc).find(
    (entry) => entry.path.toLowerCase() === path.toLowerCase(),
  );
  if (!existing) assertFree(doc, path);
  if (isTextPath(path) && !drawn && !FIGURES.includes(kind)) {
    const text = (await file.text()).replace(/\r\n?/g, "\n");
    if (existing?.kind === "text") {
      doc.transact(() => rewrite(existing.text, text));
      return existing.id;
    }
    return addText(doc, path, text);
  }
  const body = drawn ? await asPng(file) : file;
  const asset = await getJson<{ sha: string; size: number }>(
    `/api/projects/${project}/assets`,
    {
      method: "POST",
      body,
      headers: { "content-type": "application/octet-stream" },
    },
  );
  if (existing?.kind === "asset") {
    files(doc).get(existing.id)?.set("asset", asset);
    return existing.id;
  }
  return addAsset(doc, path, asset);
}
