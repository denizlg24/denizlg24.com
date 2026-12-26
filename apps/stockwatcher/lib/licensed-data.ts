import "server-only";
import { isAdmin } from "./auth";
import type { Identity } from "./db";

/**
 * Relay datasets licensed to one person: the owner's IBKR feeds, and trades
 * from ThetaData's retail plan. Neither may be shown to anyone else, so only
 * admins get them.
 */
const personal = /^(options\.tape|ibkr)(\.|$)/;

export const mayReadDataset = (identity: Identity, dataset: string) =>
  !personal.test(dataset) || isAdmin(identity);
