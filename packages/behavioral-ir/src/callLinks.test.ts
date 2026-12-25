/**
 * A call an adapter placed links to the summary declared there, by
 * location and nothing else, so the same step serves every language.
 */

import { describe, expect, it } from "vitest";

import {
  CallTargets,
  declarationKey,
  linkCallsToSummaries,
  placeArgTargets,
  placeCalleeParameters,
  placeCalls,
  placePossibleCalls,
  placeReceiverClasses,
  ReceiverClasses,
  recordParameterGaps,
  sameDeclarations,
  TargetPlacements,
} from "./callLinks.js";

import type { DeclaredAt, ParameterCall } from "./callLinks.js";
import type { BehavioralSummary } from "./index.js";

type Call =
  | string
  | {
      callee: string;
      declaredAt?: DeclaredAt;
      argsDeclaredAt?: Record<string, DeclaredAt>;
      possibleDeclaredAt?: DeclaredAt[];
    };

function summary(over: {
  name: string;
  file: string;
  id?: string;
  start?: number;
  calls?: Call[];
  nameKind?: BehavioralSummary["identity"]["nameKind"];
  kind?: BehavioralSummary["kind"];
}): BehavioralSummary {
  const start = over.start ?? 1;
  return {
    kind: over.kind ?? "handler",
    location: {
      file: over.file,
      range: { start, end: start + 8 },
      span: { start: start * 10, end: start * 10 + 80 },
      exportName: over.name,
    },
    identity: {
      ...(over.id === undefined ? {} : { id: over.id }),
      name: over.name,
      ...(over.nameKind === undefined ? {} : { nameKind: over.nameKind }),
      exportPath: [over.name],
      boundaryBinding: null,
    },
    inputs: [],
    transitions: [
      {
        id: "t1",
        conditions: [],
        output: { type: "void" },
        effects: (over.calls ?? []).map((call) => ({
          type: "invocation" as const,
          ...(typeof call === "string" ? { callee: call } : call),
          args: [],
          async: false,
        })),
        location: { start, end: start + 8 },
        isDefault: true,
      },
    ],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

const declaredAt = (of: BehavioralSummary): DeclaredAt => ({
  file: of.location.file,
  span: of.location.span as { start: number; end: number },
});

const callsOf = (summary: BehavioralSummary) =>
  summary.transitions.flatMap((t) =>
    t.effects.flatMap((e) =>
      e.type === "invocation" ? [{ callee: e.callee, reaches: e.summary }] : [],
    ),
  );

const argEffectOf = (summary: BehavioralSummary) =>
  summary.transitions[0]?.effects[0];

describe("CallTargets", () => {
  it("finds the summary a call reaches before calls are linked and after", () => {
    const called = summary({
      name: "read",
      file: "src/store.py",
      id: "svc::src/store.py::read",
      start: 30,
    });
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: [
        { callee: "store.read", declaredAt: declaredAt(called) },
        "elsewhere",
      ],
    });
    const [placed, unplaced] = caller.transitions[0]?.effects ?? [];
    const before = new CallTargets([caller, called]);

    expect(
      placed?.type === "invocation" && before.reachedBy(placed, caller),
    ).toBe(called);
    expect(
      unplaced?.type === "invocation" && before.reachedBy(unplaced, caller),
    ).toBe(null);

    linkCallsToSummaries([caller, called]);
    const after = new CallTargets([caller, called]);
    const linked = caller.transitions[0]?.effects[0];

    expect(
      linked?.type === "invocation" && after.reachedBy(linked, caller),
    ).toBe(called);
    expect(
      after.reachedBy(
        {
          type: "invocation",
          callee: "x",
          summary: "gone",
          args: [],
          async: false,
        },
        caller,
      ),
    ).toBe(null);
  });
});

describe("linkCallsToSummaries", () => {
  it("links a placed call to the summary declared there", () => {
    const called = summary({
      name: "read",
      file: "src/store.py",
      id: "svc::src/store.py::read",
      start: 30,
    });
    const nearby = summary({ name: "read", file: "src/h.py", start: 30 });
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: [{ callee: "store.read", declaredAt: declaredAt(called) }],
    });

    linkCallsToSummaries([caller, called, nearby]);

    expect(callsOf(caller)).toEqual([
      { callee: "store.read", reaches: "svc::src/store.py::read" },
    ]);
    expect(caller.transitions[0]?.effects[0]).not.toHaveProperty("declaredAt");
  });

  it("links a call placed on a subclass to the summary of the method on that subclass", () => {
    const own = summary({
      name: "call",
      file: "app/base.rb",
      id: "app/base.rb::BaseService.call",
      start: 3,
    });
    const onSubclass = {
      ...summary({
        name: "call",
        file: "app/base.rb",
        id: "app/base.rb::CreateService.call",
        start: 3,
      }),
      receiverClass: { file: "app/create.rb", name: "CreateService" },
    };
    const place = declaredAt(own);
    const caller = summary({
      name: "create",
      file: "app/controller.rb",
      calls: [
        {
          callee: "CreateService.call",
          declaredAt: { ...place, receiverClass: onSubclass.receiverClass },
        },
        { callee: "BaseService.call", declaredAt: place },
        {
          callee: "VoidService.call",
          declaredAt: {
            ...place,
            receiverClass: { file: "app/void.rb", name: "VoidService" },
          },
        },
      ],
    });

    linkCallsToSummaries([caller, onSubclass, own]);

    expect(callsOf(caller)).toEqual([
      {
        callee: "CreateService.call",
        reaches: "app/base.rb::CreateService.call",
      },
      { callee: "BaseService.call", reaches: "app/base.rb::BaseService.call" },
      // No summary on VoidService, since the method does the same there.
      { callee: "VoidService.call", reaches: "app/base.rb::BaseService.call" },
    ]);
  });

  it("names a summary without an id by its file and export path", () => {
    const called = summary({ name: "read", file: "src/store.py", start: 30 });
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: [{ callee: "read", declaredAt: declaredAt(called) }],
    });

    linkCallsToSummaries([caller, called]);

    expect(callsOf(caller)[0]?.reaches).toBe("src/store.py::read");
  });

  it("links to a provider when one body has several summaries", () => {
    // One function, exported through two packages and calling out to a
    // third: a consumer reading and two provider readings, all at one place.
    const asConsumer = summary({
      name: "read",
      file: "src/store.ts",
      id: "@ex/db::src/store.ts::read",
      start: 30,
      kind: "caller",
    });
    const asInner = summary({
      name: "read",
      file: "src/store.ts",
      id: "@ex/inner::src/store.ts::read",
      start: 30,
      kind: "library",
    });
    const asOuter = summary({
      name: "read",
      file: "src/store.ts",
      id: "@ex/outer::src/store.ts::read",
      start: 30,
      kind: "library",
    });
    const caller = summary({
      name: "handler",
      file: "src/h.ts",
      calls: [{ callee: "read", declaredAt: declaredAt(asInner) }],
    });

    linkCallsToSummaries([caller, asConsumer, asInner, asOuter]);

    expect(callsOf(caller)).toEqual([
      { callee: "read", reaches: "@ex/inner::src/store.ts::read" },
    ]);
  });

  it("links to the first summary at a place when none is a provider", () => {
    const first = summary({
      name: "read",
      file: "src/store.ts",
      id: "one",
      start: 30,
      kind: "caller",
    });
    const second = summary({
      name: "read",
      file: "src/store.ts",
      id: "two",
      start: 30,
      kind: "caller",
    });
    const caller = summary({
      name: "handler",
      file: "src/h.ts",
      calls: [{ callee: "read", declaredAt: declaredAt(first) }],
    });

    linkCallsToSummaries([caller, first, second]);

    expect(callsOf(caller)).toEqual([{ callee: "read", reaches: "one" }]);
  });

  it("falls back to a same-file name for a call nobody placed", () => {
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: ["load"],
    });
    const near = summary({ name: "load", file: "src/h.py", start: 30 });
    const far = summary({ name: "load", file: "src/other.py" });

    linkCallsToSummaries([caller, near, far]);

    expect(callsOf(caller)[0]?.reaches).toBe("src/h.py::load");
  });

  it("keeps the link of a call that a route shares with the middleware around it", () => {
    const redirect = summary({ name: "redirect", file: "src/helpers.js" });
    const middleware = summary({
      name: "trimPath",
      file: "src/server.js",
      calls: [
        {
          callee: "helpers.redirect",
          declaredAt: {
            file: "src/helpers.js",
            span: { start: 10, end: 90 },
          },
        },
      ],
    });
    const route = summary({ name: "get", file: "src/login.js" });
    route.transitions = [...middleware.transitions];
    const sameName = summary({
      name: "redirect",
      file: "src/login.js",
      start: 30,
    });

    linkCallsToSummaries([middleware, route, redirect, sameName]);

    expect(callsOf(route)).toEqual([
      { callee: "helpers.redirect", reaches: "src/helpers.js::redirect" },
    ]);
  });

  it("never links a call to a label", () => {
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: ["all"],
    });
    const label = summary({
      name: "all",
      file: "src/h.py",
      start: 30,
      nameKind: "label",
    });

    linkCallsToSummaries([caller, label]);

    expect(callsOf(caller)).toEqual([{ callee: "all", reaches: undefined }]);
  });

  it("leaves an effect that is not a call as it was", () => {
    const caller = summary({ name: "handler", file: "src/h.py" });
    const read = {
      type: "interaction" as const,
      interaction: {
        class: "storage-access" as const,
        target: { system: "postgresql", collection: "orders" },
        operation: "read" as const,
      },
      target: "orders",
      operation: "read",
    };
    caller.transitions[0]?.effects.push(read as never);

    linkCallsToSummaries([caller]);

    expect(caller.transitions[0]?.effects).toEqual([read]);
  });

  it("links an argument that is itself a project function to the summary declared there", () => {
    const handler = summary({
      name: "recordMountStatement",
      file: "src/routers.py",
      id: "svc::src/routers.py::recordMountStatement",
      start: 30,
    });
    const caller = summary({
      name: "collectMounts",
      file: "src/routers.py",
      calls: [
        {
          callee: "walkStatements",
          argsDeclaredAt: { "3": declaredAt(handler) },
        },
      ],
    });

    linkCallsToSummaries([caller, handler]);

    expect(argEffectOf(caller)).toMatchObject({
      argsSummary: { "3": "svc::src/routers.py::recordMountStatement" },
    });
    expect(argEffectOf(caller)).not.toHaveProperty("argsDeclaredAt");
  });

  it("drops argsDeclaredAt with no argsSummary when nothing here is declared there", () => {
    const caller = summary({
      name: "collectMounts",
      file: "src/routers.py",
      calls: [
        {
          callee: "walkStatements",
          argsDeclaredAt: {
            "3": {
              file: "node_modules/lib/index.d.ts",
              span: { start: 0, end: 1 },
            },
          },
        },
      ],
    });

    linkCallsToSummaries([caller]);

    const effect = argEffectOf(caller);
    expect(effect).not.toHaveProperty("argsDeclaredAt");
    expect(effect).not.toHaveProperty("argsSummary");
  });

  it("links each function a table call may run to the summary declared there", () => {
    const init = summary({
      name: "runInit",
      file: "src/commands.ts",
      id: "cli::src/commands.ts::runInit",
      start: 10,
    });
    const check = summary({
      name: "runCheck",
      file: "src/commands.ts",
      id: "cli::src/commands.ts::runCheck",
      start: 30,
    });
    const caller = summary({
      name: "dispatch",
      file: "src/run.ts",
      calls: [
        {
          callee: "run",
          possibleDeclaredAt: [
            declaredAt(check),
            declaredAt(init),
            { file: "node_modules/lib/index.d.ts", span: { start: 0, end: 1 } },
          ],
        },
      ],
    });

    linkCallsToSummaries([caller, init, check]);

    expect(argEffectOf(caller)).toMatchObject({
      possibleSummaries: [
        "cli::src/commands.ts::runCheck",
        "cli::src/commands.ts::runInit",
      ],
    });
    expect(argEffectOf(caller)).not.toHaveProperty("possibleDeclaredAt");
    expect(argEffectOf(caller)).not.toHaveProperty("summary");
  });

  it.each([
    ["with a summary", ["app::src/gold.ts::close"]],
    ["without a summary", undefined],
  ])(
    "doesn't pick the function in the caller's file when a call may run one %s elsewhere",
    (_which, possible) => {
      const nearby = summary({ name: "close", file: "src/run.ts", start: 30 });
      const gold = summary({
        name: "close",
        file: "src/gold.ts",
        id: "app::src/gold.ts::close",
        start: 10,
      });
      const caller = summary({
        name: "end",
        file: "src/run.ts",
        calls: [
          { callee: "account.close", possibleDeclaredAt: [declaredAt(gold)] },
        ],
      });
      // A route shares the calls of the middleware around it, so the same call comes up twice.
      const route = { ...caller, identity: { ...caller.identity, name: "go" } };
      const all = [
        caller,
        route,
        nearby,
        ...(possible === undefined ? [] : [gold]),
      ];

      linkCallsToSummaries(all);

      const linked = argEffectOf(caller);
      expect(linked).not.toHaveProperty("summary");
      expect(linked?.type === "invocation" && linked.possibleSummaries).toEqual(
        possible,
      );
    },
  );

  it("doesn't find one function for a linked call that may run several", () => {
    const nearby = summary({ name: "close", file: "src/run.ts", start: 30 });
    const caller = summary({
      name: "end",
      file: "src/run.ts",
      calls: [
        {
          callee: "account.close",
          possibleDeclaredAt: [declaredAt(nearby)],
        },
      ],
    });

    linkCallsToSummaries([caller, nearby]);

    const linked = argEffectOf(caller);
    expect(
      linked?.type === "invocation" &&
        new CallTargets([caller, nearby]).reachedBy(linked, caller),
    ).toBe(null);
  });

  it("spells a declaration key by file and offsets", () => {
    expect(declarationKey("src/h.py", { start: 3, end: 9 })).toBe(
      "src/h.py:3-9",
    );
  });
});

describe("sameDeclarations", () => {
  const run = { file: "app/base.rb", span: { start: 10, end: 40 } };
  const subRun = { file: "app/sub.rb", span: { start: 5, end: 30 } };
  const onSub = {
    ...run,
    receiverClass: { file: "app/sub.rb", name: "Sub" },
  };

  it("counts two scans the same when their calls go to the same places, whatever subclass each runs on", () => {
    expect(
      sameDeclarations(
        {
          targets: new Map([["run", run]]),
          argTargets: new Map([["each", new Map([[0, run]])]]),
          possibleTargets: new Map([["send", [run, subRun]]]),
        },
        {
          targets: new Map([["run", onSub]]),
          argTargets: new Map([["each", new Map([[0, onSub]])]]),
          possibleTargets: new Map([["send", [onSub, subRun]]]),
        },
      ),
    ).toBe(true);
    expect(sameDeclarations({}, {})).toBe(true);
  });

  it("tells them apart when one call goes somewhere else", () => {
    expect(
      sameDeclarations(
        { targets: new Map([["run", run]]) },
        { targets: new Map([["run", subRun]]) },
      ),
    ).toBe(false);
    expect(
      sameDeclarations(
        { argTargets: new Map([["each", new Map([[0, run]])]]) },
        { argTargets: new Map([["each", new Map([[1, run]])]]) },
      ),
    ).toBe(false);
    expect(
      sameDeclarations({ possibleTargets: new Map([["send", [run]]]) }, {}),
    ).toBe(false);
  });
});

describe("TargetPlacements", () => {
  const at = (start: number): DeclaredAt => ({
    file: "src/h.py",
    span: { start, end: start + 8 },
  });

  it("keeps the first place a callee was declared", () => {
    const placements = new TargetPlacements();
    placements.place("helper", at(10));

    expect(placements.targets).toEqual(new Map([["helper", at(10)]]));
  });

  it("keeps the functions a table call may run, in one order whatever order they came in", () => {
    const placements = new TargetPlacements();
    placements.placePossible("run", [at(20), at(10)]);
    placements.placePossible("run", [at(10), at(20)]);

    expect(placements.possibleTargets).toEqual(
      new Map([["run", [at(10), at(20)]]]),
    );
  });

  it("settles a callee text placed at two sets of possible functions to nothing", () => {
    const placements = new TargetPlacements();
    placements.placePossible("run", [at(10), at(20)]);
    placements.placePossible("run", [at(10)]);
    placements.placePossible("other", []);

    expect(placements.possibleTargets.size).toBe(0);
  });

  it("leaves out possible functions for a callee text also placed at one declaration", () => {
    const placements = new TargetPlacements();
    placements.placePossible("run", [at(10), at(20)]);
    placements.place("run", at(30));

    expect(placements.possibleTargets.size).toBe(0);
  });

  it("settles a callee text placed two ways to nothing, a shadowed name say", () => {
    const placements = new TargetPlacements();
    placements.place("load", at(10));
    placements.place("load", at(20));

    expect(placements.targets.has("load")).toBe(false);
  });

  it("leaves a callee placed the same way twice settled", () => {
    const placements = new TargetPlacements();
    placements.place("helper", at(10));
    placements.place("helper", at(10));

    expect(placements.targets).toEqual(new Map([["helper", at(10)]]));
  });

  it("keeps a callee text stopped at two calls placed at the first, so the link step matches neither by name", () => {
    const placements = new TargetPlacements();
    placements.placeStop("rows.delete", at(10));
    placements.placeStop("rows.delete", at(40));

    expect(placements.targets).toEqual(new Map([["rows.delete", at(10)]]));
  });

  it("places a callee text at its stop when another call written the same way was followed", () => {
    const placements = new TargetPlacements();
    placements.place("helper", at(10));
    placements.placeStop("helper", at(40));

    expect(placements.targets).toEqual(new Map([["helper", at(40)]]));
  });

  it("drops a null placement rather than unsettling what is already known", () => {
    const placements = new TargetPlacements();
    placements.place("helper", at(10));
    placements.place("helper", null);

    expect(placements.targets).toEqual(new Map([["helper", at(10)]]));
  });

  it("keeps an argument's position under the callee it was passed to", () => {
    const placements = new TargetPlacements();
    placements.placeArg("walkStatements", 1, at(30));

    expect(placements.argTargets).toEqual(
      new Map([["walkStatements", new Map([[1, at(30)]])]]),
    );
  });

  it("settles one position placed two ways to nothing, independently of other positions", () => {
    const placements = new TargetPlacements();
    placements.placeArg("walkStatements", 1, at(30));
    placements.placeArg("walkStatements", 1, at(40));
    placements.placeArg("walkStatements", 2, at(50));

    expect(placements.argTargets).toEqual(
      new Map([["walkStatements", new Map([[2, at(50)]])]]),
    );
  });

  it("leaves a callee out of argTargets once every one of its positions settles to nothing", () => {
    const placements = new TargetPlacements();
    placements.placeArg("walkStatements", 1, at(30));
    placements.placeArg("walkStatements", 1, at(40));

    expect(placements.argTargets.has("walkStatements")).toBe(false);
  });
});

describe("placeCalls", () => {
  it("writes declaredAt on the invocation effect a target names", () => {
    const caller = summary({
      name: "handler",
      file: "src/h.py",
      calls: ["orders_for", "untouched"],
    });
    const target = { file: "src/service.py", span: { start: 40, end: 48 } };

    placeCalls(caller, new Map([["orders_for", target]]));

    const effects = caller.transitions[0]?.effects ?? [];
    expect(effects[0]).toMatchObject({
      callee: "orders_for",
      declaredAt: target,
    });
    expect(effects[1]).not.toHaveProperty("declaredAt");
  });

  it("does nothing when there are no targets for this summary", () => {
    const caller = summary({ name: "handler", file: "src/h.py", calls: ["x"] });

    placeCalls(caller, undefined);

    expect(caller.transitions[0]?.effects[0]).not.toHaveProperty("declaredAt");
  });

  it("leaves an effect that is not a call untouched", () => {
    const caller = summary({ name: "handler", file: "src/h.py" });
    const read = {
      type: "interaction" as const,
      interaction: {
        class: "storage-access" as const,
        target: { system: "postgresql", collection: "orders" },
        operation: "read" as const,
      },
      target: "orders",
      operation: "read",
    };
    caller.transitions[0]?.effects.push(read as never);

    placeCalls(
      caller,
      new Map([["read", { file: "x", span: { start: 0, end: 1 } }]]),
    );

    expect(caller.transitions[0]?.effects).toEqual([read]);
  });
});

describe("placePossibleCalls", () => {
  it("writes possibleDeclaredAt on the invocation effect a target names, and leaves a non-call effect alone", () => {
    const caller = summary({
      name: "dispatch",
      file: "src/run.ts",
      calls: ["run", "untouched"],
    });
    const read = {
      type: "interaction" as const,
      interaction: {
        class: "storage-access" as const,
        target: { system: "postgresql", collection: "orders" },
        operation: "read" as const,
      },
      target: "orders",
      operation: "read",
    };
    caller.transitions[0]?.effects.push(read as never);
    const targets = [
      { file: "src/commands.ts", span: { start: 10, end: 18 } },
      { file: "src/commands.ts", span: { start: 30, end: 38 } },
    ];

    placePossibleCalls(caller, new Map([["run", targets]]));
    placePossibleCalls(caller, undefined);

    const effects = caller.transitions[0]?.effects ?? [];
    expect(effects[0]).toMatchObject({ possibleDeclaredAt: targets });
    expect(effects[1]).not.toHaveProperty("possibleDeclaredAt");
    expect(effects[2]).toEqual(read);
  });
});

describe("placeArgTargets", () => {
  it("writes argsDeclaredAt on the invocation effect a target names, by position, and leaves a non-call effect alone", () => {
    const caller = summary({
      name: "collectMounts",
      file: "src/routers.py",
      calls: ["walkStatements", "untouched"],
    });
    const target = { file: "src/routers.py", span: { start: 300, end: 340 } };
    const read = {
      type: "interaction" as const,
      interaction: {
        class: "storage-access" as const,
        target: { system: "postgresql", collection: "orders" },
        operation: "read" as const,
      },
      target: "orders",
      operation: "read",
    };
    caller.transitions[0]?.effects.push(read as never);

    placeArgTargets(
      caller,
      new Map([["walkStatements", new Map([[3, target]])]]),
    );

    const effects = caller.transitions[0]?.effects ?? [];
    expect(effects[0]).toMatchObject({
      callee: "walkStatements",
      argsDeclaredAt: { "3": target },
    });
    expect(effects[1]).not.toHaveProperty("argsDeclaredAt");
    expect(effects[2]).toEqual(read);
  });

  it("does nothing when there are no arg targets for this summary", () => {
    const caller = summary({ name: "handler", file: "src/h.py", calls: ["x"] });

    placeArgTargets(caller, undefined);

    expect(caller.transitions[0]?.effects[0]).not.toHaveProperty(
      "argsDeclaredAt",
    );
  });
});

describe("placeCalleeParameters", () => {
  it("writes calleeParameter on the invocation effect a call passes through, and leaves a non-call effect alone", () => {
    const callee = summary({
      name: "walkStatements",
      file: "src/routers.py",
      calls: ["visit", "untouched"],
    });
    const parameterCalls: ParameterCall[] = [
      { callee: "visit", parameterIndex: 1 },
    ];
    const read = {
      type: "interaction" as const,
      interaction: {
        class: "storage-access" as const,
        target: { system: "postgresql", collection: "orders" },
        operation: "read" as const,
      },
      target: "orders",
      operation: "read",
    };
    callee.transitions[0]?.effects.push(read as never);

    placeCalleeParameters(callee, parameterCalls);

    const effects = callee.transitions[0]?.effects ?? [];
    expect(effects[0]).toMatchObject({ callee: "visit", calleeParameter: 1 });
    expect(effects[1]).not.toHaveProperty("calleeParameter");
    expect(effects[2]).toEqual(read);
  });

  it("does nothing when there are no parameter calls for this summary", () => {
    const callee = summary({
      name: "walkStatements",
      file: "src/routers.py",
      calls: ["visit"],
    });

    placeCalleeParameters(callee, undefined);

    expect(callee.transitions[0]?.effects[0]).not.toHaveProperty(
      "calleeParameter",
    );
  });
});

describe("placeReceiverClasses", () => {
  const account = { file: "app/models/account.rb", name: "Account" };
  const order = { file: "app/models/order.rb", name: "Order" };

  it("writes the class each call was sent to, and leaves a callee sent to two classes without one", () => {
    const test = summary({
      name: "reviews",
      file: "spec/account_spec.rb",
      calls: ["account.reviewed?", "record.id", "untouched"],
    });
    const classes = new ReceiverClasses();
    classes.add("account.reviewed?", account);
    classes.add("account.reviewed?", account);
    classes.add("record.id", account);
    classes.add("record.id", order);
    classes.add("record.id", account);
    test.transitions[0]?.effects.push({
      type: "emission",
      event: "account.reviewed?",
    });

    placeReceiverClasses(test, classes.settled);

    const effects = test.transitions[0]?.effects ?? [];
    expect(effects[0]).toMatchObject({ receiverClass: account });
    expect(effects[1]).not.toHaveProperty("receiverClass");
    expect(effects[2]).not.toHaveProperty("receiverClass");
    expect(effects[3]).toEqual({
      type: "emission",
      event: "account.reviewed?",
    });
  });

  it("does nothing when no call was sent to a class", () => {
    const test = summary({
      name: "reviews",
      file: "spec/account_spec.rb",
      calls: ["account.reviewed?"],
    });

    placeReceiverClasses(test, undefined);
    placeReceiverClasses(test, new ReceiverClasses().settled);

    expect(test.transitions[0]?.effects[0]).not.toHaveProperty("receiverClass");
  });
});

describe("recordParameterGaps", () => {
  it("gaps a parameter call nothing anywhere passes a function into", () => {
    const callee = summary({
      name: "walkStatements",
      file: "src/routers.py",
      calls: ["visit"],
    });
    const parameterCallsByKey = new Map<string, ParameterCall[]>([
      ["walkStatements-key", [{ callee: "visit", parameterIndex: 1 }]],
    ]);

    recordParameterGaps(
      parameterCallsByKey,
      new Map([["walkStatements-key", [callee]]]),
      new Set(),
    );

    expect(callee.gaps).toEqual([
      expect.objectContaining({ type: "unfollowedCall", callee: "visit" }),
    ]);
  });

  it("leaves a parameter call alone once something passes a function into its position", () => {
    const callee = summary({
      name: "walkStatements",
      file: "src/routers.py",
      calls: ["visit"],
    });
    const parameterCallsByKey = new Map<string, ParameterCall[]>([
      ["walkStatements-key", [{ callee: "visit", parameterIndex: 1 }]],
    ]);

    recordParameterGaps(
      parameterCallsByKey,
      new Map([["walkStatements-key", [callee]]]),
      new Set(["walkStatements-key#1"]),
    );

    expect(callee.gaps).toEqual([]);
  });

  it("does nothing for a key with no summaries", () => {
    const parameterCallsByKey = new Map<string, ParameterCall[]>([
      ["missing-key", [{ callee: "visit", parameterIndex: 0 }]],
    ]);

    expect(() =>
      recordParameterGaps(parameterCallsByKey, new Map(), new Set()),
    ).not.toThrow();
  });
});
