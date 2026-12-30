/**
 * The consumer branches a check on what a branch reads looks at.
 *
 * After a closing `if`/`else`, the extractor keeps each arm as a path and
 * adds the path the arms rejoin into, which has neither arm's test. That
 * path takes the reads of both arms, so a read only one arm makes, under
 * that arm's test, would be judged as if nothing tested it. When the arms
 * are there beside it, ending at the same place with its conditions and
 * more, each arm is read in its place. An arm whose own tests say nothing
 * about the status runs on whatever the rejoined path runs on, so it
 * takes that path's `isDefault`. A rejoin earlier in the function leaves
 * no arms behind, and its reads stay where the extractor put them.
 */

import { isCatchEntry } from "@suss/behavioral-ir";

import {
  statusAccessorsFor,
  successAccessorsFor,
} from "../contract/declaredContract.js";
import { isStatusPredicate } from "./statusRanges.js";

import type {
  BehavioralSummary,
  Predicate,
  Transition,
} from "@suss/behavioral-ir";

function samePredicate(a: Predicate, b: Predicate): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Whether `arm` ends where `rejoined` does and adds tests to all of its
 * own. Entering a `catch` isn't one of them: the path without it is the
 * one where the try got to its end, and nothing else says what that reads.
 */
function isArmOf(arm: Transition, rejoined: Transition): boolean {
  return (
    arm !== rejoined &&
    JSON.stringify(arm.location) === JSON.stringify(rejoined.location) &&
    JSON.stringify(arm.output) === JSON.stringify(rejoined.output) &&
    arm.conditions.length > rejoined.conditions.length &&
    arm.conditions.some(isCatchEntry) ===
      rejoined.conditions.some(isCatchEntry) &&
    rejoined.conditions.every((c) =>
      arm.conditions.some((own) => samePredicate(c, own)),
    )
  );
}

export function branchesToRead(consumer: BehavioralSummary): Transition[] {
  const statusAccessors = statusAccessorsFor(consumer);
  const successAccessors = successAccessorsFor(consumer);
  const transitions = consumer.transitions;
  const rejoined = transitions.filter((t) =>
    transitions.some((other) => isArmOf(other, t)),
  );

  return transitions.flatMap((t) => {
    if (rejoined.includes(t)) {
      return [];
    }

    const into = rejoined.find((r) => r.isDefault && isArmOf(t, r));
    if (into === undefined) {
      return [t];
    }

    const ownTests = t.conditions.filter(
      (c) => !into.conditions.some((shared) => samePredicate(shared, c)),
    );
    const testsStatus = ownTests.some((c) =>
      isStatusPredicate(c, statusAccessors, successAccessors),
    );
    return testsStatus ? [t] : [{ ...t, isDefault: true }];
  });
}
