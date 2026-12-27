import { describe, expect, it } from "vitest";

import {
  type BodyParts,
  bodyIn,
  call,
  functionIn,
  giveBack,
  isTrue,
  keys,
  loop,
  place,
  read,
  run,
  sometimes,
  step,
  text,
  write,
} from "./__fixtures__/handMadeBody.js";
import {
  type AskedNames,
  type KnownCalls,
  statementsOfBody,
} from "./fromBody.js";
import { pointsOf, writesBehindRead } from "./points.js";

import type { Block, Expression, Step, Test, Variable } from "../body/body.js";
import type { Contents, MadeBody } from "../body/madeBody.js";

/** The writes to `x` behind the read with the key `r`, in the order of their keys. */
function writesAt(
  steps: (x: Variable, body: MadeBody) => Step[],
  known: Partial<KnownCalls> = {},
  asked: Partial<AskedNames> = {},
): readonly string[] {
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
): readonly string[] {
  const statements = statementsOfBody(
    body,
    {
      nameOf: (variable) => (variable === x ? "x" : null),
      keyOf: ({ start }) => keys[start] as string,
      ...asked,
    },
    known,
  );
  const writes = writesBehindRead(pointsOf(statements, "join"), "r");
  if (writes === null) {
    throw new Error("no path gets to the read");
  }
  return writes;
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
      (options: BodyParts) =>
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

  it("can write at any later call through a reference", () => {
    const steps = (x: Variable, ...between: Step[]): Step[] => [
      write(x, "a"),
      run(
        call(text("fill"), {
          kind: "reference",
          ...place(),
          to: read(x, "behind"),
        }),
      ),
      write(x, "b"),
      ...between,
      run(read(x)),
    ];
    expect(writesAt((x) => steps(x))).toEqual(["b"]);
    expect(writesAt((x) => steps(x, run(call(text("f")))))).toEqual([
      "b",
      "behind",
    ]);
  });

  /** The writes a read has after `b`, when a stored function writes `inside` and these steps come in between. */
  const seenAfter = (
    between: (body: MadeBody) => Step[],
    known?: Partial<KnownCalls>,
  ): readonly string[] =>
    writesAt(
      (x, body) => [
        write(x, "a"),
        run(
          call(
            text("keep"),
            functionIn(body, { writes: [x] }, () => [write(x, "inside")]),
          ),
        ),
        write(x, "b"),
        ...between(body),
        run(read(x)),
      ],
      known,
    );
  const spread = (value: Expression) => ({
    kind: "spread" as const,
    ...place(),
    value,
  });

  it.each<[string, (body: MadeBody) => Expression]>([
    ["a text", () => text("t")],
    ["a name", (body) => read(body.declare("other"), "other")],
    [
      "a list",
      () => ({ kind: "list", ...place(), is: "list", items: [text("t")] }),
    ],
    [
      "a record",
      () => ({
        kind: "record",
        ...place(),
        fields: ["id", text("id")].map((key) => ({
          kind: "field",
          ...place(),
          key,
          value: text("t"),
        })),
      }),
    ],
    [
      "a function",
      (body) => functionIn(body, {}, () => [run(call(text("f")))]),
    ],
  ])("can't run while a body makes %s", (_, value) => {
    expect(seenAfter((body) => [run(value(body))])).toEqual(["b"]);
  });

  it.each<[string, Expression]>([
    ["calls something", call(text("f"))],
    ["waits", { kind: "wait", ...place(), for: text("t") }],
    [
      "reads a member",
      { kind: "member", ...place(), object: text("t"), name: "id" },
    ],
    [
      "uses an operator",
      {
        kind: "operator",
        ...place(),
        operator: "+",
        operands: [text("t"), text("u")],
      },
    ],
    [
      "puts another list into a list",
      { kind: "list", ...place(), is: "list", items: [spread(text("t"))] },
    ],
    [
      "puts another record into a record",
      { kind: "record", ...place(), fields: [spread(text("t"))] },
    ],
    ["does what nobody knows", { kind: "unknown", ...place(), parts: [] }],
  ])("may run where a body %s", (_, value) => {
    expect(seenAfter(() => [run(value)])).toEqual(["b", "inside"]);
  });

  it.each([
    { readsMethodFirst: true, expected: ["b", "inside"] },
    { readsMethodFirst: false, expected: ["b"] },
  ])(
    "may run before an argument only when the method is read first ($readsMethodFirst)",
    ({ readsMethodFirst, expected }) => {
      const save: Expression = {
        kind: "member",
        ...place(),
        object: text("t"),
        name: "save",
      };
      const steps = (x: Variable, body: MadeBody): Step[] => [
        run(
          call(
            text("keep"),
            functionIn(body, { writes: [x] }, () => [write(x, "inside")]),
          ),
        ),
        write(x, "b"),
        run(call(save, read(x))),
      ];
      expect(writesAt(steps, { readsMethodFirst })).toEqual(expected);
    },
  );

  it("may run where a body makes a class with a name", () => {
    const order = (body: MadeBody): Step =>
      write(body.declare("Order"), "Order", {
        kind: "class",
        ...place(),
        bases: [],
        opens: null,
        body: bodyIn(body, { kind: "class" }, () => []),
        reads: [],
        writes: [],
      });
    expect(seenAfter((body) => [order(body)])).toEqual(["b", "inside"]);
  });

  it("may run in any part of a step that does nothing else", () => {
    const f = (): Step => run(call(text("f")));
    const inTry = (parts: { steps?: Step[]; cleanup?: Step[] }): Step => ({
      kind: "try",
      ...step(),
      steps: [],
      handlers: [],
      otherwise: [],
      cleanup: [],
      ...parts,
    });
    const arm = (...steps: Step[]) => ({
      ...place(),
      before: [],
      test: null,
      takes: [],
      guard: null,
      steps,
      falls: false,
    });
    const steps: Step[] = [
      sometimes(f()),
      loop(f()),
      inTry({ steps: [f()] }),
      inTry({ cleanup: [f()] }),
      { kind: "switch", ...step(), arms: [arm(f())] },
      { kind: "unknown", ...step(), steps: [f()] },
    ];
    for (const one of steps) {
      expect(
        seenAfter(() => [one]),
        one.kind,
      ).toEqual(["b", "inside"]);
    }
  });

  it("may run between the rounds of a block that a call runs", () => {
    expect(
      seenAfter(
        (body) => {
          const block = functionIn(body, {}, () => []);
          const each = call(text("each"));
          return [
            run({
              ...each,
              args: [{ kind: "block", ...place(), name: null, value: block }],
            }),
          ];
        },
        { runsItsBlock: () => true },
      ),
    ).toEqual(["b", "inside"]);
  });

  it("still exists at the end when the last step before that ends the run", () => {
    const f = (body: MadeBody): Variable => body.declare("f");
    expect(
      writesAt(
        (x, body) => [
          write(x, "a"),
          write(
            f(body),
            "f",
            functionIn(body, { reads: [x] }, () => [run(read(x))]),
          ),
          write(x, "b"),
          run(call(text("exit"))),
        ],
        { endsTheRun: () => true },
      ),
    ).toEqual(["b"]);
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
