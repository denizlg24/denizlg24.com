import { randomUUID } from "node:crypto";
import {
  GITHUB_TOKEN_EXCHANGE_PATH,
  type GithubTokenProfile,
  type GithubTokenResponse,
  githubTokenRequestSchema,
} from "@repo/schemas/platform";

import {
  apiError,
  type FakeApi,
  json,
  jwtExpiringIn,
  parseJson,
  type RecordedRequest,
} from "./harness";

export const REQUEST_TOKEN = "gh-request-token";
const MASK = "::add-mask::";

export interface IdTokenRequest {
  method: string;
  url: URL;
  authorization: string | null;
}

/**
 * A GitHub Actions job with `id-token: write`: its ID token endpoint, and the
 * platform's exchange on the fake API. Like the real one, the exchange takes
 * each ID token once.
 */
export class GithubActions {
  idTokenRequests: IdTokenRequest[] = [];
  exchanges: RecordedRequest[] = [];
  idTokens: string[] = [];
  accessTokens: string[] = [];
  /** Lifetime of the next access tokens, in seconds. */
  expiresIn = 900;
  answerIdToken: (() => Response) | null = null;
  /** Answers instead of the exchange; null falls through to it. */
  answerExchange:
    | ((idToken: string) => Response | null | Promise<Response | null>)
    | null = null;
  private readonly spent = new Set<string>();
  private readonly server: ReturnType<typeof Bun.serve>;

  constructor(private readonly api: FakeApi) {
    this.server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => this.idToken(request),
    });
    api.onOpen("POST", GITHUB_TOKEN_EXCHANGE_PATH, (req) => this.exchange(req));
  }

  get url(): string {
    return `http://127.0.0.1:${this.server.port}`;
  }

  stop(): void {
    this.server.stop(true);
  }

  env(
    profile: GithubTokenProfile = "plan",
    workspace = "web",
  ): Record<string, string> {
    return {
      ACTIONS_ID_TOKEN_REQUEST_URL: `${this.url}/idtoken/job-1?api-version=2.0`,
      ACTIONS_ID_TOKEN_REQUEST_TOKEN: REQUEST_TOKEN,
      DZ_GITHUB_PROFILE: profile,
      DZ_GITHUB_WORKSPACE: workspace,
    };
  }

  /** What a successful exchange answers. */
  grant(
    profile: GithubTokenProfile = "plan",
    workspace = "web",
  ): GithubTokenResponse {
    return {
      accessToken: `dzg_${randomUUID().replaceAll("-", "")}`,
      tokenType: "Bearer",
      expiresIn: this.expiresIn,
      expiresAt: new Date(Date.now() + this.expiresIn * 1000).toISOString(),
      profile,
      workspace,
      site: `/resourceGroups/prod/providers/Deniz.Web/sites/${workspace}`,
      stateAddress: `/platform/v1/tfstate/${workspace}`,
    };
  }

  private idToken(request: Request): Response {
    this.idTokenRequests.push({
      method: request.method,
      url: new URL(request.url),
      authorization: request.headers.get("authorization"),
    });
    if (this.answerIdToken !== null) return this.answerIdToken();
    const value = jwtExpiringIn(300);
    this.idTokens.push(value);
    return json(200, { count: value.length, value });
  }

  private async exchange(req: RecordedRequest): Promise<Response> {
    this.exchanges.push(req);
    const parsed = githubTokenRequestSchema.safeParse(parseJson(req.body));
    if (!parsed.success) {
      return apiError(400, "INVALID_INPUT", "Not an exchange request");
    }
    const { token, profile, workspace } = parsed.data;
    const custom = await this.answerExchange?.(token);
    if (custom) return custom;
    if (!this.idTokens.includes(token)) {
      return apiError(401, "INVALID_OIDC_TOKEN", "Not a token of this job");
    }
    if (this.spent.has(token)) {
      return apiError(409, "OIDC_TOKEN_REPLAYED", "Already exchanged");
    }
    this.spent.add(token);
    const body = this.grant(profile, workspace);
    this.accessTokens.push(body.accessToken);
    this.api.validTokens.add(body.accessToken);
    return json(200, body);
  }
}

export function maskLine(token: string): string {
  return `${MASK}${token}`;
}

export function maskLines(stderr: string): string[] {
  return stderr.split("\n").filter((line) => line.startsWith(MASK));
}

/** `text` without its mask commands, which are the only place for a token. */
export function withoutMasks(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith(MASK))
    .join("\n");
}
