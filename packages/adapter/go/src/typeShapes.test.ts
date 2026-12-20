import { describe, expect, it } from "vitest";

import { parseGo } from "./parser.js";
import {
  listItemsOf,
  literalKindOf,
  shapeOfType,
  writtenShapeOf,
} from "./typeShapes.js";

import type { GoNode } from "./parser.js";

const SOURCE = `package shop

import "time"

type Page[T any] struct {
	Items []T \`json:"items"\`
}

type Node struct {
	Next *Node \`json:"next"\`
}

type Stamp struct {
	At    time.Time     \`json:"at"\`
	Every time.Duration \`json:"every"\`
	Raw   remote.Blob   \`json:"raw"\`
	remote.Base
}

type Line struct {
	Sku   string \`json:"sku"\`
	Count int    \`json:"count,omitempty"\`
}

type Lines []Line

type Tags map[string]int

type Stock map[string]*Line

var (
	generic   Page[int]
	grouped   (int)
	bytes     []byte
	fixed     [3]float64
	byName    map[string]bool
	deep      Node
	stamped   Stamp
	inline    struct{ ID int \`json:"id"\` }

	big       = 1_000
	octal     = 0755
	hex       = 0x1f
	ratio     = 2.5
	yes       = true
	no        = false
	none      = nil
	wrapped   = ("sku")
	raw       = \`plain\`
	negative  = -1
	line      = &Line{Sku: "a-1", Count: 2}
	positional = Line{"a-1", 2}
	tagged    = Tags{"red": 1}
	keyedByInt = map[int]string{1: "one"}
	listed    = []int{4, 5}
	empty     = []string{}
	sized     = [...]string{"x", "y"}
	nested    = Lines{{Sku: "b-2"}}
	stocked   = Stock{"shelf": {Sku: "c-3"}}
	foreign   = remote.H{"id": 7}
	foreignPositional = remote.Pair{1, 2}
	call      = make([]int, 0)
)
`;

interface Parsed {
  /** The type a var spec without a value is declared as. */
  readonly typeOf: (name: string) => GoNode;
  /** The value a var spec writes. */
  readonly valueOf: (name: string) => GoNode;
  readonly resolve: (named: GoNode) => GoNode | null;
}

async function parsed(): Promise<Parsed> {
  const root = (await parseGo(SOURCE)).rootNode;
  const types = new Map<string, GoNode>();
  const vars = new Map<string, GoNode>();
  for (const spec of root.descendantsOfType(["type_spec", "var_spec"])) {
    const name = spec.childForFieldName("name");
    if (name !== null) {
      (spec.type === "type_spec" ? types : vars).set(name.text, spec);
    }
  }
  const spec = (name: string) => {
    const found = vars.get(name);
    if (found === undefined) {
      throw new Error(`no var ${name}`);
    }
    return found;
  };
  return {
    typeOf: (name) => {
      const type = spec(name).childForFieldName("type");
      if (type === null) {
        throw new Error(`${name} has no type`);
      }
      return type;
    },
    valueOf: (name) => {
      const value = spec(name).childForFieldName("value");
      const first = value?.namedChildren[0];
      if (first === undefined) {
        throw new Error(`${name} has no value`);
      }
      return first;
    },
    resolve: (named) =>
      named.type === "type_identifier"
        ? (types.get(named.text)?.childForFieldName("type") ?? null)
        : null,
  };
}

describe("shapeOfType", () => {
  it("reads a generic type through its declaration, and a parenthesized type as the type inside", async () => {
    const go = await parsed();

    expect(shapeOfType(go.typeOf("generic"), go.resolve)).toEqual({
      type: "record",
      properties: {
        items: { type: "array", items: { type: "ref", name: "T" } },
      },
    });
    expect(shapeOfType(go.typeOf("grouped"), go.resolve)).toEqual({
      type: "integer",
    });
  });

  it("writes a byte slice as text, and reads arrays and maps by their elements", async () => {
    const go = await parsed();

    expect(shapeOfType(go.typeOf("bytes"), go.resolve)).toEqual({
      type: "text",
    });
    expect(shapeOfType(go.typeOf("fixed"), go.resolve)).toEqual({
      type: "array",
      items: { type: "number" },
    });
    expect(shapeOfType(go.typeOf("byName"), go.resolve)).toEqual({
      type: "dictionary",
      values: { type: "boolean" },
    });
  });

  it("gives a reference once a type that contains itself is deep enough", async () => {
    const go = await parsed();
    let shape = shapeOfType(go.typeOf("deep"), go.resolve);
    const seen: string[] = [];
    while (shape.type === "record") {
      seen.push("record");
      const next = shape.properties.next;
      shape =
        next?.type === "union"
          ? (next.variants.find((one) => one.type !== "null") ?? {
              type: "unknown",
            })
          : { type: "unknown" };
    }

    expect(seen.length).toBeGreaterThan(1);
    expect(shape).toEqual({ type: "ref", name: "Node" });
  });

  it("knows time.Time and time.Duration, refers to another library type by name, and spreads an embedded one", async () => {
    const go = await parsed();

    expect(shapeOfType(go.typeOf("stamped"), go.resolve)).toEqual({
      type: "record",
      properties: {
        at: { type: "text" },
        every: { type: "integer" },
        raw: { type: "ref", name: "remote.Blob" },
      },
      spreads: [{ sourceText: "remote.Base" }],
    });
  });

  it("reads a struct type written in place", async () => {
    const go = await parsed();

    expect(shapeOfType(go.typeOf("inline"), go.resolve)).toEqual({
      type: "record",
      properties: { id: { type: "integer" } },
    });
  });
});

describe("writtenShapeOf", () => {
  it("reads an integer literal as its number unless it is written in octal or hex", async () => {
    const go = await parsed();
    const shape = (name: string) =>
      writtenShapeOf(go.valueOf(name), go.resolve);

    expect(shape("big")).toEqual({ type: "literal", value: 1000 });
    expect(shape("octal")).toEqual({ type: "integer" });
    expect(shape("hex")).toEqual({ type: "integer" });
    expect(shape("ratio")).toEqual({ type: "number" });
  });

  it("reads booleans, nil, a raw string and a string in parentheses", async () => {
    const go = await parsed();
    const shape = (name: string) =>
      writtenShapeOf(go.valueOf(name), go.resolve);

    expect(shape("yes")).toEqual({ type: "literal", value: true });
    expect(shape("no")).toEqual({ type: "literal", value: false });
    expect(shape("none")).toEqual({ type: "null" });
    expect(shape("raw")).toEqual({ type: "literal", value: "plain" });
    expect(shape("wrapped")).toEqual({ type: "literal", value: "sku" });
    expect(shape("negative")).toEqual({ type: "unknown" });
    expect(shape("call")).toEqual({ type: "unknown" });
  });

  it("gives a struct literal's fields the values it writes, through &", async () => {
    const go = await parsed();

    expect(writtenShapeOf(go.valueOf("line"), go.resolve)).toEqual({
      type: "record",
      properties: {
        sku: { type: "literal", value: "a-1" },
        count: {
          type: "union",
          variants: [{ type: "literal", value: 2 }, { type: "undefined" }],
        },
      },
    });
  });

  it("reads a field written by position from its type", async () => {
    const go = await parsed();

    expect(writtenShapeOf(go.valueOf("positional"), go.resolve)).toEqual({
      type: "record",
      properties: {
        sku: { type: "text" },
        count: {
          type: "union",
          variants: [{ type: "integer" }, { type: "undefined" }],
        },
      },
    });
  });

  it("reads a map literal with string keys as a record, and one with other keys by its type", async () => {
    const go = await parsed();

    expect(writtenShapeOf(go.valueOf("tagged"), go.resolve)).toEqual({
      type: "record",
      properties: { red: { type: "literal", value: 1 } },
    });
    expect(writtenShapeOf(go.valueOf("keyedByInt"), go.resolve)).toEqual({
      type: "dictionary",
      values: { type: "text" },
    });
  });

  it("reads a list by its first item, or by its element type when it writes none", async () => {
    const go = await parsed();
    const shape = (name: string) =>
      writtenShapeOf(go.valueOf(name), go.resolve);

    expect(shape("listed")).toEqual({
      type: "array",
      items: { type: "literal", value: 4 },
    });
    expect(shape("empty")).toEqual({ type: "array", items: { type: "text" } });
    expect(shape("sized")).toEqual({
      type: "array",
      items: { type: "literal", value: "x" },
    });
  });

  it("reads an item written without its type through the named list or map type around it", async () => {
    const go = await parsed();
    const line = (sku: string) => ({
      type: "record",
      properties: {
        sku: { type: "literal", value: sku },
        count: {
          type: "union",
          variants: [{ type: "integer" }, { type: "undefined" }],
        },
      },
    });

    expect(writtenShapeOf(go.valueOf("nested"), go.resolve)).toEqual({
      type: "array",
      items: line("b-2"),
    });
    expect(writtenShapeOf(go.valueOf("stocked"), go.resolve)).toEqual({
      type: "record",
      properties: { shelf: line("c-3") },
    });
  });

  it("reads a library type's literal by its string keys, else as a reference", async () => {
    const go = await parsed();

    expect(writtenShapeOf(go.valueOf("foreign"), go.resolve)).toEqual({
      type: "record",
      properties: { id: { type: "literal", value: 7 } },
    });
    expect(writtenShapeOf(go.valueOf("foreignPositional"), go.resolve)).toEqual(
      {
        type: "ref",
        name: "remote.Pair",
      },
    );
  });
});

describe("literalKindOf and listItemsOf", () => {
  it("tells objects from lists, through & and a named type", async () => {
    const go = await parsed();
    const kind = (name: string) => literalKindOf(go.valueOf(name), go.resolve);

    expect(kind("line")).toBe("object");
    expect(kind("tagged")).toBe("object");
    expect(kind("listed")).toBe("list");
    expect(kind("sized")).toBe("list");
    expect(kind("nested")).toBe("list");
    expect(kind("wrapped")).toBeNull();
    expect(kind("call")).toBeNull();
  });

  it("reads a library type's literal as an object only when every element has a key", async () => {
    const go = await parsed();

    expect(literalKindOf(go.valueOf("foreign"), go.resolve)).toBe("object");
    expect(
      literalKindOf(go.valueOf("foreignPositional"), go.resolve),
    ).toBeNull();
  });

  it("lists the items a list literal writes, and nothing for any other value", async () => {
    const go = await parsed();

    expect(listItemsOf(go.valueOf("sized"), go.resolve)).toEqual([
      '"x"',
      '"y"',
    ]);
    expect(listItemsOf(go.valueOf("listed"), go.resolve)).toEqual(["4", "5"]);
    expect(listItemsOf(go.valueOf("tagged"), go.resolve)).toBeNull();
    expect(listItemsOf(go.valueOf("big"), go.resolve)).toBeNull();
  });
});
