/**
 * A three-valued interpreter for the summary IR.
 *
 * It evaluates `Predicate` and `ValueRef` trees against a concrete
 * environment: a request, a props object, any record keyed by input
 * refs. Where it cannot be sure, it abstains. Anything the IR marks
 * opaque, and any value it cannot trace to a concrete one (a dependency
 * result, an unresolved reference, a method call that isn't a change of
 * case), comes out `unknown` and is never guessed. Predicates compose under Kleene logic, so an
 * unknown conjunct makes a conjunction unknown unless another conjunct
 * is false. The differential fuzzer uses this to judge extracted claims
 * against executions, and `suss corroborate` uses it as its oracle.
 */

import { type DispatchTable, dispatchByType } from "@suss/ir-core";

import { emptyValuesMatched } from "./conditions.js";

import type { EmptyValue } from "./conditions.js";
import type { ComparisonOp, Predicate, ValueRef } from "./index.js";

/** Three-valued truth: definitely true / definitely false / abstain. */
export type Tri = "true" | "false" | "unknown";

export type EvalValue = { type: "known"; value: unknown } | { type: "unknown" };

const KNOWN = (value: unknown): EvalValue => ({ type: "known", value });
const UNKNOWN: EvalValue = { type: "unknown" };

/**
 * The concrete environment: values keyed by the summary's input
 * references, which for a handler are the parameter names (`req`).
 */
export type InterpretEnv = Record<string, unknown>;

// ---------------------------------------------------------------------------
// ValueRef evaluation
// ---------------------------------------------------------------------------

function readProperty(base: EvalValue, property: string | number): EvalValue {
  if (base.type === "unknown") {
    return UNKNOWN;
  }
  const value = base.value;
  // Reading a property off null or undefined throws in JS, and off a
  // primitive it boxes. Abstain rather than model either of those.
  if (typeof value !== "object" || value === null) {
    return UNKNOWN;
  }
  return KNOWN((value as Record<string | number, unknown>)[property]);
}

const raised = (text: string): string => text.toUpperCase();
const lowered = (text: string): string => text.toLowerCase();

/** The methods that change a text's case, as TypeScript, Python and Ruby spell them. */
const CHANGES_CASE: ReadonlyMap<string, (text: string) => string> = new Map([
  ["toUpperCase", raised],
  ["upper", raised],
  ["upcase", raised],
  ["toLowerCase", lowered],
  ["lower", lowered],
  ["downcase", lowered],
]);

/** What a method gives back. Any method but a change of case is unknown, since it runs code the summary doesn't have. */
function recased(base: EvalValue, method: string): EvalValue {
  const change = CHANGES_CASE.get(method);
  return base.type === "known" &&
    typeof base.value === "string" &&
    change !== undefined
    ? KNOWN(change(base.value))
    : UNKNOWN;
}

export function evalValueRef(ref: ValueRef, env: InterpretEnv): EvalValue {
  const table: DispatchTable<ValueRef, EvalValue> = {
    input: (r) => {
      if (!Object.hasOwn(env, r.inputRef)) {
        return UNKNOWN;
      }
      let current = KNOWN(env[r.inputRef]);
      for (const segment of r.path) {
        current = readProperty(current, segment);
      }
      return current;
    },
    literal: (r) => KNOWN(r.value),
    derived: (r) => {
      const base = evalValueRef(r.from, env);
      const derivations: DispatchTable<(typeof r)["derivation"], EvalValue> = {
        propertyAccess: (d) => readProperty(base, d.property),
        destructured: (d) => readProperty(base, d.field),
        indexAccess: (d) => readProperty(base, d.index),
        methodCall: (d) => recased(base, d.method),
        // What a promise resolves to is only known at runtime.
        awaited: () => UNKNOWN,
      };
      return dispatchByType(derivations, r.derivation);
    },
    dependency: () => UNKNOWN,
    state: () => UNKNOWN,
    unresolved: () => UNKNOWN,
  };
  return dispatchByType(table, ref);
}

// ---------------------------------------------------------------------------
// Predicate evaluation (Kleene three-valued)
// ---------------------------------------------------------------------------

const negate = (tri: Tri): Tri => {
  if (tri === "unknown") {
    return "unknown";
  }
  return tri === "true" ? "false" : "true";
};

const fromBoolean = (value: boolean): Tri => (value ? "true" : "false");

const applyNegated = (tri: Tri, negated: boolean): Tri =>
  negated ? negate(tri) : tri;

export function triAnd(values: Tri[]): Tri {
  if (values.some((v) => v === "false")) {
    return "false";
  }
  if (values.some((v) => v === "unknown")) {
    return "unknown";
  }
  return "true";
}

export function triOr(values: Tri[]): Tri {
  if (values.some((v) => v === "true")) {
    return "true";
  }
  if (values.some((v) => v === "unknown")) {
    return "unknown";
  }
  return "false";
}

type Comparator = (left: unknown, right: unknown) => Tri;

function orderedComparison(
  compare: (a: number | string, b: number | string) => boolean,
): Comparator {
  return (left, right) => {
    // Comparing across mixed types would drag in JS coercion, so
    // abstain unless both sides are the same orderable primitive.
    if (typeof left === "number" && typeof right === "number") {
      return fromBoolean(compare(left, right));
    }
    if (typeof left === "string" && typeof right === "string") {
      return fromBoolean(compare(left, right));
    }
    return "unknown";
  };
}

const COMPARATORS: Record<ComparisonOp, Comparator> = {
  eq: (left, right) => fromBoolean(left === right),
  neq: (left, right) => fromBoolean(left !== right),
  gt: orderedComparison((a, b) => a > b),
  gte: orderedComparison((a, b) => a >= b),
  lt: orderedComparison((a, b) => a < b),
  lte: orderedComparison((a, b) => a <= b),
};

const IS_EMPTY: Record<EmptyValue, (value: unknown) => boolean> = {
  null: (value) => value === null,
  undefined: (value) => value === undefined,
};

const TYPEOF_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "object",
  "undefined",
  "symbol",
  "bigint",
  "function",
]);

export function evalPredicate(predicate: Predicate, env: InterpretEnv): Tri {
  const table: DispatchTable<Predicate, Tri> = {
    truthinessCheck: (p) => {
      const subject = evalValueRef(p.subject, env);
      if (subject.type === "unknown") {
        return "unknown";
      }
      return applyNegated(fromBoolean(Boolean(subject.value)), p.negated);
    },
    nullCheck: (p) => {
      const subject = evalValueRef(p.subject, env);
      if (subject.type === "unknown") {
        return "unknown";
      }
      return applyNegated(
        fromBoolean(
          emptyValuesMatched(p).some((empty) => IS_EMPTY[empty](subject.value)),
        ),
        p.negated,
      );
    },
    comparison: (p) => {
      const left = evalValueRef(p.left, env);
      const right = evalValueRef(p.right, env);
      if (left.type === "unknown" || right.type === "unknown") {
        return "unknown";
      }
      return COMPARATORS[p.op](left.value, right.value);
    },
    typeCheck: (p) => {
      if (!TYPEOF_TYPES.has(p.expectedType)) {
        // An instanceof-style check against a class name: the concrete
        // env cannot see prototype chains, so abstain.
        return "unknown";
      }
      const subject = evalValueRef(p.subject, env);
      if (subject.type === "unknown") {
        return "unknown";
      }
      return fromBoolean(typeof subject.value === p.expectedType);
    },
    propertyExists: (p) => {
      const subject = evalValueRef(p.subject, env);
      if (subject.type === "unknown") {
        return "unknown";
      }
      if (typeof subject.value !== "object" || subject.value === null) {
        // `"k" in primitive` throws in JS; abstain.
        return "unknown";
      }
      return applyNegated(
        fromBoolean(p.property in (subject.value as Record<string, unknown>)),
        p.negated,
      );
    },
    compound: (p) => {
      const operands = p.operands.map((operand) => evalPredicate(operand, env));
      return p.op === "and" ? triAnd(operands) : triOr(operands);
    },
    negation: (p) => negate(evalPredicate(p.operand, env)),
    // The IR does not record what a call does, so abstain.
    call: () => "unknown",
    // Opaque means the extractor kept the source text and declined to
    // guess at it, and the interpreter respects that.
    opaque: () => "unknown",
  };
  return dispatchByType(table, predicate);
}

/** Conjunction of a transition's conditions under Kleene logic. */
export function evalConditions(
  conditions: Predicate[],
  env: InterpretEnv,
): Tri {
  return triAnd(conditions.map((condition) => evalPredicate(condition, env)));
}
