/**
 * Structural comparison of two TypeShapes.
 *
 * The behavioral checker compares a provider body against a declared
 * contract, and the intent checker compares a code body against declared
 * intent. The two have to reach the same verdict for the same pair, so
 * the comparison is defined next to TypeShape and both checkers import
 * it.
 *
 * The comparison is asymmetric and has three results. `unknown` keeps a
 * shape that cannot be inspected from being reported as a match. The
 * same walk also records each place the two shapes part, so a finding
 * can say which field differs and how.
 */

import { ownValue } from "./ownValues.js";

import type { TypeShape } from "./schemas.js";

/**
 * The result of comparing two shapes:
 *   - "match": `actual` satisfies `declared`
 *   - "nomatch": the shapes have a specific, checkable incompatibility
 *   - "unknown": part of a shape cannot be inspected (a spread, a ref, an
 *                unknown shape), and calling it a match could hide a mismatch
 */
export type MatchResult = "match" | "nomatch" | "unknown";

/** One place where an actual shape fails the declared one. */
export interface ShapeDifference {
  /**
   * Where the shapes part, from the top of the body: `items[].project`.
   * Empty when the bodies differ as a whole. `[]` steps into a list's
   * items and `[*]` into a map's values.
   */
  path: string;
  /**
   * A set of keys the declared object needs one of, when the code leaves
   * out every one. `path` is then where the object is.
   */
  keys?: string[];
  /** What the code gives there. A required key the code leaves out is `undefined`. */
  actual: TypeShape;
  declared: TypeShape;
  /** The object the differing field is declared in, or null when the difference is not at a field. */
  declaredParent: TypeShape | null;
  /** The code may also give something else here, so this is one of its values. */
  oneOf: boolean;
  /**
   * The code gives a value of the right type that suss could not
   * evaluate, and the declared shape allows only some values of it, as
   * an enum does. The value may be one of those.
   */
  unevaluated: boolean;
}

export interface ShapeComparison {
  verdict: MatchResult;
  /** Every place the shapes part. Empty unless the verdict is "nomatch". */
  differences: ShapeDifference[];
}

/**
 * Whether an actual body satisfies a declared body.
 *
 * The arguments are not interchangeable. `actual` is the value that is
 * produced (a response body, a return value), and `declared` is the
 * contract it has to conform to. The caller decides whether to report
 * an `"unknown"` result.
 */
export function bodyShapesMatch(
  actual: TypeShape,
  declared: TypeShape,
): MatchResult {
  return compareBodyShapes(actual, declared).verdict;
}

/** `bodyShapesMatch`, with every place the two shapes part. */
export function compareBodyShapes(
  actual: TypeShape,
  declared: TypeShape,
): ShapeComparison {
  const differences: ShapeDifference[] = [];
  const verdict = walk(actual, declared, ROOT, differences);
  return { verdict, differences: verdict === "nomatch" ? differences : [] };
}

/** Where in the body a comparison is, and how it got there. */
interface Place {
  path: string;
  parent: TypeShape | null;
  oneOf: boolean;
}

const ROOT: Place = { path: "", parent: null, oneOf: false };

function atField(place: Place, key: string, parent: TypeShape): Place {
  return {
    path: place.path === "" ? key : `${place.path}.${key}`,
    parent,
    oneOf: place.oneOf,
  };
}

function inside(place: Place, step: "[]" | "[*]"): Place {
  return { path: `${place.path}${step}`, parent: null, oneOf: place.oneOf };
}

function walk(
  actual: TypeShape,
  declared: TypeShape,
  place: Place,
  out: ShapeDifference[],
): MatchResult {
  if (actual.type === "unknown" || declared.type === "unknown") {
    return "unknown";
  }

  // The source makes no claim that the value may be null, so this
  // variant asks nothing of the declared shape.
  if (actual.type === "null" && actual.unstated === true) {
    return "match";
  }

  // A ref has a name and no structure. Two refs to the same declaration
  // are the same type, and every other comparison with a ref stays
  // unknown so it cannot hide a difference.
  if (actual.type === "ref" && declared.type === "ref") {
    const sameDeclaration =
      actual.from !== undefined &&
      actual.from === declared.from &&
      actual.name === declared.name;
    return sameDeclaration ? "match" : "unknown";
  }
  if (actual.type === "ref" || declared.type === "ref") {
    return "unknown";
  }

  if (actual.type === "union") {
    const each = { ...place, oneOf: true };
    return combine(actual.variants.map((v) => walk(v, declared, each, out)));
  }
  if (declared.type === "union") {
    return matchAny(actual, declared, place, out);
  }

  if (declared.type === "dictionary") {
    if (actual.type === "dictionary") {
      return walk(actual.values, declared.values, inside(place, "[*]"), out);
    }
    if (actual.type === "record") {
      if (actual.spreads && actual.spreads.length > 0) {
        return "unknown";
      }
      const results = Object.entries(actual.properties).map(([key, v]) =>
        walk(v, declared.values, atField(place, key, declared), out),
      );
      return combine(results);
    }
    return differs(actual, declared, place, out);
  }
  if (actual.type === "dictionary") {
    return declared.type === "record"
      ? "unknown"
      : differs(actual, declared, place, out);
  }

  if (declared.type === "record") {
    if (actual.type !== "record") {
      return differs(actual, declared, place, out);
    }
    if (
      (actual.spreads && actual.spreads.length > 0) ||
      (declared.spreads && declared.spreads.length > 0)
    ) {
      return "unknown";
    }
    const results: MatchResult[] = [];
    for (const [key, declaredValue] of Object.entries(declared.properties)) {
      const field = atField(place, key, declared);
      const actualValue = ownValue(actual.properties, key);
      if (actualValue === undefined) {
        if (allowsUndefined(declaredValue)) {
          continue;
        }
        results.push(differs(LEFT_OUT, declaredValue, field, out));
        continue;
      }
      results.push(walk(actualValue, declaredValue, field, out));
    }
    for (const { keys } of declared.requiredAnyOf ?? []) {
      results.push(givesOneOf(keys, actual, declared, place, out));
    }
    return combine(results);
  }

  if (declared.type === "array") {
    if (actual.type !== "array") {
      return differs(actual, declared, place, out);
    }
    return walk(actual.items, declared.items, inside(place, "[]"), out);
  }

  return scalarsMatch(actual, declared)
    ? "match"
    : differs(actual, declared, place, out);
}

/** A required key the code leaves out, as the difference records it. */
const LEFT_OUT: TypeShape = { type: "undefined" };

type Scalar = Exclude<
  TypeShape,
  { type: "record" | "dictionary" | "array" | "union" | "ref" | "unknown" }
>;

/** Whether an actual value satisfies a declared literal or primitive. */
function scalarsMatch(actual: TypeShape, declared: Scalar): boolean {
  return SCALAR_ACCEPTS[declared.type](actual, declared);
}

const SCALAR_ACCEPTS: {
  [K in Scalar["type"]]: (actual: TypeShape, declared: Scalar) => boolean;
} = {
  literal: (actual, declared) =>
    actual.type === "literal" &&
    declared.type === "literal" &&
    actual.value === declared.value,
  text: (actual) =>
    actual.type === "text" ||
    (actual.type === "literal" && typeof actual.value === "string"),
  integer: (actual) =>
    actual.type === "integer" ||
    (actual.type === "literal" &&
      typeof actual.value === "number" &&
      Number.isInteger(actual.value)),
  number: (actual) =>
    actual.type === "number" ||
    actual.type === "integer" ||
    (actual.type === "literal" && typeof actual.value === "number"),
  boolean: (actual) =>
    actual.type === "boolean" ||
    (actual.type === "literal" && typeof actual.value === "boolean"),
  null: (actual) => actual.type === "null",
  undefined: (actual) => actual.type === "undefined",
};

/**
 * A declared union needs one variant to match. When none does, the
 * difference is reported against the variant of the same kind as the
 * actual shape, so `X | null` against a different object names the
 * field inside it, and otherwise against the union as a whole.
 */
function matchAny(
  actual: TypeShape,
  declared: Extract<TypeShape, { type: "union" }>,
  place: Place,
  out: ShapeDifference[],
): MatchResult {
  let sawUnknown = false;
  const tried: Array<{ variant: TypeShape; differences: ShapeDifference[] }> =
    [];
  for (const variant of declared.variants) {
    const differences: ShapeDifference[] = [];
    const r = walk(actual, variant, place, differences);
    if (r === "match") {
      return "match";
    }
    if (r === "unknown") {
      sawUnknown = true;
    }
    tried.push({ variant, differences });
  }
  if (sawUnknown) {
    return "unknown";
  }
  const sameKind = tried.filter(({ variant }) => variant.type === actual.type);
  if (sameKind.length === 1) {
    out.push(...(sameKind[0] as (typeof sameKind)[number]).differences);
    return "nomatch";
  }
  return differs(actual, declared, place, out);
}

/**
 * Whether the code gives one of a set of keys the declared object needs
 * one of. A key whose value may be undefined only may give it, so a
 * record whose keys are all like that may leave out every one.
 */
function givesOneOf(
  keys: readonly string[],
  actual: Extract<TypeShape, { type: "record" }>,
  declared: Extract<TypeShape, { type: "record" }>,
  place: Place,
  out: ShapeDifference[],
): MatchResult {
  const given = keys.flatMap((key) => {
    const value = ownValue(actual.properties, key);
    return value === undefined ? [] : [value];
  });
  if (given.some((value) => !allowsUndefined(value))) {
    return "match";
  }
  out.push({
    path: place.path,
    keys: [...keys],
    actual: LEFT_OUT,
    declared,
    declaredParent: declared,
    oneOf: place.oneOf || given.length > 0,
    unevaluated: false,
  });
  return "nomatch";
}

function differs(
  actual: TypeShape,
  declared: TypeShape,
  place: Place,
  out: ShapeDifference[],
): "nomatch" {
  out.push({
    path: place.path,
    actual,
    declared,
    declaredParent: place.parent,
    oneOf: place.oneOf,
    unevaluated: onlyItsValueUnread(actual, declared),
  });
  return "nomatch";
}

/**
 * Whether the code gives a primitive whose value suss could not
 * evaluate, where the declared shape allows only some values of that
 * primitive: a declared literal, or a union of them such as an enum.
 */
function onlyItsValueUnread(actual: TypeShape, declared: TypeShape): boolean {
  const literalsOf = (shape: TypeShape): TypeShape[] =>
    shape.type === "union"
      ? shape.variants.filter(
          (v) => v.type !== "null" && v.type !== "undefined",
        )
      : [shape];
  const allowed = literalsOf(declared);
  const isValueOf = VALUE_OF_PRIMITIVE[actual.type];
  return (
    isValueOf !== undefined &&
    allowed.length > 0 &&
    allowed.every((v) => v.type === "literal" && isValueOf(v.value))
  );
}

/** For each primitive, whether a literal's value is one of its values. */
const VALUE_OF_PRIMITIVE: Partial<
  Record<TypeShape["type"], (value: string | number | boolean) => boolean>
> = {
  text: (value) => typeof value === "string",
  integer: (value) => typeof value === "number" && Number.isInteger(value),
  number: (value) => typeof value === "number",
  boolean: (value) => typeof value === "boolean",
};

function combine(results: MatchResult[]): MatchResult {
  if (results.some((r) => r === "nomatch")) {
    return "nomatch";
  }
  if (results.some((r) => r === "unknown")) {
    return "unknown";
  }
  return "match";
}

function allowsUndefined(shape: TypeShape): boolean {
  if (shape.type === "undefined") {
    return true;
  }
  if (shape.type === "union") {
    return shape.variants.some(allowsUndefined);
  }
  return false;
}
