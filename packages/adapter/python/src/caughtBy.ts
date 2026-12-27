/**
 * Reads the handlers around each call and raise in one body, as
 * composition needs them: which classes each `except` catches, which paths
 * through it raise the error again, and whether the `try` is still running
 * when a coroutine the call returns raises.
 */

import {
  handlersAround,
  handlersCatching,
  leavesOnEveryPath,
  raisesAgainOf,
  raisesOnceKept,
  UnmodeledFlow,
} from "@suss/extractor";

import {
  calledName,
  children,
  field,
  NodeMap,
  positionalArguments,
} from "./ast.js";
import { decidesPresence } from "./defaulted.js";
import {
  classesListed,
  classRaisedAt,
  statusCallsOf,
} from "./exceptionClasses.js";
import {
  bodyOf,
  errorOf,
  exceptClausesOf,
  exceptParts,
  isExceptClause,
  rebinds,
} from "./handlers.js";
import { siteOfCatcher } from "./paths/bodyQuestions.js";
import { caseArmOf } from "./paths/caseArms.js";
import { raisedResponses } from "./paths/raisedResponses.js";
import { statementsOfBody, statementsOfClause } from "./paths/statementsIn.js";
import { endingCallIn } from "./paths/statusCalls.js";
import { callsOneOf, gathersExceptions, suppressorsOf } from "./suppressors.js";
import { moduleOf, writtenNodesOf } from "./values/evaluator.js";

import type { CatchClause, CaughtBy, RaisedClass } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  Catches,
  CaughtTest,
  ExceptionRead,
  RaiseAfter,
} from "@suss/extractor";
import type { PyNode } from "./parser.js";

/** The handlers written in one body. */
export interface HandlersIn {
  /** The ones around a node, innermost first. */
  around: (node: PyNode) => CaughtBy[];
  /** Whether an `except`, or a call that suppresses, around a raise catches what it raises. */
  catches: (by: PyNode, raise: PyNode, exception: ExceptionRead) => Catches;
  /** The classes they list, for the body to ask the rules about along with its other values. */
  classNodes: readonly PyNode[];
}

const NO_HANDLERS: HandlersIn = {
  around: () => [],
  catches: () => "never",
  classNodes: [],
};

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
  const reading: Reading = { facts, read: new NodeMap(), body };
  return {
    around: (node) => handlersAt(node, body, reading),
    catches: (by, raise, exception) => catchesAt(by, raise, exception, reading),
    classNodes: classNodesIn(body),
  };
}

/**
 * Which `except` clauses may catch each raise in a body, for its paths.
 * A raise the caller already read the class of is matched by that class,
 * and any other by the class it is written with.
 */
export function catchesIn(
  handlers: HandlersIn,
  facts: Database | undefined,
  raised: readonly { statement: PyNode; raised?: RaisedClass }[] = [],
): (by: PyNode, raise: PyNode) => Catches {
  const known = new NodeMap<ExceptionRead>();
  for (const one of raised) {
    if (one.raised !== undefined) {
      known.set(endingCallIn(one.statement), one.raised);
    }
  }
  return (by, raise) => {
    const exception =
      known.get(raise) ?? classWrittenIn(raise, facts) ?? UNREAD_CLASS;
    known.set(raise, exception);
    return handlers.catches(by, raise, exception);
  };
}

const UNREAD_CLASS: ExceptionRead = { exceptionType: null };

/** The class a `raise` raises. A bare `raise` raises again what was caught, which this leaves unread. */
function classWrittenIn(
  raise: PyNode,
  facts: Database | undefined,
): RaisedClass | null {
  const written = raise.type === "raise_statement" ? raise.namedChild(0) : null;
  return written === null ? null : classRaisedAt(written, facts);
}

function catchesAt(
  by: PyNode,
  raise: PyNode,
  exception: ExceptionRead,
  reading: Reading,
): Catches {
  const tried = handledBy(by);
  if (runsLater(raise, tried) || isAfterBody(raise, by, tried)) {
    return "never";
  }
  const { handlers, surely } = handlersCatching(
    [clauseOf(by, reading)],
    exception,
  );
  if (handlers.length === 0) {
    return "never";
  }
  return surely ? "surely" : "maybe";
}

/** An `except*` is around the ones before it in the body, and doesn't take what they raise. */
function isAfterBody(raise: PyNode, by: PyNode, tried: PyNode): boolean {
  const body = field(tried, "body");
  return (
    by.type === "except_group_clause" &&
    body !== null &&
    raise.startIndex >= body.endIndex
  );
}

const HANDLED = new Set(["try_statement", "with_statement"]);

/** The `try` of an `except`, or the `with` of a call that suppresses. */
function handledBy(by: PyNode): PyNode {
  let at = by;
  while (at.parent !== null && !HANDLED.has(at.type)) {
    at = at.parent;
  }
  return at;
}

interface Reading {
  facts: Database | undefined;
  /** Each clause once it has been read, since many calls are under the same one. */
  read: NodeMap<CatchClause>;
  /** The body the handlers are written in. */
  body: PyNode;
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
  const dropsIt = unlessUnread(
    () => leavesOnEveryPath(statementsOfClause(clause, []).statements),
    false,
  );
  return dropsIt ? {} : { raisesAgain: MAYBE_AGAIN };
}

const MAYBE_AGAIN: NonNullable<CatchClause["raisesAgain"]> = [
  { tests: [], conditional: true },
];

/** Or else this, when a body has syntax with a way out that no path can be read through, such as `except*`. */
function unlessUnread<Result>(read: () => Result, unread: Result): Result {
  try {
    return read();
  } catch (error) {
    if (error instanceof UnmodeledFlow) {
      return unread;
    }
    throw error;
  }
}

function raisedAgainIn(
  clause: PyNode,
  body: PyNode,
  caught: string | null,
  reading: Reading,
): CatchClause["raisesAgain"] {
  const { facts } = reading;
  const rebound = caught !== null && rebinds(body, caught);
  const derived = rebound && rebindsFromItself(body, caught);
  const name = rebound ? null : caught;
  const raises = within(body, isRaise);
  const spelled = raises.filter((raise) =>
    children(raise)[0] === undefined
      ? !inOtherClause(raise, clause)
      : raisesByName(raise, derived ? caught : name),
  );
  // The facts don't know a later write replaces the caught name, so its own raises are left to the reading above.
  const throughValue = raises.filter(
    (raise) =>
      !raisesByName(raise, caught) && heldIn(raise, clause, facts) !== "never",
  );
  const again = raises.filter(
    (raise) => spelled.includes(raise) || throughValue.includes(raise),
  );
  const kept = caught === null ? undefined : keptFor(clause, body, reading);
  if (again.length === 0 && kept === undefined) {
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
  const endings = ended.map((statement) => ({
    call: endingCallIn(statement),
    exit: "throw" as const,
  }));
  return unlessUnread(
    () =>
      raisesAgainOf({
        ...statementsOfClause(clause, [...again, ...otherEnds], { endings }),
        again,
        otherEnds,
        goesOn: (end) => LOOP_EXITS.has(end.type),
        // After `e = wrap(e)`, a `raise e` may or may not raise what was caught.
        unsure: (raise) =>
          clausesAround(raise, body, facts).length > 0 ||
          (derived && children(raise)[0] !== undefined) ||
          (!spelled.includes(raise) &&
            throughValue.includes(raise) &&
            heldIn(raise, clause, facts) === "sometimes"),
        testOf: (condition) => testOf(condition, name, facts),
        kept,
      }),
    MAYBE_AGAIN,
  );
}

function isRaise(node: PyNode): boolean {
  return node.type === "raise_statement";
}

/** Whether a raise raises what a clause caught: surely, sometimes among other values, or never. */
type Held = "surely" | "sometimes" | "never";

/** Reads a raise's error through the facts, which give `except E as e` the clause as the value of `e`. */
function heldIn(
  raise: PyNode,
  clause: PyNode,
  facts: Database | undefined,
): Held {
  const [raised] = children(raise);
  const written = raised === undefined ? [] : writtenNodesOf(raised, facts);
  if (!written.some((one) => one?.id === clause.id)) {
    return "never";
  }
  return written.every((one) => one?.id === clause.id || one?.type === "none")
    ? "surely"
    : "sometimes";
}

/**
 * Whether a clause keeps what it caught for a later raise, `failure = e`
 * then `if failure: raise failure`. Sure when one of the body's own
 * statements keeps it and only tests of whether it was kept come before the raise.
 */
function keptFor(
  clause: PyNode,
  body: PyNode,
  reading: Reading,
): { unsure: boolean } | undefined {
  const { facts } = reading;
  const raises = within(reading.body, isRaise).filter(
    (raise) => !isWithin(raise, clause),
  );
  const later = raises.filter(
    (raise) => heldIn(raise, clause, facts) !== "never",
  );
  if (later.length === 0) {
    return undefined;
  }
  const sure =
    keepsAtTopLevel(body, clause, facts) &&
    later.some(
      (raise) =>
        heldIn(raise, clause, facts) === "surely" &&
        unlessUnread(
          () => raisesOnceKept(raiseAfter(raise, raises, clause, reading)),
          false,
        ),
    );
  return { unsure: !sure };
}

function isWithin(node: PyNode, outer: PyNode): boolean {
  return node.startIndex >= outer.startIndex && node.endIndex <= outer.endIndex;
}

const WRITES = new Set(["assignment", "augmented_assignment"]);

/** Whether one of the body's own statements writes what the clause caught, so every path leaving by the body's end has kept it. */
function keepsAtTopLevel(
  body: PyNode,
  clause: PyNode,
  facts: Database | undefined,
): boolean {
  return children(body).some((statement) => {
    const [written] =
      statement.type === "expression_statement" ? children(statement) : [];
    const right =
      written !== undefined && WRITES.has(written.type)
        ? field(written, "right")
        : null;
    return right !== null && keepsCaught(right, clause, facts);
  });
}

/** `failure = e`, or `failure = failure or e`, which is set afterwards because an exception is truthy. */
function keepsCaught(
  node: PyNode,
  clause: PyNode,
  facts: Database | undefined,
): boolean {
  const either =
    node.type === "boolean_operator" && field(node, "operator")?.text === "or";
  return either
    ? children(node).some((side) => keepsCaught(side, clause, facts))
    : holdsCaught(node, clause, facts);
}

function holdsCaught(
  node: PyNode,
  clause: PyNode,
  facts: Database | undefined,
): boolean {
  return writtenNodesOf(node, facts).some((one) => one?.id === clause.id);
}

function raiseAfter(
  raise: PyNode,
  raises: readonly PyNode[],
  clause: PyNode,
  reading: Reading,
): RaiseAfter<PyNode, PyNode> {
  const otherEnds = [
    ...raises.filter((one) => one.id !== raise.id),
    ...exitsFrom(reading.body),
  ];
  const over = clause.parent?.endIndex ?? clause.endIndex;
  return {
    ...statementsOfBody(reading.body, [raise, ...otherEnds]),
    raise,
    otherEnds,
    afterHandler: (condition) => condition.startIndex >= over,
    keptPasses: (condition, positive) =>
      decidesPresence(condition, positive, (expression) =>
        holdsCaught(expression, clause, reading.facts),
      ),
  };
}

/**
 * The site of the `try` whose `except` caught what this raise raises, when it
 * surely raises that: a bare `raise`, or `raise e` for the name the clause
 * gave it.
 */
export function rethrownTry(
  raise: PyNode,
  facts: Database | undefined,
): unknown {
  if (raise.type !== "raise_statement") {
    return undefined;
  }
  const bare = children(raise)[0] === undefined;
  for (let at = raise.parent; at !== null; at = at.parent) {
    if (OWN_BODY_TYPES.has(at.type)) {
      return undefined;
    }
    if (isExceptClause(at) && (bare || heldIn(raise, at, facts) === "surely")) {
      return siteOfCatcher(at);
    }
  }
  return undefined;
}

/** `raise e`, `raise e.with_traceback(t)`, or a new error of its class: `raise type(e)("why")`. */
function raisesByName(raise: PyNode, name: string | null): boolean {
  const [raised] = children(raise);
  return (
    raised !== undefined && name !== null && errorOf(raised)?.text === name
  );
}

/** Whether an `except` written inside this clause is the one whose error a bare `raise` raises. */
function inOtherClause(raise: PyNode, clause: PyNode): boolean {
  let parent = raise.parent;
  while (parent !== null && parent.id !== clause.id) {
    if (isExceptClause(parent)) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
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
