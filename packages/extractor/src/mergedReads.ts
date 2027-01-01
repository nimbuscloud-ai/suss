import {
  isHandedOn,
  isOptionalShape,
  optionalShape,
  shapeWhereSent,
} from "@suss/behavioral-ir";
import { ownValue, setOwnValue } from "@suss/ir-core";

import { mergedReadsWithDefault } from "./readsWithDefault.js";
import { handedOnOf } from "./responseReads.js";

import type { TypeShape } from "@suss/behavioral-ir";

/**
 * The fields two readers of one response read between them, as the
 * records of field names a branch's `expectedInput` lists. A record
 * stays null-safe only when both read it that way, since one plain read
 * throws on a null value, and a field stays optional only when both can
 * do without it. A field one of them reads or tests isn't only handed on.
 */
export function mergeReadShapes(
  a: TypeShape | null,
  b: TypeShape | null,
): TypeShape | null {
  return a === null || b === null ? (a ?? b) : mergedShape(a, b);
}

function mergedShape(a: TypeShape, b: TypeShape): TypeShape {
  const merged = mergedWhereSent(shapeWhereSent(a), shapeWhereSent(b));
  return isOptionalShape(a) && isOptionalShape(b)
    ? optionalShape(merged)
    : merged;
}

function mergedWhereSent(a: TypeShape, b: TypeShape): TypeShape {
  if (a.type !== "record" || b.type !== "record") {
    return a.type === "record" ? a : b;
  }
  const properties: Record<string, TypeShape> = { ...a.properties };
  for (const [name, shape] of Object.entries(b.properties)) {
    const known = ownValue(properties, name);
    setOwnValue(
      properties,
      name,
      known === undefined ? shape : mergedShape(known, shape),
    );
  }
  const requiredAnyOf = [a, b]
    .flatMap((shape) => shape.requiredAnyOf ?? [])
    .filter(({ keys }) =>
      keys.every((key) => isOptionalShape(properties[key])),
    );
  const handedOn = Object.keys(properties).filter((key) =>
    [a, b].every(
      (shape) =>
        ownValue(shape.properties, key) === undefined || isHandedOn(shape, key),
    ),
  );
  return {
    type: "record",
    properties,
    ...(requiredAnyOf.length > 0 ? { requiredAnyOf } : {}),
    ...mergedReadsWithDefault(a, b),
    ...handedOnOf(handedOn),
    ...(a.nullSafe === true && b.nullSafe === true ? { nullSafe: true } : {}),
  };
}
