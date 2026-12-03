import { describe, expect, it } from "vitest";

import { raisesAgainOf } from "./raisesAgain.js";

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
