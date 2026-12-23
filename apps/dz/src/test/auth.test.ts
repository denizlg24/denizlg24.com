import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { copyFile, stat } from "node:fs/promises";

import { groupFixture } from "./fixtures";
import {
  CI_CLIENT_ID,
  CI_CLIENT_SECRET,
  FakeApi,
  jwtExpiringIn,
  login,
  NATIVE_CLIENT_ID,
  PREFIX,
  Sandbox,
  s256,
  TokenCommand,
} from "./harness";

setDefaultTimeout(40_000);

let api: FakeApi;
let sandbox: Sandbox;

beforeAll(() => {
  api = new FakeApi();
});
afterAll(() => api.stop());
beforeEach(async () => {
  api.reset();
  api.addGroup(groupFixture("prod"));
  api.addGroup(groupFixture("staging"));
  api.addGroup(groupFixture("web"));
  sandbox = await Sandbox.create();
});
afterEach(async () => {
  await sandbox.dispose();
});

function bearer(index: number): string | null {
  return api.apiRequests()[index]?.headers.get("authorization") ?? null;
}

async function signedIn(expiresIn: number): Promise<string> {
  api.sessionExpiresIn = expiresIn;
  const run = await login(sandbox, api);
  expect(run.result.exitCode).toBe(0);
  api.sessionExpiresIn = 3600;
  api.requests = [];
  api.tokenRequests = [];
  const access = api.issuedAccess.at(-1);
  if (access === undefined) throw new Error("login issued no access token");
  return access;
}

describe("dz login", () => {
  test("prints a PKCE S256 authorize URL with state, client, scopes, resource and a loopback redirect", async () => {
    const run = await login(sandbox, api);
    const params = run.authorizeUrl.searchParams;
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("code_challenge") ?? "").toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params.get("state") ?? "").not.toBe("");
    expect(params.get("client_id")).toBe(NATIVE_CLIENT_ID);
    expect(params.get("response_type")).toBe("code");
    const scopes = (params.get("scope") ?? "").split(" ");
    expect(scopes).toContain("openid");
    expect(scopes).toContain("offline_access");
    expect(params.get("resource")).toBe(api.url);
    expect(params.get("redirect_uri") ?? "").toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
    );
  });

  test("exchanges the code with a verifier matching the challenge", async () => {
    const run = await login(sandbox, api);
    expect(run.result.exitCode).toBe(0);
    const exchanges = api.grants("authorization_code");
    expect(exchanges).toHaveLength(1);
    const exchange = exchanges[0];
    expect(exchange?.params.get("code")).toBe(run.code);
    expect(s256(exchange?.params.get("code_verifier") ?? "")).toBe(
      run.authorizeUrl.searchParams.get("code_challenge") ?? "missing",
    );
    expect(exchange?.params.get("redirect_uri")).toBe(
      run.authorizeUrl.searchParams.get("redirect_uri"),
    );
  });

  test("stores the session in credentials.json at mode 0600", async () => {
    const run = await login(sandbox, api);
    expect(run.result.exitCode).toBe(0);
    const info = await stat(sandbox.credentialsPath);
    expect(info.mode & 0o777).toBe(0o600);
  });

  test("a stored session authenticates later commands with its access token", async () => {
    const access = await signedIn(3600);
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(bearer(0)).toBe(`Bearer ${access}`);
  });

  test("a callback with the wrong state fails and stores nothing", async () => {
    const run = await login(sandbox, api, { wrongState: true });
    expect(run.result.exitCode).not.toBe(0);
    expect(api.grants("authorization_code")).toHaveLength(0);
    const after = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(after.exitCode).toBe(1);
    expect(after.stderr).toContain("NOT_SIGNED_IN");
  });

  test("a token response without a refresh_token is an error and stores nothing", async () => {
    api.omitRefreshToken = true;
    const run = await login(sandbox, api);
    expect(run.result.exitCode).toBe(1);
    api.omitRefreshToken = false;
    const after = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(after.exitCode).toBe(1);
    expect(after.stderr).toContain("NOT_SIGNED_IN");
  });

  test("uses the configured client id when DZ_CLIENT_ID is unset", async () => {
    const set = await sandbox.run(
      api,
      ["config", "set", "client-id", "from-config"],
      { auth: "none" },
    );
    expect(set.exitCode).toBe(0);
    const run = await login(sandbox, api, {
      env: { DZ_CLIENT_ID: undefined },
    });
    expect(run.authorizeUrl.searchParams.get("client_id")).toBe("from-config");
  });

  test("DZ_CLIENT_ID overrides the configured client id", async () => {
    await sandbox.run(api, ["config", "set", "client-id", "from-config"], {
      auth: "none",
    });
    const run = await login(sandbox, api);
    expect(run.authorizeUrl.searchParams.get("client_id")).toBe(
      NATIVE_CLIENT_ID,
    );
  });
});

describe("token refresh", () => {
  test("refreshes before the first request when the token expires within 30s", async () => {
    await signedIn(10);
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(1);
    expect(bearer(0)).toBe(`Bearer ${api.issuedAccess.at(-1)}`);
    expect(api.apiRequests().every((r) => r.status !== 401)).toBe(true);
  });

  test("does not refresh a token with more than 30s left", async () => {
    await signedIn(600);
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(0);
  });

  test("a 401 triggers one refresh and one retry that succeeds", async () => {
    const stale = await signedIn(3600);
    api.validTokens.delete(stale);
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(1);
    const lists = api.platform("GET", "/resourceGroups");
    expect(lists.map((r) => r.status)).toEqual([401, 200]);
  });

  test("a 401 after the refresh is not retried again", async () => {
    await signedIn(3600);
    api.rejectAll = true;
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(1);
    expect(api.grants("refresh_token")).toHaveLength(1);
    expect(api.platform("GET", "/resourceGroups")).toHaveLength(2);
  });

  test("an expiring session is refreshed once across a command's many requests", async () => {
    await signedIn(10);
    const result = await sandbox.run(api, ["resource", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(api.platform("GET").length).toBeGreaterThanOrEqual(4);
    expect(api.grants("refresh_token")).toHaveLength(1);
  });

  test("simultaneous 401s within one command share a single refresh", async () => {
    const stale = await signedIn(3600);
    api.validTokens.delete(stale);
    const result = await sandbox.run(api, ["resource", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(0);
    expect(api.grants("refresh_token")).toHaveLength(1);
    for (const group of ["prod", "staging", "web"]) {
      const lists = api.platform("GET", `/resourceGroups/${group}/resources`);
      expect(lists.at(-1)?.status).toBe(200);
    }
  });

  test("invalid_grant on refresh clears the session and fails NOT_SIGNED_IN", async () => {
    await signedIn(10);
    api.refreshError = "invalid_grant";
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("NOT_SIGNED_IN");

    api.refreshError = null;
    api.tokenRequests = [];
    const again = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toContain("NOT_SIGNED_IN");
    expect(api.grants("refresh_token")).toHaveLength(0);
  });

  test("invalid_client on refresh clears the session and fails NOT_SIGNED_IN", async () => {
    await signedIn(10);
    api.refreshError = "invalid_client";
    const result = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("NOT_SIGNED_IN");

    api.refreshError = null;
    api.tokenRequests = [];
    const again = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(again.exitCode).toBe(1);
    expect(again.stderr).toContain("NOT_SIGNED_IN");
    expect(api.grants("refresh_token")).toHaveLength(0);
  });

  test("a refused refresh keeps a newer session another process stored meanwhile", async () => {
    await signedIn(10);
    const other = await Sandbox.create();
    try {
      api.sessionExpiresIn = 3600;
      const newer = await login(other, api);
      expect(newer.result.exitCode).toBe(0);
      const newerAccess = api.issuedAccess.at(-1);

      api.onRefresh = async () => {
        await copyFile(other.credentialsPath, sandbox.credentialsPath);
      };
      api.refreshError = "invalid_grant";
      await sandbox.run(api, ["group", "list"], { auth: "session" });

      api.onRefresh = null;
      api.refreshError = null;
      api.requests = [];
      api.tokenRequests = [];
      const after = await sandbox.run(api, ["group", "list"], {
        auth: "session",
      });
      expect(after.exitCode).toBe(0);
      expect(bearer(0)).toBe(`Bearer ${newerAccess}`);
      expect(api.grants("refresh_token")).toHaveLength(0);
    } finally {
      await other.dispose();
    }
  });
});

describe("dz logout", () => {
  test("revokes the refresh token and forgets the session", async () => {
    await signedIn(3600);
    const refresh = api.issuedRefresh.at(-1);
    const result = await sandbox.run(api, ["logout"], { auth: "session" });
    expect(result.exitCode).toBe(0);
    expect(api.revokeRequests).toHaveLength(1);
    expect(api.revokeRequests[0]?.params.get("token")).toBe(refresh ?? "");

    const after = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(after.exitCode).toBe(1);
    expect(after.stderr).toContain("NOT_SIGNED_IN");
  });

  test("forgets the session even when revocation fails", async () => {
    await signedIn(3600);
    api.revokeStatus = 500;
    const result = await sandbox.run(api, ["logout"], { auth: "session" });
    expect(result.exitCode).toBe(0);
    const after = await sandbox.run(api, ["group", "list"], {
      auth: "session",
    });
    expect(after.exitCode).toBe(1);
    expect(after.stderr).toContain("NOT_SIGNED_IN");
  });
});

describe("client credentials", () => {
  test("DZ_CLIENT_ID and DZ_CLIENT_SECRET use the client_credentials grant with scope superuser", async () => {
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    const grants = api.grants("client_credentials");
    expect(grants).toHaveLength(1);
    const grant = grants[0];
    expect(grant?.params.get("scope")).toBe("superuser");
    expect(grant?.basicClientId ?? grant?.params.get("client_id")).toBe(
      CI_CLIENT_ID,
    );
    expect(grant?.basicClientSecret ?? grant?.params.get("client_secret")).toBe(
      CI_CLIENT_SECRET,
    );
    expect(bearer(0)).toBe(`Bearer ${api.issuedAccess.at(-1)}`);
  });

  test("client credentials write nothing to disk", async () => {
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    expect(await sandbox.filesUnder(sandbox.configHome)).toEqual([]);
  });

  test("a 401 under client credentials fetches one new token and retries once", async () => {
    api.rejectAll = true;
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(1);
    expect(api.grants("client_credentials")).toHaveLength(2);
    expect(api.platform("GET", "/resourceGroups")).toHaveLength(2);
  });

  test("the token request goes to the default issuer <api>/api/auth", async () => {
    await sandbox.run(api, ["group", "list"]);
    const grant = api.grants("client_credentials")[0];
    expect(grant?.path.startsWith("/api/auth/")).toBe(true);
  });

  test("a configured issuer is used for the token request", async () => {
    await sandbox.run(
      api,
      ["config", "set", "issuer", `${api.url}/custom/issuer`],
      { auth: "none" },
    );
    const result = await sandbox.run(api, ["group", "list"]);
    expect(result.exitCode).toBe(0);
    const grant = api.grants("client_credentials")[0];
    expect(grant?.path.startsWith("/custom/issuer/")).toBe(true);
  });
});

describe("DZ_ACCESS_TOKEN_COMMAND", () => {
  async function listWith(
    command: string | undefined,
    env: Record<string, string | undefined> = {},
    auth: "client" | "session" = "client",
  ) {
    return await sandbox.run(api, ["group", "list"], {
      auth,
      env: { DZ_ACCESS_TOKEN_COMMAND: command, ...env },
    });
  }

  test("its output is the token, ahead of DZ_CLIENT_SECRET", async () => {
    api.validTokens.add("from-command");
    const result = await listWith("echo from-command");
    expect(result.exitCode).toBe(0);
    expect(bearer(0)).toBe("Bearer from-command");
    expect(api.tokenRequests).toEqual([]);
  });

  test("it also comes ahead of a stored session", async () => {
    await signedIn(3600);
    api.validTokens.add("from-command");
    const result = await listWith("echo from-command", {}, "session");
    expect(result.exitCode).toBe(0);
    expect(bearer(0)).toBe("Bearer from-command");
  });

  test("DZ_CLIENT_SECRET comes ahead of a stored session", async () => {
    const stored = await signedIn(3600);
    const result = await listWith(undefined);
    expect(result.exitCode).toBe(0);
    expect(api.grants("client_credentials")).toHaveLength(1);
    expect(bearer(0)).not.toBe(`Bearer ${stored}`);
  });

  test("an empty command is as good as none", async () => {
    const client = await listWith("");
    expect(client.exitCode).toBe(0);
    expect(api.grants("client_credentials")).toHaveLength(1);

    const stored = await signedIn(3600);
    const session = await listWith("", {}, "session");
    expect(session.exitCode).toBe(0);
    expect(bearer(0)).toBe(`Bearer ${stored}`);
  });

  test("it is a shell line: variables, pipes and quotes work", async () => {
    api.validTokens.add("shell-token");
    const result = await listWith(
      `printf '%s' "$RAW_TOKEN" | tr A-Z a-z && true`,
      { RAW_TOKEN: "SHELL-TOKEN" },
    );
    expect(result.exitCode).toBe(0);
    expect(bearer(0)).toBe("Bearer shell-token");
  });

  test("whitespace around the token is trimmed", async () => {
    api.validTokens.add("padded-token");
    const result = await listWith("printf '\\n  padded-token \\t\\r\\n\\n'");
    expect(result.exitCode).toBe(0);
    expect(bearer(0)).toBe("Bearer padded-token");
  });

  const failures: Record<string, string> = {
    "a non-zero exit": "echo printed-secret; exit 3",
    "no output": "true",
    "only whitespace": "printf ' \\n\\t '",
    "a space inside": "echo 'printed-secret and more'",
    "two lines": "printf 'printed-secret\\nsecond-line\\n'",
    "a missing program": "/nonexistent/token-helper",
  };
  for (const [name, command] of Object.entries(failures)) {
    test(`${name} fails TOKEN_COMMAND_FAILED without quoting the output`, async () => {
      const result = await listWith(command);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("TOKEN_COMMAND_FAILED");
      const all = result.stdout + result.stderr;
      expect(all).not.toContain("printed-secret");
      expect(all).not.toContain("second-line");
      expect(api.apiRequests()).toEqual([]);
      expect(api.tokenRequests).toEqual([]);
    });
  }

  test("one run serves all of a command's requests", async () => {
    for (const token of ["opaque-token", jwtExpiringIn(3600)]) {
      api.requests = [];
      api.validTokens.add(token);
      const own = await Sandbox.create();
      try {
        const command = await TokenCommand.create(own, [token]);
        const result = await own.run(api, ["resource", "list"], {
          env: { DZ_ACCESS_TOKEN_COMMAND: command.line },
        });
        expect(result.exitCode).toBe(0);
        expect(api.platform("GET").length).toBeGreaterThanOrEqual(4);
        expect(await command.runs()).toBe(1);
      } finally {
        await own.dispose();
      }
    }
  });

  test("a 401 runs it again and retries with the new token", async () => {
    api.validTokens.add("second-token");
    const command = await TokenCommand.create(sandbox, [
      "first-token",
      "second-token",
    ]);
    const result = await listWith(command.line);
    expect(result.exitCode).toBe(0);
    expect(await command.runs()).toBe(2);
    expect(
      api.apiRequests().map((r) => [r.headers.get("authorization"), r.status]),
    ).toEqual([
      ["Bearer first-token", 401],
      ["Bearer second-token", 200],
    ]);
  });
});

test("platform requests go to the API under /platform/v1", async () => {
  await sandbox.run(api, ["group", "list"]);
  expect(api.platform("GET", "/resourceGroups")).toHaveLength(1);
  expect(api.requests.some((r) => r.path === `${PREFIX}/resourceGroups`)).toBe(
    true,
  );
});
