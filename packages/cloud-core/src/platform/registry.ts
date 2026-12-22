import {
  type AllResourcesQuery,
  formatEtag,
  formatGroupId,
  formatResourceId,
  isChildResourceType,
  type ListQuery,
  type ParsedResourceId,
  type ReferenceQuery,
  type Resource,
  type ResourceGroup,
  type ResourceListQuery,
  type ResourceReference,
  type ResourceType,
  resourceGroupSchema,
  resourceReferenceSchema,
  resourceSchema,
  resourceTypeSchema,
} from "@repo/schemas/platform";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import type { Database } from "../db";
import {
  type RmReferenceRow,
  type RmResourceGroupRow,
  type RmResourceRow,
  rmReferences,
  rmResourceGroups,
  rmResources,
} from "../db/platform-schema";
import { NotFoundError, ValidationError } from "../errors";
import { cursorTimestamp, decodeTimeCursor, encodeTimeCursor } from "./cursor";
import type { Executor } from "./executor";
import { escapeLike } from "./like";
import { servedJobProperties } from "./scheduler/served";

const parentResources = alias(rmResources, "parent_resource");

export interface ResourceRecord {
  row: RmResourceRow;
  group: string;
  parentName: string | null;
}

const resourceSelection = {
  row: rmResources,
  group: rmResourceGroups.name,
  parentName: parentResources.name,
};

export function recordSource(db: Executor) {
  return db
    .select(resourceSelection)
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .leftJoin(parentResources, eq(rmResources.parentId, parentResources.id));
}

export function resourceIdOf(record: ResourceRecord): string {
  const type = resourceTypeSchema.parse(record.row.type);
  return formatResourceId({
    group: record.group,
    type,
    names:
      record.parentName === null
        ? [record.row.name]
        : [record.parentName, record.row.name],
  });
}

export function toResource(
  record: ResourceRecord,
  properties: Record<string, unknown> | undefined = undefined,
): Resource {
  const { row } = record;
  return resourceSchema.parse({
    id: resourceIdOf(record),
    type: row.type,
    name: row.name,
    group: record.group,
    tags: row.tags,
    physicalName: row.physicalName,
    properties: properties ?? row.properties,
    provisioningState: row.provisioningState,
    provisioningError: row.provisioningError,
    etag: formatEtag(row.etag),
    managedBy: row.managedBy,
    systemData: {
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
      lastModifiedAt: row.lastModifiedAt.toISOString(),
      lastModifiedBy: row.lastModifiedBy,
    },
  });
}

export async function toResources(
  db: Executor,
  records: readonly ResourceRecord[],
): Promise<Resource[]> {
  const served = await servedJobProperties(
    db,
    records.map((record) => record.row),
  );
  return records.map((record) =>
    toResource(record, served.get(record.row.id) ?? record.row.properties),
  );
}

export function toGroup(row: RmResourceGroupRow): ResourceGroup {
  return resourceGroupSchema.parse({
    id: formatGroupId(row.name),
    name: row.name,
    location: row.location,
    tags: row.tags,
    provisioningState: row.provisioningState,
    etag: formatEtag(row.etag),
    managedBy: row.managedBy,
    systemData: {
      createdAt: row.createdAt.toISOString(),
      createdBy: row.createdBy,
      lastModifiedAt: row.lastModifiedAt.toISOString(),
      lastModifiedBy: row.lastModifiedBy,
    },
  });
}

export interface Page<T> {
  value: T[];
  nextCursor: string | null;
}

export async function listGroups(
  db: Database,
  query: ListQuery,
): Promise<Page<ResourceGroup>> {
  const rows = await db
    .select()
    .from(rmResourceGroups)
    .where(
      and(
        isNull(rmResourceGroups.deletedAt),
        query.cursor ? gt(rmResourceGroups.name, query.cursor) : undefined,
      ),
    )
    .orderBy(asc(rmResourceGroups.name))
    .limit(query.limit + 1);

  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return {
    value: page.map(toGroup),
    nextCursor: rows.length > query.limit && last ? last.name : null,
  };
}

export async function findGroupRow(
  db: Executor,
  name: string,
): Promise<RmResourceGroupRow> {
  const [row] = await db
    .select()
    .from(rmResourceGroups)
    .where(
      and(eq(rmResourceGroups.name, name), isNull(rmResourceGroups.deletedAt)),
    )
    .limit(1);
  if (!row) {
    throw new NotFoundError(
      `Resource group ${name} not found`,
      "GROUP_NOT_FOUND",
    );
  }
  return row;
}

export async function getGroup(
  db: Database,
  name: string,
): Promise<ResourceGroup> {
  return toGroup(await findGroupRow(db, name));
}

function encodeResourceCursor(row: RmResourceRow): string {
  return Buffer.from(JSON.stringify([row.type, row.name, row.id])).toString(
    "base64url",
  );
}

function decodeResourceCursor(cursor: string): [string, string, string] {
  try {
    const json: unknown = JSON.parse(
      Buffer.from(cursor, "base64url").toString("utf8"),
    );
    if (Array.isArray(json) && json.length === 3) {
      const [type, name, id] = json;
      if (
        typeof type === "string" &&
        typeof name === "string" &&
        typeof id === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        )
      ) {
        return [type, name, id];
      }
    }
  } catch {
    // fall through to the same refusal as a well-formed but wrong cursor
  }
  throw new ValidationError("Invalid cursor", "INVALID_CURSOR");
}

/**
 * Top-level resources unless `children` is set or `type` names a child type;
 * a group's headline count is its sites and databases, not their domains.
 */
export async function listResources(
  db: Database,
  group: string,
  query: ResourceListQuery,
): Promise<Page<Resource>> {
  const groupRow = await findGroupRow(db, group);

  const conditions: (SQL | undefined)[] = [
    eq(rmResources.groupId, groupRow.id),
    isNull(rmResources.deletedAt),
  ];
  if (query.deleted === "true") {
    conditions[1] = isNotNull(rmResources.deletedAt);
  }
  if (query.type !== undefined) {
    conditions.push(eq(rmResources.type, query.type));
  } else if (query.children !== "true") {
    conditions.push(isNull(rmResources.parentId));
  }
  if (query.cursor !== undefined) {
    const [type, name, id] = decodeResourceCursor(query.cursor);
    conditions.push(
      or(
        gt(rmResources.type, type),
        and(eq(rmResources.type, type), gt(rmResources.name, name)),
        and(
          eq(rmResources.type, type),
          eq(rmResources.name, name),
          gt(rmResources.id, id),
        ),
      ),
    );
  }

  const records = await recordSource(db)
    .where(and(...conditions))
    .orderBy(asc(rmResources.type), asc(rmResources.name), asc(rmResources.id))
    .limit(query.limit + 1);

  const page = records.slice(0, query.limit);
  const last = page.at(-1);
  return {
    value: await toResources(db, page),
    nextCursor:
      records.length > query.limit && last
        ? encodeResourceCursor(last.row)
        : null,
  };
}

/**
 * Live resources of every group, most recently modified first. Top-level only
 * unless `type` names a child type, as in the per-group list.
 */
export async function listAllResources(
  db: Database,
  query: AllResourcesQuery,
): Promise<Page<Resource>> {
  const conditions: (SQL | undefined)[] = [
    isNull(rmResources.deletedAt),
    isNull(rmResourceGroups.deletedAt),
    isNull(parentResources.deletedAt),
  ];
  if (query.type !== undefined) {
    conditions.push(eq(rmResources.type, query.type));
  } else {
    conditions.push(isNull(rmResources.parentId));
  }
  if (query.provisioningState !== undefined) {
    conditions.push(eq(rmResources.provisioningState, query.provisioningState));
  }
  if (query.q !== undefined) {
    conditions.push(ilike(rmResources.name, `%${escapeLike(query.q)}%`));
  }
  if (query.tag !== undefined) {
    const separator = query.tag.indexOf("=");
    if (separator === -1) {
      conditions.push(sql`${rmResources.tags} ->> ${query.tag} IS NOT NULL`);
    } else {
      conditions.push(
        sql`${rmResources.tags} ->> ${query.tag.slice(0, separator)} = ${query.tag.slice(separator + 1)}`,
      );
    }
  }
  if (query.cursor !== undefined) {
    const { iso, id } = decodeTimeCursor(query.cursor);
    const cursorTs = sql`${iso}::timestamptz`;
    conditions.push(
      or(
        sql`${rmResources.lastModifiedAt} < ${cursorTs}`,
        and(
          sql`${rmResources.lastModifiedAt} = ${cursorTs}`,
          lt(rmResources.id, id),
        ),
      ),
    );
  }

  const records = await db
    .select({
      ...resourceSelection,
      cursorTs: cursorTimestamp(rmResources.lastModifiedAt),
    })
    .from(rmResources)
    .innerJoin(rmResourceGroups, eq(rmResources.groupId, rmResourceGroups.id))
    .leftJoin(parentResources, eq(rmResources.parentId, parentResources.id))
    .where(and(...conditions))
    .orderBy(desc(rmResources.lastModifiedAt), desc(rmResources.id))
    .limit(query.limit + 1);

  const page = records.slice(0, query.limit);
  const last = page.at(-1);
  return {
    value: await toResources(db, page),
    nextCursor:
      records.length > query.limit && last
        ? encodeTimeCursor(last.cursorTs, last.row.id)
        : null,
  };
}

export async function findResourceRecord(
  db: Executor,
  parsed: ParsedResourceId,
): Promise<ResourceRecord> {
  const [topName, childName] = parsed.names;
  const conditions: SQL[] = [
    eq(rmResourceGroups.name, parsed.group),
    isNull(rmResources.deletedAt),
    eq(rmResources.type, parsed.type),
  ];
  if (isChildResourceType(parsed.type)) {
    conditions.push(
      eq(rmResources.name, childName ?? ""),
      eq(parentResources.name, topName ?? ""),
      isNull(parentResources.deletedAt),
    );
  } else {
    conditions.push(eq(rmResources.name, topName ?? ""));
  }
  const [record] = await recordSource(db)
    .where(and(...conditions))
    .limit(1);
  if (!record) {
    throw new NotFoundError(
      `Resource ${formatResourceId(parsed)} not found`,
      "RESOURCE_NOT_FOUND",
    );
  }
  return record;
}

export async function getResource(
  db: Database,
  parsed: ParsedResourceId,
): Promise<Resource> {
  const record = await findResourceRecord(db, parsed);
  const served = await servedJobProperties(db, [record.row]);
  return toResource(record, served.get(record.row.id));
}

/** Live children of one parent resource, ordered by name; the cursor is a name. */
export async function listChildResources(
  db: Database,
  parentId: string,
  type: ResourceType,
  query: ListQuery,
): Promise<Page<Resource>> {
  const records = await recordSource(db)
    .where(
      and(
        eq(rmResources.parentId, parentId),
        eq(rmResources.type, type),
        isNull(rmResources.deletedAt),
        query.cursor ? gt(rmResources.name, query.cursor) : undefined,
      ),
    )
    .orderBy(asc(rmResources.name))
    .limit(query.limit + 1);
  const page = records.slice(0, query.limit);
  const last = page.at(-1);
  return {
    value: await toResources(db, page),
    nextCursor: records.length > query.limit && last ? last.row.name : null,
  };
}

/** Edges where `id` is consumed (inbound), consumes (outbound), or either. */
export async function listReferences(
  db: Database,
  parsed: ParsedResourceId,
  query: ReferenceQuery,
): Promise<ResourceReference[]> {
  const subject = await findResourceRecord(db, parsed);
  const subjectId = subject.row.id;

  const direction =
    query.direction === "inbound"
      ? eq(rmReferences.toResourceId, subjectId)
      : query.direction === "outbound"
        ? eq(rmReferences.fromResourceId, subjectId)
        : or(
            eq(rmReferences.toResourceId, subjectId),
            eq(rmReferences.fromResourceId, subjectId),
          );

  const edges = await db
    .select()
    .from(rmReferences)
    .where(direction)
    .orderBy(asc(rmReferences.createdAt), asc(rmReferences.id));
  return toReferences(db, edges, bothEndsLive);
}

/**
 * Every edge with an end in the group, so a dependency map needs one call.
 * An edge to a soft-deleted resource is dropped.
 */
export async function listGroupReferences(
  db: Database,
  group: string,
): Promise<ResourceReference[]> {
  const groupRow = await findGroupRow(db, group);
  const members = db
    .select({ id: rmResources.id })
    .from(rmResources)
    .where(
      and(eq(rmResources.groupId, groupRow.id), isNull(rmResources.deletedAt)),
    );
  const edges = await db
    .select()
    .from(rmReferences)
    .where(
      or(
        inArray(rmReferences.fromResourceId, members),
        inArray(rmReferences.toResourceId, members),
      ),
    )
    .orderBy(asc(rmReferences.createdAt), asc(rmReferences.id));
  return toReferences(db, edges, bothEndsLive);
}

function bothEndsLive(from: ResourceRecord, to: ResourceRecord): boolean {
  return from.row.deletedAt === null && to.row.deletedAt === null;
}

async function toReferences(
  db: Database,
  edges: RmReferenceRow[],
  keep: (from: ResourceRecord, to: ResourceRecord) => boolean,
): Promise<ResourceReference[]> {
  if (edges.length === 0) return [];

  const ids = [
    ...new Set(
      edges.flatMap((edge) => [edge.fromResourceId, edge.toResourceId]),
    ),
  ];
  const records = await recordSource(db).where(inArray(rmResources.id, ids));
  const byId = new Map(records.map((record) => [record.row.id, record]));

  return edges.flatMap((edge) => {
    const from = byId.get(edge.fromResourceId);
    const to = byId.get(edge.toResourceId);
    if (!from || !to || !keep(from, to)) return [];
    return [
      resourceReferenceSchema.parse({
        id: edge.id,
        from: resourceIdOf(from),
        to: resourceIdOf(to),
        kind: edge.kind,
        envPrefix: edge.envPrefix,
        scope: edge.scope,
        crossGroup: from.group !== to.group,
        createdAt: edge.createdAt.toISOString(),
      }),
    ];
  });
}
