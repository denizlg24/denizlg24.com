import "server-only";
import type { Identity } from "./db";

/**
 * Relay datasets read through the owner's own IBKR login or ThetaData plan.
 * The owner shares them with everyone who signs in; the anonymous preview
 * does not get them.
 */
const personal = /^(options\.tape|ibkr)(\.|$)/;

export const mayReadDataset = (identity: Identity, dataset: string) =>
  !personal.test(dataset) || !identity.demo;
