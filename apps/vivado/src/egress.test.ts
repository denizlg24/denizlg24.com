import { describe, expect, test } from "bun:test";
import { ensureEgress, missingRules } from "./egress";
import type { Exec, ExecResult } from "./exec";

const RULES = [
  ...[
    "0.0.0.0/8",
    "10.0.0.0/8",
    "100.64.0.0/10",
    "127.0.0.0/8",
    "169.254.0.0/16",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "224.0.0.0/4",
    "240.0.0.0/4",
  ].map((cidr) => `-A VIVADO-EGRESS -d ${cidr} -j DROP`),
  "-A DOCKER-USER -i br-vivado -j VIVADO-EGRESS",
  "-A INPUT -i br-vivado -j DROP",
];

/** As `iptables -S` prints a host that has other rules too. */
const listing = (rules: readonly string[]) =>
  [
    "-P INPUT ACCEPT",
    "-P FORWARD DROP",
    "-N DOCKER-USER",
    "-N VIVADO-EGRESS",
    ...rules,
    "-A INPUT -i lo -j ACCEPT",
    "-A DOCKER-USER -j RETURN",
    "",
  ].join("\n");

const without = (rule: string) => RULES.filter((entry) => entry !== rule);

describe("missingRules", () => {
  test("nothing is missing from a complete listing, in any order", () => {
    expect(missingRules(listing(RULES))).toEqual([]);
    expect(missingRules(listing([...RULES].reverse()))).toEqual([]);
  });

  test.each(RULES)("%s is missed", (rule) => {
    expect(missingRules(listing(without(rule)))).toEqual([rule]);
  });

  test("an empty listing lacks them all", () => {
    expect(missingRules("").sort()).toEqual([...RULES].sort());
  });

  test.each([
    [
      "-A VIVADO-EGRESS -d 10.0.0.0/8 -j DROP",
      "-A VIVADO-EGRESS -d 10.0.0.0/8 -j ACCEPT",
    ],
    [
      "-A VIVADO-EGRESS -d 10.0.0.0/8 -j DROP",
      "-A VIVADO-EGRESS -d 10.0.0.0/8 -p tcp -j DROP",
    ],
    [
      "-A VIVADO-EGRESS -d 10.0.0.0/8 -j DROP",
      "-A OTHER -d 10.0.0.0/8 -j DROP",
    ],
    [
      "-A DOCKER-USER -i br-vivado -j VIVADO-EGRESS",
      "-A DOCKER-USER -i br-vivado2 -j VIVADO-EGRESS",
    ],
    ["-A INPUT -i br-vivado -j DROP", "-A INPUT -i br-vivado -j DROPPED"],
  ])("%s is not met by %s", (rule, lookalike) => {
    expect(missingRules(listing([...without(rule), lookalike]))).toEqual([
      rule,
    ]);
  });
});

describe("ensureEgress", () => {
  const IMAGE = "ghcr.io/example/vivado-shell:test";
  const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "" });

  /** Docker, whose helper container answers with `helper`. */
  const docker =
    (helper: () => ExecResult): Exec =>
    async (command) =>
      command.includes(IMAGE) ? helper() : ok("br-vivado\n");

  test("resolves once every rule reads back", async () => {
    await ensureEgress(
      docker(() => ok(listing(RULES))),
      IMAGE,
    );
  });

  test.each(RULES)("rejects when %s did not apply", async (rule) => {
    await expect(
      ensureEgress(
        docker(() => ok(listing(without(rule)))),
        IMAGE,
      ),
    ).rejects.toThrow();
  });

  test("rejects when the helper fails, whatever it printed", async () => {
    await expect(
      ensureEgress(
        docker(() => ({ code: 1, stdout: listing(RULES), stderr: "denied" })),
        IMAGE,
      ),
    ).rejects.toThrow();
  });

  test("rejects when Docker is not there", async () => {
    await expect(
      ensureEgress(async () => {
        throw new Error("no docker");
      }, IMAGE),
    ).rejects.toThrow();
  });
});
