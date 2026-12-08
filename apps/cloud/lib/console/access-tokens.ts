import {
  type AccessToken,
  type AccessTokenScope,
  type CreateAccessTokenRequest,
  createAccessTokenRequestSchema,
} from "@repo/schemas/platform";

const DAY = 24 * 60 * 60 * 1000;
/** Inside this window an active token reads as expiring. */
export const EXPIRING_WITHIN_DAYS = 7;

export const EXPIRY_PRESETS = [
  "7",
  "30",
  "90",
  "365",
  "never",
  "custom",
] as const;
export type ExpiryPreset = (typeof EXPIRY_PRESETS)[number];

export const EXPIRY_PRESET_LABEL: Record<ExpiryPreset, string> = {
  "7": "7 days",
  "30": "30 days",
  "90": "90 days",
  "365": "1 year",
  never: "No expiry",
  custom: "Custom",
};

export type TokenStatus = "active" | "expiring" | "expired";

function parseTime(iso: string): number | null {
  const time = Date.parse(iso);
  return Number.isNaN(time) ? null : time;
}

/**
 * `expired` once `expiresAt` is at or before `now`; `expiring` when it falls
 * within `EXPIRING_WITHIN_DAYS`; `active` otherwise, including no expiry or an
 * unparseable date.
 */
export function tokenStatus(
  token: Pick<AccessToken, "expiresAt">,
  now: number,
): TokenStatus {
  if (token.expiresAt === null) return "active";
  const at = parseTime(token.expiresAt);
  if (at === null) return "active";
  if (at <= now) return "expired";
  return at - now <= EXPIRING_WITHIN_DAYS * DAY ? "expiring" : "active";
}

function absoluteDate(time: number, now: number): string {
  const sameYear = new Date(time).getFullYear() === new Date(now).getFullYear();
  return new Date(time).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  });
}

/**
 * The expiry column: `Never`; `Expired` for a past date; `in 3d` / `in 5h` /
 * `in 12m` inside the expiring window; otherwise an absolute `Mar 3` (with the
 * year when it is not `now`'s year). `—` for an unparseable date.
 */
export function formatExpiry(expiresAt: string | null, now: number): string {
  if (expiresAt === null) return "Never";
  const at = parseTime(expiresAt);
  if (at === null) return "—";
  const left = at - now;
  if (left <= 0) return "Expired";
  if (left > EXPIRING_WITHIN_DAYS * DAY) return absoluteDate(at, now);
  if (left >= DAY) return `in ${Math.floor(left / DAY)}d`;
  const hours = Math.floor(left / (60 * 60 * 1000));
  if (hours >= 1) return `in ${hours}h`;
  return `in ${Math.max(1, Math.floor(left / 60_000))}m`;
}

/** The date a token created at `now` with `days` would expire, as shown beside the field. */
export function previewExpiry(days: number | null, now: number): string {
  if (days === null) return "Never expires";
  return `Expires ${absoluteDate(now + days * DAY, now)}`;
}

export interface TokenDraft {
  name: string;
  scope: AccessTokenScope;
  preset: ExpiryPreset;
  /** The custom field's raw text; read only when `preset` is `custom`. */
  customDays: string;
}

export const EMPTY_DRAFT: TokenDraft = {
  name: "",
  scope: "read",
  preset: "90",
  customDays: "",
};

/** `null` for `never`; a number for a preset; for `custom` the parsed text, `NaN` when it is not a whole number. */
export function draftExpiryDays(draft: TokenDraft): number | null {
  if (draft.preset === "never") return null;
  if (draft.preset !== "custom") return Number(draft.preset);
  const text = draft.customDays.trim();
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

export interface DraftValidation {
  request: CreateAccessTokenRequest | null;
  errors: Partial<Record<"name" | "expiresInDays", string>>;
  /** Non-blocking: the API accepts duplicate names. */
  nameInUse: boolean;
}

/**
 * Runs the draft through the API's own request schema. Errors name the field
 * that failed with one terse message; `request` is the trimmed body to send,
 * present only when there are no errors.
 */
export function validateDraft(
  draft: TokenDraft,
  existingNames: readonly string[],
): DraftValidation {
  const days = draftExpiryDays(draft);
  const errors: DraftValidation["errors"] = {};
  const parsed = createAccessTokenRequestSchema.safeParse({
    name: draft.name,
    scope: draft.scope,
    expiresInDays: days,
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const field = issue.path[0];
      if (field === "name" && !errors.name) {
        errors.name =
          draft.name.trim() === "" ? "Required" : "64 characters at most";
      } else if (field === "expiresInDays" && !errors.expiresInDays) {
        errors.expiresInDays =
          draft.customDays.trim() === "" ? "Required" : "1–3650 days";
      }
    }
  }
  const trimmed = draft.name.trim().toLowerCase();
  const nameInUse =
    trimmed !== "" &&
    existingNames.some((name) => name.trim().toLowerCase() === trimmed);
  return {
    request: parsed.success ? parsed.data : null,
    errors,
    nameInUse,
  };
}

/** The shell line the Terraform provider and `dz tofu` read. */
export function tokenEnvLine(apiUrl: string, token: string): string {
  return `export DENIZ_API_URL=${apiUrl} DENIZ_TOKEN=${token}`;
}

export function tokenCurlLine(apiUrl: string, token: string): string {
  return `curl -H "Authorization: Bearer ${token}" ${apiUrl}/platform/v1/resourceGroups`;
}

export const TOKEN_SORT_KEYS = ["name", "created", "used", "expires"] as const;
export type TokenSortKey = (typeof TOKEN_SORT_KEYS)[number];

/** Sort value for `sortRows`; timestamps as numbers, missing ones as `null` (sorted last). */
export function tokenSortValue(
  token: AccessToken,
  key: TokenSortKey,
): string | number | null {
  switch (key) {
    case "name":
      return token.name.toLowerCase();
    case "created":
      return parseTime(token.createdAt);
    case "used":
      return token.lastUsedAt === null ? null : parseTime(token.lastUsedAt);
    case "expires":
      return token.expiresAt === null ? null : parseTime(token.expiresAt);
  }
}
