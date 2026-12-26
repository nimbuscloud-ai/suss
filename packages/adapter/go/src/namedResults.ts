/**
 * What a function gives back through the names of its results, which no
 * `return` has to write:
 *
 *     func routes() (h http.Handler) {
 *         h = users()
 *         return
 *     }
 */

import { enclosingFunction } from "./facts/names.js";
import { localDeclarationFor } from "./values/bindings.js";
import { namedResultsOf } from "./values/expressions.js";
import { everyValueOf, writtenBy } from "./valuesBefore.js";

import type { GoNode } from "./parser.js";

/** Which result of a function a declared name is, or null when it is none of them. */
export function resultNamed(name: GoNode, fn: GoNode): number | null {
  const at = namedResultsOf(fn).findIndex(({ id }) => id === name.id);
  return at < 0 ? null : at;
}

/** What a function's returns give back through the name of a result. */
export interface NamedReturns {
  readonly name: GoNode;
  readonly values: readonly GoNode[];
  /** Whether nothing else can have set it by then. */
  readonly isKnown: boolean;
}

/** What the name of a result is set to at each bare `return` and each `return h`, or null when it has no name. */
export function namedReturns(fn: GoNode, result: number): NamedReturns | null {
  const name = namedResultsOf(fn)[result];
  if (name === undefined) {
    return null;
  }
  const left = fn.descendantsOfType("return_statement").flatMap((statement) => {
    if (statement === null || enclosingFunction(statement)?.id !== fn.id) {
      return [];
    }
    const values = statement.namedChildren[0]?.namedChildren ?? [];
    const written = values[result];
    const isName =
      written?.type === "identifier" &&
      localDeclarationFor(written)?.name.id === name.id;
    return values.length === 0 || isName ? [writtenBy(name, statement)] : [];
  });
  const isKnown = left.every((one) => one !== null);
  const values = isKnown
    ? left.flatMap((one) => one?.values ?? [])
    : everyValueOf(name);
  const once = new Map(values.map((value) => [value.id, value]));
  return { name, values: [...once.values()], isKnown };
}
