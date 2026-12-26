/**
 * Functions and classes as values, in the body they're written in. What
 * runs inside of them is made when somebody reads their own body.
 */

import { added, at } from "@suss/resolution/body";

import { field } from "../ast.js";
import { type Making, partsOf } from "./making.js";
import { unknown } from "./targets.js";

import type {
  Argument,
  Call,
  ClassValue,
  Expression,
  FunctionValue,
  Variable,
} from "@suss/resolution/body";
import type { PyNode } from "../parser.js";

export const callFunction = (
  node: PyNode,
  callee: Expression,
  args: readonly Argument[],
  writtenAs: Call["writtenAs"] = "call",
): Call => ({
  kind: "call",
  ...at(node),
  callee,
  args,
  constructs: false,
  runs: "now",
  writtenAs,
});

export const passed = (node: PyNode, value: Expression): Argument => ({
  kind: "position",
  ...at(node),
  name: null,
  value,
});

/** A `def` or a `lambda`. Python works its defaults out here, once, and not at each call. */
export function functionValue(node: PyNode, making: Making): FunctionValue {
  const { defaults } = making.file.of(node);
  const kept: Variable[] = [];
  for (const parameter of partsOf(field(node, "parameters"))) {
    const value = field(parameter, "value");
    if (value !== null && !isTheSameAnywhere(value)) {
      const variable = making.temporary();
      making.writeAdded(variable, making.expression(value));
      defaults.set(parameter.id, variable);
      kept.push(variable);
    }
  }
  return functionOver(node, making, kept);
}

function functionOver(
  node: PyNode,
  { file }: Making,
  alsoReads: readonly Variable[] = [],
): FunctionValue {
  const { body } = file.of(node);
  const { reads, writes } = file.capturesOf(body);
  return {
    kind: "function",
    ...at(node),
    body,
    runsOn: "call",
    reads: [...reads, ...alsoReads],
    writes,
  };
}

const PLAIN: ReadonlySet<string> = new Set([
  "integer",
  "float",
  "true",
  "false",
  "none",
  "string",
]);

/** Whether a default can be read in the function as well as where the `def` is. */
const isTheSameAnywhere = (value: PyNode): boolean =>
  PLAIN.has(value.type) &&
  value.descendantsOfType("interpolation").length === 0;

/** `(row.id for row in rows)` reads `rows` here, and everything else when somebody asks for a value. */
export function generatorValue(node: PyNode, making: Making): Expression {
  const first = partsOf(node).find(({ type }) => type === "for_in_clause");
  const collection = first === undefined ? null : field(first, "right");
  if (collection === null) {
    return unknown(node);
  }
  const over = making.expression(collection);
  return callFunction(node, functionOver(node, making), [
    passed(collection, over),
  ]);
}

export function classValue(node: PyNode, making: Making): ClassValue {
  const listed = partsOf(field(node, "superclasses"));
  const bases = listed.filter(({ type }) => type !== "keyword_argument");
  // `metaclass=Meta` has no place in a class, and its value still runs here.
  for (const keyword of listed) {
    const value =
      keyword.type === "keyword_argument" ? field(keyword, "value") : null;
    if (value !== null) {
      making.push({
        kind: "run",
        ...added(keyword),
        value: making.expression(value),
      });
    }
  }
  const { body } = making.file.of(node);
  return {
    kind: "class",
    ...at(node),
    bases: making.inOrder(bases),
    opens: null,
    body,
    ...making.file.capturesOf(body),
  };
}
