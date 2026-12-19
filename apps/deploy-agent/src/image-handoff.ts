import type { AgentDeploymentRequest } from "@repo/schemas/cloud";

import type { BuildLog } from "./build-log";
import { type Exec, execOrThrow } from "./exec";

export type ImageHandoffMode = "docker-load" | "registry";

export interface ImageHandoffConfig {
  mode: ImageHandoffMode;
  /** The registry as BuildKit reaches it; the docker0 gateway, since BuildKit is a container. */
  registryPushAddress: string;
  /** The registry as dockerd reaches it; loopback, which dockerd treats as insecure by default. */
  registryPullAddress: string;
}

export const DEFAULT_REGISTRY_PUSH_ADDRESS = "172.17.0.1:5001";
export const DEFAULT_REGISTRY_PULL_ADDRESS = "127.0.0.1:5001";

export const DOCKER_LOAD_HANDOFF: ImageHandoffConfig = {
  mode: "docker-load",
  registryPushAddress: DEFAULT_REGISTRY_PUSH_ADDRESS,
  registryPullAddress: DEFAULT_REGISTRY_PULL_ADDRESS,
};

/** The one repository per project the build registry holds, tag per build. */
function repositoryFor(request: AgentDeploymentRequest): string {
  return `forge-build/${request.projectSlug}`;
}

export function registryTagFor(request: AgentDeploymentRequest): string {
  return `${request.repository.sha.slice(0, 7)}-${request.deploymentId.slice(0, 8)}`;
}

export function registryReference(
  address: string,
  request: AgentDeploymentRequest,
): string {
  return `${address}/${repositoryFor(request)}:${registryTagFor(request)}`;
}

/**
 * What goes where `docker-load` puts `--output type=docker,…`.
 *
 * `docker-load` streams the whole image from BuildKit into dockerd as one
 * uncompressed tarball, whatever dockerd already holds — 40 to 60 MB/s and every
 * layer of every build. `registry` pushes to a loopback registry instead, and
 * the pull that follows moves only the blobs dockerd does not already have; for
 * a rebuild whose base and dependency layers are unchanged that is a few MB.
 * The `--tag` flags are left off because the exporter's own `name=` is the only
 * name a pushed image needs; the tags dockerd's callers use are applied after
 * the pull.
 */
export function handoffTagFlags(
  config: ImageHandoffConfig,
  tags: { imageTag: string; latestTag: string },
): string[] {
  return config.mode === "docker-load"
    ? ["--tag", tags.imageTag, "--tag", tags.latestTag]
    : [];
}

export function handoffOutputFlags(
  config: ImageHandoffConfig,
  request: AgentDeploymentRequest,
): string[] {
  if (config.mode === "docker-load") {
    return ["--output", "type=docker,compression=uncompressed"];
  }
  const name = registryReference(config.registryPushAddress, request);
  return [
    "--output",
    `type=image,name=${name},push=true,registry.insecure=true`,
  ];
}

/**
 * Brings the pushed image into dockerd under the tags the rest of the pipeline
 * expects. A no-op for `docker-load`, where the build already did.
 */
export async function completeHandoff(options: {
  config: ImageHandoffConfig;
  exec: Exec;
  log: BuildLog;
  request: AgentDeploymentRequest;
  imageTag: string;
  latestTag: string;
  signal: AbortSignal;
  fetchImplementation?: typeof fetch;
}): Promise<void> {
  const { config, exec, request, signal, log } = options;
  if (config.mode !== "registry") return;
  const pulled = registryReference(config.registryPullAddress, request);

  await execOrThrow(exec, "docker pull from build registry", {
    command: ["docker", "pull", "--quiet", pulled],
    signal,
    timeoutMs: 10 * 60_000,
  });
  for (const tag of [options.imageTag, options.latestTag]) {
    await execOrThrow(exec, "docker tag", {
      command: ["docker", "tag", pulled, tag],
      signal,
      timeoutMs: 30_000,
    });
  }
  // Drops only the registry-qualified name; the layers stay under the tags above.
  await exec({
    command: ["docker", "rmi", pulled],
    signal,
    timeoutMs: 60_000,
  });
  await deleteRegistryManifest({
    address: config.registryPullAddress,
    repository: repositoryFor(request),
    tag: registryTagFor(request),
    fetchImplementation: options.fetchImplementation ?? fetch,
  }).catch((error: unknown) => {
    log.note(
      `could not remove the build from the registry: ${error instanceof Error ? error.message : String(error)}`,
    );
  });
}

const MANIFEST_ACCEPT = [
  "application/vnd.oci.image.index.v1+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.docker.distribution.manifest.v2+json",
].join(", ");

/**
 * The registry only ever needs a build until dockerd has pulled it. Deleting
 * the manifest is what lets `registry garbage-collect` reclaim blobs no other
 * build shares; it needs `REGISTRY_STORAGE_DELETE_ENABLED=true`.
 */
async function deleteRegistryManifest(options: {
  address: string;
  repository: string;
  tag: string;
  fetchImplementation: typeof fetch;
}): Promise<void> {
  const base = `http://${options.address}/v2/${options.repository}/manifests`;
  const head = await options.fetchImplementation(`${base}/${options.tag}`, {
    method: "HEAD",
    headers: { accept: MANIFEST_ACCEPT },
    signal: AbortSignal.timeout(10_000),
  });
  const digest = head.headers.get("docker-content-digest");
  if (!head.ok || !digest) {
    throw new Error(`manifest lookup answered ${head.status}`);
  }
  const removed = await options.fetchImplementation(`${base}/${digest}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(10_000),
  });
  if (removed.status !== 202) {
    throw new Error(`manifest delete answered ${removed.status}`);
  }
}

/**
 * Reclaims the blobs of deleted manifests. Only safe with no push in flight —
 * the caller holds the build maintenance window.
 */
export async function collectRegistryGarbage(options: {
  exec: Exec;
  container: string;
  signal?: AbortSignal;
}): Promise<void> {
  await execOrThrow(options.exec, "registry garbage-collect", {
    command: [
      "docker",
      "exec",
      options.container,
      "registry",
      "garbage-collect",
      "--delete-untagged",
      "/etc/docker/registry/config.yml",
    ],
    signal: options.signal,
    timeoutMs: 10 * 60_000,
  });
}
