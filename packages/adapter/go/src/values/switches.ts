/**
 * How the lowering reads a switch. An expression switch is a chain of
 * `if`s, one for each case in the order Go tests them, with `default` as
 * the last `else`, so a case whose test settles picks its arm the way an
 * `if` does. The switch's value is bound once to a name of its own, and
 * each case compares that name with each of its values. A type switch
 * stays one branch with an arm for each clause.
 */

import { statementsOf } from "../paths/syntax.js";
import { namedOf } from "./nodes.js";

import type { GoNode } from "../parser.js";

export const EXPRESSION_SWITCH = "expression_switch_statement";

const CASE_TYPES: Record<string, string> = {
  expression_switch_statement: "expression_case",
  type_switch_statement: "type_case",
};

/** A switch's clauses in the order written, the default among them. */
export function clausesOf(statement: GoNode): GoNode[] {
  const caseType = CASE_TYPES[statement.type];
  return namedOf(statement).filter(
    (child) => child.type === caseType || child.type === "default_case",
  );
}

/** The cases Go tests one by one, in the order written, the default left out. */
export function testedCasesOf(statement: GoNode): GoNode[] {
  return clausesOf(statement).filter(
    (clause) => clause.type !== "default_case",
  );
}

export function defaultOf(statement: GoNode): GoNode | null {
  return (
    clausesOf(statement).find((clause) => clause.type === "default_case") ??
    null
  );
}

/** The value an expression switch compares each case with, or null for `switch { ... }`. */
export function tagOf(statement: GoNode): GoNode | null {
  return statement.type === EXPRESSION_SWITCH
    ? statement.childForFieldName("value")
    : null;
}

/** The values a case lists after `case`. */
export function caseValuesOf(clause: GoNode): GoNode[] {
  return namedOf(clause.childForFieldName("value"));
}

/** The expression switch a case value is written in. */
export function switchOfValue(value: GoNode): GoNode | null {
  for (let at = value.parent; at !== null; at = at.parent) {
    if (at.type === EXPRESSION_SWITCH) {
      return at;
    }
  }
  return null;
}

/** Whether a clause ends in `fallthrough`. */
export function fallsThrough(clause: GoNode): boolean {
  return statementsOf(clause).at(-1)?.type === "fallthrough_statement";
}
