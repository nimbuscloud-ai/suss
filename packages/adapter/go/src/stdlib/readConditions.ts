/** The predicate of a condition, with the variables of the environment that it tests. */

import { environmentEntry, variablesWithin } from "@suss/extractor";

import { localDeclarationOf } from "../facts/names.js";
import { predicateOf } from "../paths/predicates.js";
import { valueGiven } from "../routerTypes.js";
import { writtenNodeOf } from "../values/evaluator.js";
import { parsedNodeOf } from "../values/nodes.js";
import { mayBeSetAgain } from "../valuesBefore.js";
import { environmentReadAt } from "./environmentRead.js";

import type { Predicate, ValueRef } from "@suss/behavioral-ir";
import type { GoFactSource } from "../factSource.js";
import type { GoNode } from "../parser.js";

/** What a condition in a function of `file` tests. */
export function conditionOnVariables(
  test: GoNode,
  file: string,
  source: GoFactSource,
): Predicate {
  const variables = variablesWithin(
    testedIn(test),
    (node) => node.namedChildren,
    (node) => variableAt(node, file, source),
  );
  return predicateOf(test, source.db, variables);
}

/** The expressions in a test. A `case` compares the value of the `switch` around it, and its own statements aren't part of it. */
function testedIn(test: GoNode): GoNode[] {
  return test.type === "expression_case"
    ? [test.parent, test].flatMap(
        (one) => one?.childForFieldName("value") ?? [],
      )
    : [test];
}

/** The variable that an expression gives, itself or through a name. */
function variableAt(
  node: GoNode,
  file: string,
  source: GoFactSource,
): ValueRef | null {
  const read = node.type === "identifier" ? writtenTo(node, source) : node;
  const name =
    read === null ? null : environmentReadAt(read, file, source)?.entry;
  const called = read?.childForFieldName("function")?.text;
  return name === null || name === undefined || called === undefined
    ? null
    : environmentEntry(called, name);
}

/**
 * The value that a name was given. In `v, ok := os.LookupEnv("X")` that's
 * the call for both names, since each of them is empty without X.
 */
function writtenTo(name: GoNode, source: GoFactSource): GoNode | null {
  const written = writtenNodeOf(name, source.db);
  if (written !== null) {
    return parsedNodeOf(written);
  }
  const declared = localDeclarationOf(name)?.declaration.name;
  if (declared === undefined || mayBeSetAgain(name)) {
    return null;
  }
  const { value, result } = valueGiven(declared);
  // `ok == false` compares with a bool, and the value without X is a string.
  const isCompared = COMPARISONS.has(
    name.parent?.childForFieldName("operator")?.text ?? "",
  );
  return result === 1 && isCompared ? null : value;
}

const COMPARISONS: ReadonlySet<string> = new Set(["==", "!="]);
