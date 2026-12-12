import { describe, expect, it } from "vitest";

import { enumerateStructuredPaths } from "./paths/enumeratePaths.js";
import { type BranchOnPath, carryRethrows } from "./rethrowsCarried.js";

import type { RawBranch, RawCondition, RawTerminal } from "./index.js";
import type { CaughtThrow } from "./paths/enumeratePaths.js";
import type { StructuredStatement } from "./paths/structuredStatement.js";

function terminal(
  kind: RawTerminal["kind"],
  line: number,
  exceptionType: string | null = null,
): RawTerminal {
  return {
    kind,
    statusCode: null,
    body: null,
    exceptionType,
    message: null,
    component: null,
    renderTree: null,
    delegateTarget: null,
    emitEvent: null,
    location: { start: line, end: line },
  };
}

function when(sourceText: string): RawCondition {
  return {
    sourceText,
    structured: null,
    polarity: "positive",
    source: "explicit",
  };
}

function placed(
  name: string,
  ending: RawTerminal,
  conditions: string[],
  caughtThrows: readonly CaughtThrow<string>[] = [],
  extra: Partial<RawBranch> = {},
): BranchOnPath<string> {
  return {
    branch: {
      conditions: conditions.map(when),
      terminal: ending,
      effects: [],
      location: ending.location,
      isDefault: conditions.length === 0,
      ...extra,
    },
    terminal: name,
    caughtThrows,
  };
}

const caught = (
  thrown: string,
  site: string,
  surely = true,
): CaughtThrow<string> => ({
  thrown: [thrown],
  site,
  surely,
});

/** Each branch as its terminal, line and conditions. */
const outline = (branches: RawBranch[]): string[] =>
  branches.map(
    (one) =>
      `${one.terminal.kind} ${one.terminal.exceptionType ?? "?"} @${one.location.start} [${one.conditions.map((c) => c.sourceText).join(", ")}]`,
  );

describe("carryRethrows", () => {
  const notFound = terminal("throw", 4, "NotFound");
  const rethrow = terminal("throw", 8);
  const raised = { exceptionType: "NotFound", exceptionAncestors: ["Error"] };

  it("gives a rethrow the class of the throw its handler caught, and drops the throw a handler surely caught", () => {
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"], [], { raised }),
        placed("rethrow", rethrow, ["catch"], [], { raisedAtCalls: true }),
        placed("rethrow", rethrow, ["missing"], [caught("throw", "try")]),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual([
      "throw ? @8 [catch]",
      "throw NotFound @8 [missing]",
    ]);
    expect(out[0]?.raisedAtCalls).toBe(true);
    expect(out[1]?.raised).toEqual(raised);
    expect(out[1]?.raisedAtCalls).toBeUndefined();
    expect(out[1]?.terminal.location).toEqual({ start: 8, end: 8 });
  });

  it("returns the branches as they are when no handler caught a throw", () => {
    const branches = [
      placed("throw", notFound, ["missing"]),
      placed("rethrow", rethrow, ["catch"]),
    ];

    const out = carryRethrows(branches, () => "try");

    expect(out).toEqual(branches.map(({ branch }) => branch));
  });

  it("keeps the throw when the handler may not catch it", () => {
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"]),
        placed(
          "rethrow",
          rethrow,
          ["missing"],
          [caught("throw", "try", false)],
        ),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual([
      "throw NotFound @4 [missing]",
      "throw NotFound @8 [missing]",
    ]);
  });

  it("keeps the throw when no rethrow threw it again", () => {
    const back = terminal("return", 9);
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"]),
        placed("return", back, ["missing"], [caught("throw", "try")]),
      ],
      () => undefined,
    );

    expect(outline(out)).toEqual([
      "throw NotFound @4 [missing]",
      "return ? @9 [missing]",
    ]);
  });

  it("follows a rethrow of a rethrow back to the first throw", () => {
    const inner = terminal("throw", 6);
    const outer = terminal("throw", 10);
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"]),
        placed("inner", inner, ["missing"], [caught("throw", "innerTry")]),
        placed(
          "outer",
          outer,
          ["missing"],
          [caught("throw", "innerTry"), caught("inner", "outerTry")],
        ),
      ],
      (name) => ({ inner: "innerTry", outer: "outerTry" })[name],
    );

    expect(outline(out)).toEqual(["throw NotFound @10 [missing]"]);
  });

  it("carries a rethrow read once for each class its handler lists once on a path, and never as a class the throw is not under", () => {
    const under = (exceptionType: string) => ({
      exceptionType,
      exceptionAncestors: ["Error"],
      mayBeSubclass: "read" as const,
    });
    const gone = terminal("throw", 5, "Gone");
    const missing = [caught("throw", "try")];
    const goneAway = [caught("gone", "try")];
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"], [], { raised }),
        placed("gone", gone, ["gone"], [], {
          raised: { exceptionType: "Gone", exceptionAncestors: ["Error"] },
        }),
        placed("rethrow", rethrow, ["missing"], missing, {
          raised: under("Invalid"),
        }),
        placed("rethrow", rethrow, ["missing"], missing, {
          raised: under("NotFound"),
        }),
        placed("rethrow", rethrow, ["missing"], missing, {
          raised: { exceptionType: "Error", mayBeSubclass: "any" },
        }),
        placed("rethrow", rethrow, ["gone"], goneAway, {
          raised: under("Invalid"),
        }),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual([
      "throw Gone @5 [gone]",
      "throw NotFound @8 [missing]",
    ]);
  });

  it("drops a rethrow under a test of its handler that the caught throw's class fails", () => {
    const appError = {
      catches: ["AppError"],
      catchesAncestry: { AppError: { ancestors: ["Error"] } },
    };
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"], [], {
          raised,
          caughtBy: [
            [
              {
                clauses: [
                  {
                    raisesAgain: [{ tests: [{ ...appError, matches: true }] }],
                  },
                ],
              },
            ],
          ],
        }),
        placed(
          "rethrow",
          rethrow,
          ["missing", "error instanceof AppError"],
          [caught("throw", "try")],
        ),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual(["throw NotFound @4 [missing]"]);
  });

  it("carries a rethrow on each of two paths the engine walks from one throw into one handler", () => {
    type S = StructuredStatement<string>;
    const cond = (sourceText: string) => ({ sourceText, expression: null });
    const thrown: S = {
      kind: "exit",
      exit: "throw",
      exitKind: "throw",
      caughtIn: [{ site: "try", handlers: [0], surely: true }],
    };
    const rethrown: S = { kind: "exit", exit: "throw", exitKind: "throw" };
    const returns: S = { kind: "exit", exit: "return", exitKind: "return" };
    const statements: S[] = [
      {
        kind: "try",
        site: "try",
        tryBody: [
          {
            kind: "if",
            condition: cond("a"),
            thenBody: [
              {
                kind: "if",
                condition: cond("b"),
                thenBody: [returns],
                elseBody: null,
                exitKind: "return",
              },
            ],
            elseBody: null,
            exitKind: "return",
          },
          thrown,
        ],
        handlers: [[rethrown]],
        elseBody: null,
        finallyBody: null,
        exitKind: "throw",
      },
    ];
    const result = enumerateStructuredPaths({
      statements,
      terminalsByStmt: new Map<S, string[]>([
        [thrown, ["throw"]],
        [rethrown, ["rethrow"]],
      ]),
    });
    const branchesOf = (
      name: string,
      ending: RawTerminal,
      extra: Partial<RawBranch> = {},
    ): BranchOnPath<string>[] =>
      (result.byTerminal.get(name) ?? []).map((path, at) =>
        placed(
          name,
          ending,
          path.map((one) => one.sourceText),
          result.caughtThrows.get(name)?.[at],
          extra,
        ),
      );

    const out = carryRethrows(
      [
        ...branchesOf("throw", notFound, { raised }),
        ...branchesOf("rethrow", rethrow),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual([
      "throw ? @8 [catch]",
      "throw NotFound @8 [a, b]",
      "throw NotFound @8 [a]",
    ]);
  });

  it("leaves a rethrow alone when the throw raises different things on different paths", () => {
    const other = terminal("throw", 4, "Gone");
    const out = carryRethrows(
      [
        placed("throw", notFound, ["missing"]),
        placed("throw", other, ["gone"]),
        placed("rethrow", rethrow, ["missing"], [caught("throw", "try")]),
      ],
      (name) => (name === "rethrow" ? "try" : undefined),
    );

    expect(outline(out)).toEqual([
      "throw NotFound @4 [missing]",
      "throw Gone @4 [gone]",
      "throw ? @8 [missing]",
    ]);
  });
});
