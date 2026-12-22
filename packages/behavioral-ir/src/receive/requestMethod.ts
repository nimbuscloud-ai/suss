/**
 * What a handler does for one request method.
 *
 * One handler can serve every method at a path and test `req.method`
 * itself: a Next.js API route does, and so does an Express `app.all`.
 * Its summary has the paths of all of them, and a client sends one. The
 * pack says where a handler reads the method, so each condition on it
 * can be decided for the method the client sends.
 *
 * A path leaves only when one of its conditions is false for certain. A
 * condition suss can't decide, such as a lookup in a table of handlers,
 * keeps its path.
 */

import { evalPredicate } from "../interpret.js";
import { readHttpMetadata } from "../metadata.js";
import { replacePredicateRefs } from "../statusTests.js";
import { namedReadPathOf } from "./inputContract.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
  ValueRef,
} from "../index.js";
import type { Tri } from "../interpret.js";

/**
 * The handler with only the paths a request with one of `methods` can
 * take. A condition that is true for every one of them is dropped from
 * its path, since it doesn't tell two of the paths left apart. The same
 * summary comes back when no condition tests the method.
 */
export function servingMethods(
  handler: BehavioralSummary,
  methods: readonly string[],
): BehavioralSummary {
  const readAt = readHttpMetadata(handler)?.requestMethod ?? [];
  if (readAt.length === 0 || methods.length === 0) {
    return handler;
  }

  const decide = (condition: Predicate): Tri =>
    agreed(
      methods.map((method) =>
        evalPredicate(
          replacePredicateRefs(condition, (ref) =>
            withMethod(handler, ref, readAt, method),
          ),
          {},
        ),
      ),
    );
  const transitions = handler.transitions.flatMap((transition) =>
    pathTaken(transition, decide),
  );
  const unchanged =
    transitions.length === handler.transitions.length &&
    transitions.every((one, at) => one === handler.transitions[at]);
  return unchanged ? handler : { ...handler, transitions };
}

/** The one answer every method gives, or unknown when two differ. */
function agreed(answers: readonly Tri[]): Tri {
  const [first = "unknown"] = answers;
  return answers.every((answer) => answer === first) ? first : "unknown";
}

function pathTaken(
  transition: Transition,
  decide: (condition: Predicate) => Tri,
): Transition[] {
  const decided = transition.conditions.map(decide);
  if (decided.includes("false")) {
    return [];
  }
  return decided.includes("true")
    ? [
        {
          ...transition,
          conditions: transition.conditions.filter(
            (_, at) => decided[at] !== "true",
          ),
        },
      ]
    : [transition];
}

/** The value with each read of the method written out as `method`. */
function withMethod(
  handler: BehavioralSummary,
  ref: ValueRef,
  readAt: readonly (readonly string[])[],
  method: string,
): ValueRef {
  const path = namedReadPathOf(handler, ref);
  if (path !== null && readAt.some((at) => samePath(at, path))) {
    return { type: "literal", value: method };
  }
  return ref.type === "derived"
    ? { ...ref, from: withMethod(handler, ref.from, readAt, method) }
    : ref;
}

function samePath(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((segment, at) => segment === b[at]);
}
