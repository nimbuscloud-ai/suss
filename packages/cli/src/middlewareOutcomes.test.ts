import { describe, expect, it } from "vitest";

import { restBinding, withWrapperMetadata } from "@suss/behavioral-ir";

import { renderSummaryTrees } from "./inspect.js";

import type {
  BehavioralSummary,
  Output,
  Transition,
  WrapperReference,
} from "@suss/behavioral-ir";

const SESSION: WrapperReference = { file: "src/session.ts", name: "session" };

/** How the block starts when the outcomes print in full. */
const SESSION_BLOCK = [
  "from session, before the handler",
  "if  !(test0)",
  "-> 400",
];

function response(status: number | null): Output {
  return {
    type: "response",
    statusCode: status === null ? null : { type: "literal", value: status },
    body: null,
    headers: {},
  };
}

/** One transition per output, each under a test of its own. */
function transitionsOf(
  outputs: readonly Output[],
  from?: WrapperReference,
): Transition[] {
  return outputs.map((output, at) => ({
    id: `${from?.name ?? "own"}-${at}`,
    conditions: [
      {
        type: "negation",
        operand: {
          type: "opaque",
          sourceText: `test${at}`,
          reason: "complexExpression",
        },
      },
    ],
    output,
    effects: [],
    location: { start: 1, end: 1 },
    isDefault: false,
    ...(from === undefined
      ? {}
      : { metadata: withWrapperMetadata(undefined, { from }) }),
  }));
}

function unit(
  kind: BehavioralSummary["kind"],
  name: string,
  file: string,
  transitions: Transition[],
): BehavioralSummary {
  return {
    kind,
    location: { file, range: { start: 28, end: 90 }, exportName: name },
    identity: { name, exportPath: [name], boundaryBinding: null },
    inputs: [],
    transitions,
    gaps: [],
    confidence: { source: "inferred_static", level: "high" },
  };
}

function route(
  path: string,
  outputs: readonly Output[],
  from = SESSION,
): BehavioralSummary {
  const summary = unit("handler", `get ${path}`, "src/routes.ts", [
    ...transitionsOf(outputs, from),
    ...transitionsOf([response(200)]),
  ]);
  return {
    ...summary,
    identity: {
      ...summary.identity,
      boundaryBinding: restBinding({
        transport: "http",
        recognition: "test",
        method: "GET",
        path,
      }),
    },
  };
}

function middleware(outputs: readonly Output[]): BehavioralSummary {
  return unit("middleware", "session", SESSION.file, transitionsOf(outputs));
}

/** The printed lines without the tree's gutter and indentation. */
function linesOf(
  all: BehavioralSummary[],
  shown: readonly BehavioralSummary[] = all,
): string[] {
  return renderSummaryTrees(all, shown)
    .text.split("\n")
    .map((line) => line.replace(/^[│├└─\s]+/, ""));
}

const statuses = (...codes: Array<number | null>) => codes.map(response);

describe("middleware with more outcomes than a route has room for", () => {
  it("prints up to three of them under the route", () => {
    const three = statuses(400, 401, 500);
    const lines = linesOf([route("/a", three), middleware(three)]);

    expect(lines).toContain("from session, before the handler");
    expect(lines).toContain("-> 500");
  });

  it("points at the middleware's own summary, with each status once and in order", () => {
    const many = statuses(500, 302, 400, 302);

    expect(linesOf([route("/a", many), middleware(many)])).toContain(
      "from session, before the handler: 302, 400 or 500 (4 paths, listed at src/session.ts:28)",
    );
  });

  it("says how to see the middleware when this render leaves it out", () => {
    const many = statuses(302, 400, 406, 500);
    const shown = route("/a", many);

    expect(linesOf([shown, middleware(many)], [shown])).toContain(
      "from session, before the handler: 302, 400, 406 or 500 (4 paths, see suss inspect --at src/session.ts:28)",
    );
  });

  it("prints them under the first route when the run has no summary of the middleware", () => {
    const many = statuses(400, 401, 403, 500);
    const lines = linesOf([route("/a", many), route("/b", many)]);

    const [first, second] = ["GET /a ", "GET /b "].map((header) =>
      lines.findIndex((line) => line.startsWith(header)),
    );
    expect(lines.slice(first, second)).toEqual(
      expect.arrayContaining([...SESSION_BLOCK, "-> 500"]),
    );
    expect(lines.slice(second)).toContain(
      "from session, before the handler: 400, 401, 403 or 500 (4 paths, listed under GET /a)",
    );
  });

  it("puts a status suss didn't read at the end", () => {
    const many = statuses(null, 500, 400, 400);

    expect(linesOf([route("/a", many), middleware(many)])).toContain(
      "from session, before the handler: 400, 500 or a status suss didn't read (4 paths, listed at src/session.ts:28)",
    );
  });

  it("words an error handler as the full tree does", () => {
    const many = statuses(400, 404, 409, 500);
    const onThrow = { ...SESSION, onThrow: true };

    expect(linesOf([route("/a", many, onThrow), middleware(many)])).toContain(
      "from session, on a throw: 400, 404, 409 or 500 (4 paths, listed at src/session.ts:28)",
    );
  });

  it("prints them in full when the middleware's summary lacks one of them", () => {
    const lines = linesOf([
      route("/a", statuses(400, 401, 403, 429)),
      middleware(statuses(400, 401, 403)),
    ]);

    expect(lines).toEqual(expect.arrayContaining([...SESSION_BLOCK, "-> 429"]));
  });

  it("marks the statuses the route's contract doesn't declare", () => {
    const many = statuses(302, 400, 406, 500);
    const declaring: BehavioralSummary = {
      ...route("/a", many),
      metadata: {
        http: {
          declaredContract: {
            framework: "test",
            responses: [200, 302, 400, 500].map((statusCode) => ({
              statusCode,
            })),
          },
        },
      },
    };

    expect(linesOf([declaring, middleware(many)])).toContain(
      "from session, before the handler: 302, 400, 406 or 500 (4 paths, listed at src/session.ts:28)  !! 406 undeclared",
    );
  });
});
