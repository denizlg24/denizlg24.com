import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import * as schema from "./schema";

export const databaseUrl = process.env.LATEX_DATABASE_URL ?? "";
export const databaseSsl = /sslmode=require|ssl=true/.test(databaseUrl);

export const pool = new Pool({
  connectionString: databaseUrl,
  max: Number(process.env.DB_POOL_MAX ?? 8),
  ssl: databaseSsl ? true : undefined,
});

export const db = drizzle(pool, { schema });
