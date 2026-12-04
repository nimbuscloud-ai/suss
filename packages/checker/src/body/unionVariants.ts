/**
 * A union shape with some of its variants taken out.
 *
 * A body declared as an object or null has the object's fields whenever
 * it has fields at all. The checks that ask which fields a body has, or
 * what a read of one gives, compare against the variants that aren't
 * null. Otherwise the null variant hides the object, and a client that
 * reads a declared field is told the provider never promised it.
 */

import type { TypeShape } from "@suss/behavioral-ir";

/** The shape without its null variants. A shape that's only null comes back as it is. */
export function withoutNull(shape: TypeShape): TypeShape {
  return withoutVariants(shape, (variant) => variant.type === "null");
}

/**
 * A union without the variants `dropped` picks, or the variant left when
 * only one is. A shape that isn't a union, or a union where `dropped`
 * picks every variant or none, comes back as it is.
 */
export function withoutVariants(
  shape: TypeShape,
  dropped: (variant: TypeShape) => boolean,
): TypeShape {
  if (shape.type !== "union") {
    return shape;
  }
  const variants = shape.variants.filter((variant) => !dropped(variant));
  if (variants.length === 0 || variants.length === shape.variants.length) {
    return shape;
  }
  return variants.length === 1
    ? (variants[0] as TypeShape)
    : { ...shape, variants };
}
