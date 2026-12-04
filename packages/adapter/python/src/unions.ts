/** How the annotation reader puts shapes together as alternatives. */

import type { TypeShape } from "@suss/behavioral-ir";

/** One variant per distinct shape, with a nested union's variants taken into this one. */
export function unionOf(shapes: readonly TypeShape[]): TypeShape {
  const distinct = new Map<string, TypeShape>();
  for (const shape of shapes) {
    const variants = shape.type === "union" ? shape.variants : [shape];
    for (const variant of variants) {
      distinct.set(JSON.stringify(variant), variant);
    }
  }
  const variants = [...distinct.values()];
  if (variants.length === 0) {
    return { type: "unknown" };
  }
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { type: "union", variants };
}

/** A key that may be left out reads as its value or `undefined`, as an optional property does in the TypeScript adapter. */
export function mayBeAbsent(shape: TypeShape): TypeShape {
  return unionOf([shape, { type: "undefined" }]);
}
