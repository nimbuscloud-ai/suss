/**
 * Narrows a response body union using the guards on a consumer branch.
 *
 * When a provider returns a union of objects (or an object or null), a
 * branch that tests a discriminator (`body.kind === "link"`, `"url" in
 * body`, `body.url`) or checks for null (`body !== null`, `if (body)`)
 * only runs on the variants that satisfy its guards. A guard only drops
 * a variant that can't satisfy it; opaque, unresolved, or wide shapes
 * stay in, so narrowing never hides a bug. A branch's conditions don't
 * say whether a read came before or after them, so a caller uses the
 * narrowed shape only to clear what some variants lack, never to decide
 * that no variant has a field.
 */

import { emptyValuesMatched, HIDDEN_VALUE } from "@suss/behavioral-ir";
import {
  type DispatchTable,
  dispatchByType,
  ownValue,
  setOwnValue,
} from "@suss/ir-core";

import { bodyPathOf } from "./bodyPath.js";
import { flatVariants, hasStatedNull } from "./unionVariants.js";

import type {
  EmptyValue,
  Predicate,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

type LiteralScalar = string | number | boolean;

/** What stepping along a property path inside a shape finds. */
type Lookup =
  | { kind: "shape"; shape: TypeShape }
  | { kind: "absent" }
  | { kind: "unknown" }
  | { kind: "nonObject" };

const UNDEFINED: TypeShape = { type: "undefined" };

function unionOf(variants: readonly TypeShape[]): TypeShape {
  const [only] = variants;
  return variants.length === 1 && only !== undefined
    ? only
    : { type: "union", variants: [...variants] };
}

/**
 * The shape at `path`. Across a union, a variant without the field adds
 * an undefined variant, and one suss can't see into makes the whole
 * lookup unknown.
 */
function shapeAtPath(shape: TypeShape, path: readonly string[]): Lookup {
  const [head, ...rest] = path;
  if (head === undefined) {
    return { kind: "shape", shape };
  }

  if (shape.type === "unknown" || shape.type === "ref") {
    return { kind: "unknown" };
  }

  if (shape.type === "dictionary") {
    return shapeAtPath(shape.values, rest);
  }

  if (shape.type === "union") {
    return lookupAcross(flatVariants(shape).map((v) => shapeAtPath(v, path)));
  }

  if (shape.type !== "record") {
    return { kind: "nonObject" };
  }

  const next = ownValue(shape.properties, head);
  if (next === undefined) {
    return (shape.spreads?.length ?? 0) > 0
      ? { kind: "unknown" }
      : { kind: "absent" };
  }

  return shapeAtPath(next, rest);
}

/** One lookup for a union, from the lookups in each of its variants. */
function lookupAcross(lookups: readonly Lookup[]): Lookup {
  if (lookups.some((lookup) => lookup.kind === "unknown")) {
    return { kind: "unknown" };
  }

  const found = lookups.flatMap((lookup) =>
    lookup.kind === "shape" ? [lookup.shape] : [],
  );
  const sawAbsent = lookups.some((lookup) => lookup.kind === "absent");
  if (found.length === 0) {
    return sawAbsent ? { kind: "absent" } : { kind: "nonObject" };
  }

  return {
    kind: "shape",
    shape: unionOf(sawAbsent ? [...found, UNDEFINED] : found),
  };
}

function relativePath(
  target: readonly string[],
  base: readonly string[],
): string[] | null {
  if (target.length < base.length) {
    return null;
  }

  for (let i = 0; i < base.length; i++) {
    if (target[i] !== base[i]) {
      return null;
    }
  }

  return target.slice(base.length);
}

/** Which of null, undefined, and any other value the value at a lookup may be. */
type MayBe = Record<EmptyValue | "other", boolean>;

const MAY_BE_ANYTHING: MayBe = { null: true, undefined: true, other: true };

function mayBe(lookup: Lookup): MayBe {
  if (lookup.kind === "absent") {
    return { null: false, undefined: true, other: false };
  }

  if (lookup.kind !== "shape") {
    return MAY_BE_ANYTHING;
  }

  const variants = flatVariants(lookup.shape);
  const opaque = variants.some((v) => v.type === "unknown" || v.type === "ref");
  return {
    null: opaque || variants.some((v) => v.type === "null"),
    undefined: opaque || variants.some((v) => v.type === "undefined"),
    other:
      opaque ||
      variants.some((v) => v.type !== "null" && v.type !== "undefined"),
  };
}

/**
 * Whether the value at `lookup` can pass a null check matching `matched`.
 * `x !== null` passes on a variant without `x`, since the read gives
 * undefined, and `x !== undefined` passes on a null.
 */
function admitsEmptyTest(
  lookup: Lookup,
  matched: readonly EmptyValue[],
  wantsMatch: boolean,
): boolean {
  const may = mayBe(lookup);
  if (wantsMatch) {
    return matched.some((empty) => may[empty]);
  }

  const unmatched = (["null", "undefined"] as const).filter(
    (empty) => !matched.includes(empty),
  );
  return may.other || unmatched.some((empty) => may[empty]);
}

function canBeTruthy(shape: TypeShape): boolean {
  return flatVariants(shape).some((v) => {
    if (v.type === "null" || v.type === "undefined") {
      return false;
    }

    if (v.type === "literal") {
      return Boolean(v.value);
    }

    return true;
  });
}

function canBeFalsy(shape: TypeShape): boolean {
  return flatVariants(shape).some((v) => {
    if (v.type === "record" || v.type === "array" || v.type === "dictionary") {
      return false;
    }

    if (v.type === "literal") {
      return !v.value;
    }

    return true;
  });
}

function admitsTruthiness(lookup: Lookup, wantsTruthy: boolean): boolean {
  if (lookup.kind === "unknown" || lookup.kind === "nonObject") {
    return true;
  }

  if (lookup.kind === "absent") {
    return !wantsTruthy;
  }

  return wantsTruthy ? canBeTruthy(lookup.shape) : canBeFalsy(lookup.shape);
}

function allowsUndefined(shape: TypeShape): boolean {
  return flatVariants(shape).some((v) => v.type === "undefined");
}

function admitsPropertyTest(
  lookup: Lookup,
  property: string,
  wantsPresent: boolean,
  atRoot: boolean,
): boolean {
  if (lookup.kind === "unknown" || lookup.kind === "nonObject") {
    return true;
  }

  if (lookup.kind === "absent") {
    return !wantsPresent;
  }

  const variants = flatVariants(lookup.shape);
  if (!wantsPresent) {
    return variants.some((v) => {
      if (v.type !== "record") {
        return true;
      }

      const prop = ownValue(v.properties, property);
      return prop === undefined || allowsUndefined(prop);
    });
  }

  return variants.some((v) => {
    if (v.type === "null" && atRoot) {
      // `"prop" in body` throws on null rather than narrowing null away.
      return true;
    }

    if (v.type === "record") {
      return (
        ownValue(v.properties, property) !== undefined ||
        (v.spreads?.length ?? 0) > 0
      );
    }

    return v.type === "dictionary" || v.type === "unknown" || v.type === "ref";
  });
}

const CAN_EQUAL_LITERAL: Record<
  TypeShape["type"],
  (shape: TypeShape, value: LiteralScalar) => boolean
> = {
  literal: (shape, value) => shape.type === "literal" && shape.value === value,
  text: (_shape, value) => typeof value === "string",
  integer: (_shape, value) =>
    typeof value === "number" && Number.isInteger(value),
  number: (_shape, value) => typeof value === "number",
  boolean: (_shape, value) => typeof value === "boolean",
  unknown: () => true,
  ref: () => true,
  union: (shape, value) =>
    shape.type === "union" &&
    shape.variants.some((v) => canEqualLiteral(v, value)),
  null: () => false,
  undefined: () => false,
  record: () => false,
  array: () => false,
  dictionary: () => false,
};

function canEqualLiteral(shape: TypeShape, value: LiteralScalar): boolean {
  return CAN_EQUAL_LITERAL[shape.type](shape, value);
}

function admitsLiteralTest(
  lookup: Lookup,
  value: LiteralScalar,
  wantsEq: boolean,
): boolean {
  if (lookup.kind === "unknown" || lookup.kind === "nonObject") {
    return true;
  }

  if (lookup.kind === "absent") {
    return !wantsEq;
  }

  if (wantsEq) {
    return canEqualLiteral(lookup.shape, value);
  }

  return flatVariants(lookup.shape).some(
    (v) => v.type !== "literal" || v.value !== value,
  );
}

const MATCHES_TYPEOF: Record<string, (shape: TypeShape) => boolean> = {
  string: (v) =>
    v.type === "text" || (v.type === "literal" && typeof v.value === "string"),
  number: (v) =>
    v.type === "number" ||
    v.type === "integer" ||
    (v.type === "literal" && typeof v.value === "number"),
  boolean: (v) =>
    v.type === "boolean" ||
    (v.type === "literal" && typeof v.value === "boolean"),
  undefined: (v) => v.type === "undefined",
  // In JavaScript `typeof null === "object"`, so null matches "object".
  object: (v) =>
    v.type === "record" ||
    v.type === "array" ||
    v.type === "dictionary" ||
    v.type === "null",
};

function admitsTypeTest(
  lookup: Lookup,
  expectedType: string,
  negated: boolean,
): boolean {
  const matcher = MATCHES_TYPEOF[expectedType];
  if (
    matcher === undefined ||
    lookup.kind === "unknown" ||
    lookup.kind === "nonObject"
  ) {
    return true;
  }

  if (lookup.kind === "absent") {
    return (expectedType === "undefined") !== negated;
  }

  return flatVariants(lookup.shape).some(
    (v) => v.type === "unknown" || v.type === "ref" || matcher(v) !== negated,
  );
}

/** One variant being tested against a branch's guards, at `basePath` inside the body. */
interface Narrowing {
  variant: TypeShape;
  basePath: readonly string[];
  accessors: ReadonlySet<string>;
}

/**
 * The lookup a guard on `subject` makes in the variant, given to
 * `decide`. A subject that isn't in the body, or isn't under `basePath`,
 * says nothing about the variant, so it admits it.
 */
function admitsAt(
  at: Narrowing,
  subject: ValueRef,
  decide: (lookup: Lookup, atRoot: boolean) => boolean,
): boolean {
  const target = bodyPathOf(subject, at.accessors);
  const rel = target === null ? null : relativePath(target, at.basePath);
  return rel === null || decide(shapeAtPath(at.variant, rel), rel.length === 0);
}

/** The other side of a comparison with a literal, and the literal. */
function literalCompared(
  pred: Extract<Predicate, { type: "comparison" }>,
): { subject: ValueRef; value: LiteralScalar | null } | null {
  if (pred.right.type === "literal") {
    return { subject: pred.left, value: pred.right.value };
  }

  if (pred.left.type === "literal") {
    return { subject: pred.right, value: pred.left.value };
  }

  return null;
}

type Admits = (at: Narrowing, negated: boolean) => boolean;

const ADMITS: DispatchTable<Predicate, Admits> = {
  negation: (p) => (at, negated) => admits(at, p.operand, !negated),
  compound: (p) => (at, negated) =>
    (p.op === "and") !== negated
      ? p.operands.every((op) => admits(at, op, negated))
      : p.operands.some((op) => admits(at, op, negated)),
  nullCheck: (p) => (at, negated) =>
    admitsAt(at, p.subject, (lookup) =>
      admitsEmptyTest(lookup, emptyValuesMatched(p), p.negated === negated),
    ),
  truthinessCheck: (p) => (at, negated) =>
    admitsAt(at, p.subject, (lookup) =>
      admitsTruthiness(lookup, p.negated === negated),
    ),
  propertyExists: (p) => (at, negated) =>
    admitsAt(at, p.subject, (lookup, atRoot) =>
      admitsPropertyTest(lookup, p.property, p.negated === negated, atRoot),
    ),
  comparison: (p) => (at, negated) => {
    const pair = literalCompared(p);
    if (pair === null || (p.op !== "eq" && p.op !== "neq")) {
      return true;
    }

    const wantsEq = (p.op === "eq") !== negated;
    const { value } = pair;
    return admitsAt(at, pair.subject, (lookup) =>
      value === null
        ? admitsEmptyTest(lookup, ["null", "undefined"], wantsEq)
        : admitsLiteralTest(lookup, value, wantsEq),
    );
  },
  typeCheck: (p) => (at, negated) =>
    admitsAt(at, p.subject, (lookup) =>
      admitsTypeTest(lookup, p.expectedType, negated),
    ),
  call: () => () => true,
  opaque: () => () => true,
};

function admits(at: Narrowing, pred: Predicate, negated: boolean): boolean {
  return dispatchByType(ADMITS, pred)(at, negated);
}

const isHidden = (ref: ValueRef): boolean =>
  ref.type === "unresolved" && ref.sourceText === HIDDEN_VALUE;

/**
 * Whether a guard compares something at or under `basePath` in the body
 * with a value that was hidden. The source says which variants pass it,
 * and the summary doesn't any more.
 */
function comparesHidden(
  pred: Predicate,
  accessors: ReadonlySet<string>,
  basePath: readonly string[],
): boolean {
  if (pred.type === "negation") {
    return comparesHidden(pred.operand, accessors, basePath);
  }

  if (pred.type === "compound") {
    return pred.operands.some((op) => comparesHidden(op, accessors, basePath));
  }

  if (pred.type !== "comparison") {
    return false;
  }

  const { left, right } = pred;
  return [
    [left, right],
    [right, left],
  ].some(([subject, value]) => {
    if (subject === undefined || value === undefined || !isHidden(value)) {
      return false;
    }

    const path = bodyPathOf(subject, accessors);
    return path !== null && relativePath(path, basePath) !== null;
  });
}

/**
 * The shape narrowed by `conditions`: drops union variants at the root or
 * inside nested records that the branch's guards exclude. A union that a
 * guard compares with a hidden value could be any of its variants, so it
 * comes back as unknown.
 */
export function narrowShape(
  shape: TypeShape,
  conditions: readonly Predicate[],
  accessors: ReadonlySet<string>,
  basePath: readonly string[] = [],
): TypeShape {
  if (conditions.length === 0) {
    return shape;
  }

  if (shape.type === "union") {
    if (conditions.some((pred) => comparesHidden(pred, accessors, basePath))) {
      return { type: "unknown" };
    }

    const kept = flatVariants(shape).filter((variant) =>
      conditions.every((pred) =>
        admits({ variant, basePath, accessors }, pred, false),
      ),
    );
    if (kept.length === 0) {
      return shape;
    }

    const narrowed = kept.map((v) =>
      narrowShape(v, conditions, accessors, basePath),
    );
    return narrowed.length === 1
      ? (narrowed[0] as TypeShape)
      : { ...shape, variants: narrowed };
  }

  if (shape.type === "record") {
    let changed = false;
    const properties: Record<string, TypeShape> = {};
    for (const [key, prop] of Object.entries(shape.properties)) {
      const next = narrowShape(prop, conditions, accessors, [...basePath, key]);
      changed ||= next !== prop;
      setOwnValue(properties, key, next);
    }

    return changed ? { ...shape, properties } : shape;
  }

  return shape;
}

/** Whether `shape` at `containerPath` allows a null the source stated. */
export function containerAllowsStatedNull(
  shape: TypeShape,
  containerPath: readonly string[],
): boolean {
  const [head, ...rest] = containerPath;
  if (head === undefined) {
    return hasStatedNull(shape);
  }

  return flatVariants(shape).some((variant) => {
    const next =
      variant.type === "record" ? variant.properties[head] : undefined;
    return next !== undefined && containerAllowsStatedNull(next, rest);
  });
}

function pathKey(path: readonly string[]): string {
  return path.join("\0");
}

/** The non-literal side of a comparison with null, or null when it isn't one. */
function comparedWithNull(
  pred: Extract<Predicate, { type: "comparison" }>,
): ValueRef | null {
  const pair = literalCompared(pred);
  return pair !== null && pair.value === null ? pair.subject : null;
}

/**
 * The body path `pred` proves isn't null when it comes out true, or false
 * when `onFalse` is set, so a later operand of `&&` or `||` can read
 * properties off it. `x !== undefined` proves nothing about null.
 */
function nullGuardedPath(
  pred: Predicate,
  accessors: ReadonlySet<string>,
  onFalse: boolean,
): string[] | null {
  if (pred.type === "negation") {
    return nullGuardedPath(pred.operand, accessors, !onFalse);
  }

  if (pred.type === "nullCheck") {
    const saysEmpty = pred.negated === onFalse;
    return !saysEmpty && emptyValuesMatched(pred).includes("null")
      ? bodyPathOf(pred.subject, accessors)
      : null;
  }

  if (pred.type === "truthinessCheck") {
    return pred.negated === onFalse
      ? bodyPathOf(pred.subject, accessors)
      : null;
  }

  if (pred.type === "comparison" && (pred.op === "eq" || pred.op === "neq")) {
    const subject = comparedWithNull(pred);
    return subject !== null && (pred.op === "neq") !== onFalse
      ? bodyPathOf(subject, accessors)
      : null;
  }

  return null;
}

/** Every body path one guard reads, with the property a `"x" in body` test reads. */
function guardBodyPaths(
  pred: Predicate,
  accessors: ReadonlySet<string>,
): string[][] {
  const pathOf = (ref: ValueRef): string[][] => {
    const path = bodyPathOf(ref, accessors);
    return path !== null && path.length > 0 ? [path] : [];
  };
  if (pred.type === "comparison") {
    return [...pathOf(pred.left), ...pathOf(pred.right)];
  }

  if (
    pred.type === "truthinessCheck" ||
    pred.type === "nullCheck" ||
    pred.type === "typeCheck"
  ) {
    return pathOf(pred.subject);
  }

  if (pred.type === "propertyExists") {
    const base = bodyPathOf(pred.subject, accessors);
    return base === null ? [] : [[...base, pred.property]];
  }

  return [];
}

/** The reads a branch's own conditions make off the body. */
export interface ConditionReads {
  /**
   * Fields a condition reads off a container after an earlier operand of
   * `&&` or `||` checked it for null, as `"container\0field"`. The
   * condition's read can't throw, though a read of the same field after
   * the condition can.
   */
  behindNullCheck: Set<string>;
  /** Body paths a condition reads with nothing checking their container for null first. */
  unguarded: string[][];
}

/**
 * The body reads in `conditions`, split by whether an earlier operand
 * checked their container for null: `if (data && data.exists)` and its
 * `else`, against `if (data.exists)`.
 */
export function readsInConditions(
  conditions: readonly Predicate[],
  accessors: ReadonlySet<string>,
): ConditionReads {
  const behindNullCheck = new Set<string>();
  const unguarded: string[][] = [];

  const walk = (pred: Predicate, guarded: ReadonlySet<string>): void => {
    if (pred.type === "negation") {
      walk(pred.operand, guarded);
      return;
    }

    if (pred.type === "compound") {
      const running = new Set(guarded);
      const onFalse = pred.op === "or";
      for (const op of pred.operands) {
        walk(op, running);
        const safe = nullGuardedPath(op, accessors, onFalse);
        if (safe !== null) {
          running.add(pathKey(safe));
        }
      }

      return;
    }

    for (const full of guardBodyPaths(pred, accessors)) {
      full.forEach((field, i) => {
        const container = pathKey(full.slice(0, i));
        if (guarded.has(container)) {
          behindNullCheck.add(`${container}\0${field}`);
          return;
        }

        unguarded.push(full.slice(0, i + 1));
      });
    }
  };

  const outerGuarded = new Set<string>();
  for (const cond of conditions) {
    walk(cond, outerGuarded);
    const safe = nullGuardedPath(cond, accessors, false);
    if (safe !== null) {
      outerGuarded.add(pathKey(safe));
    }
  }

  return { behindNullCheck, unguarded };
}
