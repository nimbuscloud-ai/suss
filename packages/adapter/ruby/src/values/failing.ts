/** Says which Ruby statements may fail, and so start a `rescue` around them. */

import { failingIn, RUNS_ELSEWHERE } from "@suss/values";

import {
  children,
  enclosingDefinition,
  field,
  MODULE_SCOPE_STOPS,
} from "../ast.js";
import { isBareCall } from "../facts/values.js";
import { RESCUING_BODIES } from "../handlers.js";

import type { Failing } from "@suss/values";
import type { RbNode } from "../parser.js";

/** `hash["id"]` gives nil for a key that isn't there, so it seldom fails. */
const FAILS: ReadonlyMap<string, Failing> = new Map([
  ["call", "call"],
  ["yield", "call"],
  ["super", "call"],
  ["element_reference", "read"],
]);

/** The statements inside another one are asked about one by one, and a `rescue` modifier takes what its own body raises. */
const ELSEWHERE_TYPES: ReadonlySet<string> = new Set([
  ...MODULE_SCOPE_STOPS,
  "then",
  "else",
  "elsif",
  "when",
  "in_clause",
  "do",
  "rescue_modifier",
]);

/** The statements that nothing is evaluated for before the statements inside them. */
const RUNS_ITS_STATEMENTS: ReadonlySet<string> = new Set([
  ...RESCUING_BODIES,
  "rescue_modifier",
]);

/** Their body is a statement of its own, written in front of the test. */
const MODIFIER_TYPES: ReadonlySet<string> = new Set([
  "if_modifier",
  "unless_modifier",
]);

export function failsAt(statement: RbNode): Failing | null {
  const evaluated = MODIFIER_TYPES.has(statement.type)
    ? field(statement, "condition")
    : statement;
  if (evaluated === null || RUNS_ITS_STATEMENTS.has(statement.type)) {
    return null;
  }
  const enclosing = enclosingDefinition(statement);
  return failingIn<RbNode>(evaluated, {
    childrenOf: children,
    failing: (node) => {
      if (ELSEWHERE_TYPES.has(node.type)) {
        return RUNS_ELSEWHERE;
      }
      return isBareCall(node, enclosing)
        ? "call"
        : (FAILS.get(node.type) ?? null);
    },
  });
}
