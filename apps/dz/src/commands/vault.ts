import {
  type PutVaultRequest,
  revealedSecretSchema,
  rewrapResultSchema,
  type SetSecretRequest,
  secretSchema,
  secretVersionSchema,
  vaultSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Command, Ctx, OptionSpecs } from "../command";
import { UsageError } from "../errors";
import { idFor } from "../ids";
import { parseTags } from "../input";
import { cell, listEnvelope } from "../output";
import { listAll } from "../paging";
import {
  confirmDestructive,
  interactive,
  readHidden,
  readStdin,
} from "../prompt";
import { renderWrite } from "../writes";
import { listResources } from "./resource";

const VAULT_TYPE = "Deniz.KeyVault/vaults";
const SECRET_TYPE = "Deniz.KeyVault/vaults/secrets";

function vaultPath(ctx: Ctx): { group: string; vault: string; path: string } {
  const vault = ctx.positional(0, "vault");
  const group = ctx.groupName();
  return {
    group,
    vault,
    path: `/resourceGroups/${group}/providers/${VAULT_TYPE}/${vault}`,
  };
}

function secretPath(ctx: Ctx) {
  const { group, vault, path } = vaultPath(ctx);
  const secret = ctx.positional(1, "secret");
  return {
    group,
    vault,
    secret,
    path: `${path}/secrets/${secret}`,
    id: idFor(group, SECRET_TYPE, vault, secret),
  };
}

const LIFETIME_OPTIONS: OptionSpecs = {
  "content-type": { type: "string", description: "content type" },
  "not-before": { type: "string", description: "ISO datetime" },
  "expires-at": { type: "string", description: "ISO datetime" },
  tag: { type: "string", multiple: true, description: "tag key=value" },
};

async function secretValue(ctx: Ctx): Promise<string> {
  const inline = ctx.str("value");
  if (inline !== undefined) return inline;
  const file = ctx.str("file");
  if (file !== undefined) {
    return file === "-"
      ? stripNewline(await readStdin())
      : await Bun.file(file).text();
  }
  if (ctx.bool("stdin")) return stripNewline(await readStdin());
  if (interactive()) return await readHidden("Value: ");
  throw new UsageError("Pass --value, --file or --stdin");
}

function stripNewline(text: string): string {
  return text.replace(/\r?\n$/, "");
}

export const vaultCommands: Command[] = [
  {
    path: ["vault", "list"],
    summary: "List vaults",
    usage: "[-g group]",
    async run(ctx) {
      const vaults = (
        await listResources(
          ctx,
          ctx.str("group") ?? ctx.settings.group ?? undefined,
          {
            type: VAULT_TYPE,
          },
        )
      ).flatMap((resource) => {
        const parsed = vaultSchema.safeParse(resource);
        return parsed.success ? [parsed.data] : [];
      });
      ctx.print({
        data: listEnvelope(vaults),
        table: {
          columns: ["GROUP", "NAME", "STATE", "MODIFIED"],
          rows: vaults.map((vault) => [
            vault.group,
            vault.name,
            vault.provisioningState,
            vault.systemData.lastModifiedAt,
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["vault", "create"],
    summary: "Create or update a vault",
    usage: "<vault> -g group",
    options: {
      "retention-days": {
        type: "string",
        description: "soft-delete retention (1-90)",
      },
      "purge-protection": {
        type: "boolean",
        description: "enable purge protection",
      },
      tag: { type: "string", multiple: true, description: "tag key=value" },
    },
    async run(ctx) {
      const { group, vault, path } = vaultPath(ctx);
      const tags = parseTags(ctx.list("tag"));
      const retention = ctx.int("retention-days");
      const body: PutVaultRequest = {
        ...(tags ? { tags } : {}),
        ...(retention !== undefined || ctx.bool("purge-protection")
          ? {
              properties: {
                ...(retention !== undefined
                  ? { softDeleteRetentionDays: retention }
                  : {}),
                ...(ctx.bool("purge-protection")
                  ? { purgeProtection: true }
                  : {}),
              },
            }
          : {}),
      };
      const { data, response } = await ctx.api.json(vaultSchema, "PUT", path, {
        body,
      });
      ctx.print(
        renderWrite(
          {
            kind: "resource",
            resource: data,
            created: response.status === 201,
          },
          idFor(group, VAULT_TYPE, vault),
        ),
      );
      return undefined;
    },
  },
  {
    path: ["vault", "rewrap"],
    summary: "Rewrap a vault's key under the current root key",
    usage: "<vault> -g group",
    async run(ctx) {
      const { path } = vaultPath(ctx);
      const { data } = await ctx.api.json(
        rewrapResultSchema,
        "POST",
        `${path}/rewrap`,
      );
      ctx.print({
        data,
        table: {
          columns: ["ID", "WRAPPING KEY", "REWRAPPED", "ETAG"],
          rows: [
            [
              data.id,
              data.wrappingKeyId,
              data.rewrapped ? "yes" : "no",
              data.etag,
            ],
          ],
        },
      });
      return undefined;
    },
  },
  {
    path: ["vault", "secret", "list"],
    summary: "List a vault's secrets (metadata only)",
    usage: "<vault> -g group",
    async run(ctx) {
      const { path } = vaultPath(ctx);
      const secrets = await listAll(ctx.api, secretSchema, `${path}/secrets`);
      ctx.print({
        data: listEnvelope(secrets),
        table: {
          columns: [
            "NAME",
            "VERSION",
            "ENABLED",
            "EXPIRES",
            "MANAGED BY",
            "MODIFIED",
          ],
          rows: secrets.map((secret) => [
            secret.name,
            cell(secret.properties.currentVersion),
            secret.properties.enabled ? "yes" : "no",
            cell(secret.properties.expiresAt),
            cell(secret.managedBy),
            secret.systemData.lastModifiedAt,
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["vault", "secret", "set"],
    summary: "Store a new secret version",
    usage: "<vault> <secret> [--value v | --file path | --stdin] -g group",
    options: {
      value: {
        type: "string",
        description: "value (visible in shell history)",
      },
      file: {
        type: "string",
        short: "f",
        description: "read value from a file; - for stdin",
      },
      stdin: { type: "boolean", description: "read value from stdin" },
      disabled: { type: "boolean", description: "start the version disabled" },
      "managed-by": { type: "string", description: "owning resource id" },
      ...LIFETIME_OPTIONS,
    },
    async run(ctx) {
      const { path, id } = secretPath(ctx);
      const tags = parseTags(ctx.list("tag"));
      const body: SetSecretRequest = {
        value: await secretValue(ctx),
        ...(ctx.str("content-type") !== undefined
          ? { contentType: ctx.str("content-type") }
          : {}),
        ...(ctx.str("not-before") ? { notBefore: ctx.str("not-before") } : {}),
        ...(ctx.str("expires-at") ? { expiresAt: ctx.str("expires-at") } : {}),
        ...(tags ? { tags } : {}),
        ...(ctx.bool("disabled") ? { enabled: false } : {}),
        ...(ctx.str("managed-by") ? { managedBy: ctx.str("managed-by") } : {}),
      };
      const { data, response } = await ctx.api.json(secretSchema, "PUT", path, {
        body,
      });
      ctx.print(
        renderWrite(
          {
            kind: "resource",
            resource: data,
            created: response.status === 201,
          },
          id,
        ),
      );
      return undefined;
    },
  },
  {
    path: ["vault", "secret", "show"],
    summary: "Show a secret's metadata (never the value)",
    usage: "<vault> <secret> -g group",
    async run(ctx) {
      const { path } = secretPath(ctx);
      const { data } = await ctx.api.json(secretSchema, "GET", path);
      ctx.print({ data });
      return undefined;
    },
  },
  {
    path: ["vault", "secret", "reveal"],
    summary: "Reveal a secret value (audited)",
    usage: "<vault> <secret> [--version N] -g group",
    options: {
      version: { type: "string", description: "version (default current)" },
    },
    async run(ctx) {
      const { path } = secretPath(ctx);
      const version = ctx.int("version");
      const { data } = await ctx.api.json(
        revealedSecretSchema,
        "POST",
        `${path}/reveal`,
        { body: version === undefined ? {} : { version } },
      );
      ctx.print({ data, text: data.value });
      return undefined;
    },
  },
  {
    path: ["vault", "secret", "versions"],
    summary: "List a secret's versions",
    usage: "<vault> <secret> -g group",
    async run(ctx) {
      const { path } = secretPath(ctx);
      const { data } = await ctx.api.json(
        z.object({ value: z.array(secretVersionSchema) }),
        "GET",
        `${path}/versions`,
      );
      ctx.print({
        data: listEnvelope(data.value),
        table: {
          columns: ["VERSION", "ENABLED", "CURRENT", "CREATED", "BY"],
          rows: data.value.map((version) => [
            String(version.version),
            version.enabled ? "yes" : "no",
            version.current ? "yes" : "no",
            version.createdAt,
            version.createdBy,
          ]),
        },
      });
      return undefined;
    },
  },
  ...(["disable", "enable"] as const).map(
    (verb): Command => ({
      path: ["vault", "secret", verb],
      summary: `${verb === "enable" ? "Enable" : "Disable"} a secret, or one version`,
      usage: "<vault> <secret> [--version N] -g group",
      options: {
        version: { type: "string", description: "only this version" },
      },
      async run(ctx) {
        const { path, id } = secretPath(ctx);
        const enabled = verb === "enable";
        const version = ctx.int("version");
        if (version !== undefined) {
          const { data } = await ctx.api.json(
            secretVersionSchema,
            "PATCH",
            `${path}/versions/${version}`,
            { body: { enabled } },
          );
          ctx.print({
            data,
            table: {
              columns: ["SECRET", "VERSION", "ENABLED"],
              rows: [[id, String(version), enabled ? "yes" : "no"]],
            },
          });
          return undefined;
        }
        const { data } = await ctx.api.json(secretSchema, "PATCH", path, {
          body: { enabled },
        });
        ctx.print(
          renderWrite({ kind: "resource", resource: data, created: false }, id),
        );
        return undefined;
      },
    }),
  ),
  {
    path: ["vault", "secret", "delete"],
    summary: "Delete a secret (soft delete)",
    usage: "<vault> <secret> -g group --confirm <secret>",
    options: {
      confirm: {
        type: "string",
        description: "the secret name, or type it when prompted",
      },
    },
    async run(ctx) {
      const { path, secret, id } = secretPath(ctx);
      await confirmDestructive(
        secret,
        ctx.str("confirm"),
        `Delete secret ${secret}`,
      );
      await ctx.api.request("DELETE", path);
      ctx.print(renderWrite({ kind: "deleted" }, id));
      return undefined;
    },
  },
];
