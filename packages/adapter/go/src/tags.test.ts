import { describe, expect, it } from "vitest";

import { parseGo } from "./parser.js";
import {
  fieldReadAt,
  jsonFieldsOf,
  jsonTagOf,
  lookupStructTag,
  parseStructTag,
  taggedPathsOf,
} from "./tags.js";

import type { GoNode } from "./parser.js";

describe("parseStructTag", () => {
  it("reads each pair in order, and the first pair with a key wins", () => {
    const pairs = parseStructTag(
      'json:"id,omitempty" binding:"required" json:"other"',
    );

    expect(pairs.map((pair) => pair.key)).toEqual(["json", "binding", "json"]);
    expect(lookupStructTag(pairs, "json")).toBe("id,omitempty");
    expect(lookupStructTag(pairs, "binding")).toBe("required");
  });

  it("decodes an escaped quote in a value", () => {
    expect(
      lookupStructTag(parseStructTag(String.raw`json:"a\"b"`), "json"),
    ).toBe('a"b');
  });

  it("stops at a pair written wrong, so a key after it is not found", () => {
    const pairs = parseStructTag('json:"a" loose binding:"x"');

    expect(lookupStructTag(pairs, "json")).toBe("a");
    expect(lookupStructTag(pairs, "binding")).toBeNull();
    expect(parseStructTag("json:a")).toEqual([]);
  });
});

describe("jsonTagOf", () => {
  it("reads the name and the options", () => {
    expect(jsonTagOf("total,omitempty,string")).toEqual({
      name: "total",
      skip: false,
      omitEmpty: true,
      omitZero: false,
      asString: true,
    });
    expect(jsonTagOf(",omitzero").name).toBeNull();
    expect(jsonTagOf(",omitzero").omitZero).toBe(true);
  });

  it("skips on - alone, and names the field - when a comma follows", () => {
    expect(jsonTagOf("-").skip).toBe(true);
    expect(jsonTagOf("-,")).toMatchObject({ name: "-", skip: false });
  });

  it("uses the field's own name when the written name has a character JSON names cannot", () => {
    expect(jsonTagOf(String.raw`a\b`).name).toBeNull();
  });
});

const TYPES = `package shop

type ID int64

type Name string

type Base struct {
	ID      int \`json:"id"\`
	Created string
}

type Audit struct {
	By string \`json:"by"\`
}

type Order struct {
	*Base
	Audit \`json:"audit"\`
	Name
	Total  int    \`json:"total,omitempty,string"\`
	Note   string \`json:"-"\`
	Dash   string \`json:"-,"\`
	secret string
	Ref    *ID      \`json:"ref,string"\`
	Items  []int    \`json:",omitempty"\`
	Labels []string \`json:"labels,string"\`
	external.Model
}

type Left struct{ X int }

type Right struct{ X int }

type Tagged struct {
	X int \`json:"X"\`
}

type Both struct {
	Left
	Right
}

type Outer struct {
	Left
	X int
}

type Prefers struct {
	Right
	Tagged
}

type WrapLeft struct{ Left }

type WrapAgain struct{ Left }

type Twice struct {
	WrapLeft
	WrapAgain
}
`;

/** Each struct a file declares, by name, and a resolver over the file's type declarations. */
async function declared(source: string): Promise<{
  struct: (name: string) => GoNode;
  resolve: (named: GoNode) => GoNode | null;
}> {
  const root = (await parseGo(source)).rootNode;
  const specs = new Map<string, GoNode>();
  for (const declaration of root.namedChildren) {
    for (const spec of declaration.namedChildren) {
      const name = spec.childForFieldName("name");
      const type = spec.childForFieldName("type");
      if (spec.type === "type_spec" && name !== null && type !== null) {
        specs.set(name.text, type);
      }
    }
  }
  return {
    struct: (name) => {
      const found = specs.get(name);
      if (found === undefined) {
        throw new Error(`no type ${name}`);
      }
      return found;
    },
    resolve: (named) =>
      named.type === "type_identifier" ? (specs.get(named.text) ?? null) : null,
  };
}

describe("jsonFieldsOf", () => {
  it("flattens an untagged embedded struct, and keeps a tagged one as a field", async () => {
    const types = await declared(TYPES);
    const { fields, unresolved } = jsonFieldsOf(
      types.struct("Order"),
      types.resolve,
    );

    expect(
      fields.map((field) => [field.name, field.tagged, field.path.join(".")]),
    ).toEqual([
      ["id", true, "Base.ID"],
      ["Created", false, "Base.Created"],
      ["audit", true, "Audit"],
      ["Name", false, "Name"],
      ["total", true, "Total"],
      ["-", true, "Dash"],
      ["ref", true, "Ref"],
      ["Items", false, "Items"],
      ["labels", true, "Labels"],
    ]);
    expect(unresolved.map((type) => type.text)).toEqual(["external.Model"]);
  });

  it("gives the JSON keys of the members a selector reads, with or without the embedded struct", async () => {
    const types = await declared(TYPES);
    const keys = (...members: string[]) =>
      fieldReadAt(types.struct("Order"), members, types.resolve).keys;

    expect(keys("ID")).toEqual(["id"]);
    expect(keys("Base", "ID")).toEqual(["id"]);
    expect(keys("Base")).toEqual([]);
    expect(keys("Total", "String")).toEqual(["total"]);
    expect(keys("Created")).toEqual([]);
    expect(keys("Missing")).toEqual([]);
  });

  it("gives the type a selector has, and none where the keys end before it", async () => {
    const types = await declared(TYPES);
    const typeAt = (...members: string[]) =>
      fieldReadAt(types.struct("Order"), members, types.resolve).type?.text;

    expect(typeAt("Audit")).toBe("Audit");
    expect(typeAt("Labels")).toBe("[]string");
    expect(typeAt("Labels", "0")).toBeUndefined();
    expect(typeAt("Created")).toBeUndefined();
  });

  it("lists the path of every tagged field, and ends in a struct that has a pointer to its own type", async () => {
    const types = await declared(TYPES);
    const tree = await declared(
      'package shop\n\ntype Node struct {\n\tID int `json:"id"`\n\tNext *Node `json:"next"`\n}\n',
    );
    const paths = (from: typeof types, name: string) =>
      taggedPathsOf(from.struct(name), from.resolve).map((path) =>
        path.join("."),
      );

    expect(paths(types, "Order")).toEqual([
      "id",
      "audit",
      "audit.by",
      "total",
      "-",
      "ref",
      "labels",
    ]);
    expect(paths(tree, "Node").at(-1)).toBe("next.next.next.next");
  });

  it("applies ,string only to a bool, a number or a string", async () => {
    const types = await declared(TYPES);
    const { fields } = jsonFieldsOf(types.struct("Order"), types.resolve);
    const quoted = (name: string) =>
      fields.find((field) => field.name === name)?.quoted;

    expect(quoted("total")).toBe(true);
    expect(quoted("ref")).toBe(true);
    expect(quoted("labels")).toBe(false);
    expect(fields.find((field) => field.name === "total")?.omitEmpty).toBe(
      true,
    );
  });

  it("keeps every pair of a field's tag for a pack to read", async () => {
    const types = await declared(
      'package shop\n\ntype Login struct {\n\tUser string `json:"user" binding:"required"`\n}\n',
    );
    const [user] = jsonFieldsOf(types.struct("Login"), types.resolve).fields;

    expect(user?.tag.map((pair) => pair.key)).toEqual(["json", "binding"]);
  });

  it("drops a name two fields claim equally, and keeps the shallower or the tagged one", async () => {
    const types = await declared(TYPES);
    const names = (struct: string) =>
      jsonFieldsOf(types.struct(struct), types.resolve).fields.map((field) =>
        field.path.join("."),
      );

    expect(names("Both")).toEqual([]);
    expect(names("Outer")).toEqual(["X"]);
    expect(names("Prefers")).toEqual(["Tagged.X"]);
    expect(names("Twice")).toEqual([]);
  });

  it("reads a struct embedded again deeper down only where it is shallowest", async () => {
    const types = await declared(`package shop

type Inner struct{ Y int }

type Mid struct{ Inner }

type Shallow struct {
	Mid
	Inner
}
`);
    const { fields } = jsonFieldsOf(types.struct("Shallow"), types.resolve);

    expect(fields.map((field) => field.path.join("."))).toEqual(["Inner.Y"]);
  });

  it("reads a parenthesized type, and gives up on a type defined through itself", async () => {
    const types = await declared(`package shop

type Loop Again

type Again Loop

type Counts struct {
	Total (int) \`json:"total,string"\`
	Spin  Loop  \`json:"spin,string"\`
}
`);
    const { fields } = jsonFieldsOf(types.struct("Counts"), types.resolve);
    const quoted = (name: string) =>
      fields.find((field) => field.name === name)?.quoted;

    expect(quoted("total")).toBe(true);
    expect(quoted("spin")).toBe(false);
  });
});
