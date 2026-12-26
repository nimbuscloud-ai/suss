/**
 * The questions about a set of functions, asked in a few rounds of the
 * rules before any function is read. Reading them asks about one call, one
 * argument or one condition at a time, and on a large project those rounds
 * were nine tenths of the time it took to build the units.
 *
 * It asks about every callee, name, field, call and type written in a
 * function, which is more than reading it needs. One it misses is asked
 * about when it is read.
 */

import { typeKeyOf, valueKeyOf } from "../facts/names.js";
import { peelParens } from "../values/nodes.js";
import { askTogether } from "../values/resolve.js";

import type { Database } from "@suss/datalog";
import type { GoFileNames } from "../facts/names.js";
import type { GoNode } from "../parser.js";

/** A function, and the names in scope in its file. */
export interface FunctionToRead {
  readonly node: GoNode;
  readonly names: GoFileNames;
}

/** How each kind of node a value is read through is asked about. */
const VALUE_KEYS: Record<
  string,
  (names: GoFileNames, node: GoNode) => string | null
> = {
  call_expression: valueKeyOf,
  identifier: valueKeyOf,
  selector_expression: valueKeyOf,
  index_expression: valueKeyOf,
  type_assertion_expression: valueKeyOf,
  type_conversion_expression: valueKeyOf,
  qualified_type: typeKeyOf,
  type_identifier: typeKeyOf,
};

const READ_AS_VALUES = Object.keys(VALUE_KEYS);

export function askAhead(
  db: Database,
  functions: readonly FunctionToRead[],
): void {
  const callees = new Set<string>();
  const values = new Set<string>();
  for (const { node, names } of functions) {
    for (const written of node.descendantsOfType(READ_AS_VALUES)) {
      const key = VALUE_KEYS[written.type]?.(names, written) ?? null;
      if (key !== null && !isCallee(written)) {
        values.add(key);
      }
      const callee = written.childForFieldName("function");
      if (callee !== null) {
        callees.add(valueKeyOf(names, peelParens(callee)));
      }
    }
  }
  askTogether(db, { callees, values });
}

function isCallee(node: GoNode): boolean {
  return node.parent?.childForFieldName("function")?.id === node.id;
}
