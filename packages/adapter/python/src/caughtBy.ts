/**
 * Reads the handlers around each call and raise in one body, as
 * composition needs them: which classes each `except` catches, which paths
 * through it raise the error again, and whether the `try` is still running
 * when a coroutine the call returns raises.
 */

import {
  handlersAround,
  leavesOnEveryPath,
  raisesAgainOf,
} from "@suss/extractor";

import { calledName, children, field, NodeMap, NodeSet } from "./ast.js";
import { classesListed, statusCallsOf } from "./exceptionClasses.js";
import { exceptClausesOf } from "./handlers.js";
import { caseArmOf } from "./paths/caseArms.js";
import { lowerPythonBody } from "./paths/lowering.js";
import { raisedResponses } from "./paths/raisedResponses.js";
import { callsOneOf, gathersExceptions, suppressorsOf } from "./suppressors.js";
import { moduleOf } from "./values/evaluator.js";

import type { CatchClause, CaughtBy } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { CaughtTest } from "@suss/extractor";
import type { PyNode } from "./parser.js";

/** The handlers written in one body. */
export interface HandlersIn {
  /** The ones around a node, innermost first. */
  around: (node: PyNode) => CaughtBy[];
  /** The classes they list, for the body to ask the rules about along with its other values. */
  classNodes: readonly PyNode[];
}

const NO_HANDLERS: HandlersIn = { around: () => [], classNodes: [] };

/** The words a body with a handler has in it, so one without them is not walked. */
const HANDLER_WORDS = /\b(?:except|finally|suppress|return_exceptions)\b/;

/** The handlers written in a function's body, or in a module. */
export function handlersIn(
  body: PyNode,
  facts: Database | undefined,
): HandlersIn {
  if (!HANDLER_WORDS.test(body.text)) {
    return NO_HANDLERS;
  }
  const reading: Reading = { facts, read: new NodeMap() };
  return {
    around: (node) => handlersAt(node, body, reading),
    classNodes: classNodesIn(body),
  };
}

interface Reading {
  facts: Database | undefined;
  /** Each clause once it has been read, since many calls are under the same one. */
  read: NodeMap<CatchClause>;
}

function handlersAt(node: PyNode, body: PyNode, reading: Reading): CaughtBy[] {
  const around = clausesAround(node, body, reading.facts);
  if (around.length === 0) {
    return [];
  }
  const rejected = rejectionSeenFrom(node);
  return around.flatMap(({ at, clauses }): CaughtBy[] => {
    const arrivals =
      at.type === "argument_list"
        ? { thrown: "no" as const }
        : arrivalsAt(node, at, rejected);
    // A `finally` runs after the excepts of its `try`, whichever of them ran.
    const cleanup = clauses.filter((one) => one.type === "finally_clause");
    const excepts = clauses.filter((one) => one.type !== "finally_clause");
    return [excepts, cleanup]
      .filter((group) => group.length > 0)
      .map((group) => ({
        clauses: group.map((clause) => clauseOf(clause, reading)),
        ...arrivals,
      }));
  });
}

/** Everything a raise passes on its way out of a body: each `except`, a `finally` that leaves, and a call that suppresses. */
function clausesAround(
  node: PyNode,
  body: PyNode,
  facts: Database | undefined,
) {
  return handlersAround<PyNode, PyNode>(node, {
    parentOf: (one) => one.parent,
    stopsAt: (one) => one.id === body.id,
    clausesOver: (parent, child) =>
      CLAUSES_OVER[parent.type]?.(parent, child, facts) ?? [],
  });
}

const CLAUSES_OVER: Record<
  string,
  (parent: PyNode, child: PyNode, facts: Database | undefined) => PyNode[]
> = {
  try_statement: (parent, child) => [
    ...(field(parent, "body")?.id === child.id ? exceptClausesOf(parent) : []),
    ...children(parent).filter(
      (clause) =>
        clause.type === "finally_clause" &&
        clause.id !== child.id &&
        exitsFrom(clause).length > 0,
    ),
  ],
  with_statement: (parent, child) =>
    field(parent, "body")?.id === child.id ? suppressorsOf(parent) : [],
  argument_list: (parent, _child, facts) =>
    parent.parent !== null && gathersExceptions(parent.parent, facts)
      ? [parent.parent]
      : [],
};

type Arrivals = Pick<CaughtBy, "thrown" | "rejected">;

/** Which errors a `try` sees: what the call throws, and what a coroutine it returns raises once it is awaited. */
function arrivalsAt(
  node: PyNode,
  handled: PyNode,
  rejected: CaughtBy["rejected"],
): Arrivals {
  if (runsLater(node, handled)) {
    return { thrown: "may", rejected: "may" };
  }
  return rejected === undefined ? {} : { rejected };
}

/** Whether a lambda, or a generator nothing reads in place, is between the two, so the code may run once the `try` is over. */
function runsLater(node: PyNode, handled: PyNode): boolean {
  let parent = node.parent;
  while (parent !== null && parent.id !== handled.id) {
    const generator =
      parent.type === "generator_expression" && parent.parent?.type !== "call";
    if (parent.type === "lambda" || generator) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

/** The calls that run the coroutine they are given before they return. */
const RUNNING_CALLS = new Set(["asyncio.run", "anyio.run", "trio.run"]);

const RUNNING_METHODS = new Set(["run_until_complete"]);

/** What a value goes through that leaves it the same coroutine, or a list of them. */
const PASSES_ON = new Set([
  "parenthesized_expression",
  "argument_list",
  "list",
  "tuple",
  "set",
  "list_splat",
  "list_comprehension",
  "set_comprehension",
  "generator_expression",
  "conditional_expression",
  "boolean_operator",
]);

/** Whether a `try` around a call sees what the coroutine it returns raises: absent when the call is awaited there. */
function rejectionSeenFrom(call: PyNode): CaughtBy["rejected"] {
  let parent = call.parent;
  let handedOn = false;
  while (parent !== null) {
    if (parent.type === "await" || runsCoroutine(parent)) {
      return undefined;
    }
    if (!PASSES_ON.has(parent.type) && parent.type !== "call") {
      break;
    }
    handedOn ||= parent.type === "call";
    parent = parent.parent;
  }
  const dropped =
    parent?.type === "return_statement" ||
    parent?.type === "expression_statement";
  return dropped && !handedOn ? "no" : "may";
}

function runsCoroutine(node: PyNode): boolean {
  return (
    node.type === "call" &&
    (RUNNING_METHODS.has(calledName(node)) || callsOneOf(node, RUNNING_CALLS))
  );
}

function clauseOf(clause: PyNode, reading: Reading): CatchClause {
  const known = reading.read.get(clause);
  if (known !== undefined) {
    return known;
  }
  const read = CLAUSES[clause.type]?.(clause, reading) ?? {};
  reading.read.set(clause, read);
  return read;
}

const CLAUSES: Record<
  string,
  (clause: PyNode, reading: Reading) => CatchClause
> = {
  except_clause: exceptClause,
  except_group_clause: exceptClause,
  finally_clause: finallyClause,
  // `with suppress(KeyError):`, or a call that gathers exceptions, which catches any
  call: (clause, { facts }) =>
    gathersExceptions(clause, facts)
      ? {}
      : classesListed(positionalArguments(clause), facts),
};

/** The classes an `except` lists, and the name it gives what it caught. */
function exceptParts(clause: PyNode): {
  listed: PyNode[];
  name: string | null;
} {
  const written = children(clause).filter(
    (child) => child.type !== "block" && child.type !== "comment",
  );
  const [only] = written;
  if (only?.type !== "as_pattern") {
    return { listed: written, name: null };
  }
  const [value, target] = children(only);
  return {
    listed: value === undefined ? [] : [value],
    name: target?.text ?? null,
  };
}

function bodyOf(clause: PyNode): PyNode | null {
  return children(clause).find((child) => child.type === "block") ?? null;
}

function exceptClause(clause: PyNode, reading: Reading): CatchClause {
  const { listed, name } = exceptParts(clause);
  const classes =
    listed.length === 0 ? {} : classesListed(listed, reading.facts);
  const body = bodyOf(clause);
  const raisesAgain =
    body === null ? undefined : raisedAgainIn(clause, body, name, reading);
  return { ...classes, ...(raisesAgain === undefined ? {} : { raisesAgain }) };
}

/** A `finally` that leaves the function drops whatever was raised, on the paths where it does. */
function finallyClause(clause: PyNode): CatchClause {
  const { statements } = lowerPythonBody(bodyOf(clause), exitsFrom(clause));
  return leavesOnEveryPath(statements)
    ? {}
    : { raisesAgain: [{ tests: [], conditional: true }] };
}

function raisedAgainIn(
  clause: PyNode,
  body: PyNode,
  caught: string | null,
  { facts }: Reading,
): CatchClause["raisesAgain"] {
  const rebound = caught !== null && rebinds(body, caught);
  const derived = rebound && rebindsFromItself(body, caught);
  const name = rebound ? null : caught;
  const raises = within(body, (one) => one.type === "raise_statement");
  const again = raises.filter((raise) =>
    children(raise)[0] === undefined
      ? !inOtherClause(raise, clause)
      : raisesByName(raise, derived ? caught : name),
  );
  if (again.length === 0) {
    return undefined;
  }
  const { calls, constants } = statusCallsOf(facts);
  const ended = raisedResponses(body, {
    calls,
    constants,
    module: moduleOf(body),
    facts,
  })
    .filter((one) => one.thrownByCall)
    .map((one) => one.statement);
  const otherEnds = [
    ...raises.filter((raise) => !again.includes(raise)),
    ...exitsFrom(body),
    ...ended,
  ];
  return raisesAgainOf({
    ...lowerPythonBody(body, [...again, ...otherEnds], new NodeSet(ended)),
    again,
    otherEnds,
    // After `e = wrap(e)`, a `raise e` may or may not raise what was caught.
    unsure: (raise) =>
      clausesAround(raise, body, facts).length > 0 ||
      (derived && children(raise)[0] !== undefined),
    testOf: (condition) => testOf(condition, name, facts),
  });
}

/** `raise e`, `raise e.with_traceback(t)`, or a new error of its class: `raise type(e)("why")`. */
function raisesByName(raise: PyNode, name: string | null): boolean {
  const [raised] = children(raise);
  return (
    raised !== undefined && name !== null && errorOf(raised)?.text === name
  );
}

const SAME_ERROR_METHODS = new Set(["with_traceback"]);

/** The expression for the caught error that a raise of this one raises again. */
function errorOf(raised: PyNode): PyNode | null {
  if (raised.type === "parenthesized_expression") {
    const [inner] = children(raised);
    return inner === undefined ? null : errorOf(inner);
  }
  const callee = raised.type === "call" ? field(raised, "function") : null;
  if (callee === null) {
    return raised;
  }
  if (callee.type === "attribute") {
    return SAME_ERROR_METHODS.has(calledName(raised)) ||
      field(callee, "attribute")?.text === "__class__"
      ? field(callee, "object")
      : null;
  }
  return callee.type === "call" && field(callee, "function")?.text === "type"
    ? (positionalArguments(callee)[0] ?? null)
    : null;
}

/** Whether an `except` written inside this clause is the one whose error a bare `raise` raises. */
function inOtherClause(raise: PyNode, clause: PyNode): boolean {
  let parent = raise.parent;
  while (parent !== null && parent.id !== clause.id) {
    if (
      parent.type === "except_clause" ||
      parent.type === "except_group_clause"
    ) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

/** The part of each of these that gives a name a value. */
const BINDS: Record<string, (node: PyNode) => PyNode | null> = {
  assignment: (node) => field(node, "left"),
  augmented_assignment: (node) => field(node, "left"),
  for_statement: (node) => field(node, "left"),
  named_expression: (node) => field(node, "name"),
  as_pattern_target: (node) => node,
};

function rebinds(node: PyNode, name: string): boolean {
  const target = BINDS[node.type]?.(node) ?? null;
  const written = target === null ? [] : [target, ...children(target)];
  return (
    written.some((one) => one.text === name) ||
    children(node).some((child) => rebinds(child, name))
  );
}

/** `e = wrap(e)`: a binding of the name to a value made from what it was. */
function rebindsFromItself(node: PyNode, name: string): boolean {
  const assigned =
    (node.type === "assignment" || node.type === "augmented_assignment") &&
    field(node, "left")?.text === name &&
    mentions(field(node, "right"), name);
  return (
    assigned || children(node).some((child) => rebindsFromItself(child, name))
  );
}

function mentions(node: PyNode | null, name: string): boolean {
  if (node === null) {
    return false;
  }
  return (
    (node.type === "identifier" && node.text === name) ||
    children(node).some((child) => mentions(child, name))
  );
}

/** A body written in one of these runs on its own. */
const OWN_BODY_TYPES = new Set([
  "function_definition",
  "class_definition",
  "lambda",
]);

/** Every node that matches, outside the bodies written in this one. */
function within(node: PyNode, matches: (node: PyNode) => boolean): PyNode[] {
  return children(node).flatMap((child) =>
    OWN_BODY_TYPES.has(child.type)
      ? []
      : [...(matches(child) ? [child] : []), ...within(child, matches)],
  );
}

const LOOP_EXITS = new Set(["break_statement", "continue_statement"]);

const LOOPS = new Set(["for_statement", "while_statement"]);

/** The statements that leave a clause without raising, those of its own loops left out. */
function exitsFrom(node: PyNode, inLoop = false): PyNode[] {
  return children(node).flatMap((child) => {
    if (OWN_BODY_TYPES.has(child.type)) {
      return [];
    }
    const leaves =
      child.type === "return_statement" ||
      (!inLoop && LOOP_EXITS.has(child.type));
    return [
      ...(leaves ? [child] : []),
      ...exitsFrom(child, inLoop || LOOPS.has(child.type)),
    ];
  });
}

function positionalArguments(call: PyNode): PyNode[] {
  return children(field(call, "arguments")).filter(
    (arg) => arg.type !== "keyword_argument" && arg.type !== "comment",
  );
}

/** `type(e) is NotFound` is left out, since it is false for a subclass. */
const CLASS_TEST = "isinstance";

type ReadTest = (
  node: PyNode,
  name: string,
  facts: Database | undefined,
) => CaughtTest<PyNode> | null;

/** What a condition in a clause tests about the error it caught, or null for anything else. */
function testOf(
  condition: PyNode,
  name: string | null,
  facts: Database | undefined,
): CaughtTest<PyNode> | null {
  return name === null
    ? null
    : (TESTS[condition.type]?.(condition, name, facts) ?? null);
}

const TESTS: Record<string, ReadTest> = {
  parenthesized_expression: (node, name, facts) => {
    const [inner] = children(node);
    return inner === undefined ? null : testOf(inner, name, facts);
  },
  not_operator: (node) => {
    const operand = field(node, "argument");
    return operand === null ? null : { kind: "not", operand };
  },
  boolean_operator: (node) => {
    const left = field(node, "left");
    const right = field(node, "right");
    return left === null || right === null
      ? null
      : {
          kind: field(node, "operator")?.text === "and" ? "and" : "or",
          operands: [left, right],
        };
  },
  call: (node, name, facts) => {
    const [tested, ...classes] = positionalArguments(node);
    return field(node, "function")?.text === CLASS_TEST && tested?.text === name
      ? classTest(classes, facts)
      : null;
  },
  // `case NotFound():` under `match e:`
  case_clause: (node, name, facts) => {
    const arm = caseArmOf(node);
    const subject = node.parent?.parent ?? null;
    if (
      arm === null ||
      arm.guard !== null ||
      subject === null ||
      field(subject, "subject")?.text !== name
    ) {
      return null;
    }
    return classTest(patternClasses(node), facts);
  },
};

const PATTERN_WRAPPERS = new Set([
  "case_pattern",
  "as_pattern",
  "union_pattern",
]);

/** The class each alternative of a `case` matches. A pattern that tests more than the class is given as it is, so nothing is read from it. */
function patternClasses(node: PyNode): PyNode[] {
  return children(node).flatMap((child) => {
    if (PATTERN_WRAPPERS.has(child.type)) {
      const parts = patternClasses(child);
      return parts.length === 0 ? [child] : parts;
    }
    if (child.type !== "class_pattern") {
      return child.type === "block" || child.type === "identifier"
        ? []
        : [child];
    }
    const [path, ...fields] = children(child);
    const [only, ...dotted] = children(path ?? null);
    return [
      fields.length === 0 && dotted.length === 0 && only !== undefined
        ? only
        : child,
    ];
  });
}

function classTest(
  nodes: readonly PyNode[],
  facts: Database | undefined,
): CaughtTest<PyNode> | null {
  const listed = classesListed(nodes, facts);
  return nodes.length === 0 || listed.mayCatchAny === true
    ? null
    : { kind: "class", listed };
}

const CLASS_CALLS = new Set([CLASS_TEST, "suppress"]);

/** The expressions in a body that list the classes a handler catches or tests for. */
function classNodesIn(body: PyNode): PyNode[] {
  const asked = within(body, () => true).flatMap((node) => {
    if (node.type === "except_clause" || node.type === "except_group_clause") {
      return exceptParts(node).listed;
    }
    return node.type === "call" && CLASS_CALLS.has(calledName(node))
      ? positionalArguments(node)
      : [];
  });
  return asked.flatMap((node) =>
    node.type === "tuple" ? children(node) : [node],
  );
}
