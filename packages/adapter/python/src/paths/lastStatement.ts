/**
 * What a function's last statement says about whether it can come back.
 *
 *   def refuse(reason):
 *       log(reason)
 *       fail(404)
 *
 * Every path of `refuse` can only raise if every path of `fail` does. This
 * takes one look at the syntax, so it runs over every function of a project
 * to find the few whose paths are worth reading.
 */

import { SKIP_CHILDREN, walkDescendants } from "@suss/extractor";

import { calledName, children, field, isFunction } from "../ast.js";
import { partsOf } from "../body/making.js";

import type { MayThrow } from "@suss/extractor";
import type { PyNode } from "../parser.js";

type Names = ReadonlySet<string>;

/** The functions that all have to raise every time, by name. Null for a statement that comes back. */
type Needs = readonly string[] | null;

/** The functions whose last statement may raise. `known` has the names of library calls that raise. */
export function functionsThatMayRaise(
  definitions: Iterable<PyNode>,
  known: Names,
): MayThrow[] {
  const found: MayThrow[] = [];
  for (const fn of definitions) {
    const ifThrows = neededByLast(field(fn, "body"), known);
    const name = field(fn, "name")?.text;
    if (ifThrows !== null && name !== undefined) {
      found.push({ name, ifThrows });
    }
  }
  return found;
}

/** Whether the last statement of a block may raise, as far as its syntax says. */
export const mayEndInRaise = (block: PyNode | null | undefined): boolean =>
  neededByLast(block, NO_NAMES) !== null;

/** Whether the last statement raises itself, whatever the functions it calls do. */
export const endsInRaise = (block: PyNode | undefined): boolean =>
  neededByLast(block, NO_NAMES)?.length === 0;

const NO_NAMES: Names = new Set();

/** The nodes of one type that run as part of `node`, without the ones in a function written inside it. */
export function ownNodesIn(node: PyNode, type: string): PyNode[] {
  const found: PyNode[] = [];
  walkDescendants<PyNode, null>(node, null, children, {
    at: (one) => {
      if (one.type === type) {
        found.push(one);
      }
    },
    into: (one) => (isFunction(one) ? SKIP_CHILDREN : null),
  });
  return found;
}

/** The block of a clause or of a `with`, which is its last part. */
export const blockOf = (clause: PyNode): PyNode | undefined =>
  partsOf(clause).at(-1);

function neededByLast(block: PyNode | null | undefined, known: Names): Needs {
  const last = block?.type === "block" ? partsOf(block).at(-1) : undefined;
  return last === undefined
    ? null
    : (LAST_STATEMENTS[last.type]?.(last, known) ?? null);
}

const LAST_STATEMENTS: Readonly<
  Record<string, (last: PyNode, known: Names) => Needs>
> = {
  raise_statement: (last) => (isLeftToSubclasses(last) ? null : []),
  expression_statement: (last, known) => neededByCall(last, known),
  return_statement: (last, known) => neededByCall(last, known),
  if_statement: (last, known) => {
    const [, then, ...others] = partsOf(last);
    const hasElse = others.at(-1)?.type === "else_clause";
    return hasElse ? neededByAll([then, ...others.map(blockOf)], known) : null;
  },
  try_statement: (last, known) => {
    const [tried, ...clauses] = partsOf(last);
    const beside = clauses.filter(({ type }) => RUNS_BESIDE.has(type));
    if (beside.some((one) => neededByLast(blockOf(one), known) !== null)) {
      return [];
    }
    const handlers = clauses.filter(({ type }) => !RUNS_BESIDE.has(type));
    return neededByAll([tried, ...handlers.map(blockOf)], known);
  },
  with_statement: (last, known) => neededByLast(blockOf(last), known),
  match_statement: (last, known) =>
    neededByAll(
      children(field(last, "body"))
        .filter(({ type }) => type === "case_clause")
        .map(blockOf),
      known,
    ),
};

/** The clauses that can raise although the `try` block and the handlers come back. */
const RUNS_BESIDE: Names = new Set(["else_clause", "finally_clause"]);

function neededByAll(
  blocks: readonly (PyNode | undefined)[],
  known: Names,
): Needs {
  const needs = blocks.map((block) => neededByLast(block, known));
  return needs.some((one) => one === null)
    ? null
    : needs.flatMap((one) => one ?? []);
}

/** `refuse()`, `await refuse()` and `return refuse()`. */
function neededByCall(node: PyNode, known: Names): Needs {
  const value = partsOf(node)[0];
  if (value?.type === "await" || value?.type === "parenthesized_expression") {
    return neededByCall(value, known);
  }

  if (value?.type !== "call") {
    return null;
  }
  const name = calledName(value);
  return known.has(name) ? [] : [name];
}

/** A method that raises this is there to be declared again, also by a class that the run doesn't read. */
function isLeftToSubclasses(raise: PyNode): boolean {
  const raised = partsOf(raise)[0];
  const made = raised?.type === "call" ? field(raised, "function") : raised;
  return made?.text === "NotImplementedError";
}
