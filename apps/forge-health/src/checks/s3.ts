import { randomUUID } from "node:crypto";
import { S3Client } from "bun";
import { z } from "zod";

import { type Probe, runProbe } from "../probes";

export const S3_TIMEOUT_MS = 10_000;
export const S3_BUDGET_MS = 3_000;
/** One fixed key, so a failed delete leaves at most one object behind. */
export const S3_CANARY_KEY = "canary/forge-health";

export interface S3Canary {
  put(key: string, body: string): Promise<void>;
  get(key: string): Promise<string>;
  delete(key: string): Promise<void>;
}

export const s3CredentialSchema = z.object({
  accessKeyId: z.string().min(1),
  secretAccessKey: z.string().min(1),
});

export interface S3CanaryConfig {
  endpoint: string;
  bucket: string;
  region: string;
}

/** Bun's built-in client signs with SigV4; no SDK is bundled into the sentinel. */
export function bunS3Canary(
  config: S3CanaryConfig,
  readCredential: () => Promise<string>,
): S3Canary {
  let client: S3Client | null = null;
  const resolve = async (): Promise<S3Client> => {
    if (client) return client;
    const credential = s3CredentialSchema.parse(
      JSON.parse(await readCredential()),
    );
    client = new S3Client({
      ...credential,
      endpoint: config.endpoint,
      bucket: config.bucket,
      region: config.region,
    });
    return client;
  };
  return {
    async put(key, body) {
      await (await resolve()).write(key, body);
    },
    async get(key) {
      return (await resolve()).file(key).text();
    },
    async delete(key) {
      await (await resolve()).delete(key);
    },
  };
}

export function s3CanaryProbe(
  canary: S3Canary,
  newId: () => string = randomUUID,
): Probe {
  return () =>
    runProbe(S3_TIMEOUT_MS, async () => {
      const key = S3_CANARY_KEY;
      const payload = `forge-health-${newId()}`;
      try {
        await canary.put(key, payload);
        if ((await canary.get(key)) !== payload) {
          throw new Error("canary read did not match its write");
        }
      } catch (error) {
        // Best-effort cleanup; the original failure is the one worth reporting.
        await canary.delete(key).catch(() => undefined);
        throw error;
      }
      await canary.delete(key);
      return { kind: "ok" };
    });
}
