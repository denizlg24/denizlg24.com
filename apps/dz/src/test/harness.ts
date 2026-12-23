import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ActivityEntry,
  type Lock,
  type Operation,
  type OperationStatus,
  type PlatformErrorDetail,
  type ProvisioningState,
  parseResourceId,
  type ResourceGroup,
  type ResourceReference,
  type ResourceType,
  type SystemData,
  type Tags,
  type WhatIfChange,
  type WhatIfResult,
} from "@repo/schemas/platform";

export const DZ_ENTRY = join(import.meta.dir, "..", "index.ts");
export const PREFIX = "/platform/v1";
export const CI_CLIENT_ID = "dz-ci";
export const CI_CLIENT_SECRET = "ci-secret-value";
export const NATIVE_CLIENT_ID = "dz-native";

export const SYSTEM: SystemData = {
  createdAt: "2026-11-01T10:00:00.000Z",
  createdBy: "portal",
  lastModifiedAt: "2026-11-02T10:00:00.000Z",
  lastModifiedBy: "portal",
};

export interface StoredResource {
  id: string;
  type: ResourceType;
  name: string;
  group: string;
  tags: Tags;
  physicalName: string | null;
  properties: Record<string, unknown>;
  provisioningState: ProvisioningState;
  provisioningError: PlatformErrorDetail | null;
  etag: string;
  managedBy: string | null;
  systemData: SystemData;
}

export interface RecordedRequest {
  method: string;
  /** Path and query exactly as the server saw them, still percent-encoded. */
  target: string;
  path: string;
  query: URLSearchParams;
  headers: Headers;
  body: string;
  status: number;
}

export interface TokenRequest {
  path: string;
  params: URLSearchParams;
  basicClientId: string | null;
  basicClientSecret: string | null;
}

interface PendingCode {
  challenge: string;
  redirectUri: string;
  clientId: string;
}

type Responder = (req: RecordedRequest) => Response | Promise<Response>;

interface Route {
  method: string;
  path: string | RegExp;
  respond: Responder;
  /** Answered without looking at the Authorization header. */
  open: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseJson(text: string): unknown {
  return JSON.parse(text);
}

export function bodyOf(req: RecordedRequest): unknown {
  return req.body === "" ? undefined : JSON.parse(req.body);
}

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

export function apiError(
  status: number,
  code: string,
  message: string,
): Response {
  return json(status, { error: { code, message } });
}

function asTags(value: unknown): Tags | undefined {
  if (!isRecord(value)) return undefined;
  const tags: Tags = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") tags[key] = entry;
  }
  return tags;
}

function revisionOf(etag: string): number {
  const match = /^W\/"(\d+)"$/.exec(etag);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

function base64url(bytes: Buffer): string {
  return bytes
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

export function s256(verifier: string): string {
  return base64url(createHash("sha256").update(verifier).digest());
}

const FINAL: ReadonlySet<OperationStatus> = new Set([
  "Succeeded",
  "Failed",
  "Canceled",
]);

export class FakeApi {
  readonly url: string;
  private readonly server: ReturnType<typeof Bun.serve>;

  requests: RecordedRequest[] = [];
  tokenRequests: TokenRequest[] = [];
  revokeRequests: TokenRequest[] = [];
  routes: Route[] = [];

  groups = new Map<string, ResourceGroup>();
  locks = new Map<string, Lock[]>();
  resources = new Map<string, StoredResource>();
  deleted = new Map<string, StoredResource>();
  operations = new Map<string, Operation>();
  opPlans = new Map<string, OperationStatus[]>();
  opErrors = new Map<string, PlatformErrorDetail>();
  opEffects = new Map<string, (status: OperationStatus) => void>();
  activity: ActivityEntry[] = [];
  references = new Map<string, ResourceReference[]>();
  whatIf: ((group: string, body: unknown) => WhatIfResult) | null = null;
  asyncWrites = false;
  /** Properties a create starts from, as the real API fills unset fields. */
  defaults: (type: ResourceType, name: string) => Record<string, unknown> =
    () => ({});
  asyncPlan: OperationStatus[] = ["Running", "Succeeded"];
  asyncError: PlatformErrorDetail = {
    code: "PROVISION_FAILED",
    message: "engine refused",
  };

  validTokens = new Set<string>();
  refreshTokens = new Set<string>();
  codes = new Map<string, PendingCode>();
  issuedAccess: string[] = [];
  issuedRefresh: string[] = [];
  sessionExpiresIn = 3600;
  clientExpiresIn = 3600;
  omitRefreshToken = false;
  refreshError: "invalid_grant" | "invalid_client" | null = null;
  onRefresh: (() => Promise<void>) | null = null;
  rejectAll = false;
  /** Runs before a 401 is answered, to delay it. */
  onUnauthorized: (() => Promise<void>) | null = null;
  revokeStatus = 200;
  private counter = 0;

  constructor() {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => this.handle(request),
    });
    this.url = `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  reset(): void {
    this.requests = [];
    this.tokenRequests = [];
    this.revokeRequests = [];
    this.routes = [];
    this.groups.clear();
    this.locks.clear();
    this.resources.clear();
    this.deleted.clear();
    this.operations.clear();
    this.opPlans.clear();
    this.opErrors.clear();
    this.opEffects.clear();
    this.activity = [];
    this.references.clear();
    this.whatIf = null;
    this.asyncWrites = false;
    this.defaults = () => ({});
    this.asyncPlan = ["Running", "Succeeded"];
    this.asyncError = { code: "PROVISION_FAILED", message: "engine refused" };
    this.validTokens.clear();
    this.refreshTokens.clear();
    this.codes.clear();
    this.issuedAccess = [];
    this.issuedRefresh = [];
    this.sessionExpiresIn = 3600;
    this.clientExpiresIn = 3600;
    this.omitRefreshToken = false;
    this.refreshError = null;
    this.onRefresh = null;
    this.rejectAll = false;
    this.onUnauthorized = null;
    this.revokeStatus = 200;
  }

  on(method: string, path: string | RegExp, respond: Responder): void {
    this.routes.unshift({ method, path, respond, open: false });
  }

  /** A platform route that needs no access token. */
  onOpen(method: string, path: string, respond: Responder): void {
    this.routes.unshift({ method, path, respond, open: true });
  }

  addGroup(group: ResourceGroup): void {
    this.groups.set(group.name, group);
  }

  addResource(resource: StoredResource): void {
    this.resources.set(resource.id, resource);
  }

  addOperation(
    operation: Operation,
    plan: OperationStatus[] = [],
    error?: PlatformErrorDetail,
  ): void {
    this.operations.set(operation.id, operation);
    this.opPlans.set(operation.id, plan);
    if (error !== undefined) this.opErrors.set(operation.id, error);
  }

  /** Requests to the platform API or the legacy deploy API. */
  apiRequests(): RecordedRequest[] {
    return this.requests.filter(
      (r) => r.path.startsWith(PREFIX) || r.path.startsWith("/api/deploy"),
    );
  }

  platform(method?: string, path?: string): RecordedRequest[] {
    return this.requests.filter(
      (r) =>
        r.path.startsWith(PREFIX) &&
        (method === undefined || r.method === method) &&
        (path === undefined || r.path === `${PREFIX}${path}`),
    );
  }

  /** Non-GET platform requests other than what-if planning. */
  writes(): RecordedRequest[] {
    return this.requests.filter(
      (r) =>
        r.path.startsWith(PREFIX) &&
        r.method !== "GET" &&
        !r.path.endsWith("/whatIf"),
    );
  }

  grants(type: string): TokenRequest[] {
    return this.tokenRequests.filter(
      (t) => t.params.get("grant_type") === type,
    );
  }

  private nextId(prefix: string): string {
    this.counter += 1;
    return `${prefix}-${this.counter}-${randomUUID().slice(0, 8)}`;
  }

  private issueAccess(): string {
    const token = this.nextId("at");
    this.validTokens.add(token);
    this.issuedAccess.push(token);
    return token;
  }

  private issueRefresh(): string {
    const token = this.nextId("rt");
    this.refreshTokens.add(token);
    this.issuedRefresh.push(token);
    return token;
  }

  private async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const recorded: RecordedRequest = {
      method: request.method,
      target: request.url.slice(url.origin.length),
      path: url.pathname,
      query: url.searchParams,
      headers: request.headers,
      body: await request.text(),
      status: 0,
    };
    this.requests.push(recorded);
    const response = await this.route(recorded);
    recorded.status = response.status;
    return response;
  }

  private async route(req: RecordedRequest): Promise<Response> {
    const path = req.path;
    if (path.includes("/.well-known/")) return this.discovery(path);
    if (path.endsWith("/oauth2/token")) return this.token(req);
    if (path.endsWith("/oauth2/revoke")) {
      this.revokeRequests.push(this.tokenRequest(req));
      return new Response(this.revokeStatus === 200 ? "" : "boom", {
        status: this.revokeStatus,
      });
    }
    if (path.endsWith("/oauth2/authorize")) {
      return new Response("authorize page", { status: 200 });
    }

    const custom = this.routes.find(
      (route) =>
        route.method === req.method &&
        (typeof route.path === "string"
          ? route.path === path
          : route.path.test(path)),
    );
    const isApi = path.startsWith(PREFIX) || path.startsWith("/api/deploy");
    if (isApi && custom?.open !== true) {
      const auth = req.headers.get("authorization") ?? "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (this.rejectAll || !this.validTokens.has(token)) {
        if (this.onUnauthorized !== null) await this.onUnauthorized();
        return apiError(401, "UNAUTHORIZED", "Invalid or expired token");
      }
    }

    if (custom !== undefined) return custom.respond(req);

    if (path.startsWith(PREFIX)) return this.platformRoute(req);
    return apiError(404, "ROUTE_NOT_FOUND", `No route ${req.method} ${path}`);
  }

  private discovery(path: string): Response {
    const marker = path.includes("/.well-known/openid-configuration")
      ? "/.well-known/openid-configuration"
      : "/.well-known/oauth-authorization-server";
    const [before = "", after = ""] = path.split(marker);
    const issuerPath = after !== "" ? after : before;
    const issuer = `${this.url}${issuerPath}`;
    return json(200, {
      issuer,
      authorization_endpoint: `${issuer}/oauth2/authorize`,
      token_endpoint: `${issuer}/oauth2/token`,
      revocation_endpoint: `${issuer}/oauth2/revoke`,
      jwks_uri: `${issuer}/jwks`,
      response_types_supported: ["code"],
      grant_types_supported: [
        "authorization_code",
        "refresh_token",
        "client_credentials",
      ],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: [
        "none",
        "client_secret_basic",
        "client_secret_post",
      ],
    });
  }

  private tokenRequest(req: RecordedRequest): TokenRequest {
    const params = new URLSearchParams(req.body);
    const auth = req.headers.get("authorization") ?? "";
    let basicClientId: string | null = null;
    let basicClientSecret: string | null = null;
    if (auth.startsWith("Basic ")) {
      const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
      const index = decoded.indexOf(":");
      basicClientId = decodeURIComponent(decoded.slice(0, index));
      basicClientSecret = decodeURIComponent(decoded.slice(index + 1));
    }
    return { path: req.path, params, basicClientId, basicClientSecret };
  }

  private async token(req: RecordedRequest): Promise<Response> {
    const tr = this.tokenRequest(req);
    this.tokenRequests.push(tr);
    const params = tr.params;
    const grant = params.get("grant_type");
    const oauthError = (status: number, error: string) =>
      json(status, { error, error_description: error });

    if (grant === "client_credentials") {
      const id = tr.basicClientId ?? params.get("client_id");
      const secret = tr.basicClientSecret ?? params.get("client_secret");
      if (id !== CI_CLIENT_ID || secret !== CI_CLIENT_SECRET) {
        return oauthError(401, "invalid_client");
      }
      return json(200, {
        access_token: this.issueAccess(),
        token_type: "Bearer",
        expires_in: this.clientExpiresIn,
        scope: params.get("scope") ?? "",
      });
    }

    if (grant === "authorization_code") {
      const code = params.get("code") ?? "";
      const pending = this.codes.get(code);
      const verifier = params.get("code_verifier") ?? "";
      if (
        pending === undefined ||
        s256(verifier) !== pending.challenge ||
        params.get("redirect_uri") !== pending.redirectUri ||
        (tr.basicClientId ?? params.get("client_id")) !== pending.clientId
      ) {
        return oauthError(400, "invalid_grant");
      }
      this.codes.delete(code);
      return json(200, this.sessionTokens());
    }

    if (grant === "refresh_token") {
      if (this.onRefresh !== null) await this.onRefresh();
      if (this.refreshError !== null) {
        return oauthError(
          this.refreshError === "invalid_client" ? 401 : 400,
          this.refreshError,
        );
      }
      const refresh = params.get("refresh_token") ?? "";
      if (!this.refreshTokens.has(refresh)) {
        return oauthError(400, "invalid_grant");
      }
      return json(200, this.sessionTokens());
    }

    return oauthError(400, "unsupported_grant_type");
  }

  private sessionTokens(): Record<string, unknown> {
    const body: Record<string, unknown> = {
      access_token: this.issueAccess(),
      token_type: "Bearer",
      expires_in: this.sessionExpiresIn,
      scope: "openid offline_access",
    };
    if (!this.omitRefreshToken) body.refresh_token = this.issueRefresh();
    return body;
  }

  private startOperation(
    target: string,
    group: string,
    action: string,
    effect: (status: OperationStatus) => void,
  ): Operation {
    const operation: Operation = {
      id: randomUUID(),
      status: "Accepted",
      action,
      target,
      group,
      caller: "cli",
      startedAt: "2026-12-01T10:00:00.000Z",
      endedAt: null,
      error: null,
    };
    this.addOperation(operation, [...this.asyncPlan], this.asyncError);
    this.opEffects.set(operation.id, effect);
    return operation;
  }

  private accepted(
    operation: Operation,
    resource: StoredResource | null,
  ): Response {
    return json(
      202,
      { operation, resource },
      {
        "Operation-Location": `${this.url}${PREFIX}/operations/${operation.id}`,
        "Retry-After": "0",
      },
    );
  }

  private platformRoute(req: RecordedRequest): Response {
    const rest = req.path.slice(PREFIX.length);
    const parts = rest.split("/").filter((p) => p !== "");

    if (
      parts[0] === "operations" &&
      parts.length === 2 &&
      req.method === "GET"
    ) {
      return this.pollOperation(parts[1] ?? "");
    }
    if (parts[0] !== "resourceGroups") {
      return apiError(404, "ROUTE_NOT_FOUND", `No route ${req.path}`);
    }
    if (parts.length === 1 && req.method === "GET") {
      const value = [...this.groups.values()].sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      return json(200, { value, nextCursor: null });
    }
    const groupName = parts[1] ?? "";
    if (parts[2] === "providers") return this.resourceRoute(req, parts);
    return this.groupRoute(req, groupName, parts.slice(2));
  }

  private pollOperation(id: string): Response {
    const operation = this.operations.get(id);
    if (operation === undefined) {
      return apiError(404, "OPERATION_NOT_FOUND", `No operation ${id}`);
    }
    const plan = this.opPlans.get(id) ?? [];
    const next = plan.shift();
    if (next !== undefined) {
      const final = FINAL.has(next);
      const error =
        next === "Failed" || next === "Canceled"
          ? (this.opErrors.get(id) ?? {
              code: "OPERATION_CANCELED",
              message: "canceled",
            })
          : null;
      const updated: Operation = {
        ...operation,
        status: next,
        endedAt: final ? "2026-12-01T10:00:05.000Z" : null,
        error,
      };
      this.operations.set(id, updated);
      if (final) this.opEffects.get(id)?.(next);
      return json(200, updated);
    }
    return json(200, operation);
  }

  private groupRoute(
    req: RecordedRequest,
    name: string,
    tail: string[],
  ): Response {
    const group = this.groups.get(name);
    const missing = () =>
      apiError(404, "GROUP_NOT_FOUND", `Resource group ${name} not found`);

    if (tail.length === 0) {
      if (req.method === "GET") return group ? json(200, group) : missing();
      if (req.method === "PUT") {
        if (group && req.headers.get("if-none-match") === "*") {
          return apiError(
            409,
            "RESOURCE_EXISTS",
            `Resource group ${name} already exists`,
          );
        }
        const body = bodyOf(req);
        const tags = isRecord(body) ? asTags(body.tags) : undefined;
        const next: ResourceGroup = {
          id: `/resourceGroups/${name}`,
          name,
          location: "forge",
          tags: tags ?? group?.tags ?? {},
          provisioningState: "Succeeded",
          etag: `W/"${group ? revisionOf(group.etag) + 1 : 1}"`,
          managedBy: null,
          systemData: SYSTEM,
        };
        this.groups.set(name, next);
        return json(group ? 200 : 201, next);
      }
      if (req.method === "DELETE") {
        if (!group) return missing();
        this.groups.delete(name);
        return new Response(null, { status: 204 });
      }
    }

    const [section, level] = tail;
    if (section === "locks") {
      const locks = this.locks.get(name) ?? [];
      if (tail.length === 1 && req.method === "GET") {
        return group ? json(200, { value: locks }) : missing();
      }
      if (
        tail.length === 2 &&
        (level === "CanNotDelete" || level === "ReadOnly")
      ) {
        if (req.method === "PUT") {
          const body = bodyOf(req);
          const notes =
            isRecord(body) && typeof body.notes === "string"
              ? body.notes
              : null;
          const lock: Lock = {
            id: randomUUID(),
            scope: `/resourceGroups/${name}`,
            level,
            notes,
            systemData: SYSTEM,
          };
          this.locks.set(name, [
            ...locks.filter((l) => l.level !== level),
            lock,
          ]);
          return json(201, lock);
        }
        if (req.method === "DELETE") {
          this.locks.set(
            name,
            locks.filter((l) => l.level !== level),
          );
          return new Response(null, { status: 204 });
        }
      }
    }

    if (section === "activity" && req.method === "GET") {
      if (!group) return missing();
      return json(200, {
        value: this.activity.filter((a) => a.group === name),
        nextCursor: null,
      });
    }

    if (section === "resources" && req.method === "GET") {
      if (!group) return missing();
      const source =
        req.query.get("deleted") === "true" ? this.deleted : this.resources;
      const type = req.query.get("type");
      const children = req.query.get("children") === "true";
      const value = [...source.values()]
        .filter((r) => r.group === name)
        .filter((r) => {
          if (type !== null) return r.type === type;
          if (children) return true;
          return (parseResourceId(r.id)?.names.length ?? 1) === 1;
        })
        .sort((a, b) => a.id.localeCompare(b.id));
      return json(200, { value, nextCursor: null });
    }

    if (section === "whatIf" && req.method === "POST") {
      const body = bodyOf(req);
      const result = this.whatIf
        ? this.whatIf(name, body)
        : this.defaultWhatIf(body);
      return json(200, result);
    }

    return apiError(
      404,
      "ROUTE_NOT_FOUND",
      `No route ${req.method} ${req.path}`,
    );
  }

  defaultWhatIf(body: unknown): WhatIfResult {
    const items =
      isRecord(body) && Array.isArray(body.resources) ? body.resources : [];
    const changes: WhatIfChange[] = [];
    for (const item of items) {
      if (!isRecord(item) || typeof item.id !== "string") continue;
      const parsed = parseResourceId(item.id);
      if (parsed === null) continue;
      const existing = this.resources.get(item.id);
      const operation =
        item.operation === "patch" || item.operation === "delete"
          ? item.operation
          : "put";
      const props = isRecord(item.properties) ? item.properties : {};
      const change: WhatIfChange["change"] =
        operation === "delete"
          ? existing
            ? "delete"
            : "noChange"
          : existing
            ? "modify"
            : "create";
      changes.push({
        resourceId: item.id,
        type: parsed.type,
        change,
        operation,
        before: existing
          ? { properties: existing.properties, tags: existing.tags }
          : null,
        after:
          change === "delete"
            ? null
            : { properties: { ...existing?.properties, ...props }, tags: {} },
        diffs: [],
        etag: existing?.etag ?? null,
        execution: "sync",
        confirmationRequired:
          change === "delete" && parsed.type.startsWith("Deniz.Data/"),
        blockedBy: null,
      });
    }
    return summarize(changes);
  }

  private resourceRoute(req: RecordedRequest, parts: string[]): Response {
    let segments = parts.slice(0);
    let action: string | null = null;
    // ["resourceGroups", g, "providers", Provider, seg, name, ...]
    let tail = segments.slice(4);
    if (tail.length % 2 === 1) {
      action = tail[tail.length - 1] ?? null;
      tail = tail.slice(0, -1);
    }
    const idOf = (t: string[]) =>
      `/${[...segments.slice(0, 4), ...t].join("/")}`;
    let id = idOf(tail);
    if (parseResourceId(id) === null && tail.length >= 4) {
      action = tail.slice(-2).join("/") + (action ? `/${action}` : "");
      tail = tail.slice(0, -2);
      id = idOf(tail);
    }
    segments = [];
    const parsed = parseResourceId(id);
    if (parsed === null) {
      return apiError(400, "INVALID_RESOURCE_ID", `Bad id ${id}`);
    }
    const existing = this.resources.get(id);
    const notFound = () =>
      apiError(404, "RESOURCE_NOT_FOUND", `Resource ${id} not found`);
    const etagHeaders = (r: StoredResource) => ({ ETag: r.etag });

    if (action === null) {
      if (req.method === "GET") {
        return existing
          ? json(200, existing, etagHeaders(existing))
          : notFound();
      }
      const ifMatch = req.headers.get("if-match");
      if (ifMatch !== null && existing && existing.etag !== ifMatch) {
        return apiError(409, "ETAG_MISMATCH", `Etag ${ifMatch} is stale`);
      }
      if (req.method === "PUT" || req.method === "PATCH") {
        if (req.method === "PATCH" && !existing) return notFound();
        if (existing && req.headers.get("if-none-match") === "*") {
          return apiError(409, "RESOURCE_EXISTS", `Resource ${id} exists`);
        }
        const body = bodyOf(req);
        const props =
          isRecord(body) && isRecord(body.properties) ? body.properties : {};
        const tags = isRecord(body) ? asTags(body.tags) : undefined;
        const next: StoredResource = {
          id,
          type: parsed.type,
          name: parsed.names[parsed.names.length - 1] ?? "",
          group: parsed.group,
          tags: tags ?? existing?.tags ?? {},
          physicalName: existing?.physicalName ?? null,
          properties: {
            ...(existing?.properties ??
              this.defaults(parsed.type, parsed.names.at(-1) ?? "")),
            ...props,
          },
          provisioningState: "Succeeded",
          provisioningError: null,
          etag: `W/"${existing ? revisionOf(existing.etag) + 1 : 1}"`,
          managedBy: existing?.managedBy ?? null,
          systemData: SYSTEM,
        };
        if (this.asyncWrites) {
          const pending: StoredResource = {
            ...next,
            provisioningState: existing ? "Updating" : "Creating",
          };
          this.resources.set(id, pending);
          const operation = this.startOperation(
            id,
            parsed.group,
            "write",
            (s) => {
              this.resources.set(
                id,
                s === "Succeeded"
                  ? next
                  : { ...pending, provisioningState: "Failed" },
              );
            },
          );
          return this.accepted(operation, pending);
        }
        this.resources.set(id, next);
        return json(existing ? 200 : 201, next, etagHeaders(next));
      }
      if (req.method === "DELETE") {
        if (!existing) return notFound();
        if (this.asyncWrites) {
          const operation = this.startOperation(
            id,
            parsed.group,
            "delete",
            (s) => {
              if (s === "Succeeded") {
                this.resources.delete(id);
                this.deleted.set(id, existing);
              }
            },
          );
          return this.accepted(operation, null);
        }
        this.resources.delete(id);
        this.deleted.set(id, existing);
        return new Response(null, { status: 204 });
      }
    }

    if (action === "recover" && req.method === "POST") {
      const gone = this.deleted.get(id);
      if (!gone) return notFound();
      this.deleted.delete(id);
      this.resources.set(id, gone);
      return json(200, gone, etagHeaders(gone));
    }
    if (action === "purge" && req.method === "POST") {
      if (!this.deleted.has(id)) return notFound();
      if (this.asyncWrites) {
        const operation = this.startOperation(
          id,
          parsed.group,
          "purge",
          (s) => {
            if (s === "Succeeded") this.deleted.delete(id);
          },
        );
        return this.accepted(operation, null);
      }
      this.deleted.delete(id);
      return new Response(null, { status: 204 });
    }
    if (action === "references" && req.method === "GET") {
      return json(200, { value: this.references.get(id) ?? [] });
    }
    if (action === "activity" && req.method === "GET") {
      return json(200, {
        value: this.activity.filter((a) => a.resourceId?.startsWith(id)),
        nextCursor: null,
      });
    }
    return apiError(
      404,
      "ROUTE_NOT_FOUND",
      `No route ${req.method} ${req.path}`,
    );
  }
}

export function summarize(changes: WhatIfChange[]): WhatIfResult {
  const count = (kind: WhatIfChange["change"]) =>
    changes.filter((c) => c.change === kind).length;
  return {
    changes,
    summary: {
      create: count("create"),
      modify: count("modify"),
      delete: count("delete"),
      noChange: count("noChange"),
      blocked: changes.filter((c) => c.blockedBy !== null).length,
    },
  };
}

export interface DzResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type AuthMode = "client" | "session" | "none";

export interface RunOptions {
  auth?: AuthMode;
  env?: Record<string, string | undefined>;
  stdin?: string;
  timeoutMs?: number;
  /** Working directory for dz; the sandbox root when unset. */
  cwd?: string;
  /** Starts dz as the leader of its own process group. */
  detached?: boolean;
  /** Sends stderr to this file, so a test can read it while dz runs. */
  stderrFile?: string;
}

export interface RunningDz {
  readonly pid: number;
  readonly result: Promise<DzResult>;
}

export class Sandbox {
  private constructor(
    readonly root: string,
    readonly home: string,
    readonly configHome: string,
  ) {}

  static async create(): Promise<Sandbox> {
    const root = await mkdtemp(join(tmpdir(), "dz-test-"));
    return new Sandbox(root, join(root, "home"), join(root, "config"));
  }

  get credentialsPath(): string {
    return join(this.configHome, "dz", "credentials.json");
  }

  async dispose(): Promise<void> {
    await rm(this.root, { recursive: true, force: true });
  }

  env(api: FakeApi, options: RunOptions = {}): Record<string, string> {
    const env: Record<string, string | undefined> = {
      PATH: process.env.PATH,
      HOME: this.home,
      XDG_CONFIG_HOME: this.configHome,
      DZ_KEYCHAIN: "0",
      DZ_API_URL: api.url,
      NO_COLOR: "1",
      TERM: "dumb",
    };
    const auth = options.auth ?? "client";
    if (auth === "client") {
      env.DZ_CLIENT_ID = CI_CLIENT_ID;
      env.DZ_CLIENT_SECRET = CI_CLIENT_SECRET;
    } else if (auth === "session") {
      env.DZ_CLIENT_ID = NATIVE_CLIENT_ID;
    }
    Object.assign(env, options.env ?? {});
    const clean: Record<string, string> = {};
    for (const [key, value] of Object.entries(env)) {
      if (value !== undefined) clean[key] = value;
    }
    return clean;
  }

  async run(
    api: FakeApi,
    args: string[],
    options: RunOptions = {},
  ): Promise<DzResult> {
    return await (await this.start(api, args, options)).result;
  }

  /** Starts dz without waiting for it, for tests that act while it runs. */
  async start(
    api: FakeApi,
    args: string[],
    options: RunOptions = {},
  ): Promise<RunningDz> {
    await Bun.write(join(this.home, ".keep"), "");
    const proc = Bun.spawn([process.execPath, DZ_ENTRY, ...args], {
      cwd: options.cwd ?? this.root,
      env: this.env(api, options),
      stdin: options.stdin === undefined ? "ignore" : new Blob([options.stdin]),
      stdout: "pipe",
      stderr:
        options.stderrFile === undefined
          ? "pipe"
          : Bun.file(options.stderrFile),
      detached: options.detached ?? false,
    });
    const timer = setTimeout(
      () => proc.kill("SIGKILL"),
      options.timeoutMs ?? 25_000,
    );
    const readStderr = async (): Promise<string> => {
      if (typeof proc.stderr !== "number" && options.stderrFile === undefined) {
        return await new Response(proc.stderr).text();
      }
      await proc.exited;
      return await Bun.file(options.stderrFile ?? "").text();
    };
    const finish = async (): Promise<DzResult> => {
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        readStderr(),
        proc.exited,
      ]);
      clearTimeout(timer);
      return { exitCode, stdout, stderr };
    };
    return { pid: proc.pid, result: finish() };
  }

  async filesUnder(dir: string): Promise<string[]> {
    try {
      const entries = await readdir(dir, {
        recursive: true,
        withFileTypes: true,
      });
      return entries
        .filter((e) => e.isFile())
        .map((e) => join(e.parentPath, e.name));
    } catch {
      return [];
    }
  }
}

/**
 * A value for DZ_ACCESS_TOKEN_COMMAND: a shell script that counts its runs and
 * prints the token set for that run (the last one once they run out).
 */
export class TokenCommand {
  private constructor(private readonly dir: string) {}

  static async create(
    sandbox: Sandbox,
    tokens: string[],
  ): Promise<TokenCommand> {
    const dir = join(sandbox.root, "token-command");
    await mkdir(dir, { recursive: true });
    const command = new TokenCommand(dir);
    await command.print(tokens);
    await Bun.write(
      join(dir, "token.sh"),
      `cd ${JSON.stringify(dir)} || exit 9
echo run >> runs
if [ -f failure ]; then cat failure; exit 3; fi
n=$(wc -l < runs)
total=$(wc -l < tokens)
if [ "$n" -gt "$total" ]; then n=$total; fi
sed -n "$((n))p" tokens
`,
    );
    return command;
  }

  get line(): string {
    return `sh ${JSON.stringify(join(this.dir, "token.sh"))}`;
  }

  async print(tokens: string[]): Promise<void> {
    await Bun.write(
      join(this.dir, "tokens"),
      tokens.map((token) => `${token}\n`).join(""),
    );
  }

  /** From now on the command prints `stdout` and exits 3. */
  async fail(stdout: string): Promise<void> {
    await Bun.write(join(this.dir, "failure"), stdout);
  }

  async recover(): Promise<void> {
    await rm(join(this.dir, "failure"), { force: true });
  }

  async runs(): Promise<number> {
    const file = Bun.file(join(this.dir, "runs"));
    if (!(await file.exists())) return 0;
    return (await file.text()).split("\n").filter((l) => l !== "").length;
  }
}

/** An access token shaped like the API's, expiring `seconds` from now. */
export function jwtExpiringIn(seconds: number): string {
  const part = (value: unknown) =>
    base64url(Buffer.from(JSON.stringify(value), "utf8"));
  const now = Math.floor(Date.now() / 1000);
  return [
    part({ alg: "EdDSA", typ: "JWT" }),
    part({ sub: "dz", iat: now, exp: now + seconds, jti: randomUUID() }),
    base64url(Buffer.from(randomUUID(), "utf8")),
  ].join(".");
}

export interface LoginRun {
  authorizeUrl: URL;
  result: DzResult;
  code: string;
}

/**
 * Drives `dz login --no-browser`: reads the authorize URL off stderr, then
 * plays the browser by requesting the loopback redirect with a code.
 */
export async function login(
  sandbox: Sandbox,
  api: FakeApi,
  options: {
    wrongState?: boolean;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<LoginRun> {
  const proc = Bun.spawn(
    [process.execPath, DZ_ENTRY, "login", "--no-browser"],
    {
      cwd: sandbox.root,
      env: sandbox.env(api, { auth: "session", env: options.env }),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const timer = setTimeout(() => proc.kill("SIGKILL"), 20_000);
  const decoder = new TextDecoder();
  let stderr = "";
  const state: { found: URL | null; wake: (() => void) | null } = {
    found: null,
    wake: null,
  };
  const reader = proc.stderr.getReader();
  const pump = (async () => {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      stderr += decoder.decode(chunk.value, { stream: true });
      if (state.found === null) {
        const match = /https?:\/\/\S*code_challenge\S*/.exec(stderr);
        if (match) {
          state.found = new URL(match[0]);
          state.wake?.();
        }
      }
    }
    state.wake?.();
  })();
  const stdoutPromise = new Response(proc.stdout).text();
  await new Promise<void>((resolve) => {
    state.wake = resolve;
    if (state.found !== null) resolve();
  });
  const authorizeUrl = state.found;
  if (authorizeUrl === null) {
    await pump;
    clearTimeout(timer);
    throw new Error(`dz login printed no authorize URL; stderr:\n${stderr}`);
  }
  const params = authorizeUrl.searchParams;
  const redirectUri = params.get("redirect_uri") ?? "";
  const code = `code-${randomUUID()}`;
  api.codes.set(code, {
    challenge: params.get("code_challenge") ?? "",
    redirectUri,
    clientId: params.get("client_id") ?? "",
  });
  const callback = new URL(redirectUri);
  callback.searchParams.set("code", code);
  callback.searchParams.set(
    "state",
    options.wrongState ? "not-the-state" : (params.get("state") ?? ""),
  );
  try {
    await (await fetch(callback)).text();
  } catch {
    // The CLI may close its loopback server as soon as it has the code.
  }
  const [exitCode, stdout] = await Promise.all([proc.exited, stdoutPromise]);
  await pump;
  clearTimeout(timer);
  return { authorizeUrl, code, result: { exitCode, stdout, stderr } };
}

export function errorLine(code: string, message: string): string {
  return `error: ${code}: ${message}`;
}

export function only<T>(items: T[]): T {
  if (items.length !== 1) {
    throw new Error(`expected exactly one item, got ${items.length}`);
  }
  const [item] = items;
  if (item === undefined) throw new Error("expected an item");
  return item;
}

/** Every object nested anywhere in a JSON value, the value itself included. */
export function objectsIn(value: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
    } else if (isRecord(node)) {
      found.push(node);
      for (const child of Object.values(node)) visit(child);
    }
  };
  visit(value);
  return found;
}
