import type { Database } from "@repo/cloud-core";
import { notificationEvents } from "@repo/cloud-core/db/schema";
import { disabledNotificationChannels } from "@repo/cloud-core/ops";
import {
  NOTIFICATION_COOLDOWN_MINUTES,
  type NotificationChannel,
  type NotificationDelivery,
  type NotificationPayload,
  type NotificationType,
} from "@repo/schemas/cloud";
import { eq, sql } from "drizzle-orm";

/**
 * Only the shape these notifiers call. Bun's `typeof fetch` also carries
 * `preconnect`, which a stub has no reason to implement.
 */
export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface Notifier {
  readonly channel: NotificationChannel;
  readonly enabled: boolean;
  /** Where it delivers, redacted to a host or a masked address; null when unconfigured. */
  readonly target?: string | null;
  send(payload: NotificationPayload): Promise<boolean>;
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

function maskAddress(address: string | undefined): string | null {
  if (!address) return null;
  const at = address.lastIndexOf("@");
  if (at < 1) return "***";
  return `${address[0]}***${address.slice(at)}`;
}

function plainText(payload: NotificationPayload): string {
  const lines = [payload.message];
  if (payload.details) {
    for (const [key, value] of Object.entries(payload.details)) {
      lines.push(`${key}: ${value}`);
    }
  }
  if (payload.url) lines.push(payload.url);
  return lines.join("\n");
}

export class WebhookNotifier implements Notifier {
  readonly channel = "webhook" as const;

  constructor(
    private readonly webhookUrl: string | undefined,
    private readonly fetchImplementation: FetchLike = fetch,
  ) {}

  get enabled(): boolean {
    return Boolean(this.webhookUrl);
  }

  get target(): string | null {
    return hostOf(this.webhookUrl);
  }

  async send(payload: NotificationPayload): Promise<boolean> {
    if (!this.webhookUrl) return false;
    const response = await this.fetchImplementation(this.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...payload,
        // Slack incoming webhooks render `text` and ignore everything else; the
        // structured fields stay for any other webhook consumer.
        text: `${payload.title}\n${plainText(payload)}`,
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Notification webhook returned HTTP ${response.status}`);
    }
    return true;
  }
}

export interface MobileNotifierOptions {
  /** web's `POST /api/mobile/notify`. */
  url: string | undefined;
  /** `MOBILE_NOTIFY_TOKEN`, equal on api and web. */
  token: string | undefined;
  fetchImplementation?: FetchLike;
}

/**
 * The dashboard iPhone app, through web, which holds the APNs key and each
 * phone's toggles. Only the title and a one-line headline travel: the
 * message and details are for email, not a lock screen.
 */
export class MobileNotifier implements Notifier {
  readonly channel = "mobile" as const;
  private readonly fetchImplementation: FetchLike;

  constructor(private readonly options: MobileNotifierOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  get enabled(): boolean {
    return Boolean(this.options.url && this.options.token);
  }

  get target(): string | null {
    return this.enabled ? hostOf(this.options.url) : null;
  }

  async send(payload: NotificationPayload): Promise<boolean> {
    const { url, token } = this.options;
    if (!url || !token) return false;
    const headline = payload.message.split("\n").find((line) => line.trim());
    const response = await this.fetchImplementation(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        cloudType: payload.type,
        title: payload.title.slice(0, 200),
        ...(headline ? { body: headline.trim().slice(0, 300) } : {}),
        dedupeKey: `${payload.type}:${payload.subjectKey}`.slice(0, 255),
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      throw new Error(`Mobile notify returned HTTP ${response.status}`);
    }
    const result = (await response.json().catch(() => null)) as {
      sent?: unknown;
    } | null;
    return typeof result?.sent === "number" ? result.sent > 0 : true;
  }
}

export interface EmailNotifierOptions {
  apiKey: string | undefined;
  from: string | undefined;
  to: string | undefined;
  fetchImplementation?: FetchLike;
}

const RESEND_ENDPOINT = "https://api.resend.com/emails";

const SEVERITY_PREFIX = {
  info: "",
  warn: "[warn] ",
  error: "[alert] ",
} as const;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function htmlBody(payload: NotificationPayload): string {
  const rows = Object.entries(payload.details ?? {})
    .map(
      ([key, value]) =>
        `<tr><td style="padding:2px 12px 2px 0;color:#666">${escapeHtml(key)}</td><td style="font-family:ui-monospace,monospace">${escapeHtml(value)}</td></tr>`,
    )
    .join("");
  return [
    `<h2 style="margin:0 0 12px;font-size:16px">${escapeHtml(payload.title)}</h2>`,
    `<pre style="margin:0 0 12px;white-space:pre-wrap;font-family:ui-monospace,monospace;font-size:13px">${escapeHtml(payload.message)}</pre>`,
    rows ? `<table style="font-size:13px">${rows}</table>` : "",
    payload.url
      ? `<p style="margin:12px 0 0"><a href="${escapeHtml(payload.url)}">${escapeHtml(payload.url)}</a></p>`
      : "",
  ].join("");
}

/**
 * Resend over plain fetch — the Pi API is Bun/Hono, and adding an SDK (or
 * nodemailer plus SMTP credentials on the host) for one POST is not worth the
 * dependency.
 */
export class EmailNotifier implements Notifier {
  readonly channel = "email" as const;
  private readonly fetchImplementation: FetchLike;

  constructor(private readonly options: EmailNotifierOptions) {
    this.fetchImplementation = options.fetchImplementation ?? fetch;
  }

  get enabled(): boolean {
    return Boolean(this.options.apiKey && this.options.from && this.options.to);
  }

  get target(): string | null {
    return this.enabled ? maskAddress(this.options.to) : null;
  }

  async send(payload: NotificationPayload): Promise<boolean> {
    const { apiKey, from, to } = this.options;
    if (!apiKey || !from || !to) return false;
    const response = await this.fetchImplementation(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: `${SEVERITY_PREFIX[payload.severity]}${payload.title}`,
        text: plainText(payload),
        html: htmlBody(payload),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => "");
      throw new Error(
        `Resend returned HTTP ${response.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`,
      );
    }
    return true;
  }
}

/**
 * Cooldown bookkeeping, injected so the fan-out logic is testable without
 * standing up Postgres.
 */
export interface NotificationClaimStore {
  /** Records the sighting and reports whether the cooldown has elapsed. */
  claim(
    eventKey: string,
    payload: NotificationPayload,
    now: Date,
    cooldownMs: number,
  ): Promise<boolean>;
  markSent(eventKey: string, now: Date): Promise<void>;
}

/** Which channels the owner has switched off for a type. */
export interface NotificationPreferenceStore {
  disabledChannels(
    type: NotificationType,
  ): Promise<readonly NotificationChannel[]>;
}

export interface NotificationDispatcherOptions {
  claims: NotificationClaimStore;
  notifiers: readonly Notifier[];
  preferences?: NotificationPreferenceStore;
  /** Overridable so tests do not depend on the wall clock. */
  now?: () => Date;
}

export interface DispatchResult {
  suppressed: boolean;
  deliveries: NotificationDelivery[];
}

/**
 * Fans a payload out to every enabled channel, with the cooldown held in
 * Postgres rather than in memory. The in-memory Map this replaces meant a
 * redeploy mid-incident replayed every alert that had already gone out.
 */
export class NotificationDispatcher {
  private readonly claims: NotificationClaimStore;
  private readonly notifiers: readonly Notifier[];
  private readonly preferences: NotificationPreferenceStore | undefined;
  private readonly now: () => Date;

  constructor(options: NotificationDispatcherOptions) {
    this.claims = options.claims;
    this.notifiers = options.notifiers;
    this.preferences = options.preferences;
    this.now = options.now ?? (() => new Date());
  }

  get enabled(): boolean {
    return this.notifiers.some((notifier) => notifier.enabled);
  }

  get channels(): readonly NotificationChannel[] {
    return this.notifiers
      .filter((notifier) => notifier.enabled)
      .map((notifier) => notifier.channel);
  }

  get channelStatuses(): readonly {
    channel: NotificationChannel;
    configured: boolean;
    target: string | null;
  }[] {
    return this.notifiers.map((notifier) => ({
      channel: notifier.channel,
      configured: notifier.enabled,
      target: notifier.target ?? null,
    }));
  }

  /**
   * A failed lookup delivers everywhere: losing an alert to a preference
   * outage is worse than sending one the owner muted.
   */
  private async mutedChannels(
    type: NotificationType,
    force: boolean | undefined,
  ): Promise<readonly NotificationChannel[]> {
    if (force === true || !this.preferences) return [];
    try {
      return await this.preferences.disabledChannels(type);
    } catch (error) {
      console.error("[notifications] preference lookup failed", error);
      return [];
    }
  }

  async dispatch(
    payload: NotificationPayload,
    options: {
      cooldownMinutes?: number;
      force?: boolean;
      /** Restricts delivery; the event is still recorded. Omitted: all channels. */
      channels?: readonly NotificationChannel[];
    } = {},
  ): Promise<DispatchResult> {
    const eventKey = `${payload.type}:${payload.subjectKey}`;
    const now = this.now();
    const cooldownMs =
      (options.cooldownMinutes ?? NOTIFICATION_COOLDOWN_MINUTES[payload.type]) *
      60_000;

    const claimed = await this.claims.claim(
      eventKey,
      payload,
      now,
      options.force === true ? 0 : cooldownMs,
    );
    if (!claimed) {
      return { suppressed: true, deliveries: [] };
    }

    const muted = await this.mutedChannels(payload.type, options.force);
    const deliveries = await Promise.all(
      this.notifiers.map(async (notifier): Promise<NotificationDelivery> => {
        const selected =
          (!options.channels || options.channels.includes(notifier.channel)) &&
          !muted.includes(notifier.channel);
        if (!notifier.enabled || !selected) {
          return {
            channel: notifier.channel,
            enabled: notifier.enabled && selected,
            sent: false,
            error: null,
          };
        }
        try {
          const sent = await notifier.send(payload);
          return {
            channel: notifier.channel,
            enabled: true,
            sent,
            error: null,
          };
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          console.error(
            `[notifications] ${notifier.channel} delivery failed`,
            error,
          );
          return {
            channel: notifier.channel,
            enabled: true,
            sent: false,
            error: message,
          };
        }
      }),
    );

    if (deliveries.some((delivery) => delivery.sent)) {
      await this.claims.markSent(eventKey, now).catch((error) => {
        console.error("[notifications] Failed to record send", error);
      });
    }

    return { suppressed: false, deliveries };
  }
}

export function databasePreferenceStore(
  db: Database,
): NotificationPreferenceStore {
  return {
    disabledChannels: (type) => disabledNotificationChannels(db, type),
  };
}

/**
 * `last_sent_at` is advanced only once a channel has accepted the message, not
 * when the claim is taken. Claiming optimistically would be atomic, but a
 * transient Resend outage would then silence the event for its whole cooldown —
 * and with one scheduler in one container there is no concurrent writer for
 * atomicity to protect against.
 */
export function databaseClaimStore(db: Database): NotificationClaimStore {
  return {
    async claim(eventKey, payload, now, cooldownMs) {
      const cutoff = new Date(now.getTime() - cooldownMs);
      const rows = await db
        .insert(notificationEvents)
        .values({
          eventKey,
          type: payload.type,
          severity: payload.severity,
          firstSeenAt: now,
          lastSeenAt: now,
          lastPayload: payload,
        })
        .onConflictDoUpdate({
          target: notificationEvents.eventKey,
          set: {
            lastSeenAt: now,
            severity: payload.severity,
            lastPayload: payload,
            suppressedCount: sql`
              CASE
                WHEN ${notificationEvents.lastSentAt} IS NULL
                  OR ${notificationEvents.lastSentAt} <= ${cutoff.toISOString()}::timestamptz
                THEN ${notificationEvents.suppressedCount}
                ELSE ${notificationEvents.suppressedCount} + 1
              END
            `,
          },
        })
        .returning({ lastSentAt: notificationEvents.lastSentAt });

      const lastSentAt = rows[0]?.lastSentAt ?? null;
      return lastSentAt === null || lastSentAt.getTime() <= cutoff.getTime();
    },

    async markSent(eventKey, now) {
      await db
        .update(notificationEvents)
        .set({
          lastSentAt: now,
          sendCount: sql`${notificationEvents.sendCount} + 1`,
        })
        .where(eq(notificationEvents.eventKey, eventKey));
    },
  };
}
