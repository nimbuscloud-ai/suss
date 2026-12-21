import { beforeAll, describe, expect, it } from "vitest";

import { parseRustSync, preloadRustGrammar } from "./parser.js";
import { serdeShapes } from "./serde.js";

import type { TypeShape } from "@suss/behavioral-ir";
import type { RustNode } from "./parser.js";
import type { SerdeShapes } from "./serde.js";

beforeAll(async () => {
  await preloadRustGrammar();
});

const TYPES: ReadonlySet<string> = new Set(["struct_item", "enum_item"]);

/** The shapes of the last type in a source, flattening into the others in it. */
function shapesOf(lines: readonly string[]): SerdeShapes | null {
  const root = parseRustSync(`${lines.join("\n")}\n`).rootNode;
  const types = root.namedChildren.filter((node) => TYPES.has(node.type));
  const named = new Map<string, RustNode>(
    types.map((item) => [item.childForFieldName("name")?.text ?? "", item]),
  );
  const last = types.at(-1);
  if (last === undefined) {
    throw new Error("no type in the source");
  }
  return serdeShapes(last, (type) => named.get(type.text) ?? null);
}

const TEXT: TypeShape = { type: "text" };
const INTEGER: TypeShape = { type: "integer" };
const NULL: TypeShape = { type: "null" };
const ABSENT: TypeShape = { type: "undefined" };

function union(...variants: TypeShape[]): TypeShape {
  return { type: "union", variants };
}

function record(
  properties: Record<string, TypeShape>,
  more: Partial<Extract<TypeShape, { type: "record" }>> = {},
): TypeShape {
  return { type: "record", properties, ...more };
}

describe("field names", () => {
  it.each([
    ["lowercase", "pickup_window"],
    ["snake_case", "pickup_window"],
    ["UPPERCASE", "PICKUP_WINDOW"],
    ["SCREAMING_SNAKE_CASE", "PICKUP_WINDOW"],
    ["PascalCase", "PickupWindow"],
    ["camelCase", "pickupWindow"],
    ["kebab-case", "pickup-window"],
    ["SCREAMING-KEBAB-CASE", "PICKUP-WINDOW"],
  ])("renames a field with rename_all = %s", (rule, key) => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      `#[serde(rename_all = "${rule}")]`,
      "struct Slot { pickup_window: u8 }",
    ]);
    expect(shapes?.serialized).toEqual(record({ [key]: INTEGER }));
  });

  it.each([
    ["lowercase", "intransit"],
    ["snake_case", "in_transit"],
    ["UPPERCASE", "INTRANSIT"],
    ["SCREAMING_SNAKE_CASE", "IN_TRANSIT"],
    ["PascalCase", "InTransit"],
    ["camelCase", "inTransit"],
    ["kebab-case", "in-transit"],
    ["SCREAMING-KEBAB-CASE", "IN-TRANSIT"],
  ])("renames a variant with rename_all = %s", (rule, value) => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      `#[serde(rename_all = "${rule}")]`,
      "enum Leg { InTransit }",
    ]);
    expect(shapes?.serialized).toEqual({ type: "literal", value });
  });

  it("leaves a type unknown under a rename_all rule serde doesn't have", () => {
    for (const item of ["struct Slot { at: u8 }", "enum Leg { Air }"]) {
      const shapes = shapesOf([
        "#[derive(Serialize)]",
        '#[serde(rename_all = "Train-Case")]',
        item,
      ]);
      expect(shapes?.serialized).toEqual({ type: "unknown" });
    }
  });

  it("renames each direction on its own, and strips r# from a raw name", () => {
    const shapes = shapesOf([
      "#[derive(Serialize, Deserialize)]",
      '#[serde(rename_all(serialize = "camelCase"))]',
      "struct Slot {",
      '  #[serde(rename(deserialize = "slot_kind"))]',
      "  r#type: u8,",
      "  pickup_window: u8,",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(
      record({ type: INTEGER, pickupWindow: INTEGER }),
    );
    expect(shapes?.deserialized).toEqual(
      record({ slot_kind: INTEGER, pickup_window: INTEGER }),
    );
  });

  it("reads past a comment written inside the attribute", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Slot {",
      "  #[serde(",
      "    // the old clients send this name",
      '    rename = "window"',
      "  )]",
      "  pickup_window: u8,",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(record({ window: INTEGER }));
    expect(shapes?.unread).toEqual([]);
  });
});

describe("fields that may be missing", () => {
  const SOURCE = [
    "#[derive(Serialize, Deserialize)]",
    "struct Parcel {",
    '  #[serde(alias = "mass")]',
    "  weight: u32,",
    "  note: Option<String>,",
    '  #[serde(default, skip_serializing_if = "Vec::is_empty")]',
    "  tags: Vec<String>,",
    "  #[serde(skip)]",
    "  cache: Cache,",
    "  #[serde(skip_deserializing)]",
    "  checksum: u64,",
    "}",
  ];

  it("lets a deserialized field be missing with a default or an Option, and read under an alias", () => {
    expect(shapesOf(SOURCE)?.deserialized).toEqual(
      record(
        {
          weight: union(INTEGER, ABSENT),
          mass: union(INTEGER, ABSENT),
          note: union(TEXT, NULL, ABSENT),
          tags: union({ type: "array", items: TEXT }, ABSENT),
        },
        { requiredAnyOf: [{ keys: ["weight", "mass"] }] },
      ),
    );
  });

  it("writes an Option as null and leaves a field out only with skip_serializing_if", () => {
    expect(shapesOf(SOURCE)?.serialized).toEqual(
      record({
        weight: INTEGER,
        note: union(TEXT, NULL),
        tags: union({ type: "array", items: TEXT }, ABSENT),
        checksum: INTEGER,
      }),
    );
  });

  it("lets every field be missing under a container default", () => {
    const shapes = shapesOf([
      "#[derive(Deserialize)]",
      "#[serde(default)]",
      "struct Limits { max: u32 }",
    ]);
    expect(shapes?.deserialized).toEqual(
      record({ max: union(INTEGER, ABSENT) }),
    );
  });
});

describe("flatten", () => {
  it("takes the fields of a type it can find into the record", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Audit { created_at: i64 }",
      "#[derive(Serialize)]",
      "struct Parcel { id: u64, #[serde(flatten)] audit: Audit }",
    ]);
    expect(shapes?.serialized).toEqual(
      record({ id: INTEGER, created_at: INTEGER }),
    );
  });

  it("lets each field of a flattened Option be missing, both ways", () => {
    const shapes = shapesOf([
      "#[derive(Serialize, Deserialize)]",
      'struct Audit { created_at: i64, #[serde(alias = "by")] actor: String }',
      "#[derive(Serialize, Deserialize)]",
      "struct Parcel { id: u64, #[serde(flatten)] audit: Option<Audit> }",
    ]);
    const missing = (shape: TypeShape): TypeShape => union(shape, ABSENT);
    expect(shapes?.serialized).toEqual(
      record({
        id: INTEGER,
        created_at: missing(INTEGER),
        actor: missing(TEXT),
      }),
    );
    expect(shapes?.deserialized).toEqual(
      record({
        id: INTEGER,
        created_at: missing(INTEGER),
        actor: missing(TEXT),
        by: missing(TEXT),
      }),
    );
  });

  it("adds a spread when it isn't given a way to find types", () => {
    const root = parseRustSync(
      "#[derive(Serialize)]\nstruct Parcel { id: u64, #[serde(flatten)] audit: Audit }\n",
    ).rootNode;
    const item = root.namedChildren.find((node) => node.type === "struct_item");
    expect(item && serdeShapes(item)?.serialized).toEqual(
      record({ id: INTEGER }, { spreads: [{ sourceText: "Audit" }] }),
    );
  });

  it("adds a spread for a type it can't find", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Parcel { id: u64, #[serde(flatten)] extra: HashMap<String, Value> }",
    ]);
    expect(shapes?.serialized).toEqual(
      record(
        { id: INTEGER },
        { spreads: [{ sourceText: "HashMap<String, Value>" }] },
      ),
    );
  });
});

describe("attributes the reader doesn't handle", () => {
  it.each([
    [
      "an internal tag",
      '#[serde(tag = "kind")]',
      "enum Leg { Air, Sea }",
      "tag",
    ],
    ["no tag", "#[serde(untagged)]", "enum Leg { Air, Sea }", "untagged"],
    ["serde_with", "#[serde_as]", "struct Leg { at: u8 }", "serde_as"],
    [
      "a field read by a function",
      "",
      'struct Leg { #[serde(with = "stamp")] at: u8 }',
      "with",
    ],
  ])(
    "leaves a type with %s unknown, and says which attribute",
    (_what, attribute, item, unread) => {
      const shapes = shapesOf(["#[derive(Serialize)]", attribute, item]);
      expect(shapes?.serialized).toEqual({ type: "unknown" });
      expect(shapes?.unread).toEqual([unread]);
    },
  );

  it("leaves a type unknown for a serde attribute it can't read the words of", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      '#[serde = "wire"]',
      "struct Leg {",
      '  #[serde(rename(sideways = "x"))]',
      "  at: u8,",
      "}",
    ]);
    expect(shapes?.serialized).toEqual({ type: "unknown" });
    expect(shapes?.unread).toEqual(["serde", 'rename(sideways = "x")']);
  });

  it.each([
    ["rename = 7", "rename = 7"],
    ["rename(serialize = 7)", "rename(serialize = 7)"],
  ])(
    "leaves a type unknown when a serde word's value isn't a string, as in %s",
    (written, unread) => {
      const shapes = shapesOf([
        "#[derive(Serialize)]",
        `struct Leg { #[serde(${written})] at: u8 }`,
      ]);
      expect(shapes?.serialized).toEqual({ type: "unknown" });
      expect(shapes?.unread).toEqual([unread]);
    },
  );
});

describe("type forms", () => {
  it("reads a newtype and a transparent struct as their field, and a unit struct as null", () => {
    expect(
      shapesOf(["#[derive(Serialize)]", "struct Code(String);"])?.serialized,
    ).toEqual(TEXT);
    expect(
      shapesOf([
        "#[derive(Serialize)]",
        "#[serde(transparent)]",
        "struct Code { value: u16 }",
      ])?.serialized,
    ).toEqual(INTEGER);
    expect(
      shapesOf(["#[derive(Serialize)]", "struct Marker;"])?.serialized,
    ).toEqual(NULL);
  });

  it("reads a transparent tuple struct as its field, and a transparent struct with two fields as unknown", () => {
    expect(
      shapesOf([
        "#[derive(Serialize)]",
        "#[serde(transparent)]",
        "struct Code(u16);",
      ])?.serialized,
    ).toEqual(INTEGER);
    expect(
      shapesOf([
        "#[derive(Serialize)]",
        "#[serde(transparent)]",
        "struct Code { value: u16, check: u8 }",
      ])?.serialized,
    ).toEqual({ type: "unknown" });
  });

  it("leaves a tuple struct with more than one field unknown", () => {
    expect(
      shapesOf(["#[derive(Serialize)]", "struct Span(u32, u32);"])?.serialized,
    ).toEqual({ type: "unknown" });
  });

  it("reads a type from another crate, and a generic type it doesn't know, as a reference to it", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Booking {",
      "  at: chrono::DateTime<Utc>,",
      "  id: uuid::Uuid,",
      "  stops: Page<Stop>,",
      "  window: timing::Option<u8>,",
      "  span: (u32, u32),",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(
      record({
        at: { type: "ref", name: "DateTime" },
        id: { type: "ref", name: "Uuid" },
        stops: { type: "ref", name: "Page" },
        window: { type: "ref", name: "Option" },
        span: { type: "unknown" },
      }),
    );
  });

  it("renames a struct variant's fields by the variant's own rename_all over the enum's", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      '#[serde(rename_all_fields = "camelCase")]',
      "enum Leg {",
      '  #[serde(rename_all = "SCREAMING_SNAKE_CASE")] Rerouted { new_depot: String },',
      "  Held { held_by: String },",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(
      union(
        record({ Rerouted: record({ NEW_DEPOT: TEXT }) }),
        record({ Held: record({ heldBy: TEXT }) }),
      ),
    );
  });

  it("adds a spread for a flattened type that isn't a struct or an enum", () => {
    const root = parseRustSync(
      [
        "type Extra = HashMap<String, String>;",
        "#[derive(Serialize)]",
        "struct Parcel { id: u64, #[serde(flatten)] extra: Extra }",
        "",
      ].join("\n"),
    ).rootNode;
    const itemOf = (type: string): RustNode | null =>
      root.namedChildren.find((node) => node.type === type) ?? null;
    const item = itemOf("struct_item");
    const shapes =
      item === null ? null : serdeShapes(item, () => itemOf("type_item"));
    expect(shapes?.serialized).toEqual(
      record({ id: INTEGER }, { spreads: [{ sourceText: "Extra" }] }),
    );
  });

  it("reads an enum as externally tagged, renaming its variants", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      '#[serde(rename_all = "snake_case", rename_all_fields = "camelCase")]',
      "enum Leg {",
      "  InTransit,",
      '  #[serde(rename = "held")] OnHold,',
      "  Delayed(u32),",
      "  Rerouted { new_depot: String },",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(
      union(
        { type: "literal", value: "in_transit" },
        { type: "literal", value: "held" },
        record({ delayed: INTEGER }),
        record({ rerouted: record({ newDepot: TEXT }) }),
      ),
    );
  });

  it("leaves out a skipped variant", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "enum Leg { Air, #[serde(skip)] Hidden }",
    ]);
    expect(shapes?.serialized).toEqual({ type: "literal", value: "Air" });
  });

  it("reads arrays and slices as lists, and () as null", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Pallet<'a> { slots: [u8; 4], labels: &'a [String], marker: () }",
    ]);
    expect(shapes?.serialized).toEqual(
      record({
        slots: { type: "array", items: INTEGER },
        labels: { type: "array", items: TEXT },
        marker: NULL,
      }),
    );
  });

  it("reads standard containers, references, and type parameters as unknown", () => {
    const shapes = shapesOf([
      "#[derive(Serialize)]",
      "struct Manifest<'a, T> {",
      "  stops: Vec<Option<&'a str>>,",
      "  rates: std::collections::BTreeMap<String, f64>,",
      "  owner: Box<Owner>,",
      "  payload: T,",
      "  raw: serde_json::Value,",
      "}",
    ]);
    expect(shapes?.serialized).toEqual(
      record({
        stops: { type: "array", items: union(TEXT, NULL) },
        rates: { type: "dictionary", values: { type: "number" } },
        owner: { type: "ref", name: "Owner" },
        payload: { type: "unknown" },
        raw: { type: "unknown" },
      }),
    );
  });

  it("reads a derive written in cfg_attr, and nothing for a type serde doesn't derive", () => {
    expect(
      shapesOf([
        '#[cfg_attr(feature = "wire", derive(Deserialize))]',
        "struct Stop { id: u8 }",
      ])?.deserialized,
    ).toEqual(record({ id: INTEGER }));
    expect(shapesOf(["#[derive(Debug)]", "struct Stop { id: u8 }"])).toBeNull();
  });
});
