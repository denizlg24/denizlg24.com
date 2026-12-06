import type { AuthVariables, Database } from "@repo/cloud-core";
import {
  auditedWrite,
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
} from "@repo/cloud-core/platform";
import {
  listQuerySchema,
  type ParsedResourceId,
  putVaultRequestSchema,
  revealSecretRequestSchema,
  secretParamsSchema,
  secretVersionParamsSchema,
  setSecretRequestSchema,
  updateSecretRequestSchema,
  updateSecretVersionRequestSchema,
  vaultParamsSchema,
} from "@repo/schemas/platform";
import { Hono } from "hono";

import { jsonBody, writeOptions } from "./http";

export interface VaultRouteOptions {
  db: Database;
  /** Null when no root key could be loaded; every vault route then answers 503. */
  kms: RootKeyRing | null;
}

const VAULT_PATH = "/resourceGroups/:group/providers/Deniz.KeyVault/vaults";

const VAULT_TYPE = "Deniz.KeyVault/vaults";
const SECRET_TYPE = "Deniz.KeyVault/vaults/secrets";

function vaultId(group: string, vault: string): ParsedResourceId {
  return { group, type: VAULT_TYPE, names: [vault] };
}

function secretId(
  group: string,
  vault: string,
  secret: string,
): ParsedResourceId {
  return { group, type: SECRET_TYPE, names: [vault, secret] };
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
    const options = writeOptions(context);
    const { resource, created } = await auditedWrite(
      db,
      { id: vaultId(group, vault), verb: "put", caller: options.caller },
      () => putVault(vaultContext(), group, vault, body, options),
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
    const options = writeOptions(context);
    const { resource, created } = await auditedWrite(
      db,
      {
        id: secretId(group, vault, secret),
        verb: "put",
        caller: options.caller,
      },
      () => setSecret(vaultContext(), group, vault, secret, body, options),
    );
    context.header("ETag", resource.etag);
    return context.json(resource, created ? 201 : 200);
  });

  app.patch(`${VAULT_PATH}/:vault/secrets/:secret`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    const body = updateSecretRequestSchema.parse(await jsonBody(context));
    const options = writeOptions(context);
    const resource = await auditedWrite(
      db,
      {
        id: secretId(group, vault, secret),
        verb: "patch",
        caller: options.caller,
      },
      () => updateSecret(vaultContext(), group, vault, secret, body, options),
    );
    context.header("ETag", resource.etag);
    return context.json(resource);
  });

  app.delete(`${VAULT_PATH}/:vault/secrets/:secret`, async (context) => {
    const { group, vault, secret } = secretParamsSchema.parse(
      context.req.param(),
    );
    const options = writeOptions(context);
    await auditedWrite(
      db,
      {
        id: secretId(group, vault, secret),
        verb: "delete",
        caller: options.caller,
      },
      () => deleteSecret(vaultContext(), group, vault, secret, options),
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
      const options = writeOptions(context);
      return context.json(
        await auditedWrite(
          db,
          {
            id: secretId(group, vault, secret),
            verb: "patch",
            caller: options.caller,
          },
          () =>
            setSecretVersionEnabled(
              vaultContext(),
              group,
              vault,
              secret,
              version,
              body.enabled,
              options,
            ),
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
