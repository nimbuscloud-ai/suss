/** Says which Python statements may fail, and so start an `except` around them. */

import { failingIn, RUNS_ELSEWHERE } from "@suss/values";

import { children } from "../ast.js";

import type { Failing } from "@suss/values";
import type { PyNode } from "../parser.js";

/** `row["id"]` raises for a key that isn't there, so it counts like a call. */
const FAILS: ReadonlyMap<string, Failing> = new Map([
  ["call", "call"],
  ["await", "call"],
  ["yield", "call"],
  ["subscript", "call"],
  ["assert_statement", "call"],
  ["import_statement", "call"],
  ["import_from_statement", "call"],
  ["attribute", "read"],
]);

/** The statements inside another one are asked about one by one, and an annotation raises nothing here. */
const ELSEWHERE_TYPES: ReadonlySet<string> = new Set([
  "block",
  "elif_clause",
  "else_clause",
  "except_clause",
  "except_group_clause",
  "finally_clause",
  "function_definition",
  "lambda",
  "class_definition",
  "type",
]);

export function failsAt(statement: PyNode): Failing | null {
  return failingIn<PyNode>(statement, {
    childrenOf: children,
    failing: ({ type }) =>
      ELSEWHERE_TYPES.has(type) ? RUNS_ELSEWHERE : (FAILS.get(type) ?? null),
  });
}
