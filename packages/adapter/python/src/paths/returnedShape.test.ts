import { describe, expect, it } from "vitest";

import { parsePython } from "../parser.js";
import { returnedBodyShape, writtenShapeOf } from "./returnedShape.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { PyNode } from "../parser.js";

/** The last statement of a function whose body is these lines. */
async function lastStatementOf(lines: readonly string[]): Promise<PyNode> {
  const body = lines.map((line) => `    ${line}`).join("\n");
  const tree = await parsePython(`def f():\n${body}\n`);
  const fn = tree.rootNode.namedChildren[0] as PyNode;
  return fn.childForFieldName("body")?.namedChildren.at(-1) as PyNode;
}

/** The body the last line of a function returns, read with no facts. */
async function bodyOf(...lines: string[]): Promise<TypeShape | null> {
  return returnedBodyShape(await lastStatementOf(lines), undefined);
}

/** The shape of what one return writes, read without following any name. */
async function writtenOf(source: string): Promise<TypeShape> {
  const statement = await lastStatementOf([`return ${source}`]);
  return writtenShapeOf(statement.namedChildren[0] as PyNode);
}

const literal = (value: string | number | boolean): TypeShape => ({
  type: "literal",
  value,
});

const record = (properties: Record<string, TypeShape>): TypeShape => ({
  type: "record",
  properties,
});

const OPEN = { sourceText: "..." };
const UNKNOWN: TypeShape = { type: "unknown" };

describe("the body a return writes", () => {
  it("reads a dict of literals as a record", async () => {
    expect(await bodyOf('return {"error": "nope"}')).toEqual(
      record({ error: literal("nope") }),
    );
  });

  it("takes the body off a returned tuple and leaves the status", async () => {
    expect(await bodyOf('return {"a": 1}, 201')).toEqual(
      record({ a: literal(1) }),
    );
  });

  it("reads a local by what its writes leave where the return reads it", async () => {
    expect(
      await bodyOf(
        'status = "pending"',
        "if paid():",
        '    status = "done"',
        'return {"status": status}',
      ),
    ).toEqual(
      record({
        status: {
          type: "union",
          variants: [literal("done"), literal("pending")],
        },
      }),
    );
  });

  it("reads a returned name as the dict it was set to, as it was then", async () => {
    expect(
      await bodyOf(
        'status = "pending"',
        'answer = {"status": status}',
        'status = "done"',
        "return answer",
      ),
    ).toEqual(record({ status: literal("pending") }));
  });

  it("gives a name it can't settle no type, and never one called after it", async () => {
    expect(await bodyOf('return {"id": order_id}')).toEqual(
      record({ id: UNKNOWN }),
    );
    expect(await bodyOf("return order")).toBeNull();
  });

  it("leaves a name a loop writes unread", async () => {
    expect(
      await bodyOf(
        "total = 0",
        "for _ in parts():",
        "    total += 1",
        'return {"total": total}',
      ),
    ).toEqual(record({ total: UNKNOWN }));
  });

  it("leaves a dict open when the function changes it after it is written", async () => {
    expect(await bodyOf('d = {"a": 1}', "d.update(b=2)", "return d")).toEqual({
      type: "record",
      properties: {
        a: { type: "union", variants: [UNKNOWN, { type: "undefined" }] },
      },
      spreads: [OPEN],
    });
  });

  it("reads a nested dict as a nested record", async () => {
    expect(await bodyOf('return {"user": {"name": "ada"}}')).toEqual(
      record({ user: record({ name: literal("ada") }) }),
    );
  });

  it("reads a list by every element in it", async () => {
    expect(await bodyOf('return ["a", 1]')).toEqual({
      type: "array",
      items: { type: "union", variants: [literal("a"), literal(1)] },
    });
  });

  it("leaves a dict open where a key isn't written out", async () => {
    for (const source of [
      "return {key: value}",
      'return {f"{prefix}_id": 1}',
    ]) {
      expect(await bodyOf(source), source).toEqual({
        type: "record",
        properties: {},
        spreads: [OPEN],
      });
    }
    expect(await bodyOf('return {**defaults, "a": 1}')).toEqual({
      type: "record",
      properties: { a: literal(1) },
      spreads: [OPEN],
    });
  });

  it("claims nothing for a call it has not followed, or for a bare return", async () => {
    expect(await bodyOf("return build()")).toBeNull();
    expect(await bodyOf("return")).toBeNull();
  });

  it("reads the scalars a body can be written as", async () => {
    const cases: [string, TypeShape][] = [
      ["None", { type: "null" }],
      ["True", literal(true)],
      ["1.5", literal(1.5)],
      ["7", literal(7)],
    ];
    for (const [source, expected] of cases) {
      expect(await bodyOf(`return ${source}`), source).toEqual(expected);
    }
  });

  it("reads a string as the value it writes, whatever its prefix and quotes", async () => {
    const cases: [string, string][] = [
      ['"ok"', "ok"],
      ['b"ok"', "ok"],
      ['r"\\d+"', "\\d+"],
      ['u"ok"', "ok"],
      ['rb"ok"', "ok"],
      ['"""ok"""', "ok"],
      ["'''ok'''", "ok"],
      ['f"ok"', "ok"],
      ['"a\\nb"', "a\nb"],
      ['"a" "b"', "ab"],
    ];
    for (const [source, value] of cases) {
      expect(await bodyOf(`return ${source}`), source).toEqual(literal(value));
    }
  });

  it("reads an f-string that interpolates a value as text", async () => {
    for (const source of ['f"user {id}"', '"user " f"{id}"']) {
      expect(await bodyOf(`return ${source}`), source).toEqual({
        type: "text",
      });
    }
  });

  it("reads a key by the value it writes, whatever its prefix and quotes", async () => {
    expect(await bodyOf('return {"""a""": 1, u"b": 2, "c" "d": 3}')).toEqual(
      record({ a: literal(1), b: literal(2), cd: literal(3) }),
    );
  });

  it("reads a returned tuple with nothing in it as an empty list", async () => {
    expect(await bodyOf("return ()")).toEqual({
      type: "array",
      items: UNKNOWN,
    });
  });
});

describe("the shape a value is written as", () => {
  it("reads the scalars a value can be written as", async () => {
    const cases: [string, TypeShape][] = [
      ["None", { type: "null" }],
      ["True", { type: "boolean" }],
      ["1.5", { type: "number" }],
      ["7", literal(7)],
      ['f"user {id}"', { type: "text" }],
    ];
    for (const [source, expected] of cases) {
      expect(await writtenOf(source), source).toEqual(expected);
    }
  });

  it("gives a name no type, and never one called after it", async () => {
    expect(await writtenOf("order")).toEqual(UNKNOWN);
    expect(await writtenOf('{"id": order.id}')).toEqual(
      record({ id: UNKNOWN }),
    );
  });

  it("reads a dict with string keys as a record, and any other dict as a dictionary", async () => {
    expect(await writtenOf('{"a": 1}')).toEqual(record({ a: literal(1) }));
    for (const source of ["{key: 1}", '{**defaults, "a": 1}', "{}"]) {
      expect(await writtenOf(source), source).toEqual({
        type: "dictionary",
        values: UNKNOWN,
      });
    }
  });

  it("reads a list by the shape of its first element", async () => {
    expect(await writtenOf('["a", 1]')).toEqual({
      type: "array",
      items: literal("a"),
    });
    expect(await writtenOf("[]")).toEqual({ type: "array", items: UNKNOWN });
  });

  it("stops at a depth rather than following a value forever", async () => {
    const nested = '{"a": {"b": {"c": {"d": {"e": {"f": {"g": "deep"}}}}}}}';
    expect(JSON.stringify(await writtenOf(nested))).toContain("unknown");
  });
});
