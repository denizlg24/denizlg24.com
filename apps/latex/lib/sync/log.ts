import { and, asc, eq, gt, lte, sql } from "drizzle-orm";
import * as Y from "yjs";

import { db } from "@/db";
import { projects, snapshots, updates } from "@/db/schema";
import { CHANNEL, packMessage } from "./bus";

export interface Entry {
  authorId: string;
  body: Uint8Array;
}

export class ProjectGoneError extends Error {
  constructor() {
    super("The project no longer exists");
    this.name = "ProjectGoneError";
  }
}

/**
 * Appends to a project's log and returns its new head.
 *
 * The numbers come from the project's own row, so its lock is held until
 * commit and the order of the log is the order of the commits. A plain
 * sequence would let 6 commit before 5, and a reader that had seen 6 would
 * never go back for 5. Because an update is shown to nobody before it is
 * committed, everything an update builds on has a smaller number than it.
 */
export async function append(
  projectId: string,
  entries: readonly Entry[],
): Promise<number> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(projects)
      .set({
        head: sql`${projects.head} + ${entries.length}`,
        editedAt: new Date(),
        editedBy: entries.at(-1)?.authorId,
      })
      .where(eq(projects.id, projectId))
      .returning({ head: projects.head });
    if (!row) throw new ProjectGoneError();
    const first = row.head - entries.length + 1;
    await tx.insert(updates).values(
      entries.map((entry, index) => ({
        projectId,
        seq: first + index,
        body: entry.body,
        authorId: entry.authorId,
      })),
    );
    // Delivered by Postgres on commit, and only then.
    await tx.execute(
      sql`select pg_notify(${CHANNEL}, ${packMessage({ kind: "log", project: projectId, head: row.head })})`,
    );
    return row.head;
  });
}

export interface Tail {
  /** Present when the reader has fallen behind the compacted part. */
  snapshot: Uint8Array | null;
  bodies: Uint8Array[];
  seq: number;
  /** Updates not yet folded into the snapshot. */
  loose: number;
}

/** Everything after `seq`, read at a single point in time. */
export async function readAfter(
  projectId: string,
  seq: number,
): Promise<Tail | null> {
  return db.transaction(
    async (tx) => {
      const [base] = await tx
        .select({ seq: snapshots.seq })
        .from(snapshots)
        .where(eq(snapshots.projectId, projectId));
      if (!base) return null;
      const stale = seq < base.seq;
      const [full] = stale
        ? await tx
            .select({ state: snapshots.state })
            .from(snapshots)
            .where(eq(snapshots.projectId, projectId))
        : [];
      const from = stale ? base.seq : seq;
      const rows = await tx
        .select({ seq: updates.seq, body: updates.body })
        .from(updates)
        .where(and(eq(updates.projectId, projectId), gt(updates.seq, from)))
        .orderBy(asc(updates.seq));
      const head = rows.at(-1)?.seq ?? from;
      return {
        snapshot: full?.state ?? null,
        bodies: rows.map((row) => row.body),
        seq: head,
        loose: head - base.seq,
      };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

export async function loadDoc(
  projectId: string,
): Promise<{ doc: Y.Doc; seq: number; loose: number } | null> {
  const tail = await readAfter(projectId, -1);
  if (!tail) return null;
  const doc = new Y.Doc();
  Y.transact(doc, () => {
    if (tail.snapshot) Y.applyUpdate(doc, tail.snapshot);
    for (const body of tail.bodies) Y.applyUpdate(doc, body);
  });
  return { doc, seq: tail.seq, loose: tail.loose };
}

/** Folds the log into the snapshot. Readers that were behind reload from it. */
export async function compact(projectId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [project] = await tx
      .select({ head: projects.head })
      .from(projects)
      .where(eq(projects.id, projectId))
      .for("update");
    const [base] = await tx
      .select()
      .from(snapshots)
      .where(eq(snapshots.projectId, projectId));
    if (!project || !base || base.seq === project.head) return;
    const rows = await tx
      .select({ body: updates.body })
      .from(updates)
      .where(and(eq(updates.projectId, projectId), gt(updates.seq, base.seq)))
      .orderBy(asc(updates.seq));
    const doc = new Y.Doc();
    Y.transact(doc, () => {
      Y.applyUpdate(doc, base.state);
      for (const row of rows) Y.applyUpdate(doc, row.body);
    });
    await tx
      .update(snapshots)
      .set({ seq: project.head, state: Y.encodeStateAsUpdate(doc) })
      .where(eq(snapshots.projectId, projectId));
    await tx
      .delete(updates)
      .where(
        and(eq(updates.projectId, projectId), lte(updates.seq, project.head)),
      );
    doc.destroy();
  });
}

/** True when `doc` already contains everything `vector` describes. */
export function covers(doc: Y.Doc, vector: Uint8Array): boolean {
  const have = Y.decodeStateVector(Y.encodeStateVector(doc));
  for (const [client, clock] of Y.decodeStateVector(vector)) {
    if ((have.get(client) ?? 0) < clock) return false;
  }
  return true;
}
