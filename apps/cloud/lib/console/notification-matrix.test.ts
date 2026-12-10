import { describe, expect, test } from "bun:test";

import {
  NOTIFICATION_CHANNELS,
  NOTIFICATION_TYPES,
  type NotificationChannel,
  type NotificationType,
} from "@repo/schemas/cloud";
import {
  type NotificationMatrix,
  notificationMatrixSchema,
} from "@repo/schemas/platform";

import {
  applyPatch,
  cellEnabled,
  cellsState,
  effectivePatch,
  enabledCounts,
  groupOfType,
  isEmptyPatch,
  type MatrixPatch,
  matrixGroups,
  mergePatches,
  notificationTypeLabel,
  optimisticMatrix,
  patchCells,
} from "./notification-matrix";

const MATRIXED_TYPES: NotificationType[] = NOTIFICATION_TYPES.filter(
  (type) => type !== "test",
);

function matrixOf(value: boolean): NotificationMatrix {
  return notificationMatrixSchema.parse(
    Object.fromEntries(
      NOTIFICATION_TYPES.map((type) => [
        type,
        Object.fromEntries(
          NOTIFICATION_CHANNELS.map((channel) => [channel, value]),
        ),
      ]),
    ),
  );
}

function withCells(
  matrix: NotificationMatrix,
  cells: readonly [NotificationType, NotificationChannel, boolean][],
): NotificationMatrix {
  const copy = structuredClone(matrix);
  for (const [type, channel, value] of cells) {
    copy[type][channel] = value;
  }
  return copy;
}

describe("matrixGroups", () => {
  test("groups appear in the fixed display order", () => {
    expect(matrixGroups().map((group) => group.label)).toEqual([
      "Deploys",
      "Tasks & backups",
      "Host health",
      "Metric rules",
      "Storage",
      "Auth",
    ]);
  });

  test("the default argument is every notification type", () => {
    expect(matrixGroups(NOTIFICATION_TYPES)).toEqual(matrixGroups());
  });

  test("every type except test appears exactly once", () => {
    const placed = matrixGroups().flatMap((group) => group.types);
    expect(placed.length).toBe(MATRIXED_TYPES.length);
    expect(new Set(placed).size).toBe(placed.length);
    expect([...placed].sort()).toEqual([...MATRIXED_TYPES].sort());
  });

  test("test is not shown in any group", () => {
    const placed = matrixGroups().flatMap((group) => group.types);
    expect(placed).not.toContain("test");
  });

  test("deployment failures and production deploys sit in Deploys", () => {
    const deploys = matrixGroups().find((group) => group.label === "Deploys");
    expect(deploys?.types).toContain("deployment_failed");
    expect(deploys?.types).toContain("production_deployed");
  });

  test("no group is empty", () => {
    for (const group of matrixGroups()) {
      expect(group.types.length).toBeGreaterThan(0);
    }
  });

  test("group ids are unique", () => {
    const ids = matrixGroups().map((group) => group.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("no Other group appears when every type is known", () => {
    expect(matrixGroups().map((group) => group.id)).not.toContain("other");
  });

  test("no types gives no groups", () => {
    expect(matrixGroups([])).toEqual([]);
  });

  test("only the passed types are shown and empty groups are dropped", () => {
    const groups = matrixGroups(["production_deployed"]);
    expect(groups.length).toBe(1);
    expect(groups[0]?.label).toBe("Deploys");
    expect(groups[0]?.types).toEqual(["production_deployed"]);
  });

  test("a subset keeps the display order of the groups it touches", () => {
    const all = matrixGroups();
    const second = all[1];
    const fourth = all[3];
    const sixth = all[5];
    expect(second && fourth && sixth).toBeTruthy();
    if (!second || !fourth || !sixth) return;
    const pick = (group: { types: readonly NotificationType[] }) =>
      group.types.slice(0, 1);
    const subset = [...pick(sixth), ...pick(second), ...pick(fourth)];
    const groups = matrixGroups(subset);
    expect(groups.map((group) => group.label)).toEqual([
      second.label,
      fourth.label,
      sixth.label,
    ]);
    expect(groups.flatMap((group) => group.types).sort()).toEqual(
      [...subset].sort(),
    );
  });
});

describe("groupOfType", () => {
  test("test belongs to no group", () => {
    expect(groupOfType("test")).toBeNull();
  });

  test("deployment_failed belongs to Deploys", () => {
    expect(groupOfType("deployment_failed")?.label).toBe("Deploys");
  });

  test("job_failed and job_recovered belong to Tasks & backups", () => {
    expect(groupOfType("job_failed")?.label).toBe("Tasks & backups");
    expect(groupOfType("job_recovered")?.label).toBe("Tasks & backups");
  });

  test("every matrixed type resolves to the group that lists it", () => {
    for (const group of matrixGroups()) {
      for (const type of group.types) {
        expect(groupOfType(type)?.id).toBe(group.id);
      }
    }
  });

  test("every type other than test has a group", () => {
    for (const type of MATRIXED_TYPES) {
      expect(groupOfType(type)).not.toBeNull();
    }
  });
});

describe("notificationTypeLabel", () => {
  test("underscores become spaces and the first letter is capitalised", () => {
    expect(notificationTypeLabel("disk_usage_high")).toBe("Disk usage high");
  });

  test("api_error_rate has a hand-written label", () => {
    expect(notificationTypeLabel("api_error_rate")).toBe("API error rate");
  });

  test("auth_failure_burst has a hand-written label", () => {
    expect(notificationTypeLabel("auth_failure_burst")).toBe(
      "Failed sign-in burst",
    );
  });

  test("every label starts with a capital and carries no underscores", () => {
    for (const type of NOTIFICATION_TYPES) {
      const label = notificationTypeLabel(type);
      expect(label.length).toBeGreaterThan(0);
      expect(label).not.toContain("_");
      const first = label.charAt(0);
      expect(first).toBe(first.toUpperCase());
    }
  });
});

describe("cellEnabled", () => {
  test("reads an enabled cell as true", () => {
    expect(cellEnabled(matrixOf(true), "disk_critical", "email")).toBe(true);
  });

  test("reads a disabled cell as false", () => {
    expect(cellEnabled(matrixOf(false), "disk_critical", "email")).toBe(false);
  });

  test("reads one disabled cell without touching its neighbours", () => {
    const matrix = withCells(matrixOf(true), [
      ["memory_high", "webhook", false],
    ]);
    expect(cellEnabled(matrix, "memory_high", "webhook")).toBe(false);
    expect(cellEnabled(matrix, "memory_high", "email")).toBe(true);
    expect(cellEnabled(matrix, "disk_critical", "webhook")).toBe(true);
  });

  // The static type is exhaustive, but the API sends no row for a type it has
  // never stored; these simulate that wire shape without a cast.
  test("an absent row reads as enabled", () => {
    const matrix = matrixOf(false);
    Reflect.deleteProperty(matrix, "service_down");
    expect(cellEnabled(matrix, "service_down", "mobile")).toBe(true);
  });

  test("an absent cell in a present row reads as enabled", () => {
    const matrix = matrixOf(false);
    Reflect.deleteProperty(matrix.service_down, "mobile");
    expect(cellEnabled(matrix, "service_down", "mobile")).toBe(true);
    expect(cellEnabled(matrix, "service_down", "email")).toBe(false);
  });
});

describe("cellsState", () => {
  const types: NotificationType[] = ["disk_usage_high", "disk_critical"];
  const channels: NotificationChannel[] = ["email", "mobile"];

  test("every listed cell enabled is on", () => {
    expect(cellsState(matrixOf(true), types, channels)).toBe("on");
  });

  test("no listed cell enabled is off", () => {
    expect(cellsState(matrixOf(false), types, channels)).toBe("off");
  });

  test("some listed cells enabled is mixed", () => {
    const matrix = withCells(matrixOf(true), [
      ["disk_critical", "mobile", false],
    ]);
    expect(cellsState(matrix, types, channels)).toBe("mixed");
  });

  test("one enabled cell among disabled ones is mixed", () => {
    const matrix = withCells(matrixOf(false), [
      ["disk_usage_high", "email", true],
    ]);
    expect(cellsState(matrix, types, channels)).toBe("mixed");
  });

  test("cells outside the listed set do not count", () => {
    const matrix = withCells(matrixOf(true), [
      ["disk_critical", "webhook", false],
      ["memory_high", "email", false],
    ]);
    expect(cellsState(matrix, types, channels)).toBe("on");
  });

  test("no types is on", () => {
    expect(cellsState(matrixOf(false), [], channels)).toBe("on");
  });

  test("no channels is on", () => {
    expect(cellsState(matrixOf(false), types, [])).toBe("on");
  });

  test("absent cells count as enabled", () => {
    const matrix = matrixOf(true);
    Reflect.deleteProperty(matrix, "disk_critical");
    expect(cellsState(matrix, types, channels)).toBe("on");
  });
});

describe("patchCells", () => {
  test("sets every listed type and channel pair", () => {
    expect(
      patchCells(
        ["disk_usage_high", "memory_high"],
        ["email", "mobile"],
        false,
      ),
    ).toEqual({
      disk_usage_high: { email: false, mobile: false },
      memory_high: { email: false, mobile: false },
    });
  });

  test("sets the value given", () => {
    expect(patchCells(["task_failed"], ["webhook"], true)).toEqual({
      task_failed: { webhook: true },
    });
  });

  test("no channels gives an empty patch", () => {
    expect(patchCells(["task_failed", "backup_failed"], [], true)).toEqual({});
  });

  test("no types gives an empty patch", () => {
    expect(patchCells([], ["email"], true)).toEqual({});
  });
});

describe("applyPatch", () => {
  test("overwrites the patched cells and keeps the rest", () => {
    const matrix = matrixOf(true);
    const patch: MatrixPatch = {
      disk_critical: { email: false },
      memory_high: { mobile: false, webhook: false },
    };
    expect(applyPatch(matrix, patch)).toEqual(
      withCells(matrix, [
        ["disk_critical", "email", false],
        ["memory_high", "mobile", false],
        ["memory_high", "webhook", false],
      ]),
    );
  });

  test("a patch can turn cells back on", () => {
    const matrix = matrixOf(false);
    expect(applyPatch(matrix, { task_failed: { email: true } })).toEqual(
      withCells(matrix, [["task_failed", "email", true]]),
    );
  });

  test("an empty patch leaves the matrix equal", () => {
    const matrix = withCells(matrixOf(true), [["test", "email", false]]);
    expect(applyPatch(matrix, {})).toEqual(matrix);
  });

  test("returns a new matrix", () => {
    const matrix = matrixOf(true);
    const result = applyPatch(matrix, { disk_critical: { email: false } });
    expect(result).not.toBe(matrix);
  });

  test("does not mutate the matrix", () => {
    const matrix = matrixOf(true);
    const before = structuredClone(matrix);
    applyPatch(matrix, { disk_critical: { email: false } });
    expect(matrix).toEqual(before);
  });

  test("does not mutate the patch", () => {
    const patch: MatrixPatch = { disk_critical: { email: false } };
    const before = structuredClone(patch);
    applyPatch(matrixOf(true), patch);
    expect(patch).toEqual(before);
  });

  test("patched rows are new objects", () => {
    const matrix = matrixOf(true);
    const result = applyPatch(matrix, {
      disk_critical: { email: false },
      memory_high: { webhook: false },
    });
    expect(result.disk_critical).not.toBe(matrix.disk_critical);
    expect(result.memory_high).not.toBe(matrix.memory_high);
  });

  test("editing a patched row of the result leaves the input unchanged", () => {
    const matrix = matrixOf(true);
    const before = structuredClone(matrix);
    const result = applyPatch(matrix, { disk_critical: { email: false } });
    result.disk_critical.mobile = false;
    expect(matrix).toEqual(before);
  });
});

describe("mergePatches", () => {
  test("unions the cells of both patches", () => {
    expect(
      mergePatches(
        { disk_critical: { email: false } },
        { memory_high: { mobile: true }, disk_critical: { webhook: true } },
      ),
    ).toEqual({
      disk_critical: { email: false, webhook: true },
      memory_high: { mobile: true },
    });
  });

  test("the later patch wins on a cell both name", () => {
    expect(
      mergePatches(
        { disk_critical: { email: false, mobile: false } },
        { disk_critical: { email: true } },
      ),
    ).toEqual({ disk_critical: { email: true, mobile: false } });
  });

  test("merging with an empty patch keeps the other", () => {
    const patch: MatrixPatch = { task_failed: { webhook: false } };
    expect(mergePatches({}, patch)).toEqual(patch);
    expect(mergePatches(patch, {})).toEqual(patch);
  });

  test("applying the merge equals applying both in order", () => {
    const matrix = withCells(matrixOf(true), [
      ["service_down", "email", false],
    ]);
    const a: MatrixPatch = {
      service_down: { email: true, mobile: false },
      task_failed: { webhook: false },
    };
    const b: MatrixPatch = {
      service_down: { mobile: true },
      task_failed: { webhook: true, email: false },
    };
    expect(applyPatch(matrix, mergePatches(a, b))).toEqual(
      applyPatch(applyPatch(matrix, a), b),
    );
  });
});

describe("effectivePatch", () => {
  test("drops cells that already hold the patched value", () => {
    const matrix = matrixOf(true);
    expect(
      effectivePatch(matrix, {
        disk_critical: { email: true, webhook: false },
        memory_high: { mobile: false },
      }),
    ).toEqual({
      disk_critical: { webhook: false },
      memory_high: { mobile: false },
    });
  });

  test("drops rows left empty", () => {
    const matrix = matrixOf(true);
    expect(
      effectivePatch(matrix, {
        disk_critical: { email: true, mobile: true },
        memory_high: { webhook: false },
      }),
    ).toEqual({ memory_high: { webhook: false } });
  });

  test("a patch that changes nothing becomes empty", () => {
    const matrix = matrixOf(false);
    const result = effectivePatch(
      matrix,
      patchCells(MATRIXED_TYPES, ["email"], false),
    );
    expect(result).toEqual({});
    expect(isEmptyPatch(result)).toBe(true);
  });

  test("keeps a patch that changes everything whole", () => {
    const patch = patchCells(
      ["task_failed", "backup_failed"],
      ["email", "webhook"],
      false,
    );
    expect(effectivePatch(matrixOf(true), patch)).toEqual(patch);
  });

  test("applying the effective patch matches applying the full patch", () => {
    const matrix = withCells(matrixOf(true), [
      ["disk_critical", "email", false],
      ["memory_high", "mobile", false],
    ]);
    const patch = patchCells(
      ["disk_critical", "memory_high"],
      ["email", "mobile"],
      false,
    );
    expect(applyPatch(matrix, effectivePatch(matrix, patch))).toEqual(
      applyPatch(matrix, patch),
    );
  });
});

describe("isEmptyPatch", () => {
  test("no rows is empty", () => {
    expect(isEmptyPatch({})).toBe(true);
  });

  test("rows with no channels are empty", () => {
    expect(isEmptyPatch({ disk_critical: {}, memory_high: {} })).toBe(true);
  });

  test("one channel set is not empty", () => {
    expect(
      isEmptyPatch({ disk_critical: {}, memory_high: { email: true } }),
    ).toBe(false);
  });

  test("a channel set to false is not empty", () => {
    expect(isEmptyPatch({ task_failed: { mobile: false } })).toBe(false);
  });
});

describe("optimisticMatrix", () => {
  test("no pending patches gives a matrix equal to the server's", () => {
    const server = withCells(matrixOf(true), [
      ["auth_sign_in", "mobile", false],
    ]);
    expect(optimisticMatrix(server, [])).toEqual(server);
  });

  test("applies a pending patch over the server matrix", () => {
    const server = matrixOf(true);
    expect(
      optimisticMatrix(server, [{ disk_critical: { email: false } }]),
    ).toEqual(withCells(server, [["disk_critical", "email", false]]));
  });

  test("applies pending patches in order, the latest winning", () => {
    const server = matrixOf(true);
    expect(
      optimisticMatrix(server, [
        { disk_critical: { email: false } },
        { disk_critical: { email: true }, memory_high: { webhook: false } },
        { memory_high: { mobile: false } },
      ]),
    ).toEqual(
      withCells(server, [
        ["memory_high", "webhook", false],
        ["memory_high", "mobile", false],
      ]),
    );
  });

  test("reversing the order of conflicting patches changes the result", () => {
    const server = matrixOf(true);
    const off: MatrixPatch = { task_failed: { email: false } };
    const on: MatrixPatch = { task_failed: { email: true } };
    expect(
      cellEnabled(optimisticMatrix(server, [on, off]), "task_failed", "email"),
    ).toBe(false);
    expect(
      cellEnabled(optimisticMatrix(server, [off, on]), "task_failed", "email"),
    ).toBe(true);
  });

  test("does not mutate the server matrix", () => {
    const server = matrixOf(true);
    const before = structuredClone(server);
    optimisticMatrix(server, [{ disk_critical: { email: false } }]);
    expect(server).toEqual(before);
  });
});

describe("enabledCounts", () => {
  test("everything on counts 27 per channel", () => {
    expect(enabledCounts(matrixOf(true))).toEqual({
      email: 27,
      webhook: 27,
      mobile: 27,
    });
  });

  test("everything off counts 0 per channel", () => {
    expect(enabledCounts(matrixOf(false))).toEqual({
      email: 0,
      webhook: 0,
      mobile: 0,
    });
  });

  test("the test row is not counted", () => {
    const matrix = withCells(matrixOf(false), [
      ["test", "email", true],
      ["test", "webhook", true],
      ["test", "mobile", true],
    ]);
    expect(enabledCounts(matrix)).toEqual({ email: 0, webhook: 0, mobile: 0 });
  });

  test("counts each channel independently", () => {
    const matrix = withCells(matrixOf(true), [
      ["disk_critical", "email", false],
      ["memory_high", "email", false],
      ["task_failed", "email", false],
      ["service_down", "mobile", false],
    ]);
    expect(enabledCounts(matrix)).toEqual({
      email: 24,
      webhook: 27,
      mobile: 26,
    });
  });

  test("counts only matrixed types when some cells are on", () => {
    const matrix = withCells(matrixOf(false), [
      ["deployment_failed", "webhook", true],
      ["production_deployed", "webhook", true],
      ["test", "webhook", true],
    ]);
    expect(enabledCounts(matrix)).toEqual({ email: 0, webhook: 2, mobile: 0 });
  });
});
