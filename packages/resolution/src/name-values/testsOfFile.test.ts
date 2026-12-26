import { describe, expect, it } from "vitest";

import {
  bodyIn,
  call,
  functionIn,
  giveBack,
  isTrue,
  loop,
  place,
  read,
  run,
  sometimes,
  step,
  text,
  when,
  write,
} from "./__fixtures__/handMadeBody.js";
import { TestsOfFile } from "./testsOfFile.js";

import type { Expression, Step, Test, Variable } from "../body/body.js";
import type { MadeBody } from "../body/madeBody.js";
import type { KnownCalls } from "./fromBody.js";

/** What the programs below are made of. */
interface Names {
  readonly x: Variable;
  readonly y: Variable;
  /** A field of `x`. */
  readonly field: (name?: string) => Expression & { kind: "member" };
  /** An element of `x`. */
  readonly element: () => Expression & { kind: "element" };
  readonly body: MadeBody;
}

type Program = (names: Names) => {
  tests: readonly [Test, Test];
  steps: Step[];
};

/** Whether the two tests of a program read the same values. */
function areSame(program: Program, calls: Partial<KnownCalls> = {}): boolean {
  let steps: Step[] = [];
  const file = bodyIn("a.py", { kind: "file" }, () => steps);
  const x = file.declare("x");
  const made = program({
    x,
    y: file.declare("y"),
    body: file,
    field: (name = "conn") => {
      const object = read(x);
      return { kind: "member", ...place("", object), object, name };
    },
    element: () => {
      const object = read(x);
      const index = text("0");
      return { kind: "element", ...place("", object), object, index };
    },
  });
  steps = made.steps;
  const [one, other] = made.tests;
  return new TestsOfFile(() => file, calls).readSame([one], [other]);
}

const log = (): Step => run(call(text("log")));

/** Tests `of()` before and after some steps. */
const around =
  (
    of: (names: Names) => Expression,
    ...between: ((names: Names) => Step)[]
  ): Program =>
  (names) => {
    const first = isTrue(of(names));
    const before = when(first, run(text("no call")));
    const middle = between.map((make) => make(names));
    const second = isTrue(of(names));
    return {
      tests: [first, second],
      steps: [before, ...middle, when(second, log())],
    };
  };

const x = (names: Names): Expression => read(names.x);
const field = (names: Names): Expression => names.field();
const element = (names: Names): Expression => names.element();

const writeX = (names: Names): Step => write(names.x, "w");

const writeTo = (to: (Step & { kind: "write" })["to"]): Step => ({
  kind: "write",
  ...step(to),
  to,
  value: text("1"),
  changesValue: false,
});

describe("two tests in a file", () => {
  const same: [string, Program][] = [
    ["nothing in between", around(x)],
    ["a call, when only this code writes the variable", around(x, log)],
    ["a write to another variable", around(x, ({ y }) => write(y, "w"))],
    ["a write to a field of it", around(x, (names) => writeTo(names.field()))],
    ["a field and nothing in between", around(field)],
    [
      "a field and a write to another one",
      around(field, (names) => writeTo(names.field("other"))),
    ],
  ];

  it.each(same)("read the same with %s", (_what, program) => {
    expect(areSame(program)).toBe(true);
  });

  const different: [string, Program][] = [
    ["a write", around(x, writeX)],
    ["a write on one way", around(x, (names) => sometimes(writeX(names)))],
    [
      "an `unset`",
      around(x, (names) => ({ kind: "unset", ...step(), what: read(names.x) })),
    ],
    [
      "a value that a caller sends into it",
      around(x, (names) => ({
        kind: "giveOut",
        ...step(),
        value: text("1"),
        each: false,
        into: names.x,
      })),
    ],
    [
      "a field and a write to it",
      around(field, (names) => writeTo(names.field())),
    ],
    ["a field and a call", around(field, log)],
    [
      "an element and a write to any of them",
      around(element, (names) => writeTo(names.element())),
    ],
    [
      "a field and a write through a reference",
      around(field, ({ y }) =>
        writeTo({ kind: "behind", ...place(), reference: read(y) }),
      ),
    ],
    [
      "a call after a reference to the variable was made",
      around(
        x,
        (names) => run({ kind: "reference", ...place(), to: read(names.x) }),
        log,
      ),
    ],
    [
      "a call after a function that writes it was made",
      around(
        x,
        (names) =>
          run(
            functionIn(names.body, { writes: [names.x] }, () => [
              writeX(names),
            ]),
          ),
        log,
      ),
    ],
  ];

  it.each(different)("may read something else with %s", (_what, program) => {
    expect(areSame(program)).toBe(false);
  });

  it("read the same when each way past the write leaves before the second", () => {
    const program = around(x, (names) =>
      sometimes(writeX(names), giveBack(names.body)),
    );

    expect(areSame(program)).toBe(true);
  });

  it("read something else when it's another variable", () => {
    expect(
      areSame((names) => {
        const first = isTrue(read(names.x));
        const second = isTrue(read(names.y));
        const steps = [when(first, log()), when(second, log())];
        return { tests: [first, second], steps };
      }),
    ).toBe(false);
  });

  const nobodysOwn = (
    name: string | null,
    declaredBy: "outside" | "unknown",
    nth: number,
  ): Variable => ({ name, declaredBy, nth, isMember: false });

  it("may read something else when it isn't known who declares the name", () => {
    const z = nobodysOwn("z", "unknown", 0);

    expect(areSame(around(() => read(z)))).toBe(false);
  });

  it("read the same though each one has a temporary of its own", () => {
    let nth = 0;

    expect(
      areSame(around(() => read(nobodysOwn(null, "outside", nth++)))),
    ).toBe(true);
  });

  it("count as different when one of them isn't in the body", () => {
    expect(
      areSame((names) => {
        const written = isTrue(read(names.x));
        const missing = isTrue(read(names.x));
        return { tests: [written, missing], steps: [when(written, log())] };
      }),
    ).toBe(false);
  });

  it("count as different when no path gets from one to the other", () => {
    expect(
      areSame((names) => {
        const first = isTrue(read(names.x));
        const second = isTrue(read(names.x));
        const steps = [
          when(first, log()),
          writeX(names),
          giveBack(names.body),
          when(second, log()),
        ];
        return { tests: [first, second], steps };
      }),
    ).toBe(false);
  });

  it("read the body once for a question that's asked again", () => {
    let asked = 0;
    const file = bodyIn("a.py", { kind: "file" }, () => []);
    const tests = new TestsOfFile(() => {
      asked += 1;
      return file;
    });
    const [one, other] = [[place()], [place()]];

    expect(tests.readSame(one, one)).toBe(true);
    expect(asked).toBe(0);
    expect(tests.readSame(one, other)).toBe(tests.readSame(other, one));
    expect(asked).toBe(1);
  });
});

describe("two tests with a loop", () => {
  /** Both in one round, which ends with a write. */
  const inOneRound =
    (...between: ((names: Names) => Step)[]): Program =>
    (names) => {
      const { tests, steps } = around(x, ...between)(names);
      return { tests, steps: [loop(...steps, writeX(names))] };
    };

  it("read the same in one round, whatever the round before wrote", () => {
    expect(areSame(inOneRound())).toBe(true);
  });

  it("may read something else after a write in the round", () => {
    expect(areSame(inOneRound(writeX))).toBe(false);
  });

  it("read the same in a loop that's in another loop", () => {
    expect(
      areSame((names) => {
        const { tests, steps } = inOneRound()(names);
        return { tests, steps: [loop(sometimes(...steps))] };
      }),
    ).toBe(true);
  });

  it("may read something else when only one of them is in the loop", () => {
    expect(
      areSame((names) => {
        const first = isTrue(read(names.x));
        const round = loop(when(first, log()), writeX(names));
        const second = isTrue(read(names.x));
        return { tests: [first, second], steps: [round, when(second, log())] };
      }),
    ).toBe(false);
  });

  it("may read something else in syntax that the adapter doesn't know", () => {
    expect(
      areSame((names) => {
        const { tests, steps } = around(x)(names);
        const parts = [...steps, writeX(names)];
        return {
          tests,
          steps: [{ kind: "unknown", ...step(...parts), steps: parts }],
        };
      }),
    ).toBe(false);
  });
});

describe("two tests in a function further in", () => {
  const functionWith = ({ body, x: variable }: Names, steps: Step[]): Step =>
    run({
      ...functionIn(body, { reads: [variable] }, () => steps),
      ...place("", ...steps),
    });

  /** Both in one function, with a call in between. */
  const inFunction =
    (before: (names: Names) => Step[]): Program =>
    (names) => {
      const { tests, steps } = around(x, log)(names);
      return { tests, steps: [...before(names), functionWith(names, steps)] };
    };

  it("read the same when the variable only ever gets one value", () => {
    expect(areSame(inFunction((names) => [writeX(names)]))).toBe(true);
  });

  it("may read something else when the variable starts without a value", () => {
    const declare = ({ x: variable }: Names): Step => ({
      kind: "declare",
      ...step(),
      variable,
      type: null,
    });

    expect(
      areSame(inFunction((names) => [declare(names), writeX(names)])),
    ).toBe(false);
  });

  it("may read something else when only the second one is in there", () => {
    expect(
      areSame((names) => {
        const { tests, steps } = around(x)(names);
        const [first, second] = steps as [Step, Step];
        return {
          tests,
          steps: [first, functionWith(names, [second]), writeX(names)],
        };
      }),
    ).toBe(false);
  });
});

describe("two tests in a language where an empty list is false", () => {
  const changes: [string, (names: Names) => Step][] = [
    [
      "a call on the list",
      (names) => run(call({ ...names.field("append"), kind: "member" })),
    ],
    [
      "a call that gets the list",
      (names) => run(call(text("fill"), read(names.x))),
    ],
    ["a write to an element", (names) => writeTo(names.element())],
    [
      "a new element at the end",
      (names) => writeTo({ kind: "nextPlace", ...place(), of: read(names.x) }),
    ],
  ];

  it.each(changes)("may read something else after %s", (_what, change) => {
    expect(areSame(around(x, change))).toBe(true);
    expect(areSame(around(x, change), { emptyIsFalse: true })).toBe(false);
  });
});
