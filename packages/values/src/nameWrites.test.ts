/**
 * The engine with a lowering that says which writes may be behind each
 * read of a name. A test lists them itself, the way an adapter would.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { Evaluator } from "./engine.js";
import {
  afterWrite,
  missingIn,
  type NameWrites,
  NOT_WRITTEN,
  writesWhereMet,
} from "./nameWrites.js";
import {
  array,
  assign,
  attempt,
  block,
  branch,
  call,
  declare,
  expr,
  fn,
  handler,
  lit,
  loop,
  member,
  module,
  name,
  op,
  opaque,
  record,
  ret,
  type TestNode,
  testLowering,
} from "./testLowering.js";
import { force, literalsOf, text, type Value } from "./value.js";

/** What the rules say a name was written as, in every test where a read asks them. */
const FROM_THE_RULES = lit("/rules");

/** A read of `path` with these writes behind it. */
function readAfter(
  writes: readonly TestNode[],
  parameter: TestNode | null = null,
): TestNode {
  const read = name("path", FROM_THE_RULES);
  read.behind = { writes, parameter };
  return read;
}

/** What `target` can be, as text. */
function textsOf(target: TestNode): readonly string[] | null {
  return literalsOf(force(new Evaluator(testLowering).evaluate(target)), 8);
}

/** `path`, as a variable of an inner block has it. */
function inner(text: string, writtenTo?: TestNode): TestNode {
  const read = name(text, writtenTo);
  read.shape = { kind: "name", text, variable: `${text}@1` };
  return read;
}

describe("a read with several writes that may be behind it", () => {
  let first: TestNode;
  let second: TestNode;

  beforeEach(() => {
    first = name("path");
    second = name("path");
  });

  it("has what the last one gave when the run went through it", () => {
    const read = readAfter([second]);
    module([assign(first, lit("/a")), assign(second, lit("/b")), expr(read)]);
    expect(textsOf(read)).toEqual(["/b"]);
  });

  it("has both when either arm of a test may have run", () => {
    const read = readAfter([first, second]);
    module([
      branch(
        name("flag"),
        [assign(first, lit("/a"))],
        [assign(second, lit("/b"))],
      ),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/a", "/b"]);
  });

  it("leaves out a write in an arm that never runs", () => {
    const read = readAfter([first, second]);
    module([
      assign(first, lit("/a")),
      branch(lit(false), [assign(second, name("given"))], []),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/a"]);
  });

  it("asks the rules when the run doesn't go through one of them", () => {
    const read = readAfter([first, second]);
    module([assign(first, lit("/a")), expr(read)]);
    expect(textsOf(read)).toEqual(["/rules"]);
  });

  it("asks the rules when the run came down a path that never gets to the read", () => {
    const read = readAfter([first]);
    module([
      assign(first, lit("/a")),
      branch(name("flag"), [assign(second, lit("/b"))], []),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/rules"]);
  });

  it("asks the rules when one of them isn't a statement", () => {
    const read = readAfter([first]);
    module([expr(op("+", first, lit("/a"))), expr(read)]);
    expect(textsOf(read)).toEqual(["/rules"]);
  });

  it("has what the function around it wrote before it was made", () => {
    const read = readAfter([first]);
    const later = fn([], [ret(fn([], [ret(read)]))]);
    module([assign(first, lit("/a")), expr(later)]);
    expect(textsOf(read)).toEqual(["/a"]);
  });

  it("asks the rules in a function made before the write", () => {
    const read = readAfter([first]);
    module([declare({ later: fn([], [ret(read)]) }), assign(first, lit("/a"))]);
    expect(textsOf(read)).toEqual(["/rules"]);
  });

  it("has what the steps or the handler of a try gave when a step may fail", () => {
    const read = readAfter([first, second]);
    const steps = [expr(call(null, "load")), assign(first, lit("/a"))];
    module([
      attempt(steps, [], {
        handlers: [handler([assign(second, lit("/b"))])],
      }),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/a", "/b"]);
  });

  it("leaves out what a handler writes when no step can fail", () => {
    const read = readAfter([first, second]);
    module([
      attempt([assign(first, lit("/a"))], [], {
        handlers: [handler([assign(second, name("given"))])],
      }),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/a"]);
  });

  it("has what the steps gave after a handler that gives the name nothing", () => {
    const read = readAfter([first]);
    const steps = [expr(call(null, "load")), assign(first, lit("/a"))];
    module([
      attempt(steps, [], {
        handlers: [handler([expr(call(null, "warn"))])],
      }),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/a"]);
  });

  it("doesn't know what's in a list that the rules gave", () => {
    const parts = name("parts", array(lit("a")));
    parts.behind = { writes: [second], parameter: null };
    const read = call(parts, "join", [lit("/")]);
    module([assign(name("parts"), array(lit("a"))), expr(read)]);
    expect(textsOf(read)).toBeNull();
  });

  it("doesn't ask the rules about a field of an object it may have missed a write to", () => {
    const missed = readAfter([first, second]);
    missed.writtenTo = opaque();
    const url = member(missed, "url");
    url.writtenTo = lit("/a");
    module([assign(first, record({ url: lit("/b") })), expr(url)]);
    expect(textsOf(url)).toBeNull();
  });

  it("doesn't ask the rules about a field of a secret it may have missed a write to", () => {
    const token = name("token", lit("Example-Value-1"));
    token.behind = { writes: [second], parameter: null };
    const url = member(token, "url");
    url.writtenTo = lit("/a");
    module([assign(name("token"), lit("Example-Value-2")), expr(url)]);
    expect(textsOf(url)).toBeNull();
  });

  it("doesn't know what's in one that a function around it has under the name", () => {
    const parts = name("parts", array(lit("a")));
    parts.behind = { writes: [name("parts")], parameter: null };
    const read = call(parts, "join", [lit("/")]);
    module([
      assign(name("parts"), lit("")),
      declare({ go: fn([], [ret(read)]) }),
    ]);
    expect(textsOf(read)).toBeNull();
  });

  it("keeps a list it made, with what was added since", () => {
    const written = name("parts");
    const parts = name("parts", FROM_THE_RULES);
    parts.behind = { writes: [written], parameter: null };
    const read = call(parts, "join", [lit("/")]);
    module([
      assign(name("parts"), array(lit("a"))),
      assign(written, array(lit("b"))),
      expr(call(name("parts"), "push", [lit("c")])),
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["b/c"]);
  });

  it("keeps a text that changed in place", () => {
    const read = readAfter([second]);
    const appended = assign(
      name("path"),
      op("+", readAfter([second]), lit("/c")),
    );
    appended.shape = { ...assignmentIn(appended), inPlace: true };
    module([
      assign(first, lit("/a")),
      assign(second, lit("/b")),
      appended,
      expr(read),
    ]);
    expect(textsOf(read)).toEqual(["/b/c"]);
  });
});

describe("a read that may have what a caller passed", () => {
  const passed = (): TestNode => name("path", lit("/passed"));

  it("asks about the parameter before any write", () => {
    const parameter = passed();
    const read = readAfter([], parameter);
    module([expr(fn(["path"], [expr(read)]))]);
    expect(textsOf(read)).toEqual(["/passed"]);
  });

  it("asks about the parameter when the only write never runs", () => {
    const written = name("path");
    const parameter = passed();
    const read = readAfter([written], parameter);
    module([
      expr(
        fn(
          ["path"],
          [branch(lit(false), [assign(written, lit("/b"))], []), expr(read)],
        ),
      ),
    ]);
    expect(textsOf(read)).toEqual(["/passed"]);
  });

  /** What `send("/orders")` returns, for a `send` that takes `path`. */
  function sentBy(
    parameter: TestNode,
    body: TestNode[] | TestNode,
  ): readonly string[] | null {
    const send = fn(
      [{ name: "path", default: null, position: 0, at: parameter }],
      body,
    );
    const target = call(null, "send", [lit("/orders")], { calls: send });
    module([expr(send), expr(target)]);
    return textsOf(target);
  }

  it("has what a call passes when the call runs the function", () => {
    const parameter = passed();
    expect(sentBy(parameter, readAfter([], parameter))).toEqual(["/orders"]);
  });

  it("has what a call passes or the write gave after a test that may go either way", () => {
    const written = name("path");
    const parameter = passed();
    const either = branch(name("flag"), [assign(written, lit("/b"))], []);
    const read = readAfter([written], parameter);
    expect(sentBy(parameter, [either, ret(read)])).toEqual(["/b", "/orders"]);
  });

  it("asks the rules when the parameter is another function's", () => {
    expect(sentBy(passed(), readAfter([], passed()))).toEqual(["/rules"]);
  });

  it("asks the rules when no call passes anything and only one arm writes it", () => {
    const written = name("path");
    const parameter = passed();
    const read = readAfter([written], parameter);
    const either = branch(name("flag"), [assign(written, lit("/b"))], []);
    module([
      expr(
        fn(
          [{ name: "path", default: null, position: 0, at: parameter }],
          [either, expr(read)],
        ),
      ),
    ]);
    expect(textsOf(read)).toEqual(["/rules"]);
  });
});

describe("a name of another function", () => {
  it("has the value of the function it belongs to", () => {
    const read = name("path");
    const middle = fn(
      [],
      [assign(name("path"), lit("/b")), expr(fn([], [expr(read)]))],
    );
    const root = module([assign(name("path"), lit("/a")), expr(middle)]);
    read.owner = root;
    expect(textsOf(read)).toEqual(["/a"]);
  });

  it("isn't looked for outside the function that declares it", () => {
    const read = name("path");
    const go = fn([], [expr(read)]);
    module([assign(name("path"), lit("/a")), expr(go)]);
    read.owner = go;
    expect(textsOf(read)).toBeNull();
  });
});

describe("a variable of an inner block", () => {
  it("leaves the outer one with the same text alone", () => {
    const outside = name("path");
    const inside = inner("path");
    module([
      assign(name("path"), lit("/a")),
      block([assign(inner("path"), lit("/b")), expr(inside)]),
      expr(outside),
    ]);
    expect(textsOf(inside)).toEqual(["/b"]);
    expect(textsOf(outside)).toEqual(["/a"]);
  });

  it("isn't taken for the outer one when the run has no value for it", () => {
    const read = inner("path");
    module([assign(name("path"), lit("/a")), block([expr(read)])]);
    expect(textsOf(read)).toBeNull();
  });

  it("may be changed by a callback that uses it", () => {
    const read = call(inner("parts"), "join", [lit("/")]);
    const callback = fn([], [expr(call(inner("parts"), "push", [lit("b")]))], {
      freeNames: ["parts"],
    });
    module([
      block([
        assign(inner("parts"), array(lit("a"))),
        expr(call(null, "each", [callback])),
        expr(read),
      ]),
    ]);
    expect(textsOf(read)).toBeNull();
  });
});

describe("a read in a function that the run is calling", () => {
  let first: TestNode;
  let second: TestNode;
  let asked: TestNode;
  let pathOf: TestNode;
  let given: ReadonlyMap<TestNode, Value>;

  beforeEach(() => {
    first = name("path");
    second = name("path");
    const file = name("file");
    pathOf = fn(
      ["one"],
      [ret(op("+", readAfter([first, second]), name("one")))],
    );
    asked = call(null, "pathOf", [file], { calls: pathOf });
    given = new Map([[file, text("/x")]]);
  });

  const texts = (): readonly string[] | null =>
    literalsOf(
      force(new Evaluator(testLowering).evaluate(asked, { given })),
      8,
    );

  it("has what the name was before a write below the call", () => {
    module([
      assign(first, lit("/a")),
      expr(pathOf),
      loop([expr(asked)]),
      assign(second, lit("/b")),
    ]);
    expect(texts()).toEqual(["/a/x"]);
  });

  it("has it too when both are inside a block", () => {
    module([
      assign(first, lit("/a")),
      expr(pathOf),
      block([expr(asked), block([assign(second, lit("/b"))])]),
    ]);
    expect(texts()).toEqual(["/a/x"]);
  });

  it("doesn't know the name when a loop around the call sets it, since a loop only runs once here", () => {
    const direct = readAfter([first, second]);
    module([
      assign(first, lit("/a")),
      expr(pathOf),
      loop([expr(asked), expr(direct), assign(second, lit("/b"))]),
    ]);
    expect(textsOf(direct)).toBeNull();
    expect(texts()).toBeNull();
  });

  it("asks the rules when nothing says how the loop does the write", () => {
    module([
      assign(first, lit("/a")),
      expr(pathOf),
      loop([expr(asked), expr(op("+", second, lit("/b")))]),
    ]);
    expect(texts()).toEqual(["/rules/x"]);
  });

  it("asks the rules when a function does the write, since that can run at any time", () => {
    module([
      assign(first, lit("/a")),
      expr(pathOf),
      expr(asked),
      expr(fn([], [assign(second, lit("/b"))])),
    ]);
    expect(texts()).toEqual(["/rules/x"]);
  });
});

describe("the writes of a name", () => {
  const start = afterWrite(NOT_WRITTEN, "a");
  const left = afterWrite(start, "b");
  const right = afterWrite(start, "c");
  const ranIn = ({ ran }: NameWrites): string[] => {
    const all = ["a", "b", "c", "d"];
    const missing = missingIn(ran, new Map(all.map((one) => [one, [one]])));
    return all.filter((one) => !missing.has(one));
  };

  it("are the last one, with every one before it as gone through", () => {
    expect(left.last).toEqual(["b"]);
    expect(ranIn(left)).toEqual(["a", "b"]);
    expect(ranIn(right)).toEqual(["a", "c"]);
  });

  it("are those of both paths where two meet", () => {
    const met = writesWhereMet(left, right);
    expect(met.last).toEqual(["b", "c"]);
    expect(ranIn(met)).toEqual(["a", "b", "c"]);
    expect(writesWhereMet(start, left).ran).toBe(left.ran);
    expect(writesWhereMet(left, start).ran).toBe(left.ran);
  });

  it("point at the ones before them, so a long row of writes copies nothing", () => {
    expect(left.ran).toEqual({ own: ["b"], before: [start.ran] });
    expect(left.ran.before[0]).toBe(start.ran);
  });
});

function assignmentIn(statement: TestNode) {
  if (statement.shape.kind !== "assign") {
    throw new Error("expected an assignment");
  }
  return statement.shape;
}
