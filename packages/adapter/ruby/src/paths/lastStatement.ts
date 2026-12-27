/**
 * What a method's last statement says about whether it can come back.
 *
 *   def refuse(reason)
 *     log(reason)
 *     deny!
 *   end
 *
 * Every path of `refuse` can only raise if every path of `deny!` does. This
 * takes one look at the syntax, so it runs over every method of a project
 * to find the few whose paths are worth reading.
 */

import {
  children,
  field,
  isRaiseCall,
  lastStatement,
  readCallArgs,
  statementsOf,
} from "../ast.js";
import { constructedClass } from "../raises.js";
import { calleeMethodName } from "./effects.js";

import type { MayThrow } from "@suss/extractor";
import type { RbNode } from "../parser.js";

/** The methods that all have to raise every time, by name. Null for a statement that comes back. */
type Needs = readonly string[] | null;

/** The methods whose last statement may raise. */
export function methodsThatMayRaise(methods: Iterable<RbNode>): MayThrow[] {
  const found: MayThrow[] = [];
  for (const method of methods) {
    const ifThrows = neededByLast(statementsOf(method));
    const name = field(method, "name")?.text;
    if (ifThrows !== null && name !== undefined) {
      found.push({ name, ifThrows });
    }
  }
  return found;
}

/** Whether a method's last statement may raise, as far as its syntax says. */
export const mayEndInRaise = (method: RbNode): boolean =>
  neededByLast(statementsOf(method)) !== null;

const neededByLast = (last: RbNode | null | undefined): Needs =>
  last == null ? null : (LAST_STATEMENTS[last.type]?.(last) ?? null);

/** The nodes that list statements. */
const BLOCKS = [
  "body_statement",
  "begin",
  "parenthesized_statements",
  "then",
  "else",
  "ensure",
];

const LAST_STATEMENTS: Readonly<Record<string, (last: RbNode) => Needs>> = {
  ...Object.fromEntries(BLOCKS.map((type) => [type, neededByBlock])),
  call: neededByCall,
  identifier: neededByCall,
  return: (last) => neededByLast(children(children(last)[0])[0]),
  if: neededByArms,
  unless: neededByArms,
  elsif: neededByArms,
  case: (last) => {
    const otherwise = children(last).find(({ type }) => type === "else");
    return otherwise === undefined
      ? null
      : neededByAll([...bodiesIn(last, "when"), otherwise]);
  },
  // Without an `else` it raises when no pattern matches.
  case_match: (last) =>
    neededByAll([
      ...bodiesIn(last, "in_clause"),
      ...children(last).filter(({ type }) => type === "else"),
    ]),
};

/** The clauses that can raise although the statements before them come back. */
const RUNS_BESIDE: ReadonlySet<string> = new Set(["else", "ensure"]);

const isClause = ({ type }: RbNode): boolean =>
  type === "rescue" || RUNS_BESIDE.has(type);

function neededByBlock(block: RbNode): Needs {
  const written = children(block);
  const beside = written.filter(({ type }) => RUNS_BESIDE.has(type));
  if (beside.some((one) => neededByLast(one) !== null)) {
    return [];
  }
  const own = lastStatement(written.filter((one) => !isClause(one)));
  return neededByAll([own, ...bodiesIn(block, "rescue")]);
}

const bodiesIn = (node: RbNode, type: string): (RbNode | null)[] =>
  children(node)
    .filter((one) => one.type === type)
    .map((one) => field(one, "body"));

function neededByArms(branch: RbNode): Needs {
  const otherwise = field(branch, "alternative");
  return otherwise === null
    ? null
    : neededByAll([field(branch, "consequence"), otherwise]);
}

function neededByAll(blocks: readonly (RbNode | null | undefined)[]): Needs {
  const needs = blocks.map(neededByLast);
  return needs.some((one) => one === null)
    ? null
    : needs.flatMap((one) => one ?? []);
}

function neededByCall(call: RbNode): Needs {
  if (isRaiseCall(call)) {
    return isLeftToSubclasses(call) ? null : [];
  }
  const name = calleeMethodName(call);
  return name === undefined ? null : [name];
}

/** A method that raises this is there to be defined again, also by a class that the run doesn't read. */
function isLeftToSubclasses(raise: RbNode): boolean {
  const [raised] = readCallArgs(field(raise, "arguments")).positional;
  return (
    raised !== undefined &&
    (constructedClass(raised) ?? raised).text === "NotImplementedError"
  );
}
