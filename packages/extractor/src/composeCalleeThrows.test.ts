import { describe, expect, it } from "vitest";

import {
  readWrapperMetadata,
  withHttpMetadata,
  withWrapperMetadata,
} from "@suss/behavioral-ir";

import { composeCalleeThrows } from "./composeCalleeThrows.js";
import { composeUnits } from "./composeUnits.js";
import { lowConfidence } from "./composeWrappers.js";
import { contractStatusGaps } from "./contractStatusGaps.js";

import type {
  BehavioralSummary,
  BoundaryBinding,
  CaughtBy,
  CodeUnitKind,
  Effect,
  Predicate,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

type Invocation = Extract<Effect, { type: "invocation" }>;

const guard = (sourceText: string): Predicate => ({
  type: "opaque",
  sourceText,
  reason: "complexExpression",
});

function calls(callee: string, summary: string, line: number): Invocation {
  return {
    type: "invocation",
    callee,
    summary,
    args: [],
    async: false,
    location: { start: line, end: line },
  };
}

function ending(
  id: string,
  output: Transition["output"],
  effects: Effect[] = [],
): Transition {
  return {
    id,
    conditions: [guard(id)],
    output,
    effects,
    location: { start: 2, end: 2 },
    isDefault: false,
  };
}

const respondsWith = (status: number): Transition["output"] => ({
  type: "response",
  statusCode: { type: "literal", value: status },
  body: null,
  headers: {},
});

const returns: Transition["output"] = { type: "return", value: null };

type Kind = Extract<CodeUnitKind, "handler" | "library" | "middleware">;

const BINDINGS: Record<Kind, BoundaryBinding | null> = {
  handler: {
    transport: "http",
    semantics: { name: "rest", method: "GET", path: "/orchards" },
    recognition: "fastapi",
  },
  library: {
    transport: "in-process",
    semantics: { name: "function-call" },
    recognition: "reachable",
  },
  middleware: null,
};

function unit(
  name: string,
  kind: Kind,
  transitions: Transition[],
  wrappers?: WrapperReference[],
): BehavioralSummary {
  return {
    kind,
    location: { file: "app.py", range: { start: 1, end: 9 }, exportName: name },
    identity: {
      id: `app.py::${name}`,
      name,
      exportPath: [name],
      boundaryBinding: BINDINGS[kind],
    },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
    ...(wrappers === undefined
      ? {}
      : { metadata: withWrapperMetadata(undefined, { applied: wrappers }) }),
  };
}

function route(callee: string, wrappers?: WrapperReference[]) {
  return unit(
    "read_orchard",
    "handler",
    [
      {
        id: "ok",
        conditions: [],
        output: respondsWith(200),
        effects: [calls(callee, `app.py::${callee}`, 5)],
        location: { start: 5, end: 5 },
        isDefault: true,
      },
    ],
    wrappers,
  );
}

const outputsOf = (summary: BehavioralSummary | undefined): unknown[] =>
  (summary?.transitions ?? []).map((transition) =>
    transition.output.type === "response"
      ? transition.output.statusCode
      : transition.output.type,
  );

/** A response's status, or the class a throw raises. */
function statusOrClass(transition: Transition): unknown {
  if (transition.output.type === "throw") {
    return transition.output.exceptionType;
  }
  return transition.output.type === "response"
    ? transition.output.statusCode
    : transition.output.type;
}

const ON_BUSY: WrapperReference = {
  file: "app.py",
  name: "on_busy",
  onThrow: true,
  catches: ["Busy"],
};

describe("composeCalleeThrows", () => {
  it("gives a route the response a helper it calls raises, under the call", () => {
    const helper = unit("find_orchard", "library", [
      ending("find_orchard:throw:404", respondsWith(404)),
      ending("find_orchard:return", returns),
    ]);

    const [composed] = composeCalleeThrows([route("find_orchard"), helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(composed?.transitions[1]).toMatchObject({
      id: expect.stringMatching(/^read_orchard:throw:404:[0-9a-f]{7}$/),
      conditions: [guard("find_orchard throws")],
      location: { start: 5, end: 5 },
      isDefault: false,
    });
  });

  it("gives two raises of a helper that end the same way one transition", () => {
    const helper = unit("find_orchard", "library", [
      ending("find_orchard:throw:404:a", respondsWith(404)),
      ending("find_orchard:throw:404:b", respondsWith(404)),
    ]);

    const [composed] = composeCalleeThrows([route("find_orchard"), helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });

  it("follows the calls from one helper to the next", () => {
    const outer = unit("prune", "library", [
      ending("prune:return", returns, [calls("ripe", "app.py::ripe", 3)]),
    ]);
    const inner = unit("ripe", "library", [
      ending("ripe:throw:410", respondsWith(410)),
    ]);

    const [composed] = composeCalleeThrows([route("prune"), outer, inner]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 410 },
    ]);
  });

  it.each(["the route", "a helper"])(
    "adds nothing for what a task raises that %s starts",
    (starter) => {
      const prune = unit("prune", "library", [
        ending("prune:throw:404", respondsWith(404)),
      ]);
      const task: Effect = {
        ...calls("prune", "app.py::prune", 5),
        startsTask: true,
      };
      const schedule = unit("schedule", "library", [
        ending("schedule:return", returns, [task]),
      ]);
      const direct = unit("read_orchard", "handler", [
        ending("ok", respondsWith(200), [task]),
      ]);

      const [composed] = composeCalleeThrows([
        starter === "the route" ? direct : route("schedule"),
        schedule,
        prune,
      ]);

      expect(outputsOf(composed)).toEqual([{ type: "literal", value: 200 }]);
    },
  );

  it("sends the framework's status for a throw where the route has no error handler, and leaves it to one that has", () => {
    const helper = unit("load", "library", [
      ending("load:throw", {
        type: "throw",
        exceptionType: "RecordNotFound",
        message: null,
        exceptionAncestors: ["StandardError"],
        statusWhenUncaught: 404,
      }),
    ]);
    const handler = unit("on_busy", "middleware", [
      ending("on_busy:503", respondsWith(503)),
    ]);

    const [bare] = composeCalleeThrows([route("load"), helper]);
    const [handled] = composeUnits([route("load", [ON_BUSY]), helper, handler]);

    expect(outputsOf(bare)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });

  it("gives the route a response without a number for a throw whose status suss couldn't read, unless a handler catches it", () => {
    const helper = unit("refuse", "library", [
      ending("refuse:throw", {
        type: "throw",
        exceptionType: "Busy",
        message: null,
        exceptionAncestors: ["StandardError"],
        unreadStatus: { type: "unresolved", sourceText: "statusCode" },
      }),
    ]);
    const handler = unit("on_busy", "middleware", [
      ending("on_busy:503", respondsWith(503)),
    ]);
    const guards = unit("guard", "middleware", [
      {
        ...ending("guard:pass", { type: "delegate", to: "next" }, [
          calls("refuse", "app.py::refuse", 5),
        ]),
        conditions: [],
      },
    ]);
    const guarded: WrapperReference = { name: "guard", file: "app.py" };
    const unread = { type: "unresolved", sourceText: "statusCode" };

    const [bare] = composeUnits([route("refuse"), helper]);
    const [handled] = composeUnits([
      route("refuse", [ON_BUSY]),
      helper,
      handler,
    ]);
    const [behind] = composeUnits([
      { ...route("load", [guarded]), transitions: [] },
      helper,
      guards,
    ]);

    expect(outputsOf(bare)).toEqual([{ type: "literal", value: 200 }, unread]);
    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      { type: "literal", value: 503 },
    ]);
    expect(outputsOf(behind)).toEqual([unread]);
  });

  it("doubts the route's status where the helper's own throw is in doubt", () => {
    const doubted = lowConfidence("a setting decides the status");
    const forbids = (name: string): BehavioralSummary =>
      unit(name, "library", [
        {
          ...ending(`${name}:throw`, {
            type: "throw",
            exceptionType: "forbidden",
            message: null,
            statusWhenUncaught: 403,
          }),
          confidence: doubted,
        },
      ]);

    const [composed] = composeCalleeThrows([route("admin"), forbids("admin")]);

    expect(composed?.transitions[1]).toMatchObject({
      output: respondsWith(403),
      confidence: doubted,
    });
  });

  it("keeps a helper's throw a throw where the framework never hands the route's rejection on", () => {
    const helper = unit("load", "library", [
      ending("load:throw", {
        type: "throw",
        exceptionType: "RecordNotFound",
        message: null,
        statusWhenUncaught: 404,
      }),
    ]);
    const bare = route("load");
    const dropped = {
      ...bare,
      metadata: withWrapperMetadata(undefined, {
        rejections: { reachHandlers: "no", reason: "dropped" },
      }),
    };

    const [composed] = composeCalleeThrows([dropped, helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      "throw",
    ]);
  });

  it("keeps a throw with no status only where an error handler listing its class surely catches it", () => {
    const helper = unit("check", "library", [
      ending("check:throw:busy", {
        type: "throw",
        exceptionType: "Busy",
        message: null,
        exceptionAncestors: ["StandardError"],
      }),
      ending("check:throw:other", {
        type: "throw",
        exceptionType: "Other",
        message: null,
        exceptionAncestors: ["StandardError"],
      }),
    ]);
    const handler = unit("on_busy", "middleware", [
      ending("on_busy:503", respondsWith(503)),
    ]);

    const [bare] = composeCalleeThrows([route("check"), helper]);
    const [handled] = composeUnits([
      route("check", [ON_BUSY]),
      helper,
      handler,
    ]);

    expect(outputsOf(bare)).toEqual([{ type: "literal", value: 200 }]);
    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      { type: "literal", value: 503 },
    ]);
  });

  it("keeps a throw for a handler that lists its class and may not run, whose status is then low confidence", () => {
    const helper = unit("check", "library", [
      ending("check:throw:busy", {
        type: "throw",
        exceptionType: "Busy",
        message: null,
        exceptionAncestors: ["StandardError"],
      }),
    ]);
    const [handled] = composeUnits([
      route("check", [{ ...ON_BUSY, mayNotRun: "one app registers it" }]),
      helper,
      unit("on_busy", "middleware", [ending("on_busy:503", respondsWith(503))]),
    ]);

    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      { type: "literal", value: 503 },
    ]);
    expect(handled?.transitions.at(-1)?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "one app registers it",
    });
  });

  it("keeps a throw where an error handler registered for any class tests for its class on every path", () => {
    const busy: Transition = {
      ...ending("check:throw:busy", {
        type: "throw",
        exceptionType: "Busy",
        message: null,
      }),
      raised: { exceptionType: "Busy", exceptionAncestors: ["Error"] },
    };
    const helper = unit("check", "library", [busy]);
    const testsBusy = (matches: boolean): Transition["handedError"] => ({
      tests: [{ catches: ["Busy"], matches }],
    });
    const handler = unit("on_error", "middleware", [
      {
        ...ending("on_error:503", respondsWith(503)),
        handedError: testsBusy(true),
      },
      {
        ...ending("on_error:500", respondsWith(500)),
        handedError: testsBusy(false),
      },
    ]);
    const onError: WrapperReference = {
      file: "app.py",
      name: "on_error",
      onThrow: true,
    };

    const [handled] = composeUnits([
      route("check", [onError]),
      helper,
      handler,
    ]);

    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      { type: "literal", value: 503 },
    ]);
  });

  it("keeps a throw of any class, read or not, where an error handler that lists and tests no class responds to every throw", () => {
    const helper = unit("check", "library", [
      {
        ...ending("check:throw:busy", {
          type: "throw",
          exceptionType: "Busy",
          message: null,
        }),
        raised: { exceptionType: "Busy", exceptionAncestors: ["Error"] },
      },
      ending("check:throw:failure", {
        type: "throw",
        exceptionType: "failure",
        message: null,
      }),
    ]);
    const handler = unit("on_error", "middleware", [
      ending("on_error:500", respondsWith(500)),
    ]);
    const onError: WrapperReference = {
      file: "app.py",
      name: "on_error",
      onThrow: true,
    };

    const [handled] = composeUnits([
      route("check", [onError]),
      helper,
      handler,
    ]);

    expect(handled?.transitions.map(statusOrClass)).toEqual([
      { type: "literal", value: 200 },
      "Busy",
      "failure",
      { type: "literal", value: 500 },
    ]);
  });

  it("lets a throw of what a catch caught reach the route's error handlers where code run around the route can't pass on what its call raised", () => {
    const helper = unit("lookup", "library", [
      {
        ...ending("lookup:throw", {
          type: "throw",
          exceptionType: "Missing",
          message: null,
        }),
        raised: { exceptionType: "Missing", exceptionAncestors: ["Error"] },
      },
    ]);
    const throwsAgain: CaughtBy[][] = [[{ clauses: [{ raisesAgain: true }] }]];
    const lookup = {
      ...calls("lookup", "app.py::lookup", 4),
      caughtBy: throwsAgain,
    } as Effect;
    const wrapper = unit("authorize", "middleware", [
      ending("passed", { type: "delegate", to: "next" }, [lookup]),
      {
        ...ending(
          "authorize:rethrow",
          { type: "throw", exceptionType: "error", message: null },
          [lookup],
        ),
        raisedAtCalls: true,
      },
    ]);
    const handler = unit("on_error", "middleware", [
      ending("on_error:500", respondsWith(500)),
    ]);
    const served = unit(
      "read_orchard",
      "handler",
      [ending("ok", respondsWith(200))],
      [
        { file: "app.py", name: "authorize" },
        { file: "app.py", name: "on_error", onThrow: true },
      ],
    );

    const [composed] = composeUnits([served, wrapper, helper, handler]);

    expect(outputsOf(composed)).toEqual([
      "throw",
      { type: "literal", value: 200 },
      { type: "literal", value: 500 },
    ]);
  });

  it("sends the status a thrown value's fields set only on a route of the framework that sends those fields", () => {
    const helper = unit("claim", "library", [
      {
        ...ending("claim:throw", {
          type: "throw",
          exceptionType: "ConflictError",
          message: null,
        }),
        raised: {
          exceptionType: "ConflictError",
          exceptionAncestors: ["Error"],
          statusFields: { status: 409 },
        },
      },
    ]);
    const sendsStatus = (recognition: string) => ({
      thrownStatusFields: { [recognition]: ["status", "statusCode"] },
    });

    const [ownFramework] = composeUnits(
      [route("claim"), helper],
      sendsStatus("fastapi"),
    );
    const [otherFramework] = composeUnits(
      [route("claim"), helper],
      sendsStatus("express"),
    );

    expect(outputsOf(ownFramework)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 409 },
    ]);
    expect(outputsOf(otherFramework)).toEqual([
      { type: "literal", value: 200 },
    ]);
  });

  it("keeps a throw whose fields some framework sends in code run around a route, for the route's framework to settle", () => {
    const helper = unit("claim", "library", [
      {
        ...ending("claim:throw", {
          type: "throw",
          exceptionType: "ConflictError",
          message: null,
        }),
        raised: {
          exceptionType: "ConflictError",
          exceptionAncestors: ["Error"],
          statusFields: { status: 409 },
        },
      },
    ]);
    const wrapper = unit("authorize", "middleware", [
      ending("passed", { type: "delegate", to: "next" }, [
        calls("claim", "app.py::claim", 4),
      ]),
    ]);
    const served = unit(
      "read_orchard",
      "handler",
      [ending("ok", respondsWith(200))],
      [{ file: "app.py", name: "authorize" }],
    );

    const [composed] = composeUnits([served, wrapper, helper], {
      thrownStatusFields: { fastapi: ["status"] },
    });

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 409 },
      { type: "literal", value: 200 },
    ]);
  });

  it("keeps the class of what a helper raises in code run around a route, for the route's error handlers", () => {
    const raised = {
      exceptionType: "HTTPException",
      exceptionAncestors: ["Exception"],
    };
    const wrapper = unit("authorize", "middleware", [
      ending("passed", { type: "delegate", to: "next" }, [
        calls("refuse", "app.py::refuse", 4),
      ]),
    ]);
    const on = (name: string, catches: string): WrapperReference => ({
      file: "app.py",
      name,
      onThrow: true,
      catches: [catches],
    });
    const composedWith = (handler: WrapperReference) =>
      composeUnits([
        unit(
          "read_orchard",
          "handler",
          [ending("ok", respondsWith(200))],
          [{ file: "app.py", name: "authorize" }, handler],
        ),
        wrapper,
        unit("refuse", "library", [
          { ...ending("refuse:401", respondsWith(401)), raised },
        ]),
        unit(handler.name, "middleware", [ending("sent", respondsWith(418))]),
      ])[0];

    expect(outputsOf(composedWith(on("on_http", "HTTPException")))).toEqual([
      "throw",
      { type: "literal", value: 200 },
      { type: "literal", value: 418 },
    ]);
    expect(outputsOf(composedWith(on("on_value", "ValueError")))).toEqual([
      { type: "literal", value: 401 },
      { type: "literal", value: 200 },
    ]);
  });

  it("sends the status each throw sets where the error handler sends the error's status", () => {
    const throwing = (id: string, status: number): Transition => ({
      ...ending(id, {
        type: "throw",
        exceptionType: "HttpError",
        message: null,
        statusWhenUncaught: status,
      }),
      raised: {
        exceptionType: "HttpError",
        exceptionAncestors: ["Error"],
        statusFields: { status },
      },
    });
    const helper = unit("check", "library", [
      throwing("check:404", 404),
      throwing("check:409", 409),
    ]);
    const handler = unit("on_error", "middleware", [
      {
        ...ending("on_error:status", respondsWith(500)),
        handedError: { tests: [], statusFrom: ["status"], fallbackStatus: 500 },
      },
    ]);
    const onError: WrapperReference = {
      file: "app.py",
      name: "on_error",
      onThrow: true,
    };

    const [handled] = composeUnits([
      route("check", [onError]),
      helper,
      handler,
    ]);

    expect(outputsOf(handled)).toEqual([
      { type: "literal", value: 200 },
      "throw",
      "throw",
      { type: "literal", value: 404 },
      { type: "literal", value: 409 },
    ]);
  });

  it("leaves a throw for the route to settle when a wrapper's helper raises it, and adds nothing to a helper", () => {
    const helper = unit("decode", "library", [
      ending("decode:throw", {
        type: "throw",
        exceptionType: "RecordNotFound",
        message: null,
        exceptionAncestors: ["StandardError"],
        statusWhenUncaught: 404,
      }),
    ]);
    const wrapper = unit("require_caller", "middleware", [
      ending("passed", { type: "delegate", to: "next" }, [
        calls("decode", "app.py::decode", 4),
      ]),
    ]);
    const caller = unit("lookup", "library", [
      ending("lookup:return", returns, [calls("decode", "app.py::decode", 4)]),
    ]);

    const [composedWrapper, , composedCaller] = composeCalleeThrows([
      wrapper,
      helper,
      caller,
    ]);

    expect(outputsOf(composedWrapper)).toEqual(["delegate", "throw"]);
    expect(composedCaller).toBe(caller);
  });

  it("lists a call's outcomes by the status each sends, whichever helper was read first", () => {
    const thrown = (
      exceptionType: string,
      statusWhenUncaught?: number,
    ): Transition["output"] => ({
      type: "throw",
      exceptionType,
      message: null,
      exceptionAncestors: ["StandardError"],
      ...(statusWhenUncaught === undefined ? {} : { statusWhenUncaught }),
    });
    const late = unit("late", "library", [
      ending("late:throw:busy", thrown("Busy")),
      ending("late:throw:410", respondsWith(410)),
    ]);
    const early = unit("early", "library", [
      ending("early:return", returns, [calls("late", "app.py::late", 3)]),
      ending("early:throw:missing", thrown("Missing", 404)),
      ending("early:throw:stale", thrown("Stale")),
    ]);
    const handlers: WrapperReference[] = [
      { ...ON_BUSY, catches: ["Busy", "Stale"] },
    ];

    const [composed] = composeCalleeThrows([
      route("early", handlers),
      late,
      early,
    ]);

    expect(composed?.transitions.map(statusOrClass)).toEqual([
      { type: "literal", value: 200 },
      "Missing",
      { type: "literal", value: 410 },
      "Busy",
      "Stale",
    ]);
  });

  it("leaves every summary as it was when no helper ends a request", () => {
    const own = route("find_orchard");
    const helper = unit("find_orchard", "library", [
      ending("find_orchard:return", returns),
    ]);

    const [composed, same] = composeCalleeThrows([own, helper]);

    expect(composed).toBe(own);
    expect(same).toBe(helper);
  });

  it("adds a call's outcomes once, however many of the unit's transitions the call is on", () => {
    const helper = unit("find_orchard", "library", [
      ending("find_orchard:throw:404", respondsWith(404)),
    ]);
    const call = calls("find_orchard", "app.py::find_orchard", 5);
    const write: Effect = {
      type: "mutation",
      target: "orchards",
      operation: "update",
    };
    const twice = unit("read_orchard", "handler", [
      ending("ok", respondsWith(200), [write, call]),
      ending("accepted", respondsWith(202), [write, call]),
    ]);

    const [composed] = composeCalleeThrows([twice, helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 202 },
      { type: "literal", value: 404 },
    ]);
    expect(composed?.transitions[2]?.effects).toEqual([write, call]);
  });

  it("counts a status the contract declares that only a helper sends as produced", () => {
    const helper = unit("find_orchard", "library", [
      ending("find_orchard:throw:404", respondsWith(404)),
    ]);
    const contract = {
      framework: "fastapi",
      provenance: "derived" as const,
      responses: [{ statusCode: 200 }, { statusCode: 404 }],
    };
    const declared = {
      ...route("find_orchard"),
      metadata: withHttpMetadata(undefined, { declaredContract: contract }),
    };
    const unproduced = contractStatusGaps(contract, declared.transitions);
    const withGaps = { ...declared, gaps: unproduced };

    const [composed] = composeCalleeThrows([withGaps, helper]);
    const [silent] = composeCalleeThrows([withGaps, helper], {
      gapHandling: "silent",
    });

    expect(unproduced).toHaveLength(1);
    expect(composed?.gaps).toEqual([]);
    expect(silent?.gaps).toBe(unproduced);
  });

  it("gives a helper's raise of a builtin the same id at the call whether or not its class says which libraries it may be under", () => {
    const raising = (libraries: object) =>
      unit("parse_orchard", "library", [
        ending("parse_orchard:throw", {
          type: "throw",
          exceptionType: "ValueError",
          message: null,
          exceptionAncestors: ["Exception"],
          statusWhenUncaught: 500,
          ...libraries,
        }),
      ]);
    // A route with an error handler keeps the throw for the handler to settle.
    const thrownAtCall = (helper: BehavioralSummary) =>
      composeCalleeThrows([
        route("parse_orchard", [ON_BUSY]),
        helper,
      ])[0]?.transitions.find(
        (transition) => transition.output.type === "throw",
      );

    const plain = thrownAtCall(raising({}));
    const withLibraries = thrownAtCall(
      raising({ subclassesFrom: { from: "anyLibrary" }, unreadFrom: [] }),
    );

    expect(plain?.id).toMatch(/^read_orchard:throw:none:/);
    expect(withLibraries?.id).toBe(plain?.id);
    expect(withLibraries?.output).toMatchObject({ unreadFrom: [] });
  });
});

/** A call written under these handlers, one list for each place it is written. */
function callsUnder(callee: string, caughtBy: CaughtBy[][]): Effect {
  return { ...calls(callee, `app.py::${callee}`, 5), caughtBy } as Effect;
}

function routeCalling(effect: Effect): BehavioralSummary {
  return unit("read_orchard", "handler", [
    {
      id: "ok",
      conditions: [],
      output: respondsWith(200),
      effects: [effect],
      location: { start: 5, end: 5 },
      isDefault: true,
    },
  ]);
}

/** A helper that raises Missing, which the framework sends as a 404. */
function raisesMissing(name: string, rejects?: true): BehavioralSummary {
  return {
    ...unit(name, "library", [
      {
        ...ending(`${name}:throw:404`, respondsWith(404)),
        raised: { exceptionType: "Missing", exceptionAncestors: ["NotFound"] },
      },
    ]),
    ...(rejects === undefined ? {} : { rejects }),
  };
}

/** A helper that calls `callee` under these handlers and returns. */
function passesThrough(
  name: string,
  callee: string,
  caughtBy: CaughtBy[][],
): BehavioralSummary {
  return unit(name, "library", [
    ending(`${name}:return`, returns, [callsUnder(callee, caughtBy)]),
  ]);
}

const CATCHES_NOT_FOUND: CaughtBy[][] = [
  [{ clauses: [{ catches: ["NotFound"] }] }],
];
const MAY_CATCH: CaughtBy[][] = [[{ clauses: [{ mayCatchAny: true }] }]];

const uncertainOf = (transition: Transition | undefined): boolean =>
  transition !== undefined &&
  readWrapperMetadata(transition)?.catchUncertain === true;

describe("a path that ends at a call of a function that always throws", () => {
  const refuse: Effect = {
    ...calls("refuse", "app.py::refuse", 7),
    preconditions: [guard("missing")],
    neverReturns: true,
  };

  /** `if (missing) refuse(); return thing;`, where the path through the `if` ends at the call. */
  function refusing(wrappers?: WrapperReference[], more: Effect[] = []) {
    const thrown: Transition["output"] = {
      type: "throw",
      exceptionType: null,
      message: null,
    };
    const handler = unit(
      "read_orchard",
      "handler",
      [
        {
          ...ending("missing", thrown, [...more, refuse]),
          raisedAtCalls: true,
        },
        ending("ok", respondsWith(200), more),
      ],
      wrappers,
    );
    return handler;
  }

  const raising = (...statuses: number[]): BehavioralSummary =>
    unit(
      "refuse",
      "library",
      statuses.map((one) => ending(`refuse:${one}`, respondsWith(one))),
    );

  it("sends what the function raises under the conditions of the path", () => {
    const load = calls("load", "app.py::load", 4);
    const [composed] = composeUnits([
      refusing(undefined, [load]),
      raising(404),
    ]);
    const [ok, missing] = composed?.transitions ?? [];

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(ok?.conditions).toEqual([guard("ok")]);
    expect(missing).toMatchObject({
      conditions: [guard("missing")],
      location: { start: 7, end: 7 },
    });
    expect(
      missing?.effects.map((one) => "callee" in one && one.callee),
    ).toEqual(["load", "refuse"]);
    expect(JSON.stringify(composed)).not.toMatch(/neverReturns|raisedAtCalls/);
  });

  it("says that the call throws only where it can throw one of several things", () => {
    const [composed] = composeUnits([refusing(), raising(404, 410)]);

    expect(outputsOf(composed)).toEqual(
      [200, 404, 410].map((value) => ({ type: "literal", value })),
    );
    expect(composed?.transitions[1]?.conditions).toEqual([
      guard("missing"),
      guard("refuse throws"),
    ]);
  });

  it("stays a throw when the run doesn't know what the function raises", () => {
    const silent = unit("refuse", "library", []);
    for (const others of [[], [silent]]) {
      const [composed] = composeUnits([refusing(), ...others]);

      expect(outputsOf(composed)).toEqual([
        "throw",
        { type: "literal", value: 200 },
      ]);
      expect(composed?.transitions[0]?.conditions).toEqual([guard("missing")]);
    }
  });

  it("keeps the class of a throw that no framework gives a status", () => {
    const helper = unit("refuse", "library", [
      ending("refuse:throw", {
        type: "throw",
        exceptionType: "Busy",
        message: null,
        exceptionAncestors: ["StandardError"],
      }),
    ]);
    const handler = unit("on_busy", "middleware", [
      ending("on_busy:503", respondsWith(503)),
    ]);
    const [bare] = composeUnits([refusing(), helper]);
    const [handled] = composeUnits([refusing([ON_BUSY]), helper, handler]);

    expect(bare?.transitions.map(statusOrClass)).toContain("Busy");
    expect(outputsOf(handled)).toContainEqual({ type: "literal", value: 503 });
  });

  it("goes on in a helper, which keeps its own throw for the route that calls it", () => {
    const thrown: Transition = {
      ...ending("check:throw", {
        type: "throw",
        exceptionType: null,
        message: null,
      }),
      effects: [refuse],
      raisedAtCalls: true,
    };
    const check = unit("check", "library", [thrown, ending("fine", returns)]);
    const [composed] = composeUnits([route("check"), check, raising(404)]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });
});

describe("handlers around a call", () => {
  it("stops a helper's raise at a try around the call that catches its class", () => {
    const [composed] = composeUnits([
      routeCalling(callsUnder("find", CATCHES_NOT_FOUND)),
      raisesMissing("find"),
    ]);

    expect(outputsOf(composed)).toEqual([{ type: "literal", value: 200 }]);
  });

  it("keeps a raise a try around the call may catch, and marks it uncertain", () => {
    const [composed] = composeUnits([
      routeCalling(callsUnder("find", MAY_CATCH)),
      raisesMissing("find"),
    ]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(uncertainOf(composed?.transitions[1])).toBe(true);
    expect(composed?.transitions[1]?.confidence).toBeUndefined();
  });

  it("marks a raise low confidence with the reason a try around the call may not see it", () => {
    const mayNotSee: CaughtBy[][] = [
      [
        {
          clauses: [{ catches: ["NotFound"] }],
          thrown: "may",
          reason: "the gem's version wasn't read",
        },
      ],
    ];
    const [composed] = composeUnits([
      routeCalling(callsUnder("find", mayNotSee)),
      raisesMissing("find"),
    ]);

    expect(uncertainOf(composed?.transitions[1])).toBe(true);
    expect(composed?.transitions[1]?.confidence).toEqual({
      source: "inferred_static",
      level: "low",
      reason: "the gem's version wasn't read",
    });
  });

  it("stops a raise at a try in the helper between the route and the one that raises", () => {
    const [composed] = composeUnits([
      route("load"),
      passesThrough("load", "find", CATCHES_NOT_FOUND),
      raisesMissing("find"),
    ]);

    expect(outputsOf(composed)).toEqual([{ type: "literal", value: 200 }]);
  });

  it("keeps a raise a try in the helper between may catch, and marks it uncertain", () => {
    const [composed] = composeUnits([
      route("load"),
      passesThrough("load", "find", MAY_CATCH),
      raisesMissing("find"),
    ]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(uncertainOf(composed?.transitions[1])).toBe(true);
  });

  it("lets an async helper's rejection past a try that only sees what the call throws", () => {
    const thrownOnly: CaughtBy[][] = [[{ clauses: [{}], rejected: "no" }]];

    const [composed] = composeUnits([
      route("load"),
      passesThrough("load", "find", thrownOnly),
      raisesMissing("find", true),
    ]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });

  it("keeps one outcome for a status two raises send, sure when either is", () => {
    const raising = (
      exceptionType: string,
      uncertain: boolean,
    ): Transition => ({
      ...ending(`find:throw:${exceptionType}`, respondsWith(404)),
      raised: { exceptionType },
      ...(uncertain
        ? { metadata: withWrapperMetadata(undefined, { catchUncertain: true }) }
        : {}),
    });
    const helper = unit("find", "library", [
      raising("Missing", true),
      raising("Gone", false),
      raising("Lost", true),
    ]);

    const [composed] = composeUnits([route("find"), helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
    expect(uncertainOf(composed?.transitions[1])).toBe(false);
  });

  it("passes over a helper's call to code the run did not read", () => {
    const helper = unit("find", "library", [
      ending("find:throw:404", respondsWith(404), [
        calls("audit", "app.py::audit", 4),
      ]),
    ]);

    const [composed] = composeUnits([route("find"), helper]);

    expect(outputsOf(composed)).toEqual([
      { type: "literal", value: 200 },
      { type: "literal", value: 404 },
    ]);
  });

  it("takes the handlers, the raised class and the rejection off every summary", () => {
    const composed = composeUnits([
      routeCalling(callsUnder("find", MAY_CATCH)),
      raisesMissing("find", true),
    ]);

    const effects = composed.flatMap((summary) =>
      summary.transitions.flatMap((transition) => transition.effects),
    );
    expect(effects.some((effect) => "caughtBy" in effect)).toBe(false);
    expect(
      composed.some((summary) =>
        summary.transitions.some((transition) => "raised" in transition),
      ),
    ).toBe(false);
    expect(composed.some((summary) => "rejects" in summary)).toBe(false);
  });

  it("keeps the sure outcome when the same call appears on an uncertain path and a sure path", () => {
    const callUncertain = callsUnder("find", MAY_CATCH);
    const callSure = calls("find", "app.py::find", 5);
    const routeWithTwo = unit("show", "handler", [
      ending("show:uncertain", respondsWith(200), [callUncertain]),
      ending("show:sure", respondsWith(200), [callSure]),
      ending("show:uncertain2", respondsWith(200), [
        callsUnder("find", [[{ clauses: [{}], thrown: "may" }]]),
      ]),
    ]);
    const [composed] = composeUnits([routeWithTwo, raisesMissing("find")]);
    const added = composed?.transitions.filter(
      (t) =>
        t.output.type === "response" &&
        t.output.statusCode?.type === "literal" &&
        t.output.statusCode.value === 404,
    );
    expect(added).toHaveLength(1);
    expect(uncertainOf(added?.[0])).toBe(false);
  });

  it("forwards a helper throw with statusWhenUncaught even when its exception class is null", () => {
    const helper = unit("find", "library", [
      ending("find:throw", {
        type: "throw",
        exceptionType: null,
        message: null,
        statusWhenUncaught: 410,
      }),
    ]);
    const onError: WrapperReference = {
      file: "app.py",
      name: "onError",
      onThrow: true,
    };
    const routeUnit = route("find", [
      { file: "app.py", name: "auth" },
      onError,
    ]);
    const [composed] = composeUnits([
      routeUnit,
      helper,
      unit("onError", "middleware", [ending("e", respondsWith(500))]),
    ]);
    expect(outputsOf(composed)).toContainEqual({ type: "literal", value: 500 });
  });
});
