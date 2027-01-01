/**
 * Which fields a consumer needs, among the ones it reads.
 *
 *   throw new Error(body.message ?? body.error);
 *
 * needs one of two fields, and `body.message ?? "failed"` needs none.
 * The adapters write a field the code can do without as optional, and
 * list the ones it takes one of under `requiredAnyOf`. The ones it has a
 * default for are under `readsWithDefault`, and the ones it only hands on,
 * as `return order` does, under `handedOn`.
 */

import type { TypeShape } from "@suss/ir-core";

type ReadRecord = Extract<TypeShape, { type: "record" }>;

/** Whether a field with this shape may be left out: `T | undefined`. */
export function isOptionalShape(shape: TypeShape | undefined): boolean {
  return (
    shape?.type === "union" &&
    shape.variants.some((variant) => variant.type === "undefined")
  );
}

/** A field that may be left out, `T | undefined`, for a `shape` that may already be one. */
export function optionalShape(shape: TypeShape): TypeShape {
  return isOptionalShape(shape)
    ? shape
    : { type: "union", variants: [shape, { type: "undefined" }] };
}

/** `T`, for a field of shape `T | undefined`, and any other shape as it is. */
export function shapeWhereSent(shape: TypeShape): TypeShape {
  if (shape.type !== "union") {
    return shape;
  }
  const sent = shape.variants.filter(({ type }) => type !== "undefined");
  const [only, ...others] = sent;
  if (only === undefined) {
    return shape;
  }
  return others.length === 0 ? only : { ...shape, variants: sent };
}

/**
 * Whether the consumer goes on when a field it reads isn't there. It does
 * for `problem` in `body.problem?.title ?? "failed"`, where neither the
 * object nor the title has to be sent.
 */
export function copesWithout(shape: TypeShape | undefined): boolean {
  return (
    isOptionalShape(shape) ||
    (shape?.type === "record" &&
      shape.nullSafe === true &&
      needsNothingOf(shape))
  );
}

/** Whether the consumer needs none of the fields it reads off an object, however it reads the object. */
export function needsNothingOf(reads: ReadRecord): boolean {
  return (
    Object.keys(reads.properties).length > 0 && neededKeys(reads).length === 0
  );
}

/** Each set of keys of which the consumer needs at least one. A field it needs whatever else is there is a set of its own. */
export function neededKeys(reads: ReadRecord): string[][] {
  const alone = Object.entries(reads.properties).flatMap(([key, shape]) =>
    copesWithout(shape) ? [] : [[key]],
  );
  return [...alone, ...(reads.requiredAnyOf ?? []).map(({ keys }) => keys)];
}

/** Whether the consumer only hands the field `key` on with the object, and neither reads nor tests it. */
export function isHandedOn(reads: ReadRecord, key: string): boolean {
  return reads.handedOn?.includes(key) === true;
}

/**
 * The fields the consumer has a default for, anywhere in what it reads.
 * Each entry is the fields one expression takes the first of, as paths
 * from the top.
 */
export function fieldsWithDefault(reads: TypeShape): string[][][] {
  const shape = shapeWhereSent(reads);
  if (shape.type !== "record") {
    return [];
  }
  const inside = Object.entries(shape.properties).flatMap(([key, child]) =>
    fieldsWithDefault(child).map((paths) =>
      paths.map((path) => [key, ...path]),
    ),
  );
  return [
    ...(shape.readsWithDefault ?? []).map(({ paths }) => paths),
    ...inside,
  ];
}
