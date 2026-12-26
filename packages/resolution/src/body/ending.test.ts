import { describe, expect, it } from "vitest";

import { NOT_COUNTED } from "./body.js";
import { runsToTheEnd } from "./ending.js";
import { listingOf } from "./listingOf.js";
import { MadeBody } from "./madeBody.js";

import type {
  Arm,
  Block,
  Expression,
  If,
  Leave,
  Loop,
  Read,
  Return,
  Step,
  Switch,
  Test,
  Throw,
  Try,
  Variable,
} from "./body.js";

const AT = { number: NOT_COUNTED, start: 0, end: 0 } as const;
const WRITTEN = { ...AT, isWritten: true } as const;

const text = (value: string): Expression => ({
  ...AT,
  kind: "literal",
  is: "text",
  text: value,
});

const isTrue = (value: string): Test => ({
  ...AT,
  kind: "isTrue",
  of: text(value),
});

/** The steps of a function, made by a small program that gets the function. */
function endOf(make: (end: () => Return) => Step[]) {
  const body: MadeBody = new MadeBody({
    kind: "function",
    around: "a.ts",
    startsAt: 0,
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    contents: () => ({
      receiver: null,
      parameters: [],
      returnType: null,
      steps: make(() => ({
        ...WRITTEN,
        kind: "return",
        values: [text("done")],
        results: [],
        from: body,
      })),
    }),
  });
  return { runs: runsToTheEnd(body.steps), listing: listingOf(body) };
}

const run = (value = "a"): Step => ({
  ...WRITTEN,
  kind: "run",
  value: text(value),
});

const TOTAL: Variable = {
  name: "total",
  declaredBy: "outside",
  nth: 0,
  isMember: false,
};
const readTotal = (): Read => ({ ...AT, kind: "read", variable: TOTAL });

const PLAIN_STEPS: Step[] = [
  { ...WRITTEN, kind: "declare", variable: TOTAL, type: null },
  {
    ...WRITTEN,
    kind: "write",
    to: readTotal(),
    value: text("a"),
    changesValue: false,
  },
  { ...WRITTEN, kind: "giveOut", value: text("b"), each: false, into: null },
  { ...WRITTEN, kind: "unset", what: readTotal() },
];

const raise = (): Throw => ({
  ...WRITTEN,
  kind: "throw",
  value: text("no"),
  cause: null,
});

const either = (steps: Step[], otherwise: Step[]): If => ({
  ...WRITTEN,
  kind: "if",
  test: isTrue("a"),
  steps,
  otherwise,
});

const arm = (test: Test | null, steps: Step[], falls = false): Arm => ({
  ...AT,
  before: [],
  test,
  takes: [],
  guard: null,
  steps,
  falls,
});

const choose = (...arms: Arm[]): Switch => ({
  ...WRITTEN,
  kind: "switch",
  arms,
});

const loop = (test: Test | null, ...steps: Step[]): Loop => ({
  ...WRITTEN,
  kind: "loop",
  over: null,
  test,
  testsLast: false,
  steps,
  next: [],
});

const attempt = (steps: Step[], handler: Step[], cleanup: Step[]): Try => ({
  ...WRITTEN,
  kind: "try",
  steps,
  handlers: [{ ...AT, takes: { kind: "every" }, steps: handler }],
  otherwise: [],
  cleanup,
});

/** A block with steps that can leave it. */
function block(make: (leave: () => Leave) => Step[]): Block {
  const steps: Step[] = [];
  const made: Block = { ...WRITTEN, kind: "block", steps };
  steps.push(...make(() => ({ ...WRITTEN, kind: "leave", block: made })));
  return made;
}

describe("whether a run comes out at the end", () => {
  it.each<[string, boolean, (end: () => Return) => Step[]]>([
    ["after nothing", true, () => []],
    ["after steps that only do something", true, () => PLAIN_STEPS],
    ["after a return", false, (end) => [run(), end()]],
    ["after a throw", false, () => [raise()]],
    ["when one arm returns", true, (end) => [either([end()], [])]],
    ["when both arms return", false, (end) => [either([end()], [end()])]],
    [
      "when every arm of a switch returns, and one takes what is left",
      false,
      (end) => [
        choose(
          arm(isTrue("a"), [], true),
          arm(null, [end()]),
          arm(isTrue("b"), [raise()]),
        ),
      ],
    ],
    [
      "when no arm of a switch may fit",
      true,
      (end) => [choose(arm(isTrue("a"), [end()]))],
    ],
    [
      "when the last arm of a switch goes on",
      true,
      (end) => [choose(arm(null, [end()]), arm(isTrue("a"), [run()], true))],
    ],
    ["after a loop with a test", true, (end) => [loop(isTrue("a"), end())]],
    ["after a loop nothing leaves", false, () => [loop(null, run())]],
    [
      "after a loop something leaves",
      true,
      () => [block((leave) => [loop(null, either([leave()], []))])],
    ],
    [
      "when what leaves the loop comes after a return",
      false,
      (end) => [block((leave) => [loop(null, end(), leave())])],
    ],
    [
      "when a round only goes on to the next one",
      false,
      () => [
        loop(
          null,
          block((leave) => [either([leave()], []), run()]),
        ),
      ],
    ],
    [
      "when a handler goes on",
      true,
      (end) => [attempt([end()], [run()], [run()])],
    ],
    [
      "when the handler returns too",
      false,
      (end) => [attempt([end()], [end()], [run()])],
    ],
    [
      "when the cleanup returns",
      false,
      (end) => [attempt([run()], [run()], [end()])],
    ],
    [
      "when the cleanup lets a jump out of a loop go on",
      true,
      () => [
        block((leave) => [loop(null, attempt([leave()], [run()], [run()]))]),
      ],
    ],
    [
      "when the cleanup returns after a jump out of a loop",
      false,
      (end) => [
        block((leave) => [loop(null, attempt([leave()], [run()], [end()]))]),
      ],
    ],
    [
      "after syntax nobody knows",
      true,
      (end) => [{ ...WRITTEN, kind: "unknown", steps: [end()] }],
    ],
  ])("%s: %s", (_when, expected, make) => {
    expect(endOf(make).runs).toBe(expected);
  });
});

describe("the listing of a body", () => {
  it("says what a loop does after a round, and which arm goes on into the next", () => {
    const { listing } = endOf((end) => [
      { ...loop(isTrue("a"), run("b")), testsLast: true, next: [run("c")] },
      choose(arm(isTrue("a"), [run("d")], true), arm(null, [end()])),
    ]);

    expect(listing.split("\n")).toEqual([
      '  loop while "a" is true, asked last',
      '    run "b"',
      "  after each round",
      '    run "c"',
      "  switch",
      '    when "a" is true',
      '      run "d"',
      "      and on into the next arm",
      "    whatever is left",
      '      return "done"',
    ]);
  });
});
