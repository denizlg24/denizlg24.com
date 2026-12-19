import { createHash, randomBytes } from "node:crypto";

import type { Database } from "@repo/cloud-core";
import {
  recordActivity,
  resolveSiteContainer,
} from "@repo/cloud-core/platform";
import {
  CONSOLE_SUBPROTOCOL,
  CONSOLE_TICKET_SUBPROTOCOL_PREFIX,
  CONSOLE_TICKET_TTL_SECONDS,
  type ConsoleTicket,
  type ConsoleTicketRequest,
  formatResourceId,
  type ParsedResourceId,
  PLATFORM_API_PREFIX,
} from "@repo/schemas/platform";
import type { Server } from "bun";

import { isCloudAuthTrustedOrigin } from "../auth/better-auth";
import type { DeployAgentProxy } from "../deploy/proxy";
import type { TerminalProxySocketData } from "../terminal/proxy";

const OPEN_ACTION = "Deniz.Web/sites/console:open";
const CLOSE_ACTION = "Deniz.Web/sites/console:close";

export interface ConsoleTicketBinding {
  userId: string;
  siteId: string;
  deploymentId: string;
  containerId: string;
  command: string[] | undefined;
  cols: number | undefined;
  rows: number | undefined;
}

interface StoredTicket extends ConsoleTicketBinding {
  expiresAt: number;
}

export class ConsoleTicketLimitError extends Error {
  constructor() {
    super("Too many outstanding console tickets");
    this.name = "ConsoleTicketLimitError";
  }
}

export interface ConsoleTicketStoreOptions {
  ttlMs?: number;
  maxOutstanding?: number;
  maxPerUser?: number;
  now?: () => number;
}

/**
 * Opaque random tickets held in this process, not signed tokens: single use is
 * then "deleted on first read", with nothing to replay-guard and nothing to
 * forge. A restart drops outstanding tickets, which live 30 seconds anyway.
 * Only the SHA-256 of a ticket is kept.
 */
export class ConsoleTicketStore {
  readonly #tickets = new Map<string, StoredTicket>();
  readonly #ttlMs: number;
  readonly #maxOutstanding: number;
  readonly #maxPerUser: number;
  readonly #now: () => number;

  constructor(options: ConsoleTicketStoreOptions = {}) {
    this.#ttlMs = options.ttlMs ?? CONSOLE_TICKET_TTL_SECONDS * 1_000;
    this.#maxOutstanding = options.maxOutstanding ?? 64;
    this.#maxPerUser = options.maxPerUser ?? 8;
    this.#now = options.now ?? Date.now;
  }

  static #key(ticket: string): string {
    return createHash("sha256").update(ticket).digest("hex");
  }

  #sweep(): void {
    const now = this.#now();
    for (const [key, stored] of this.#tickets) {
      if (stored.expiresAt <= now) this.#tickets.delete(key);
    }
  }

  mint(binding: ConsoleTicketBinding): { ticket: string; expiresAt: Date } {
    this.#sweep();
    const mine = [...this.#tickets.values()].filter(
      (stored) => stored.userId === binding.userId,
    ).length;
    if (
      this.#tickets.size >= this.#maxOutstanding ||
      mine >= this.#maxPerUser
    ) {
      throw new ConsoleTicketLimitError();
    }
    const ticket = randomBytes(32).toString("base64url");
    const expiresAt = this.#now() + this.#ttlMs;
    this.#tickets.set(ConsoleTicketStore.#key(ticket), {
      ...binding,
      expiresAt,
    });
    return { ticket, expiresAt: new Date(expiresAt) };
  }

  /** Removes the ticket whether or not it is still valid. */
  consume(ticket: string): ConsoleTicketBinding | null {
    const key = ConsoleTicketStore.#key(ticket);
    const stored = this.#tickets.get(key);
    if (!stored) return null;
    this.#tickets.delete(key);
    if (stored.expiresAt <= this.#now()) return null;
    const { expiresAt: _expiresAt, ...binding } = stored;
    return binding;
  }
}

export interface ConsoleServiceOptions {
  db: Database;
  agent: DeployAgentProxy;
  /** The API's own public base URL, which the browser opens the socket against. */
  publicBaseUrl: string;
  tickets?: ConsoleTicketStore;
  maxSessions?: number;
  maxSessionsPerUser?: number;
  isTrustedOrigin?: (origin: string) => boolean;
}

function refusal(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function ticketFromProtocols(header: string | null): string | null {
  if (!header) return null;
  const offered = header.split(",").map((value) => value.trim());
  if (!offered.includes(CONSOLE_SUBPROTOCOL)) return null;
  const entry = offered.find((value) =>
    value.startsWith(CONSOLE_TICKET_SUBPROTOCOL_PREFIX),
  );
  const ticket = entry?.slice(CONSOLE_TICKET_SUBPROTOCOL_PREFIX.length);
  return ticket ? ticket : null;
}

export class ConsoleService {
  readonly tickets: ConsoleTicketStore;
  readonly #options: ConsoleServiceOptions;
  readonly #sessionsByUser = new Map<string, number>();
  #sessions = 0;

  constructor(options: ConsoleServiceOptions) {
    this.#options = options;
    this.tickets = options.tickets ?? new ConsoleTicketStore();
  }

  get agent(): DeployAgentProxy {
    return this.#options.agent;
  }

  #isTrustedOrigin(origin: string): boolean {
    return (this.#options.isTrustedOrigin ?? isCloudAuthTrustedOrigin)(origin);
  }

  /** A request that names an origin must name a trusted one; no origin is a non-browser client. */
  originAllowed(request: Request): boolean {
    const origin = request.headers.get("origin");
    return origin === null || this.#isTrustedOrigin(origin);
  }

  async mint(
    userId: string,
    siteId: ParsedResourceId,
    request: ConsoleTicketRequest,
  ): Promise<ConsoleTicket> {
    const container = await resolveSiteContainer(
      this.#options.db,
      siteId,
      request.deploymentId,
    );
    const { ticket, expiresAt } = this.tickets.mint({
      userId,
      siteId: formatResourceId(siteId),
      deploymentId: container.id,
      containerId: container.containerId,
      command: request.command,
      cols: request.cols,
      rows: request.rows,
    });
    return {
      ticket,
      wsUrl: this.websocketUrl(siteId),
      expiresAt: expiresAt.toISOString(),
      containerId: container.containerId,
      deploymentId: container.id,
    };
  }

  websocketUrl(siteId: ParsedResourceId): string {
    const url = new URL(
      `${PLATFORM_API_PREFIX}${formatResourceId(siteId)}/console`,
      this.#options.publicBaseUrl,
    );
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    return url.toString();
  }

  #acquire(userId: string): (() => void) | null {
    const perUser = this.#sessionsByUser.get(userId) ?? 0;
    if (
      this.#sessions >= (this.#options.maxSessions ?? 16) ||
      perUser >= (this.#options.maxSessionsPerUser ?? 4)
    ) {
      return null;
    }
    this.#sessions += 1;
    this.#sessionsByUser.set(userId, perUser + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.#sessions -= 1;
      const next = (this.#sessionsByUser.get(userId) ?? 1) - 1;
      if (next <= 0) this.#sessionsByUser.delete(userId);
      else this.#sessionsByUser.set(userId, next);
    };
  }

  async #audit(
    action: string,
    binding: ConsoleTicketBinding,
    group: string,
  ): Promise<void> {
    await recordActivity(this.#options.db, {
      caller: "portal",
      action,
      resourceId: binding.siteId,
      group,
      beforeEtag: null,
      afterEtag: null,
      operationId: null,
    });
  }

  /**
   * Authenticates the upgrade by origin and ticket, audits the start, then
   * hands the socket to the byte proxy. The ticket travels in
   * `Sec-WebSocket-Protocol`, never the URL, so no access log can hold it.
   * Returns undefined when the socket was upgraded.
   */
  async upgrade(
    request: Request,
    server: Server<TerminalProxySocketData>,
    siteId: ParsedResourceId,
  ): Promise<Response | undefined> {
    if (
      !this.originAllowed(request) ||
      request.headers.get("origin") === null
    ) {
      return refusal(403, "ORIGIN_FORBIDDEN", "Origin is not allowed");
    }
    const ticket = ticketFromProtocols(
      request.headers.get("sec-websocket-protocol"),
    );
    if (!ticket) {
      return refusal(
        401,
        "CONSOLE_TICKET_REQUIRED",
        "A console ticket is required",
      );
    }
    const binding = this.tickets.consume(ticket);
    if (!binding || binding.siteId !== formatResourceId(siteId)) {
      return refusal(
        401,
        "CONSOLE_TICKET_INVALID",
        "Invalid, expired or already used console ticket",
      );
    }
    const release = this.#acquire(binding.userId);
    if (!release) {
      return refusal(
        429,
        "TOO_MANY_SESSIONS",
        "Too many open console sessions",
      );
    }
    try {
      await this.#audit(OPEN_ACTION, binding, siteId.group);
    } catch (error) {
      release();
      console.error("Console audit failed; refusing the session", error);
      return refusal(
        503,
        "AUDIT_UNAVAILABLE",
        "The session could not be recorded",
      );
    }

    const query = new URLSearchParams();
    query.set("deployment", binding.deploymentId);
    for (const part of binding.command ?? []) query.append("command", part);
    if (binding.cols !== undefined) query.set("cols", String(binding.cols));
    if (binding.rows !== undefined) query.set("rows", String(binding.rows));
    const target = this.#options.agent.websocketTarget(
      `/containers/${encodeURIComponent(binding.containerId)}/exec?${query}`,
    );

    const onClose = (): void => {
      release();
      this.#audit(CLOSE_ACTION, binding, siteId.group).catch((error) =>
        console.error("Console close audit failed", error),
      );
    };
    const upgraded = server.upgrade(request, {
      headers: { "Sec-WebSocket-Protocol": CONSOLE_SUBPROTOCOL },
      data: {
        gatewayUrl: target.url,
        upstreamHeaders: target.headers,
        onClose,
        pending: [],
        pendingBytes: 0,
        upstreamPaused: false,
      },
    });
    if (upgraded) return undefined;
    onClose();
    return refusal(
      426,
      "WEBSOCKET_UPGRADE_REQUIRED",
      "A WebSocket upgrade is required",
    );
  }
}
