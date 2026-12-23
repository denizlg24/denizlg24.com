import {
  CONTROL_BUDGET_MS,
  DEEP_BUDGET_MS,
  deepTransactionProbe,
} from "./checks/control";
import {
  ENGINE_BUDGET_MS,
  type EnginePinger,
  mongoPinger,
  pingProbe,
  postgresPinger,
  readyProbe,
  redisPinger,
} from "./checks/engines";
import { bunS3Canary, S3_BUDGET_MS, s3CanaryProbe } from "./checks/s3";
import { createSiteSource, siteChecks } from "./checks/sites";
import { SMB_BUDGET_MS, smbProbe } from "./checks/smb";
import {
  metadataServiceProbe,
  mountPresenceProbe,
  STORAGE_BUDGET_MS,
} from "./checks/storage";
import type { ChecksConfig, SecretRef } from "./checks-config";
import { type CredentialReader, lazyCredential } from "./credentials";
import { type CheckDefinition, CheckGroup } from "./group";
import type { FetchLike } from "./probes";

export function secretReader(
  ref: SecretRef,
  read: CredentialReader,
): () => Promise<string> {
  return "value" in ref
    ? async () => ref.value
    : lazyCredential(read, ref.credential);
}

export interface BuildGroupsOptions {
  config: ChecksConfig;
  readCredential: CredentialReader;
  underPressure: () => boolean;
  fetchImplementation?: FetchLike;
  onError?: (error: unknown) => void;
}

export interface BuiltGroups {
  groups: CheckGroup[];
  /** Releases the engine connections; the sentinel keeps them open between samples. */
  close(): Promise<void>;
}

export function buildGroups(options: BuildGroupsOptions): BuiltGroups {
  const { config, readCredential, underPressure, onError } = options;
  const fetchImplementation = options.fetchImplementation;
  const pingers: EnginePinger[] = [];
  const groups: CheckGroup[] = [];
  const add = (
    area: CheckGroup["area"],
    intervalMs: number,
    checks: CheckDefinition[] | (() => Promise<CheckDefinition[]>),
  ): void => {
    groups.push(
      new CheckGroup({
        area,
        intervalMs,
        checks: typeof checks === "function" ? checks : () => checks,
        underPressure,
        onError,
      }),
    );
  };
  const engineMs = config.intervals.engineMs;
  const url = (name: string) => lazyCredential(readCredential, name);

  if (config.postgres) {
    const pinger = postgresPinger(url(config.postgres.credential));
    pingers.push(pinger);
    add("postgres", engineMs, [
      {
        name: "postgres",
        budgetMs: ENGINE_BUDGET_MS,
        probe: pingProbe(pinger),
      },
    ]);
  }

  if (config.mongo) {
    const pinger = mongoPinger(url(config.mongo.credential));
    pingers.push(pinger);
    const { mongotUrl } = config.mongo;
    add("mongo", engineMs, [
      { name: "mongo", budgetMs: ENGINE_BUDGET_MS, probe: pingProbe(pinger) },
      ...(mongotUrl
        ? [
            {
              name: "mongot",
              budgetMs: ENGINE_BUDGET_MS,
              probe: readyProbe(mongotUrl, fetchImplementation),
            },
          ]
        : []),
    ]);
  }

  if (config.redis) {
    add(
      "redis",
      engineMs,
      config.redis.instances.map((instance) => {
        const pinger = redisPinger(url(instance.credential));
        pingers.push(pinger);
        return {
          name: instance.name,
          budgetMs: ENGINE_BUDGET_MS,
          probe: pingProbe(pinger),
        };
      }),
    );
  }

  if (config.meili) {
    add("meili", engineMs, [
      {
        name: "meili",
        budgetMs: ENGINE_BUDGET_MS,
        probe: readyProbe(
          new URL("/health", config.meili.url).toString(),
          fetchImplementation,
        ),
      },
    ]);
  }

  if (config.s3) {
    add("s3", config.intervals.s3Ms, [
      {
        name: "canary",
        budgetMs: S3_BUDGET_MS,
        probe: s3CanaryProbe(bunS3Canary(config.s3, url(config.s3.credential))),
      },
    ]);
  }

  if (config.storage) {
    const { metadataSocket, mounts } = config.storage;
    add("storage", engineMs, [
      ...(metadataSocket
        ? [
            {
              name: "metadata",
              budgetMs: STORAGE_BUDGET_MS,
              probe: metadataServiceProbe(metadataSocket, fetchImplementation),
            },
          ]
        : []),
      ...mounts.map((mount) => ({
        name: `mount:${mount.path}`,
        budgetMs: STORAGE_BUDGET_MS,
        probe: mountPresenceProbe(mount),
      })),
    ]);
  }

  if (config.smb) {
    add("storage", engineMs, [
      { name: "smb", budgetMs: SMB_BUDGET_MS, probe: smbProbe(config.smb) },
    ]);
  }

  if (config.scheduler) {
    add("scheduler", engineMs, [
      {
        name: "picron",
        budgetMs: ENGINE_BUDGET_MS,
        probe: readyProbe(config.scheduler.url, fetchImplementation),
      },
    ]);
  }

  if (config.platformTunnelUrl) {
    add("edge", engineMs, [
      {
        name: "tunnel-platform",
        budgetMs: 1_000,
        probe: readyProbe(config.platformTunnelUrl, fetchImplementation),
      },
    ]);
  }

  if (config.control) {
    const { apiUrl, token } = config.control;
    add("control", engineMs, [
      {
        name: "api",
        budgetMs: CONTROL_BUDGET_MS,
        probe: readyProbe(
          new URL("/healthz", apiUrl).toString(),
          fetchImplementation,
        ),
      },
    ]);
    if (token) {
      const readToken = secretReader(token, readCredential);
      add("control", config.intervals.deepMs, [
        {
          name: "deep",
          budgetMs: DEEP_BUDGET_MS,
          probe: deepTransactionProbe(
            new URL("/healthz/status/forge-health/deep", apiUrl).toString(),
            readToken,
            fetchImplementation,
          ),
        },
      ]);
      if (config.sites) {
        const source = createSiteSource({
          url: new URL("/healthz/status/forge-health/sites", apiUrl).toString(),
          readToken,
          stateDir: config.stateDir,
          fetchImplementation,
          onFallback: (reason) => onError?.(new Error(reason)),
        });
        const { edgeUrl } = config.sites;
        add("sites", config.intervals.sitesMs, async () =>
          siteChecks(await source.list(), edgeUrl, fetchImplementation),
        );
      }
    }
  }

  return {
    groups,
    async close() {
      await Promise.all(
        pingers.map((pinger) => pinger.close().catch(() => {})),
      );
    },
  };
}
