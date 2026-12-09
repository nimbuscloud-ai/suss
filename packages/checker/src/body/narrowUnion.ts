/**
 * Narrows a response body union using the guards on a consumer branch.
 *
 * When a provider returns a union of objects (or an object or null), a
 * branch that tests a discriminator (`body.kind === "link"`, `"url" in
 * body`, `body.url`) or checks for null (`body !== null`, `if (body)`)
 * only runs on the variants that satisfy its guards. A guard only drops
 * a variant that provably can't satisfy it; opaque, unresolved, or wide
 * shapes stay admitted so narrowing never hides a bug.
 */

import { flatVariants, hasStatedNull } from "./unionVariants.js";

import type {
  Predicate,
  Transition,
  TypeShape,
  ValueRef,
} from "@suss/behavioral-ir";

type LiteralScalar = string | number | boolean;

/** Each property step of a ValueRef from its root outward, or null for an unsupported step. */
function readsOf(ref: ValueRef): string[] | null {
  if (ref.type === "derived") {
    if (ref.derivation.type === "awaited") {
      return readsOf(ref.from);
    }

    const step =
      ref.derivation.type === "propertyAccess"
        ? ref.derivation.property
        : ref.derivation.type === "destructured"
          ? ref.derivation.field
          : null;
    if (step === null) {
      return null;
    }

    const parent = readsOf(ref.from);
    return parent === null ? null : [...parent, step];
  }

  if (ref.type === "dependency") {
    return [...ref.name.split("."), ...ref.accessChain];
  }

  if (ref.type === "input") {
    return [ref.inputRef, ...ref.path];
  }

  return null;
}

/**
 * The path inside the response body that `ref` reads, using the consumer's
 * body accessors (`json` for fetch, `data` for axios, `body` by default).
 * Returns `[]` for the body itself, `["kind"]` for `body.kind`, and null
 * when `ref` doesn't pass through a body accessor.
 */
export function bodyPathOf(
  ref: ValueRef,
  accessors: ReadonlySet<string>,
): string[] | null {
  const steps = readsOf(ref);
  if (steps === null) {
    return null;
  }

  const at = steps.findIndex((name) => accessors.has(name));
  if (at === -1) {
    return null;
  }

  return steps.slice(at + 1);
}

/** Result of stepping along a relative property path inside a shape. */
type Lookup =
  | { kind: "shape"; shape: TypeShape }
  | { kind: "absent" }
  | { kind: "unknown" }
  | { kind: "nonObject" };

function shapeAtPath(shape: TypeShape, path: readonly string[]): Lookup {
  if (path.length === 0) {
    return { kind: "shape", shape };
  }

  if (shape.type === "unknown" || shape.type === "ref") {
    return { kind: "unknown" };
  }

  if (shape.type === "dictionary") {
    return shapeAtPath(shape.values, path.slice(1));
  }

  if (shape.type === "union") {
    const [head, ...rest] = path;
    const found: TypeShape[] = [];
    let sawAbsent = false;
    let sawUnknown = false;

    for (const variant of flatVariants(shape)) {
      const inner = shapeAtPath(variant, [head as string, ...rest]);
      if (inner.kind === "unknown") {
        sawUnknown = true;
      } else if (inner.kind === "absent") {
        sawAbsent = true;
      } else if (inner.kind === "shape") {
        found.push(inner.shape);
      }
    }

    if (sawUnknown) {
      return { kind: "unknown" };
    }

    if (found.length === 0) {
      return sawAbsent ? { kind: "absent" } : { kind: "nonObject" };
    }

    const variants = sawAbsent
      ? [...found, { type: "undefined" as const }]
      : found;
    return {
      kind: "shape",
      shape:
        variants.length === 1
          ? (variants[0] as TypeShape)
          : { type: "union", variants },
    };
  }

  if (shape.type !== "record") {
    return { kind: "nonObject" };
  }

  const [head, ...rest] = path;
  const next = shape.properties[head as string];
  if (next === undefined) {
    return (shape.spreads?.length ?? 0) > 0
      ? { kind: "unknown" }
      : { kind: "absent" };
  }

  return shapeAtPath(next, rest);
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

function allowsUndefined(shape: TypeShape): boolean {
  return flatVariants(shape).some((v) => v.type === "undefined");
}

function canBeNonNullish(shape: TypeShape): boolean {
  return flatVariants(shape).some(
    (v) => v.type !== "null" && v.type !== "undefined",
  );
}

function canBeNullish(shape: TypeShape): boolean {
  return flatVariants(shape).some(
    (v) =>
      v.type === "null" ||
      v.type === "undefined" ||
      v.type === "unknown" ||
      v.type === "ref",
  );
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

function canNotEqualLiteral(shape: TypeShape, value: LiteralScalar): boolean {
  return flatVariants(shape).some(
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

function lookupSatisfiesNullCheck(
  lookup: Lookup,
  wantsNonNull: boolean,
): boolean {
  if (lookup.kind === "unknown") {
    return true;
  }

  if (lookup.kind === "nonObject") {
    // Stepping past a non-object (such as null) to test a nested field doesn't
    // prove the container itself was checked for null.
    return true;
  }

  if (lookup.kind === "absent") {
    return !wantsNonNull;
  }

  return wantsNonNull
    ? canBeNonNullish(lookup.shape)
    : canBeNullish(lookup.shape);
}

function lookupSatisfiesTruthiness(
  lookup: Lookup,
  wantsTruthy: boolean,
): boolean {
  if (lookup.kind === "unknown" || lookup.kind === "nonObject") {
    return true;
  }

  if (lookup.kind === "absent") {
    return !wantsTruthy;
  }

  return wantsTruthy ? canBeTruthy(lookup.shape) : canBeFalsy(lookup.shape);
}

function lookupSatisfiesPropertyExists(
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
  if (wantsPresent) {
    return variants.some((v) => {
      if (v.type === "null" && atRoot) {
        // `"prop" in body` throws on null rather than narrowing null away.
        return true;
      }

      if (v.type === "record") {
        return (
          v.properties[property] !== undefined || (v.spreads?.length ?? 0) > 0
        );
      }

      return (
        v.type === "dictionary" || v.type === "unknown" || v.type === "ref"
      );
    });
  }

  return variants.some((v) => {
    if (v.type !== "record") {
      return true;
    }

    const prop = v.properties[property];
    return prop === undefined || allowsUndefined(prop);
  });
}

function lookupSatisfiesLiteralEq(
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

  return wantsEq
    ? canEqualLiteral(lookup.shape, value)
    : canNotEqualLiteral(lookup.shape, value);
}

function lookupSatisfiesTypeCheck(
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
    const matches = expectedType === "undefined";
    return negated ? !matches : matches;
  }

  return flatVariants(lookup.shape).some((v) => {
    if (v.type === "unknown" || v.type === "ref") {
      return true;
    }

    const matches = matcher(v);
    return negated ? !matches : matches;
  });
}

function lookupAtSubject(
  variant: TypeShape,
  basePath: readonly string[],
  subject: ValueRef,
  accessors: ReadonlySet<string>,
): { lookup: Lookup; atRoot: boolean } | null {
  const target = bodyPathOf(subject, accessors);
  if (target === null) {
    return null;
  }

  const rel = relativePath(target, basePath);
  if (rel === null) {
    return null;
  }

  return { lookup: shapeAtPath(variant, rel), atRoot: rel.length === 0 };
}

type PredicateHandlers = {
  [K in Predicate["type"]]: (
    variant: TypeShape,
    basePath: readonly string[],
    pred: Extract<Predicate, { type: K }>,
    negated: boolean,
    accessors: ReadonlySet<string>,
  ) => boolean;
};

const PREDICATE_ADMITS: PredicateHandlers = {
  negation: (variant, basePath, pred, negated, accessors) =>
    predicateAdmits(variant, basePath, pred.operand, !negated, accessors),

  compound: (variant, basePath, pred, negated, accessors) => {
    const isConjunction = (pred.op === "and") !== negated;
    if (isConjunction) {
      return pred.operands.every((op) =>
        predicateAdmits(variant, basePath, op, negated, accessors),
      );
    }

    return pred.operands.some((op) =>
      predicateAdmits(variant, basePath, op, negated, accessors),
    );
  },

  nullCheck: (variant, basePath, pred, negated, accessors) => {
    const found = lookupAtSubject(variant, basePath, pred.subject, accessors);
    if (found === null) {
      return true;
    }

    return lookupSatisfiesNullCheck(found.lookup, pred.negated !== negated);
  },

  truthinessCheck: (variant, basePath, pred, negated, accessors) => {
    const found = lookupAtSubject(variant, basePath, pred.subject, accessors);
    if (found === null) {
      return true;
    }

    return lookupSatisfiesTruthiness(found.lookup, pred.negated === negated);
  },

  propertyExists: (variant, basePath, pred, negated, accessors) => {
    const found = lookupAtSubject(variant, basePath, pred.subject, accessors);
    if (found === null) {
      return true;
    }

    return lookupSatisfiesPropertyExists(
      found.lookup,
      pred.property,
      pred.negated === negated,
      found.atRoot,
    );
  },

  comparison: (variant, basePath, pred, negated, accessors) => {
    if (pred.op !== "eq" && pred.op !== "neq") {
      return true;
    }

    const pair =
      pred.right.type === "literal"
        ? { subject: pred.left, value: pred.right.value }
        : pred.left.type === "literal"
          ? { subject: pred.right, value: pred.left.value }
          : null;
    if (pair === null) {
      return true;
    }

    const found = lookupAtSubject(variant, basePath, pair.subject, accessors);
    if (found === null) {
      return true;
    }

    const wantsEq = (pred.op === "eq") !== negated;
    if (pair.value === null) {
      return lookupSatisfiesNullCheck(found.lookup, !wantsEq);
    }

    return lookupSatisfiesLiteralEq(found.lookup, pair.value, wantsEq);
  },

  typeCheck: (variant, basePath, pred, negated, accessors) => {
    const found = lookupAtSubject(variant, basePath, pred.subject, accessors);
    if (found === null) {
      return true;
    }

    return lookupSatisfiesTypeCheck(found.lookup, pred.expectedType, negated);
  },

  call: () => true,
  opaque: () => true,
};

function predicateAdmits(
  variant: TypeShape,
  basePath: readonly string[],
  pred: Predicate,
  negated: boolean,
  accessors: ReadonlySet<string>,
): boolean {
  const handler = PREDICATE_ADMITS[pred.type] as (
    v: TypeShape,
    b: readonly string[],
    p: Predicate,
    n: boolean,
    a: ReadonlySet<string>,
  ) => boolean;
  return handler(variant, basePath, pred, negated, accessors);
}

function conditionsAdmit(
  variant: TypeShape,
  basePath: readonly string[],
  conditions: readonly Predicate[],
  accessors: ReadonlySet<string>,
): boolean {
  return conditions.every((pred) =>
    predicateAdmits(variant, basePath, pred, false, accessors),
  );
}

/**
 * The shape narrowed by `conditions`: drops union variants at the root or
 * inside nested records that the branch's guards provably exclude.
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
    const all = flatVariants(shape);
    const kept = all.filter((v) =>
      conditionsAdmit(v, basePath, conditions, accessors),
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
      if (next !== prop) {
        changed = true;
      }

      properties[key] = next;
    }

    return changed ? { ...shape, properties } : shape;
  }

  return shape;
}

/** Whether `shape` at `containerPath` allows a stated null (after narrowing). */
export function containerAllowsStatedNull(
  shape: TypeShape,
  containerPath: readonly string[],
): boolean {
  if (containerPath.length === 0) {
    return hasStatedNull(shape);
  }

  const [head, ...rest] = containerPath;
  return flatVariants(shape).some((variant) => {
    if (variant.type !== "record") {
      return false;
    }

    const next = variant.properties[head as string];
    if (next === undefined) {
      return false;
    }

    return containerAllowsStatedNull(next, rest);
  });
}

function pathKey(path: readonly string[]): string {
  return path.join("\0");
}

/**
 * The body path that `pred` proves non-null when `pred` evaluates to true
 * (or false when `onFalse` is true), so a later operand in `&&` / `||` can
 * safely read properties off it.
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
    return pred.negated !== onFalse
      ? bodyPathOf(pred.subject, accessors)
      : null;
  }

  if (pred.type === "truthinessCheck") {
    return pred.negated === onFalse
      ? bodyPathOf(pred.subject, accessors)
      : null;
  }

  if (pred.type === "comparison" && (pred.op === "eq" || pred.op === "neq")) {
    const subject =
      pred.right.type === "literal" && pred.right.value === null
        ? pred.left
        : pred.left.type === "literal" && pred.left.value === null
          ? pred.right
          : null;
    if (subject === null) {
      return null;
    }

    return (pred.op === "neq") !== onFalse
      ? bodyPathOf(subject, accessors)
      : null;
  }

  return null;
}

function collectPredicateBodyPaths(
  pred: Predicate,
  accessors: ReadonlySet<string>,
  out: string[][],
): void {
  const pushRef = (ref: ValueRef): void => {
    const path = bodyPathOf(ref, accessors);
    if (path !== null && path.length > 0) {
      out.push(path);
    }
  };

  if (pred.type === "comparison") {
    pushRef(pred.left);
    pushRef(pred.right);
    return;
  }

  if (
    pred.type === "truthinessCheck" ||
    pred.type === "nullCheck" ||
    pred.type === "typeCheck"
  ) {
    pushRef(pred.subject);
    return;
  }

  if (pred.type === "propertyExists") {
    const base = bodyPathOf(pred.subject, accessors);
    if (base !== null) {
      out.push([...base, pred.property]);
    }
  }
}

/**
 * Body-field reads in `conditions` that are protected by an earlier
 * short-circuit null check on their container (`if (data && data.exists)`
 * and its `else`, `!(data && data.exists)`), and reads in `conditions` that
 * dereference a container without such a guard (`if (data.exists)`).
 */
export function analyzeConditionReads(
  conditions: readonly Predicate[],
  accessors: ReadonlySet<string>,
): {
  /** Keys `"containerPath\0field"` protected by a short-circuit guard in `conditions`. */
  shortCircuitGuarded: Set<string>;
  /** Body paths read in `conditions` without a preceding null guard on their container. */
  unguarded: string[][];
} {
  const shortCircuitGuarded = new Set<string>();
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

    const refs: string[][] = [];
    collectPredicateBodyPaths(pred, accessors, refs);
    for (const full of refs) {
      for (let i = 0; i < full.length; i++) {
        const container = full.slice(0, i);
        const field = full[i] as string;
        const containerId = pathKey(container);
        if (guarded.has(containerId)) {
          shortCircuitGuarded.add(`${containerId}\0${field}`);
        } else {
          unguarded.push(full.slice(0, i + 1));
        }
      }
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

  return { shortCircuitGuarded, unguarded };
}

/** Whether two predicates are the negation of each other (`P` and `!P`). */
function areComplementary(a: Predicate, b: Predicate): boolean {
  const isNegationOf = (neg: Predicate, inner: Predicate): boolean =>
    neg.type === "negation" &&
    JSON.stringify(neg.operand) === JSON.stringify(inner);
  return isNegationOf(a, b) || isNegationOf(b, a);
}

/**
 * When an exhaustive `if (body.kind === "link") ... else ...` has no status
 * guard, the extractor emits a synthetic `isDefault` transition with empty
 * conditions whose `expectedInput` merges both arms. Checking the two written
 * arms instead preserves each arm's narrowing guard.
 */
export function transitionsForDefaultCheck(
  transitions: readonly Transition[],
  isStatusCondition: (pred: Predicate) => boolean,
): Transition[] {
  const syntheticDefault = transitions.find(
    (t) => t.isDefault && t.conditions.length === 0,
  );
  if (syntheticDefault === undefined) {
    return [...transitions];
  }

  const singleNonStatus = transitions.filter(
    (t) =>
      !t.isDefault &&
      t.conditions.length === 1 &&
      !isStatusCondition(t.conditions[0] as Predicate),
  );
  const hasComplementaryPair = singleNonStatus.some((a, i) =>
    singleNonStatus
      .slice(i + 1)
      .some((b) =>
        areComplementary(
          a.conditions[0] as Predicate,
          b.conditions[0] as Predicate,
        ),
      ),
  );
  if (!hasComplementaryPair) {
    return [...transitions];
  }

  return transitions.flatMap((t) => {
    if (t === syntheticDefault) {
      return [];
    }

    if (singleNonStatus.includes(t)) {
      return [{ ...t, isDefault: true }];
    }

    return [t];
  });
}
