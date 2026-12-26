import { describe, expect, it } from "vitest";

import { classTestsOn, raisesAgainOf, raisesOnceKept } from "./raisesAgain.js";

import type { StructuredStatement } from "./paths/structuredStatement.js";
import type { CaughtTest, HandlerBody } from "./raisesAgain.js";

/** A condition as a toy adapter writes it: a class test, a combination of them, or anything else. */
type Toy =
  | { isa: string[]; unreadClasses?: true; anyClass?: true }
  | { not: Toy }
  | { and: Toy[] }
  | { or: Toy[] }
  | { other: string };

type S = StructuredStatement<Toy>;

function testOf(condition: Toy): CaughtTest<Toy> | null {
  if ("isa" in condition) {
    return {
      kind: "class",
      listed: {
        catches: condition.isa,
        ...(condition.unreadClasses ? { mayCatchUnreadClasses: true } : {}),
        ...(condition.anyClass ? { mayCatchAny: true } : {}),
      },
    };
  }
  if ("not" in condition) {
    return { kind: "not", operand: condition.not };
  }
  if ("and" in condition) {
    return { kind: "and", operands: condition.and };
  }
  if ("or" in condition) {
    return { kind: "or", operands: condition.or };
  }
  return null;
}

const raise = (): S => ({ kind: "exit", exit: "throw", exitKind: "throw" });
const ret = (): S => ({ kind: "exit", exit: "return", exitKind: "return" });
const opaque = (): S => ({ kind: "opaque", exitKind: null });
const when = (
  expression: Toy | null,
  thenBody: S[],
  elseBody: S[] | null = null,
): S => ({
  kind: "if",
  condition: { sourceText: JSON.stringify(expression), expression },
  thenBody,
  elseBody,
  exitKind: null,
});

/** A handler body whose raises of the caught error are `again`, and whose other endings are `others`. */
function body(
  statements: S[],
  again: S[],
  others: S[] = [],
  unsure: readonly S[] = [],
): HandlerBody<Toy, S> {
  return {
    statements,
    terminalsByStmt: new Map([...again, ...others].map((one) => [one, [one]])),
    again,
    otherEnds: others,
    goesOn: (end) => end.kind === "exit" && end.exit === "leave",
    unsure: (end) => unsure.includes(end),
    testOf,
  };
}

describe("raisesAgainOf", () => {
  it("says nothing for a handler that never raises again", () => {
    const done = ret();
    expect(raisesAgainOf(body([done], [], [done]))).toBeUndefined();
  });

  it("says every path raises again when nothing else ends the handler", () => {
    const again = raise();
    expect(raisesAgainOf(body([opaque(), again], [again]))).toBe(true);
  });

  it("says nothing when a finally around the raise returns", () => {
    const again = raise();
    const done = ret();
    const tried: S = {
      kind: "try",
      tryBody: [again],
      handlers: [],
      elseBody: null,
      finallyBody: [done],
      exitKind: "return",
    };
    expect(raisesAgainOf(body([tried], [again], [done]))).toBeUndefined();
  });

  it("gives the class test a path raising again is under", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body([when({ isa: ["NotFound"] }, [again]), done], [again], [done]),
      ),
    ).toEqual([{ tests: [{ catches: ["NotFound"], matches: true }] }]);
  });

  it("turns a negated test around", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [when({ not: { isa: ["NotFound"] } }, [again]), done],
          [again],
          [done],
        ),
      ),
    ).toEqual([{ tests: [{ catches: ["NotFound"], matches: false }] }]);
  });

  it("keeps both tests of an `and`", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [when({ and: [{ isa: ["A"] }, { isa: ["B"] }] }, [again]), done],
          [again],
          [done],
        ),
      ),
    ).toEqual([
      {
        tests: [
          { catches: ["A"], matches: true },
          { catches: ["B"], matches: true },
        ],
      },
    ]);
  });

  it("joins an `or` of two class tests into one test for either class", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [
            when(
              { or: [{ isa: ["C"], unreadClasses: true }, { isa: ["D"] }] },
              [again],
            ),
            done,
          ],
          [again],
          [done],
        ),
      ),
    ).toEqual([
      {
        tests: [
          { catches: ["C", "D"], mayCatchUnreadClasses: true, matches: true },
        ],
      },
    ]);
  });

  it("keeps a class the run could not read when it joins an `or`", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [
            when({ or: [{ isa: ["C"] }, { isa: ["D"], anyClass: true }] }, [
              again,
            ]),
            done,
          ],
          [again],
          [done],
        ),
      ),
    ).toEqual([
      { tests: [{ catches: ["C", "D"], mayCatchAny: true, matches: true }] },
    ]);
  });

  it("reads the far side of an `or` as both tests failing", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [when({ or: [{ isa: ["A"] }, { isa: ["B"] }] }, [done], [again])],
          [again],
          [done],
        ),
      ),
    ).toEqual([
      {
        tests: [
          { catches: ["A"], matches: false },
          { catches: ["B"], matches: false },
        ],
      },
    ]);
  });

  it("marks a path conditional when the `or` joins something other than two class tests", () => {
    const again = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [
            when({ or: [{ isa: ["A"] }, { other: "retries > 3" }] }, [again]),
            done,
          ],
          [again],
          [done],
        ),
      ),
    ).toEqual([{ tests: [], conditional: true }]);
  });

  it("marks a path conditional under a condition the adapter could not read, or one that is not a class test", () => {
    const unread = raise();
    const other = raise();
    const done = ret();
    expect(
      raisesAgainOf(
        body(
          [when(null, [unread]), when({ other: "retries > 3" }, [other]), done],
          [unread, other],
          [done],
        ),
      ),
    ).toEqual([
      { tests: [], conditional: true },
      { tests: [], conditional: true },
    ]);
  });

  it("marks a raise the adapter is unsure of conditional, and so not every path", () => {
    const again = raise();
    expect(raisesAgainOf(body([again], [again], [], [again]))).toEqual([
      { tests: [], conditional: true },
    ]);
  });

  it("says nothing when no path reaches the raise", () => {
    const again = raise();
    const done = ret();
    expect(raisesAgainOf(body([done], [again], [done]))).toBeUndefined();
  });
});

describe("raisesAgainOf, for a handler that keeps what it caught for a raise after it", () => {
  const keeping = (
    statements: S[],
    others: S[],
    unsure: boolean,
  ): HandlerBody<Toy, S> => ({
    ...body(statements, [], others),
    kept: { unsure },
  });

  it("says every path raises again when the body always ends at its end and the raise surely runs", () => {
    expect(raisesAgainOf(keeping([opaque()], [], false))).toBe(true);
  });

  it("raises again on each path that leaves by the body's end, with its class tests", () => {
    const done = ret();
    expect(
      raisesAgainOf(
        keeping([when({ isa: ["NotFound"] }, [done]), opaque()], [done], false),
      ),
    ).toEqual([{ tests: [{ catches: ["NotFound"], matches: false }] }]);
  });

  it("marks those paths conditional when the raise after the handler may not run", () => {
    expect(raisesAgainOf(keeping([opaque()], [], true))).toEqual([
      { tests: [], conditional: true },
    ]);
  });

  it("raises again perhaps on a path that jumps, which goes on to the raise too", () => {
    const next: S = { kind: "exit", exit: "leave", exitKind: null };
    expect(raisesAgainOf(keeping([next], [next], false))).toEqual([
      { tests: [], conditional: true },
    ]);
  });

  it("says nothing when the body never leaves by its end", () => {
    const done = ret();
    expect(raisesAgainOf(keeping([done], [done], false))).toBeUndefined();
  });
});

/** Code after a handler as a toy adapter reads it: a condition named `kept` tests whether the error was kept, and `late` is written after the handler. */
function codeAfter(statements: S[], end: S, others: S[] = []) {
  const written = (condition: Toy) =>
    "other" in condition ? condition.other : "";
  return {
    statements,
    terminalsByStmt: new Map([end, ...others].map((one) => [one, [one]])),
    raise: end,
    otherEnds: others,
    afterHandler: (condition: Toy) => written(condition) !== "early",
    keptPasses: (condition: Toy, positive: boolean) =>
      written(condition) === "kept" && positive,
  };
}

describe("raisesOnceKept", () => {
  it("says the raise runs when nothing but a test of the kept name is on the way", () => {
    const end = raise();
    expect(
      raisesOnceKept(codeAfter([when({ other: "kept" }, [end])], end)),
    ).toBe(true);
  });

  it("leaves out a condition tested before the handler is over", () => {
    const end = raise();
    expect(
      raisesOnceKept(
        codeAfter(
          [when({ other: "early" }, [when({ other: "kept" }, [end])])],
          end,
        ),
      ),
    ).toBe(true);
  });

  it("says the raise may not run when another condition after the handler is on the way", () => {
    const end = raise();
    const done = ret();
    expect(
      raisesOnceKept(
        codeAfter(
          [when({ other: "quiet" }, [done]), when({ other: "kept" }, [end])],
          end,
          [done],
        ),
      ),
    ).toBe(false);
  });

  it("says the raise may not run on the side of the test where nothing was kept", () => {
    const end = raise();
    expect(
      raisesOnceKept(codeAfter([when({ other: "kept" }, [], [end])], end)),
    ).toBe(false);
  });

  it("leaves out entering the handler and a loop around it", () => {
    const end = raise();
    const tried: S = {
      kind: "try",
      tryBody: [opaque()],
      handlers: [[opaque()]],
      elseBody: null,
      finallyBody: null,
      exitKind: null,
    };
    const loop: S = {
      kind: "loop",
      condition: { sourceText: "items.each", expression: null },
      body: [tried],
      exitKind: null,
    };
    expect(
      raisesOnceKept(codeAfter([loop, when({ other: "kept" }, [end])], end)),
    ).toBe(true);
  });

  it("says the raise may not run under a condition the adapter could not read", () => {
    const end = raise();
    expect(raisesOnceKept(codeAfter([when(null, [end])], end))).toBe(false);
  });

  it("says the raise may not run when no path reaches it", () => {
    const end = raise();
    const done = ret();
    expect(raisesOnceKept(codeAfter([done], end, [done]))).toBe(false);
  });
});

describe("classTestsOn", () => {
  it("extracts the positive and negated class tests along a path", () => {
    const tests = classTestsOn<Toy>(
      [
        {
          expression: { isa: ["NotFound"] },
          polarity: "negative",
          source: "explicit",
          sourceText: "err instanceof NotFound",
        },
        {
          expression: { other: "err.retryable" },
          polarity: "positive",
          source: "explicit",
          sourceText: "err.retryable",
        },
        {
          expression: { isa: ["Conflict"] },
          polarity: "positive",
          source: "explicit",
          sourceText: "err instanceof Conflict",
        },
      ],
      testOf,
    );
    expect(tests).toEqual([
      { catches: ["NotFound"], matches: false },
      { catches: ["Conflict"], matches: true },
    ]);
  });
});
