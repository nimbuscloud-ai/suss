/**
 * What a `Literal[...]` type lists. Both the evaluator's declared values
 * and the annotation reader take a `Literal` apart here, so the two read
 * it the same way.
 *
 * The grammar writes `Literal[...]` as a generic type in annotation
 * position and as a subscript anywhere else, which is where an alias's
 * right side ends up. Python flattens a `Literal` nested in another one,
 * and so does this. PEP 586 allows a string, bytes, an integer, a bool,
 * None or an enum member as an argument. A member is written as a name,
 * and so is an alias of another `Literal`, so both come back as the node
 * for the caller to follow.
 */

import {
  booleanLiteralValue,
  children,
  field,
  fields,
  numberLiteralValue,
  stringLiteralValue,
} from "../ast.js";

import type { PyNode } from "../parser.js";

export type LiteralArgument =
  | { kind: "written"; value: string | number | boolean | null }
  | { kind: "named"; node: PyNode };

/**
 * Each value a `Literal[...]` lists, in order, or null when the node is
 * not a `Literal` or one of its arguments is not a value Python allows
 * there.
 */
export function literalArguments(node: PyNode): LiteralArgument[] | null {
  const listed = listedArguments(node);
  if (listed === null || listed.length === 0) {
    return null;
  }
  const found: LiteralArgument[] = [];
  for (const argument of listed) {
    const read = argumentOf(argument);
    if (read === null) {
      return null;
    }
    found.push(...read);
  }
  return found;
}

/** `Literal` or `typing.Literal`, written under whatever module name the file imported. */
function isLiteralName(name: PyNode): boolean {
  const last = name.type === "attribute" ? field(name, "attribute") : name;
  return last?.type === "identifier" && last.text === "Literal";
}

/** The argument expressions, with the grammar's `type` wrapper taken off each. */
function listedArguments(node: PyNode): PyNode[] | null {
  if (node.type === "generic_type") {
    const [name, parameters] = children(node);
    if (
      name === undefined ||
      !isLiteralName(name) ||
      parameters === undefined
    ) {
      return null;
    }
    return children(parameters).flatMap((each) => {
      const inner = each.type === "type" ? children(each)[0] : each;
      return inner === undefined ? [] : [inner];
    });
  }
  if (node.type === "subscript") {
    const name = field(node, "value");
    return name !== null && isLiteralName(name)
      ? fields(node, "subscript")
      : null;
  }
  return null;
}

type ArgumentReader = (node: PyNode) => LiteralArgument[] | null;

const written = (
  value: string | number | boolean | null | undefined,
): LiteralArgument[] | null =>
  value === undefined ? null : [{ kind: "written", value }];

const named: ArgumentReader = (node) => [{ kind: "named", node }];

const ARGUMENT_READERS: Record<string, ArgumentReader> = {
  string: (node) => written(stringLiteralValue(node) ?? undefined),
  concatenated_string: (node) => written(stringLiteralValue(node) ?? undefined),
  integer: (node) => written(numberLiteralValue(node) ?? undefined),
  true: (node) => written(booleanLiteralValue(node) ?? undefined),
  false: (node) => written(booleanLiteralValue(node) ?? undefined),
  none: () => written(null),
  unary_operator: negativeInteger,
  identifier: named,
  attribute: named,
  generic_type: literalArguments,
  subscript: literalArguments,
};

function argumentOf(node: PyNode): LiteralArgument[] | null {
  const read = ARGUMENT_READERS[node.type];
  return read === undefined ? null : read(node);
}

/** `-1`, which the grammar writes as a minus applied to the integer. */
function negativeInteger(node: PyNode): LiteralArgument[] | null {
  const operand = field(node, "argument");
  const value =
    field(node, "operator")?.text === "-" && operand?.type === "integer"
      ? numberLiteralValue(operand)
      : null;
  return value === null ? null : written(-value);
}
