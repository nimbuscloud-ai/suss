import { describe, expect, it } from "vitest";

import { messageBusBinding, withWrapperMetadata } from "@suss/behavioral-ir";

import { callSpellings, functionOf, readCallFacts } from "./callFacts.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  Effect,
} from "@suss/behavioral-ir";

function unit(
  name: string,
  effects: Effect[] = [],
  line = 1,
  file = `src/${name}.ts`,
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
    confidence: { source: "inferred_static", level: "high" },
  };
}

function calls(
  callee: string,
  target?: BehavioralSummary,
  extra: Partial<Extract<Effect, { type: "invocation" }>> = {},
): Effect {
  return {
    type: "invocation",
    callee,
    args: [],
    async: false,
    ...(target === undefined ? {} : { summary: target.identity.id }),
    ...extra,
  };
}

const EXPORT: BoundaryBinding = {
  transport: "in-process",
  semantics: {
    name: "function-call",
    package: "@demo/orders",
    exportPath: ["loadOrder"],
  },
  recognition: "package-exports",
};

function boundTo(
  summary: BehavioralSummary,
  kind: "library" | "caller",
): BehavioralSummary {
  return {
    ...summary,
    kind,
    identity: { ...summary.identity, boundaryBinding: EXPORT },
  };
}

describe("readCallFacts", () => {
  const store = unit("loadOrder");
  const service = unit("orderService", [calls("loadOrder", store)]);
  const route = unit("showOrder", [calls("orderService", service)]);

  it("keys a function by where it is, so every summary of it is one node", () => {
    const facts = readCallFacts([
      store,
      { ...store, identity: { ...store.identity, id: "other" } },
    ]);
    expect(facts.units.get(functionOf(store))).toHaveLength(2);
  });

  it("keys a copy for one construction of its receiver apart from the function", () => {
    const copy = {
      ...store,
      identity: { ...store.identity, id: "loadOrder on src/app.ts:4:9" },
      receiverConstruction: "src/app.ts:4:9",
    };
    const facts = readCallFacts([store, copy]);

    expect(functionOf(copy)).toBe(`${functionOf(store)} on src/app.ts:4:9`);
    expect(facts.units.get(functionOf(store))).toEqual([store]);
    expect(facts.units.get(functionOf(copy))).toEqual([copy]);
  });

  it("lists every call from one function to another", () => {
    const edges = readCallFacts([store, service, route]).edges();
    expect(edges).toEqual(
      expect.arrayContaining([
        {
          from: functionOf(service),
          to: functionOf(store),
          callee: "loadOrder",
          recorded: "written",
        },
        {
          from: functionOf(route),
          to: functionOf(service),
          callee: "orderService",
          recorded: "written",
        },
      ]),
    );
    expect(edges).toHaveLength(2);
  });

  it("finds what reaches a function, with the shortest path", () => {
    const reaching = readCallFacts([store, service, route]).reaching({
      functions: [functionOf(store)],
      keys: [],
    });
    expect(callSpellings(reaching.get(functionOf(route)) ?? [])).toEqual([
      "orderService",
      "loadOrder",
    ]);
    expect(reaching.has(functionOf(store))).toBe(false);
  });

  it("finds what a function reaches, in the order it calls", () => {
    const reached = readCallFacts([store, service, route]).reachedFrom([
      functionOf(route),
    ]);
    expect(callSpellings(reached.get(functionOf(store)) ?? [])).toEqual([
      "orderService",
      "loadOrder",
    ]);
  });

  it("counts a function as at the target when it touches it", () => {
    const reaching = readCallFacts([store, service, route]).reaching({
      functions: [],
      keys: [],
      at: [functionOf(service)],
    });
    expect([...reaching.keys()].sort()).toEqual(
      [functionOf(route), functionOf(service)].sort(),
    );
  });

  it("links a caller bound to an export with the function that provides it", () => {
    const provider = boundTo(store, "library");
    const caller = boundTo(unit("checkout"), "caller");
    const facts = readCallFacts([provider, caller]);
    expect(
      facts.callersOf({
        functions: [functionOf(provider)],
        keys: ["fn:@demo/orders::loadOrder"],
      }),
    ).toEqual([
      { caller: functionOf(caller), callee: "fn:@demo/orders::loadOrder" },
    ]);
  });

  it("ends a chain at an export nothing here provides", () => {
    const caller = boundTo(unit("checkout"), "caller");
    const reaching = readCallFacts([caller]).reaching({
      functions: [],
      keys: ["fn:@demo/orders::loadOrder"],
    });
    expect(reaching.get(functionOf(caller))).toEqual([
      { callee: "fn:@demo/orders::loadOrder", to: null, recorded: "bound" },
    ]);
  });

  it("reaches a callback through the function that calls its parameter", () => {
    const callback = unit("onRow");
    const each = unit("eachRow", [
      calls("fn", undefined, { calleeParameter: 0 }),
    ]);
    const caller = unit("report", [
      calls("eachRow", each, {
        argsSummary: { "0": callback.identity.id as string },
      }),
    ]);
    const reached = readCallFacts([callback, each, caller]).reachedFrom([
      functionOf(caller),
    ]);
    expect(reached.get(functionOf(callback))?.at(-1)).toEqual({
      callee: "eachRow, which calls it as fn",
      to: functionOf(callback),
      recorded: "passed",
    });
  });

  it("runs a wrapper the framework puts in front of a unit", () => {
    const guard = unit("requireUser");
    const wrapped = {
      ...unit("showOrder"),
      metadata: withWrapperMetadata(undefined, {
        applied: [{ file: guard.location.file, name: "requireUser" }],
      }),
    };
    const facts = readCallFacts([guard, wrapped]);
    const reached = facts.reachedFrom([functionOf(wrapped)]);
    expect(reached.get(functionOf(guard))).toEqual([
      { callee: "requireUser", to: functionOf(guard), recorded: "wraps" },
    ]);
    expect(
      facts.callersOf({ functions: [functionOf(guard)], keys: [] }),
    ).toEqual([]);
  });

  it("lists a direct caller once, whichever way the call was recorded", () => {
    const provider = boundTo(store, "library");
    const caller = boundTo(
      unit("checkout", [calls("loadOrder", provider)]),
      "caller",
    );
    const callers = readCallFacts([provider, caller]).callersOf({
      functions: [functionOf(provider)],
      keys: ["fn:@demo/orders::loadOrder"],
    });
    expect(callers).toEqual([
      { caller: functionOf(caller), callee: "loadOrder" },
    ]);
  });
});

describe("readCallFacts, a call that takes its function from a table", () => {
  const init = unit("runInit");
  const check = unit("runCheck");
  const dispatch = unit("dispatch", [
    calls("COMMANDS[name]", undefined, {
      possibleSummaries: [init.identity.id ?? "", check.identity.id ?? ""],
    }),
  ]);
  const facts = readCallFacts([init, check, dispatch]);

  it("reaches every function the table holds, each by a possible call", () => {
    const reached = facts.reachedFrom([functionOf(dispatch)]);
    expect([...reached.values()]).toEqual([
      [
        {
          callee: "COMMANDS[name]",
          to: functionOf(init),
          recorded: "possible",
        },
      ],
      [
        {
          callee: "COMMANDS[name]",
          to: functionOf(check),
          recorded: "possible",
        },
      ],
    ]);
  });

  it("marks the edge to each function as possible", () => {
    expect(facts.edges().map(({ to, recorded }) => ({ to, recorded }))).toEqual(
      [
        { to: functionOf(init), recorded: "possible" },
        { to: functionOf(check), recorded: "possible" },
      ],
    );
  });

  it("keeps the certain call when the same call is recorded both ways", () => {
    const both = unit("both", [
      calls("run", undefined, { possibleSummaries: [init.identity.id ?? ""] }),
      calls("run", init),
    ]);
    expect(readCallFacts([init, both]).edges()).toEqual([
      {
        from: functionOf(both),
        to: functionOf(init),
        callee: "run",
        recorded: "written",
      },
    ]);
  });

  it("marks the caller as one that may call the function", () => {
    expect(
      facts.callersOf({ functions: [functionOf(check)], keys: [] }),
    ).toEqual([
      {
        caller: functionOf(dispatch),
        callee: "COMMANDS[name]",
        possible: true,
      },
    ]);
  });

  it("doesn't call it possible when the same call is also recorded as certain", () => {
    const both = unit("both", [
      calls("run", undefined, { possibleSummaries: [init.identity.id ?? ""] }),
      calls("run", init),
    ]);
    expect(
      readCallFacts([init, both]).callersOf({
        functions: [functionOf(init)],
        keys: [],
      }),
    ).toEqual([{ caller: functionOf(both), callee: "run" }]);
  });

  it("leaves the possible calls out when asked for the ones the source settles", () => {
    const start = functionOf(dispatch);
    expect(
      facts.reachedFromEach([start], { certainOnly: true }).get(start)
        ?.functions.size,
    ).toBe(0);
    expect(facts.reachedFromEach([start]).get(start)?.functions.size).toBe(2);
  });

  it("says which functions a start reaches, with every path left empty, when asked for no paths", () => {
    const start = functionOf(dispatch);
    const reached = facts.reachedFromEach([start], { paths: false }).get(start);
    expect(reached?.functions.size).toBe(2);
    expect([...(reached?.functions.values() ?? [])]).toEqual([[], []]);
  });
});

describe("readCallFacts, which chain it keeps", () => {
  const mayRun = (callee: string, target: BehavioralSummary): Effect =>
    calls(callee, undefined, { possibleSummaries: [target.identity.id ?? ""] });

  /** The callees from `start` to `end`, as each of the three questions finds them. */
  const chains = (
    summaries: BehavioralSummary[],
    start: BehavioralSummary,
    end: BehavioralSummary,
  ): string[][] => {
    const facts = readCallFacts(summaries);
    const [from, to] = [functionOf(start), functionOf(end)];
    return [
      facts.reachedFrom([from]).get(to),
      facts.reaching({ functions: [to], keys: [] }).get(from),
      facts.reachedFromEach([from]).get(from)?.functions.get(to),
    ].map((chain) => callSpellings(chain ?? []));
  };

  it("takes a certain call over a possible one whose callee sorts first", () => {
    const created = unit("onCreated");
    const handler = unit("handler", [
      mayRun("HANDLERS[kind]", created),
      calls("onCreated", created),
    ]);
    expect(chains([created, handler], handler, created)).toEqual([
      ["onCreated"],
      ["onCreated"],
      ["onCreated"],
    ]);
  });

  it("takes a longer chain of certain calls over a possible one", () => {
    const store = unit("store");
    const service = unit("service", [calls("store", store)]);
    const route = unit("route", [
      mayRun("STEPS[at]", store),
      calls("service", service),
    ]);
    expect(chains([store, service, route], route, store)).toEqual([
      ["service", "store"],
      ["service", "store"],
      ["service", "store"],
    ]);
  });

  it("takes the chain with fewer possible calls, however many it has in all", () => {
    const store = unit("store");
    const near = unit("near", [mayRun("NEAR[at]", store)]);
    const last = unit("last", [calls("store", store)]);
    const far = unit("far", [calls("last", last)]);
    const route = unit("route", [
      mayRun("ROUTE[at]", near),
      mayRun("FAR[at]", far),
    ]);
    expect(chains([store, near, last, far, route], route, store)).toEqual([
      ["FAR[at]", "last", "store"],
      ["FAR[at]", "last", "store"],
      ["FAR[at]", "last", "store"],
    ]);
  });

  it("takes the shorter chain when a job runs later on it, since the job does run", () => {
    const channel = messageBusBinding({
      recognition: "activejob",
      messageBus: "activejob",
      channel: "ExportJob",
    });
    const job: BehavioralSummary = {
      ...unit("perform"),
      kind: "consumer",
      identity: { ...unit("perform").identity, boundaryBinding: channel },
    };
    const middle = unit("middle", [calls("perform", job)]);
    const route = unit("route", [
      {
        type: "interaction",
        binding: channel,
        callee: "ExportJob.perform_later",
        interaction: { class: "message-send" },
      },
      calls("middle", middle),
    ]);
    expect(chains([job, middle, route], route, job)).toEqual([
      ["ExportJob.perform_later"],
      ["ExportJob.perform_later"],
      ["ExportJob.perform_later"],
    ]);
  });
});

describe("readCallFacts, reached from each start", () => {
  const store = unit("loadOrder");
  const service = unit("orderService", [calls("loadOrder", store)]);

  function test(
    name: string,
    effects: Effect[],
    mocks: Array<{ module?: string; name?: string; written: string }> = [],
  ): BehavioralSummary {
    return {
      ...unit(name, effects, 1, "src/orders.test.ts"),
      kind: "test",
      metadata: { test: { mocks } },
    };
  }

  it("answers every start in one question, each with its own paths", () => {
    const first = test("loads", [calls("orderService", service)]);
    const second = { ...test("stores", [calls("loadOrder", store)]) };
    second.location = {
      ...second.location,
      range: { start: 20, end: 30 },
    };
    const reached = readCallFacts([
      store,
      service,
      first,
      second,
    ]).reachedFromEach([functionOf(first), functionOf(second)]);

    expect(
      callSpellings(
        reached.get(functionOf(first))?.functions.get(functionOf(store)) ?? [],
      ),
    ).toEqual(["orderService", "loadOrder"]);
    expect(
      callSpellings(
        reached.get(functionOf(second))?.functions.get(functionOf(store)) ?? [],
      ),
    ).toEqual(["loadOrder"]);
  });

  it("refuses a hop into a module the test mocks, and takes it when asked to ignore mocks", () => {
    const mocked = test(
      "loads",
      [calls("orderService", service)],
      [{ module: store.location.file, written: 'vi.mock("./loadOrder.js")' }],
    );
    const facts = readCallFacts([store, service, mocked]);
    const start = functionOf(mocked);

    const past = facts.reachedFromEach([start], { pastMocks: true });
    expect(past.get(start)?.functions.has(functionOf(service))).toBe(true);
    expect(past.get(start)?.functions.has(functionOf(store))).toBe(false);

    const ignoring = facts.reachedFromEach([start]);
    expect(ignoring.get(start)?.functions.has(functionOf(store))).toBe(true);
  });

  it("refuses a hop into a sibling package's file only when the mock gives that package", () => {
    const inProject = (summary: BehavioralSummary, workspace: string) => ({
      ...summary,
      location: { ...summary.location, workspace },
    });
    const sibling = inProject(unit("loadOrder"), "@acme/shared");
    const own = inProject(
      unit("orderService", [calls("loadOrder", sibling)]),
      "@acme/api",
    );
    const mocking = (module: string) =>
      inProject(
        test(
          "loads",
          [calls("orderService", own)],
          [{ module, written: "vi.mock" }],
        ),
        "@acme/api",
      );
    const reaches = (mocked: BehavioralSummary) =>
      readCallFacts([sibling, own, mocked])
        .reachedFromEach([functionOf(mocked)], { pastMocks: true })
        .get(functionOf(mocked))
        ?.functions.has(functionOf(sibling));

    expect(reaches(mocking(`@acme/shared::${sibling.location.file}`))).toBe(
      false,
    );
    expect(reaches(mocking(sibling.location.file))).toBe(true);
  });

  it("refuses a spy only on a member with that name, never on a function", () => {
    const method = {
      ...unit("OrderStore.load", [], 40),
      location: {
        file: "src/orderStore.ts",
        range: { start: 40, end: 50 },
        exportName: "OrderStore",
      },
    };
    const spied = test(
      "loads",
      [calls("store.load", method), calls("load", unit("load", [], 60))],
      [{ name: "load", written: 'vi.spyOn(store, "load")' }],
    );
    const plain = unit("load", [], 60);
    const facts = readCallFacts([method, plain, spied]);
    const reached = facts
      .reachedFromEach([functionOf(spied)], { pastMocks: true })
      .get(functionOf(spied));

    expect(reached?.functions.has(functionOf(method))).toBe(false);
    expect(reached?.functions.has(functionOf(plain))).toBe(true);
  });

  it("reaches an export no summary provides through a caller bound to it, unless the package is mocked", () => {
    const caller = boundTo(test("loads", []), "caller");
    const asTest = { ...caller, kind: "test" as const };
    const facts = readCallFacts([asTest]);
    const start = functionOf(asTest);

    expect(
      facts
        .reachedFromEach([start])
        .get(start)
        ?.keys.has("fn:@demo/orders::loadOrder"),
    ).toBe(true);

    const mocked = {
      ...asTest,
      metadata: {
        test: { mocks: [{ module: "@demo/orders", written: "vi.mock" }] },
      },
    };
    const refused = readCallFacts([mocked]).reachedFromEach([start], {
      pastMocks: true,
    });
    expect(refused.get(start)?.keys.size).toBe(0);
  });
});

describe("readCallFacts, a call that starts a task", () => {
  const refresh = unit("refresh");
  const start = (
    callee: string,
    target?: BehavioralSummary,
    extra: Parameters<typeof calls>[2] = {},
  ) => calls(callee, target, { ...extra, startsTask: true });
  const passing = { argsSummary: { "0": refresh.identity.id as string } };

  it("marks the hop into the task, and leaves it out when asked for no tasks", () => {
    const route = unit("showOrder", [start("refresh", refresh)]);
    const from = functionOf(route);
    const facts = readCallFacts([refresh, route]);

    expect(facts.reachedFrom([from]).get(functionOf(refresh))).toEqual([
      {
        callee: "refresh",
        to: functionOf(refresh),
        recorded: "written",
        inBackground: true,
      },
    ]);
    const without = facts.reachedFromEach([from], { withoutTasks: true });
    expect(without.get(from)?.functions.size).toBe(0);
    const certain = facts.reachedFromEach([from], { certainOnly: true });
    expect(certain.get(from)?.functions.size).toBe(1);
  });

  it("keeps the edge that waits when the same function is also called plainly", () => {
    const both = unit("both", [
      start("refresh", refresh),
      calls("refresh", refresh),
    ]);
    expect(readCallFacts([refresh, both]).edges()).toEqual([
      {
        from: functionOf(both),
        to: functionOf(refresh),
        callee: "refresh",
        recorded: "written",
      },
    ]);
  });

  it.each([
    ["the function it is passed to is started", start, calls],
    ["the function it is passed to starts it", calls, start],
    ["both are started", start, start],
  ])("marks a function passed on as a task when %s", (_when, outer, inner) => {
    const launch = unit("launch", [
      inner("fn", undefined, { calleeParameter: 0 }),
    ]);
    const route = unit("showOrder", [outer("launch", launch, passing)]);
    const from = functionOf(route);
    const facts = readCallFacts([refresh, launch, route]);

    expect(facts.reachedFrom([from]).get(functionOf(refresh))).toEqual([
      {
        callee: "launch, which calls it as fn",
        to: functionOf(refresh),
        recorded: "passed",
        inBackground: true,
      },
    ]);
    const without = facts.reachedFromEach([from], { withoutTasks: true });
    expect(without.get(from)?.functions.has(functionOf(refresh))).toBe(false);
  });
});

describe("readCallFacts, a job put on a queue", () => {
  function enqueue(channel: string | null, callee: string): Effect {
    return {
      type: "interaction",
      binding: messageBusBinding({
        recognition: "test",
        messageBus: "activejob",
        channel,
      }),
      callee,
      interaction: { class: "message-send" },
    };
  }

  function consumer(name: string, channel: string): BehavioralSummary {
    const summary = unit(name);
    return {
      ...summary,
      kind: "consumer",
      identity: {
        ...summary.identity,
        boundaryBinding: messageBusBinding({
          recognition: "test",
          messageBus: "activejob",
          channel,
        }),
      },
    };
  }

  const job = consumer("ReportExportJob.perform", "exports#ReportExportJob");
  const route = unit("createExport", [
    enqueue("ReportExportJob", "ReportExportJob.perform_later"),
  ]);

  it("reaches the job from the code that enqueues it, as a sent call", () => {
    const reached = readCallFacts([job, route]).reachedFrom([
      functionOf(route),
    ]);
    expect(reached.get(functionOf(job))).toEqual([
      {
        callee: "ReportExportJob.perform_later",
        to: functionOf(job),
        recorded: "sent",
      },
    ]);
  });

  it("pairs a send and a job that both say the queue only when the queues match", () => {
    const sameQueue = unit("sameQueue", [
      enqueue("exports#ReportExportJob", "same"),
    ]);
    const otherQueue = unit("otherQueue", [
      enqueue("low#ReportExportJob", "other"),
    ]);
    const facts = readCallFacts([job, sameQueue, otherQueue]);
    expect(
      facts.reachedFrom([functionOf(sameQueue)]).has(functionOf(job)),
    ).toBe(true);
    expect(
      facts.reachedFrom([functionOf(otherQueue)]).has(functionOf(job)),
    ).toBe(false);
  });

  it("pairs a send that says its queue with a job that does not", () => {
    const anyQueue = consumer("Cleanup.perform", "Cleanup");
    const sender = unit("sender", [enqueue("low#Cleanup", "Cleanup.set")]);
    const reached = readCallFacts([anyQueue, sender]).reachedFrom([
      functionOf(sender),
    ]);
    expect(reached.has(functionOf(anyQueue))).toBe(true);
  });

  it("follows no send whose job is unsettled", () => {
    const unsettled = unit("unsettled", [enqueue(null, "klass.perform_later")]);
    const reached = readCallFacts([job, unsettled]).reachedFrom([
      functionOf(unsettled),
    ]);
    expect(reached.size).toBe(0);
  });

  it("leaves a sent call out when asked for the calls the start runs itself", () => {
    const start = functionOf(route);
    const answers = readCallFacts([job, route]).reachedFromEach([start], {
      certainOnly: true,
    });
    expect(answers.get(start)?.functions.size).toBe(0);
  });

  it("does not count a queue a template declares as a consumer", () => {
    const declared = {
      ...consumer("Queue", "ReportExportJob"),
      kind: "library" as const,
    };
    const reached = readCallFacts([declared, route]).reachedFrom([
      functionOf(route),
    ]);
    expect(reached.size).toBe(0);
  });
});
