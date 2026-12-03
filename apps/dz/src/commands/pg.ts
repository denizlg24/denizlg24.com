import {
  resourceCredentialsSchema,
  resourceListSchema,
} from "@repo/schemas/cloud";
import {
  dataServerSchema,
  postgresDatabaseSchema,
} from "@repo/schemas/platform";
import { z } from "zod";
import type { Command, Ctx } from "../command";
import { CliError, UsageError } from "../errors";
import { idFor } from "../ids";
import { parseTags } from "../input";
import { listEnvelope } from "../output";
import {
  renderWrite,
  WAIT_OPTIONS,
  waitOptions,
  writeResource,
} from "../writes";
import { listResources } from "./resource";

const PG_TYPE = "Deniz.Data/postgresDatabases";

function pgId(ctx: Ctx): { name: string; id: string } {
  const name = ctx.positional(0, "database");
  return { name, id: idFor(ctx.groupName(), PG_TYPE, name) };
}

/**
 * The credentials route is keyed by the legacy resource row, which the
 * registry does not expose, so the row is found by engine and database name.
 */
async function legacyCredentials(ctx: Ctx, database: string) {
  const { data: listed } = await ctx.api.json(
    z.object({ data: resourceListSchema }),
    "GET",
    "/api/deploy/resources",
    { raw: true, query: { kind: "postgres", search: database } },
  );
  const matches = listed.data.resources.filter(
    (resource) =>
      resource.kind === "postgres" && resource.database === database,
  );
  const [match] = matches;
  if (!match || matches.length > 1) {
    throw new CliError(
      matches.length > 1 ? "AMBIGUOUS_DATABASE" : "DATABASE_NOT_FOUND",
      `${matches.length} legacy resources match database "${database}"`,
    );
  }
  const { data } = await ctx.api.json(
    z.object({ data: resourceCredentialsSchema }),
    "POST",
    `/api/deploy/resources/${match.id}/credentials`,
    { raw: true },
  );
  return data.data;
}

export const pgCommands: Command[] = [
  {
    path: ["pg", "list"],
    summary: "List Postgres databases",
    usage: "[-g group]",
    async run(ctx) {
      const databases = (
        await listResources(
          ctx,
          ctx.str("group") ?? ctx.settings.group ?? undefined,
          {
            type: PG_TYPE,
          },
        )
      ).flatMap((resource) => {
        const parsed = postgresDatabaseSchema.safeParse(resource);
        return parsed.success ? [parsed.data] : [];
      });
      ctx.print({
        data: listEnvelope(databases),
        table: {
          columns: ["GROUP", "NAME", "DATABASE", "SERVER", "STATE"],
          rows: databases.map((db) => [
            db.group,
            db.name,
            db.properties.database,
            db.properties.server,
            db.provisioningState,
          ]),
        },
      });
      return undefined;
    },
  },
  {
    path: ["pg", "show"],
    summary: "Show a Postgres database (no credentials)",
    usage: "<name> -g group",
    async run(ctx) {
      const { data } = await ctx.api.json(
        postgresDatabaseSchema,
        "GET",
        pgId(ctx).id,
      );
      ctx.print({ data });
      return undefined;
    },
  },
  {
    path: ["pg", "create"],
    summary: "Create a Postgres database on the shared engine",
    usage: "<name> -g group",
    options: {
      server: {
        type: "string",
        description: "engine (only shared is provisioned)",
      },
      tag: { type: "string", multiple: true, description: "tag key=value" },
      ...WAIT_OPTIONS,
    },
    async run(ctx) {
      const { id } = pgId(ctx);
      const server = dataServerSchema.safeParse(ctx.str("server") ?? "shared");
      if (!server.success)
        throw new UsageError("--server is shared or dedicated:<name>");
      const tags = parseTags(ctx.list("tag"));
      const outcome = await writeResource(
        ctx.api,
        "PUT",
        id,
        {
          body: {
            properties: { server: server.data },
            ...(tags ? { tags } : {}),
          },
          ifNoneMatch: "*",
        },
        waitOptions(ctx),
      );
      ctx.print(renderWrite(outcome, id));
      return undefined;
    },
  },
  {
    path: ["pg", "connect"],
    summary: "Open psql with the database's stored credentials",
    usage: "<name> -g group [--print] [-- psql args]",
    options: {
      print: {
        type: "boolean",
        description:
          "print host, port, database and user instead of running psql",
      },
    },
    async run(ctx) {
      const { id } = pgId(ctx);
      const { data: database } = await ctx.api.json(
        postgresDatabaseSchema,
        "GET",
        id,
      );
      const credentials = await legacyCredentials(
        ctx,
        database.properties.database,
      );
      const { host, port, username, password } = credentials;
      if (!host || !username || !password) {
        throw new CliError(
          "INCOMPLETE_CREDENTIALS",
          "The credentials carry no host, user or password",
        );
      }
      if (ctx.bool("print")) {
        ctx.print({
          data: {
            host,
            port,
            database: database.properties.database,
            username,
          },
          table: {
            columns: ["HOST", "PORT", "DATABASE", "USER"],
            rows: [
              [
                host,
                String(port ?? 5432),
                database.properties.database,
                username,
              ],
            ],
          },
        });
        return undefined;
      }
      let proc: ReturnType<typeof Bun.spawn>;
      try {
        proc = Bun.spawn(["psql", ...ctx.args.slice(1)], {
          stdio: ["inherit", "inherit", "inherit"],
          env: {
            ...process.env,
            PGHOST: host,
            PGPORT: String(port ?? 5432),
            PGDATABASE: database.properties.database,
            PGUSER: username,
            PGPASSWORD: password,
          },
        });
      } catch {
        throw new CliError(
          "PSQL_NOT_FOUND",
          "psql is not installed or not on PATH",
        );
      }
      return await proc.exited;
    },
  },
];
