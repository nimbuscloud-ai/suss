/**
 * What has to be true for an effect to happen, written onto the effect.
 *
 *   if os.environ.get("DB_TYPE"):
 *       connect(os.environ["DB_HOST"])
 *
 * The checker reads these to tell that a deployment without DB_TYPE never
 * needs DB_HOST. For that the condition has to say which variable it tests,
 * so each adapter gives a read of the environment as `environmentEntry`.
 */

import type { Effect, Predicate, ValueRef } from "@suss/behavioral-ir";
import type { PassedTest } from "./testedReads.js";

/**
 * Only an invocation and an interaction have somewhere to put conditions,
 * so every other kind comes back as it went in. A recognizer that worked
 * its own conditions out keeps them.
 */
export function withPreconditions(
  effect: Effect,
  preconditions: Predicate[],
): Effect {
  if (preconditions.length === 0) {
    return effect;
  }
  if (effect.type !== "invocation" && effect.type !== "interaction") {
    return effect;
  }
  return effect.preconditions === undefined
    ? { ...effect, preconditions }
    : effect;
}

/** The tests that a read runs after, each the way round that lets it run. */
export function conditionsPassed<N>(
  passed: readonly PassedTest<N>[],
  predicateOf: (test: N) => Predicate,
): Predicate[] {
  return passed.map(({ test, outcome }) =>
    outcome
      ? predicateOf(test)
      : { type: "negation", operand: predicateOf(test) },
  );
}

/** A variable as a value in a condition: what `name` gives on the environment, such as `os.environ`. */
export function environmentEntry(environment: string, name: string): ValueRef {
  return {
    type: "derived",
    from: { type: "unresolved", sourceText: environment },
    derivation: { type: "propertyAccess", property: name },
  };
}

/** The outermost parts of these expressions that `variableAt` has a value for, by node id. */
export function variablesWithin<N extends { readonly id: number }>(
  expressions: readonly N[],
  childrenOf: (node: N) => readonly N[],
  variableAt: (node: N) => ValueRef | null,
): ReadonlyMap<number, ValueRef> {
  const found = new Map<number, ValueRef>();
  const visit = (node: N): void => {
    const variable = variableAt(node);
    if (variable === null) {
      childrenOf(node).forEach(visit);
      return;
    }
    found.set(node.id, variable);
  };
  expressions.forEach(visit);
  return found;
}
