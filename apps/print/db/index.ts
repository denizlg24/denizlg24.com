import { drizzle } from "drizzle-orm/node-postgres";

import * as schema from "./schema";

const databaseUrl = process.env.PRINT_DATABASE_URL ?? "";

export const db = drizzle({
  connection: {
    connectionString: databaseUrl,
    max: Number(process.env.DB_POOL_MAX ?? 5),
    ssl: /sslmode=require|ssl=true/.test(databaseUrl) ? true : undefined,
  },
  schema,
});
