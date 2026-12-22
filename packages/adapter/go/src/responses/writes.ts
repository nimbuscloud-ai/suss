/**
 * The names and fields a Go statement writes, each with the value it
 * gets.
 */

import type { GoNode } from "../parser.js";

/** One name or field a statement writes, with the value it gets. */
export interface Write {
  readonly statement: GoNode;
  readonly target: GoNode;
  /** The expression on the right, or the call when the write takes one of its results. */
  readonly value: GoNode | null;
  readonly result: number | null;
  /** Whether the target gets the value itself, where `+=` and `++` work a new one out. */
  readonly replaces: boolean;
}

export const WRITING: ReadonlySet<string> = new Set([
  "assignment_statement",
  "short_var_declaration",
  "var_spec",
  "inc_statement",
  "dec_statement",
]);

export function writesOf(statement: GoNode): Write[] {
  const left = statement.childForFieldName("left");
  const targets =
    statement.type === "var_spec"
      ? statement.childrenForFieldName("name")
      : (left ?? statement).namedChildren;
  const values =
    (
      statement.childForFieldName("right") ??
      statement.childForFieldName("value")
    )?.namedChildren ?? [];
  const operator = statement.childForFieldName("operator")?.text ?? "=";
  const steps = left === null && statement.type !== "var_spec";
  const [only = null] = values;
  const each = targets.length === values.length;
  return targets.map((target, at) => ({
    statement,
    target,
    value: each ? (values[at] ?? null) : only,
    result: each || only === null ? null : at,
    replaces: operator === "=" && !steps,
  }));
}
