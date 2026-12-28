/**
 * The lowering here doesn't say which writes are behind a read of a name.
 * Go's is the only one left like that, so these tests can move over to
 * `writesBehind` once Go's lowering has it.
 */

import { describe, expect, it } from "vitest";

import { Evaluator } from "./engine.js";
import { ABSENT_FIELD, readField, UNREAD_FIELD } from "./fieldReading.js";
import { parameter, siteOfItsCalls } from "./language.js";
import { onCall, recordField } from "./settledRows.js";
import {
  array,
  assign,
  attempt,
  block,
  branch,
  call,
  computedRecord,
  cond,
  declare,
  element,
  expr,
  fieldsInOrder,
  floatLit,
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
  template,
  testLowering,
  throws,
} from "./testLowering.js";
import {
  constant,
  defaultTakenOver,
  deferred,
  force,
  hole,
  holePiece,
  literalOf,
  literalsOf,
  overUnread,
  type Piece,
  record as recordValue,
  sequence,
  string,
  takenOverUnread,
  text,
  textPiece,
  unbounded,
  type Value,
} from "./value.js";

import type { Handler, Lowering, Parameter, Row } from "./language.js";
import type { ReadCounter } from "./reads.js";

/** A name a destructured parameter binds out of the argument at `position`. */
function destructured(
  name: string,
  position: number,
  path: string[],
  fallback: TestNode | null = null,
): Parameter<TestNode> {
  return { name, default: fallback, position, path };
}

/** A plain parameter that states which argument fills it. */
function positioned(name: string, position: number): Parameter<TestNode> {
  return { name, default: null, position };
}

function evaluate(target: TestNode, bindings?: Record<string, Value>): Value {
  const evaluator = new Evaluator(testLowering);
  const options =
    bindings === undefined
      ? {}
      : { bindings: new Map(Object.entries(bindings)) };
  return force(evaluator.evaluate(target, options));
}

/** The `method` field of a record value, or the kind of value it is when it is not a record. */
function methodOf(value: Value): string | null {
  const forced = force(value);
  if (forced.kind !== "record") {
    return forced.kind;
  }
  return literalOf(force(forced.fields.get("method")?.value ?? hole("method")));
}

function piecesOf(value: Value): readonly Piece[] {
  const forced = force(value);
  if (forced.kind !== "string") {
    throw new Error(`expected a string, got ${forced.kind}`);
  }
  return forced.pieces;
}

/** Each text the `method` field of a record can have, or null where there is no such record. */
function methodsOf(value: Value): readonly string[] | null {
  const forced = force(value);
  const method =
    forced.kind === "record" ? forced.fields.get("method")?.value : undefined;
  return method === undefined
    ? null
    : piecesOf(method).flatMap((piece) =>
        piece.kind === "text" ? piece.options : [],
      );
}

describe("Evaluator", () => {
  describe("strings", () => {
    it("folds a template over literal bindings", () => {
      const target = template("/users/", name("id"), "/posts");
      module([declare({ id: lit("42") }), expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/users/42/posts");
    });

    it("writes a constant in a template with the lowering's text for it", () => {
      const target = template("/", name("missing"), "/", name("version"));
      module([
        declare({ missing: lit(null), version: floatLit(2) }),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/none/2.0");
    });

    it("writes a part of a template in its own way, or leaves a hole with the expression's name", () => {
      const padded = {
        expression: name("page"),
        written: () => text("05"),
      };
      const rounded = { expression: name("ratio"), written: () => null };
      const target = template("/", padded, "/", rounded);
      module([declare({ page: lit(5), ratio: floatLit(1.25) }), expr(target)]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/05/"] },
        { kind: "hole", name: "ratio", range: "one" },
      ]);
    });

    it("keeps a hole for a parameter, named after it", () => {
      const target = template("/users/", name("id"));
      module([fn(["id"], [ret(target)])]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/users/"] },
        { kind: "hole", name: "id", range: "one" },
      ]);
    });

    it("takes a parameter value from the call site when given one", () => {
      const target = template("/users/", name("id"));
      module([fn(["id"], [ret(target)])]);
      expect(
        literalOf(
          evaluate(target, {
            id: { kind: "string", pieces: [{ kind: "text", options: ["7"] }] },
          }),
        ),
      ).toBe("/users/7");
    });

    it("folds concatenation and compound assignment", () => {
      const target = name("path");
      module([
        declare({ path: lit("/api") }),
        assign(name("path"), lit("/v1"), "+"),
        assign(name("path"), op("+", name("path"), lit("/users"))),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/api/v1/users");
    });
  });

  describe("branches", () => {
    it("joins the two values a name can have after an if", () => {
      const target = name("prefix");
      module([
        declare({ prefix: lit("/a") }),
        branch(name("flag"), [assign(name("prefix"), lit("/b"))], []),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/a", "/b"] },
      ]);
    });

    it("takes only the arm a literal condition selects", () => {
      const target = name("prefix");
      module([
        declare({ prefix: lit("/a") }),
        branch(lit(true), [assign(name("prefix"), lit("/b"))], []),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("folds a conditional expression whose condition is settled", () => {
      const target = cond(
        op("===", name("mode"), lit("x")),
        lit("/x"),
        lit("/y"),
      );
      module([declare({ mode: lit("x") }), expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/x");
    });

    it("joins both sides of a conditional the source leaves open", () => {
      const target = cond(name("flag"), lit("/x"), lit("/y"));
      module([expr(target)]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/x", "/y"] },
      ]);
    });

    it("reads the state inside the arm containing the target", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        branch(name("flag"), [assign(name("p"), lit("/b")), expr(target)], []),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("ignores an arm that returns when joining", () => {
      const target = name("p");
      module([
        fn(
          [],
          [
            declare({ p: lit("/a") }),
            branch(
              name("flag"),
              [ret(lit(null))],
              [assign(name("p"), lit("/b"))],
            ),
            expr(target),
          ],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("leaves out the write an arm makes before it throws", () => {
      const target = name("base");
      module([
        declare({ base: lit("") }),
        branch(
          null,
          [assign(name("base"), lit("/a"))],
          [assign(name("base"), lit("/b"))],
          [throws()],
        ),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/a", "/b"] },
      ]);
    });

    it("takes an inlined call's value only from the paths that return", () => {
      const helper = fn(
        ["flag"],
        [branch(name("flag"), [ret(lit("/x"))], [throws()])],
      );
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/x");
    });

    it("keeps a record an inlined call returns from inside an arm", () => {
      const helper = fn(
        ["flag"],
        [
          branch(name("flag"), [ret(record({ method: lit("POST") }))], []),
          ret(record({ method: lit("GET") })),
        ],
      );
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      expect(methodsOf(evaluate(target))).toEqual(["GET", "POST"]);
    });

    it("reads a field of a record an inlined call returns", () => {
      const helper = fn([], [ret(record({ method: lit("POST") }))]);
      const direct = member(
        call(null, "helper", [], { calls: helper }),
        "method",
      );
      const throughName = member(name("made"), "method");
      module([
        helper,
        expr(direct),
        declare({ made: call(null, "helper", [], { calls: helper }) }),
        expr(throughName),
      ]);
      expect(literalOf(evaluate(direct))).toBe("POST");
      expect(literalOf(evaluate(throughName))).toBe("POST");
    });

    it("leaves out a returned record that refers to an object its arm changed", () => {
      const wrapped = () => record({ inner: name("shared") });
      const helper = fn(
        ["flag"],
        [
          declare({ shared: record({ method: lit("GET") }) }),
          branch(
            name("flag"),
            [
              assign(member(name("shared"), "method"), lit("POST")),
              ret(wrapped()),
            ],
            [],
          ),
          ret(wrapped()),
        ],
      );
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      expect(force(evaluate(target)).kind).toBe("hole");

      // What the outer call returns refers to the record that was left out.
      const outer = fn(
        ["flag"],
        [
          branch(
            name("flag"),
            [ret(record({ method: lit("POST"), body: target }))],
            [],
          ),
          ret(record({ method: lit("GET") })),
        ],
      );
      const around = call(null, "outer", [name("input")], { calls: outer });
      module([helper, outer, expr(around)]);
      expect(methodsOf(evaluate(around))).toEqual(["GET", "POST"]);
    });

    it("keeps a returned record that refers to the same object twice, in a list and beside it", () => {
      const helper = fn(
        ["flag"],
        [
          branch(
            name("flag"),
            [
              declare({ first: record({ id: lit("a") }) }),
              ret(
                record({
                  method: lit("POST"),
                  first: name("first"),
                  all: array(name("first")),
                }),
              ),
            ],
            [],
          ),
          ret(record({ method: lit("GET") })),
        ],
      );
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      expect(methodsOf(evaluate(target))).toEqual(["GET", "POST"]);
    });

    it("leaves what an arm that returned changed out of the statements after it", () => {
      const target = member(name("shared"), "method");
      module([
        fn(
          [],
          [
            declare({ shared: record({ method: lit("GET") }) }),
            branch(
              name("flag"),
              [
                assign(member(name("shared"), "method"), lit("POST")),
                ret(record({ method: lit("PUT") })),
              ],
              [],
            ),
            expr(target),
          ],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBe("GET");
    });

    it("gives a function that always throws no value", () => {
      const helper = fn([], [throws()]);
      const target = call(null, "helper", [], { calls: helper });
      module([helper, expr(target)]);
      expect(evaluate(target)).toEqual(hole("value"));
    });

    it("gives what an assignment assigns when that's the function's result", () => {
      const given = (operator: string | null, isResult: boolean) => {
        const helper = fn(
          [],
          [
            assign(name("code"), lit("a")),
            assign(name("code"), lit("b"), operator, isResult),
          ],
        );
        const target = call(null, "helper", [], { calls: helper });
        module([helper, expr(target)]);
        return evaluate(target);
      };
      expect(literalOf(given(null, true))).toBe("b");
      expect(literalOf(given("+", true))).toBe("ab");
      expect(given(null, false)).toEqual(constant(undefined));
    });
  });

  describe("a try whose cleanup may leave", () => {
    /** What a call to a function with these statements gives, as each text it may be. */
    const given = (...statements: TestNode[]): readonly string[] => {
      const helper = fn(["flag", "other"], statements);
      const target = call(null, "helper", [name("input"), name("input")], {
        calls: helper,
      });
      module([helper, expr(target)]);
      return literalsOf(evaluate(target), 9) ?? [];
    };

    it("gives what the cleanup returns, whatever the steps did", () => {
      expect(given(attempt([ret(lit("a"))], [ret(lit("b"))]))).toEqual(["b"]);
      expect(given(attempt([throws()], [ret(lit("b"))]))).toEqual(["b"]);
      expect(
        given(attempt([opaque()], [ret(lit("b"))]), ret(lit("c"))),
      ).toEqual(["b"]);
      expect(given(attempt([ret(lit("a"))], [throws()]))).toEqual([]);
    });

    it("keeps both when the cleanup returns on some paths", () => {
      const sometimes = () => branch(name("flag"), [ret(lit("b"))], []);
      expect(given(attempt([ret(lit("a"))], [sometimes()]))).toEqual([
        "a",
        "b",
      ]);
      expect(given(attempt([], [sometimes()]), ret(lit("c")))).toEqual([
        "b",
        "c",
      ]);
      expect(
        given(
          attempt([branch(name("other"), [ret(lit("a"))], [])], [sometimes()]),
          ret(lit("c")),
        ),
      ).toEqual(["a", "b", "c"]);
    });

    it("runs a try inside another from the inside out", () => {
      expect(
        given(
          attempt([attempt([ret(lit("a"))], [ret(lit("b"))])], [ret(lit("c"))]),
        ),
      ).toEqual(["c"]);
      expect(
        given(
          declare({ code: lit("a") }),
          attempt(
            [
              attempt(
                [ret(name("code"))],
                [
                  assign(name("code"), lit("b")),
                  branch(name("flag"), [ret(lit("c"))], []),
                ],
              ),
            ],
            [ret(name("code"))],
          ),
        ),
      ).toEqual(["b"]);
    });

    it("reads a name in the cleanup as each return and each throw left it", () => {
      const target = name("code");
      const helper = fn(
        ["flag", "other"],
        [
          declare({ code: lit("a") }),
          attempt(
            [
              branch(
                name("flag"),
                [assign(name("code"), lit("b")), ret(null)],
                [],
              ),
              branch(
                name("other"),
                [assign(name("code"), lit("c")), throws()],
                [],
              ),
              assign(name("code"), lit("d")),
            ],
            [expr(target), ret(name("code"))],
          ),
        ],
      );
      module([helper]);
      expect(literalsOf(evaluate(target), 9)).toEqual(["b", "c", "d"]);
    });

    it("gives what the steps return when there is no cleanup", () => {
      expect(given(attempt([ret(lit("a"))], []), ret(lit("b")))).toEqual(["a"]);
    });

    it("reads a name in the steps before the cleanup changes it", () => {
      const target = name("code");
      const helper = fn(
        [],
        [
          declare({ code: lit("a") }),
          attempt(
            [assign(name("code"), lit("b")), expr(target)],
            [assign(name("code"), lit("c"))],
          ),
        ],
      );
      module([helper]);
      expect(literalOf(evaluate(target))).toBe("b");
    });

    it("leaves what a return changed out of the statements after the try", () => {
      const target = name("code");
      module([
        fn(
          ["flag", "other"],
          [
            declare({ code: lit("a") }),
            attempt(
              [
                branch(
                  name("flag"),
                  [assign(name("code"), lit("b")), ret(null)],
                  [],
                ),
              ],
              [branch(name("other"), [ret(null)], [])],
            ),
            expr(target),
          ],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBe("a");
    });

    it("keeps a record the cleanup returns", () => {
      const helper = fn(
        [],
        [
          attempt(
            [ret(record({ method: lit("GET") }))],
            [ret(record({ method: lit("PUT") }))],
          ),
        ],
      );
      const target = member(
        call(null, "helper", [], { calls: helper }),
        "method",
      );
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("PUT");
    });

    it("reads a name in the cleanup as it was before each call that may fail", () => {
      expect(
        given(
          declare({ code: lit("a") }),
          attempt(
            [
              expr(call(null, "load", [])),
              assign(name("code"), lit("b")),
              expr(call(null, "save", [])),
              assign(name("code"), lit("c")),
            ],
            [ret(name("code"))],
          ),
        ),
      ).toEqual(["a", "b", "c"]);
    });
  });

  describe("a try with handlers", () => {
    const load = () => expr(call(null, "load", []));
    /** What a call to a function with these statements gives, as each text it may be. */
    const given = (...statements: TestNode[]): readonly string[] => {
      const helper = fn(["flag"], statements);
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      return literalsOf(evaluate(target), 9) ?? [];
    };
    const caught = (
      steps: TestNode[],
      handlers: Handler<TestNode>[],
      otherwise: TestNode[] = [],
      cleanup: TestNode[] = [],
    ) => attempt(steps, cleanup, { handlers, otherwise });

    it("keeps what a handler gives when something in the steps may fail", () => {
      const a = [load(), ret(lit("a"))];
      expect(given(caught(a, [handler([ret(lit("b"))])]))).toEqual(["a", "b"]);
      expect(given(caught(a, [handler([throws()])]), ret(lit("c")))).toEqual([
        "a",
      ]);
      expect(given(caught(a, [handler([])]), ret(lit("c")))).toEqual([
        "a",
        "c",
      ]);
    });

    it("leaves out a handler nothing in the steps can start", () => {
      expect(
        given(caught([ret(lit("a"))], [handler([ret(lit("b"))])])),
      ).toEqual(["a"]);
      expect(
        given(
          caught([ret(lit("a"))], [handler([ret(lit("b"))])]),
          ret(lit("c")),
        ),
      ).toEqual(["a"]);
    });

    it("counts a read of a member only when the steps have no call", () => {
      const read = () => expr(member(name("flag"), "id"));
      const inHandler = [handler([ret(name("code"))])];
      const start = declare({ code: lit("a") });
      expect(given(start, caught([read(), ret(lit("z"))], inHandler))).toEqual([
        "a",
        "z",
      ]);
      expect(
        given(
          start,
          caught(
            [read(), assign(name("code"), lit("b")), load(), ret(lit("z"))],
            inHandler,
          ),
        ),
      ).toEqual(["b", "z"]);
    });

    it("starts a handler from what the names were before each call and throw", () => {
      expect(
        given(
          declare({ code: lit("a") }),
          caught(
            [
              load(),
              assign(name("code"), lit("b")),
              branch(name("flag"), [throws()], []),
              assign(name("code"), lit("c")),
            ],
            [handler([assign(name("code"), name("code"))])],
          ),
          ret(name("code")),
        ),
      ).toEqual(["a", "b", "c"]);
    });

    it("runs only the handler that takes a class", () => {
      const handlers = [
        handler([ret(lit("b"))], "Missing"),
        handler([ret(lit("c"))], "Taken", "Busy"),
        handler([ret(lit("d"))]),
      ];
      expect(given(caught([throws("Missing")], handlers))).toEqual(["b"]);
      expect(given(caught([throws("Busy")], handlers))).toEqual(["c"]);
      expect(given(caught([throws("Other")], handlers))).toEqual(["d"]);
      expect(given(caught([throws()], handlers))).toEqual(["b", "c", "d"]);
    });

    it("goes on to the try around it when no handler surely takes the error", () => {
      const outer = (inner: TestNode) =>
        given(caught([inner], [handler([ret(lit("d"))])]), ret(lit("e")));
      const missing = handler([ret(lit("b"))], "Missing");
      expect(outer(caught([throws("Missing")], [missing]))).toEqual(["b"]);
      expect(outer(caught([throws("Other")], [missing]))).toEqual(["d"]);
      expect(outer(caught([load()], [missing]))).toEqual(["b", "d", "e"]);
      expect(outer(caught([throws()], [handler([throws()])]))).toEqual(["d"]);
    });

    it("runs `otherwise` after steps that got to their end, outside the handlers", () => {
      const inHandler = [handler([ret(lit("b"))])];
      expect(given(caught([], inHandler, [ret(lit("c"))]))).toEqual(["c"]);
      expect(given(caught([load()], inHandler, [ret(lit("c"))]))).toEqual([
        "b",
        "c",
      ]);
      expect(given(caught([], inHandler, [load(), ret(lit("c"))]))).toEqual([
        "c",
      ]);
      expect(
        given(caught([ret(lit("a"))], inHandler, [ret(lit("c"))])),
      ).toEqual(["a"]);
    });

    it("runs the cleanup after a handler, and passes on what no handler took", () => {
      const codeInCleanup = (handlers: Handler<TestNode>[]) =>
        given(
          declare({ code: lit("a") }),
          caught(
            [load(), assign(name("code"), lit("b"))],
            handlers,
            [],
            [ret(name("code"))],
          ),
        );
      const setsCode = handler([assign(name("code"), lit("c"))]);
      const setsCodeForOne = handler(
        [assign(name("code"), lit("c"))],
        "Missing",
      );
      expect(codeInCleanup([setsCode])).toEqual(["b", "c"]);
      expect(codeInCleanup([setsCodeForOne])).toEqual(["a", "b", "c"]);

      const inner = attempt([load()], [assign(name("code"), lit("b"))]);
      expect(
        given(
          declare({ code: lit("a") }),
          caught([inner, ret(lit("z"))], [handler([ret(name("code"))])]),
        ),
      ).toEqual(["b", "z"]);
    });

    it("keeps the value a name has on the paths that got to it", () => {
      expect(
        given(
          caught(
            [load(), declare({ code: lit("a") }), load()],
            [handler([load()])],
          ),
          ret(name("code")),
        ),
      ).toEqual(["a"]);
    });

    it("doesn't settle on the first value a loop leaves for the handler", () => {
      const target = name("code");
      module([
        declare({ code: lit("a") }),
        caught(
          [loop([load(), assign(name("code"), lit("b"))])],
          [handler([expr(target)])],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBeNull();
    });

    it("reads a name inside each part of the try", () => {
      const inStep = name("code");
      const inHandler = name("code");
      const inQuietHandler = name("code");
      const inOtherwise = name("code");
      const inCleanup = name("code");
      module([
        fn(
          [],
          [
            declare({ code: lit("a") }),
            caught(
              [load(), assign(name("code"), lit("b")), expr(inStep)],
              [handler([expr(inHandler), assign(name("code"), lit("c"))])],
              [expr(inOtherwise), assign(name("code"), lit("d"))],
              [expr(inCleanup)],
            ),
            caught(
              [assign(name("code"), lit("e"))],
              [handler([expr(inQuietHandler)])],
            ),
          ],
        ),
      ]);
      expect(literalOf(evaluate(inStep))).toBe("b");
      expect(literalOf(evaluate(inHandler))).toBe("a");
      expect(literalOf(evaluate(inOtherwise))).toBe("b");
      expect(literalsOf(evaluate(inCleanup), 9)).toEqual(["c", "d"]);
      expect(literalsOf(evaluate(inQuietHandler), 9)).toEqual(["c", "d"]);
    });

    it("doesn't mix the names of a called function into the handler", () => {
      const inner = fn([], [declare({ code: lit("x") }), load(), throws()]);
      const calling = call(null, "inner", [], { calls: inner });
      expect(
        given(
          declare({ code: lit("a") }),
          caught(
            [expr(calling), ret(lit("z"))],
            [handler([ret(name("code"))])],
          ),
        ),
      ).toEqual(["a", "z"]);
    });
  });

  describe("sequences", () => {
    it("sees a push through the heap and joins the parts", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("api")) }),
        expr(call(name("parts"), "push", [lit("users")])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("api/users");
    });

    it("marks an element only one branch pushed as optional", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("api")) }),
        branch(
          name("flag"),
          [expr(call(name("parts"), "push", [lit("v1")]))],
          [],
        ),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["api"] },
        { kind: "text", options: ["", "/v1"] },
      ]);
    });

    it("sees a push through an alias of the same array", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        declare({ p: name("parts") }),
        expr(call(name("p"), "push", [lit("b")])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/b");
    });

    it("copies an array a row reads the content of", () => {
      const target = call(name("copy"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        declare({ extra: array(lit("b")) }),
        declare({ copy: call(name("parts"), "concat", [name("extra")]) }),
        expr(call(name("extra"), "push", [lit("c")])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/b");
    });

    it("copies a spread array instead of aliasing it", () => {
      const target = call(name("copy"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        declare({ copy: array({ spread: name("parts") }, lit("b")) }),
        expr(call(name("parts"), "push", [lit("c")])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/b");
    });

    it("widens an array a loop pushes into", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        loop([expr(call(name("parts"), "push", [lit("b")]))]),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("reads an element by index and the length", () => {
      const first = element(name("parts"), lit(0));
      const length = member(name("parts"), "length");
      module([
        declare({ parts: array(lit("a"), lit("b")) }),
        expr(first),
        expr(length),
      ]);
      expect(literalOf(evaluate(first))).toBe("a");
      expect(force(evaluate(length))).toEqual({
        kind: "constant",
        options: [2],
      });
    });

    it("writes an element by index", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a"), lit("b")) }),
        assign(element(name("parts"), lit(1)), lit("c")),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/c");
    });
  });

  describe("records", () => {
    it("reads a field written after the literal", () => {
      const target = member(name("config"), "prefix");
      module([
        declare({ config: record({ prefix: lit("/a") }) }),
        assign(member(name("config"), "prefix"), lit("/b")),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("spreads a known record and keeps a later field", () => {
      const target = member(name("merged"), "prefix");
      module([
        declare({ base: record({ prefix: lit("/a"), other: lit("x") }) }),
        declare({ merged: record([{ spread: name("base") }]) }),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("gives undefined for a field a closed record lacks", () => {
      const target = member(name("config"), "missing");
      module([
        declare({ config: record({ prefix: lit("/a") }) }),
        expr(target),
      ]);
      expect(force(evaluate(target))).toEqual({
        kind: "constant",
        options: [undefined],
      });
    });

    it("gives a hole for a field of a record spread from something unknown", () => {
      const target = member(name("config"), "missing");
      module([
        declare({ config: record([{ spread: name("unknown") }]) }),
        expr(target),
      ]);
      expect(force(evaluate(target))).toEqual({
        kind: "hole",
        name: "missing",
      });
    });
  });

  describe("an object something unread may write over", () => {
    const REPLACEABLE_POST = {
      kind: "read",
      texts: ["POST"],
      orAbsent: false,
      mayBeReplaced: true,
    };

    it("keeps a field written before a spread it cannot read, as one the spread may replace", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder(["method", lit("POST")], {
            spread: call(null, "load"),
          }),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(REPLACEABLE_POST);
    });

    it("keeps a field outright when the spread's declared type rules it out", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder(["method", lit("POST")], {
            spread: { ...call(null, "load"), spreadFields: ["headers"] },
          }),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual({
        kind: "read",
        texts: ["POST"],
        orAbsent: false,
      });
    });

    it("reads a field that type rules out as left out, and one it allows as unread", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder(["url", lit("/orders")], {
            spread: { ...call(null, "load"), spreadFields: ["headers"] },
          }),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(ABSENT_FIELD);
      expect(readField(evaluate(target), "headers")).toEqual(UNREAD_FIELD);
    });

    it("keeps the fields that type allows a later spread to set", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder(
            { spread: { ...call(null, "load"), spreadFields: ["headers"] } },
            { spread: { ...call(null, "more"), spreadFields: ["method"] } },
          ),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(UNREAD_FIELD);
      expect(readField(evaluate(target), "body")).toEqual(ABSENT_FIELD);
    });

    it("keeps a field written after that spread", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder({ spread: call(null, "load") }, [
            "method",
            lit("POST"),
          ]),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual({
        kind: "read",
        texts: ["POST"],
        orAbsent: false,
      });
    });

    it("marks the fields before a spread of an open record", () => {
      const target = name("options");
      module([
        declare({ extra: record([{ spread: name("unknown") }]) }),
        declare({
          options: fieldsInOrder(["method", lit("POST")], {
            spread: name("extra"),
          }),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(REPLACEABLE_POST);
    });

    it("joins a field with a spread that has it on only some runs", () => {
      const target = name("options");
      module([
        declare({
          extra: cond(name("flag"), record({ method: lit("PUT") }), record({})),
        }),
        declare({
          options: fieldsInOrder(["method", lit("GET")], {
            spread: name("extra"),
          }),
        }),
        expr(target),
      ]);
      const joined = { kind: "read", texts: ["GET", "PUT"], orAbsent: false };
      expect(readField(evaluate(target), "method")).toEqual(joined);
      const sound = new Evaluator(testLowering, { sound: true });
      expect(readField(force(sound.evaluate(target)), "method")).toEqual(
        joined,
      );
    });

    it.each([
      {
        arms: "both set the method",
        other: record({ method: lit("PUT") }),
        method: { kind: "read", texts: ["POST", "PUT"], orAbsent: false },
      },
      {
        arms: "one leaves the method out",
        other: record({}),
        method: { kind: "read", texts: ["POST"], orAbsent: true },
      },
    ])(
      "joins either of two objects nothing else refers to field by field, when $arms",
      ({ other, method }) => {
        const target = name("options");
        module([
          declare({
            options: cond(name("flag"), record({ method: lit("POST") }), other),
          }),
          expr(target),
        ]);
        expect(readField(evaluate(target), "method")).toEqual(method);
      },
    );

    it("reads a field neither of two objects sets as left out", () => {
      const target = name("options");
      module([
        declare({
          options: cond(
            name("flag"),
            record({ cache: lit("no-store") }),
            record({}),
          ),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(ABSENT_FIELD);
      expect(readField(evaluate(target), "cache")).toEqual({
        kind: "read",
        texts: ["no-store"],
        orAbsent: true,
      });
    });

    it("leaves either of two objects unread in a plain run when a name still refers to one", () => {
      // A write through `shared` would change one arm and not the copy.
      const target = name("options");
      module([
        declare({ shared: record({ cache: lit("no-store") }) }),
        declare({ options: cond(name("flag"), name("shared"), record({})) }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(UNREAD_FIELD);
    });

    it("marks the fields before a key it cannot work out", () => {
      const target = name("options");
      module([
        declare({
          options: computedRecord([
            [lit("method"), lit("POST")],
            [call(null, "key"), lit("x")],
          ]),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(REPLACEABLE_POST);
    });

    it("marks the fields of an object written under a key it cannot work out", () => {
      const target = name("options");
      module([
        declare({ options: record({ method: lit("POST") }) }),
        assign(element(name("options"), call(null, "key")), lit("DELETE")),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(REPLACEABLE_POST);
    });

    it("keeps keys of two kinds apart when the lowering says what a key is", () => {
      const keepsApart: Lowering<TestNode> = {
        ...testLowering,
        keyKindOf: (_key, { kind }) => (kind === "constant" ? kind : "string"),
      };
      const read = (key: TestNode, ...writes: TestNode[]): Value => {
        const target = element(name("table"), key);
        module([
          declare({ table: computedRecord([[lit(1), lit("number")]]) }),
          ...writes,
          expr(target),
        ]);
        return force(new Evaluator(keepsApart).evaluate(target));
      };
      const write = assign(element(name("table"), lit("1")), lit("text"));
      expect(literalOf(read(lit(1)))).toBe("number");
      expect(read(lit("1"))).toEqual(constant(undefined));
      expect(read(lit(1), write).kind).toBe("hole");
    });

    it("leaves a hole for a missing key where reading one raises", () => {
      const target = element(name("table"), lit("two"));
      module([
        declare({ table: computedRecord([[lit("one"), lit("a")]]) }),
        expr(target),
      ]);
      const raising = { ...testLowering, raisesOnMissingKey: true };
      expect(evaluate(target)).toEqual(constant(undefined));
      expect(force(new Evaluator(raising).evaluate(target)).kind).toBe("hole");
    });

    it("takes a number and its text for one key when the lowering says nothing", () => {
      const target = element(name("table"), lit("1"));
      module([
        declare({ table: computedRecord([[lit(1), lit("number")]]) }),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("number");
    });

    it("writes the field a string key gives", () => {
      const target = name("options");
      module([
        declare({ options: record({ method: lit("GET") }) }),
        assign(element(name("options"), lit("method")), lit("DELETE")),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual({
        kind: "read",
        texts: ["DELETE"],
        orAbsent: false,
      });
    });

    it("keeps the mark on an object taken over an unread value, through the heap", () => {
      const target = name("options");
      const field = member(name("options"), "method");
      module([
        declare({ options: op("||", name("init"), record({})) }),
        expr(target),
        expr(field),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(UNREAD_FIELD);
      expect(force(evaluate(field)).kind).toBe("hole");
    });

    it("marks what a spread of that object writes over", () => {
      const target = name("options");
      module([
        declare({
          options: fieldsInOrder(["method", lit("POST")], {
            spread: op("||", name("init"), record({ cache: lit("no-store") })),
          }),
        }),
        expr(target),
      ]);
      expect(readField(evaluate(target), "method")).toEqual(REPLACEABLE_POST);
      expect(readField(evaluate(target), "cache")).toEqual(UNREAD_FIELD);
    });
  });

  describe("escape", () => {
    it("forgets an array handed to a call it cannot see into", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        expr(call(null, "mutate", [name("parts")])),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("forgets an array a callback handed to an unknown call closes over", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      const callback = fn([], [expr(call(name("parts"), "push", [lit("b")]))], {
        freeNames: ["parts"],
      });
      module([
        declare({ parts: array(lit("a")) }),
        expr(call(null, "later", [callback])),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("keeps an object handed to a call that leaves its arguments alone", () => {
      const target = member(name("options"), "method");
      module([
        declare({ options: record({ method: lit("POST") }) }),
        expr(
          call(null, "send", [lit("/a"), name("options")], {
            leavesArgumentsAlone: true,
          }),
        ),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("POST");
    });

    it.each([
      [true, { kind: "read", texts: ["POST"], orAbsent: false }],
      [false, UNREAD_FIELD],
    ])(
      "keeps it in a sound run too, when the call leaves it alone (%s)",
      (alone, method) => {
        const target = name("options");
        module([
          declare({ options: record({ method: lit("POST") }) }),
          expr(
            call(null, "send", [lit("/a"), name("options")], {
              leavesArgumentsAlone: alone,
            }),
          ),
          expr(target),
        ]);
        const sound = new Evaluator(testLowering, { sound: true });
        expect(readField(force(sound.evaluate(target)), "method")).toEqual(
          method,
        );
      },
    );

    it("forgets it after another call in between that may change it", () => {
      const target = member(name("options"), "method");
      module([
        declare({ options: record({ method: lit("POST") }) }),
        expr(
          call(null, "send", [lit("/a"), name("options")], {
            leavesArgumentsAlone: true,
          }),
        ),
        expr(call(null, "log", [name("options")])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBeNull();
    });

    it("forgets what a callback handed to such a call closes over", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      const callback = fn([], [expr(call(name("parts"), "push", [lit("b")]))], {
        freeNames: ["parts"],
      });
      module([
        declare({ parts: array(lit("a")) }),
        expr(call(null, "send", [callback], { leavesArgumentsAlone: true })),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("walks a callback's body once when the statement passing it runs again", () => {
      let walks = 0;
      const counting: Lowering<TestNode> = {
        ...testLowering,
        freeNamesOf: (f) => {
          walks += 1;
          return testLowering.freeNamesOf(f);
        },
      };
      const callback = fn([], [expr(call(name("parts"), "push", [lit("b")]))], {
        freeNames: ["parts"],
      });
      const helper = fn(
        [],
        [expr(call(null, "later", [callback])), ret(lit("/x"))],
      );
      const target = op(
        "+",
        call(null, "helper", [], { calls: helper }),
        call(null, "helper", [], { calls: helper }),
      );
      module([helper, expr(target)]);
      const evaluator = new Evaluator(counting);
      expect(literalOf(force(evaluator.evaluate(target)))).toBe("/x/x");
      expect(walks).toBe(1);
    });

    it("forgets a string written to a field of something it cannot see", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        assign(member(name("unknown"), "path"), name("p")),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });
  });

  describe("calls", () => {
    it("inlines a project function and joins its returns", () => {
      const helper = fn(
        ["flag"],
        [branch(name("flag"), [ret(lit("/x"))], []), ret(lit("/y"))],
      );
      const target = call(null, "helper", [name("input")], { calls: helper });
      module([helper, expr(target)]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/x", "/y"] },
      ]);
    });

    it("inlines a function that pushes into an array it was given", () => {
      const helper = fn(
        ["list"],
        [expr(call(name("list"), "push", [lit("b")]))],
      );
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        helper,
        declare({ parts: array(lit("a")) }),
        expr(call(null, "helper", [name("parts")], { calls: helper })),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/b");
    });

    it("inlines an expression-bodied function", () => {
      const helper = fn(["a", "b"], op("+", name("a"), name("b")));
      const target = call(null, "helper", [lit("/a"), lit("/b")], {
        calls: helper,
      });
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/a/b");
    });

    it("takes a parameter default when the call leaves it out", () => {
      const helper = fn(
        ["a", parameter("b", lit("/v1"), 1)],
        op("+", name("a"), name("b")),
      );
      const short = call(null, "helper", [lit("/api")], { calls: helper });
      const full = call(null, "helper", [lit("/api"), lit("/v2")], {
        calls: helper,
      });
      module([helper, expr(short), expr(full)]);
      expect(literalOf(evaluate(short))).toBe("/api/v1");
      expect(literalOf(evaluate(full))).toBe("/api/v2");
    });

    it("reads a default from a constant above and from an earlier parameter", () => {
      const helper = fn(
        ["a", parameter("b", name("SUFFIX"), 1), parameter("c", name("b"), 2)],
        op("+", name("a"), name("c")),
      );
      const target = call(null, "helper", [lit("/api")], { calls: helper });
      module([declare({ SUFFIX: lit("/x") }), helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/api/x");
    });

    it("binds a keyword argument by name ahead of position", () => {
      const helper = fn(
        ["a", parameter("b", lit("/v1"), 1), parameter("c", lit("/z"), 2)],
        op("+", op("+", name("a"), name("b")), name("c")),
      );
      const target = call(
        null,
        "helper",
        [lit("/api"), { named: "c", node: lit("/y") }],
        { calls: helper },
      );
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/api/v1/y");
    });

    it("reads a destructured parameter off the argument it names", () => {
      const helper = fn(
        ["base", destructured("prefix", 1, ["opts", "prefix"])],
        op("+", name("base"), name("prefix")),
      );
      const target = call(
        null,
        "helper",
        [lit("/api"), record({ opts: record({ prefix: lit("/items") }) })],
        { calls: helper },
      );
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/api/items");
    });

    it("reads the parts of a tuple by their positions, and leaves one it doesn't have unknown", () => {
      const partAt = (position: string): Value => {
        const helper = fn(
          [destructured("part", 0, ["1", position])],
          name("part"),
        );
        const pair = array(lit("GET"), array(lit("/api"), lit("/items")));
        const target = call(null, "helper", [pair], { calls: helper });
        module([helper, expr(target)]);
        return evaluate(target);
      };
      expect(literalOf(partAt("0"))).toBe("/api");
      expect(literalOf(partAt("1"))).toBe("/items");
      expect(force(partAt("2"))).toEqual(hole("part"));
    });

    it("reads a plain parameter that a pattern of two shifted", () => {
      const helper = fn(
        [
          destructured("prefix", 0, ["prefix"]),
          destructured("method", 0, ["method"]),
          positioned("suffix", 1),
        ],
        op("+", name("prefix"), name("suffix")),
      );
      const target = call(
        null,
        "helper",
        [record({ prefix: lit("/api"), method: lit("GET") }), lit("/items")],
        { calls: helper },
      );
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/api/items");
    });

    it("takes the default when the argument has no such property", () => {
      const helper = fn(
        [destructured("prefix", 0, ["prefix"], lit("/"))],
        name("prefix"),
      );
      const target = call(null, "helper", [record({})], { calls: helper });
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/");
    });

    it("takes the default when the call passes no argument at all", () => {
      const helper = fn(
        [destructured("prefix", 0, ["prefix"], lit("/"))],
        name("prefix"),
      );
      const target = call(null, "helper", [], { calls: helper });
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/");
    });

    it("leaves a destructured parameter unknown when the argument is not an object", () => {
      const helper = fn(
        [destructured("prefix", 0, ["prefix"])],
        name("prefix"),
      );
      const target = call(null, "helper", [lit("/api")], { calls: helper });
      module([helper, expr(target)]);
      expect(force(evaluate(target))).toEqual(hole("prefix"));
    });

    it("leaves a destructured parameter unknown when the object is open", () => {
      const helper = fn(
        [destructured("prefix", 0, ["prefix"])],
        name("prefix"),
      );
      const target = call(null, "helper", [computedRecord([], opaque())], {
        calls: helper,
      });
      module([helper, expr(target)]);
      expect(force(evaluate(target))).toEqual(hole("prefix"));
    });

    it("reads the name off the pattern's own default when the call passes nothing", () => {
      const helper = fn(
        [
          {
            ...destructured("prefix", 0, ["prefix"]),
            patternDefault: record({ prefix: lit("/v1") }),
          },
        ],
        name("prefix"),
      );
      const target = call(null, "helper", [], { calls: helper });
      module([helper, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/v1");
    });

    it("loses an array handed to an unknown call by keyword", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        expr(call(null, "register", [{ named: "items", node: name("parts") }])),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBeNull();
    });

    it("refuses to inline a function with a loop", () => {
      const helper = fn(
        ["list"],
        [loop([expr(call(name("list"), "push", [lit("b")]))])],
      );
      const target = call(null, "helper", [lit("x")], { calls: helper });
      module([helper, expr(target)]);
      expect(force(evaluate(target))).toEqual({ kind: "hole", name: "param" });
    });

    it("stops inlining past the depth cap", () => {
      const inner = fn([], [ret(lit("/deep"))]);
      const middle = fn([], [ret(call(null, "inner", [], { calls: inner }))]);
      const outer = fn([], [ret(call(null, "middle", [], { calls: middle }))]);
      const target = call(null, "outer", [], { calls: outer });
      module([inner, middle, outer, expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/deep");

      const deeper = fn([], [ret(call(null, "outer", [], { calls: outer }))]);
      const tooDeep = call(null, "deeper", [], { calls: deeper });
      module([inner, middle, outer, deeper, expr(tooDeep)]);
      expect(force(evaluate(tooDeep))).toEqual({ kind: "hole", name: "param" });
    });

    it("applies a callee row by import origin", () => {
      const target = call(null, "join", [lit("/a"), lit("b")], {
        origin: { module: "path", name: "join" },
      });
      module([expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/a/b");
    });

    it("reads an operator with the row in front when it has two", () => {
      const inFront: Row = {
        kind: "operator",
        operator: "+",
        arity: 2,
        apply: () => text("in front"),
      };
      const target = op("+", lit("/a"), lit("/b"));
      module([expr(target)]);
      const rows = [inFront, ...(testLowering.rows ?? [])];
      expect(
        literalOf(new Evaluator({ ...testLowering, rows }).evaluate(target)),
      ).toBe("in front");
    });

    it("keeps the mark of a default taken over an unread value through a method or callee row", () => {
      const method = call(name("region"), "trim", []);
      const callee = call(null, "trim", [name("region")], {
        origin: { module: "lib", name: "trim" },
      });
      module([fn(["region"], [expr(method), ret(callee)])]);
      const region = overUnread(text(" us "), "REGION");

      for (const target of [method, callee]) {
        const value = evaluate(target, { region });
        expect(literalOf(value)).toBe("us");
        expect(defaultTakenOver(value)).toBe("REGION");
      }
      expect(takenOverUnread(evaluate(method, { region: text(" us ") }))).toBe(
        false,
      );
    });

    it("spreads a known array into the arguments", () => {
      const target = call(null, "join", [{ spread: name("parts") }], {
        origin: { module: "path", name: "join" },
      });
      module([declare({ parts: array(lit("/a"), lit("b")) }), expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/a/b");
    });

    it("gives a hole named after the call when nothing covers it", () => {
      const target = call(null, "mystery", []);
      module([expr(target)]);
      expect(force(evaluate(target))).toEqual({ kind: "hole", name: "param" });
    });
  });

  describe("outer names", () => {
    it("reads a module constant from inside a function", () => {
      const target = template(name("base"), "/users");
      module([declare({ base: lit("/api") }), fn([], [ret(target)])]);
      expect(literalOf(evaluate(target))).toBe("/api/users");
    });

    it("reads a module array from inside a function through its rows", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a"), lit("b")) }),
        fn([], [ret(target)]),
      ]);
      expect(literalOf(evaluate(target))).toBe("a/b");
    });

    it("reads the module state at the point the function is written", () => {
      const target = name("base");
      module([
        declare({ base: lit("/a") }),
        fn([], [ret(target)]),
        assign(name("base"), lit("/b")),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("widens a module array a nested function pushes into", () => {
      const target = call(name("parts"), "join", [lit("/")]);
      const root = module([
        declare({ parts: array(lit("a")) }),
        fn([], [ret(target)]),
      ]);
      root.mutatedNames = ["parts"];
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("follows a name to the expression it was written as", () => {
      const written = lit("/elsewhere");
      module([expr(written)]);
      const target = name("base", written);
      module([expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/elsewhere");
    });

    it("reads a call it cannot inline as what the call was written to", () => {
      const passedThrough = lit("/p");
      const target = call(null, "wrap", [passedThrough]);
      target.writtenTo = passedThrough;
      module([expr(target)]);
      expect(literalOf(evaluate(target))).toBe("/p");
    });

    it("forgets an array handed to a call whose value it knows, which may still change it", () => {
      const parts = name("parts");
      const wrapped = call(null, "wrap", [parts]);
      wrapped.writtenTo = lit("/p");
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        expr(wrapped),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBeNull();
    });

    it("keeps the array when that call leaves its arguments alone", () => {
      const parts = name("parts");
      const wrapped = call(null, "wrap", [parts], {
        leavesArgumentsAlone: true,
      });
      wrapped.writtenTo = lit("/p");
      const target = call(name("parts"), "join", [lit("/")]);
      module([
        declare({ parts: array(lit("a")) }),
        expr(wrapped),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("a");
    });

    it("gives a hole for a name that resolves to itself", () => {
      const target = name("base");
      target.writtenTo = target;
      module([expr(target)]);
      expect(force(evaluate(target))).toEqual({ kind: "hole", name: "base" });
    });

    it("gives a hole for names that resolve to each other", () => {
      const a = name("a");
      const b = name("b", a);
      a.writtenTo = b;
      module([expr(a), expr(b)]);
      expect(force(evaluate(a))).toEqual({ kind: "hole", name: "a" });
    });

    it("reads an element of an array a name was written to elsewhere", () => {
      const elsewhere = array(lit("a"), lit("b"));
      module([expr(elsewhere)]);
      const target = element(name("items", elsewhere), lit(1));
      module([expr(target)]);
      expect(literalOf(evaluate(target))).toBe("b");
    });

    it("reads a field of a record declared at module level", () => {
      const target = member(name("config"), "prefix");
      module([
        declare({ config: record({ prefix: lit("/a") }) }),
        fn([], [ret(target)]),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });
  });

  describe("a function whose own parameters are open", () => {
    const unwrittenId = [
      { kind: "text", options: ["/users/"] },
      { kind: "hole", name: "id", range: "one" },
    ];

    it("reads a parameter as unwritten, not as what the one call passes", () => {
      const target = template("/users/", name("id", lit("7")));
      const own = fn(["id"], [ret(target)]);
      module([expr(own)]);
      const evaluator = new Evaluator(testLowering);
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenId);
      expect(literalOf(force(evaluator.evaluate(target)))).toBe("/users/7");
    });

    it("reads it as unwritten inside a function written in its body", () => {
      const target = template("/users/", name("id", lit("7")));
      const own = fn(["id"], [expr(fn([], [ret(target)]))]);
      module([expr(own)]);
      const evaluator = new Evaluator(testLowering);
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenId);
    });

    it("reads it as unwritten after a run that read it through its call", () => {
      const target = template("/users/", name("id", lit("7")));
      const own = fn(["id"], [ret(target)]);
      module([expr(own)]);
      const evaluator = new Evaluator(testLowering);
      expect(literalOf(force(evaluator.evaluate(target)))).toBe("/users/7");
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenId);
    });

    it("still reads another function's parameter through its calls", () => {
      const target = template("/users/", name("id", lit("7")));
      const other = fn(["id"], [ret(target)]);
      const own = fn(["id"], [ret(lit(1))]);
      module([expr(other), expr(own)]);
      const evaluator = new Evaluator(testLowering);
      expect(
        literalOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toBe("/users/7");
    });

    // The function written inside `own` reads `x` through the state `own`
    // ran to, which is where a memo could hand one run the other's value.
    function bindsFromItsParameter(): {
      readonly target: TestNode;
      readonly own: TestNode;
      readonly inner: TestNode;
    } {
      const target = template("/users/", name("x"));
      const inner = fn([], [ret(target)]);
      const own = fn(
        ["id"],
        [declare({ x: name("id", lit("7")) }), expr(inner)],
      );
      module([expr(own)]);
      return { target, own, inner };
    }

    const unwrittenX = [
      { kind: "text", options: ["/users/"] },
      { kind: "hole", name: "x", range: "one" },
    ];

    it("gives a read with them open and a read through the call their own answers, in either order", () => {
      const openFirst = bindsFromItsParameter();
      const first = new Evaluator(testLowering);
      expect(
        piecesOf(
          force(
            first.evaluate(openFirst.target, {
              openParameters: openFirst.own,
            }),
          ),
        ),
      ).toEqual(unwrittenX);
      expect(literalOf(force(first.evaluate(openFirst.target)))).toBe(
        "/users/7",
      );

      const callFirst = bindsFromItsParameter();
      const second = new Evaluator(testLowering);
      expect(literalOf(force(second.evaluate(callFirst.target)))).toBe(
        "/users/7",
      );
      expect(
        piecesOf(
          force(
            second.evaluate(callFirst.target, {
              openParameters: callFirst.own,
            }),
          ),
        ),
      ).toEqual(unwrittenX);
    });

    it("keeps runs with different functions open apart", () => {
      const { target, own, inner } = bindsFromItsParameter();
      const evaluator = new Evaluator(testLowering);
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenX);
      expect(
        literalOf(force(evaluator.evaluate(target, { openParameters: inner }))),
      ).toBe("/users/7");
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenX);
    });

    it("runs none of the function's statements again for a second read with it open", () => {
      let statements = 0;
      const counting: Lowering<TestNode> = {
        ...testLowering,
        statement: (n) => {
          statements += 1;
          return testLowering.statement(n);
        },
      };
      const { target, own } = bindsFromItsParameter();
      const evaluator = new Evaluator(counting);
      force(evaluator.evaluate(target, { openParameters: own }));
      const afterFirst = statements;
      expect(afterFirst).toBeGreaterThan(0);
      expect(
        piecesOf(force(evaluator.evaluate(target, { openParameters: own }))),
      ).toEqual(unwrittenX);
      expect(statements).toBe(afterFirst);
    });
  });

  describe("loops and blocks", () => {
    it("keeps a string a loop does not change", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        loop([expr(call(null, "noop"))]),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("widens a string a loop appends to", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        loop([assign(name("p"), lit("/b"), "+")]),
        expr(target),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/a"] },
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("reads a target inside a loop body after one pass", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        loop([expr(target), assign(name("p"), lit("/b"), "+")]),
      ]);
      expect(piecesOf(evaluate(target))).toEqual([
        { kind: "text", options: ["/a"] },
        { kind: "hole", name: "value", range: "any" },
      ]);
    });

    it("runs into a block", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        block([assign(name("p"), lit("/b")), expr(target)]),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("gives a hole for a statement it does not understand", () => {
      const target = name("p");
      module([declare({ p: null }), opaque(), expr(target)]);
      expect(force(evaluate(target))).toEqual({ kind: "hole", name: "p" });
    });
  });

  describe("memo", () => {
    it("answers many targets in one module without rerunning from the top", () => {
      const first = name("p");
      const second = name("p");
      module([
        declare({ p: lit("/a") }),
        expr(first),
        assign(name("p"), lit("/b")),
        expr(second),
      ]);
      const evaluator = new Evaluator(testLowering);
      expect(literalOf(force(evaluator.evaluate(first)))).toBe("/a");
      expect(literalOf(force(evaluator.evaluate(second)))).toBe("/b");
      expect(literalOf(force(evaluator.evaluate(first)))).toBe("/a");
    });

    it("resolves a call it cannot inline once, however often its function is inlined", () => {
      let resolved = 0;
      const wrapped = call(null, "wrap", [name("a")]);
      const helper = fn(["a"], wrapped);
      const target = op(
        "+",
        call(null, "helper", [lit("/x")], { calls: helper }),
        call(null, "helper", [lit("/y")], { calls: helper }),
      );
      module([helper, expr(target)]);
      const counting: Lowering<TestNode> = {
        ...testLowering,
        writtenTo: (n) => {
          if (n === wrapped) {
            resolved += 1;
            return lit("/p");
          }
          return testLowering.writtenTo(n);
        },
      };
      const evaluator = new Evaluator(counting);
      expect(literalOf(force(evaluator.evaluate(target)))).toBe("/p/p");
      expect(resolved).toBe(1);
    });
  });

  describe("a record a call returns, read after the call", () => {
    /** `const config = helper();`, where `helper` returns a record with a `method` field. */
    function configFromHelper(
      body: TestNode[] | TestNode = record({ method: lit("DELETE") }),
    ): { helper: TestNode; declaration: TestNode } {
      const helper = fn([], body);
      return {
        helper,
        declaration: declare({
          config: call(null, "helper", [], { calls: helper }),
        }),
      };
    }

    it("reads the record every time the name is read with one evaluator", () => {
      const { helper, declaration } = configFromHelper();
      const target = name("config");
      module([helper, declaration, expr(target)]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
    });

    it("reads the record at a later statement after an earlier one was read", () => {
      const { helper, declaration } = configFromHelper();
      const early = name("config");
      const late = name("config");
      module([helper, declaration, expr(early), expr(late)]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(early))).toBe("DELETE");
      expect(methodOf(evaluator.evaluate(late))).toBe("DELETE");
    });

    it("keeps what the function wrote into the record before returning it", () => {
      const { helper, declaration } = configFromHelper([
        declare({ built: record({}) }),
        assign(member(name("built"), "method"), lit("DELETE")),
        ret(name("built")),
      ]);
      const target = name("config");
      module([helper, declaration, expr(target)]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
    });

    it("keeps what the function wrote into a record another call returned to it", () => {
      const base = fn([], record({ path: lit("/x") }));
      const { helper, declaration } = configFromHelper([
        declare({ built: call(null, "base", [], { calls: base }) }),
        assign(member(name("built"), "method"), lit("DELETE")),
        ret(name("built")),
      ]);
      const target = name("config");
      module([base, helper, declaration, expr(target)]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
      expect(methodOf(evaluator.evaluate(target))).toBe("DELETE");
    });

    /** `look(given)`, which reads `given.method` while it runs and writes nothing. */
    function looking(): TestNode {
      return fn(["given"], op("+", member(name("given"), "method"), lit("!")));
    }

    it("reads the record after a later call only read it", () => {
      const { helper, declaration } = configFromHelper();
      const look = looking();
      const early = name("config");
      const late = name("seen");
      module([
        helper,
        look,
        declaration,
        expr(early),
        declare({
          seen: call(null, "look", [name("config")], { calls: look }),
        }),
        expr(late),
      ]);
      const evaluator = new Evaluator(testLowering);
      evaluator.evaluate(late);
      expect(methodOf(evaluator.evaluate(early))).toBe("DELETE");
    });

    it("reads the record after a call in one arm of a branch read it", () => {
      const { helper, declaration } = configFromHelper();
      const look = looking();
      const target = name("config");
      module([
        helper,
        look,
        declaration,
        branch(
          name("flag"),
          [],
          [
            branch(
              call(null, "look", [name("config")], { calls: look }),
              [],
              [],
            ),
          ],
        ),
        expr(target),
      ]);
      expect(methodOf(evaluate(target))).toBe("DELETE");
    });

    it("joins a record read before a later call wrote to it with what that call wrote", () => {
      const { helper, declaration } = configFromHelper();
      const overwrite = fn(
        ["given"],
        [
          assign(member(name("given"), "method"), lit("POST")),
          ret(name("given")),
        ],
      );
      const early = name("config");
      const late = name("changed");
      module([
        helper,
        overwrite,
        declaration,
        expr(early),
        declare({
          changed: call(null, "overwrite", [name("config")], {
            calls: overwrite,
          }),
        }),
        expr(late),
      ]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(late))).toBe("POST");
      const method = force(evaluator.evaluate(early));
      expect(
        method.kind === "record"
          ? piecesOf(method.fields.get("method")?.value ?? hole("method"))
          : method.kind,
      ).toEqual([{ kind: "text", options: ["DELETE", "POST"] }]);
    });

    it("keeps a write to the record after the call on every read", () => {
      const { helper, declaration } = configFromHelper();
      const target = name("config");
      module([
        helper,
        declaration,
        assign(member(name("config"), "method"), lit("POST")),
        expr(target),
      ]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(target))).toBe("POST");
      expect(methodOf(evaluator.evaluate(target))).toBe("POST");
    });

    it("joins a write in one arm with the record the other arm left alone", () => {
      const { helper, declaration } = configFromHelper();
      const early = name("config");
      const target = member(name("config"), "method");
      module([
        helper,
        declaration,
        expr(early),
        branch(
          name("flag"),
          [assign(member(name("config"), "method"), lit("POST"))],
          [],
        ),
        expr(target),
      ]);
      const evaluator = new Evaluator(testLowering);
      expect(methodOf(evaluator.evaluate(early))).toBe("DELETE");
      expect(piecesOf(evaluator.evaluate(target))).toEqual([
        { kind: "text", options: ["DELETE", "POST"] },
      ]);
    });
  });

  describe("under an allocation site", () => {
    /** A lowering that answers a name differently per site, and says who asked. */
    function perSite(asked: Array<string | undefined>): Lowering<TestNode> {
      return {
        ...testLowering,
        writtenTo: (n, site) => {
          if (n.shape.kind === "name" && n.shape.text === "base") {
            asked.push(site);
            return site === undefined ? null : lit(site);
          }
          return testLowering.writtenTo(n);
        },
      };
    }

    it("hands the site to the lowering and answers per site", () => {
      const asked: Array<string | undefined> = [];
      const target = template(name("base"), "/items");
      module([expr(target)]);
      const evaluator = new Evaluator(perSite(asked));

      expect(literalOf(force(evaluator.evaluate(target)))).toBe(null);
      expect(
        literalOf(force(evaluator.evaluate(target, { site: "/users" }))),
      ).toBe("/users/items");
      expect(
        literalOf(force(evaluator.evaluate(target, { site: "/orders" }))),
      ).toBe("/orders/items");
      expect([...new Set(asked)]).toEqual([undefined, "/users", "/orders"]);
    });

    it("leaves the plain answer as it was after a run under a site", () => {
      const asked: Array<string | undefined> = [];
      const target = template(name("base"), "/items");
      module([expr(target)]);
      const evaluator = new Evaluator(perSite(asked));

      expect(
        literalOf(force(evaluator.evaluate(target, { site: "/users" }))),
      ).toBe("/users/items");
      expect(literalOf(force(evaluator.evaluate(target)))).toBe(null);
    });

    it("asks about an unfilled parameter without the site", () => {
      const asked: { node: TestNode; site: string | undefined }[] = [];
      const endpoint = name("endpoint");
      const baseUrl = member(name("this"), "baseUrl");
      const target = template(baseUrl, "/", endpoint);
      module([fn(["endpoint"], target)]);
      const recording: Lowering<TestNode> = {
        ...testLowering,
        writtenTo: (n, site) => {
          asked.push({ node: n, site });
          return testLowering.writtenTo(n);
        },
      };
      const evaluator = new Evaluator(recording);

      force(evaluator.evaluate(target, { site: "made-here" }));

      const siteFor = (n: TestNode): string | undefined | null => {
        const entry = asked.find((one) => one.node === n);
        return entry === undefined ? null : entry.site;
      };
      expect(siteFor(endpoint)).toBe(undefined);
      expect(siteFor(baseUrl)).toBe("made-here");
    });

    /** What the lowering finds for a read without a site and under the site `made`. */
    interface Answer {
      readonly plain?: TestNode;
      readonly made?: TestNode;
    }

    /**
     * Evaluates under the site `made`, after a run without a site as a
     * caller does it. `asked` lists what the evaluator asked about there,
     * and `plainly` what it asked about without a site.
     */
    function madeWith(answers: Readonly<Record<string, Answer>>): {
      evaluated: (target: TestNode) => Value;
      underSite: (target: TestNode) => Value;
      asked: string[];
      plainly: string[];
    } {
      const asked: string[] = [];
      const plainly: string[] = [];
      const evaluator = new Evaluator<TestNode>({
        ...testLowering,
        writtenTo: (n, site) => {
          const read = testLowering.holeNameOf(n);
          if (site === undefined) {
            plainly.push(read);
            return answers[read]?.plain ?? null;
          }
          asked.push(read);
          return answers[read]?.made ?? null;
        },
      });
      const underSite = (target: TestNode): Value =>
        force(evaluator.evaluate(target, { site: "made" }));
      const evaluated = (target: TestNode): Value => {
        force(evaluator.evaluate(target));
        return underSite(target);
      };
      return { evaluated, underSite, asked, plainly };
    }

    it("leaves a read with no plain answer unasked when the value doesn't depend on it", () => {
      const target = template(name("base"), "/items/", name("id"));
      module([
        declare({ proxy: member(name("env"), "PROXY") }),
        branch(name("proxy"), [declare({ agent: name("proxy") })], []),
        expr(target),
      ]);
      const base = { plain: lit("/a"), made: lit("/a") };
      const { evaluated, asked, plainly } = madeWith({ base });

      expect(piecesOf(evaluated(target))).toEqual([
        textPiece(["/a/items/"]),
        holePiece("id"),
      ]);
      expect(asked).toEqual(["base", "id"]);
      expect(plainly).toEqual([...new Set(plainly)]);
    });

    it("asks everything, and once, when nothing was read without the site before", () => {
      const target = template(name("base"), "/items/", name("id"));
      module([branch(name("proxy"), [], []), expr(target)]);
      const { underSite, asked, plainly } = madeWith({
        base: { made: lit("/a") },
      });

      expect(piecesOf(underSite(target))).toEqual([
        textPiece(["/a/items/"]),
        holePiece("id"),
      ]);
      expect(asked).toEqual(["proxy", "base", "id"]);
      expect(plainly).toEqual([]);
    });

    it("runs again with every question asked when a hole in the value has an answer", () => {
      const target = template(name("base"), "/items");
      module([branch(name("proxy"), [], []), expr(target)]);
      const { evaluated, asked } = madeWith({ base: { made: lit("/a") } });

      expect(literalOf(evaluated(target))).toBe("/a/items");
      expect(asked).toEqual(["base", "proxy", "base"]);
    });

    it("asks about a read with a plain answer, which the site may give another one", () => {
      const target = template(name("base"), "/items/", name("id"));
      module([expr(target)]);
      const { evaluated } = madeWith({
        base: { plain: lit("/default"), made: lit("/a") },
      });

      expect(piecesOf(evaluated(target))).toEqual([
        textPiece(["/a/items/"]),
        holePiece("id"),
      ]);
    });

    it("keeps the question of a hole through a name, a parameter and a field taken out of it", () => {
      const target = template(name("url"), "/items");
      const caller = fn(
        [destructured("url", 0, ["url"])],
        [declare({ path: name("url") }), ret(template(name("path"), "/x"))],
      );
      const through = call(null, "send", [name("options")], { calls: caller });
      module([declare({ url: name("options") }), expr(target), expr(through)]);
      const { evaluated, asked } = madeWith({});

      expect(piecesOf(evaluated(target))).toEqual([
        holePiece("url"),
        textPiece(["/items"]),
      ]);
      expect(piecesOf(evaluated(through))).toEqual([
        holePiece("path"),
        textPiece(["/x"]),
      ]);
      expect(asked).toEqual(["options", "options"]);
    });

    it.each<[string, TestNode[], Record<string, Answer>, string]>([
      [
        "decides which arm runs",
        [
          branch(
            name("secure"),
            [declare({ p: lit("/a") })],
            [declare({ p: lit("/b") })],
          ),
        ],
        { secure: { made: lit(true) } },
        "/a",
      ],
      [
        "gives a value to the read a default was taken over",
        [declare({ p: op("||", name("base"), lit("/default")) })],
        { base: { made: lit("/a") } },
        "/a",
      ],
      [
        "gives a value to a spread that may write over the field before it",
        [
          declare({
            options: fieldsInOrder(["path", lit("/default")], {
              spread: name("given"),
            }),
          }),
          declare({ p: member(name("options"), "path") }),
        ],
        { given: { made: record({ path: lit("/a") }) } },
        "/a",
      ],
    ])("finds the value when the site %s", (_, statements, answers, value) => {
      const target = name("p");
      module([...statements, expr(target)]);

      expect(literalOf(madeWith(answers).evaluated(target))).toBe(value);
    });

    it("finds the value of the arm that runs when both arms read a field of the same name", () => {
      const left = member(name("left"), "base");
      const right = member(name("right"), "base");
      const flag = name("flag");
      const target = name("p");
      module([
        branch(flag, [declare({ p: left })], [declare({ p: right })]),
        expr(target),
      ]);
      const made = new Map([
        [flag, lit(false)],
        [right, lit("/b")],
      ]);
      const evaluator = new Evaluator<TestNode>({
        ...testLowering,
        writtenTo: (n, site) =>
          site === undefined ? null : (made.get(n) ?? null),
      });

      expect(literalOf(force(evaluator.evaluate(target)))).toBe(null);
      expect(
        literalOf(force(evaluator.evaluate(target, { site: "made" }))),
      ).toBe("/b");
    });

    it("runs the statements before the target again for each site", () => {
      let ran = 0;
      const target = name("p");
      const counted = op("+", lit("/a"), lit(""));
      module([declare({ p: counted }), expr(target)]);
      const counting: Lowering<TestNode> = {
        ...testLowering,
        expression: (n) => {
          if (n === counted) {
            ran += 1;
          }
          return testLowering.expression(n);
        },
      };
      const evaluator = new Evaluator(counting);

      evaluator.evaluate(target);
      evaluator.evaluate(target);
      expect(ran).toBe(1);
      force(evaluator.evaluate(target, { site: "one" }));
      force(evaluator.evaluate(target, { site: "two" }));
      expect(ran).toBe(3);
    });
  });

  describe("limits", () => {
    it("stops running statements past the budget", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        assign(name("p"), lit("/b")),
        assign(name("p"), lit("/c")),
        expr(target),
      ]);
      const evaluator = new Evaluator(testLowering, { statementBudget: 1 });
      expect(literalOf(force(evaluator.evaluate(target)))).toBe("/a");
    });

    it("stops at a return before the target", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        ret(null),
        assign(name("p"), lit("/b")),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("keeps the state when every arm returns", () => {
      const target = name("p");
      module([
        fn(
          [],
          [
            declare({ p: lit("/a") }),
            branch(name("flag"), [ret(lit(1))], [ret(lit(2))]),
            expr(target),
          ],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("runs a block before the target and reads inside a false arm", () => {
      const target = name("p");
      module([
        declare({ p: lit("/a") }),
        block([assign(name("p"), lit("/b"))]),
        branch(lit(false), [expr(lit(0))], [expr(target)]),
      ]);
      expect(literalOf(evaluate(target))).toBe("/b");
    });

    it("gives an unnamed hole for an expression outside any module", () => {
      expect(evaluate(name("p"))).toEqual({ kind: "hole", name: "p" });
      expect(evaluate(op("*", lit(1), lit(2)))).toEqual({
        kind: "hole",
        name: "value",
      });
    });
  });

  describe("heap edges", () => {
    it("opens a record written at an index nothing settled", () => {
      const target = member(name("config"), "prefix");
      module([
        fn(
          ["key"],
          [
            declare({ config: record({ base: lit("/a") }) }),
            assign(element(name("config"), name("key")), lit("/x")),
            expr(target),
          ],
        ),
      ]);
      expect(evaluate(target)).toEqual({ kind: "hole", name: "prefix" });
    });

    it("reads a field through a literal key held in a name", () => {
      const target = element(name("config"), name("key"));
      module([
        declare({ key: lit("base"), config: record({ base: lit("/a") }) }),
        expr(target),
      ]);
      expect(literalOf(evaluate(target))).toBe("/a");
    });

    it("keeps a computed field with a literal key and opens the record otherwise", () => {
      const known = member(name("config"), "base");
      const unknown = member(name("config"), "other");
      module([
        fn(
          ["key"],
          [
            declare({
              config: computedRecord([
                [lit("base"), lit("/a")],
                [name("key"), lit("/b")],
              ]),
            }),
            expr(known),
            expr(unknown),
          ],
        ),
      ]);
      expect(literalOf(evaluate(known))).toBe("/a");
      expect(evaluate(unknown)).toEqual({ kind: "hole", name: "other" });
    });

    it("widens a sequence written past its end or through an unknown index", () => {
      const pastEnd = name("parts");
      const unknownIndex = name("more");
      module([
        fn(
          ["i"],
          [
            declare({ parts: array(lit("a")), more: array(lit("a")) }),
            assign(element(name("parts"), lit(5)), lit("b")),
            assign(element(name("more"), name("i")), lit("b")),
            assign(element(name("more"), lit(0)), lit("c")),
            expr(pastEnd),
            expr(unknownIndex),
          ],
        ),
      ]);
      expect(evaluate(pastEnd)).toEqual(
        unbounded(string([textPiece(["a", "b"])])),
      );
      expect(evaluate(unknownIndex)).toEqual(
        unbounded(string([textPiece(["a", "b", "c"])])),
      );
    });

    it("writes an element in place", () => {
      const target = name("parts");
      module([
        declare({ parts: array(lit("a"), lit("b")) }),
        assign(element(name("parts"), lit(1)), lit("c")),
        expr(target),
      ]);
      expect(evaluate(target)).toEqual(sequence([text("a"), text("c")]));
    });

    it("lets a write through something that is not an allocation escape the value", () => {
      const target = name("parts");
      module([
        fn(
          ["other"],
          [
            declare({ parts: array(lit("a")) }),
            assign(member(name("other"), "items"), name("parts")),
            expr(target),
          ],
        ),
      ]);
      expect(evaluate(target)).toEqual(unbounded(hole("value")));
    });

    it("lets a write to a target it cannot name escape the value", () => {
      const target = name("parts");
      module([
        declare({ parts: array(lit("a")) }),
        assign(opaque(), name("parts")),
        expr(target),
      ]);
      expect(evaluate(target)).toEqual(unbounded(hole("value")));
    });

    it("spreads an unbounded array and a non-array into an unbounded one", () => {
      const fromUnbounded = array(lit("x"), { spread: name("grown") });
      const fromUnknown = array({ spread: name("thing") }, lit("y"));
      module([
        fn(
          ["thing"],
          [
            declare({ grown: array(lit("a")) }),
            loop([expr(call(name("grown"), "push", [lit("b")]))]),
            expr(fromUnbounded),
            expr(fromUnknown),
          ],
        ),
      ]);
      expect(evaluate(fromUnbounded)).toEqual(
        unbounded(string([textPiece(["a", "b", "x"])])),
      );
      expect(evaluate(fromUnknown)).toEqual(unbounded(hole("value")));
    });

    it("reads an element of an unbounded array and gives a hole for a field of a string", () => {
      const element0 = element(name("grown"), lit(0));
      const field = member(name("s"), "size");
      module([
        declare({ grown: array(lit("a")), s: lit("x") }),
        loop([expr(call(name("grown"), "push", [lit("b")]))]),
        expr(element0),
        expr(field),
      ]);
      expect(evaluate(element0)).toEqual(string([textPiece(["a", "b"])]));
      expect(evaluate(field)).toEqual({ kind: "hole", name: "size" });
    });

    it("gives a hole for a record that contains itself", () => {
      const target = name("o");
      module([
        declare({ o: record({ base: lit("/a") }) }),
        assign(member(name("o"), "self"), name("o")),
        expr(target),
      ]);
      const value = evaluate(target);
      expect(
        value.kind === "record" && value.fields.get("self")?.value,
      ).toEqual(hole("value"));
    });

    it("keeps an allocation made in only one arm", () => {
      const target = name("x");
      module([
        fn(
          ["flag"],
          [
            declare({ x: lit("a") }),
            branch(name("flag"), [declare({ y: array(lit("a")) })], []),
            expr(target),
          ],
        ),
      ]);
      expect(literalOf(evaluate(target))).toBe("a");
    });

    it("widens a record and a string that a nested function mutates", () => {
      const field = member(name("config"), "base");
      const prefix = name("prefix");
      const inner = fn([], [expr(field), expr(prefix)]);
      module([
        declare({
          config: record({ base: lit("/a") }),
          prefix: lit("/p"),
        }),
        inner,
      ]).mutatedNames = ["config", "prefix"];
      expect(evaluate(field)).toEqual({ kind: "hole", name: "base" });
      expect(evaluate(prefix)).toEqual({ kind: "hole", name: "prefix" });
    });

    it("widens a name in its own scope once a nested function writes it", () => {
      const declared = name("prefix");
      const assigned = name("prefix");
      module([
        declare({ prefix: lit("/p") }),
        expr(declared),
        assign(name("prefix"), lit("/q")),
        expr(assigned),
        fn([], []),
      ]).mutatedNames = ["prefix"];
      expect(evaluate(declared)).toEqual({ kind: "hole", name: "prefix" });
      expect(evaluate(assigned)).toEqual({ kind: "hole", name: "prefix" });
    });
  });

  describe("call edges", () => {
    it("spreads a known array into the arguments and a hole for anything else", () => {
      const known = call(null, "join", [{ spread: name("parts") }], {
        origin: { module: "path", name: "join" },
      });
      const unknown = call(null, "join", [{ spread: name("thing") }], {
        origin: { module: "path", name: "join" },
      });
      module([
        fn(
          ["thing"],
          [
            declare({ parts: array(lit("a"), lit("b")) }),
            expr(known),
            expr(unknown),
          ],
        ),
      ]);
      expect(literalOf(evaluate(known))).toBe("a/b");
      expect(evaluate(unknown)).toEqual(string([holePiece("value")]));
    });

    it("ignores a callee row from another module and a call with no name", () => {
      const other = call(null, "join", [lit("a")], {
        origin: { module: "other", name: "join" },
      });
      const unnamed = call(null, null, [lit("a")]);
      module([expr(other), expr(unnamed)]);
      expect(evaluate(other)).toEqual({ kind: "hole", name: "param" });
      expect(evaluate(unnamed)).toEqual({ kind: "hole", name: "param" });
    });

    it("returns the receiver when a row says so", () => {
      const sorted = call(name("parts"), "sort");
      const same = call(name("parts"), "same", [], {
        origin: { module: "lib", name: "same" },
      });
      const bare = call(null, "same", [], {
        origin: { module: "lib", name: "same" },
      });
      module([
        declare({ parts: array(lit("a")) }),
        expr(sorted),
        expr(same),
        expr(bare),
      ]);
      expect(evaluate(sorted)).toEqual(sequence([text("a")]));
      expect(evaluate(same)).toEqual(sequence([text("a")]));
      expect(evaluate(bare)).toEqual(hole("value"));
    });

    it("matches a constructor call only to a row that constructs", () => {
      const built = call(null, "Box", [lit("a")], {
        origin: { module: "lib", name: "Box" },
        constructs: true,
      });
      const called = call(null, "Box", [lit("a")], {
        origin: { module: "lib", name: "Box" },
      });
      module([expr(built), expr(called)]);
      expect(literalOf(evaluate(built))).toBe("a");
      expect(evaluate(called)).toEqual({ kind: "hole", name: "param" });
    });

    it("keeps a field written on the object a constructing row makes", () => {
      const target = name("failure");
      module([
        declare({
          failure: call(null, "Failure", [], {
            origin: { module: "lib", name: "Failure" },
            constructs: true,
          }),
        }),
        assign(member(name("failure"), "status"), lit(410)),
        expr(target),
      ]);
      const made = evaluate(target);
      expect(made.kind).toBe("record");
      expect(
        made.kind === "record"
          ? force(made.fields.get("status")?.value ?? hole("status"))
          : null,
      ).toEqual(constant(410));
    });

    it("refuses to inline a helper with a loop inside a block", () => {
      const helper = fn(["p"], [block([loop([expr(lit(0))])]), ret(name("p"))]);
      const target = call(null, "helper", [lit("/a")], { calls: helper });
      module([helper, expr(target)]);
      expect(evaluate(target)).toEqual({ kind: "hole", name: "param" });
    });

    it("leaves a callback free name alone when it is not bound here", () => {
      const target = name("parts");
      const callback = fn([], [], { freeNames: ["nothing"] });
      module([
        declare({ parts: array(lit("a")) }),
        expr(call(null, "each", [callback])),
        expr(target),
      ]);
      expect(evaluate(target)).toEqual(sequence([text("a")]));
    });
  });

  describe("resolution edges", () => {
    it("gives a hole for two members written as each other", () => {
      const first = member(name("a"), "p");
      const second = member(name("b"), "p");
      first.writtenTo = second;
      second.writtenTo = first;
      expect(evaluate(first)).toEqual({ kind: "hole", name: "p" });
    });

    it("names a hole after the name it is bound to", () => {
      const bound = template("/x/", name("p"));
      const written = name("q");
      written.writtenTo = call(null, "compute");
      module([
        declare({ p: call(null, "compute") }),
        assign(name("p"), call(null, "other")),
        expr(bound),
      ]);
      expect(piecesOf(evaluate(bound))).toEqual([
        textPiece(["/x/"]),
        holePiece("p"),
      ]);
      expect(evaluate(written)).toEqual({ kind: "hole", name: "q" });
    });

    it("gives a hole for a name written as itself", () => {
      const self = name("a");
      self.writtenTo = self;
      expect(evaluate(self)).toEqual({ kind: "hole", name: "a" });
    });

    it("reads an unfilled parameter through what its use was written as", () => {
      const use = name("route", lit("/users"));
      module([expr(fn(["route"], [ret(use)]))]);
      expect(evaluate(use)).toEqual(text("/users"));
    });

    it("does not read an outer name in place of an unfilled parameter", () => {
      const use = name("route");
      const inner = fn([], [ret(use)]);
      module([
        declare({ route: lit("/outer") }),
        expr(fn(["route"], [ret(inner)])),
      ]);
      expect(evaluate(use)).toEqual({ kind: "hole", name: "route" });
    });

    it("reads a parameter written over inside the function", () => {
      const use = name("route");
      module([
        expr(fn(["route"], [assign(name("route"), lit("/x"), "+"), ret(use)])),
      ]);
      expect(piecesOf(evaluate(use))).toEqual([
        holePiece("route"),
        textPiece(["/x"]),
      ]);
    });
  });

  describe("a read whose declared type is a few literals", () => {
    const operations = string([textPiece(["DELETE", "INSERT", "UPDATE"])]);

    it("folds an unfilled parameter to the literals its type allows", () => {
      const operation = name("operation");
      operation.declared = operations;
      const target = template("record.", operation);
      module([fn(["operation"], [ret(target)])]);
      expect(piecesOf(evaluate(target))).toEqual([
        textPiece(["record."]),
        textPiece(["DELETE", "INSERT", "UPDATE"]),
      ]);
    });

    it("reads a member of a parameter the same way", () => {
      const read = member(name("event"), "operation");
      read.declared = operations;
      module([fn(["event"], [ret(read)])]);
      expect(evaluate(read)).toEqual(operations);
    });

    it("reads a member of a name declared with no value", () => {
      const read = member(name("event"), "operation");
      read.declared = operations;
      module([declare({ event: null }), expr(read)]);
      expect(evaluate(read)).toEqual(operations);
    });

    it("takes what the source wrote over what the type allows", () => {
      const use = name("operation", lit("INSERT"));
      use.declared = operations;
      module([expr(fn(["operation"], [ret(use)]))]);
      expect(evaluate(use)).toEqual(text("INSERT"));
    });

    it("takes a call site's value over what the type allows", () => {
      const use = name("operation");
      use.declared = operations;
      module([fn(["operation"], [ret(use)])]);
      expect(literalOf(evaluate(use, { operation: text("UPDATE") }))).toBe(
        "UPDATE",
      );
    });

    it("leaves a call a hole whatever its return type says", () => {
      const made = call(null, "pick");
      made.declared = operations;
      module([expr(made)]);
      expect(evaluate(made)).toEqual({ kind: "hole", name: "param" });
    });
  });

  describe("a function that is called after the statements around it", () => {
    const calledLater: Lowering<TestNode> = {
      ...testLowering,
      siteOf: (n) => {
        const site = testLowering.siteOf(n);
        return site === null || n.fn === undefined
          ? site
          : siteOfItsCalls(site, testLowering.functionOf(site.root));
      },
    };

    it("reads a name that is set below the function", () => {
      const read = name("folder");
      module([
        fn([], [ret(read)]),
        declare({ folder: lit("/routes") }),
        expr(lit("last")),
      ]);
      expect(literalOf(new Evaluator(calledLater).evaluate(read))).toBe(
        "/routes",
      );
      expect(literalOf(new Evaluator(testLowering).evaluate(read))).toBeNull();
    });

    it("keeps the site when the code around it has no statements", () => {
      const site = { root: name("root"), path: [name("load")] };
      expect(siteOfItsCalls(site, null)).toBe(site);
    });

    describe("and is asked about with given values", () => {
      /** Needs its argument at once, as `require` does. */
      const load = (path: TestNode): TestNode =>
        call(null, "load", [path], {
          origin: { module: "test", name: "load" },
        });
      const loading: Lowering<TestNode> = {
        ...calledLater,
        rows: [
          ...(testLowering.rows ?? []),
          onCall("test", "load", ([path]) => path ?? null),
        ],
      };
      const file = name("file");
      const last = expr(lit("last"));

      const loadedFrom = (target: TestNode): string | null =>
        literalOf(
          new Evaluator(loading).evaluate(target, {
            given: new Map([[file, text("a.js")]]),
          }),
        );

      const pathIn = (folder: string): TestNode =>
        fn(["one"], [ret(op("+", name(folder), name("one")))]);

      it("ends when the code around it calls it", () => {
        const pathOf = pathIn("folder");
        const target = load(call(null, "pathOf", [file], { calls: pathOf }));
        module([
          declare({ folder: lit("routes/") }),
          fn([], [pathOf, loop([expr(target)]), last]),
          last,
        ]);
        expect(loadedFrom(target)).toBe("routes/a.js");
      });

      it("ends when it's called through another function", () => {
        const pathOf = pathIn("folder");
        const again = call(null, "pathOf", [name("two")], { calls: pathOf });
        const through = fn(["two"], [ret(again)]);
        const target = load(call(null, "through", [file], { calls: through }));
        module([
          declare({ folder: lit("routes/") }),
          pathOf,
          fn([], [through, loop([expr(target)]), last]),
          last,
        ]);
        expect(loadedFrom(target)).toBe("routes/a.js");
      });

      it("reads a name as it is when the call is made", () => {
        const pathOf = pathIn("folder");
        const target = load(name("path"));
        const body = [
          declare({ folder: lit("routes/") }),
          declare({ path: call(null, "pathOf", [file], { calls: pathOf }) }),
          assign(name("folder"), lit("plugins/")),
          expr(target),
        ];
        module([fn([], [pathOf, loop(body), last])]);
        expect(loadedFrom(target)).toBe("routes/a.js");
      });

      it("reads a name that is set again after the loop", () => {
        const pathOf = pathIn("folder");
        const target = load(call(null, "pathOf", [file], { calls: pathOf }));
        module([
          declare({ folder: lit("routes/") }),
          pathOf,
          loop([expr(target)]),
          assign(name("folder"), lit("plugins/")),
        ]);
        expect(loadedFrom(target)).toBe("routes/a.js");
      });

      it("reads the names of its own file when it's written in another one", () => {
        const pathOf = pathIn("folder");
        module([declare({ folder: lit("plugins/") }), pathOf, last]);
        const target = load(call(null, "pathOf", [file], { calls: pathOf }));
        module([
          declare({ folder: lit("routes/") }),
          loop([expr(target)]),
          expr(lit("started")),
        ]);
        expect(loadedFrom(target)).toBe("plugins/a.js");
      });

      it("keeps what is given for a parameter out of the other calls", () => {
        const passed = name("one");
        const target = load(name("folder"));
        const make = fn(["one"], [expr(target), ret(passed)]);
        const made = call(null, "make", [lit("routes/")], { calls: make });
        module([make, declare({ folder: made }), last]);

        const evaluator = new Evaluator(loading);
        const value = evaluator.evaluate(target, {
          given: new Map([[passed, text("plugins/")]]),
          givenForOneRun: true,
        });
        expect(literalOf(value)).toBe("routes/");
      });

      it("keeps what is given for a construction in the code around a function", () => {
        const made = call(null, "connect", []);
        const target = load(name("client"));
        const send = fn([], [expr(target)]);
        module([declare({ client: made }), send, last]);

        const evaluator = new Evaluator(loading);
        const value = evaluator.evaluate(target, {
          given: new Map([[made, text("orders")]]),
        });
        expect(literalOf(value)).toBe("orders");
      });

      it("keeps what a loop outside every function gives in one pass", () => {
        const passed = name("one");
        const target = load(name("current"));
        const send = fn([], [expr(target)]);
        module([declare({ current: passed }), send, last]);

        const evaluator = new Evaluator(loading);
        const value = evaluator.evaluate(target, {
          given: new Map([[passed, text("a.js")]]),
          givenForOneRun: true,
        });
        expect(literalOf(value)).toBe("a.js");
      });

      it("runs the code around a function once for all the calls it's asked about", () => {
        const passed = name("one");
        const target = load(op("+", name("folder"), passed));
        const pathOf = fn(["one"], [expr(target)]);
        module([
          pathOf,
          declare({ folder: lit("routes/") }),
          ...Array.from({ length: 50 }, () => expr(lit("more"))),
          last,
        ]);

        let statements = 0;
        const evaluator = new Evaluator<TestNode>({
          ...loading,
          statement: (stmt) => {
            statements += 1;
            return loading.statement(stmt);
          },
        });
        const files = Array.from({ length: 20 }, (_, i) => `${i}.js`);
        const loaded = files.map((one) =>
          literalOf(
            evaluator.evaluate(target, {
              given: new Map([[passed, text(one)]]),
              givenForOneRun: true,
            }),
          ),
        );
        expect(loaded).toEqual(files.map((one) => `routes/${one}`));
        expect(statements).toBeLessThan(200);
      });
    });
  });

  describe("a lowering whose nodes are fresh objects on every read", () => {
    type Copied = TestNode & { id?: number };
    const ids = new Map<TestNode, number>();
    const idOf = (n: Copied): number => {
      if (n.id !== undefined) {
        return n.id;
      }
      const known = ids.get(n);
      if (known !== undefined) {
        return known;
      }
      ids.set(n, ids.size + 1);
      return ids.size;
    };
    const copy = (n: TestNode): Copied => ({ ...n, id: idOf(n) });
    const copying: Lowering<TestNode> = {
      ...testLowering,
      statement: (n) => {
        const shape = testLowering.statement(n);
        return shape.kind === "branch"
          ? { ...shape, arms: shape.arms.map((arm) => arm.map(copy)) }
          : shape;
      },
      siteOf: (n) => {
        const site = testLowering.siteOf(n);
        return site === null
          ? null
          : { root: copy(site.root), path: site.path.map(copy) };
      },
      functionOf: (n) => {
        const shape = testLowering.functionOf(n);
        return shape === null || !Array.isArray(shape.body)
          ? shape
          : { ...shape, body: shape.body.map(copy) };
      },
      writtenTo: (n) => {
        const written = testLowering.writtenTo(n);
        return written === null ? null : copy(written);
      },
      idOf,
    };

    it("finds the statement path, the memo and a write by id", () => {
      const evaluator = new Evaluator(copying);
      const inArm = op("+", name("x"), lit("/b"));
      const written = name("y", lit("/c"));
      module([
        declare({ x: lit("/a") }),
        branch(name("flag"), [expr(inArm)], []),
        expr(written),
      ]);
      expect(literalOf(force(evaluator.evaluate(inArm)))).toBe("/a/b");
      expect(literalOf(force(evaluator.evaluate(inArm)))).toBe("/a/b");
      expect(literalOf(force(evaluator.evaluate(written)))).toBe("/c");
    });
  });

  describe("a lowering that counts what it reads", () => {
    /** Asks each question in turn, and gives back the names each one followed to where they are written. */
    function followedBy(questions: readonly TestNode[]): string[][] {
      let followed = new Set<unknown>();
      const reads: ReadCounter<unknown[]> = {
        noted: (work) => {
          const outer = followed;
          followed = new Set();
          const value = work();
          const inner = [...followed];
          followed = new Set([...outer, ...inner]);
          return { value, reads: inner };
        },
        again: (kept) => {
          for (const one of kept) {
            followed.add(one);
          }
        },
      };
      const evaluator = new Evaluator<TestNode>({
        ...testLowering,
        writtenTo: (node) => {
          followed.add(testLowering.holeNameOf(node));
          return testLowering.writtenTo(node);
        },
        reads,
      });
      return questions.map((question) => {
        followed = new Set();
        force(evaluator.evaluate(question));
        return [...followed].map(String).sort();
      });
    }

    const status = () => name("OK", lit(200));

    it("counts them again for a second name that leads to the same place", () => {
      const shared = status();
      const [first, second] = [name("ok", shared), name("code", shared)];
      module([expr(first), expr(second)]);
      expect(followedBy([first, second])).toEqual([
        ["OK", "ok"],
        ["OK", "code"],
      ]);
    });

    it("counts them again for a second use of a variable, and for a use after more statements", () => {
      const uses = [name("code"), name("code"), name("both")];
      module([
        declare({ code: status() }),
        expr(uses[0] as TestNode),
        expr(uses[1] as TestNode),
        declare({ both: op("+", name("code"), name("LIMIT", lit(10))) }),
        expr(uses[2] as TestNode),
      ]);
      expect(followedBy(uses)).toEqual([["OK"], ["OK"], ["LIMIT", "OK"]]);
    });

    it("counts them again for a second read of a field", () => {
      const codes = name("CODES", record({ ok: status() }));
      const [first, second] = [member(codes, "ok"), member(codes, "ok")];
      module([expr(first), expr(second)]);
      expect(followedBy([first, second])).toEqual([
        ["CODES", "OK"],
        ["CODES", "OK"],
      ]);
    });

    it("counts them again for a second call of a function", () => {
      const read = fn([], [ret(status())]);
      const calls = [0, 1].map(() => call(null, "read", [], { calls: read }));
      module([read, ...calls.map((one) => expr(one))]);
      expect(followedBy(calls)).toEqual([["OK"], ["OK"]]);
    });
  });

  describe("given values", () => {
    it("takes a given value in place of the expression, through a name", () => {
      const evaluator = new Evaluator(testLowering);
      const made = call(null, "Client", [], { constructs: true });
      const target = name("client");
      module([declare({ client: made }), expr(target)]);
      const given = new Map([[made, text("first")]]);
      expect(literalOf(evaluator.evaluate(target, { given }))).toBe("first");
      // Nothing from the given run was kept for the plain question.
      expect(force(evaluator.evaluate(target)).kind).toBe("hole");
    });

    it("comes back with a record's fields already computed", () => {
      const evaluator = new Evaluator(testLowering);
      const made = call(null, "Client", [], { constructs: true });
      const target = record({ client: name("client") });
      module([declare({ client: made }), fn([], [ret(target)])]);
      const value = evaluator.evaluate(target, {
        given: new Map([[made, text("first")]]),
      });
      expect(value.kind).toBe("record");
      const field = value.kind === "record" ? value.fields.get("client") : null;
      expect(field?.value).toEqual(text("first"));
    });

    it("comes back with a list's items computed, whether or not its length is known", () => {
      const evaluator = new Evaluator(testLowering);
      const made = call(null, "Client", [], { constructs: true });
      const listed = array(name("client"));
      const grown = name("clients");
      module([
        declare({ client: made }),
        fn([], [ret(listed)]),
        declare({ clients: array() }),
        loop([expr(call(name("clients"), "push", [name("client")]))]),
        expr(grown),
      ]);
      const given = new Map([[made, text("first")]]);
      expect(evaluator.evaluate(listed, { given })).toEqual(
        sequence([text("first")]),
      );
      expect(evaluator.evaluate(grown, { given }).kind).toBe("unbounded");
    });

    it("ends for a record that contains itself, and for a value that a row gives without an end", () => {
      const folder = (): Value =>
        recordValue([
          ["name", text("/")],
          ["parent", deferred(folder)],
          ["root", deferred(folder)],
        ]);
      const evaluator = new Evaluator({
        ...testLowering,
        rows: [
          ...(testLowering.rows ?? []),
          onCall("test", "folder", () => folder()),
        ],
      });
      const origin = { module: "test", name: "folder" };
      const target = name("o");
      const made = call(null, "Client", [], { constructs: true });
      module([
        declare({
          o: record({ at: call(null, "folder", [], { origin }), client: made }),
        }),
        assign(member(name("o"), "self"), name("o")),
        expr(target),
      ]);

      const value = evaluator.evaluate(target, {
        given: new Map([[made, text("first")]]),
      });
      const at = recordField(value, "at") ?? hole("at");
      expect(recordField(value, "self")).toEqual(hole("value"));
      expect(literalOf(recordField(at, "name") ?? hole("name"))).toBe("/");
      expect(literalOf(recordField(value, "client") ?? hole("client"))).toBe(
        "first",
      );
    });

    it("binds a call's arguments with the tokens it was given", () => {
      const evaluator = new Evaluator(testLowering);
      const made = call(null, "Client", [], { constructs: true });
      const wrapper = fn(["options"], []);
      const passed = call(
        null,
        "wrapper",
        [record({ client: name("client") })],
        {
          calls: wrapper,
        },
      );
      module([declare({ client: made }), wrapper, expr(passed)]);
      const bound = evaluator.argumentsAt(passed, {
        given: new Map([[made, text("first")]]),
      });
      const options = bound?.get("options");
      expect(
        options?.kind === "record" ? options.fields.get("client")?.value : null,
      ).toEqual(text("first"));
    });
  });

  describe("a row that calls the function it is given", () => {
    /** `list.map(callback)`, null as a whole when one element gives nothing. */
    const mapRow: Row = {
      kind: "method",
      method: "map",
      on: "sequence",
      apply: ({ receiver, returnedBy }) => {
        const list = force(receiver ?? hole("value"));
        const results =
          list.kind === "sequence"
            ? list.items.map(({ value }) => returnedBy?.(0, [value]) ?? null)
            : [null];
        return {
          result: results.includes(null)
            ? hole("nothing returned")
            : sequence(results.map((one) => one ?? hole("value"))),
        };
      },
    };
    const lowering: Lowering<TestNode> = {
      ...testLowering,
      rows: [...(testLowering.rows ?? []), mapRow],
    };

    function asValue(written: TestNode): TestNode {
      written.shape = { kind: "function", node: written };
      return written;
    }

    function mapped(
      callback: TestNode | { spread: TestNode },
      before: Record<string, TestNode> = {},
    ): Value {
      const target = call(array(lit("a"), lit("b")), "map", [callback]);
      module([declare(before), expr(target)]);
      return force(new Evaluator(lowering).evaluate(target));
    }

    const withA = asValue(fn(["one"], op("+", name("one"), lit("!"))));

    it("gives what the function returns for each element", () => {
      expect(mapped(withA)).toEqual(sequence([text("a!"), text("b!")]));
    });

    it("runs a function that has statements", () => {
      const callback = asValue(
        fn(
          ["one"],
          [
            declare({ said: op("+", name("one"), lit("?")) }),
            ret(name("said")),
          ],
        ),
      );
      expect(mapped(callback)).toEqual(sequence([text("a?"), text("b?")]));
    });

    it("lets a function written in the call read the names in sight there", () => {
      const callback = asValue(
        fn(["one"], op("+", name("folder"), name("one"))),
      );
      expect(mapped(callback, { folder: lit("routes/") })).toEqual(
        sequence([text("routes/a"), text("routes/b")]),
      );
    });

    it.each([
      ["a value that isn't a function", lit("no")],
      ["an argument that is spread", { spread: array(lit("no")) }],
      [
        "a function with a loop in it",
        asValue(fn(["one"], [loop([]), ret(name("one"))])),
      ],
    ])("gives nothing for %s", (_what, callback) => {
      expect(mapped(callback)).toEqual(hole("nothing returned"));
    });
  });

  describe("arguments at a call", () => {
    it("binds each parameter the way an inlined call does", () => {
      const evaluator = new Evaluator(testLowering);
      const wrapper = fn(
        [
          positioned("doc", 0),
          {
            ...destructured("nextGen", 1, ["nextGen"]),
            patternDefault: record({}),
          },
        ],
        [],
      );
      const passed = call(
        null,
        "wrapper",
        [lit("Doc"), record({ nextGen: lit(true) })],
        { calls: wrapper },
      );
      const bare = call(null, "wrapper", [lit("Doc")], { calls: wrapper });
      module([wrapper, expr(passed), expr(bare)]);

      const bound = evaluator.argumentsAt(passed);
      expect(literalOf(bound?.get("doc") ?? hole("doc"))).toBe("Doc");
      expect(bound?.get("nextGen")).toEqual(constant(true));
      // `{}` has no nextGen, so the name takes its own default, undefined.
      expect(evaluator.argumentsAt(bare)?.get("nextGen")).toEqual(
        constant(undefined),
      );
    });

    it("reads the caller's arguments with the caller's own parameters bound", () => {
      const evaluator = new Evaluator(testLowering);
      const inner = fn(["flag"], []);
      const forwarded = call(null, "inner", [name("outerFlag")], {
        calls: inner,
      });
      module([inner, fn(["outerFlag"], [expr(forwarded)])]);
      const bound = evaluator.argumentsAt(forwarded, {
        bindings: new Map([["outerFlag", constant(false)]]),
      });
      expect(bound?.get("flag")).toEqual(constant(false));
    });

    it("gives nothing back for a call whose function it cannot see", () => {
      const evaluator = new Evaluator(testLowering);
      const target = call(null, "mystery", [lit("a")]);
      module([expr(target)]);
      expect(evaluator.argumentsAt(target)).toBeNull();
    });
  });
});
