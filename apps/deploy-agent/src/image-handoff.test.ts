import { describe, expect, it } from "bun:test";
import { join } from "node:path";

import { BuildLog } from "./build-log";
import {
  deploymentRequest,
  fakeExec,
  fakeFetch,
  withTempDir,
} from "./fixtures";
import {
  completeHandoff,
  DOCKER_LOAD_HANDOFF,
  handoffOutputFlags,
  handoffTagFlags,
  type ImageHandoffConfig,
} from "./image-handoff";

const SHA = "abcdef1234567890abcdef1234567890abcdef12";
const DEPLOYMENT_ID = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const IMAGE_TAG = "forge/storefront:abcdef1-1a2b3c4d";
const LATEST_TAG = "forge/storefront:latest";

const REGISTRY: ImageHandoffConfig = {
  mode: "registry",
  registryPushAddress: "10.9.8.7:5998",
  registryPullAddress: "127.0.0.1:5999",
};

/** `<short sha>-<first 8 of the deployment id>`. */
const REGISTRY_TAG = `${SHA.slice(0, 7)}-${DEPLOYMENT_ID.slice(0, 8)}`;
const MANIFEST_DIGEST = `sha256:${"e".repeat(64)}`;

function request() {
  return deploymentRequest({
    deploymentId: DEPLOYMENT_ID,
    projectSlug: "storefront",
    repository: {
      owner: "denizlg24",
      name: "storefront",
      ref: "refs/heads/main",
      sha: SHA,
    },
  });
}

/** `--output a,b` and `--output=a,b` say the same thing to buildx. */
function outputFlag(flags: readonly string[]): string {
  return flags.join(" ").replace("--output=", "--output ");
}

describe("handoff flags", () => {
  it("tags both names for docker-load", () => {
    expect(
      handoffTagFlags(DOCKER_LOAD_HANDOFF, {
        imageTag: IMAGE_TAG,
        latestTag: LATEST_TAG,
      }),
    ).toEqual(["--tag", IMAGE_TAG, "--tag", LATEST_TAG]);
  });

  it("loads an uncompressed docker tarball for docker-load", () => {
    expect(outputFlag(handoffOutputFlags(DOCKER_LOAD_HANDOFF, request()))).toBe(
      "--output type=docker,compression=uncompressed",
    );
  });

  it("adds no tags for registry", () => {
    expect(
      handoffTagFlags(REGISTRY, { imageTag: IMAGE_TAG, latestTag: LATEST_TAG }),
    ).toEqual([]);
  });

  it("pushes to the registry's push address under forge-build for registry", () => {
    expect(outputFlag(handoffOutputFlags(REGISTRY, request()))).toBe(
      `--output type=image,name=10.9.8.7:5998/forge-build/storefront:${REGISTRY_TAG},push=true,registry.insecure=true`,
    );
  });
});

describe("completeHandoff", () => {
  const pulled = `127.0.0.1:5999/forge-build/storefront:${REGISTRY_TAG}`;

  function registryHarness() {
    const requests: { method: string; url: string }[] = [];
    const exec = fakeExec((call) => {
      if (call.command.includes("pull")) {
        return { stdout: `Digest: ${MANIFEST_DIGEST}\n` };
      }
      if (call.command.includes("inspect")) {
        return {
          stdout: `${pulled.split(":").slice(0, -1).join(":")}@${MANIFEST_DIGEST}\n`,
        };
      }
      return undefined;
    });
    const fetchImplementation = fakeFetch(async (input, init) => {
      const url =
        input instanceof Request ? input.url : new URL(String(input)).href;
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      requests.push({ method, url });
      if (method === "DELETE") return new Response(null, { status: 202 });
      return new Response(method === "HEAD" ? null : "{}", {
        status: 200,
        headers: {
          "docker-content-digest": MANIFEST_DIGEST,
          "content-type":
            "application/vnd.docker.distribution.manifest.v2+json",
        },
      });
    });
    return { requests, exec, fetchImplementation };
  }

  it("pulls the pushed image through the pull address", async () => {
    await withTempDir(async (dir) => {
      const { exec, fetchImplementation } = registryHarness();
      await completeHandoff({
        config: REGISTRY,
        exec: exec.exec,
        log: new BuildLog({ path: join(dir, "build.log") }),
        request: request(),
        imageTag: IMAGE_TAG,
        latestTag: LATEST_TAG,
        signal: new AbortController().signal,
        fetchImplementation,
      });

      const pull = exec.calls.find((call) => call.command.includes("pull"));
      expect(pull?.command[0]).toBe("docker");
      expect(pull?.command).toContain(pulled);
    });
  });

  it("tags the image tag and latest from the pulled image, then untags the registry name", async () => {
    await withTempDir(async (dir) => {
      const { exec, fetchImplementation } = registryHarness();
      await completeHandoff({
        config: REGISTRY,
        exec: exec.exec,
        log: new BuildLog({ path: join(dir, "build.log") }),
        request: request(),
        imageTag: IMAGE_TAG,
        latestTag: LATEST_TAG,
        signal: new AbortController().signal,
        fetchImplementation,
      });

      const index = (predicate: (command: readonly string[]) => boolean) =>
        exec.calls.findIndex((call) => predicate(call.command));
      const pullAt = index((command) => command.includes("pull"));
      const tagImageAt = index(
        (command) =>
          command.includes("tag") &&
          command.includes(pulled) &&
          command.includes(IMAGE_TAG),
      );
      const tagLatestAt = index(
        (command) =>
          command.includes("tag") &&
          command.includes(pulled) &&
          command.includes(LATEST_TAG),
      );
      const untagAt = index(
        (command) =>
          (command.includes("rmi") || command.includes("rm")) &&
          command.includes(pulled),
      );
      expect(pullAt).toBeGreaterThan(-1);
      expect(tagImageAt).toBeGreaterThan(pullAt);
      expect(tagLatestAt).toBeGreaterThan(pullAt);
      expect(untagAt).toBeGreaterThan(Math.max(tagImageAt, tagLatestAt));
    });
  });

  it("deletes the pushed manifest from the registry at the pull address", async () => {
    await withTempDir(async (dir) => {
      const { requests, exec, fetchImplementation } = registryHarness();
      await completeHandoff({
        config: REGISTRY,
        exec: exec.exec,
        log: new BuildLog({ path: join(dir, "build.log") }),
        request: request(),
        imageTag: IMAGE_TAG,
        latestTag: LATEST_TAG,
        signal: new AbortController().signal,
        fetchImplementation,
      });

      const deletes = requests.filter((entry) => entry.method === "DELETE");
      expect(deletes).toHaveLength(1);
      const target = new URL(deletes[0]?.url ?? "http://missing");
      expect(target.host).toBe("127.0.0.1:5999");
      expect(target.pathname).toBe(
        `/v2/forge-build/storefront/manifests/${MANIFEST_DIGEST}`,
      );
    });
  });

  it("is a no-op for docker-load", async () => {
    await withTempDir(async (dir) => {
      const exec = fakeExec();
      let fetched = 0;
      await completeHandoff({
        config: DOCKER_LOAD_HANDOFF,
        exec: exec.exec,
        log: new BuildLog({ path: join(dir, "build.log") }),
        request: request(),
        imageTag: IMAGE_TAG,
        latestTag: LATEST_TAG,
        signal: new AbortController().signal,
        fetchImplementation: fakeFetch(async () => {
          fetched += 1;
          return new Response(null, { status: 500 });
        }),
      });

      expect(exec.calls).toHaveLength(0);
      expect(fetched).toBe(0);
    });
  });
});
