import type { AuthVariables, Database } from "@repo/cloud-core";
import { ValidationError } from "@repo/cloud-core";
import {
  acquireLock,
  deleteState,
  type HeldLock,
  KmsError,
  type LockInfo,
  lockedAgainst,
  md5Base64,
  parseWorkspace,
  type RootKeyRing,
  readState,
  recordActivity,
  releaseLock,
  TFSTATE_MAX_BYTES,
  type VaultContext,
  writeState,
} from "@repo/cloud-core/platform";
import {
  DEFAULT_PLATFORM_CALLER,
  PLATFORM_CALLER_HEADER,
  type PlatformCaller,
  platformCallerSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";

export interface TfStateRouteOptions {
  db: Database;
  /** Null when no root key could be loaded; every state route then answers 503. */
  kms: RootKeyRing | null;
}

const lockInfoSchema = z
  .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]))
  .refine((info) => typeof info.ID === "string" && info.ID !== "", {
    message: "Lock info needs an ID",
  });

function parseInfo(text: string): LockInfo {
  try {
    return lockInfoSchema.parse(JSON.parse(text));
  } catch {
    throw new ValidationError(
      "The body is not lock info with an ID",
      "INVALID_BODY",
    );
  }
}

const HOLDER = "DenizHolder";
const HOLDER_EXPIRES = "DenizHolderExpiresAt";
const PLAN_HOLDER = "github-actions:plan";
const APPLY_HOLDER = "github-actions:apply";

const LOCK_INFO_MAX_BYTES = 32 * 1024;

const lockBodyLimit = bodyLimit({
  maxSize: LOCK_INFO_MAX_BYTES,
  onError: (context) =>
    context.json(
      { error: { code: "BODY_TOO_LARGE", message: "Lock info is too large" } },
      413,
    ),
});

/** What a CI token may act under: never a lock the owner took. */
function ciLockAdmits(
  context: Context,
  holders: readonly string[],
): ((held: HeldLock) => boolean) | undefined {
  return context.get("githubActions")
    ? (held) => holders.includes(String(held.info[HOLDER]))
    : undefined;
}

// Terraform cannot send the caller header, so an unlabelled request is terraform.
function tfCaller(context: Context): PlatformCaller {
  const header = context.req.header(PLATFORM_CALLER_HEADER);
  if (header === undefined) return "terraform";
  const parsed = platformCallerSchema.safeParse(header);
  return parsed.success ? parsed.data : DEFAULT_PLATFORM_CALLER;
}

/**
 * Terraform / OpenTofu `http` backend at `/platform/v1/tfstate/{workspace}`.
 * Lock and unlock answer on the custom `LOCK` / `UNLOCK` methods of the state
 * address and on `POST|PUT` to `.../lock` and `.../unlock`.
 */
export function tfStateRoutes(options: TfStateRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  function vaultContext(): VaultContext {
    if (!options.kms) {
      throw new KmsError("The KMS root key is not loaded", "KMS_UNAVAILABLE");
    }
    return { db, kms: options.kms };
  }

  function workspaceOf(context: Context): string {
    const workspace = parseWorkspace(context.req.param("workspace") ?? "");
    if (!workspace) {
      throw new ValidationError(
        "Workspace must match ^[a-z][a-z0-9-]{1,62}$",
        "INVALID_WORKSPACE",
      );
    }
    return workspace;
  }

  async function audit(
    context: Context,
    workspace: string,
    verb: string,
  ): Promise<void> {
    await recordActivity(db, {
      caller: tfCaller(context),
      action: `tfstate/${verb}`,
      resourceId: null,
      group: workspace,
      beforeEtag: null,
      afterEtag: null,
      operationId: null,
    });
  }

  async function lock(context: Context) {
    const workspace = workspaceOf(context);
    const info = parseInfo(await context.req.text());
    const principal = context.get("githubActions");
    const stored: LockInfo = principal
      ? {
          ...info,
          [HOLDER]: principal.profile === "plan" ? PLAN_HOLDER : APPLY_HOLDER,
          [HOLDER_EXPIRES]: principal.expiresAt,
        }
      : info;
    // A plan token is in the hands of unmerged code and cannot write state, so
    // its lock never keeps a trusted caller out, nor outlives its token.
    const held = await acquireLock(
      vaultContext(),
      workspace,
      String(info.ID),
      stored,
      (current) =>
        current.info[HOLDER] === PLAN_HOLDER &&
        (principal?.profile !== "plan" ||
          Number(current.info[HOLDER_EXPIRES]) <= Date.now()),
    );
    if (held) return context.json(held.info, 423);
    await audit(context, workspace, "lock");
    return context.json(info, 200);
  }

  async function unlock(context: Context) {
    const workspace = workspaceOf(context);
    const text = await context.req.text();
    let lockId: string | undefined;
    if (text.trim() !== "") {
      lockId = String(parseInfo(text).ID);
    }
    const principal = context.get("githubActions");
    if (principal && lockId === undefined) {
      throw new ValidationError("A lock ID is required", "INVALID_BODY");
    }
    const held = await releaseLock(vaultContext(), workspace, {
      lockId,
      admits: ciLockAdmits(
        context,
        principal?.profile === "apply"
          ? [PLAN_HOLDER, APPLY_HOLDER]
          : [PLAN_HOLDER],
      ),
    });
    if (held) return context.json(held.info, 423);
    await audit(context, workspace, "unlock");
    return context.body(null, 200);
  }

  const STATE = "/tfstate/:workspace";

  app.get(STATE, async (context) => {
    const state = await readState(vaultContext(), workspaceOf(context));
    if (!state) return context.body(null, 204);
    context.header("Content-Type", "application/json");
    context.header("Cache-Control", "no-store");
    return context.body(new Uint8Array(state), 200);
  });

  app.post(STATE, async (context) => {
    const workspace = workspaceOf(context);
    const lockId = context.req.query("ID");
    const held = await lockedAgainst(vaultContext(), workspace, lockId);
    if (held) return context.json(held.info, 423);

    const body = Buffer.from(await context.req.arrayBuffer());
    if (body.length === 0) {
      throw new ValidationError("A state body is required", "INVALID_BODY");
    }
    if (body.length > TFSTATE_MAX_BYTES) {
      throw new ValidationError("State is too large", "STATE_TOO_LARGE");
    }
    try {
      JSON.parse(body.toString("utf8"));
    } catch {
      throw new ValidationError("The state is not valid JSON", "INVALID_BODY");
    }
    const md5 = context.req.header("content-md5");
    if (md5 !== undefined && md5 !== md5Base64(body)) {
      throw new ValidationError(
        "Content-MD5 does not match the body",
        "CONTENT_MD5_MISMATCH",
      );
    }
    const refused = await writeState(
      vaultContext(),
      workspace,
      body,
      tfCaller(context),
      {
        lockId,
        admits: ciLockAdmits(context, [PLAN_HOLDER, APPLY_HOLDER]),
      },
    );
    if (refused) return context.json(refused.info, 423);
    await audit(context, workspace, "put");
    return context.body(null, 200);
  });

  app.delete(STATE, async (context) => {
    const workspace = workspaceOf(context);
    const held = await deleteState(vaultContext(), workspace, {
      lockId: context.req.query("ID"),
    });
    if (held) return context.json(held.info, 423);
    await audit(context, workspace, "delete");
    return context.body(null, 200);
  });

  app.on("LOCK", STATE, lockBodyLimit, lock);
  app.on("UNLOCK", STATE, lockBodyLimit, unlock);
  app.on(["POST", "PUT"], `${STATE}/lock`, lockBodyLimit, lock);
  app.on(["POST", "PUT"], `${STATE}/unlock`, lockBodyLimit, unlock);

  return app;
}
