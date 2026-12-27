/**
 * Turns an evaluated value into the type shape a response body is
 * compared by.
 *
 * A language with no declared types, such as Ruby, writes a JSON body
 * as a hash, and the evaluator is what reads that hash wherever it was
 * built. This module writes down what the value says about its
 * structure. A key the source wrote becomes a property, a literal stays
 * a literal, and anything the evaluator left as a hole becomes
 * `unknown`, so the checker treats it as unread rather than empty.
 */

import { withSecrets } from "@suss/behavioral-ir";

import { force, literalsOf, secretsIn, takenOverUnread } from "./value.js";

import type { TypeShape } from "@suss/ir-core";
import type { Constant, Item, Value } from "./value.js";

/** More literal strings than this become text, as a declared union would. */
const LITERAL_CAP = 8;

/**
 * A record the evaluator left open may have keys it could not see. The
 * checker reads a spread as "may have any field", so an open record
 * gets one, without source text to point at.
 */
const UNSEEN_KEYS = { sourceText: "..." };

const UNKNOWN: TypeShape = { type: "unknown" };

function unionOf(shapes: readonly TypeShape[]): TypeShape {
  const distinct = new Map<string, TypeShape>();
  for (const shape of shapes) {
    distinct.set(JSON.stringify(shape), shape);
  }
  const variants = [...distinct.values()];
  if (variants.length === 1) {
    return variants[0] as TypeShape;
  }
  return variants.length === 0 ? UNKNOWN : { type: "union", variants };
}

function constantShape(option: Constant): TypeShape {
  if (option === null) {
    return { type: "null" };
  }
  if (option === undefined) {
    return { type: "undefined" };
  }
  return { type: "literal", value: option };
}

function stringShape(value: Value): TypeShape {
  const literals = literalsOf(value, LITERAL_CAP);
  if (literals === null) {
    return { type: "text" };
  }
  const secrets = secretsIn(value);
  return unionOf(
    literals.map((literal) =>
      withSecrets<TypeShape>(
        { type: "literal", value: literal },
        secrets.filter((secret) => literal.includes(secret)),
      ),
    ),
  );
}

function itemShape(item: Item): TypeShape {
  const shape = shapeOfValue(item.value);
  return item.presence === "optional"
    ? { type: "union", variants: [shape, { type: "undefined" }] }
    : shape;
}

function recordShape(value: Extract<Value, { kind: "record" }>): TypeShape {
  const properties: Record<string, TypeShape> = {};
  for (const [name, item] of value.fields) {
    properties[name] = itemShape(item);
  }
  return value.open
    ? { type: "record", properties, spreads: [UNSEEN_KEYS] }
    : { type: "record", properties };
}

type ShapeTable = {
  [K in Value["kind"]]: (value: Extract<Value, { kind: K }>) => TypeShape;
};

const SHAPES: ShapeTable = {
  string: stringShape,
  constant: (value) => unionOf(value.options.map(constantShape)),
  sequence: (value) => ({
    type: "array",
    items: unionOf(value.items.map((item) => shapeOfValue(item.value))),
  }),
  unbounded: (value) => ({ type: "array", items: shapeOfValue(value.element) }),
  record: recordShape,
  hole: () => UNKNOWN,
  ref: () => UNKNOWN,
  // `force` never returns a deferred value, so this entry only satisfies the table.
  deferred: () => UNKNOWN,
};

/**
 * The structure an evaluated value has, with `unknown` wherever the
 * evaluator could not see. A default taken over an unread value, `"us"`
 * in `ENV["REGION"] || "us"`, is only one of the values the code can
 * produce, so its shape is a union of `unknown` and the default's.
 */
export function shapeOfValue(value: Value): TypeShape {
  const forced = force(value);
  const shape = (SHAPES[forced.kind] as (v: Value) => TypeShape)(forced);
  if (!takenOverUnread(forced)) {
    return shape;
  }
  return unionOf([
    UNKNOWN,
    ...(shape.type === "union" ? shape.variants : [shape]),
  ]);
}

/**
 * The shape of a string or a constant, and null for anything else. For a
 * language with declared types, where the type the source declares says
 * more than a list or an object with `unknown` in it.
 */
export function scalarShapeOf(value: Value): TypeShape | null {
  const forced = force(value);
  return forced.kind === "string" || forced.kind === "constant"
    ? shapeOfValue(forced)
    : null;
}
