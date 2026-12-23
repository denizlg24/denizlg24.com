import { describe, expect, it } from "bun:test";

import type { DeploymentRow, DeployTargetRow } from "../db/schema";
import { applyEnvTimeoutMs, toAgentRequest } from "./deployments";

describe("toAgentRequest", () => {
  it("uses the memory values frozen when the deployment was admitted", () => {
    const deployment = {
      id: crypto.randomUUID(),
      kind: "production",
      hostname: "app.denizlg24.com",
      gitRef: "main",
      gitSha: "0".repeat(40),
      buildSpec: { builder: "nixpacks" },
      memoryReservationMb: 256,
      memoryCeilingMb: 1_024,
    } as DeploymentRow;
    const target = {
      id: crypto.randomUUID(),
      repoOwner: "denizlg24",
      repoName: "app",
      healthPath: "/",
      // These were edited after enqueue and must not alter this run.
      memoryReservationMb: 2_048,
      memoryLimitMb: null,
      cpuLimit: "1.00",
    } as DeployTargetRow;

    const request = toAgentRequest({
      deployment,
      target,
      projectSlug: "app",
    });

    expect(request.runtime.memoryReservationMb).toBe(256);
    expect(request.runtime.memoryLimitMb).toBe(1_024);
    expect(request.timeouts).toEqual({ healthMs: 90_000 });
  });
});

const CREATED = new Date("2026-12-01T00:00:00.000Z");

/** Every column, so a schema change breaks the fixture rather than the cast. */
function targetRow(overrides: Partial<DeployTargetRow> = {}): DeployTargetRow {
  return {
    id: "5d1e0000-0000-4000-8000-000000000001",
    projectId: "5d1e0000-0000-4000-8000-000000000002",
    name: "web",
    repoOwner: "denizlg24",
    repoName: "app",
    productionBranch: "main",
    githubInstallationId: null,
    rootDirectory: null,
    framework: null,
    builder: "nixpacks",
    runtime: null,
    runtimeVersion: null,
    dockerfilePath: null,
    installCommand: null,
    buildCommand: null,
    startCommand: null,
    healthPath: "/",
    healthTimeoutMs: 90_000,
    buildMemoryMb: null,
    memoryReservationMb: 256,
    memoryLimitMb: null,
    cpuLimit: "1.00",
    autoDeploy: true,
    previewDeploys: true,
    productionTrigger: "push",
    pausedAt: null,
    envoyProjectId: null,
    settingsSource: "legacy",
    envoyPassphrase: null,
    envoyPassphraseIv: null,
    envoyPassphraseAuthTag: null,
    moduleGraph: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...overrides,
  };
}

function deploymentRow(): DeploymentRow {
  return {
    id: "5d1e0000-0000-4000-8000-000000000003",
    targetId: "5d1e0000-0000-4000-8000-000000000001",
    kind: "production",
    environmentId: null,
    status: "queued",
    phase: null,
    gitRef: "main",
    gitSha: "0".repeat(40),
    gitMessage: null,
    hostname: "app.denizlg24.com",
    dnsRecordId: null,
    port: null,
    imageTag: null,
    imageDigest: null,
    resolvedBuilder: null,
    containerId: null,
    imageSizeBytes: null,
    memoryReservationMb: 256,
    memoryCeilingMb: 1_024,
    buildSpec: { builder: "nixpacks" },
    buildDurationMs: null,
    error: null,
    triggeredBy: "git",
    createdBy: null,
    prNumber: null,
    githubCheckRunId: null,
    githubDeploymentId: null,
    heartbeatAt: null,
    startedAt: null,
    readyAt: null,
    stoppedAt: null,
    createdAt: CREATED,
  };
}

function requestFor(target: DeployTargetRow) {
  return toAgentRequest({
    deployment: deploymentRow(),
    target,
    projectSlug: "app",
  });
}

describe("toAgentRequest: health deadline", () => {
  it("passes the target's health timeout through", () => {
    expect(
      requestFor(targetRow({ healthTimeoutMs: 240_000 })).timeouts.healthMs,
    ).toBe(240_000);
  });

  it("keeps both bounds as they are", () => {
    expect(
      requestFor(targetRow({ healthTimeoutMs: 5_000 })).timeouts.healthMs,
    ).toBe(5_000);
    expect(
      requestFor(targetRow({ healthTimeoutMs: 600_000 })).timeouts.healthMs,
    ).toBe(600_000);
  });

  it("clamps a value below 5000 up to 5000", () => {
    expect(
      requestFor(targetRow({ healthTimeoutMs: 1_000 })).timeouts.healthMs,
    ).toBe(5_000);
    expect(
      requestFor(targetRow({ healthTimeoutMs: 0 })).timeouts.healthMs,
    ).toBe(5_000);
    expect(
      requestFor(targetRow({ healthTimeoutMs: -30_000 })).timeouts.healthMs,
    ).toBe(5_000);
  });

  it("clamps a value above 600000 down to 600000", () => {
    expect(
      requestFor(targetRow({ healthTimeoutMs: 3_600_000 })).timeouts.healthMs,
    ).toBe(600_000);
  });

  it("falls back to 90000 for a non-finite value", () => {
    for (const healthTimeoutMs of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(requestFor(targetRow({ healthTimeoutMs })).timeouts.healthMs).toBe(
        90_000,
      );
    }
  });
});

describe("toAgentRequest: build memory", () => {
  it("passes the target's build memory through", () => {
    expect(requestFor(targetRow({ buildMemoryMb: 8_192 })).buildMemoryMb).toBe(
      8_192,
    );
  });

  it("is null when the target sets none", () => {
    expect(
      requestFor(targetRow({ buildMemoryMb: null })).buildMemoryMb,
    ).toBeNull();
  });
});

describe("applyEnvTimeoutMs", () => {
  it("allows the health deadline plus one minute", () => {
    expect(applyEnvTimeoutMs(90_000)).toBe(150_000);
    expect(applyEnvTimeoutMs(5_000)).toBe(65_000);
    expect(applyEnvTimeoutMs(600_000)).toBe(660_000);
  });
});
