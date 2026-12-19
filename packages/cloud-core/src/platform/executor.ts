import type { Database } from "../db";

export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** A connection or an open transaction; reads work against either. */
export type Executor = Database | Transaction;
