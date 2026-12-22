import { describe, expect, it } from "vitest";

import {
  messageBusBinding,
  restBinding,
  storageBinding,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { reachChanges } from "./diffReach.js";

import type { BehavioralSummary, Effect } from "@suss/behavioral-ir";

const CONFIDENT = { source: "inferred_static", level: "high" } as const;

/** A read of one table, as a pack records it. */
function readsOrders(fields = ["orderId"]): Effect {
  return {
    type: "interaction",
    binding: storageBinding({
      recognition: "aws-dynamodb-query",
      storageSystem: "aws.dynamodb",
      scope: "default",
      container: "orders",
    }),
    callee: "docClient.query",
    interaction: {
      class: "storage-access",
      kind: "read",
      fields,
      selector: ["orderId"],
      operation: "query",
    },
  };
}

function calls(callee: string, target: string): Effect {
  return { type: "invocation", callee, args: [], async: true, summary: target };
}

/** A function somewhere in the project, with whatever it does in one transition. */
function unit(
  name: string,
  file: string,
  effects: Effect[],
  line = 1,
): BehavioralSummary {
  return {
    kind: "library",
    location: {
      file,
      range: { start: line, end: line + 10 },
      exportName: name,
    },
    identity: {
      name,
      exportPath: [name],
      boundaryBinding: null,
      id: `test::${file}::${name}`,
    },
    inputs: [],
    transitions: [
      {
        id: `${name}:1`,
        conditions: [],
        output: { type: "return", value: null },
        effects,
        location: { start: line, end: line + 5 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: CONFIDENT,
  };
}

/** The route requests come in at. */
function route(effects: Effect[]): BehavioralSummary {
  return {
    ...unit("show", "src/routes.ts", effects, 100),
    kind: "handler",
    identity: {
      name: "show",
      exportPath: ["show"],
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "express",
        method: "GET",
        path: "/orders/{id}",
      }),
      id: "test::src/routes.ts::show",
    },
  };
}

const CALLS_STORE = calls("loadOrder", "test::src/store.ts::loadOrder");
const CALLS_ROW = calls("readRow", "test::src/row.ts::readRow");

describe("what a boundary reaches, between two runs", () => {
  it("reports a table a route now reads through the function it calls", () => {
    const before = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", []),
    ];
    const after = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    const [change] = reachChanges(before, after);

    expect(change?.boundary).toBe("GET /orders/{id}");
    expect(change?.gained).toMatchObject([
      {
        relation: "reads",
        label: "aws.dynamodb:orders",
        boundary: "aws.dynamodb:orders",
        through: ["loadOrder"],
        accesses: [{ fields: ["orderId"], by: ["orderId"] }],
      },
    ]);
    expect(change?.lost).toEqual([]);
  });

  it("keeps the columns of every access to a table the route reaches more than once", () => {
    const after = [
      route([CALLS_STORE, readsOrders(["total"])]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    const [change] = reachChanges([], after);

    expect(change?.gained[0]?.through).toEqual([]);
    expect(change?.gained[0]?.accesses.map((access) => access.fields)).toEqual([
      ["total"],
      ["orderId"],
    ]);
  });

  it("reports a table a route stopped reading", () => {
    const before = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];
    const after = [route([CALLS_STORE]), unit("loadOrder", "src/store.ts", [])];

    const [change] = reachChanges(before, after);

    expect(change?.lost.map((effect) => effect.label)).toEqual([
      "aws.dynamodb:orders",
    ]);
  });

  it("keeps every call it took to get there", () => {
    const before = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [CALLS_ROW]),
      unit("readRow", "src/row.ts", []),
    ];
    const after = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [CALLS_ROW]),
      unit("readRow", "src/row.ts", [readsOrders()]),
    ];

    const [change] = reachChanges(before, after);

    expect(change?.gained[0]?.through).toEqual(["loadOrder", "readRow"]);
  });

  it("says a call that picks its function at run time may run this one", () => {
    const picks: Effect = {
      type: "invocation",
      callee: "LOADERS[kind]",
      args: [],
      async: true,
      possibleSummaries: [
        "test::src/store.ts::loadOrder",
        "test::src/row.ts::readRow",
      ],
    };
    const after = [
      route([picks]),
      unit("loadOrder", "src/store.ts", [CALLS_ROW]),
      unit("readRow", "src/row.ts", [readsOrders()]),
    ];

    const [change] = reachChanges([route([]), ...after.slice(1)], after);

    expect(change?.gained).toMatchObject([
      {
        label: "aws.dynamodb:orders",
        through: ["LOADERS[kind], which may run readRow"],
        possible: true,
      },
    ]);
  });

  it("says a job the route enqueues runs later", () => {
    const queue = messageBusBinding({
      recognition: "activejob",
      messageBus: "activejob",
      channel: "ExportJob",
    });
    const enqueues: Effect = {
      type: "interaction",
      binding: queue,
      callee: "ExportJob.perform_later",
      interaction: { class: "message-send" },
    };
    const job: BehavioralSummary = {
      ...unit("perform", "app/jobs/export_job.rb", [readsOrders()]),
      kind: "consumer",
    };
    job.identity.boundaryBinding = queue;

    const [change] = reachChanges([], [route([enqueues]), job]);
    const read = change?.gained.find((effect) => effect.relation === "reads");

    expect(read?.through).toEqual([
      "ExportJob.perform_later, which perform runs later",
    ]);
    expect(read).not.toHaveProperty("possible");
  });

  it("leaves a chain of certain calls unmarked", () => {
    const [change] = reachChanges(
      [],
      [
        route([CALLS_STORE]),
        unit("loadOrder", "src/store.ts", [readsOrders()]),
      ],
    );

    expect(change?.gained[0]).not.toHaveProperty("possible");
  });

  describe("when a call that picks its function at run time isn't the only way there", () => {
    const mayRun = (callee: string, target: string): Effect => ({
      type: "invocation",
      callee,
      args: [],
      async: true,
      possibleSummaries: [target],
    });
    const gained = (after: BehavioralSummary[]) =>
      reachChanges([], after)[0]?.gained.filter(
        (effect) => effect.relation === "reads",
      );
    const readRow = unit("readRow", "src/row.ts", [readsOrders()]);

    it("takes the certain call to the same function", () => {
      const found = gained([
        route([
          mayRun("LOADERS[kind]", "test::src/row.ts::readRow"),
          CALLS_ROW,
        ]),
        readRow,
      ]);
      expect(found).toMatchObject([{ through: ["readRow"] }]);
      expect(found?.[0]).not.toHaveProperty("possible");
    });

    it("takes a longer chain of certain calls", () => {
      const found = gained([
        route([
          mayRun("LOADERS[kind]", "test::src/row.ts::readRow"),
          CALLS_STORE,
        ]),
        unit("loadOrder", "src/store.ts", [CALLS_ROW]),
        readRow,
      ]);
      expect(found).toMatchObject([{ through: ["loadOrder", "readRow"] }]);
      expect(found?.[0]).not.toHaveProperty("possible");
    });

    it("takes a function that surely runs over a nearer one that touches the same table", () => {
      const found = gained([
        route([
          mayRun("HOOKS[kind]", "test::src/audit.ts::audit"),
          CALLS_STORE,
        ]),
        unit("audit", "src/audit.ts", [readsOrders(["total"])]),
        unit("loadOrder", "src/store.ts", [CALLS_ROW]),
        readRow,
      ]);
      expect(found).toMatchObject([{ through: ["loadOrder", "readRow"] }]);
      expect(found?.[0]).not.toHaveProperty("possible");
      expect(found?.[0]?.accesses).toHaveLength(2);
    });

    it("takes the callee that sorts first between two chains alike", () => {
      const found = gained([
        route([
          calls("second", "test::src/second.ts::second"),
          calls("first", "test::src/first.ts::first"),
        ]),
        unit("second", "src/second.ts", [CALLS_ROW]),
        unit("first", "src/first.ts", [CALLS_ROW]),
        readRow,
      ]);
      expect(found).toMatchObject([{ through: ["first", "readRow"] }]);
    });
  });

  it("says nothing about a route whose reach is the same on both sides", () => {
    const summaries = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    expect(reachChanges(summaries, summaries)).toEqual([]);
  });

  it("marks a route that is new as added, with everything it reaches", () => {
    const after = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    const [change] = reachChanges([], after);

    expect(change?.change).toBe("added");
    expect(change?.gained.map((effect) => effect.label)).toEqual([
      "aws.dynamodb:orders",
    ]);
  });

  it("leaves the boundary a route serves out of what it reaches", () => {
    const after = [route([])];

    expect(reachChanges([], after)).toEqual([]);
  });

  it("marks a route that is gone as removed, with what it used to reach", () => {
    const before = [
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    const [change] = reachChanges(before, []);

    expect(change?.change).toBe("removed");
    expect(change?.lost.map((effect) => effect.label)).toEqual([
      "aws.dynamodb:orders",
    ]);
  });

  it("leaves the other route of an action routed twice out of what each reaches", () => {
    const routedAs = (method: string): BehavioralSummary => {
      const one = route([CALLS_STORE]);
      return {
        ...one,
        identity: {
          ...one.identity,
          boundaryBinding: restBinding({
            transport: "http",
            recognition: "rails",
            method,
            path: "/profile",
          }),
          id: `test::src/routes.ts::show#${method}`,
        },
      };
    };
    const after = [
      routedAs("PATCH"),
      routedAs("PUT"),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    const changes = reachChanges([], after);

    expect(changes.map((change) => change.boundary).sort()).toEqual([
      "PATCH /profile",
      "PUT /profile",
    ]);
    for (const change of changes) {
      expect(change.gained.map((effect) => effect.label)).toEqual([
        "aws.dynamodb:orders",
      ]);
    }
  });

  it("takes one route bound to a boundary twice as one route", () => {
    const twice = [
      route([CALLS_STORE]),
      route([CALLS_STORE]),
      unit("loadOrder", "src/store.ts", [readsOrders()]),
    ];

    expect(reachChanges([], twice)).toHaveLength(1);
  });

  it("leaves a call from one function to another out of what a route reaches", () => {
    const inProcess: BehavioralSummary = {
      ...unit("loadOrder", "src/store.ts", []),
      identity: {
        name: "loadOrder",
        exportPath: ["loadOrder"],
        boundaryBinding: {
          transport: "in-process",
          semantics: { name: "function-call" },
          recognition: "reachable",
        },
        id: "test::src/store.ts::loadOrder",
      },
    };

    expect(reachChanges([], [route([CALLS_STORE]), inProcess])).toEqual([]);
  });

  it("counts what a wrapper reads once, through the chain the route records", () => {
    const wrapper = unit("requireCaller", "src/auth.ts", [readsOrders()], 20);
    const wrapped: BehavioralSummary = {
      ...route([]),
      metadata: withWrapperMetadata(undefined, {
        applied: [{ file: "src/auth.ts", name: "requireCaller", line: 20 }],
      }),
    };

    const [change] = reachChanges([], [wrapped, wrapper]);

    expect(change?.gained).toMatchObject([
      {
        relation: "reads",
        label: "aws.dynamodb:orders",
        boundary: "aws.dynamodb:orders",
        through: ["requireCaller"],
      },
    ]);
    expect(change?.gained).toHaveLength(1);
  });
});
