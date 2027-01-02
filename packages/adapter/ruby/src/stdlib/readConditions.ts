/** The conditions that a read of the environment runs under, with the variables that they test. */

import {
  conditionsPassed,
  environmentEntry,
  variablesWithin,
} from "@suss/extractor";

import { children, field } from "../ast.js";
import { operandsOf, predicateOf } from "../paths/predicates.js";
import { testsBefore } from "../presence.js";
import { writtenNodeOf } from "../values/evaluator.js";
import { environmentReadAt } from "./environmentRead.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type { RubyFactSource } from "../factSource.js";
import type { RbNode } from "../parser.js";

/** What has to be true for the read at `node` to run, out to the method it is in. */
export function conditionsAt(
  node: RbNode,
  source: RubyFactSource,
): Predicate[] {
  return conditionsPassed(testsBefore(node).reverse(), (test) => {
    // The value that a `case` compares isn't inside its `when`.
    const variables = variablesWithin(
      [...operandsOf(test), test],
      children,
      (one) => variableAt(one, source),
    );
    return predicateOf(test, variables, source.db);
  });
}

const NAMES: ReadonlySet<string> = new Set([
  "identifier",
  "constant",
  "instance_variable",
]);

/** The variable that an expression gives, itself or through a name. A read with a fallback gives something without it too. */
function variableAt(node: RbNode, source: RubyFactSource): ValueRef | null {
  // `ENV["X"].present?` is false without the variable, as `ENV["X"]` is.
  if (node.type === "call" && field(node, "method")?.text === "present?") {
    const receiver = field(node, "receiver");
    return receiver === null ? null : variableAt(receiver, source);
  }
  const written = NAMES.has(node.type) ? writtenNodeOf(node, source.db) : node;
  const read = written === null ? null : environmentReadAt(written, source);
  return read === null || read.entry === null || read.passesFallback
    ? null
    : environmentEntry("ENV", read.entry);
}
