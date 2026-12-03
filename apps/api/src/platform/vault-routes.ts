import {
  type AuthVariables,
  type Database,
  ValidationError,
} from "@repo/cloud-core";
import {
  deleteSecret,
  KmsError,
  listSecrets,
  listSecretVersions,
  putVault,
  type RootKeyRing,
  revealSecret,
  rewrapVault,
  setSecret,
  setSecretVersionEnabled,
  updateSecret,
  type VaultContext,
  type WriteOptions,
} from "@repo/cloud-core/platform";
import {
  DEFAULT_PLATFORM_CALLER,
  listQuerySchema,
  PLATFORM_CALLER_HEADER,
  platformCallerSchema,
  putVaultRequestSchema,
  revealSecretRequestSchema,
  secretParamsSchema,
  secretVersionParamsSchema,
  setSecretRequestSchema,
  updateSecretRequestSchema,
  updateSecretVersionRequestSchema,
  vaultParamsSchema,
} from "@repo/schemas/platform";
import { type Context, Hono } from "hono";

export interface VaultRouteOptions {
  db: Database;
  /** Null when no root key could be loaded; every vault route then answers 503. */
  kms: RootKeyRing | null;
}

const VAULT_PATH = "/resourceGroups/:group/providers/Deniz.KeyVault/vaults";

async function jsonBody(
  context: Context,
  allowEmpty = false,
): Promise<unknown> {
  const text = await context.req.text();
  if (text.trim() === "") {
    if (allowEmpty) return {};
    throw new ValidationError("A JSON body is required", "INVALID_BODY");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new ValidationError("The body is not valid JSON", "INVALID_BODY");
  }
}

function writeOptions(context: Context): WriteOptions {
  const header = context.req.header(PLATFORM_CALLER_HEADER);
  const caller = platformCallerSchema.safeParse(
    header ?? DEFAULT_PLATFORM_CALLER,
  );
  if (!caller.success) {
    throw new ValidationError(
      `${PLATFORM_CALLER_HEADER} is not a known caller`,
      "INVALID_CALLER",
    );
  }
  return { caller: caller.data, ifMatch: context.req.header("if-match") };
}

/** Key Vault routes of the Resource Manager (plan 038 phase 2). Superuser only. */
export function vaultRoutes(options: VaultRouteOptions) {
  const { db } = options;
  const app = new Hono<{ Variables: AuthVariables }>();

  function vaultContext(): VaultContext {
    if (!options.kms) {
      throw new KmsError("The KMS root key is not loaded", "KMS_UNAVAILABLE");
    }
    return { db, kms: options.kms };
  }

  app.put(`${VAULT_PATH}/:vault`, async (context) => {
    const { group, vault } = vaultParamsSchema.parse(context.req.param());
    const body = putVaultRequestSchema.parse(await jsonBody(context, true));
    const { resource, created } = await putVault(
      vaultContext(),
      group,
      vault,
      body,
      writeOptions(context),
    );
    context.header("ETag", resource.etag);
    return context.json(resource, created ? 201 : 200);
  });

  app.post(`${VAULT_PATH}/:vault/rewrap`, async (context) => {
    const { group, vault } = vaultParamsSchema.parse(context.req.param());
    return context.json(await rewrapVault(vaultContext(), group, vault));
  });

  app.get(`${VAULT_PATH}/:vault/secrets`, async (context) => {
    const { group, vault } = vaultParamsSchema.parse(context.req.param());
    return context.json(
      await listSecrets(
        db,
        group,
        vault,
        listQuerySchema.parse(context.req.query()),
      ),
    );
  });

  app.put(`${VAULT_PATH}/:vault/secrets/:secret`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    const body = setSecretRequestSchema.parse(await jsonBody(context));
    const { resource, created } = await setSecret(
      vaultContext(),
      group,
      vault,
      secret,
      body,
      writeOptions(context),
    );
    context.header("ETag", resource.etag);
    return context.json(resource, created ? 201 : 200);
  });

  app.patch(`${VAULT_PATH}/:vault/secrets/:secret`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    const body = updateSecretRequestSchema.parse(await jsonBody(context));
    const resource = await updateSecret(
      vaultContext(),
      group,
      vault,
      secret,
      body,
      writeOptions(context),
    );
    context.header("ETag", resource.etag);
    return context.json(resource);
  });

  app.delete(`${VAULT_PATH}/:vault/secrets/:secret`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    await deleteSecret(
      vaultContext(),
      group,
      vault,
      secret,
      writeOptions(context),
    );
    return context.body(null, 204);
  });

  app.get(`${VAULT_PATH}/:vault/secrets/:secret/versions`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    return context.json({
      value: await listSecretVersions(db, group, vault, secret),
    });
  });

  app.patch(
    `${VAULT_PATH}/:vault/secrets/:secret/versions/:version`,
    async (context) => {
      const { group, vault, secret, version } = secretVersionParamsSchema.parse(
        context.req.param(),
      );
      const body = updateSecretVersionRequestSchema.parse(
        await jsonBody(context),
      );
      return context.json(
        await setSecretVersionEnabled(
          vaultContext(),
          group,
          vault,
          secret,
          version,
          body.enabled,
          writeOptions(context),
        ),
      );
    },
  );

  app.post(`${VAULT_PATH}/:vault/secrets/:secret/reveal`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    const body = revealSecretRequestSchema.parse(await jsonBody(context, true));
    const revealed = await revealSecret(
      vaultContext(),
      group,
      vault,
      secret,
      body.version,
      writeOptions(context),
    );
    context.header("Cache-Control", "no-store");
    return context.json(revealed);
  });

  return app;
}
