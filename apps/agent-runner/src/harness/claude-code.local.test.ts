import { describe, expect, test } from "bun:test";
import {
  type ClaimedRun,
  DEFAULT_RUN_CONFIG,
  type RunCredential,
  type SprintSlotKind,
} from "@repo/schemas";
import { claimedRun } from "../test-fixtures";
import { ClaudeCodeHarness, credentialEnv } from "./claude-code";
import { HarnessConfigError, type HarnessLaunch } from "./types";

const LOCAL_KEY = `llms_${"aB3-_xYz9Q".repeat(4)}k7P`;
const MODEL = "qwen4-35b";
const credentials = {
  subscriptionToken: "sk-ant-oat01-subscription",
  gatewayKey: "vck_gateway",
  gatewayBaseUrl: "https://ai-gateway.vercel.sh",
  localKey: LOCAL_KEY,
  localBaseUrl: "https://llms.denizlg24.com",
};
const { localKey: _localKey, ...withoutLocalKey } = credentials;

function run(
  kind: SprintSlotKind,
  credential: RunCredential,
  model = MODEL,
): ClaimedRun {
  const base = claimedRun();
  return {
    ...base,
    sprint: {
      ...base.sprint,
      branch: "incident-fix/7",
      incident: {
        id: "auto:1",
        issueUrl: "https://github.com/denizlg24/sprint-e2e/issues/7",
        issueNumber: 7,
      },
    },
    slot: { ...base.slot, kind },
    config: { ...DEFAULT_RUN_CONFIG, credential, model },
  };
}

function launch(claimed: ClaimedRun): HarnessLaunch {
  return {
    run: claimed,
    paths: {
      worktree: "/runs/x",
      mirror: "/mirrors/denizlg24/sprint-e2e.git",
      out: "/out",
      context: "/out/context/SPRINT.md",
      findings: "/out/context/findings.json",
      result: "/out/result.json",
    },
    git: {
      mergeBase: "a".repeat(40),
      head: "b".repeat(40),
      baseTip: "c".repeat(40),
    },
    identity: { name: "Sprint Agent", email: "sprint@denizlg24.com" },
  };
}

const command = (claimed: ClaimedRun, held = credentials) =>
  new ClaudeCodeHarness(held).command(launch(claimed));

describe("an incident fix on the local credential", () => {
  const { env, args, entrypoint } = command(run("incident-fix", "local"));

  test("talks to the local gateway with its key", () => {
    expect(env.ANTHROPIC_BASE_URL).toBe("https://llms.denizlg24.com");
    expect(Object.values(env)).toContain(LOCAL_KEY);
  });

  test("holds neither the Claude token nor the other gateway", () => {
    expect(env).not.toHaveProperty("CLAUDE_CODE_OAUTH_TOKEN");
    const values = Object.values(env).join("\n");
    expect(values).not.toContain(credentials.subscriptionToken);
    expect(values).not.toContain(credentials.gatewayKey);
    expect(values).not.toContain(credentials.gatewayBaseUrl);
  });

  test("resolves every model alias to the run's model", () => {
    expect(env).toMatchObject({
      ANTHROPIC_DEFAULT_HAIKU_MODEL: MODEL,
      ANTHROPIC_DEFAULT_SONNET_MODEL: MODEL,
      ANTHROPIC_DEFAULT_OPUS_MODEL: MODEL,
      CLAUDE_CODE_SUBAGENT_MODEL: MODEL,
    });
    expect(args[args.indexOf("--model") + 1]).toBe(MODEL);
  });

  test("follows the run's model, not a fixed one", () => {
    const other = command(run("incident-fix", "local", "other-model")).env;
    expect(other.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe("other-model");
    expect(Object.values(other).join("\n")).not.toContain(MODEL);
  });

  test("keeps the key off the command line", () => {
    expect([entrypoint, ...args].join("\n")).not.toContain(LOCAL_KEY);
  });

  test("gives the key to the container once, under one name", () => {
    const holding = Object.entries(env).filter(([, value]) =>
      value.includes(LOCAL_KEY),
    );
    expect(holding).toHaveLength(1);
  });
});

describe("a run that cannot be authenticated as asked", () => {
  test("is refused without the local key", () => {
    const claimed = run("incident-fix", "local");
    expect(() =>
      new ClaudeCodeHarness(withoutLocalKey).command(launch(claimed)),
    ).toThrow(HarnessConfigError);
    expect(() => credentialEnv(claimed, withoutLocalKey)).toThrow(
      HarnessConfigError,
    );
  });

  test.each(["subscription", "gateway"] as const)(
    "is refused when an incident fix asks for %s",
    (credential) => {
      expect(() =>
        command(run("incident-fix", credential, "claude-opus-5-5")),
      ).toThrow(HarnessConfigError);
    },
  );
});

describe("a run on another credential", () => {
  const kinds = [
    "implement",
    "review",
    "fix-review",
    "release",
    "custom",
  ] as const;
  test.each(["subscription", "gateway"] as const)(
    "never receives the local key or gateway on %s",
    (credential) => {
      for (const kind of kinds) {
        const { env, args } = command(run(kind, credential, "claude-opus-5-5"));
        const everything = [...Object.values(env), ...args].join("\n");
        expect(everything).not.toContain(LOCAL_KEY);
        expect(everything).not.toContain("llms.denizlg24.com");
      }
    },
  );
});
