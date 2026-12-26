import { describe, expect, it } from "vitest";

import { NOT_COUNTED } from "../body/body.js";
import { type Contents, MadeBody } from "../body/madeBody.js";
import {
  type AskedNames,
  type KnownCalls,
  statementsOfBody,
} from "./fromBody.js";
import { pointsOf } from "./points.js";

import type {
  Block,
  Call,
  Expression,
  FunctionValue,
  Step,
  Test,
  Variable,
} from "../body/body.js";

/** The keys of the reads and writes in a test, by the offset each one gets. */
const keys: string[] = [];

const place = (key = "") => {
  const start = keys.push(key) - 1;
  return { number: NOT_COUNTED, start, end: start };
};

const step = () => ({ ...place(), isWritten: true });

const read = (
  variable: Variable,
  key = "r",
): Expression & { kind: "read" } => ({
  kind: "read",
  ...place(key),
  variable,
});

const text = (value: string): Expression => ({
  kind: "literal",
  ...place(),
  is: "text",
  text: value,
});

const write = (
  variable: Variable,
  key: string,
  value: Expression = text(key),
): Step => ({
  kind: "write",
  ...step(),
  to: read(variable, key),
  value,
  changesValue: false,
});

const run = (value: Expression): Step => ({ kind: "run", ...step(), value });

const isTrue = (of: Expression = text("c")): Test => ({
  kind: "isTrue",
  ...place(),
  of,
});

const sometimes = (...steps: Step[]): Step => ({
  kind: "if",
  ...step(),
  test: isTrue(),
  steps,
  otherwise: [],
});

const loop = (...steps: Step[]): Step => ({
  kind: "loop",
  ...step(),
  over: null,
  test: isTrue(),
  testsLast: false,
  steps,
  next: [],
});

const call = (callee: Expression, ...values: Expression[]): Call => ({
  kind: "call",
  ...place(),
  callee,
  args: values.map((value) => ({
    kind: "position",
    ...place(),
    name: null,
    value,
  })),
  constructs: false,
  runs: "now",
  writtenAs: "call",
});

type Options = Partial<
  Pick<MadeBody, "kind" | "starts" | "isAsync"> &
    Pick<Contents, "parameters"> & {
      reads: Variable[];
      writes: Variable[];
    }
>;

function bodyIn(
  around: MadeBody | string,
  options: Options,
  steps: (body: MadeBody) => Step[],
): MadeBody {
  return new MadeBody({
    kind: options.kind ?? "function",
    startsAt: 0,
    around,
    takesListApart: false,
    starts: options.starts ?? "atTheCall",
    isAsync: options.isAsync ?? false,
    contents: (body) => ({
      receiver: null,
      parameters: options.parameters ?? [],
      returnType: null,
      steps: steps(body),
    }),
  });
}

const functionIn = (
  around: MadeBody,
  options: Options,
  steps: (body: MadeBody) => Step[],
): FunctionValue => ({
  kind: "function",
  ...place(),
  body: bodyIn(around, options, steps),
  runsOn: "call",
  reads: options.reads ?? [],
  writes: options.writes ?? [],
});

const giveBack = (from: MadeBody): Step => ({
  kind: "return",
  ...step(),
  values: [text("done")],
  results: [],
  from,
});

/** The writes to `x` behind the read with the key `r`, in the order of their keys. */
function writesAt(
  steps: (x: Variable, body: MadeBody) => Step[],
  known: Partial<KnownCalls> = {},
  asked: Partial<AskedNames> = {},
): string[] {
  let x: Variable | null = null;
  const body = bodyIn("a.py", { kind: "file" }, (made) =>
    steps(x as Variable, made),
  );
  x = body.declare("x");
  return behind(body, x, known, asked);
}

function behind(
  body: MadeBody,
  x: Variable,
  known: Partial<KnownCalls> = {},
  asked: Partial<AskedNames> = {},
): string[] {
  const statements = statementsOfBody(
    body,
    {
      nameOf: (variable) => (variable === x ? "x" : null),
      keyOf: ({ start }) => keys[start] as string,
      ...asked,
    },
    known,
  );
  const { reads, joins } = pointsOf(statements, "join");
  const point = reads.get("r");
  if (point === undefined) {
    throw new Error("no path gets to the read");
  }
  const found = new Set(point === null ? [] : [point]);
  for (const one of found) {
    joins.get(one)?.forEach((input) => found.add(input));
  }
  return [...found].filter((one) => !joins.has(one)).sort();
}

describe("the order of a body's reads and writes", () => {
  it("runs a value before the write it's for", () => {
    expect(writesAt((x) => [write(x, "a"), write(x, "b", read(x))])).toEqual([
      "a",
    ]);
  });

  it("goes past an `if`, a loop and a handler in every way they allow", () => {
    expect(
      writesAt((x) => [write(x, "a"), sometimes(write(x, "b")), run(read(x))]),
    ).toEqual(["a", "b"]);
    expect(
      writesAt((x) => [write(x, "a"), loop(run(read(x)), write(x, "b"))]),
    ).toEqual(["a", "b"]);
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "try",
          ...step(),
          steps: [write(x, "b"), write(x, "c")],
          handlers: [
            { ...place(), takes: { kind: "every" }, steps: [run(read(x))] },
          ],
          otherwise: [],
          cleanup: [],
        },
      ]),
    ).toEqual(["a", "b", "c"]);
  });

  it("runs the later parts of `a && b` only sometimes", () => {
    const both = (x: Variable): Test => ({
      kind: "every",
      ...place(),
      tests: [isTrue(), isTrue(call(text("f"), read(x, "in b")))],
    });
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "if",
          ...step(),
          test: both(x),
          steps: [write(x, "b")],
          otherwise: [],
        },
        run(read(x)),
      ]),
    ).toEqual(["a", "b"]);
  });

  it("goes to the end of the block a step leaves", () => {
    const steps = (x: Variable): Step[] => {
      const inside: Step[] = [];
      const block: Block = { kind: "block", ...step(), steps: inside };
      inside.push(
        write(x, "a"),
        sometimes({ kind: "leave", ...step(), block }),
        write(x, "b"),
      );
      return [block, run(read(x))];
    };
    expect(writesAt(steps)).toEqual(["a", "b"]);
  });

  it("takes the first arm that fits, and the one for the rest last", () => {
    const arm = (x: Variable, key: string, test: Test | null) => ({
      ...place(),
      before: [],
      test,
      takes: [],
      guard: null,
      steps: [write(x, key)],
      falls: false,
    });
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "switch",
          ...step(),
          arms: [arm(x, "rest", null), arm(x, "one", isTrue())],
        },
        run(read(x)),
      ]),
    ).toEqual(["one", "rest"]);
  });

  it("keeps what a pattern gave a name when the guard says no", () => {
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "switch",
          ...step(),
          arms: [
            {
              ...place(),
              before: [],
              test: isTrue(),
              takes: [write(x, "taken")],
              guard: isTrue(),
              steps: [
                { kind: "throw", ...step(), value: text("e"), cause: null },
              ],
              falls: false,
            },
          ],
        },
        run(read(x)),
      ]),
    ).toEqual(["a", "taken"]);
  });

  it("keeps what a pattern gave a name before it didn't fit, in a language that does that", () => {
    const steps = (x: Variable): Step[] => [
      write(x, "a"),
      {
        kind: "switch",
        ...step(),
        arms: [
          {
            ...place(),
            before: [],
            test: isTrue(),
            takes: [write(x, "taken")],
            guard: null,
            steps: [
              { kind: "throw", ...step(), value: text("e"), cause: null },
            ],
            falls: false,
          },
        ],
      },
      run(read(x)),
    ];
    expect(writesAt(steps)).toEqual(["a"]);
    expect(writesAt(steps, { patternsWriteFirst: true })).toEqual([
      "a",
      "taken",
    ]);
  });

  it("leaves everything before a step it doesn't know in place", () => {
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "unknown",
          ...step(),
          steps: [write(x, "b"), write(x, "c")],
        },
        run(read(x)),
      ]),
    ).toEqual(["a", "b", "c"]);
  });

  it("still counts a value that `del` took away", () => {
    expect(
      writesAt((x) => [
        write(x, "a"),
        { kind: "unset", ...step(), what: read(x, "gone") },
        run(read(x)),
      ]),
    ).toEqual(["a"]);
  });

  it("reads a collection before the first round, and a class in the handler that takes it", () => {
    const loopOver = (over: Expression, ...steps: Step[]): Step => ({
      kind: "loop",
      ...step(),
      over,
      test: null,
      testsLast: false,
      steps,
      next: [],
    });
    expect(
      writesAt((x) => [write(x, "a"), loopOver(read(x), write(x, "b"))]),
    ).toEqual(["a"]);
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "try",
          ...step(),
          steps: [write(x, "b")],
          handlers: [
            {
              ...place(),
              takes: { kind: "classes", classes: [read(x)] },
              steps: [],
            },
          ],
          otherwise: [],
          cleanup: [],
        },
      ]),
    ).toEqual(["a", "b"]);
  });

  it("writes what a generator gets back", () => {
    expect(
      writesAt((x) => [
        write(x, "a"),
        {
          kind: "giveOut",
          ...step(),
          value: text("row"),
          each: false,
          into: x,
        },
        run(read(x)),
      ]),
    ).not.toContain("a");
  });

  it("may run any part of an expression it doesn't know", () => {
    expect(
      writesAt((x, body) => {
        const part = call(
          functionIn(body, { writes: [x] }, () => [write(x, "b")]),
        );
        return [
          write(x, "a"),
          run({ kind: "unknown", ...place(), parts: [part, text("c")] }),
          run(read(x)),
        ];
      }),
    ).toEqual(["a", "b"]);
  });

  it("starts a parameter with one value, which its default is a part of", () => {
    let x: Variable | null = null;
    const file = bodyIn("a.py", { kind: "file" }, () => [run(value)]);
    const parameters: Contents["parameters"][number][] = [];
    const value = functionIn(file, { parameters }, () => [
      {
        kind: "if",
        ...step(),
        test: { kind: "isLeftOut", ...place(), of: x as Variable },
        steps: [write(x as Variable, "default")],
        otherwise: [],
      },
      sometimes(write(x as Variable, "a")),
      run(read(x as Variable)),
    ]);
    const body = value.body as MadeBody;
    x = body.declare("x");
    parameters.push({
      variable: x,
      takes: "position",
      position: 0,
      type: null,
      decorators: [],
    });
    expect(behind(body, x)).toEqual(["a", "x"]);
  });

  it("goes no further than a call that ends the run", () => {
    const steps = (x: Variable): Step[] => [
      write(x, "a"),
      sometimes(write(x, "b"), run(call(text("exit"), read(x, "code")))),
      run(read(x)),
    ];
    expect(writesAt(steps)).toEqual(["a", "b"]);
    expect(writesAt(steps, { endsTheRun: () => true })).toEqual(["a"]);
  });

  it("leaves out a write that the caller has no key for", () => {
    const steps = (x: Variable): Step[] => [
      write(x, "a"),
      write(x, "filled in"),
      run(read(x)),
    ];
    const keyOf: AskedNames["keyOf"] = ({ start }) =>
      keys[start] === "filled in" ? null : (keys[start] as string);
    expect(writesAt(steps, {}, { keyOf })).toEqual(["a"]);
  });
});

describe("where a variable still has no value", () => {
  const asked: Partial<AskedNames> = { keyOfNoValue: () => "nothing" };
  const declare = (variable: Variable): Step => ({
    kind: "declare",
    ...step(),
    variable,
    type: null,
  });
  const when = (test: Test, steps: Step[], otherwise: Step[] = []): Step => ({
    kind: "if",
    ...step(),
    test,
    steps,
    otherwise,
  });

  it("is where a path from the declaration writes nothing to it", () => {
    expect(
      writesAt(
        (x) => [declare(x), sometimes(write(x, "a")), run(read(x))],
        {},
        asked,
      ),
    ).toEqual(["a", "nothing"]);
    expect(
      writesAt(
        (x) => [declare(x), write(x, "a"), sometimes(run(read(x)))],
        {},
        asked,
      ),
    ).toEqual(["a"]);
  });

  it("starts again in each round that declares a new one", () => {
    expect(
      writesAt(
        (x) => [loop(declare(x), run(read(x)), write(x, "a"))],
        {},
        asked,
      ),
    ).toEqual(["nothing"]);
  });

  it.each<[string, (x: Variable) => Test, boolean]>([
    [
      "`!x`",
      (x) => ({ kind: "not", ...place(), test: isTrue(read(x, "t")) }),
      false,
    ],
    [
      "`x == null`",
      (x) => ({ kind: "isNothing", ...place(), of: read(x, "t") }),
      false,
    ],
    [
      "`x === undefined`",
      (x) => ({
        kind: "isEqual",
        ...place(),
        of: read(x, "t"),
        to: {
          kind: "literal",
          ...place(),
          is: "undefined",
          text: "undefined",
        },
      }),
      false,
    ],
    [
      "`x && y`",
      (x) => ({
        kind: "every",
        ...place(),
        tests: [isTrue(read(x, "t")), isTrue()],
      }),
      true,
    ],
  ])("isn't after a test like %s has seen a value", (_, test, outcome) => {
    const leave: Step = {
      kind: "throw",
      ...step(),
      value: text("e"),
      cause: null,
    };
    expect(
      writesAt(
        (x) => [
          declare(x),
          sometimes(write(x, "a")),
          outcome ? when(test(x), [], [leave]) : when(test(x), [leave]),
          run(read(x)),
        ],
        {},
        asked,
      ),
    ).toEqual(["t"]);
  });
});

describe("a function in a body", () => {
  it("may run at any time after it's made", () => {
    expect(
      writesAt((x, body) => [
        write(x, "a"),
        write(x, "b"),
        run(
          call(
            text("later"),
            functionIn(body, { reads: [x] }, () => [run(read(x))]),
          ),
        ),
        write(x, "c"),
      ]),
    ).toEqual(["b", "c"]);
  });

  it("runs no sooner than the first mention of its name", () => {
    let f: Variable | null = null;
    expect(
      writesAt((x, body) => {
        f ??= body.declare("f");
        return [
          write(x, "a"),
          write(
            f,
            "f",
            functionIn(body, { reads: [x] }, () => [run(read(x))]),
          ),
          write(x, "b"),
          run(call(read(f, "call"))),
        ];
      }),
    ).toEqual(["b"]);
  });

  it("runs once its scope is done when nothing there mentions its name", () => {
    const steps = (x: Variable, body: MadeBody): Step[] => [
      write(
        body.declare("f"),
        "f",
        functionIn(body, { reads: [x] }, () => [run(read(x))]),
      ),
      write(x, "a"),
      write(x, "b"),
    ];
    expect(writesAt(steps)).toEqual(["b"]);
    expect(writesAt((x, body) => [...steps(x, body), giveBack(body)])).toEqual([
      "b",
    ]);
  });

  it("runs before a step that leaves the block, when nothing mentions its name", () => {
    const steps = (x: Variable, body: MadeBody): Step[] => {
      const inside: Step[] = [];
      const block: Block = { kind: "block", ...step(), steps: inside };
      const [f, g] = [body.declare("f"), body.declare("g")];
      const inner = functionIn(body, { reads: [x] }, () => [run(read(x))]);
      inside.push(
        { kind: "declare", ...step(), variable: f, type: null },
        write(f, "f", inner),
        write(x, "a"),
        sometimes(run(call(read(g, "call")))),
        write(x, "b"),
        { kind: "leave", ...step(), block },
      );
      const other = functionIn(body, { writes: [x] }, () => [write(x, "c")]);
      return [write(g, "g", other), block];
    };
    expect(writesAt(steps)).toEqual(["b", "c"]);
  });

  it("exists before a call of another function that mentions it", () => {
    expect(
      writesAt((x, body) => {
        const [set, outer] = [body.declare("set"), body.declare("outer")];
        return [
          write(x, "a"),
          write(
            set,
            "set",
            functionIn(body, { writes: [x] }, () => [write(x, "b")]),
          ),
          write(
            outer,
            "outer",
            functionIn(body, { reads: [set] }, () => [run(call(read(set)))]),
          ),
          run(call(read(outer, "call"))),
          run(read(x)),
        ];
      }),
    ).toEqual(["a", "b"]);
  });

  it("waits for the second name too when a write gives it one", () => {
    const steps =
      (mentioned: "f" | "g") =>
      (x: Variable, body: MadeBody): Step[] => {
        const [f, g] = [body.declare("f"), body.declare("g")];
        const inner = functionIn(body, { reads: [x] }, () => [run(read(x))]);
        return [
          write(x, "a"),
          write(f, "f", inner),
          write(g, "g", read(f, "f again")),
          write(x, "b"),
          run(call(read(mentioned === "f" ? f : g, "call"))),
          write(x, "c"),
        ];
      };
    expect(writesAt(steps("g"))).toEqual(["b", "c"]);
    expect(writesAt(steps("f"))).toEqual(["b", "c"]);
  });

  it("waits for the name of its class when it's a method", () => {
    let order: Variable | null = null;
    expect(
      writesAt((x, file) => {
        order ??= file.declare("Order");
        const inner = bodyIn(file, { kind: "class" }, (body) => [
          write(
            body.declare("find", true),
            "find",
            functionIn(body, { reads: [x] }, () => [run(read(x))]),
          ),
        ]);
        return [
          write(x, "a"),
          write(order, "Order", {
            kind: "class",
            ...place(),
            bases: [],
            opens: null,
            body: inner,
            reads: [x],
            writes: [],
          }),
          write(x, "b"),
          run(read(order, "mention")),
        ];
      }),
    ).toEqual(["b"]);
  });

  it("isn't made when it uses none of the names", () => {
    expect(
      writesAt((x, body) => [
        write(x, "a"),
        run(
          functionIn(body, {}, () => {
            throw new Error("nobody asked for these steps");
          }),
        ),
        run(read(x)),
      ]),
    ).toEqual(["a"]);
  });

  it("runs where it's written when it's called there", () => {
    const steps =
      (options: Options) =>
      (x: Variable, body: MadeBody): Step[] => [
        write(x, "a"),
        run(
          call(
            functionIn(body, { ...options, writes: [x] }, (inner) => [
              write(x, "b"),
              giveBack(inner),
            ]),
          ),
        ),
        run(read(x)),
      ];
    expect(writesAt(steps({}))).toEqual(["b"]);
    expect(writesAt(steps({ isAsync: true }))).toEqual(["a", "b"]);
  });

  it("gets what a call passes before it runs where it's written", () => {
    expect(
      writesAt((x, body) => [
        write(x, "a"),
        run(
          call(
            functionIn(body, { writes: [x] }, () => [write(x, "b")]),
            read(x),
          ),
        ),
      ]),
    ).toEqual(["a"]);
  });

  it("runs where the call is, any number of times, when it's the block of one that runs it there", () => {
    const steps = (x: Variable, body: MadeBody): Step[] => {
      const block = functionIn(body, { reads: [x], writes: [x] }, () => [
        run(read(x)),
        write(x, "in the block"),
      ]);
      const each = call(text("each"), text("how many"));
      return [
        write(x, "a"),
        run({
          ...each,
          args: [
            ...each.args,
            { kind: "block", ...place(), name: null, value: block },
          ],
        }),
        write(x, "later"),
      ];
    };
    expect(writesAt(steps)).toEqual(["a", "in the block", "later"]);
    expect(writesAt(steps, { runsItsBlock: () => true })).toEqual([
      "a",
      "in the block",
    ]);
  });

  it("gives out its values where it's written when a call uses them up", () => {
    const steps = (x: Variable, body: MadeBody): Step[] => {
      const generator = functionIn(
        body,
        { reads: [x], starts: "whenAskedForAValue" },
        () => [
          {
            kind: "giveOut",
            ...step(),
            value: read(x),
            each: false,
            into: null,
          },
        ],
      );
      return [
        write(x, "a"),
        run(call(text("sum"), call(generator))),
        write(x, "b"),
      ];
    };
    expect(writesAt(steps)).toEqual(["a", "b"]);
    expect(writesAt(steps, { usesUpArguments: () => true })).toEqual(["a"]);
  });

  it("can write at any time through a reference", () => {
    expect(
      writesAt((x) => [
        write(x, "a"),
        run(
          call(text("fill"), {
            kind: "reference",
            ...place(),
            to: read(x, "behind"),
          }),
        ),
        write(x, "b"),
        run(read(x)),
      ]),
    ).toEqual(["b", "behind"]);
  });
});

describe("a `with`", () => {
  const steps = (x: Variable, body: MadeBody): Step[] => {
    const object = body.temporary();
    return [
      write(x, "a"),
      write(object, "object", call(text("suppress"))),
      {
        kind: "try",
        ...step(),
        steps: [write(x, "b")],
        handlers: [
          {
            ...place(),
            takes: { kind: "decidedBy", object: read(object, "again") },
            steps: [],
          },
        ],
        otherwise: [],
        cleanup: [run(call(read(object, "exit")))],
      },
      run(read(x)),
    ];
  };

  it("may stop an error, as long as the language doesn't say it can't", () => {
    expect(writesAt(steps)).toEqual(["a", "b"]);
    const seen: string[] = [];
    const mayCatch = (object: Expression): boolean => {
      seen.push(object.kind);
      return false;
    };
    expect(writesAt(steps, { mayCatch })).toEqual(["b"]);
    expect(new Set(seen)).toEqual(new Set(["call"]));
  });
});

it("gives a loop a new variable for each round it declares one in", () => {
  expect(
    writesAt((x) => [
      loop(
        { kind: "declare", ...step(), variable: x, type: null },
        run(read(x)),
        write(x, "a"),
      ),
    ]),
  ).toEqual([]);
});
