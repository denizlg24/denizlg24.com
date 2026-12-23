import { z } from "zod";
import { CliError, messageOf } from "../errors";

export const REFRESH_MARGIN_MS = 30_000;
const UNKNOWN_EXPIRY_MS = 60_000;
const COMMAND_TIMEOUT_MS = 60_000;

/** Where access tokens for the API come from. */
export interface TokenSource {
  /**
   * A token good for at least the refresh margin. `rejected` is a token the
   * API just refused; the source answers with a newer one when it can.
   */
  token(options: { rejected?: string }): Promise<string>;
}

export interface IssuedToken {
  token: string;
  expiresAt: number;
}

/** Caches what `issue` returns until it nears expiry or is rejected. */
export function cachedSource(issue: () => Promise<IssuedToken>): TokenSource {
  let cached: IssuedToken | null = null;
  let inflight: Promise<IssuedToken> | null = null;
  return {
    async token({ rejected }) {
      if (
        cached &&
        cached.token !== rejected &&
        cached.expiresAt - Date.now() > REFRESH_MARGIN_MS
      ) {
        return cached.token;
      }
      inflight ??= issue().finally(() => {
        inflight = null;
      });
      cached = await inflight;
      return cached.token;
    },
  };
}

const claimsSchema = z.object({ exp: z.number() });

function jwtExpiry(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = claimsSchema.safeParse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
    return claims.success ? claims.data.exp * 1000 : null;
  } catch {
    return null;
  }
}

async function runTokenCommand(command: string): Promise<IssuedToken> {
  let stdout: string;
  let code: number;
  try {
    const child = Bun.spawn(["/bin/sh", "-c", command], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "inherit",
      timeout: COMMAND_TIMEOUT_MS,
      // Out of the terminal's process group: a Ctrl-C must not kill the
      // refresh that tofu still needs to release its state lock.
      detached: true,
    });
    [stdout, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
  } catch (error) {
    throw new CliError("TOKEN_COMMAND_FAILED", messageOf(error));
  }
  // The output is never quoted back: it may hold a credential.
  if (code !== 0) {
    throw new CliError(
      "TOKEN_COMMAND_FAILED",
      `DZ_ACCESS_TOKEN_COMMAND exited with ${code}`,
    );
  }
  const token = stdout.trim();
  if (!token || /\s/.test(token)) {
    throw new CliError(
      "TOKEN_COMMAND_FAILED",
      "DZ_ACCESS_TOKEN_COMMAND must print exactly one token",
    );
  }
  return {
    token,
    expiresAt:
      jwtExpiry(token) ?? Date.now() + REFRESH_MARGIN_MS + UNKNOWN_EXPIRY_MS,
  };
}

export function commandSource(command: string): TokenSource {
  return cachedSource(() => runTokenCommand(command));
}
