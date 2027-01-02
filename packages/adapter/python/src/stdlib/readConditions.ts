/** The conditions that a read of the environment runs under, with the variables that they test. */

import {
  conditionsPassed,
  environmentEntry,
  variablesWithin,
} from "@suss/extractor";

import { children } from "../ast.js";
import { operandsOf, predicateOfBothSides } from "../paths/predicates.js";
import { testsBefore } from "../presence.js";
import { writtenNodeOf } from "../values/evaluator.js";
import { environmentReadAt } from "./environmentRead.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type { PythonFactSource } from "../factSource.js";
import type { PyNode } from "../parser.js";

/** What has to be true for the read at `node` to run, out to the function it is in. */
export function conditionsAt(
  node: PyNode,
  source: PythonFactSource,
): Predicate[] {
  return conditionsPassed(testsBefore(node).reverse(), (test) => {
    // The value that a `match` compares isn't inside its `case`.
    const variables = variablesWithin(
      [...operandsOf(test), test],
      children,
      (one) => variableAt(one, source),
    );
    return predicateOfBothSides(test, source.db, variables);
  });
}

const NAMES: ReadonlySet<string> = new Set(["identifier", "attribute"]);

/** The variable that an expression gives, itself or through a name. A read with a fallback gives something without it too. */
function variableAt(node: PyNode, source: PythonFactSource): ValueRef | null {
  const written = NAMES.has(node.type) ? writtenNodeOf(node, source.db) : node;
  const read = written === null ? null : environmentReadAt(written, source);
  return read === null || read.entry === null || read.passesFallback
    ? null
    : environmentEntry("os.environ", read.entry);
}
