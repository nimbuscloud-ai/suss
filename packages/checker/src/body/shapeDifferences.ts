/**
 * What a body finding says about where the code's shape and a declared
 * shape part: one sentence per place, the causes of those places, and
 * whether every place is a value suss could not evaluate.
 *
 * A place has one of three causes. A null where the document allows
 * none follows how the document was written, so every such place in one
 * document shares a cause. A code type where the document has an enum is
 * one type against one enum wherever it appears. Any other place is its
 * own fact, keyed on the declared object it is in and the field.
 */

import { markedLow } from "../confidence.js";
import { isUnstatedNull } from "../unstatedNull.js";

import type { Finding, FindingCause, TypeShape } from "@suss/behavioral-ir";
import type { ShapeDifference } from "@suss/ir-core";

/** Past this many places a description counts the rest. */
const PLACES_LISTED = 6;

/** What a description calls each side: "the code" and "the declared schema". */
export interface SideNouns {
  actual: string;
  declared: string;
}

export const CODE_AGAINST_SCHEMA: SideNouns = {
  actual: "the code",
  declared: "the declared schema",
};

/** Every place two bodies part, as one clause each, joined for a description. */
export function differencesText(
  differences: readonly ShapeDifference[],
  nouns: SideNouns,
): string {
  const listed = differences
    .slice(0, PLACES_LISTED)
    .map((d) => differenceText(d, placeLabel(d), nouns));
  const rest = differences.length - listed.length;
  return rest > 0
    ? `${listed.join("; ")}; and ${rest} more place${rest === 1 ? "" : "s"}`
    : listed.join("; ");
}

function pathLabel(path: string): string {
  return path === "" ? "the body" : path;
}

/** Where a place is. A set of keys is the path to each key, joined with "or". */
function placeLabel(d: ShapeDifference): string {
  if (d.keys === undefined) {
    return pathLabel(d.path);
  }
  return d.keys
    .map((key) => (d.path === "" ? key : `${d.path}.${key}`))
    .join(" or ");
}

function differenceText(
  d: ShapeDifference,
  where: string,
  nouns: SideNouns,
): string {
  if (d.keys !== undefined) {
    const every = d.keys.length === 2 ? "both" : `all ${d.keys.length}`;
    const leaves = d.oneOf ? `may leave ${every} out` : `leaves ${every} out`;
    return `${where}: ${nouns.actual} ${leaves}, and ${nouns.declared} requires one of them`;
  }
  if (d.actual.type === "undefined") {
    const leaves = d.oneOf ? "may leave it out" : "leaves it out";
    return `${where}: ${nouns.actual} ${leaves}, and ${nouns.declared} requires ${describeShape(d.declared)}`;
  }
  if (d.unevaluated) {
    return `${where}: ${nouns.actual} returns ${describeShape(d.actual)} suss could not evaluate, and ${nouns.declared} allows only ${describeShape(d.declared)}`;
  }
  const verb = d.oneOf ? "may return" : "returns";
  return `${where}: ${nouns.actual} ${verb} ${describeShape(d.actual)}, and ${nouns.declared} says ${describeShape(d.declared)}`;
}

/** The causes of every place, once each, so findings with the same causes group together. */
export function shapeCauses(
  differences: readonly ShapeDifference[],
  document: string,
  nouns: SideNouns,
): FindingCause[] {
  const byKey = new Map<string, FindingCause>();
  for (const d of differences) {
    const { key, description } = causeOfPlace(d, nouns);
    const full = `shape ${document} ${key}`;
    byKey.set(full, {
      kind: "shape",
      key: full,
      description,
      location: { file: document },
    });
  }
  return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
}

/** What explains one place, and the part of its key after the document. */
function causeOfPlace(
  d: ShapeDifference,
  nouns: SideNouns,
): { key: string; description: string } {
  if (d.actual.type === "null" && allowsUndefined(d.declared)) {
    return {
      key: "null-where-optional",
      description: `${nouns.actual} may return null at properties ${nouns.declared} marks optional and never null`,
    };
  }
  if (d.actual.type === "null" && d.declared.type === "record") {
    return {
      key: "null-where-object",
      description: `${nouns.actual} may return null where ${nouns.declared} has an object and never allows null`,
    };
  }
  if (onlyLiterals(d.declared)) {
    return {
      key: `${fingerprint(d.actual)} as ${fingerprint(d.declared)}`,
      description: differenceText(d, "a field", nouns).replace(
        /^a field: /,
        "",
      ),
    };
  }
  const field = d.keys === undefined ? lastField(d.path) : d.keys.join(" or ");
  return {
    key: [
      d.declaredParent === null ? "-" : fingerprint(d.declaredParent),
      field,
      fingerprint(d.actual),
      fingerprint(d.declared),
    ].join(" "),
    description: differenceText(d, field === "" ? "the body" : field, nouns),
  };
}

function allowsUndefined(shape: TypeShape): boolean {
  return (
    shape.type === "union" && shape.variants.some((v) => v.type === "undefined")
  );
}

/** An enum, or one literal: what is left once a null and an absent value are set aside is literals. */
function onlyLiterals(shape: TypeShape): boolean {
  const present = flatVariants(shape).filter(
    (v) => v.type !== "null" && v.type !== "undefined",
  );
  return present.length > 0 && present.every((v) => v.type === "literal");
}

/** A union's variants with any union inside it spread out, as an optional enum writes one. */
function flatVariants(shape: TypeShape): TypeShape[] {
  return shape.type === "union"
    ? shape.variants.flatMap(flatVariants)
    : [shape];
}

/** The field a path ends at, with any list or map steps left out. */
function lastField(path: string): string {
  const steps = path.split(".");
  return (steps[steps.length - 1] ?? "").replace(/\[\*?\]/g, "");
}

/**
 * The finding marked low when every place it reports is a value suss
 * could not evaluate, which may be one the declared shape allows.
 */
export function lowWhenOnlyUnevaluated(
  finding: Finding,
  differences: readonly ShapeDifference[],
  nouns: SideNouns,
): Finding {
  if (differences.length === 0 || !differences.every((d) => d.unevaluated)) {
    return finding;
  }
  const places = differences.map((d) => pathLabel(d.path)).join(", ");
  return markedLow(
    finding,
    `suss could not evaluate the value ${nouns.actual} returns at ${places}, so it may be one ${nouns.declared} allows`,
  );
}

const SHAPE_WORDS: Partial<Record<TypeShape["type"], string>> = {
  record: "an object",
  dictionary: "a map",
  array: "a list",
  text: "a string",
  integer: "an integer",
  number: "a number",
  boolean: "a boolean",
  null: "null",
  undefined: "nothing",
  unknown: "a value whose type suss could not read",
};

/** Past this many values an enum is described by its count. */
const VALUES_LISTED = 4;

/** A shape in a few words: "an object", `"queued" or "sent"`, "a string, or nothing". */
export function describeShape(shape: TypeShape): string {
  if (shape.type === "literal") {
    return JSON.stringify(shape.value);
  }
  if (shape.type === "ref") {
    return shape.name;
  }
  if (shape.type === "union") {
    return describeUnion(flatVariants(shape));
  }
  return SHAPE_WORDS[shape.type] ?? shape.type;
}

function describeUnion(variants: readonly TypeShape[]): string {
  const stated = variants.filter((v) => !isUnstatedNull(v));
  const present = stated.filter((v) => v.type !== "undefined");
  const optional = present.length < stated.length;
  const literals = present.filter((v) => v.type === "literal");
  const others = [
    ...new Set(present.filter((v) => v.type !== "literal").map(describeShape)),
  ];
  const parts = [
    ...(literals.length > VALUES_LISTED
      ? [
          `one of ${literals.length} values such as ${describeShape(literals[0] as TypeShape)}`,
        ]
      : literals.map(describeShape)),
    ...others,
  ];
  const said = joinWithOr(parts);
  return optional ? `${said}, or nothing` : said;
}

function joinWithOr(parts: readonly string[]): string {
  if (parts.length <= 1) {
    return parts.join("");
  }
  return `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;
}

/** A short hash of a shape, with object keys in order, so equal shapes give equal keys. */
function fingerprint(shape: TypeShape): string {
  let hash = 0x811c9dc5;
  for (const char of JSON.stringify(withKeysInOrder(shape))) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function withKeysInOrder(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(withKeysInOrder);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, inner]) => inner !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, inner]) => [key, withKeysInOrder(inner)]),
    );
  }
  return value;
}
