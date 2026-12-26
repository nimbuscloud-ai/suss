import { describe, expect, it } from "vitest";

import {
  type BodyParts,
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
import { type TestedValueAt, TestedValues } from "./testedValues.js";

import type { Expression, Step, Test, Variable } from "../body/body.js";
import type { MadeBody } from "../body/madeBody.js";

interface Program {
  readonly steps: Step[];
  /** The read of `x` to ask about. */
  readonly at: Expression;
  /** What to call each test in the result. */
  readonly tests?: Readonly<Record<string, Test>>;
}

const show = (value: Expression): Step => run(call(text("show"), value));

const not = (test: Test): Test => ({ kind: "not", ...place("", test), test });

const all = (
  kind: "every" | "some",
  ...tests: [Test, Test, ...Test[]]
): Test => ({ kind, ...place("", ...tests), tests });

const otherwise = (test: Test, steps: Step[], rest: Step[]): Step => ({
  kind: "if",
  ...step(test, ...steps, ...rest),
  test,
  steps,
  otherwise: rest,
});

/** Each value of `x` at the read, as `first (t false)`. */
function valuesIn(
  program: (x: Variable, file: MadeBody) => Program,
  options: BodyParts = {},
): string[] | null {
  let made: Program | null = null;
  const file = bodyIn("a.py", { kind: "file", ...options }, () => {
    return made?.steps ?? [];
  });
  made = program(file.declare("x"), file);
  const { at, tests = {} } = made;

  const nameOf = (test: Test): string =>
    Object.entries(tests).find(([, one]) => one === test)?.[0] ?? "a part";
  const one = ({ value, passed }: TestedValueAt): string => {
    const what =
      value === null ? "unknown" : value.kind === "literal" ? value.text : "?";
    const said = passed.map(({ test, isTrue }) => `${nameOf(test)} ${isTrue}`);
    return said.length === 0 ? what : `${what} (${said.join(", ")})`;
  };
  return new TestedValues(() => file).at(at)?.map(one).sort() ?? null;
}

describe("the values of a name at a read", () => {
  it("have passed the test that would have replaced them", () => {
    expect(
      valuesIn((x) => {
        const t = isTrue(read(x));
        const at = read(x);
        return {
          at,
          tests: { t },
          steps: [
            write(x, "error"),
            when(not(t), write(x, "message")),
            show(at),
          ],
        };
      }),
    ).toEqual(["error (t true)", "message"]);
  });

  it("have passed the inner test the other way when a `not` has its place", () => {
    const program = (isTwice: boolean) =>
      valuesIn((x) => {
        const [t, at] = [isTrue(read(x)), read(x)];
        const once: Test = {
          kind: "not",
          start: t.start,
          end: t.end,
          number: t.number,
          test: t,
        };
        const whole: Test = isTwice ? { ...once, test: once } : once;
        return {
          at,
          tests: { t },
          steps: [write(x, "a"), when(whole, write(x, "b")), show(at)],
        };
      });
    expect(program(false)).toEqual(["a (t true)", "b"]);
    expect(program(true)).toEqual(["a (t false)", "b"]);
  });

  it("have passed both sides of an `and` that is true, and of an `or` that is false", () => {
    const program = (kind: "every" | "some") =>
      valuesIn((x) => {
        const [t, u] = [isTrue(read(x)), isTrue(read(x))];
        const whole = all(kind, t, u);
        const [inside, after] = [read(x), read(x)];
        return {
          at: kind === "every" ? inside : after,
          tests: { t, u, whole },
          steps: [
            write(x, "a"),
            when(whole, show(inside), write(x, "b")),
            show(after),
          ],
        };
      });
    expect(program("every")).toEqual(["a (t true, u true)"]);
    expect(program("some")).toEqual(["a (t false, u false)", "b"]);
  });

  it("have each passed the tests that came after them, in a chain of three", () => {
    expect(
      valuesIn((x) => {
        const [t, u] = [isTrue(read(x)), isTrue(read(x))];
        const at = read(x);
        return {
          at,
          tests: { t, u },
          steps: [
            write(x, "a"),
            otherwise(t, [], [write(x, "b")]),
            otherwise(u, [], [write(x, "c")]),
            show(at),
          ],
        };
      }),
    ).toEqual(["a (t true, u true)", "b (u true)", "c"]);
  });

  it("have passed a test of something read off them, and one of another name", () => {
    expect(
      valuesIn((x, file) => {
        const object = read(x);
        const t = isTrue({
          kind: "member",
          ...place("", object),
          object,
          name: "text",
        });
        const other = isTrue(read(file.declare("y")));
        const at = read(x);
        return {
          at,
          tests: { t, other },
          steps: [write(x, "a"), when(t, when(other, show(at)))],
        };
      }),
    ).toEqual(["a (t true, other true)"]);
  });

  it("have passed each part of an `and` that let the next one run", () => {
    const partsOf = (kind: "every" | "some") =>
      valuesIn((x) => {
        const [t, at] = [isTrue(read(x)), read(x)];
        const whole = all(kind, t, isTrue(at));
        return {
          at,
          tests: { t, whole },
          steps: [write(x, "a"), when(whole, run(text("done")))],
        };
      });
    expect(partsOf("every")).toEqual(["a (t true)"]);
    expect(partsOf("some")).toEqual(["a (t false)"]);
  });

  it("have passed the test of a loop in it, and after it the other way", () => {
    const inLoop = (isInside: boolean) =>
      valuesIn((x) => {
        const [first, second] = [read(x), read(x)];
        const steps = loop(show(first), write(x, "next"));
        if (steps.kind !== "loop") {
          throw new Error("a loop is a loop");
        }
        const t = isTrue(read(x));
        return {
          at: isInside ? first : second,
          tests: { t },
          steps: [write(x, "a"), { ...steps, test: t }, show(second)],
        };
      });
    expect(inLoop(true)).toEqual(["a (t true)", "next (t true)"]);
    expect(inLoop(false)).toEqual(["a (t false)", "next (t false)"]);
  });

  it("have passed the tests of the arms before theirs, and their guard", () => {
    expect(
      valuesIn((x) => {
        const [t, u, guard] = [
          isTrue(read(x)),
          isTrue(read(x)),
          isTrue(read(x)),
        ];
        const at = read(x);
        const arm = (test: Test | null, steps: Step[], and: Test | null) => ({
          ...step(),
          before: [],
          test,
          takes: [],
          guard: and,
          steps,
          falls: false,
        });
        return {
          at,
          tests: { t, u, guard },
          steps: [
            write(x, "a"),
            {
              kind: "switch",
              ...step(),
              arms: [
                arm(t, [], null),
                arm(u, [show(at)], guard),
                arm(null, [], null),
              ],
            },
          ],
        };
      }),
    ).toEqual(["a (t false, u true, guard true)"]);
  });

  it("have passed the test of a variable nobody wrote that got them", () => {
    expect(
      valuesIn((x, file) => {
        const temporary = file.temporary();
        const t = isTrue(read(temporary));
        const at = read(x);
        return {
          at,
          tests: { t },
          steps: [
            write(x, "a"),
            write(temporary, "", read(x)),
            when(t, show(at)),
          ],
        };
      }),
    ).toEqual(["a (t true)"]);
  });

  it("are the ones of the name when a variable nobody wrote is read at its place", () => {
    expect(
      valuesIn((x, file) => {
        const at = read(x);
        const temporary = { ...at, variable: file.temporary() };
        return { at, steps: [write(x, "a"), show(at), show(temporary)] };
      }),
    ).toEqual(["a"]);
  });

  it("aren't written out for a parameter or for what a `for` gives", () => {
    expect(
      valuesIn((x, file) => {
        const at = read(x);
        return {
          at,
          steps: [
            sometimes({
              kind: "giveOut",
              ...step(),
              value: text("one"),
              each: false,
              into: x,
            }),
            show(at),
            giveBack(file),
          ],
        };
      }),
    ).toEqual(["unknown"]);
  });
});

describe("a name in a function further in", () => {
  it("has the values of the variable it reads", () => {
    expect(
      valuesIn((x, file) => {
        const at = read(x);
        const inner = {
          ...functionIn(file, { reads: [x] }, () => [show(at)]),
          start: at.start,
        };
        return { at, steps: [write(x, "a"), run(inner)] };
      }),
    ).toEqual(["a"]);
  });

  it("isn't known for a place that's no read, for a name of another file, and where no path gets to", () => {
    expect(
      valuesIn((x) => ({ at: text("elsewhere"), steps: [write(x, "a")] })),
    ).toBeNull();
    expect(
      valuesIn((x, file) => {
        const at = read(x);
        return {
          at,
          steps: [write(x, "a"), giveBack(file), show(at)],
        };
      }),
    ).toBeNull();
  });
});
