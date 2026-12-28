import { drizzle } from "drizzle-orm/node-postgres";

import * as schema from "./schema";

const databaseUrl = process.env.SOBRA_DATABASE_URL ?? "";

const connection = {
  connectionString: databaseUrl,
  ssl: /sslmode=require|ssl=true/.test(databaseUrl) ? true : undefined,
};

export const db = drizzle({
  connection: { ...connection, max: Number(process.env.DB_POOL_MAX ?? 12) },
  schema,
});

/**
 * Only for a lock held while other work runs on `db`. From one pool, as many
 * holders as it has connections would each wait for one more, for ever.
 * The worker keeps one, so there must be at least two.
 */
export const locks = drizzle({ connection: { ...connection, max: 4 } });
