/**
 * How Go writes the calls the facts state. Besides `f(x)`, the facts have
 * a call for a struct literal, for a conversion such as `UserID(7)`, and
 * for a loop, since `for range walk` calls `walk`. Those three only get an
 * effect when a function goes with them, as in `&cobra.Command{Run: serve}`.
 */

import { literalTypeOf, readName, valueKeyOf } from "../facts/names.js";
import { linesOf } from "../paths/syntax.js";
import { argumentsOf } from "../values/expressions.js";

import type { EffectArg, WrittenCall } from "@suss/extractor";
import type { CallReach } from "@suss/resolution";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

/** What reading a call needs besides its node. */
export interface CallReading {
  readonly names: GoFileNames;
  readonly argOf: (key: string) => EffectArg;
  /** The name of the unit a function literal is, or would be. */
  readonly nameOfLiteral: (literal: GoNode) => string;
}

/** The call as its effect shows it, or null for one that gets no effect. */
export function writtenCallAt(
  node: GoNode,
  { runs, hands, startsTask }: CallReach,
  reading: CallReading,
): WrittenCall | null {
  const leadsToFunction = runs.length > 0 || hands.length > 0 || startsTask;
  const callee = node.childForFieldName("function");
  if (node.type !== "call_expression" || callee === null) {
    return leadsToFunction ? writtenAs(node, typeTextOf(node), []) : null;
  }
  if (!leadsToFunction && isTypeOrBuiltIn(reading.names, callee)) {
    return null;
  }
  return writtenAs(
    node,
    callee.type === "func_literal"
      ? reading.nameOfLiteral(callee)
      : callee.text,
    argumentsOf(node).map((argument) =>
      argument.type === "func_literal"
        ? null
        : reading.argOf(valueKeyOf(reading.names, argument)),
    ),
  );
}

function writtenAs(
  node: GoNode,
  callee: string,
  args: EffectArg[],
): WrittenCall {
  return {
    callee,
    args,
    location: linesOf(node),
    usedAsValue: !STATEMENTS.has(node.parent?.type ?? ""),
  };
}

/** The statements that throw away what a call gives back. */
const STATEMENTS: ReadonlySet<string> = new Set([
  "expression_statement",
  "go_statement",
  "defer_statement",
]);

/** The type a literal or a conversion is written with, or what a loop goes over. */
function typeTextOf(node: GoNode): string {
  const written =
    node.childForFieldName("right") ??
    node.childForFieldName("type") ??
    literalTypeOf(node);
  return (written ?? node).text;
}

/** Whether a call's callee is a type, `UserID(7)`, or something the language has built in, `len(xs)`. */
function isTypeOrBuiltIn(names: GoFileNames, callee: GoNode): boolean {
  if (callee.type !== "identifier") {
    return false;
  }
  const read = readName(names, callee);
  if (read.kind === "package") {
    return names.package.typeNames.has(callee.text);
  }
  if (read.kind === "local") {
    const { kind } = read.declaration;
    return kind === "type" || kind === "typeParameter";
  }
  return read.kind === "universe";
}
