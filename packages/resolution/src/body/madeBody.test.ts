import { describe, expect, it } from "vitest";

import { keyOfPlace, keyOfVariable, NOT_COUNTED } from "./body.js";
import { listingOf } from "./listingOf.js";
import { MadeBody } from "./madeBody.js";
import {
  type Visitor,
  visitExpression,
  visitStep,
  visitTarget,
  visitTest,
} from "./visit.js";

import type {
  Argument,
  Body,
  Call,
  Expression,
  FunctionValue,
  Literal,
  Read,
  Return,
  Run,
  Step,
  Test,
  Variable,
  Write,
} from "./body.js";
import type { Contents } from "./madeBody.js";

const AT = { number: NOT_COUNTED, start: 0, end: 0 } as const;
const WRITTEN = { ...AT, isWritten: true } as const;

const text = (value: string, at = AT): Literal => ({
  ...at,
  kind: "literal",
  is: "text",
  text: value,
});

const read = (variable: Variable): Read => ({ ...AT, kind: "read", variable });

const outside = (name: string): Read =>
  read({ name, declaredBy: "outside", nth: 0, isMember: false });

const member = (object: Expression, name: string): Expression => ({
  ...AT,
  kind: "member",
  object,
  name,
});

const call = (callee: Expression, ...values: Expression[]): Call => ({
  ...AT,
  kind: "call",
  callee,
  args: values.map(
    (value): Argument => ({ ...AT, kind: "position", name: null, value }),
  ),
  constructs: false,
  runs: "now",
  writtenAs: "call",
});

const run = (value: Expression): Run => ({ ...WRITTEN, kind: "run", value });

const write = (to: Write["to"], value: Expression): Write => ({
  ...WRITTEN,
  kind: "write",
  to,
  value,
  changesValue: false,
});

const functionOf = (body: Body): FunctionValue => ({
  ...AT,
  kind: "function",
  body,
  reads: [],
  writes: [],
  runsOn: "call",
});

const returns = (from: Body, value: Expression): Return => ({
  ...WRITTEN,
  kind: "return",
  values: [value],
  results: [],
  from,
});

type Made = (body: MadeBody) => Step[] | Contents;

function bodyOf(
  kind: Body["kind"],
  around: MadeBody | string,
  made: Made,
  startsAt = 0,
): MadeBody {
  return new MadeBody({
    kind,
    around,
    startsAt,
    takesListApart: false,
    starts: "atTheCall",
    isAsync: false,
    contents: (body) => {
      const contents = made(body);
      return Array.isArray(contents)
        ? { receiver: null, parameters: [], returnType: null, steps: contents }
        : contents;
    },
  });
}

/** Everything with a number that a body consists of, without what's in the bodies in it. */
function numberedIn(node: unknown, found: object[] = []): object[] {
  if (Array.isArray(node)) {
    node.forEach((one) => numberedIn(one, found));
    return found;
  }

  if (typeof node !== "object" || node === null) {
    return found;
  }

  if ("number" in node) {
    found.push(node);
  }

  const elsewhere = ["body", "variable", "declaredBy", "from", "block"];
  for (const [name, value] of Object.entries(node)) {
    if (!elsewhere.includes(name)) {
      numberedIn(value, found);
    }
  }
  return found;
}

/** The bodies directly in one, in order. */
function innerBodies(body: Body): Body[] {
  return numberedIn(body.steps).flatMap((node) =>
    "body" in node ? [node.body as Body] : [],
  );
}

/** What facts could say about each body in a file, by its key: everything in it but the places. */
function writtenDown(body: Body): Map<string, string> {
  const said = JSON.stringify(body.steps, (name, value) => {
    if (name === "start" || name === "end") {
      return undefined;
    }

    if (name === "variable") {
      return keyOfVariable(value);
    }
    return name === "body" || name === "from" ? value.key : value;
  });
  return new Map([
    [body.key, said],
    ...innerBodies(body).flatMap((inner) => [...writtenDown(inner)]),
  ]);
}

/**
 * An app in a small language, one definition on a line: `helper load:
 * find, parse` is a function that calls two others, `get /users: load` a
 * route with a callback that does, and `# text` a comment.
 */
function fileOf(source: string): MadeBody {
  const functionAt = (file: MadeBody, line: string, startsAt: number) =>
    bodyOf(
      "function",
      file,
      () =>
        [...line.matchAll(/(?<=[:,] )\w+/g)].map(({ 0: name, index }) => {
          const start = startsAt + index;
          return run({
            ...call(outside(name)),
            start,
            end: start + name.length,
          });
        }),
      startsAt,
    );

  return bodyOf("file", "src/app.ts", (file) => {
    const steps: Step[] = [];
    let start = 0;
    for (const line of source.split("\n")) {
      const [, what, name] = /^(helper|get) ([^:]+)/.exec(line) ?? [];
      if (name !== undefined) {
        const value = functionOf(functionAt(file, line, start));
        steps.push(
          what === "helper"
            ? write(outside(name), value)
            : run(call(member(outside("app"), "get"), text(name), value)),
        );
      }
      start += line.length + 1;
    }
    return steps;
  });
}

const ROUTES = Array.from({ length: 10 }, (_, at) => `get /r${at}: load, send`);
const APP = ["helper load: find, parse", "helper send: log", ...ROUTES];

/** The keys of the bodies that a change to the app adds, or whose facts it changes. */
function changedBy(...lines: string[]): string[] {
  const before = writtenDown(fileOf(APP.join("\n")));
  const after = writtenDown(fileOf(lines.join("\n")));
  expect([...before.keys()].filter((key) => !after.has(key))).toEqual([]);
  return [...after].flatMap(([key, said]) =>
    before.get(key) === said ? [] : [key],
  );
}

describe("the keys of a file with ten routes and two helpers", () => {
  it("change in no other body when a helper gets longer", () => {
    expect(
      changedBy("helper load: find, check, parse", ...APP.slice(1)),
    ).toEqual(["src/app.ts#load"]);
  });

  it("don't change for a comment at the top", () => {
    expect(changedBy("# all routes", "", ...APP)).toEqual([]);
  });

  it("change only in the body of the file when a route is added at the top", () => {
    expect(changedBy("get /new: load", ...APP)).toEqual([
      "src/app.ts#",
      'src/app.ts#app.get("/new")',
    ]);
  });

  it("lead to the place in the file as it is now", () => {
    const source = ["# all routes", "get /new: load", ...APP].join("\n");
    const file = fileOf(source);
    const printed = innerBodies(file).map((body) =>
      numberedIn(body.steps).flatMap((node) => {
        const { start, end } = file.places.at(
          keyOfPlace(body, node as Literal),
        ) ?? { start: 0, end: 0 };
        return end > start ? [source.slice(start, end)] : [];
      }),
    );

    expect(printed.slice(0, 4)).toEqual([
      ["load"],
      ["find", "parse"],
      ["log"],
      ["load", "send"],
    ]);
  });
});

describe("the name of a function in a body", () => {
  const empty = () => [];

  /** The keys of the functions that `steps` puts into a function `make`. */
  function keysIn(steps: (fn: () => FunctionValue, make: MadeBody) => Step[]) {
    const file = bodyOf("file", "a.ts", () => [
      write(outside("make"), functionOf(make)),
    ]);
    const make: MadeBody = bodyOf("function", file, (body) =>
      steps(() => functionOf(bodyOf("function", body, empty)), body),
    );
    return innerBodies(make).map(({ key }) => key.replace("a.ts#make>", ""));
  }

  it.each<[string, (fn: FunctionValue, make: MadeBody) => Step]>([
    ["get", (fn) => write(outside("get"), fn)],
    [
      "exports.get",
      (fn) => write(member(outside("exports"), "get") as Read, fn),
    ],
    ["return", (fn, make) => returns(make, fn)],
    ["rows.map", (fn) => run(call(member(outside("rows"), "map"), fn))],
    [
      "ids.rows.map",
      (fn) => write(outside("ids"), call(member(outside("rows"), "map"), fn)),
    ],
    [
      'app.get("/a").wrap',
      (fn) =>
        run(
          call(
            member(outside("app"), "get"),
            text("/a"),
            call(outside("wrap"), fn),
          ),
        ),
    ],
    [
      'route("/a").get',
      (fn) =>
        run(
          call(
            member(call(member(outside("app"), "route"), text("/a")), "get"),
            fn,
          ),
        ),
    ],
    [
      "routes.list.handler",
      (fn) =>
        write(outside("routes"), {
          ...AT,
          kind: "record",
          fields: [
            {
              ...AT,
              kind: "field",
              key: "list",
              value: {
                ...AT,
                kind: "record",
                fields: [{ ...AT, kind: "field", key: "handler", value: fn }],
              },
            },
          ],
        }),
    ],
    ["function", (fn) => run(call(fn))],
  ])("is %s", (name, step) => {
    expect(keysIn((fn, make) => [step(fn(), make)])).toEqual([name]);
  });

  it("gets a count when another one in the body has it", () => {
    const each = (fn: FunctionValue) =>
      run(call(member(outside("rows"), "each"), fn));
    expect(keysIn((fn) => [each(fn()), each(fn()), run(call(fn()))])).toEqual([
      "rows.each",
      "rows.each~1",
      "function",
    ]);
  });
});

describe("a made body", () => {
  it("gives a dropped body the same keys again", () => {
    let times = 0;
    const file = bodyOf("file", "a.ts", (body) => {
      times += 1;
      const first = body.temporary();
      const second = body.temporary();
      return [write(read(first), text("a")), write(read(second), text("b"))];
    });
    const before = writtenDown(file);
    file.drop();

    expect(writtenDown(file)).toEqual(before);
    expect([...before.values()][0]).toContain('"a.ts#/~1"');
    expect(times).toBe(2);
  });

  it("gives an inner body the same variable after the outer one was dropped", () => {
    let limit: Variable | null = null;
    const file: MadeBody = bodyOf("file", "a.py", (body) => {
      limit = body.temporary();
      return [
        write(read(limit), text("10")),
        write(outside("load"), functionOf(load)),
      ];
    });
    const load = bodyOf("function", file, () =>
      limit === null ? [] : [run(read(limit))],
    );
    const writtenAndRead = () =>
      [file, load].map(({ steps: [first] }) => {
        const { to, value } = first as { to?: Read; value: Expression };
        return (to ?? (value as Read)).variable;
      });
    const [before] = writtenAndRead();
    file.drop();

    const [written, readInside] = writtenAndRead();
    expect(written).toBe(before);
    expect(readInside).toBe(before);
  });

  it("makes the body around it first when somebody asks for its key", () => {
    const file: MadeBody = bodyOf("file", "a.ts", () => [
      write(outside("load"), functionOf(load)),
    ]);
    const load = bodyOf("function", file, () => []);

    expect(load.key).toBe("a.ts#load");
  });

  it("says so when the body around it leaves it out", () => {
    const file = bodyOf("file", "a.ts", () => []);

    expect(() => bodyOf("function", file, () => [], 12).key).toThrow(
      "The function at 12 isn't a value in the body around it, a.ts#",
    );
  });

  it("counts the variables with one name", () => {
    const file = bodyOf("file", "a.ts", () => []);

    expect(
      ["url", "url", "id", "url~1", "", "@@count", "empty?"].map((name) =>
        keyOfVariable(file.declare(name)),
      ),
    ).toEqual([
      "a.ts#/url",
      "a.ts#/url~1",
      "a.ts#/id",
      'a.ts#/"url~1"',
      'a.ts#/""',
      "a.ts#/@@count",
      "a.ts#/empty?",
    ]);
  });

  it("has no key for a variable that the file can't place", () => {
    const variable = { ...outside("url").variable, declaredBy: "unknown" };

    expect(keyOfVariable(variable as Variable)).toBeNull();
  });

  it("gives a function written behind a pointer no name", () => {
    const file: MadeBody = bodyOf("file", "a.go", () => [
      write(
        { ...AT, kind: "behind", reference: outside("load") },
        functionOf(load),
      ),
    ]);
    const load = bodyOf("function", file, () => []);

    expect(load.key).toBe("a.go#function");
    expect(load.receiver).toBeNull();
  });

  it("says so when one expression is in two places", () => {
    const twice = { ...text("a"), start: 3, end: 6 };
    const file = bodyOf("file", "a.ts", () => [run(twice), run(twice)]);

    expect(() => file.steps).toThrow(
      "Something from 3 to 6 is in two places of a body",
    );
  });

  it("says so when one function is a value twice, or in another body than the one it's written in", () => {
    const twice: MadeBody = bodyOf("file", "a.ts", () => [
      write(outside("load"), functionOf(load)),
      write(outside("send"), functionOf(load)),
    ]);
    const load = bodyOf("function", twice, () => []);
    const elsewhere = bodyOf("file", "b.ts", () => [run(functionOf(load))]);

    expect(() => twice.steps).toThrow(
      "The function at 0 can't be a.ts#send: it's a.ts#load in a.ts#",
    );
    expect(() => elsewhere.steps).toThrow("can't be b.ts#function");
  });
});

/** Texts that look like a part of a key, beside words. */
const NAMES = [
  ...["a", "b", "a>b", "a.b", "a~1", "a~1>b", 'a"', 'a">b', '"a"', "a/b"],
  ...["", ">", ".", "~1", 'a("b")', "a:1", "#", "a#b", "a\nb"],
];

describe("two functions in one file", () => {
  /** A function on `rows` for each name, with one for each name in it. */
  const everyName = (): MadeBody =>
    bodyOf("file", "a.ts", (file) =>
      NAMES.flatMap((name) => {
        const inner = () =>
          bodyOf("function", file, (body) =>
            NAMES.map((one) =>
              write(
                outside(one),
                functionOf(bodyOf("function", body, () => [])),
              ),
            ),
          );
        const index = { ...AT, kind: "element", index: text(name) } as const;
        return [
          write({ ...index, object: outside("rows") }, functionOf(inner())),
          write(outside(name), functionOf(inner())),
          run(call(outside(name), text(name), functionOf(inner()))),
        ];
      }),
    );

  it("have different keys, whatever texts they're written under", () => {
    const keys = innerBodies(everyName()).flatMap((body) => [
      body.key,
      ...innerBodies(body).map(({ key }) => key),
    ]);

    expect(keys).toHaveLength(NAMES.length * 3 * (NAMES.length + 1));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("have different keys when one has the other's path as its name", () => {
    const file = bodyOf("file", "a.ts", (body) => {
      const rows = (index: string, inner: MadeBody) =>
        write(
          {
            ...AT,
            kind: "element",
            object: outside("rows"),
            index: text(index),
          },
          functionOf(inner),
        );
      return [
        rows(
          "a>b",
          bodyOf("function", body, () => []),
        ),
        rows(
          "a",
          bodyOf("function", body, (a) => [
            write(outside("b"), functionOf(bodyOf("function", a, () => []))),
          ]),
        ),
      ];
    });

    expect([...writtenDown(file).keys()]).toEqual([
      "a.ts#",
      'a.ts#rows."a>b"',
      "a.ts#rows.a",
      "a.ts#rows.a>b",
    ]);
  });
});

describe("a body with every kind of step, expression and test", () => {
  const T = { ...AT, kind: "isTrue" } as const;
  const isTrue = (of: string): Test => ({ ...T, of: text(of) });
  const step = (value: string): Step => run(text(value));

  function everything(body: MadeBody): Contents {
    const one = body.declare("one");
    const block = { ...WRITTEN, kind: "block", steps: [] as Step[] } as const;
    const inner = bodyOf("class", body, () => []);
    const add = bodyOf("function", body, (own) => ({
      receiver: own.declare("self"),
      returnType: text("d"),
      parameters: [
        {
          variable: own.declare("a"),
          takes: "positionOrName",
          position: 0,
          type: text("c"),
          decorators: [],
        },
        {
          variable: own.declare("others"),
          takes: "otherNames",
          position: null,
          type: null,
          decorators: [],
        },
      ],
      steps: [],
    }));
    block.steps.push({ ...WRITTEN, kind: "leave", block });
    const tests: Test[] = [
      { ...AT, kind: "isNothing", of: text("a") },
      { ...AT, kind: "isLeftOut", of: one },
      { ...AT, kind: "isEmpty", of: text("a") },
      { ...AT, kind: "isEqual", of: text("a"), to: text("b") },
      { ...AT, kind: "compare", operator: "<", of: text("a"), to: text("b") },
      { ...AT, kind: "isOneOf", of: text("a"), values: [text("b"), text("c")] },
      { ...AT, kind: "isIn", of: text("a"), collection: text("b") },
      { ...AT, kind: "isA", of: text("a"), classes: [text("b")] },
      { ...AT, kind: "isVariant", of: text("a"), variant: text("b") },
      { ...AT, kind: "fits", of: text("a"), pattern: text("b") },
      { ...AT, kind: "hasKey", of: text("a"), key: text("b") },
      { ...AT, kind: "not", test: isTrue("a") },
      { ...AT, kind: "some", tests: [isTrue("a"), isTrue("b")] },
      { ...AT, kind: "either" },
    ];
    const values: Expression[] = [
      { ...AT, kind: "template", is: "text", parts: ["a", text("b")] },
      { ...AT, kind: "element", object: text("a"), index: text("b") },
      { ...AT, kind: "super", after: text("a") },
      { ...AT, kind: "behind", reference: text("a") },
      {
        ...AT,
        kind: "reference",
        to: { ...AT, kind: "nextPlace", of: text("a") },
      },
      { ...AT, kind: "part", of: text("a"), at: 0 },
      { ...AT, kind: "item", isKey: false },
      {
        ...AT,
        kind: "list",
        is: "set",
        items: [text("a"), { ...AT, kind: "spread", value: text("b") }],
      },
      {
        ...AT,
        kind: "record",
        fields: [
          { ...AT, kind: "field", key: text("a"), value: text("b") },
          { ...AT, kind: "spread", value: text("c") },
        ],
      },
      {
        ...AT,
        kind: "rest",
        of: text("a"),
        without: { keys: ["b", text("c")] },
      },
      {
        ...AT,
        kind: "rest",
        of: text("a"),
        without: { atTheStart: 1, atTheEnd: 0 },
      },
      call(member(read(one), "a"), text("b")),
      {
        ...AT,
        kind: "operator",
        operator: "+",
        operands: [text("a"), text("b")],
      },
      { ...AT, kind: "test", test: { ...AT, kind: "every", tests } },
      { ...AT, kind: "wait", for: text("a") },
      functionOf(add),
      {
        ...AT,
        kind: "class",
        bases: [text("a")],
        opens: { value: text("b"), ownClass: false },
        body: inner,
        reads: [],
        writes: [],
      },
      { ...AT, kind: "import", from: "a", name: null },
      { ...AT, kind: "caught", stops: false },
      { ...AT, kind: "unknown", parts: [text("a")] },
    ];
    const arm = {
      ...AT,
      before: [step("a")],
      takes: [step("b")],
      steps: [step("c")],
      falls: false,
    };
    return {
      receiver: null,
      returnType: text("a"),
      parameters: [
        {
          variable: one,
          takes: "position",
          position: 0,
          type: text("a"),
          decorators: [text("b")],
        },
      ],
      steps: [
        { ...WRITTEN, kind: "declare", variable: one, type: text("a") },
        write(
          { ...AT, kind: "element", object: text("a"), index: text("b") },
          text("c"),
        ),
        {
          ...WRITTEN,
          kind: "unset",
          what: { ...AT, kind: "behind", reference: text("a") },
        },
        ...values.map(run),
        {
          ...WRITTEN,
          kind: "if",
          test: isTrue("a"),
          steps: [step("b")],
          otherwise: [step("c")],
        },
        {
          ...WRITTEN,
          kind: "switch",
          arms: [
            { ...arm, test: isTrue("a"), guard: isTrue("b") },
            {
              ...arm,
              before: [step("a")],
              takes: [step("b")],
              steps: [step("c")],
              test: null,
              guard: null,
            },
          ],
        },
        {
          ...WRITTEN,
          kind: "loop",
          over: text("a"),
          test: isTrue("b"),
          testsLast: false,
          steps: [step("c")],
          next: [step("d")],
        },
        {
          ...WRITTEN,
          kind: "loop",
          over: null,
          test: isTrue("a"),
          testsLast: true,
          steps: [],
          next: [],
        },
        block,
        {
          ...WRITTEN,
          kind: "try",
          steps: [step("a")],
          handlers: [
            { ...AT, takes: { kind: "every" }, steps: [step("b")] },
            {
              ...AT,
              takes: { kind: "classes", classes: [text("c")] },
              steps: [],
            },
            {
              ...AT,
              takes: { kind: "decidedBy", object: text("d") },
              steps: [],
            },
          ],
          otherwise: [step("e")],
          cleanup: [step("f")],
        },
        {
          ...WRITTEN,
          kind: "giveOut",
          value: text("a"),
          each: false,
          into: one,
        },
        { ...WRITTEN, kind: "unknown", steps: [step("a")] },
        { ...WRITTEN, kind: "throw", value: text("a"), cause: text("b") },
        returns(body, text("a")),
      ],
    };
  }

  it("has a different number for each part, and none is left out", () => {
    const file = bodyOf("file", "a.ts", everything);
    const { parameters, returnType, steps } = file;
    const numbers = numberedIn([parameters, returnType, steps])
      .map((node) => (node as Literal).number)
      .sort((a, b) => a - b);

    expect(numbers).toEqual(numbers.map((_, at) => at));
    expect(file.places.at(`${file.key}:${numbers.length - 1}`)).not.toBeNull();
    expect(file.places.at(`${file.key}:${numbers.length}`)).toBeNull();
  });

  it("is visited whole", () => {
    const { steps } = bodyOf("file", "a.ts", everything);
    const visited: object[] = [];
    const visitor: Visitor = {
      step: (one) => {
        visited.push(one);
        visitStep(one, visitor);
      },
      expression: (one) => {
        visited.push(one);
        visitExpression(one, visitor);
      },
      target: (one) => {
        visited.push(one);
        visitTarget(one, visitor);
      },
      test: (one) => {
        visited.push(one);
        visitTest(one, visitor);
      },
      fragment: (one) => {
        visited.push(one);
      },
    };
    steps.forEach(visitor.step);

    const numbered = numberedIn(steps);
    expect(visited).toHaveLength(numbered.length);
    expect(new Set(visited)).toEqual(new Set(numbered));
  });

  it("is printed whole", () => {
    const listing = listingOf(bodyOf("file", "a.ts", everything));

    expect(`\n${listing}\n`).toBe(EVERYTHING_LISTED);
  });
});

const EVERYTHING_LISTED = `
  declare one: "a"
  write "a"["b"] = "c"
  unset *"a"
  run \`a{"b"}\`
  run "a"["b"]
  run super after "a"
  run *"a"
  run &next place of "a"
  run "a" part 0
  run item
  run set ["a", ..."b"]
  run {["a"]: "b", ..."c"}
  run "a" without b, ["c"]
  run "a" without 1 and 0
  run one.a("b")
  run ("a" + "b")
  run (("a" is nothing and one is left out and "a" is empty and "a" equals "b" and "a" < "b" and "a" is one of "b", "c" and "a" is in "b" and "a" is a "b" and "a" is variant "b" and "a" fits "b" and "a" has key "b" and not "a" is true and ("a" is true or "b" is true) and either))
  run wait "a"
  run function
    function (a: "c" by positionOrName 0, others by otherNames) -> "d"
  run class("a")
    class
  run import a
  run caught
  run unknown("a")
  if "a" is true
    run "b"
  otherwise
    run "c"
  switch
    run "a"
    when "a" is true
      run "b"
      and "b" is true
      run "c"
    run "a"
    whatever is left
      run "b"
      run "c"
  loop over "a" while "b" is true
    run "c"
  after each round
    run "d"
  loop while "a" is true, asked last
  block A
    leave A
  try
    run "a"
  handler for every error
    run "b"
  handler for "c"
  handler for what "d" decides
  otherwise
    run "e"
  cleanup
    run "f"
  give out "a", into one
  unknown
    run "a"
  throw "a" because of "b"
  return "a"
`;
