/** What reads each kind of Ruby syntax that makes steps of its own. */

import { added, at, Exit, readOf, written } from "@suss/resolution/body";

import { field, groupsWrittenBy, isRaiseCall } from "../ast.js";
import {
  branch,
  caseIn,
  caseWhen,
  either,
  matchOrNot,
  matchOrThrow,
  modifier,
} from "./branches.js";
import { callOf } from "./calls.js";
import { guarded, isGuarded, raise, rescueModifier } from "./errors.js";
import { expressionOf, isExpression } from "./expressions.js";
import { functionValue } from "./functions.js";
import { breaks, forEach, next, redo, repeat, returns } from "./loops.js";
import {
  type GivesValue,
  type Goes,
  type Making,
  nil,
  partsOf,
  type Syntax,
} from "./making.js";
import { listOf } from "./records.js";
import { unknown } from "./targets.js";
import { isSafe, JOINS, testOf } from "./tests.js";
import {
  alias,
  assignment,
  classOrModule,
  method,
  operatorAssignment,
  undefine,
} from "./writes.js";

import type { Expression } from "@suss/resolution/body";
import type { RbNode } from "../parser.js";
import type { KINDS } from "./kinds.js";

type Kind = (typeof KINDS)["statements"][number];

export const RUBY: Syntax = {
  give: (node, to, making) => {
    const read = statementFor(node, making);
    if (read === undefined) {
      making.deliver(making.expression(node), to, node);
      return;
    }
    read(node, to, making);
  },

  expression: (node, making) => {
    const read = statementFor(node, making);
    if (read === undefined) {
      return expressionOf(node, making);
    }
    const [only, ...others] = partsOf(node);
    if (
      node.type === "parenthesized_statements" &&
      only !== undefined &&
      others.length === 0
    ) {
      return making.expression(only);
    }
    const result = making.temporary();
    read(node, result, making);
    return readOf(result, at(node));
  },

  list: listOf,
  test: testOf,
};

/** Statements in order, with the clauses that rescue what they raise. */
const inOrder: GivesValue = (node, to, making) => {
  if (isGuarded(node)) {
    guarded(node, to, making);
    return;
  }
  making.giveAll(partsOf(node), to, node);
};

const STATEMENTS: Readonly<Record<Kind, GivesValue>> = {
  begin: inOrder,
  begin_block: inOrder,
  parenthesized_statements: inOrder,

  alias,
  undef: undefine,
  assignment,
  operator_assignment: operatorAssignment,
  method,
  singleton_method: method,
  class: classOrModule,
  module: classOrModule,
  singleton_class: classOrModule,

  if: branch,
  unless: branch,
  conditional: branch,
  if_modifier: modifier,
  unless_modifier: modifier,
  case: caseWhen,
  case_match: caseIn,
  match_pattern: matchOrThrow,
  test_pattern: matchOrNot,

  for: forEach,
  while: repeat,
  until: repeat,
  while_modifier: repeat,
  until_modifier: repeat,
  break: breaks,
  next,
  redo,
  retry: (node, _to, making) => making.retry(node),
  return: returns,
  rescue_modifier: rescueModifier,
};

/** The parts of a statement that have statements in them. */
const LISTS: ReadonlySet<string> = new Set([
  "body_statement",
  "block_body",
  "do",
  "else",
  "then",
]);

/** The expressions that only sometimes make steps of their own. An `elsif` always does. */
const SOMETIMES: Readonly<
  Record<string, (node: RbNode, making: Making) => GivesValue | undefined>
> = {
  elsif: () => branch,
  binary: (node) => {
    if (JOINS[field(node, "operator")?.text ?? ""] !== undefined) {
      return either;
    }
    return groupsWrittenBy(node).length > 0 ? matchWithNames : undefined;
  },
  call: (node, making) => {
    if (isRaiseCall(node)) {
      return raise;
    }
    if (isSafe(node)) {
      return safeCall;
    }
    return leavesByBreak(node, making) ? callThatEnds : undefined;
  },
  element_reference: (node, making) =>
    leavesByBreak(node, making) ? callThatEnds : undefined,
  // A file with a syntax error can have a block without its call.
  block: () => blockWithoutCall,
  do_block: () => blockWithoutCall,
  identifier: (node, { file, scope }) =>
    isRaiseCall(node) && file.local(node.text, scope, node.startIndex) === null
      ? raise
      : undefined,
};

function statementFor(node: RbNode, making: Making): GivesValue | undefined {
  if (LISTS.has(node.type)) {
    return inOrder;
  }
  return (
    STATEMENTS[node.type as Kind] ??
    SOMETIMES[node.type]?.(node, making) ??
    (isExpression(node) ? undefined : mayRun)
  );
}

/** Syntax that isn't what the grammar promised. Any part of it may run, any number of times. */
const mayRun: GivesValue = (node, to, making) => {
  const steps = making.steps(() => {
    for (const part of partsOf(node)) {
      making.give(part, "nowhere");
    }
  });
  making.push({ kind: "unknown", ...written(node), steps });
  if (to !== "nowhere") {
    making.deliver(unknown(node), to, node);
  }
};

// ---------------------------------------------------------------------------
// Calls
// ---------------------------------------------------------------------------

/** `user&.name` gives `nil` when `user` is `nil`, and doesn't run the arguments then. */
const safeCall: GivesValue = (node, to, making) => {
  const receiver = field(node, "receiver");
  if (receiver === null) {
    return;
  }
  const object = making.readable(making.expression(receiver));
  making.push({
    kind: "if",
    ...added(node),
    test: { kind: "isNothing", ...at(receiver), of: object() },
    steps: making.steps(() => making.deliver(nil(node), to, node)),
    otherwise: making.steps(() => {
      if (leavesByBreak(node, making)) {
        endsAtBreak(node, to, making, object());
        return;
      }
      making.deliver(callOf(node, making, { object: object() }), to, node);
    }),
  });
};

/** Whether the block of a call has a `break`, which ends the call. */
function leavesByBreak(node: RbNode, { file }: Making): boolean {
  const block = field(node, "block");
  if (block === null) {
    return false;
  }
  const { hasBreak, endsOnReturn } = file.of(block);
  return hasBreak && !endsOnReturn && !makesAProc(node);
}

/** The block of `proc { }` runs after the call that made it is over. */
const makesAProc = (node: RbNode): boolean =>
  field(node, "method")?.text === "proc" ||
  field(node, "receiver")?.text === "Proc";

const callThatEnds: GivesValue = (node, to, making) =>
  endsAtBreak(node, to, making);

const blockWithoutCall: GivesValue = (node, to, making) =>
  making.deliver(functionValue(node, making), to, node);

/** `rows.each { |row| break row if row.ok? }`, where the call gives the row of the `break`. */
function endsAtBreak(
  node: RbNode,
  to: Goes,
  making: Making,
  object?: Expression,
): void {
  const block = field(node, "block");
  if (block === null) {
    return;
  }
  const result = to === "nowhere" ? null : making.temporary();
  const ends = new Exit(at(node));
  making.file.of(block).afterBreak = {
    block: ends.leave(added(node)).block,
    result,
  };
  const steps = making.steps(() => {
    const value = callOf(node, making, {
      ...(object === undefined ? {} : { object }),
      blockWrites: result === null ? [] : [result],
    });
    making.deliver(value, result ?? "nowhere", node);
  });
  making.push(...ends.around(steps));
  if (result !== null) {
    making.deliver(readOf(result, at(node)), to, node);
  }
}

/** `/(?<year>\d+)/ =~ text` writes `year`. */
const matchWithNames: GivesValue = (node, to, making) => {
  const matched = making.readable(expressionOf(node, making));
  for (const name of groupsWrittenBy(node)) {
    const variable = making.file.local(name, making.scope, node.endIndex);
    if (variable !== null) {
      making.push({
        kind: "write",
        ...added(node),
        to: readOf(variable, at(node)),
        value: unknown(node, [matched()]),
        changesValue: false,
      });
    }
  }
  making.deliver(matched(), to, node);
};
