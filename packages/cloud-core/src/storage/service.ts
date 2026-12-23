import { createHash } from "node:crypto";
import { link, open, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import {
  type CreateShareLinkInput,
  createShareLinkInputSchema,
  downloadArchiveInputSchema,
  mimeTypeForFilename,
  type SharedMeta,
  type StorageShare as StorageShareView,
  type ThumbnailWidth,
  thumbnailKindFor,
  unlockShareInputSchema,
  updateFileInputSchema,
  updateShareInputSchema,
} from "@repo/schemas/cloud";
import {
  and,
  count,
  desc,
  eq,
  inArray,
  like,
  lt,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { hashPassword, verifyPassword } from "../auth/password";
import type { Database } from "../db";
import {
  type Folder,
  files,
  folders,
  type Project,
  projects,
  type StorageFile,
  type StorageShare,
  type StorageTier,
  storageShares,
  tusUploads,
  users,
} from "../db/schema";
import {
  buildFileDocument,
  buildFolderDocument,
  indexStorageDocuments,
  type MeiliSearch,
  removeStorageDocuments,
  STORAGE_INDEX_UID,
  searchStorageIndex,
} from "../search";
import type { StoragePrincipal } from "./access";
import { checkStorageAccess } from "./access";
import { type ArchiveEntry, archiveByteLength } from "./archive";
import { type ArchiveJob, ArchiveJobStore } from "./archive-jobs";
import type { StorageConfig } from "./config";
import { contentDisposition } from "./content-disposition";
import {
  computeChecksum,
  copyAndVerify,
  deletePath,
  ensureDir,
  fsyncFile,
  getDiskStats,
  pathExists,
} from "./fs";
import type { ProtectedMetadata } from "./metadata";
import {
  MetadataClientError,
  NamespaceMetadataClient,
} from "./metadata-client";
import { createStorageNamespace, type StorageNamespace } from "./namespace";
import {
  buildProjectRootPath,
  buildUserRootPath,
  joinPath,
  normalizeFileName,
  normalizeName,
  PathValidationError,
  parentPath,
  SHARED_ROOT_PATH,
  sanitizeSegment,
  validatePath,
} from "./path";
import { verifyShareToken } from "./share";
import {
  generateShareSecret,
  hashShareToken,
  isLegacyShareToken,
  readCookie,
  shareCookieName,
  shareCookieValue,
  shareExpiresAt,
  shareStatus,
  unlockCookieMaxAgeSeconds,
  verifyShareCookie,
} from "./shares";
import { ThumbnailBusyError, type ThumbnailService } from "./thumbnails";
import type { PromotionQueue } from "./tiering";

const TUS_VERSION = "1.0.0";
const UPLOAD_EXPIRY_MS = 24 * 60 * 60 * 1_000;
const ARCHIVE_NAME = "deniz-cloud-files.zip";
// Two builds already saturate the Pi's CRC throughput; more only compete for
// the same disk and stage more bytes that may never be downloaded.
const MAX_CONCURRENT_ARCHIVES = 2;
// Refuse to stage an archive that would leave the SSD with less headroom than
// the archive itself.
const ARCHIVE_HEADROOM_FACTOR = 2;

// Headroom the staging volume keeps back from any one write, so a single large
// PUT cannot leave the rest of the system with nowhere to work.
const STAGING_RESERVE_BYTES = 1024 * 1024 * 1024;

/** A folder check visits every file below it. */
const FOLDER_CHECK_TIMEOUT_MS = 60_000;

export class StorageServiceError extends Error {
  constructor(
    public readonly status:
      | 400
      | 403
      | 404
      | 409
      | 410
      | 413
      | 415
      | 500
      | 503
      | 507,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "StorageServiceError";
  }
}

const UNIQUE_VIOLATION = "23505";

/**
 * The stored type, refined by the name when the stored one says nothing.
 *
 * `application/octet-stream` counts as saying nothing: it is what a tus client
 * sends when it does not care, not a considered claim, and 19 rows carry it.
 * Treating it as authoritative would leave exactly those files unviewable while
 * their neighbours with no type at all resolved correctly.
 */
function resolveContentType(file: {
  filename: string;
  mimeType: string | null;
}): string {
  const stored = file.mimeType?.trim().toLowerCase();
  if (stored && stored !== "application/octet-stream") return stored;
  return mimeTypeForFilename(file.filename) ?? "application/octet-stream";
}

const ACTIVE_CONTENT_TYPES = new Set([
  "application/xhtml+xml",
  "application/xml",
  "image/svg+xml",
  "text/html",
  "text/xml",
]);

/**
 * Types a browser would execute as a document on this origin. Anyone with an
 * account can upload one and hand out a share link, so these are always sent
 * as an attachment — a navigation downloads them instead of running them
 * against api.denizlg24.com. Subresource loads (`<img src>` for an SVG, the
 * text previews' own fetch) ignore Content-Disposition, so previews are
 * unaffected.
 */
function isActiveContent(mimeType: string | null): boolean {
  if (!mimeType) return false;
  const type = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return ACTIVE_CONTENT_TYPES.has(type) || type.endsWith("+xml");
}

/**
 * The `path` uniqueness checks below are read-then-write, so two concurrent
 * requests for the same name both pass the read. Postgres still rejects the
 * loser, and that rejection has to read as the same conflict the pre-check
 * would have produced rather than escaping as an unhandled 500. Drizzle wraps
 * the driver error, so the cause chain is what carries the code.
 */
function isUniqueViolation(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    if ("code" in current && current.code === UNIQUE_VIOLATION) return true;
  }
  return false;
}

export type StorageEntry =
  | { kind: "folder"; folder: Folder }
  | { kind: "file"; file: StorageFile };

function isCrossDeviceLink(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "EXDEV";
}

/**
 * Keeps only the media type. WebDAV clients append charset and boundary
 * parameters that would otherwise be echoed back on download verbatim, and
 * `isActiveContent` already splits on `;` for exactly this reason.
 */
function normalizeMimeType(header: string | null): string | null {
  const type = header?.split(";")[0]?.trim().toLowerCase();
  return type ? type : null;
}

/**
 * The web client snake-cases every name it creates. WebDAV cannot: a client
 * PUTs to a URL and then reads that same URL back, so rewriting the name would
 * 404 its own write. Both policies coexist because uniqueness is enforced on
 * the full path, which keeps the two spellings distinct.
 *
 * Every method that takes one defaults to "normalize". Defaulting the two
 * WebDAV-shaped methods to "preserve" instead would have left one class with
 * opposite defaults on neighbouring methods, where omitting the argument is
 * silently right in one place and silently wrong in the next; callers that want
 * the client's spelling ask for it.
 */
export type NamingPolicy = "normalize" | "preserve";

function applyFolderNaming(name: string, naming: NamingPolicy): string {
  return naming === "preserve" ? sanitizeSegment(name) : normalizeName(name);
}

function applyFileNaming(name: string, naming: NamingPolicy): string {
  return naming === "preserve"
    ? sanitizeSegment(name)
    : normalizeFileName(name);
}

function deny(
  principal: StoragePrincipal,
  path: string,
  scope: "storage:read" | "storage:write" | "storage:delete",
  ownerId: string | null,
  mode: "read" | "modify",
): void {
  const result = checkStorageAccess(principal, path, scope, ownerId, mode);
  if (!result.allowed) {
    throw new StorageServiceError(403, result.code, result.message);
  }
}

function pagination(query: URLSearchParams, maxLimit: number) {
  const page = Math.max(1, Number.parseInt(query.get("page") ?? "1", 10) || 1);
  const limit = Math.min(
    maxLimit,
    Math.max(1, Number.parseInt(query.get("limit") ?? "50", 10) || 50),
  );
  return { page, limit, offset: (page - 1) * limit };
}

function descendantPattern(path: string): string {
  return `${path.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_")}/%`;
}

function parseTusMetadata(header: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const pair of header.split(",")) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf(" ");
    const key = separator < 0 ? trimmed : trimmed.slice(0, separator);
    if (!/^[A-Za-z0-9_-]+$/.test(key)) {
      throw new StorageServiceError(
        400,
        "INVALID_METADATA",
        "Upload-Metadata contains an invalid key",
      );
    }
    if (separator < 0) {
      result[key] = "";
      continue;
    }
    try {
      result[key] = Buffer.from(
        trimmed.slice(separator + 1),
        "base64",
      ).toString("utf8");
    } catch {
      throw new StorageServiceError(
        400,
        "INVALID_METADATA",
        "Upload-Metadata contains invalid base64",
      );
    }
  }
  return result;
}

/**
 * Stamps the protected identity xattrs on a namespace root.
 *
 * Only roots need this from here. A folder created deeper in the tree that
 * reaches the projector unstamped is adopted, inheriting an owner from an
 * ancestor that carries one. A root has no ancestor but the namespace root
 * itself, which carries no identity, so `stat("/")` throws, inheritance finds
 * nothing and adoption refuses rather than invent an owner. The entry is then
 * reported as `NO_IDENTITY` on every scan, which holds the projection dirty —
 * and a dirty projection blocks the nightly tiering pass outright.
 *
 * Run on every resolution rather than only on creation, so a root provisioned
 * before this existed, or one whose stamp failed, repairs itself the next time
 * its owner opens storage. `assign` rewrites the same values when the id
 * already matches, so repeating it changes nothing.
 *
 * A failure is logged rather than raised. The directory and the row are already
 * consistent with each other, the next call retries, and refusing to list a
 * user's storage because one xattr could not be written trades a metadata fault
 * for an outage. The projector still reports the entry until it is stamped, so
 * this cannot fail quietly forever.
 */
export async function ensureRootIdentity(
  metadata: Pick<NamespaceMetadataClient, "assign"> | null,
  root: Folder,
): Promise<void> {
  // Legacy mode keeps PostgreSQL authoritative: there is no namespace to stamp.
  if (!metadata) return;
  const protectedMetadata: ProtectedMetadata = {
    createdAt: root.createdAt.toISOString(),
    id: root.id,
    ownerId: root.ownerId,
    ...(root.ownerId ? {} : { scope: "shared" as const }),
  };
  try {
    await metadata.assign(root.path, protectedMetadata);
  } catch (error) {
    console.error(
      `Failed to stamp identity on storage root ${root.path}`,
      error,
    );
  }
}

async function storageRoot(
  db: Database,
  namespace: StorageNamespace,
  metadata: Pick<NamespaceMetadataClient, "assign"> | null,
  ownerId: string | null,
  path: string,
  name: string,
): Promise<Folder> {
  const root = await resolveStorageRoot(db, namespace, ownerId, path, name);
  await ensureRootIdentity(metadata, root);
  return root;
}

async function resolveStorageRoot(
  db: Database,
  namespace: StorageNamespace,
  ownerId: string | null,
  path: string,
  name: string,
): Promise<Folder> {
  const existing = await db.query.folders.findFirst({
    where: eq(folders.path, path),
  });
  if (existing) return existing;
  await ensureDir(namespace.resolveFolderPath(path));
  const [created] = await db
    .insert(folders)
    .values({ ownerId, path, name })
    .onConflictDoNothing()
    .returning();
  if (created) return created;
  const concurrent = await db.query.folders.findFirst({
    where: eq(folders.path, path),
  });
  if (!concurrent) throw new Error(`Failed to initialize storage root ${path}`);
  return concurrent;
}

export interface FolderContentsListing {
  folder: { id: string; path: string; name: string; parentId: string | null };
  ancestors: { id: string; path: string; name: string }[];
  subfolders: {
    id: string;
    name: string;
    path: string;
    parentId: string | null;
    createdAt: Date;
    childCount: { files: number; folders: number };
  }[];
  files: {
    id: string;
    filename: string;
    path: string;
    mimeType: string | null;
    sizeBytes: number;
    tier: StorageTier;
    ownerId: string;
    createdAt: Date;
    updatedAt: Date;
  }[];
}

export type FolderContentsResult =
  | { notModified: true; etag: string }
  | {
      notModified: false;
      etag: string;
      data: FolderContentsListing;
      pagination: {
        page: number;
        limit: number;
        total: number;
        totalPages: number;
      };
    };

/** The wire shape of a share, with dates still as Date; the route serializes. */
export type ShareView = Omit<
  StorageShareView,
  "createdAt" | "expiresAt" | "revokedAt" | "lastAccessedAt"
> & {
  createdAt: Date;
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastAccessedAt: Date | null;
};

interface ResolvedShare {
  share: StorageShare;
  /** A legacy HMAC token: nothing to count, nothing to revoke. */
  legacy: boolean;
  file: StorageFile | null;
  folder: Folder | null;
  sharerUsername: string;
}

function parseShareInput(bodyValue: unknown): CreateShareLinkInput {
  const parsed = createShareLinkInputSchema.safeParse(bodyValue);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new StorageServiceError(
      400,
      issue?.path[0] === "expiresIn" ? "INVALID_EXPIRY" : "INVALID_SHARE",
      issue?.path[0] === "expiresIn"
        ? "expiresIn must be one of: 30m, 1d, 7d, 30d, never"
        : (issue?.message ?? "Invalid share"),
    );
  }
  return parsed.data;
}

function invalidShare(): StorageServiceError {
  return new StorageServiceError(
    403,
    "INVALID_SHARE_LINK",
    "Invalid or expired share link",
  );
}

/** `_` and `%` are legal in names and must not act as wildcards in a prefix match. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** A weak validator over the listed parts; the body is not byte-compared. */
function weakEtag(
  parts: readonly (string | number | null | undefined)[],
): string {
  const digest = createHash("sha1")
    .update(parts.map((part) => String(part ?? "")).join("\u0000"))
    .digest("base64url");
  return `W/"${digest}"`;
}

/** `If-None-Match` may list several validators; weak comparison ignores `W/`. */
function etagMatches(header: string, etag: string): boolean {
  const strip = (value: string) => value.trim().replace(/^W\//, "");
  if (header.trim() === "*") return true;
  return header
    .split(",")
    .some((candidate) => strip(candidate) === strip(etag));
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeJsonBody(value: unknown): Record<string, unknown> {
  if (!isJsonRecord(value)) {
    throw new StorageServiceError(400, "INVALID_INPUT", "Invalid request body");
  }
  return value;
}

export interface StorageServiceExtras {
  /** Absent means every thumbnail request answers THUMBNAIL_UNAVAILABLE. */
  thumbnails?: ThumbnailService;
  /**
   * Called with a file id when this service publishes bytes, so a thumbnail
   * can be warmed before anyone opens the folder. Best-effort by contract.
   */
  onFileWritten?: (fileId: string) => void;
  /** False where network drives are not offered. Omitted: they are. */
  drivesEnabled?: boolean;
}

export class StorageService {
  readonly #uploadLocks = new Map<string, Promise<void>>();
  readonly #archives: ArchiveJobStore;
  readonly #namespace: StorageNamespace;
  readonly #metadata: NamespaceMetadataClient | null;
  readonly #thumbnails: ThumbnailService | null;
  readonly #onFileWritten: ((fileId: string) => void) | null;
  readonly #drivesEnabled: boolean;

  constructor(
    private readonly db: Database,
    private readonly meili: MeiliSearch,
    private readonly config: StorageConfig,
    private readonly promotions: PromotionQueue,
    extras: StorageServiceExtras = {},
  ) {
    this.#thumbnails = extras.thumbnails ?? null;
    this.#onFileWritten = extras.onFileWritten ?? null;
    this.#drivesEnabled = extras.drivesEnabled ?? true;
    this.#namespace = createStorageNamespace(config);
    this.#metadata =
      config.namespace.mode === "broker-mounted" && config.namespace.metadata
        ? new NamespaceMetadataClient(config.namespace.metadata)
        : null;
    if (
      !this.#namespace.capabilities.directBranchTiering &&
      promotions.isEnabled
    ) {
      throw new Error(
        "Broker-mounted storage requires legacy promotion tiering to be disabled",
      );
    }
    this.#archives = new ArchiveJobStore({
      directory: config.archivePath,
      ttlMs: config.archiveTtlMs,
    });
  }

  async initialize(): Promise<void> {
    await Promise.all([
      this.#namespace.initialize(),
      ensureDir(this.config.tempUploadPath),
      this.#archives.initialize(),
    ]);
  }

  /**
   * `createProject` writes only the folder row. Until the directory exists, the
   * namespace reconciler reaps that row as stale, the foreign key nulls
   * `projects.storage_folder_id`, and every S3 credential of the project stops
   * resolving — the resolver allows a bucket only while the root sits at
   * `/<slug>`. S3 never passes through here on its own, so this runs at
   * creation and once per project at boot, and re-links a root that was
   * already reaped.
   */
  async ensureProjectRoot(
    project: Pick<Project, "id" | "slug" | "ownerId" | "storageFolderId">,
  ): Promise<Folder> {
    const linked = project.storageFolderId
      ? await this.db.query.folders.findFirst({
          where: eq(folders.id, project.storageFolderId),
        })
      : undefined;
    const folder =
      linked ??
      (await resolveStorageRoot(
        this.db,
        this.#namespace,
        project.ownerId,
        buildProjectRootPath(project.slug),
        project.slug,
      ));
    if (!linked) {
      await this.db
        .update(projects)
        .set({ storageFolderId: folder.id })
        .where(eq(projects.id, project.id));
    }
    await ensureDir(this.#namespace.resolveFolderPath(folder.path));
    await ensureRootIdentity(this.#metadata, folder);
    return folder;
  }

  async ensureProjectRoots(): Promise<void> {
    const all = await this.db
      .select({
        id: projects.id,
        slug: projects.slug,
        ownerId: projects.ownerId,
        storageFolderId: projects.storageFolderId,
      })
      .from(projects);
    for (const project of all) {
      try {
        await this.ensureProjectRoot(project);
      } catch (error) {
        console.error(
          `Failed to ensure storage root for project ${project.slug}`,
          error,
        );
      }
    }
  }

  async roots(principal: StoragePrincipal) {
    if (principal.project) {
      deny(
        principal,
        buildProjectRootPath(principal.project.slug),
        "storage:read",
        principal.project.ownerId,
        "read",
      );
      const folder = await this.ensureProjectRoot(principal.project);
      return {
        projectRoot: { id: folder.id, path: folder.path, name: folder.name },
      };
    }
    const [userRoot, sharedRoot] = await Promise.all([
      storageRoot(
        this.db,
        this.#namespace,
        this.#metadata,
        principal.user.id,
        buildUserRootPath(principal.user.id),
        principal.user.id,
      ),
      storageRoot(
        this.db,
        this.#namespace,
        this.#metadata,
        null,
        SHARED_ROOT_PATH,
        "shared",
      ),
    ]);
    return {
      userRoot: { id: userRoot.id, path: userRoot.path, name: userRoot.name },
      sharedRoot: {
        id: sharedRoot.id,
        path: sharedRoot.path,
        name: sharedRoot.name,
      },
    };
  }

  async createFolder(
    principal: StoragePrincipal,
    bodyValue: unknown,
    naming: NamingPolicy = "normalize",
  ) {
    const body = safeJsonBody(bodyValue);
    if (typeof body.name !== "string" || body.name.length === 0) {
      throw new StorageServiceError(
        400,
        "MISSING_NAME",
        "Folder name is required",
      );
    }
    if (typeof body.parentId !== "string") {
      throw new StorageServiceError(
        400,
        "MISSING_PARENT_ID",
        "parentId is required",
      );
    }
    const parent = await this.db.query.folders.findFirst({
      where: eq(folders.id, body.parentId),
    });
    if (!parent) {
      throw new StorageServiceError(
        404,
        "PARENT_NOT_FOUND",
        "Parent folder not found",
      );
    }
    deny(principal, parent.path, "storage:write", parent.ownerId, "modify");
    let name: string;
    try {
      name = applyFolderNaming(body.name, naming);
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_NAME", error.message);
      }
      throw error;
    }
    const path = joinPath(parent.path, name);
    if (
      await this.db.query.folders.findFirst({
        where: eq(folders.path, path),
      })
    ) {
      throw new StorageServiceError(
        409,
        "FOLDER_EXISTS",
        "A folder already exists at this path",
      );
    }
    const diskPath = this.#namespace.resolveFolderPath(path);
    const createdDir = await ensureDir(diskPath);
    let created: Folder;
    try {
      const [inserted] = await this.db
        .insert(folders)
        .values({
          ownerId: principal.user.id,
          parentId: parent.id,
          path,
          name,
        })
        .returning();
      if (!inserted) throw new Error("Failed to create folder");
      created = inserted;
    } catch (error) {
      // Only unwind the directory this call brought into existence, and never
      // when another request won the race for the same path — the winner owns
      // that directory and may already be writing into it.
      if (createdDir && !isUniqueViolation(error)) {
        await deletePath(diskPath, true).catch(console.error);
      }
      if (isUniqueViolation(error)) {
        throw new StorageServiceError(
          409,
          "FOLDER_EXISTS",
          "A folder already exists at this path",
        );
      }
      throw error;
    }
    // A directory that reaches the watcher unstamped is adopted under a fresh
    // id within seconds, and `upsertFolder` then displaces this row — so the id
    // just returned to the client answers FOLDER_NOT_FOUND until a refresh
    // picks up the re-minted one. Same failure `#stampIdentity` describes for
    // files; a folder just had nothing stamping it.
    try {
      await this.#stampIdentity("folder", path, {
        createdAt: created.createdAt.toISOString(),
        id: created.id,
        ownerId: created.ownerId,
      });
    } catch (error) {
      const lostRace =
        error instanceof StorageServiceError && error.code === "FOLDER_EXISTS";
      await this.db
        .delete(folders)
        .where(eq(folders.id, created.id))
        .catch(console.error);
      if (!lostRace && createdDir) {
        await deletePath(diskPath, true).catch(console.error);
      }
      throw error;
    }
    const document = buildFolderDocument(created);
    if (document) {
      void indexStorageDocuments(this.meili, [document]).catch(console.error);
    }
    return created;
  }

  async getFolder(principal: StoragePrincipal, id: string): Promise<Folder> {
    const folder = await this.findFolder(id);
    deny(principal, folder.path, "storage:read", folder.ownerId, "read");
    return folder;
  }

  private async ancestorsOf(
    folder: Folder,
  ): Promise<{ id: string; path: string; name: string }[]> {
    const segments = folder.path.split("/").filter(Boolean);
    const ancestorPaths = segments
      .slice(0, -1)
      .map((_segment, index) => `/${segments.slice(0, index + 1).join("/")}`);
    if (ancestorPaths.length === 0) return [];
    const rows = await this.db
      .select({ id: folders.id, path: folders.path, name: folders.name })
      .from(folders)
      .where(inArray(folders.path, ancestorPaths));
    const byPath = new Map(rows.map((row) => [row.path, row]));
    return ancestorPaths
      .map((path) => byPath.get(path))
      .filter((row): row is NonNullable<typeof row> => row !== undefined);
  }

  /**
   * A folder's direct children.
   *
   * `?include=folders` answers with the subfolders only and no file page — the
   * tree and the move picker never need files, and a folder of ten thousand
   * photos should not cost a file query to expand.
   *
   * The response carries a weak ETag over what the listing depends on: the
   * folder's own row, the count and newest timestamps of its direct children,
   * and the page asked for. A client polling with `If-None-Match` gets a 304
   * with no body from two indexed aggregates, which is what makes polling an
   * unchanged folder every fifteen seconds affordable on the Pi.
   */
  async folderContents(
    principal: StoragePrincipal,
    id: string,
    query: URLSearchParams,
    ifNoneMatch?: string | null,
  ): Promise<FolderContentsResult> {
    const folder = await this.findFolder(id);
    deny(principal, folder.path, "storage:read", folder.ownerId, "read");
    const foldersOnly = query.get("include") === "folders";
    const { page, limit, offset } = pagination(query, 100);
    const [fileStats, folderStats] = await Promise.all([
      this.db
        .select({
          count: count(),
          newestCreated: sql<string | null>`max(${files.createdAt})`,
          newestUpdated: sql<string | null>`max(${files.updatedAt})`,
        })
        .from(files)
        .where(eq(files.folderId, id)),
      this.db
        .select({
          count: count(),
          newestCreated: sql<string | null>`max(${folders.createdAt})`,
          newestUpdated: sql<string | null>`max(${folders.updatedAt})`,
        })
        .from(folders)
        .where(eq(folders.parentId, id)),
    ]);
    const total = fileStats[0]?.count ?? 0;
    const etag = weakEtag([
      folder.id,
      folder.name,
      folder.path,
      folder.updatedAt.toISOString(),
      foldersOnly ? "folders" : `${page}:${limit}`,
      total,
      fileStats[0]?.newestCreated,
      fileStats[0]?.newestUpdated,
      folderStats[0]?.count,
      folderStats[0]?.newestCreated,
      folderStats[0]?.newestUpdated,
    ]);
    if (ifNoneMatch && etagMatches(ifNoneMatch, etag)) {
      return { notModified: true, etag };
    }

    const [ancestors, subfolders, fileList] = await Promise.all([
      this.ancestorsOf(folder),
      this.db
        .select({
          id: folders.id,
          name: folders.name,
          path: folders.path,
          parentId: folders.parentId,
          createdAt: folders.createdAt,
        })
        .from(folders)
        .where(eq(folders.parentId, id))
        .orderBy(folders.name),
      foldersOnly
        ? Promise.resolve([])
        : this.db
            .select({
              id: files.id,
              filename: files.filename,
              path: files.path,
              mimeType: files.mimeType,
              sizeBytes: files.sizeBytes,
              tier: files.tier,
              ownerId: files.ownerId,
              createdAt: files.createdAt,
              updatedAt: files.updatedAt,
            })
            .from(files)
            .where(eq(files.folderId, id))
            .orderBy(desc(files.createdAt))
            .limit(limit)
            .offset(offset),
    ]);
    const childCounts = await this.childCountsOf(
      subfolders.map((subfolder) => subfolder.id),
    );
    return {
      notModified: false,
      etag,
      data: {
        folder: {
          id: folder.id,
          path: folder.path,
          name: folder.name,
          parentId: folder.parentId,
        },
        ancestors,
        subfolders: subfolders.map((subfolder) => ({
          ...subfolder,
          childCount: childCounts.get(subfolder.id) ?? { files: 0, folders: 0 },
        })),
        files: fileList.map((file) => ({
          ...file,
          thumbnail:
            this.#thumbnails !== null && thumbnailKindFor(file) !== null,
        })),
      },
      pagination: foldersOnly
        ? { page: 1, limit: 0, total, totalPages: 0 }
        : { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /**
   * Direct-child counts for a set of folders, one grouped query per table.
   * What a tile shows as "12 items"; not recursive on purpose, since a
   * recursive count is a subtree walk per folder on every listing.
   */
  private async childCountsOf(
    folderIds: string[],
  ): Promise<Map<string, { files: number; folders: number }>> {
    const counts = new Map<string, { files: number; folders: number }>();
    if (folderIds.length === 0) return counts;
    const [fileRows, folderRows] = await Promise.all([
      this.db
        .select({ folderId: files.folderId, count: count() })
        .from(files)
        .where(inArray(files.folderId, folderIds))
        .groupBy(files.folderId),
      this.db
        .select({ parentId: folders.parentId, count: count() })
        .from(folders)
        .where(inArray(folders.parentId, folderIds))
        .groupBy(folders.parentId),
    ]);
    for (const row of fileRows) {
      counts.set(row.folderId, { files: row.count, folders: 0 });
    }
    for (const row of folderRows) {
      if (!row.parentId) continue;
      const existing = counts.get(row.parentId) ?? { files: 0, folders: 0 };
      counts.set(row.parentId, { ...existing, folders: row.count });
    }
    return counts;
  }

  /**
   * The files most recently added or changed across the caller's own root and
   * the family root, newest first, with the folder each sits in. A project
   * principal sees only its project root.
   */
  async recentFiles(principal: StoragePrincipal, limit = 100) {
    const scopes = principal.project
      ? [buildProjectRootPath(principal.project.slug)]
      : [buildUserRootPath(principal.user.id), SHARED_ROOT_PATH];
    const inScope = or(
      ...scopes.map((root) => like(files.path, `${escapeLike(root)}/%`)),
    );
    const rows = await this.db
      .select({
        id: files.id,
        filename: files.filename,
        path: files.path,
        mimeType: files.mimeType,
        sizeBytes: files.sizeBytes,
        tier: files.tier,
        ownerId: files.ownerId,
        createdAt: files.createdAt,
        updatedAt: files.updatedAt,
        folderId: files.folderId,
        folderName: folders.name,
      })
      .from(files)
      .innerJoin(folders, eq(folders.id, files.folderId))
      .where(inScope)
      .orderBy(desc(sql`greatest(${files.createdAt}, ${files.updatedAt})`))
      .limit(Math.min(Math.max(limit, 1), 500));
    return rows.map(({ folderId, folderName, ...file }) => ({
      ...file,
      folder: { id: folderId, name: folderName },
      thumbnail: this.#thumbnails !== null && thumbnailKindFor(file) !== null,
    }));
  }

  /**
   * Who a file can have been added by: every active account, id and username
   * only. The family is a handful of rows, so the client caches it for good.
   */
  async people(): Promise<{ id: string; username: string }[]> {
    return this.db
      .select({ id: users.id, username: users.username })
      .from(users)
      .where(eq(users.status, "active"))
      .orderBy(users.username);
  }

  /** Bytes the caller owns, split by the root they live under. */
  async usage(principal: StoragePrincipal) {
    const ownerId = principal.user.id;
    const [personal, family, total] = await Promise.all([
      this.#bytesOwnedUnder(ownerId, buildUserRootPath(ownerId)),
      this.#bytesOwnedUnder(ownerId, SHARED_ROOT_PATH),
      this.db
        .select({ bytes: sql<string | null>`sum(${files.sizeBytes})` })
        .from(files)
        .where(eq(files.ownerId, ownerId)),
    ]);
    return {
      personalBytes: personal,
      familyBytes: family,
      totalBytes: Number(total[0]?.bytes ?? 0),
    };
  }

  async #bytesOwnedUnder(ownerId: string, root: string): Promise<number> {
    const [row] = await this.db
      .select({ bytes: sql<string | null>`sum(${files.sizeBytes})` })
      .from(files)
      .where(
        and(
          eq(files.ownerId, ownerId),
          like(files.path, `${escapeLike(root)}/%`),
        ),
      );
    return Number(row?.bytes ?? 0);
  }

  async updateFolder(
    principal: StoragePrincipal,
    id: string,
    bodyValue: unknown,
    naming: NamingPolicy = "normalize",
  ) {
    const body = safeJsonBody(bodyValue);
    const requestedName = typeof body.name === "string" ? body.name : undefined;
    const requestedParentId =
      typeof body.parentId === "string" ? body.parentId : undefined;
    if (!requestedName && !requestedParentId) {
      throw new StorageServiceError(
        400,
        "NOTHING_TO_UPDATE",
        "Provide name or parentId",
      );
    }
    const folder = await this.getFolder(principal, id);
    if (
      folder.path === buildUserRootPath(principal.user.id) ||
      folder.path === SHARED_ROOT_PATH ||
      (principal.project &&
        folder.path === buildProjectRootPath(principal.project.slug))
    ) {
      throw new StorageServiceError(
        403,
        "CANNOT_MODIFY_ROOT",
        "Cannot rename or move root folders",
      );
    }
    deny(principal, folder.path, "storage:write", folder.ownerId, "modify");
    let name: string;
    try {
      name = requestedName
        ? applyFolderNaming(requestedName, naming)
        : folder.name;
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_NAME", error.message);
      }
      throw error;
    }
    let targetParentId = folder.parentId;
    let targetParentPath = parentPath(folder.path);
    if (requestedParentId) {
      const target = await this.findFolder(requestedParentId);
      deny(principal, target.path, "storage:write", target.ownerId, "modify");
      if (
        target.path === folder.path ||
        target.path.startsWith(`${folder.path}/`)
      ) {
        throw new StorageServiceError(
          400,
          "CIRCULAR_MOVE",
          "Cannot move a folder into itself or its descendant",
        );
      }
      targetParentId = target.id;
      targetParentPath = target.path;
    }
    const newPath = joinPath(targetParentPath, name);
    if (newPath === folder.path) {
      return folder;
    }
    if (
      await this.db.query.folders.findFirst({
        where: eq(folders.path, newPath),
      })
    ) {
      throw new StorageServiceError(
        409,
        "FOLDER_EXISTS",
        "A folder already exists at the target path",
      );
    }
    const oldDiskPath = this.#namespace.resolveFolderPath(folder.path);
    const newDiskPath = this.#namespace.resolveFolderPath(newPath);
    await ensureDir(dirname(newDiskPath));
    await rename(oldDiskPath, newDiskPath);
    try {
      await this.db.transaction(async (tx) => {
        await tx
          .update(folders)
          .set({
            path: newPath,
            name,
            parentId: targetParentId,
            updatedAt: new Date(),
          })
          .where(eq(folders.id, id));
        // Rewrite only the leading prefix: REPLACE would corrupt descendants
        // whose paths repeat the old segment deeper down.
        //
        // The offsets are cast to int deliberately. A bare parameter arrives
        // untyped, and Postgres then resolves SUBSTRING(text FROM <unknown>)
        // to the *regex* overload rather than the positional one — it searches
        // the path for the literal digits instead of cutting at that index,
        // yields NULL when they do not appear, and the NOT NULL constraint on
        // path rejects the row. Moving any folder with descendants failed this
        // way.
        const suffixFrom = folder.path.length + 1;
        await tx
          .update(folders)
          .set({
            path: sql`${newPath} || SUBSTRING(${folders.path} FROM ${suffixFrom}::int)`,
            updatedAt: new Date(),
          })
          .where(like(folders.path, descendantPattern(folder.path)));
        if (this.#namespace.usesSingleRequestTree) {
          await tx
            .update(files)
            .set({
              path: sql`${newPath} || SUBSTRING(${files.path} FROM ${suffixFrom}::int)`,
              diskPath: sql`${newDiskPath} || SUBSTRING(${files.path} FROM ${suffixFrom}::int)`,
              updatedAt: new Date(),
            })
            .where(like(files.path, descendantPattern(folder.path)));
        } else {
          const diskSuffixFrom = oldDiskPath.length + 1;
          await tx
            .update(files)
            .set({
              path: sql`${newPath} || SUBSTRING(${files.path} FROM ${suffixFrom}::int)`,
              diskPath: sql`CASE WHEN ${files.tier} = 'ssd' THEN ${newDiskPath} || SUBSTRING(${files.diskPath} FROM ${diskSuffixFrom}::int) ELSE ${files.diskPath} END`,
              updatedAt: new Date(),
            })
            .where(like(files.path, descendantPattern(folder.path)));
        }
      });
    } catch (error) {
      await rename(newDiskPath, oldDiskPath).catch(console.error);
      throw error;
    }
    void this.reindexPath(newPath);
    return { ...folder, path: newPath, name, parentId: targetParentId };
  }

  async deleteFolder(
    principal: StoragePrincipal,
    id: string,
    recursive = false,
  ): Promise<{ deletedFolders: number; deletedFiles: number }> {
    const folder = await this.findFolder(id);
    if (
      folder.path === buildUserRootPath(principal.user.id) ||
      folder.path === SHARED_ROOT_PATH ||
      (principal.project &&
        folder.path === buildProjectRootPath(principal.project.slug))
    ) {
      throw new StorageServiceError(
        403,
        "CANNOT_DELETE_ROOT",
        "Cannot delete root folders",
      );
    }
    deny(principal, folder.path, "storage:delete", folder.ownerId, "modify");

    if (!recursive) {
      const [childFolders, childFiles] = await Promise.all([
        this.db
          .select({ count: count() })
          .from(folders)
          .where(eq(folders.parentId, id)),
        this.db
          .select({ count: count() })
          .from(files)
          .where(eq(files.folderId, id)),
      ]);
      if (
        (childFolders[0]?.count ?? 0) > 0 ||
        (childFiles[0]?.count ?? 0) > 0
      ) {
        throw new StorageServiceError(
          409,
          "FOLDER_NOT_EMPTY",
          "Folder is not empty. Delete all contents first.",
        );
      }
      await this.assertNotBeingWritten(folder.path, FOLDER_CHECK_TIMEOUT_MS);
      await deletePath(this.#namespace.resolveFolderPath(folder.path), true);
      await this.db.delete(folders).where(eq(folders.id, id));
      void removeStorageDocuments(this.meili, [id]).catch(console.error);
      return { deletedFolders: 1, deletedFiles: 0 };
    }

    const pattern = descendantPattern(folder.path);
    const [descendantFolders, descendantFiles] = await Promise.all([
      this.db
        .select({
          id: folders.id,
          path: folders.path,
          ownerId: folders.ownerId,
        })
        .from(folders)
        .where(like(folders.path, pattern)),
      this.db
        .select({
          id: files.id,
          path: files.path,
          ownerId: files.ownerId,
          diskPath: files.diskPath,
          tier: files.tier,
        })
        .from(files)
        .where(like(files.path, pattern)),
    ]);
    // A descendant can be owned by someone else (shared subtrees), so the
    // permission check on the parent alone is not enough to authorise the
    // whole subtree.
    for (const child of descendantFolders) {
      deny(principal, child.path, "storage:delete", child.ownerId, "modify");
    }
    for (const file of descendantFiles) {
      deny(principal, file.path, "storage:delete", file.ownerId, "modify");
    }

    await this.assertNotBeingWritten(folder.path, FOLDER_CHECK_TIMEOUT_MS);

    const folderIds = [id, ...descendantFolders.map((child) => child.id)];
    // Commit the database first and treat it as the point of no return.
    // Removing bytes first would let a failed transaction leave rows pointing
    // at files that no longer exist; this way the worst case is the reverse,
    // which the tiering sweep and a retry can both recover from.
    //
    // Deleting by the same path prefix that selected the rows also keeps the
    // statement a fixed size and catches anything written between the select
    // and the commit. An `inArray` over every id would bind one parameter per
    // row and blow past Postgres' 65535 parameter ceiling on a folder holding
    // a few thousand files.
    const removedFiles = await this.db.transaction(async (tx) => {
      const removed = await tx
        .delete(files)
        .where(like(files.path, pattern))
        .returning({
          diskPath: files.diskPath,
          id: files.id,
          tier: files.tier,
        });
      await tx.delete(folders).where(like(folders.path, pattern));
      await tx.delete(folders).where(eq(folders.id, id));
      return removed;
    });

    // SSD files live inside the directory removed below. HDD files are keyed
    // by id outside the tree, so only those need unlinking one by one — which
    // matters when the subtree is a photo library rather than a few files.
    if (!this.#namespace.usesSingleRequestTree) {
      for (const file of removedFiles) {
        if (file.tier === "hdd")
          await deletePath(file.diskPath).catch(console.error);
      }
    }
    await deletePath(
      this.#namespace.resolveFolderPath(folder.path),
      true,
    ).catch(console.error);

    void removeStorageDocuments(this.meili, [
      ...folderIds,
      ...removedFiles.map((file) => file.id),
    ]).catch(console.error);
    return {
      deletedFolders: folderIds.length,
      deletedFiles: removedFiles.length,
    };
  }

  async listFiles(
    principal: StoragePrincipal,
    folderId: string | null,
    query: URLSearchParams,
  ) {
    if (!folderId) {
      throw new StorageServiceError(
        400,
        "MISSING_FOLDER_ID",
        "folderId query parameter is required",
      );
    }
    await this.getFolder(principal, folderId);
    const { page, limit, offset } = pagination(query, 100);
    const [items, countResult] = await Promise.all([
      this.db
        .select({
          id: files.id,
          filename: files.filename,
          path: files.path,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          tier: files.tier,
          createdAt: files.createdAt,
          updatedAt: files.updatedAt,
        })
        .from(files)
        .where(eq(files.folderId, folderId))
        .orderBy(desc(files.createdAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: count() })
        .from(files)
        .where(eq(files.folderId, folderId)),
    ]);
    const total = countResult[0]?.count ?? 0;
    return {
      data: items.map((file) => ({
        ...file,
        thumbnail: this.#thumbnails !== null && thumbnailKindFor(file) !== null,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    };
  }

  async getFile(
    principal: StoragePrincipal,
    id: string,
    scope: "storage:read" | "storage:write" | "storage:delete" = "storage:read",
    mode: "read" | "modify" = "read",
  ): Promise<StorageFile> {
    const file = await this.db.query.files.findFirst({
      where: eq(files.id, id),
    });
    if (!file) {
      throw new StorageServiceError(404, "FILE_NOT_FOUND", "File not found");
    }
    deny(principal, file.path, scope, file.ownerId, mode);
    return file;
  }

  async download(
    principal: StoragePrincipal,
    id: string,
    request: Request,
  ): Promise<Response> {
    const file = await this.getFile(principal, id);
    this.recordAccess(file);
    await this.assertNamespaceIdentity(file);
    return this.fileResponse(file, request);
  }

  /** Same authorization and identity checks as `download`; answers a WebP. */
  async thumbnail(
    principal: StoragePrincipal,
    id: string,
    width: ThumbnailWidth,
  ): Promise<Response> {
    const file = await this.getFile(principal, id);
    await this.assertNamespaceIdentity(file);
    return this.thumbnailResponse(file, width, "private");
  }

  /** Renders (or reads back) a thumbnail for a file row, for the warm queue and the backfill. */
  async warmThumbnail(
    file: StorageFile,
    width: ThumbnailWidth = 256,
  ): Promise<"generated" | "cached" | "unsupported" | "failed"> {
    const kind = thumbnailKindFor(file);
    if (!this.#thumbnails || !kind) return "unsupported";
    const source = {
      diskPath: this.#namespace.resolveFilePath(file),
      id: file.id,
      kind,
      mtimeMs: file.updatedAt.getTime(),
      sizeBytes: file.sizeBytes,
    };
    if (await this.#thumbnails.exists(source, width)) return "cached";
    const path = await this.#thumbnails.get(source, width);
    return path ? "generated" : "failed";
  }

  /** Whether a 256 px thumbnail is already on disk for this row. */
  async hasThumbnail(file: StorageFile): Promise<boolean> {
    const kind = thumbnailKindFor(file);
    if (!this.#thumbnails || !kind) return true;
    return this.#thumbnails.exists(
      {
        diskPath: this.#namespace.resolveFilePath(file),
        id: file.id,
        kind,
        mtimeMs: file.updatedAt.getTime(),
        sizeBytes: file.sizeBytes,
      },
      256,
    );
  }

  get thumbnails(): ThumbnailService | null {
    return this.#thumbnails;
  }

  private async thumbnailResponse(
    file: StorageFile,
    width: ThumbnailWidth,
    visibility: "private" | "public",
  ): Promise<Response> {
    const kind = thumbnailKindFor(file);
    if (!this.#thumbnails || !kind) {
      throw new StorageServiceError(
        404,
        "THUMBNAIL_UNAVAILABLE",
        "No thumbnail for this file",
      );
    }
    let path: string | null;
    try {
      path = await this.#thumbnails.get(
        {
          diskPath: this.#namespace.resolveFilePath(file),
          id: file.id,
          kind,
          mtimeMs: file.updatedAt.getTime(),
          sizeBytes: file.sizeBytes,
        },
        width,
      );
    } catch (error) {
      if (error instanceof ThumbnailBusyError) {
        throw new StorageServiceError(
          503,
          "THUMBNAIL_BUSY",
          "Thumbnails are being generated; try again shortly",
        );
      }
      throw error;
    }
    if (!path) {
      throw new StorageServiceError(
        404,
        "THUMBNAIL_UNAVAILABLE",
        "No thumbnail for this file",
      );
    }
    // The URL carries the file's version, so the cached bytes never go stale
    // under a browser: a modified file is a different URL.
    return new Response(Bun.file(path), {
      headers: {
        "Cache-Control": `${visibility}, max-age=31536000, immutable`,
        "Content-Type": "image/webp",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  async updateFile(
    principal: StoragePrincipal,
    id: string,
    bodyValue: unknown,
    naming: NamingPolicy = "normalize",
  ) {
    const parsed = updateFileInputSchema.safeParse(bodyValue);
    if (!parsed.success) {
      throw new StorageServiceError(
        400,
        "NOTHING_TO_UPDATE",
        "Provide filename or folderId",
      );
    }
    const file = await this.getFile(principal, id, "storage:write", "modify");
    let filename = file.filename;
    try {
      if (parsed.data.filename) {
        filename = applyFileNaming(parsed.data.filename, naming);
      }
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_NAME", error.message);
      }
      throw error;
    }
    let folderId = file.folderId;
    let folderPath = parentPath(file.path);
    if (parsed.data.folderId) {
      const target = await this.getFolder(principal, parsed.data.folderId);
      deny(principal, target.path, "storage:write", target.ownerId, "modify");
      folderId = target.id;
      folderPath = target.path;
    }
    const path = joinPath(folderPath, filename);
    if (path === file.path) {
      return { id, filename, path, folderId };
    }
    if (await this.db.query.files.findFirst({ where: eq(files.path, path) })) {
      throw new StorageServiceError(
        409,
        "FILE_EXISTS",
        "A file already exists at the target path",
      );
    }
    const oldDiskPath = this.#namespace.resolveFilePath(file);
    let diskPath = file.diskPath;
    if (file.tier === "ssd" || this.#namespace.usesSingleRequestTree) {
      diskPath = this.#namespace.resolveNewFilePath(path, file.tier, file.id);
      await ensureDir(dirname(diskPath));
      await rename(oldDiskPath, diskPath);
    }
    try {
      await this.db
        .update(files)
        .set({ filename, path, folderId, diskPath, updatedAt: new Date() })
        .where(eq(files.id, id));
    } catch (error) {
      if (diskPath !== file.diskPath) {
        await rename(diskPath, oldDiskPath).catch(console.error);
      }
      throw error;
    }
    void indexStorageDocuments(this.meili, [
      buildFileDocument({
        ...file,
        filename,
        path,
        folderId,
        updatedAt: new Date(),
      }),
    ]).catch(console.error);
    return { id, filename, path, folderId };
  }

  async deleteFile(principal: StoragePrincipal, id: string): Promise<void> {
    const file = await this.getFile(principal, id, "storage:delete", "modify");
    await this.assertNotBeingWritten(file.path);
    await deletePath(this.#namespace.resolveFilePath(file));
    await this.db.delete(files).where(eq(files.id, id));
    void removeStorageDocuments(this.meili, [id]).catch(console.error);
  }

  // ---------------------------------------------------------------------------
  // Sharing

  async createFileShare(
    principal: StoragePrincipal,
    id: string,
    bodyValue: unknown,
  ): Promise<{ token: string; share: ShareView }> {
    const input = parseShareInput(bodyValue);
    const file = await this.getFile(principal, id, "storage:read", "modify");
    return this.#insertShare(principal, "file", file.id, file.filename, input);
  }

  async createFolderShare(
    principal: StoragePrincipal,
    id: string,
    bodyValue: unknown,
  ): Promise<{ token: string; share: ShareView }> {
    const input = parseShareInput(bodyValue);
    const folder = await this.findFolder(id);
    deny(principal, folder.path, "storage:read", folder.ownerId, "modify");
    if (folder.parentId === null) {
      throw new StorageServiceError(
        400,
        "CANNOT_SHARE_ROOT",
        "A root folder cannot be shared; share a folder inside it",
      );
    }
    return this.#insertShare(
      principal,
      "folder",
      folder.id,
      folder.name,
      input,
    );
  }

  async #insertShare(
    principal: StoragePrincipal,
    kind: "file" | "folder",
    targetId: string,
    label: string,
    input: CreateShareLinkInput,
  ): Promise<{ token: string; share: ShareView }> {
    const { token, tokenHash } = generateShareSecret();
    const [row] = await this.db
      .insert(storageShares)
      .values({
        allowDownload: input.allowDownload ?? true,
        expiresAt: shareExpiresAt(input.expiresIn),
        kind,
        label,
        ownerId: principal.user.id,
        passwordHash: input.password
          ? await hashPassword(input.password)
          : null,
        targetId,
        tokenHash,
      })
      .returning();
    if (!row) throw new Error("Failed to record the share");
    return { share: await this.#shareView(row), token };
  }

  /**
   * The caller's own links, or everyone's for a superuser asking with
   * `owner=all`. Names are re-resolved so a renamed target reads right and a
   * deleted one is flagged rather than shown as live.
   */
  async listShares(
    principal: StoragePrincipal,
    query: URLSearchParams,
  ): Promise<ShareView[]> {
    const all = query.get("owner") === "all";
    if (all && principal.user.role !== "superuser") {
      throw new StorageServiceError(
        403,
        "FORBIDDEN",
        "Only a superuser can list everyone's links",
      );
    }
    const rows = await this.db
      .select()
      .from(storageShares)
      .where(all ? undefined : eq(storageShares.ownerId, principal.user.id))
      .orderBy(desc(storageShares.createdAt));
    return this.#shareViews(rows);
  }

  async updateShare(
    principal: StoragePrincipal,
    id: string,
    bodyValue: unknown,
  ): Promise<{ share: ShareView; token?: string }> {
    const parsed = updateShareInputSchema.safeParse(bodyValue);
    if (!parsed.success) {
      throw new StorageServiceError(
        400,
        "INVALID_SHARE_UPDATE",
        parsed.error.issues[0]?.message ?? "Invalid share update",
      );
    }
    const share = await this.#ownedShare(principal, id);
    const patch: Partial<typeof storageShares.$inferInsert> = {};
    if (parsed.data.expiresIn !== undefined) {
      patch.expiresAt = shareExpiresAt(parsed.data.expiresIn);
    }
    if (parsed.data.password !== undefined) {
      patch.passwordHash = parsed.data.password
        ? await hashPassword(parsed.data.password)
        : null;
    }
    if (parsed.data.allowDownload !== undefined) {
      patch.allowDownload = parsed.data.allowDownload;
    }
    if (parsed.data.revoke === true && !share.revokedAt) {
      patch.revokedAt = new Date();
    }
    let token: string | undefined;
    if (parsed.data.rotate === true) {
      const secret = generateShareSecret();
      patch.tokenHash = secret.tokenHash;
      token = secret.token;
    }
    const [updated] = await this.db
      .update(storageShares)
      .set(patch)
      .where(eq(storageShares.id, share.id))
      .returning();
    return { share: await this.#shareView(updated ?? share), token };
  }

  async deleteShare(principal: StoragePrincipal, id: string): Promise<void> {
    const share = await this.#ownedShare(principal, id);
    await this.db.delete(storageShares).where(eq(storageShares.id, share.id));
  }

  async #ownedShare(
    principal: StoragePrincipal,
    id: string,
  ): Promise<StorageShare> {
    const share = await this.db.query.storageShares.findFirst({
      where: eq(storageShares.id, id),
    });
    if (
      !share ||
      (share.ownerId !== principal.user.id &&
        principal.user.role !== "superuser")
    ) {
      throw new StorageServiceError(404, "SHARE_NOT_FOUND", "Share not found");
    }
    return share;
  }

  async #shareView(row: StorageShare): Promise<ShareView> {
    const [view] = await this.#shareViews([row]);
    if (!view) throw new Error("Share view missing");
    return view;
  }

  async #shareViews(rows: StorageShare[]): Promise<ShareView[]> {
    const fileIds = rows
      .filter((r) => r.kind === "file")
      .map((r) => r.targetId);
    const folderIds = rows
      .filter((r) => r.kind === "folder")
      .map((r) => r.targetId);
    const ownerIds = [...new Set(rows.map((r) => r.ownerId))];
    const [fileRows, folderRows, owners] = await Promise.all([
      fileIds.length > 0
        ? this.db
            .select({ id: files.id, name: files.filename })
            .from(files)
            .where(inArray(files.id, fileIds))
        : Promise.resolve([]),
      folderIds.length > 0
        ? this.db
            .select({ id: folders.id, name: folders.name })
            .from(folders)
            .where(inArray(folders.id, folderIds))
        : Promise.resolve([]),
      ownerIds.length > 0
        ? this.db
            .select({ id: users.id, username: users.username })
            .from(users)
            .where(inArray(users.id, ownerIds))
        : Promise.resolve([]),
    ]);
    const names = new Map(
      [...fileRows, ...folderRows].map((r) => [r.id, r.name]),
    );
    const usernames = new Map(owners.map((o) => [o.id, o.username]));
    return rows.map((row) => {
      const name = names.get(row.targetId);
      return {
        accessCount: row.accessCount,
        allowDownload: row.allowDownload,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        hasPassword: row.passwordHash !== null,
        id: row.id,
        kind: row.kind,
        lastAccessedAt: row.lastAccessedAt,
        name: name ?? row.label,
        ownerId: row.ownerId,
        ownerUsername: usernames.get(row.ownerId),
        revokedAt: row.revokedAt,
        status: shareStatus(row),
        targetId: row.targetId,
        targetMissing: name === undefined,
      };
    });
  }

  /**
   * Resolves a token to what it opens. A token with two dots is a legacy
   * HMAC link and yields a synthetic, download-allowed, never-revocable
   * share; anything else is looked up by hash. Every failure is the same
   * 403 so the page cannot tell "revoked" from "never existed".
   */
  async #resolveShare(token: string): Promise<ResolvedShare> {
    if (isLegacyShareToken(token)) {
      const payload = verifyShareToken(token, this.config.shareLinkSecret);
      if (!payload) throw invalidShare();
      const file = await this.db.query.files.findFirst({
        where: eq(files.id, payload.fileId),
      });
      if (!file) throw invalidShare();
      const owner = await this.db.query.users.findFirst({
        columns: { username: true },
        where: eq(users.id, file.ownerId),
      });
      return {
        file,
        folder: null,
        legacy: true,
        share: {
          accessCount: 0,
          allowDownload: true,
          createdAt: file.createdAt,
          expiresAt:
            payload.expiresAt === 0 ? null : new Date(payload.expiresAt),
          id: `legacy:${file.id}`,
          kind: "file",
          label: file.filename,
          lastAccessedAt: null,
          ownerId: file.ownerId,
          passwordHash: null,
          revokedAt: null,
          targetId: file.id,
          tokenHash: hashShareToken(token),
        },
        sharerUsername: owner?.username ?? "Someone",
      };
    }
    const share = await this.db.query.storageShares.findFirst({
      where: eq(storageShares.tokenHash, hashShareToken(token)),
    });
    if (!share || shareStatus(share) !== "active") throw invalidShare();
    const owner = await this.db.query.users.findFirst({
      columns: { username: true },
      where: eq(users.id, share.ownerId),
    });
    if (share.kind === "file") {
      const file = await this.db.query.files.findFirst({
        where: eq(files.id, share.targetId),
      });
      if (!file) throw invalidShare();
      return {
        file,
        folder: null,
        legacy: false,
        share,
        sharerUsername: owner?.username ?? "Someone",
      };
    }
    const folder = await this.db.query.folders.findFirst({
      where: eq(folders.id, share.targetId),
    });
    if (!folder) throw invalidShare();
    return {
      file: null,
      folder,
      legacy: false,
      share,
      sharerUsername: owner?.username ?? "Someone",
    };
  }

  #shareUnlocked(resolved: ResolvedShare, request: Request): boolean {
    if (!resolved.share.passwordHash) return true;
    return verifyShareCookie(
      readCookie(
        request.headers.get("cookie"),
        shareCookieName(resolved.share.id),
      ),
      resolved.share.id,
      resolved.share.tokenHash,
      this.config.shareLinkSecret,
    );
  }

  /** Same resolution as `#resolveShare`, refusing a locked password share. */
  async #openShare(token: string, request: Request): Promise<ResolvedShare> {
    const resolved = await this.#resolveShare(token);
    if (!this.#shareUnlocked(resolved, request)) {
      throw new StorageServiceError(
        403,
        "SHARE_LOCKED",
        "This link needs its password first",
      );
    }
    return resolved;
  }

  /**
   * What the share page shows before anything else. A locked share reveals
   * only the sharer and the item's name; an open one also says what it is.
   * Opens are counted here — one per page view, never per byte range.
   */
  async sharedMeta(token: string, request: Request): Promise<SharedMeta> {
    const resolved = await this.#resolveShare(token);
    const unlocked = this.#shareUnlocked(resolved, request);
    const base: SharedMeta = {
      allowDownload: resolved.share.allowDownload,
      expiresAt: resolved.share.expiresAt?.toISOString() ?? null,
      kind: resolved.share.kind,
      name: resolved.file?.filename ?? resolved.folder?.name ?? "",
      requiresPassword: resolved.share.passwordHash !== null,
      sharer: { username: resolved.sharerUsername },
      unlocked,
    };
    if (!unlocked) return base;
    if (!resolved.legacy) {
      void this.db
        .update(storageShares)
        .set({
          accessCount: sql`${storageShares.accessCount} + 1`,
          lastAccessedAt: new Date(),
        })
        .where(eq(storageShares.id, resolved.share.id))
        .catch(console.error);
    }
    if (resolved.file) {
      return {
        ...base,
        fileId: resolved.file.id,
        mimeType: resolved.file.mimeType,
        sizeBytes: resolved.file.sizeBytes,
        thumbnail:
          this.#thumbnails !== null && thumbnailKindFor(resolved.file) !== null,
        updatedAt: resolved.file.updatedAt.toISOString(),
      };
    }
    if (resolved.folder) {
      const [stats] = await this.db
        .select({
          bytes: sql<string | null>`sum(${files.sizeBytes})`,
          count: count(),
        })
        .from(files)
        .where(like(files.path, descendantPattern(resolved.folder.path)));
      return {
        ...base,
        folderId: resolved.folder.id,
        itemCount: stats?.count ?? 0,
        totalBytes: Number(stats?.bytes ?? 0),
      };
    }
    return base;
  }

  /**
   * Checks a password and answers the cookie that stands in for it. The
   * route rate-limits this per IP; a wrong password is the same 403 every
   * time so nothing leaks about how close a guess was.
   */
  async unlockShare(
    token: string,
    bodyValue: unknown,
  ): Promise<{
    cookie: { name: string; value: string; maxAgeSeconds: number };
  }> {
    const parsed = unlockShareInputSchema.safeParse(bodyValue);
    if (!parsed.success) {
      throw new StorageServiceError(
        400,
        "MISSING_PASSWORD",
        "Password is required",
      );
    }
    const resolved = await this.#resolveShare(token);
    if (!resolved.share.passwordHash) {
      throw new StorageServiceError(
        400,
        "SHARE_NOT_LOCKED",
        "This link has no password",
      );
    }
    const ok = await verifyPassword({
      hash: resolved.share.passwordHash,
      password: parsed.data.password,
    });
    if (!ok) {
      throw new StorageServiceError(
        403,
        "SHARE_PASSWORD_WRONG",
        "That password is not right",
      );
    }
    return {
      cookie: {
        maxAgeSeconds: unlockCookieMaxAgeSeconds(resolved.share.expiresAt),
        name: shareCookieName(resolved.share.id),
        value: shareCookieValue(
          resolved.share.id,
          resolved.share.tokenHash,
          this.config.shareLinkSecret,
        ),
      },
    };
  }

  /** The legacy single-file download; a folder share answers 400. */
  async sharedDownload(token: string, request: Request): Promise<Response> {
    const resolved = await this.#openShare(token, request);
    if (!resolved.file) {
      throw new StorageServiceError(
        400,
        "SHARE_IS_FOLDER",
        "This link shares a folder; list its contents instead",
      );
    }
    return this.#serveSharedFile(resolved, resolved.file, request);
  }

  /** A file inside a shared folder. Ancestry is checked by path prefix. */
  async sharedFileDownload(
    token: string,
    fileId: string,
    request: Request,
  ): Promise<Response> {
    const resolved = await this.#openShare(token, request);
    const file = await this.#fileWithinShare(resolved, fileId);
    return this.#serveSharedFile(resolved, file, request);
  }

  async sharedThumbnail(
    token: string,
    width: ThumbnailWidth,
    request: Request,
    fileId?: string,
  ): Promise<Response> {
    const resolved = await this.#openShare(token, request);
    const file = fileId
      ? await this.#fileWithinShare(resolved, fileId)
      : resolved.file;
    if (!file) {
      throw new StorageServiceError(
        404,
        "THUMBNAIL_UNAVAILABLE",
        "No thumbnail for this share",
      );
    }
    await this.assertNamespaceIdentity(file);
    return this.thumbnailResponse(file, width, "public");
  }

  async #serveSharedFile(
    resolved: ResolvedShare,
    file: StorageFile,
    request: Request,
  ): Promise<Response> {
    this.recordAccess(file);
    await this.assertNamespaceIdentity(file);
    // View-only is a courtesy, not DRM: the bytes are served inline and the
    // `download` switch is ignored, and the page draws no download links.
    return this.fileResponse(file, request, {
      forceInline: !resolved.share.allowDownload,
    });
  }

  async #fileWithinShare(
    resolved: ResolvedShare,
    fileId: string,
  ): Promise<StorageFile> {
    const file = await this.db.query.files.findFirst({
      where: eq(files.id, fileId),
    });
    if (!file) {
      throw new StorageServiceError(404, "FILE_NOT_FOUND", "File not found");
    }
    if (resolved.file && resolved.file.id === file.id) return file;
    if (resolved.folder && file.path.startsWith(`${resolved.folder.path}/`)) {
      return file;
    }
    throw new StorageServiceError(404, "FILE_NOT_FOUND", "File not found");
  }

  /**
   * A folder share's listing. Navigation is confined to the shared subtree:
   * a folder id outside it is "not found", and the crumbs start at the
   * shared folder rather than the owner's root.
   */
  async sharedContents(
    token: string,
    request: Request,
    query: URLSearchParams,
  ) {
    const resolved = await this.#openShare(token, request);
    if (!resolved.folder) {
      throw new StorageServiceError(
        400,
        "SHARE_IS_FILE",
        "This link shares a single file",
      );
    }
    const root = resolved.folder;
    const requested = query.get("folderId");
    let folder = root;
    if (requested && requested !== root.id) {
      const inner = await this.db.query.folders.findFirst({
        where: eq(folders.id, requested),
      });
      if (!inner?.path.startsWith(`${root.path}/`)) {
        throw new StorageServiceError(
          404,
          "FOLDER_NOT_FOUND",
          "Folder not found",
        );
      }
      folder = inner;
    }
    const { page, limit, offset } = pagination(query, 100);
    const [subfolders, fileList, countResult] = await Promise.all([
      this.db
        .select({ id: folders.id, name: folders.name })
        .from(folders)
        .where(eq(folders.parentId, folder.id))
        .orderBy(folders.name),
      this.db
        .select({
          id: files.id,
          filename: files.filename,
          mimeType: files.mimeType,
          sizeBytes: files.sizeBytes,
          updatedAt: files.updatedAt,
        })
        .from(files)
        .where(eq(files.folderId, folder.id))
        .orderBy(desc(files.createdAt))
        .limit(limit)
        .offset(offset),
      this.db
        .select({ count: count() })
        .from(files)
        .where(eq(files.folderId, folder.id)),
    ]);
    const childCounts = await this.childCountsOf(subfolders.map((s) => s.id));
    // Crumbs from the shared root down to the parent of the current folder,
    // by path: every ancestor between the two is in the share by definition.
    const ancestors: { id: string; name: string }[] = [];
    if (folder.id !== root.id) {
      const between = folder.path
        .slice(root.path.length + 1)
        .split("/")
        .slice(0, -1);
      const paths = between.map(
        (_segment, index) =>
          `${root.path}/${between.slice(0, index + 1).join("/")}`,
      );
      const rows =
        paths.length > 0
          ? await this.db
              .select({
                id: folders.id,
                name: folders.name,
                path: folders.path,
              })
              .from(folders)
              .where(inArray(folders.path, paths))
          : [];
      const byPath = new Map(rows.map((row) => [row.path, row]));
      ancestors.push({ id: root.id, name: root.name });
      for (const path of paths) {
        const row = byPath.get(path);
        if (row) ancestors.push({ id: row.id, name: row.name });
      }
    }
    const total = countResult[0]?.count ?? 0;
    return {
      data: {
        ancestors,
        files: fileList.map((file) => ({
          ...file,
          thumbnail:
            this.#thumbnails !== null && thumbnailKindFor(file) !== null,
        })),
        folder: { id: folder.id, name: folder.name },
        subfolders: subfolders.map((subfolder) => ({
          ...subfolder,
          childCount: childCounts.get(subfolder.id) ?? { files: 0, folders: 0 },
        })),
      },
      pagination: { limit, page, total, totalPages: Math.ceil(total / limit) },
    };
  }

  /** "Download all" for a folder share: the same archive path, under the share's own owner key. */
  async sharedArchive(token: string, request: Request): Promise<ArchiveJob> {
    const resolved = await this.#openShare(token, request);
    if (!resolved.share.allowDownload) {
      throw new StorageServiceError(
        403,
        "SHARE_VIEW_ONLY",
        "This link is view-only",
      );
    }
    if (!resolved.folder) {
      throw new StorageServiceError(
        400,
        "SHARE_IS_FILE",
        "This link shares a single file",
      );
    }
    const selected = await this.db
      .select()
      .from(files)
      .where(like(files.path, descendantPattern(resolved.folder.path)));
    return this.#startArchive(
      selected,
      `share:${resolved.share.id}`,
      resolved.folder.path,
    );
  }

  async sharedArchiveStatus(
    token: string,
    request: Request,
    jobId: string,
  ): Promise<ArchiveJob> {
    const resolved = await this.#openShare(token, request);
    return this.#archiveJob(`share:${resolved.share.id}`, jobId);
  }

  async sharedArchiveDownload(
    token: string,
    request: Request,
    jobId: string,
  ): Promise<Response> {
    const resolved = await this.#openShare(token, request);
    return this.#serveArchive(`share:${resolved.share.id}`, jobId);
  }

  async createUpload(
    principal: StoragePrincipal,
    request: Request,
  ): Promise<{ id: string; offset: number }> {
    const length = request.headers.get("Upload-Length");
    if (!length) {
      throw new StorageServiceError(
        400,
        "MISSING_UPLOAD_LENGTH",
        "Upload-Length header is required",
      );
    }
    if (!/^\d+$/.test(length)) {
      throw new StorageServiceError(
        400,
        "INVALID_UPLOAD_LENGTH",
        "Upload-Length must be a non-negative integer",
      );
    }
    const sizeBytes = Number(length);
    if (!Number.isSafeInteger(sizeBytes)) {
      throw new StorageServiceError(
        413,
        "UPLOAD_TOO_LARGE",
        "Upload-Length exceeds the supported size",
      );
    }
    const metadataHeader = request.headers.get("Upload-Metadata");
    if (!metadataHeader) {
      throw new StorageServiceError(
        400,
        "MISSING_METADATA",
        "Upload-Metadata header is required",
      );
    }
    const metadata = parseTusMetadata(metadataHeader);
    const filenameValue = metadata.filename;
    const targetFolder = metadata.targetFolder;
    if (!filenameValue) {
      throw new StorageServiceError(
        400,
        "MISSING_FILENAME",
        "filename is required in Upload-Metadata",
      );
    }
    if (!targetFolder) {
      throw new StorageServiceError(
        400,
        "MISSING_TARGET_FOLDER",
        "targetFolder is required in Upload-Metadata",
      );
    }
    try {
      validatePath(targetFolder);
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_PATH", error.message);
      }
      throw error;
    }
    const folder = await this.db.query.folders.findFirst({
      where: eq(folders.path, targetFolder),
    });
    if (!folder) {
      throw new StorageServiceError(
        404,
        "FOLDER_NOT_FOUND",
        "Target folder does not exist",
      );
    }
    deny(principal, folder.path, "storage:write", folder.ownerId, "modify");
    let filename: string;
    try {
      filename = normalizeFileName(filenameValue);
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_NAME", error.message);
      }
      throw error;
    }
    const targetPath = joinPath(targetFolder, filename);
    if (
      await this.db.query.files.findFirst({
        where: eq(files.path, targetPath),
      })
    ) {
      throw new StorageServiceError(
        409,
        "FILE_EXISTS",
        "A file already exists at this path",
      );
    }
    const id = crypto.randomUUID();
    const tempDiskPath = join(this.config.tempUploadPath, `${id}.part`);
    await Bun.write(tempDiskPath, new Uint8Array());
    await this.db.insert(tusUploads).values({
      id,
      ownerId: principal.user.id,
      filename,
      targetPath,
      sizeBytes,
      mimeType: metadata.filetype || null,
      metadata,
      tempDiskPath,
      expiresAt: new Date(Date.now() + UPLOAD_EXPIRY_MS),
    });
    return { id, offset: 0 };
  }

  async uploadStatus(
    principal: StoragePrincipal,
    id: string,
  ): Promise<{ offset: number; length: number; status: string }> {
    const upload = await this.findUpload(principal, id);
    if (upload.status !== "in_progress") {
      throw new StorageServiceError(
        410,
        "UPLOAD_FINISHED",
        "Upload is no longer in progress",
      );
    }
    if (upload.bytesReceived === upload.sizeBytes) {
      void this.withUploadLock(id, () => this.finalizeUpload(id)).catch(
        console.error,
      );
    }
    return {
      offset: upload.bytesReceived,
      length: upload.sizeBytes,
      status: upload.status,
    };
  }

  async uploadChunk(
    principal: StoragePrincipal,
    id: string,
    request: Request,
  ): Promise<number> {
    if (
      request.headers.get("Content-Type") !== "application/offset+octet-stream"
    ) {
      throw new StorageServiceError(
        415,
        "INVALID_CONTENT_TYPE",
        "Content-Type must be application/offset+octet-stream",
      );
    }
    const offsetText = request.headers.get("Upload-Offset");
    if (offsetText === null) {
      throw new StorageServiceError(
        400,
        "MISSING_OFFSET",
        "Upload-Offset header is required",
      );
    }
    if (!/^\d+$/.test(offsetText)) {
      throw new StorageServiceError(
        400,
        "INVALID_OFFSET",
        "Upload-Offset must be a non-negative integer",
      );
    }
    const clientOffset = Number(offsetText);
    if (!Number.isSafeInteger(clientOffset)) {
      throw new StorageServiceError(
        400,
        "INVALID_OFFSET",
        "Upload-Offset must be a non-negative integer",
      );
    }
    return this.withUploadLock(id, async () => {
      const upload = await this.findUpload(principal, id);
      if (upload.status !== "in_progress") {
        throw new StorageServiceError(
          410,
          "UPLOAD_FINISHED",
          "Upload is no longer in progress",
        );
      }
      if (new Date() > upload.expiresAt) {
        await this.db
          .update(tusUploads)
          .set({ status: "expired" })
          .where(eq(tusUploads.id, id));
        throw new StorageServiceError(
          410,
          "UPLOAD_EXPIRED",
          "Upload has expired",
        );
      }
      if (clientOffset !== upload.bytesReceived) {
        throw new StorageServiceError(
          409,
          "OFFSET_MISMATCH",
          `Expected offset ${upload.bytesReceived}, got ${clientOffset}`,
        );
      }
      if (!request.body) {
        throw new StorageServiceError(
          400,
          "EMPTY_BODY",
          "Request body is empty",
        );
      }
      const handle = await open(
        upload.tempDiskPath,
        clientOffset === 0 ? "w" : "r+",
      );
      let position = clientOffset;
      try {
        const reader = request.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          let offset = 0;
          while (offset < value.byteLength) {
            const { bytesWritten } = await handle.write(
              value,
              offset,
              value.byteLength - offset,
              position,
            );
            offset += bytesWritten;
            position += bytesWritten;
          }
          if (position > upload.sizeBytes) break;
        }
      } finally {
        await handle.close();
      }
      await fsyncFile(upload.tempDiskPath);
      if (position > upload.sizeBytes) {
        await deletePath(upload.tempDiskPath);
        await this.db
          .update(tusUploads)
          .set({ status: "expired" })
          .where(eq(tusUploads.id, id));
        throw new StorageServiceError(
          413,
          "SIZE_EXCEEDED",
          "Upload exceeded declared size",
        );
      }
      await this.db
        .update(tusUploads)
        .set({ bytesReceived: position, updatedAt: new Date() })
        .where(
          and(
            eq(tusUploads.id, id),
            eq(tusUploads.bytesReceived, clientOffset),
          ),
        );
      if (position === upload.sizeBytes) {
        await this.finalizeUpload(id);
      }
      return position;
    });
  }

  async cancelUpload(principal: StoragePrincipal, id: string): Promise<void> {
    const upload = await this.findUpload(principal, id);
    await deletePath(upload.tempDiskPath);
    await this.db.delete(tusUploads).where(eq(tusUploads.id, id));
  }

  async cleanupExpiredUploads(now = new Date()): Promise<number> {
    const expired = await this.db
      .select({ id: tusUploads.id, tempDiskPath: tusUploads.tempDiskPath })
      .from(tusUploads)
      .where(
        and(
          eq(tusUploads.status, "in_progress"),
          lt(tusUploads.expiresAt, now),
        ),
      );
    for (const upload of expired) {
      await deletePath(upload.tempDiskPath);
      await this.db
        .update(tusUploads)
        .set({ status: "expired" })
        .where(eq(tusUploads.id, upload.id));
    }
    return expired.length;
  }

  /**
   * Starts a ZIP build on disk and returns the job to poll. The archive is not
   * streamed out of this request: a userspace stream through Bun's server has
   * no backpressure and a multi-gigabyte selection OOM-kills the API. Staging
   * it also lets the browser download the finished file natively instead of
   * buffering the whole ZIP in the tab.
   */
  async archive(
    principal: StoragePrincipal,
    bodyValue: unknown,
  ): Promise<ArchiveJob> {
    const parsed = downloadArchiveInputSchema.safeParse(bodyValue);
    if (!parsed.success) {
      throw new StorageServiceError(
        400,
        "INVALID_ARCHIVE_SELECTION",
        "At least one valid file or folder id is required",
      );
    }
    const selected = new Map<string, StorageFile>();
    if (parsed.data.fileIds.length > 0) {
      const direct = await this.db
        .select()
        .from(files)
        .where(inArray(files.id, parsed.data.fileIds));
      if (direct.length !== new Set(parsed.data.fileIds).size) {
        throw new StorageServiceError(
          404,
          "FILE_NOT_FOUND",
          "One or more files were not found",
        );
      }
      for (const file of direct) selected.set(file.id, file);
    }
    for (const folderId of parsed.data.folderIds) {
      const folder = await this.getFolder(principal, folderId);
      const descendants = await this.db
        .select()
        .from(files)
        .where(like(files.path, descendantPattern(folder.path)));
      for (const file of descendants) selected.set(file.id, file);
    }
    for (const file of selected.values()) {
      deny(principal, file.path, "storage:read", file.ownerId, "read");
    }
    return this.#startArchive(
      [...selected.values()],
      this.#archiveOwnerKey(principal),
    );
  }

  /**
   * Builds the entry list and starts the job. `stripPath` is the folder a
   * share is rooted at, so a recipient's ZIP starts at that folder rather
   * than at the owner's root.
   */
  async #startArchive(
    selected: StorageFile[],
    ownerKey: string,
    stripPath?: string,
  ): Promise<ArchiveJob> {
    let total = 0;
    const entries: ArchiveEntry[] = [];
    for (const file of selected) {
      total += file.sizeBytes;
      if (total > this.config.archiveMaxBytes) {
        throw new StorageServiceError(
          413,
          "ARCHIVE_TOO_LARGE",
          `Archive exceeds the ${this.config.archiveMaxBytes} byte limit`,
        );
      }
      const relative =
        stripPath && file.path.startsWith(`${stripPath}/`)
          ? file.path.slice(stripPath.lastIndexOf("/") + 1)
          : file.path.split("/").filter(Boolean).slice(1).join("/");
      entries.push({
        name: relative || file.filename,
        diskPath: this.#namespace.resolveFilePath(file),
        size: file.sizeBytes,
        modifiedAt: file.updatedAt,
      });
    }
    if (entries.length === 0) {
      throw new StorageServiceError(
        400,
        "EMPTY_ARCHIVE",
        "The selected folders contain no files",
      );
    }
    if (this.#archives.activeCount(ownerKey) >= MAX_CONCURRENT_ARCHIVES) {
      throw new StorageServiceError(
        409,
        "ARCHIVE_BUSY",
        "Another archive is still building",
      );
    }
    let totalBytes: number;
    try {
      totalBytes = archiveByteLength(entries);
    } catch (error) {
      throw new StorageServiceError(
        413,
        "ARCHIVE_TOO_LARGE",
        error instanceof Error ? error.message : "Archive exceeds ZIP32 limits",
      );
    }
    const disk = await getDiskStats(this.config.ssdStoragePath);
    if (disk.availableBytes < totalBytes * ARCHIVE_HEADROOM_FACTOR) {
      throw new StorageServiceError(
        413,
        "ARCHIVE_NO_SPACE",
        "Not enough free disk space to stage that archive",
      );
    }
    return this.#archives.start({
      ownerKey,
      filename: ARCHIVE_NAME,
      totalBytes,
      entries,
    });
  }

  archiveStatus(principal: StoragePrincipal, id: string): ArchiveJob {
    return this.#archiveJob(this.#archiveOwnerKey(principal), id);
  }

  #archiveJob(ownerKey: string, id: string): ArchiveJob {
    const job = this.#archives.find(ownerKey, id);
    if (!job) {
      throw new StorageServiceError(
        404,
        "ARCHIVE_NOT_FOUND",
        "That archive is no longer available",
      );
    }
    return job;
  }

  async archiveDownload(
    principal: StoragePrincipal,
    id: string,
  ): Promise<Response> {
    return this.#serveArchive(this.#archiveOwnerKey(principal), id);
  }

  async #serveArchive(ownerKey: string, id: string): Promise<Response> {
    const job = this.#archiveJob(ownerKey, id);
    if (job.state !== "ready") {
      throw new StorageServiceError(
        409,
        "ARCHIVE_NOT_READY",
        job.error ?? "That archive is still building",
      );
    }
    const file = Bun.file(job.diskPath);
    if (!(await file.exists())) {
      await this.#archives.discard(job);
      throw new StorageServiceError(
        410,
        "ARCHIVE_EXPIRED",
        "That archive has already been cleaned up",
      );
    }
    // Bun.file() and nothing else: it is the only response body that reaches
    // the socket through sendfile with kernel-level backpressure.
    return new Response(file, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Length": String(file.size),
        "Content-Disposition": contentDisposition("attachment", job.filename),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Project credentials are scoped to one project's tree, so an archive built
  // for one must not be readable through another's key.
  #archiveOwnerKey(principal: StoragePrincipal): string {
    return principal.project
      ? `project:${principal.project.id}`
      : `user:${principal.user.id}`;
  }

  async search(principal: StoragePrincipal, query: URLSearchParams) {
    const text = query.get("q")?.trim();
    if (!text || text.length < 2) {
      throw new StorageServiceError(
        400,
        "QUERY_TOO_SHORT",
        "Search query must be at least 2 characters",
      );
    }
    const requested = query.get("scope");
    const scope =
      requested === "shared" || requested === "all" ? requested : "user";
    if (principal.project && scope !== "user") {
      throw new StorageServiceError(
        403,
        "ACCESS_DENIED",
        "Project API keys cannot search shared storage",
      );
    }
    const { page, limit } = pagination(query, 50);
    const result = await searchStorageIndex(this.meili, text, {
      scope,
      ownerId: scope === "shared" ? undefined : principal.user.id,
      rootPath: principal.project ? `/${principal.project.slug}` : undefined,
      page,
      hitsPerPage: limit,
    });
    const hits = result.hits.map(({ rootPath: _rootPath, ...hit }) => hit);
    return {
      data: { hits },
      pagination: {
        page: result.page,
        limit,
        total: result.totalHits,
        totalPages: result.totalPages,
      },
    };
  }

  async reindex(principal: StoragePrincipal): Promise<number> {
    if (principal.user.role !== "superuser" || principal.project) {
      throw new StorageServiceError(
        403,
        "FORBIDDEN",
        "Only superusers can trigger reindex",
      );
    }
    return this.rebuildSearchIndex();
  }

  /**
   * Rebuilds derived search state from the restored PostgreSQL catalog. This
   * intentionally has no principal parameter: callers must provide their own
   * trusted boundary (the normal route does that above; disaster recovery uses
   * a separate, timing-safe synthetic token).
   */
  async rebuildSearchIndex(): Promise<number> {
    const index = this.meili.index(STORAGE_INDEX_UID);
    await index.deleteAllDocuments().waitTask();
    const [allFiles, allFolders] = await Promise.all([
      this.db.select().from(files),
      this.db.select().from(folders).where(ne(folders.parentId, folders.id)),
    ]);
    const documents = [
      ...allFiles.map(buildFileDocument),
      ...allFolders.map(buildFolderDocument).filter((value) => value !== null),
    ];
    for (let offset = 0; offset < documents.length; offset += 1000) {
      await index
        .addDocuments(documents.slice(offset, offset + 1000))
        .waitTask();
    }
    return documents.length;
  }

  /**
   * Path-addressed lookup. The rest of this service is keyed on ids, but WebDAV
   * has no notion of them — a client only ever names a resource by its URL.
   * Both `folders.path` and `files.path` are unique, so this is one indexed hit
   * each and a folder can never shadow a file at the same path.
   */
  async resolvePath(
    principal: StoragePrincipal,
    path: string,
  ): Promise<StorageEntry | null> {
    try {
      validatePath(path);
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_PATH", error.message);
      }
      throw error;
    }
    const [folder, file] = await Promise.all([
      this.db.query.folders.findFirst({ where: eq(folders.path, path) }),
      this.db.query.files.findFirst({ where: eq(files.path, path) }),
    ]);
    if (folder) {
      deny(principal, folder.path, "storage:read", folder.ownerId, "read");
      return { kind: "folder", folder };
    }
    if (file) {
      deny(principal, file.path, "storage:read", file.ownerId, "read");
      return { kind: "file", file };
    }
    return null;
  }

  /**
   * Unpaginated, unlike `folderContents`. A PROPFIND with Depth 1 has to report
   * every child in one multistatus — a truncated listing reads to the client as
   * the missing entries having been deleted.
   */
  async listChildren(
    principal: StoragePrincipal,
    folder: Folder,
  ): Promise<{ folders: Folder[]; files: StorageFile[] }> {
    deny(principal, folder.path, "storage:read", folder.ownerId, "read");
    const [subfolders, fileList] = await Promise.all([
      this.db
        .select()
        .from(folders)
        .where(eq(folders.parentId, folder.id))
        .orderBy(folders.name),
      this.db
        .select()
        .from(files)
        .where(eq(files.folderId, folder.id))
        .orderBy(files.filename),
    ]);
    return { folders: subfolders, files: fileList };
  }

  /**
   * Single-shot create-or-replace for WebDAV PUT. tus owns the resumable path;
   * this one streams the body through a descriptor into a reused chunk and
   * hashes as it goes, so a multi-gigabyte PUT never holds more than one chunk
   * in memory and the finished file is never re-read to checksum it.
   */
  async putFile(
    principal: StoragePrincipal,
    parent: Folder,
    rawFilename: string,
    request: Request,
    naming: NamingPolicy = "normalize",
  ): Promise<{ file: StorageFile; created: boolean }> {
    deny(principal, parent.path, "storage:write", parent.ownerId, "modify");
    const filename = this.#namedOrThrow(rawFilename, naming);
    const targetPath = joinPath(parent.path, filename);

    // Serialized on the destination, as the resumable path is on its upload id.
    // Two overlapping PUTs to one path would otherwise both update the same row
    // and both rename their staging file onto it: the surviving bytes are one
    // request's while the persisted size and checksum are the other's, which
    // then fails copyAndVerify on the next COPY of that file. The `path:`
    // prefix keeps these keys out of the upload-id namespace sharing the map.
    return this.withUploadLock(`path:${targetPath}`, async () => {
      const [existing, blockingFolder] = await Promise.all([
        this.db.query.files.findFirst({ where: eq(files.path, targetPath) }),
        this.db.query.folders.findFirst({
          where: eq(folders.path, targetPath),
        }),
      ]);
      if (blockingFolder) {
        throw new StorageServiceError(
          409,
          "FOLDER_EXISTS",
          "A folder already exists at this path",
        );
      }
      if (existing) {
        deny(
          principal,
          existing.path,
          "storage:write",
          existing.ownerId,
          "modify",
        );
      }

      await ensureDir(this.config.tempUploadPath);
      const budget = await this.#stagingBudget();
      const declared = Number(request.headers.get("Content-Length"));
      if (Number.isFinite(declared) && declared > budget) {
        throw new StorageServiceError(
          507,
          "INSUFFICIENT_STORAGE",
          "Not enough free space for this file",
        );
      }

      const tempDiskPath = join(
        this.config.tempUploadPath,
        `${crypto.randomUUID()}.dav`,
      );
      const hasher = createHash("sha256");
      let sizeBytes = 0;
      try {
        const handle = await open(tempDiskPath, "w");
        try {
          const reader = request.body?.getReader();
          while (reader) {
            const { done, value } = await reader.read();
            if (done) break;
            hasher.update(value);
            let offset = 0;
            while (offset < value.byteLength) {
              const { bytesWritten } = await handle.write(
                value,
                offset,
                value.byteLength - offset,
                sizeBytes + offset,
              );
              offset += bytesWritten;
            }
            sizeBytes += value.byteLength;
            // A chunked body declares no length, so the ceiling has to be
            // enforced as the bytes arrive as well as before they do.
            if (sizeBytes > budget) {
              throw new StorageServiceError(
                507,
                "INSUFFICIENT_STORAGE",
                "Not enough free space for this file",
              );
            }
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch (error) {
        await deletePath(tempDiskPath).catch(console.error);
        throw error;
      }

      const checksum = hasher.digest("hex");
      const file = await this.#publishFile({
        source: tempDiskPath,
        sourceIsDisposable: true,
        existing: existing ?? null,
        ownerId: principal.user.id,
        parent,
        filename,
        targetPath,
        sizeBytes,
        checksum,
        mimeType: normalizeMimeType(request.headers.get("Content-Type")),
      });
      this.#onFileWritten?.(file.id);
      return { file, created: !existing };
    });
  }

  /**
   * How many bytes a single staged write may consume.
   *
   * Unlike the resumable path there is no declared length to validate up front,
   * so without this a client streaming an oversized file fills the staging
   * volume and takes down every other write with it. The reserve is what the
   * rest of the system needs to keep working while the copy is in flight.
   */
  async #stagingBudget(): Promise<number> {
    const stats = await getDiskStats(this.config.tempUploadPath).catch(
      () => null,
    );
    if (!stats) return Number.POSITIVE_INFINITY;
    return Math.max(0, stats.availableBytes - STAGING_RESERVE_BYTES);
  }

  async copyFile(
    principal: StoragePrincipal,
    file: StorageFile,
    parent: Folder,
    rawFilename: string,
    naming: NamingPolicy = "normalize",
  ): Promise<{ file: StorageFile; created: boolean }> {
    deny(principal, file.path, "storage:read", file.ownerId, "read");
    deny(principal, parent.path, "storage:write", parent.ownerId, "modify");
    const filename = this.#namedOrThrow(rawFilename, naming);
    const targetPath = joinPath(parent.path, filename);
    if (targetPath === file.path) {
      throw new StorageServiceError(
        403,
        "SAME_PATH",
        "Source and destination are the same resource",
      );
    }
    const [existing, blockingFolder] = await Promise.all([
      this.db.query.files.findFirst({ where: eq(files.path, targetPath) }),
      this.db.query.folders.findFirst({ where: eq(folders.path, targetPath) }),
    ]);
    if (blockingFolder) {
      throw new StorageServiceError(
        409,
        "FOLDER_EXISTS",
        "A folder already exists at this path",
      );
    }
    if (existing) {
      deny(
        principal,
        existing.path,
        "storage:write",
        existing.ownerId,
        "modify",
      );
    }
    const copied = await this.#publishFile({
      source: this.#namespace.resolveFilePath(file),
      sourceIsDisposable: false,
      existing: existing ?? null,
      ownerId: principal.user.id,
      parent,
      filename,
      targetPath,
      sizeBytes: file.sizeBytes,
      checksum: file.checksum,
      mimeType: file.mimeType,
    });
    this.#onFileWritten?.(copied.id);
    return { file: copied, created: !existing };
  }

  #namedOrThrow(name: string, naming: NamingPolicy): string {
    try {
      return applyFileNaming(name, naming);
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw new StorageServiceError(400, "INVALID_NAME", error.message);
      }
      throw error;
    }
  }

  /**
   * Moves already-written bytes into their final home and records the row.
   *
   * The staging file sits beside the destination so the last step is a rename
   * within one filesystem, and that rename runs *inside* the transaction: if it
   * throws, the insert or update rolls back rather than leaving a row that
   * points at bytes which were never published. The reverse window — rename
   * succeeded, COMMIT failed — is one commit wide against a local Postgres and
   * is the smallest this can be made without a two-phase log.
   */
  async #publishFile(input: {
    source: string;
    sourceIsDisposable: boolean;
    existing: StorageFile | null;
    ownerId: string;
    parent: Folder;
    filename: string;
    targetPath: string;
    sizeBytes: number;
    checksum: string;
    mimeType: string | null;
  }): Promise<StorageFile> {
    if (input.existing) {
      await this.assertNotBeingWritten(input.existing.path).catch(
        async (error) => {
          if (input.sourceIsDisposable) await deletePath(input.source);
          throw error;
        },
      );
    }
    const tier = await this.#newFileTier(input.sizeBytes);
    const fileId = input.existing?.id ?? crypto.randomUUID();
    const finalDiskPath = this.#namespace.resolveNewFilePath(
      input.targetPath,
      tier,
      fileId,
    );
    const stagedPath = `${finalDiskPath}.dav-staging-${crypto.randomUUID()}`;
    await ensureDir(dirname(stagedPath));
    if (input.sourceIsDisposable) {
      try {
        await rename(input.source, stagedPath);
      } catch (error) {
        if (!isCrossDeviceLink(error)) {
          await deletePath(input.source).catch(console.error);
          throw error;
        }
        await copyAndVerify(input.source, stagedPath, input.checksum);
        await deletePath(input.source).catch(console.error);
      }
    } else {
      await copyAndVerify(input.source, stagedPath, input.checksum);
    }

    const now = new Date();
    try {
      await this.db.transaction(async (tx) => {
        if (input.existing) {
          await tx
            .update(files)
            .set({
              filename: input.filename,
              mimeType: input.mimeType,
              sizeBytes: input.sizeBytes,
              checksum: input.checksum,
              tier,
              diskPath: finalDiskPath,
              lastAccessedAt: now,
              updatedAt: now,
            })
            .where(eq(files.id, fileId));
        } else {
          await tx.insert(files).values({
            id: fileId,
            ownerId: input.ownerId,
            folderId: input.parent.id,
            filename: input.filename,
            path: input.targetPath,
            mimeType: input.mimeType,
            sizeBytes: input.sizeBytes,
            checksum: input.checksum,
            tier,
            diskPath: finalDiskPath,
          });
        }
        await rename(stagedPath, finalDiskPath);
      });
    } catch (error) {
      await deletePath(stagedPath).catch(console.error);
      if (isUniqueViolation(error)) {
        throw new StorageServiceError(
          409,
          "FILE_EXISTS",
          "A file already exists at the target path",
        );
      }
      throw error;
    }
    if (input.existing) {
      const previousPath = this.#namespace.resolveFilePath(input.existing);
      if (previousPath !== finalDiskPath) {
        await deletePath(previousPath).catch(console.error);
      }
    }

    const saved = await this.db.query.files.findFirst({
      where: eq(files.id, fileId),
    });
    if (!saved) {
      throw new Error("Published file disappeared immediately after write");
    }
    void indexStorageDocuments(this.meili, [buildFileDocument(saved)]).catch(
      console.error,
    );
    return saved;
  }

  private recordAccess(file: StorageFile): void {
    void this.db
      .update(files)
      .set({
        lastAccessedAt: new Date(),
        accessCount: sql`${files.accessCount} + 1`,
      })
      .where(eq(files.id, file.id))
      .catch(console.error);
    if (
      file.tier === "hdd" &&
      this.#namespace.capabilities.directBranchTiering
    ) {
      this.promotions.enqueue(file.id);
    }
  }

  async #newFileTier(sizeBytes: number): Promise<StorageTier> {
    if (!this.#namespace.capabilities.authoritativePhysicalTier) {
      // The broker/union owns placement. Until the same-path branch projector
      // lands, `ssd` is only the explicit SSD-first transitional projection
      // hint; the legacy mover is disabled and must not act on it.
      return "ssd";
    }
    const stats = await getDiskStats(this.config.ssdStoragePath).catch(
      () => null,
    );
    return sizeBytes >= this.config.tiering.minSizeBytes ||
      (stats && stats.usagePercent >= this.config.tiering.highWatermarkPercent)
      ? "hdd"
      : "ssd";
  }

  /**
   * Stamps identity onto an entry this service just published.
   *
   * Without this the entry reaches the projector unstamped, and the projector
   * cannot tell it from one dropped in over SMB: it adopts it under a freshly
   * minted ID and the upsert deletes (or, for a folder, displaces) the row
   * holding that path under any other one. So the ID the request returned —
   * the ID the client is holding, and the ID a share link would be minted
   * from — is replaced by the next watcher batch or scan. For a file, all of
   * that window `assertNamespaceIdentity` refused to serve it at all: an
   * unstamped entry cannot be verified against anything.
   *
   * Adoption is for entries this service did not write. It has to guess an
   * owner from an ancestor and invent an ID; here both are already known, so
   * guessing is strictly worse than saying. `assign` is idempotent for the same
   * ID, so a retried finalize converges.
   *
   * A failure is raised, not logged, and the caller unwinds what it created.
   * The alternative is to log and continue, as a root does — but a root is
   * re-stamped every time its owner opens storage, and nothing re-stamps a
   * file or a folder. Continuing would hand back an ID that is already
   * scheduled to be discarded, which is worse than an error the client can
   * retry.
   *
   * An entry already carrying another ID is the lost half of a race for one
   * deterministic logical path — the same case the insert's unique violation
   * catches — and is reported as the matching 409. Those bytes are the
   * winner's, which is why this never deletes anything itself.
   */
  async #stampIdentity(
    kind: "file" | "folder",
    targetPath: string,
    metadata: ProtectedMetadata,
  ): Promise<void> {
    if (!this.#metadata) return;
    try {
      await this.#metadata.assign(targetPath, metadata);
    } catch (error) {
      if (
        error instanceof MetadataClientError &&
        error.code === "IDENTITY_CONFLICT"
      ) {
        throw kind === "file"
          ? new StorageServiceError(
              409,
              "FILE_EXISTS",
              "A file already exists at the target path",
            )
          : new StorageServiceError(
              409,
              "FOLDER_EXISTS",
              "A folder already exists at this path",
            );
      }
      if (error instanceof MetadataClientError) {
        throw new StorageServiceError(
          503,
          "STORAGE_METADATA_UNAVAILABLE",
          kind === "file"
            ? "Uploaded bytes could not be given a verifiable identity"
            : "The folder could not be given a verifiable identity",
        );
      }
      throw error;
    }
  }

  /** `#stampIdentity` for a finalized upload: a loss unwinds the bytes. */
  async #stampUploadIdentity(
    diskPath: string,
    targetPath: string,
    metadata: ProtectedMetadata,
  ): Promise<void> {
    try {
      await this.#stampIdentity("file", targetPath, metadata);
    } catch (error) {
      // Deleting on a conflict is how a loser takes a successful upload down
      // with it: those bytes belong to the winner.
      const lostRace =
        error instanceof StorageServiceError && error.code === "FILE_EXISTS";
      if (!lostRace) await deletePath(diskPath).catch(console.error);
      throw error;
    }
  }

  /**
   * Confirms the namespace entry at this file's path still carries this file's
   * ID before any of its bytes are served.
   *
   * Resolving a download by projected ID and then opening the path is only
   * safe if something re-checks that the path still holds that ID: a rename
   * between the two serves the wrong file's contents under the right file's
   * name. In legacy mode there is no namespace to ask, and `diskPath` is
   * itself the identity, so this is a no-op.
   *
   * Every failure is fatal to the request. An unreachable metadata service
   * means identity is unknown, and unknown identity must not stream bytes.
   */
  /**
   * A drive client still sending a file holds it open for writing. Renaming
   * over it or unlinking it would let the rest of that upload land in an
   * orphaned inode and report success, so the API refuses instead. A rename is
   * safe and is not checked: the open file follows its new name.
   *
   * An unreachable host, or one that offers no drives, does not block; one that
   * is there and fails to answer does, unless drives are off and it does not
   * know the question.
   */
  private async assertNotBeingWritten(
    path: string,
    timeoutMs?: number,
  ): Promise<void> {
    if (!this.#metadata) return;
    let busy: boolean;
    try {
      busy = await this.#metadata.openForWrite(path, timeoutMs);
    } catch (error) {
      if (
        error instanceof MetadataClientError &&
        (error.code === "UNAVAILABLE" ||
          error.code === "NOT_FOUND" ||
          // A host service older than the check: with no drives there is
          // nothing for it to have held open.
          (error.code === "BAD_REQUEST" && !this.#drivesEnabled))
      ) {
        return;
      }
      console.error("Could not check for open files", error);
      throw new StorageServiceError(
        503,
        "STORAGE_METADATA_UNAVAILABLE",
        "Could not check whether this is in use",
      );
    }
    if (busy) {
      throw new StorageServiceError(
        409,
        "FILE_IN_USE",
        "A connected device has this open for writing",
      );
    }
  }

  private async assertNamespaceIdentity(file: StorageFile): Promise<void> {
    if (!this.#metadata) {
      if (this.#namespace.mode === "broker-mounted") {
        throw new StorageServiceError(
          503,
          "STORAGE_METADATA_UNAVAILABLE",
          "Namespace identity cannot be verified",
        );
      }
      return;
    }
    try {
      await this.#metadata.verify(file.path, file.id);
    } catch (error) {
      if (error instanceof MetadataClientError) {
        if (error.code === "ID_MISMATCH") {
          throw new StorageServiceError(
            409,
            "STORAGE_IDENTITY_CONFLICT",
            "The stored entry no longer matches this file",
          );
        }
        throw new StorageServiceError(
          503,
          "STORAGE_METADATA_UNAVAILABLE",
          "Namespace identity cannot be verified",
        );
      }
      throw error;
    }
  }

  private fileResponse(
    file: StorageFile,
    request: Request,
    options: { forceInline?: boolean } = {},
  ): Response {
    const url = new URL(request.url);
    // Only an upload through the API declares a type. Everything written over
    // SMB has no MIME xattr for the projector to read, so falling straight back
    // to `application/octet-stream` made most of the namespace unviewable:
    // `nosniff` is on, and a browser will not render an image, play a clip or
    // open a PDF it has been told is opaque bytes. `isActiveContent` runs
    // against whatever resolves, so a derived `image/svg+xml` is still forced
    // to download.
    const contentType = resolveContentType(file);
    const forceDownload =
      (url.searchParams.has("download") && !options.forceInline) ||
      isActiveContent(contentType);
    const headers = new Headers({
      "Content-Type": contentType,
      "Content-Disposition": contentDisposition(
        forceDownload ? "attachment" : "inline",
        file.filename,
      ),
      "Accept-Ranges": "bytes",
      // The Content-Type here is whatever the uploader claimed or the name
      // implies, so sniffing must stay off.
      "X-Content-Type-Options": "nosniff",
    });
    const range = request.headers.get("Range");
    if (!range) {
      headers.set("Content-Length", String(file.sizeBytes));
      return new Response(Bun.file(this.#namespace.resolveFilePath(file)), {
        headers,
      });
    }
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${file.sizeBytes}` },
      });
    }
    let start: number;
    let end: number;
    if (!match[1]) {
      const suffix = Number.parseInt(match[2] ?? "", 10);
      if (suffix <= 0) {
        return new Response(null, {
          status: 416,
          headers: { "Content-Range": `bytes */${file.sizeBytes}` },
        });
      }
      start = Math.max(0, file.sizeBytes - suffix);
      end = file.sizeBytes - 1;
    } else {
      start = Number.parseInt(match[1], 10);
      end = match[2] ? Number.parseInt(match[2], 10) : file.sizeBytes - 1;
    }
    if (start >= file.sizeBytes || start > end) {
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${file.sizeBytes}` },
      });
    }
    end = Math.min(end, file.sizeBytes - 1);
    headers.set("Content-Length", String(end - start + 1));
    headers.set("Content-Range", `bytes ${start}-${end}/${file.sizeBytes}`);
    // Hand the slice to Bun directly so it uses the sendfile path with
    // kernel-level backpressure. A userspace ReadableStream here copies every
    // chunk through JS and drops large transfers; see deniz-cloud d60d38d.
    return new Response(
      Bun.file(this.#namespace.resolveFilePath(file)).slice(start, end + 1),
      {
        status: 206,
        headers,
      },
    );
  }

  private async findUpload(principal: StoragePrincipal, id: string) {
    const upload = await this.db.query.tusUploads.findFirst({
      where: and(
        eq(tusUploads.id, id),
        eq(tusUploads.ownerId, principal.user.id),
      ),
    });
    if (!upload) {
      throw new StorageServiceError(
        404,
        "UPLOAD_NOT_FOUND",
        "Upload not found",
      );
    }
    deny(
      principal,
      upload.targetPath,
      "storage:write",
      upload.ownerId,
      "modify",
    );
    return upload;
  }

  /** A refused upload is over: its staged bytes would otherwise linger. */
  private async finalizeUpload(id: string): Promise<void> {
    try {
      await this.#publishUpload(id);
    } catch (error) {
      if (
        error instanceof StorageServiceError &&
        error.code === "FILE_EXISTS"
      ) {
        await this.#discardUpload(id).catch(console.error);
      }
      throw error;
    }
  }

  async #discardUpload(id: string): Promise<void> {
    const [upload] = await this.db
      .update(tusUploads)
      .set({ status: "expired" })
      .where(and(eq(tusUploads.id, id), eq(tusUploads.status, "in_progress")))
      .returning({ tempDiskPath: tusUploads.tempDiskPath });
    if (upload) await deletePath(upload.tempDiskPath);
  }

  async #publishUpload(id: string): Promise<void> {
    const upload = await this.db.query.tusUploads.findFirst({
      where: eq(tusUploads.id, id),
    });
    if (
      upload?.status !== "in_progress" ||
      upload.bytesReceived !== upload.sizeBytes
    ) {
      return;
    }
    const checksum = await computeChecksum(upload.tempDiskPath);
    const tier = await this.#newFileTier(upload.sizeBytes);
    const fileId = crypto.randomUUID();
    const finalDiskPath = this.#namespace.resolveNewFilePath(
      upload.targetPath,
      tier,
      fileId,
    );
    if (await pathExists(finalDiskPath)) {
      throw new StorageServiceError(
        409,
        "FILE_EXISTS",
        "A file already exists at the target path",
      );
    }
    // Copied beside the target and then linked into place: a client on the
    // drive never sees a half-copied file, and `link` refuses to replace one
    // that appeared meanwhile.
    const stagedPath = `${finalDiskPath}.dav-staging-${crypto.randomUUID()}`;
    try {
      await ensureDir(dirname(stagedPath));
      await copyAndVerify(upload.tempDiskPath, stagedPath, checksum);
      await link(stagedPath, finalDiskPath);
    } catch (error) {
      if (
        error instanceof Error &&
        "code" in error &&
        error.code === "EEXIST"
      ) {
        throw new StorageServiceError(
          409,
          "FILE_EXISTS",
          "A file already exists at the target path",
        );
      }
      throw error;
    } finally {
      await deletePath(stagedPath).catch(console.error);
    }
    const folder = await this.db.query.folders.findFirst({
      where: eq(folders.path, parentPath(upload.targetPath)),
    });
    if (!folder) {
      await deletePath(finalDiskPath);
      throw new Error("Upload parent folder no longer exists");
    }
    const now = new Date();
    await this.#stampUploadIdentity(finalDiskPath, upload.targetPath, {
      checksum,
      createdAt: now.toISOString(),
      id: fileId,
      mimeType: upload.mimeType,
      ownerId: upload.ownerId,
    });
    try {
      await this.db.transaction(async (tx) => {
        await tx.insert(files).values({
          createdAt: now,
          id: fileId,
          ownerId: upload.ownerId,
          folderId: folder.id,
          filename: upload.filename,
          path: upload.targetPath,
          mimeType: upload.mimeType,
          sizeBytes: upload.sizeBytes,
          checksum,
          tier,
          diskPath: finalDiskPath,
        });
        await tx
          .update(tusUploads)
          .set({ status: "completed", updatedAt: now })
          .where(
            and(
              eq(tusUploads.id, upload.id),
              eq(tusUploads.status, "in_progress"),
            ),
          );
      });
    } catch (error) {
      // A broker-mounted upload and a legacy SSD upload both publish to the
      // deterministic logical target. On a lost race those bytes belong to
      // the winner and must be left alone. Only a legacy HDD upload uses a
      // fresh UUID path that no other request can share.
      if (
        !isUniqueViolation(error) ||
        (!this.#namespace.usesSingleRequestTree && tier === "hdd")
      ) {
        await deletePath(finalDiskPath).catch(console.error);
      }
      if (isUniqueViolation(error)) {
        throw new StorageServiceError(
          409,
          "FILE_EXISTS",
          "A file already exists at the target path",
        );
      }
      throw error;
    }
    await deletePath(upload.tempDiskPath);
    void indexStorageDocuments(this.meili, [
      buildFileDocument({
        id: fileId,
        filename: upload.filename,
        path: upload.targetPath,
        ownerId: upload.ownerId,
        folderId: folder.id,
        mimeType: upload.mimeType,
        sizeBytes: upload.sizeBytes,
        tier,
        createdAt: now,
        updatedAt: now,
      }),
    ]).catch(console.error);
    this.#onFileWritten?.(fileId);
  }

  private async withUploadLock<T>(
    id: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const prior = this.#uploadLocks.get(id) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const queued = prior.then(() => current);
    this.#uploadLocks.set(id, queued);
    await prior;
    try {
      return await operation();
    } finally {
      release?.();
      if (this.#uploadLocks.get(id) === queued) this.#uploadLocks.delete(id);
    }
  }

  private async findFolder(id: string): Promise<Folder> {
    const folder = await this.db.query.folders.findFirst({
      where: eq(folders.id, id),
    });
    if (!folder) {
      throw new StorageServiceError(
        404,
        "FOLDER_NOT_FOUND",
        "Folder not found",
      );
    }
    return folder;
  }

  private async reindexPath(path: string): Promise<void> {
    try {
      const [folderRows, fileRows] = await Promise.all([
        this.db
          .select()
          .from(folders)
          .where(
            or(
              eq(folders.path, path),
              like(folders.path, descendantPattern(path)),
            ),
          ),
        this.db
          .select()
          .from(files)
          .where(like(files.path, descendantPattern(path))),
      ]);
      const documents = [
        ...folderRows
          .map(buildFolderDocument)
          .filter((value) => value !== null),
        ...fileRows.map(buildFileDocument),
      ];
      await indexStorageDocuments(this.meili, documents);
    } catch (error) {
      console.error("Failed to sync storage path to search index", error);
    }
  }
}

export { TUS_VERSION };
