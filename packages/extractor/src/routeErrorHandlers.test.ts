import { describe, expect, it } from "vitest";

import {
  catchersFor,
  caughtOnRoute,
  type FrameworkCatches,
  type ResolvedWrapper,
  reachedFrom,
  whereTheyRun,
} from "./routeErrorHandlers.js";

import type {
  BehavioralSummary,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";
import type { ExceptionRead } from "./caughtOnTheWay.js";

const HTTP = "starlette.exceptions.HTTPException";
const EVERY = "builtins.Exception";

/** What FastAPI and a flask-restx `Api` respond to by themselves, each with its own turn. */
const responds = (turn: FrameworkCatches["turn"]): FrameworkCatches => ({
  catches: [HTTP],
  turn,
  everyExceptionIs: EVERY,
});

const sends: Transition = {
  id: "sends",
  conditions: [],
  output: {
    type: "response",
    statusCode: { type: "literal", value: 500 },
    body: null,
    headers: {},
  },
  effects: [],
  location: { start: 1, end: 1 },
  isDefault: true,
};

function handler(
  name: string,
  catches: string[] | undefined,
  more: Partial<WrapperReference> = {},
): ResolvedWrapper {
  const summary: BehavioralSummary = {
    kind: "middleware",
    location: {
      file: "main.py",
      range: { start: 1, end: 2 },
      exportName: name,
    },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions: [sends],
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
  return {
    reference: {
      file: "main.py",
      name,
      onThrow: true,
      ...(catches === undefined ? {} : { catches }),
      ...more,
    },
    summary,
  };
}

const nearest = (name: string, catches: string[] | undefined) =>
  handler(name, catches, { picksNearestClass: true });

const HTTP_ERROR: ExceptionRead = {
  exceptionType: "app.OrderMissing",
  exceptionAncestors: [HTTP, EVERY, "builtins.BaseException"],
};
const VALUE_ERROR: ExceptionRead = {
  exceptionType: "builtins.ValueError",
  exceptionAncestors: [EVERY, "builtins.BaseException"],
};
const UNREAD: ExceptionRead = { exceptionType: null };

/** Each handler that catches the exception, by name, with how surely. */
function caughtBy(
  handlers: readonly ResolvedWrapper[],
  framework: FrameworkCatches | undefined,
  exception: ExceptionRead,
): Record<string, string> {
  return Object.fromEntries(
    [...catchersFor({ handlers, framework }, { exception, sure: true })].map(
      ([one, how]) => [one.reference.name, how],
    ),
  );
}

describe("a route with none of the app's error handlers", () => {
  // Most routes are like this, and each is asked about for every raise a
  // helper of it has, so the order of what is tried isn't worked out.
  const neverRead = new Proxy(HTTP_ERROR, {
    get() {
      throw new Error("the exception was read");
    },
  });

  it("catches nothing, whatever the framework responds to, without reading the exception", () => {
    for (const framework of [undefined, responds("nearestClass")]) {
      expect(caughtBy([], framework, neverRead)).toEqual({});
      expect(caughtOnRoute({ handlers: [], framework }, neverRead)).toBe("no");
    }
  });
});

describe("a framework that responds to some classes in the nearest class's turn", () => {
  const framework = responds("nearestClass");

  it("comes before a handler for a class above, and after one for a class nearer or the same", () => {
    const every = nearest("every", [EVERY]);
    const cases: [ResolvedWrapper[], Record<string, string>][] = [
      [[every], {}],
      [[nearest("http", [HTTP]), every], { http: "sure" }],
      [[every, nearest("own", ["app.OrderMissing"])], { own: "sure" }],
      [[nearest("default", undefined)], {}],
    ];
    for (const [handlers, expected] of cases) {
      expect(caughtBy(handlers, framework, HTTP_ERROR)).toEqual(expected);
      expect(caughtOnRoute({ handlers, framework }, HTTP_ERROR)).toBe(
        Object.values(expected)[0] ?? "no",
      );
    }
  });

  it("leaves every other class to the app's handlers", () => {
    expect(
      caughtBy([nearest("every", [EVERY])], framework, VALUE_ERROR),
    ).toEqual({ every: "sure" });
  });

  it("may take a raise whose class the run couldn't read, so no handler is said to", () => {
    const handlers = [
      nearest("value", ["builtins.ValueError"]),
      nearest("every", [EVERY]),
    ];
    expect(caughtBy(handlers, framework, UNREAD)).toEqual({});
    expect(caughtOnRoute({ handlers, framework }, UNREAD)).toBe("uncertain");
  });
});

describe("a framework that responds after the handlers that list a class", () => {
  const framework = responds("beforeDefault");

  it("leaves a handler for no class every error but its own", () => {
    const handlers = [handler("default", undefined)];
    expect(caughtBy(handlers, framework, HTTP_ERROR)).toEqual({});
    expect(caughtBy(handlers, framework, VALUE_ERROR)).toEqual({
      default: "sure",
    });
  });

  it("never gets one that a handler for every class is tried first for, whatever its class", () => {
    const handlers = [
      handler("value", ["builtins.ValueError"]),
      handler("every", [EVERY]),
      handler("default", undefined),
    ];
    expect(caughtBy(handlers, framework, HTTP_ERROR)).toEqual({
      every: "sure",
    });
    expect(caughtBy(handlers, framework, UNREAD)).toEqual({
      every: "uncertain",
    });
  });
});

describe("a handler registered for a status", () => {
  const framework = responds("nearestClass");
  const for404 = handler("for404", [HTTP], {
    picksNearestClass: true,
    catchesStatus: { status: 404, field: "status_code" },
  });
  const handlers = [for404, nearest("own", ["app.OrderMissing"])];
  const withStatus = (status: number): ExceptionRead => ({
    ...HTTP_ERROR,
    statusFields: { status_code: status },
  });

  it("gets an error with that status before the handler for the error's class, and no other error", () => {
    expect(caughtBy(handlers, framework, withStatus(404))).toEqual({
      for404: "sure",
    });
    expect(caughtBy(handlers, framework, withStatus(409))).toEqual({
      own: "sure",
    });
    expect(caughtBy([for404], framework, VALUE_ERROR)).toEqual({});
  });

  it("may get an error whose status the run didn't read, and the next handler may too", () => {
    expect(caughtBy(handlers, framework, HTTP_ERROR)).toEqual({
      for404: "uncertain",
      own: "uncertain",
    });
  });
});

describe("an exception raised in a wrapper outside the error handlers", () => {
  const middleware: WrapperReference = {
    file: "main.py",
    name: "guard",
    outsideErrorHandlers: { exceptFor: [EVERY] },
  };
  const reached = (handlers: ResolvedWrapper[]) =>
    reachedFrom({ handlers, framework: responds("nearestClass") }, middleware);

  it("reaches a handler for one of the classes the wrapper lists, and no other", () => {
    const inside = [nearest("http", [HTTP]), nearest("own", ["app.Missing"])];
    expect(caughtOnRoute(reached(inside), HTTP_ERROR)).toBe("no");

    const { handlers, framework } = reached([
      ...inside,
      nearest("every", [EVERY]),
    ]);
    for (const exception of [HTTP_ERROR, VALUE_ERROR, UNREAD]) {
      expect(caughtBy([...handlers], framework, exception)).toEqual({
        every: "sure",
      });
    }
  });

  it("may reach a handler some of whose classes the run couldn't read", () => {
    const { handlers, framework } = reached([
      handler("unread", [], { picksNearestClass: true, mayCatchAny: true }),
    ]);
    expect(caughtBy([...handlers], framework, VALUE_ERROR)).toEqual({
      unread: "uncertain",
    });
  });

  it("reaches every handler when the wrapper is inside them", () => {
    const catchers = { handlers: [nearest("http", [HTTP])] };
    const { outsideErrorHandlers: _outside, ...inside } = middleware;
    expect(reachedFrom(catchers, inside)).toBe(catchers);
    expect(reachedFrom(catchers, undefined)).toBe(catchers);
  });
});

describe("a handler that may not run", () => {
  it("catches uncertainly, ahead of the one that is tried next", () => {
    const handlers = [
      handler("some", ["builtins.ValueError"], { mayNotRun: "one API has it" }),
      handler("every", [EVERY]),
    ];
    expect(caughtBy(handlers, responds("beforeDefault"), VALUE_ERROR)).toEqual({
      some: "uncertain",
      every: "uncertain",
    });
  });

  it("counts as running where a reader asks what it would catch", () => {
    const catchers = {
      handlers: [
        handler("some", ["builtins.ValueError"], { mayNotRun: "a setting" }),
      ],
      framework: undefined,
    };
    expect(caughtOnRoute(catchers, VALUE_ERROR)).toBe("uncertain");
    expect(caughtOnRoute(whereTheyRun(catchers), VALUE_ERROR)).toBe("sure");
  });
});
