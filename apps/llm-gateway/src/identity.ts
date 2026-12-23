import {
  asObject,
  asString,
  cleanObject,
  cleanText,
  type JsonObject,
  parseJson,
} from "./json";

const ID_LENGTH = 200;
const USER_AGENT_LENGTH = 300;
const TAG_COUNT = 20;
const TAG_LENGTH = 40;
const METADATA_BYTES = 16 * 1024;

// The session column is indexed, and an oversized value fails the whole write.
function cut(value: string | null | undefined, length: number): string | null {
  return value ? cleanText(value.slice(0, length)) : null;
}

function sessionOfUserId(userId: string | undefined): string | undefined {
  if (!userId) return undefined;
  const parsed = userId.startsWith("{") ? parseJson(userId) : undefined;
  if (parsed !== undefined) return asString(asObject(parsed)?.session_id);
  return /_session_([0-9a-fA-F-]{36})$/.exec(userId)?.[1];
}

function storable(metadata: JsonObject | undefined): JsonObject | null {
  if (!metadata) return null;
  return Buffer.byteLength(JSON.stringify(metadata)) > METADATA_BYTES
    ? null
    : cleanObject(metadata);
}

export function identify(
  body: JsonObject,
  headers: Headers,
  keyTags: string[],
) {
  const metadata = asObject(body.metadata);
  const metadataUser = asString(metadata?.user_id);
  const header = (name: string) => headers.get(name) || undefined;
  const tags = (headers.get("x-tags") ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .concat(keyTags)
    .filter(Boolean)
    .map((tag) => cleanText(tag.slice(0, TAG_LENGTH)));
  return {
    sessionId: cut(
      header("x-session-id") ??
        asString(metadata?.session_id) ??
        header("session_id") ??
        asString(body.prompt_cache_key) ??
        sessionOfUserId(metadataUser),
      ID_LENGTH,
    ),
    userId: cut(
      header("x-user-id") ?? asString(body.user) ?? metadataUser,
      ID_LENGTH,
    ),
    metadata: storable(metadata),
    tags: [...new Set(tags)].slice(0, TAG_COUNT),
    userAgent: cut(headers.get("user-agent"), USER_AGENT_LENGTH),
  };
}
