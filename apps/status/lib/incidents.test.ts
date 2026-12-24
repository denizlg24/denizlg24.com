import { describe, expect, test } from "bun:test";
import { appOrigins, catalog } from "./catalog";
import { AUTO_RESOLVE_MINUTES } from "./health";
import { newAutoIncident, planIncidents } from "./incidents";
import type { Health, Service } from "./model";

const AT = "2026-12-24T08:00:00.000Z";
const now = Date.parse(AT);
const appIds = Object.keys(appOrigins);

function service(id: string, status: Health): Service {
  const known = catalog.find((item) => item.id === id);
  if (!known) throw new Error(`${id} is not in the catalog`);
  return {
    ...known,
    status,
    observed: status,
    since: AT,
    checkedAt: AT,
    evidence: [
      {
        source: "Application runtime",
        status,
        at: AT,
        latencyMs: null,
        detail: status === "down" ? "Timeout" : null,
      },
    ],
  };
}

function openedFor(services: Service[]): string[][] {
  return planIncidents({ services, open: [], now }).open.map((group) =>
    group.services.map((item) => item.id).sort(),
  );
}

const down = (ids: string[]) => ids.map((id) => service(id, "down"));

describe.each(["edge", "tunnel"])("an outage of the %s", (cause) => {
  test("opens one incident covering it and several apps", () => {
    const affected = [cause, "web", "stream", "envoy"];
    expect(openedFor(down(affected))).toEqual([[...affected].sort()]);
  });

  test("opens one incident when the apps are listed before it", () => {
    const affected = ["web", "stream", "envoy", cause];
    expect(openedFor(down(affected))).toEqual([[...affected].sort()]);
  });

  test("opens one incident when every app is down with it", () => {
    const affected = [...appIds, cause];
    expect(openedFor(down(affected))).toEqual([[...affected].sort()]);
  });

  test("leaves healthy apps out of the incident", () => {
    expect(
      openedFor([
        ...down([cause, "web", "stream"]),
        service("envoy", "operational"),
      ]),
    ).toEqual([[cause, "stream", "web"].sort()]);
  });

  test("takes in an app confirmed down after its incident opened", () => {
    const incident = newAutoIncident(
      [service(cause, "down")],
      "2026-12-24T07:58:00.000Z",
    );
    const plan = planIncidents({
      services: down([cause, "stream"]),
      open: [incident],
      now,
    });
    expect(plan.open).toEqual([]);
    expect(
      plan.merge.map((entry) => [entry.incidentId, entry.service.id]),
    ).toEqual([[incident._id, "stream"]]);
  });
});

describe("related and unrelated outages", () => {
  test("the LLM gateway and its engine share one incident", () => {
    expect(openedFor(down(["llm-gateway", "llm-engine"]))).toEqual([
      ["llm-engine", "llm-gateway"],
    ]);
    expect(openedFor(down(["llm-engine", "llm-gateway"]))).toEqual([
      ["llm-engine", "llm-gateway"],
    ]);
  });

  test("two unrelated apps open two incidents while the edge and tunnel are up", () => {
    const opened = openedFor([
      ...down(["stream", "envoy"]),
      service("edge", "operational"),
      service("tunnel", "operational"),
    ]);
    expect(opened.sort()).toEqual([["envoy"], ["stream"]]);
  });
});

describe("an edge outage while automatic incidents are open", () => {
  const cases: [name: string, open: string[][], order: string[]][] = [
    [
      "an app's incident, edge listed last",
      [["web"]],
      ["web", "stream", "envoy", "edge"],
    ],
    [
      "an app's incident, edge listed first",
      [["web"]],
      ["edge", "stream", "envoy", "web"],
    ],
    [
      "an app's incident, edge listed between the apps",
      [["web"]],
      ["stream", "edge", "web", "envoy"],
    ],
    ["the edge's own incident", [["edge"]], ["web", "stream", "envoy", "edge"]],
    [
      "a database incident",
      [["postgres"]],
      ["web", "stream", "envoy", "postgres", "edge"],
    ],
    [
      "two apps' separate incidents",
      [["web"], ["stream"]],
      ["web", "stream", "envoy", "macros", "edge"],
    ],
  ];

  test.each(cases)(
    "places each newly down service exactly once beside %s",
    (_name, open, order) => {
      const plan = planIncidents({
        services: down(order),
        open: open.map((ids, index) => ({
          ...newAutoIncident(down(ids), "2026-12-24T07:50:00.000Z"),
          _id: `auto:${index}`,
        })),
        now,
      });
      const placed = [
        ...plan.open.flatMap((group) => group.services.map((item) => item.id)),
        ...plan.merge.map((entry) => entry.service.id),
      ];
      const alreadyNamed = open.flat();
      expect(placed.sort()).toEqual(
        order.filter((id) => !alreadyNamed.includes(id)).sort(),
      );
    },
  );
});

describe("a recovered incident joined by a related outage", () => {
  const minutesAgo = (minutes: number) =>
    new Date(now - minutes * 60_000).toISOString();
  const plan = (recoveredAt: string | null, services: Service[]) => {
    const incident = {
      ...newAutoIncident([service("llm-engine", "down")], minutesAgo(60)),
      recoveredAt,
    };
    const { open, merge, recover, regress, resolve } = planIncidents({
      services,
      open: [incident],
      now,
    });
    const named = (entries: { incidentId: string; service: Service }[]) =>
      entries.map((entry) => [entry.incidentId, entry.service.id]);
    return {
      id: incident._id,
      open,
      recover,
      resolve,
      merge: named(merge),
      regress: named(regress),
    };
  };
  const engine = service("llm-engine", "operational");
  const gateway = service("llm-gateway", "down");
  const orders: [string, Service[]][] = [
    ["first", [gateway, engine]],
    ["last", [engine, gateway]],
  ];
  const due = minutesAgo(AUTO_RESOLVE_MINUTES + 1);

  test.each(orders)(
    "regresses instead of resolving with the outage listed %s",
    (_order, services) => {
      const { id, ...planned } = plan(due, services);
      expect(planned).toEqual({
        open: [],
        merge: [[id, "llm-gateway"]],
        recover: [],
        regress: [[id, "llm-gateway"]],
        resolve: [],
      });
    },
  );

  test.each(orders)(
    "is not recovered by its own service with the outage listed %s",
    (_order, services) => {
      const { id, ...planned } = plan(null, services);
      expect(planned).toMatchObject({
        open: [],
        merge: [[id, "llm-gateway"]],
        recover: [],
        resolve: [],
      });
    },
  );

  test("still resolves when nothing joins it", () => {
    const { id, ...planned } = plan(due, [
      engine,
      service("llm-gateway", "operational"),
    ]);
    expect(planned).toEqual({
      open: [],
      merge: [],
      recover: [],
      regress: [],
      resolve: [id],
    });
  });
});

describe("services related to an open incident only through one another", () => {
  const permutations = (ids: string[]): string[][] =>
    ids.length === 0
      ? [[]]
      : ids.flatMap((id) =>
          permutations(ids.filter((other) => other !== id)).map((rest) => [
            id,
            ...rest,
          ]),
        );
  const planFor = (ids: string[]) => {
    const incident = newAutoIncident(down(["web"]), "2026-12-24T07:50:00.000Z");
    const { open, merge } = planIncidents({
      services: down(ids),
      open: [incident],
      now,
    });
    return {
      opened: open.map((group) => group.services.map((item) => item.id)),
      elsewhere: merge.filter((entry) => entry.incidentId !== incident._id),
      joined: merge.map((entry) => entry.service.id).sort(),
    };
  };
  const joined = ["edge", "envoy", "stream"];

  test.each(permutations(["web", "envoy", "stream", "edge"]))(
    "all join it when listed as %s, %s, %s, %s",
    (...order) => {
      expect(planFor(order)).toEqual({ opened: [], elsewhere: [], joined });
    },
  );

  test.each([
    [["scheduler", "web", "envoy", "stream", "edge"]],
    [["web", "envoy", "scheduler", "stream", "edge"]],
    [["web", "envoy", "stream", "edge", "scheduler"]],
  ])("leave an unrelated outage its own incident in %p", (order) => {
    expect(planFor(order)).toEqual({
      opened: [["scheduler"]],
      elsewhere: [],
      joined,
    });
  });
});
