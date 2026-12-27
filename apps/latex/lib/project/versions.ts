import { gunzipSync, gzipSync } from "node:zlib";
import { desc, eq, sql } from "drizzle-orm";

import { db } from "@/db";
import { versions } from "@/db/schema";
import type { Manifest } from "./doc";

/** Unnamed versions closer together than this become one. */
const WINDOW_MS = 10 * 60_000;

export const packManifest = (manifest: Manifest): Uint8Array =>
  gzipSync(JSON.stringify(manifest));

export function unpackManifest(packed: Uint8Array): Manifest {
  const manifest: Manifest = JSON.parse(gunzipSync(packed).toString("utf8"));
  return manifest;
}

export async function keepVersion(options: {
  projectId: string;
  seq: number;
  manifest: Manifest;
  authors: string[];
  label?: string;
}): Promise<string | null> {
  const { projectId, seq, manifest, authors, label } = options;
  return db.transaction(async (tx) => {
    // Two instances may close the same project at once.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${projectId}, 7))`,
    );
    const [last] = await tx
      .select({
        id: versions.id,
        seq: versions.seq,
        label: versions.label,
        authors: versions.authors,
        createdAt: versions.createdAt,
        first: sql<boolean>`not exists (select 1 from versions older where older.project_id = ${versions.projectId} and older.created_at < ${versions.createdAt})`,
      })
      .from(versions)
      .where(eq(versions.projectId, projectId))
      .orderBy(desc(versions.createdAt))
      .limit(1);
    if (!label && last && last.seq >= seq) return null;
    const packed = packManifest(manifest);
    const merge =
      !label &&
      last &&
      !last.label &&
      !last.first &&
      Date.now() - last.createdAt.getTime() < WINDOW_MS;
    if (merge) {
      await tx
        .update(versions)
        .set({
          seq,
          manifest: packed,
          authors: [...new Set([...last.authors, ...authors])],
        })
        .where(eq(versions.id, last.id));
      return last.id;
    }
    const [row] = await tx
      .insert(versions)
      .values({ projectId, seq, label, manifest: packed, authors })
      .returning({ id: versions.id });
    return row?.id ?? null;
  });
}
