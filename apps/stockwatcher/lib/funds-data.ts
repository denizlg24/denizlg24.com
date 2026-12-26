import "server-only";
import { type FundResult, fundResultSchema, fundSnapshotSchema } from "./funds";
import { remember } from "./redis";
import { relayDataset } from "./relay-datasets";

export const europeFunds = (): Promise<FundResult> =>
  remember({
    key: "funds:europe:v1",
    ttlMs: 10 * 60_000,
    ttlFor: (value) => (value.stale ? 60_000 : 10 * 60_000),
    schema: fundResultSchema,
    load: () => relayDataset("universe.funds", {}, fundSnapshotSchema),
  });
