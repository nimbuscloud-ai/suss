/**
 * Reads the handlers around each call and raise in one method, as
 * composition needs them: which classes each `rescue` catches, and which
 * paths through it raise the error again.
 */

import { leavesOnEveryPath, raisesAgainOf } from "@suss/extractor";

import {
  BLOCK_TYPES,
  children,
  field,
  isRaiseCall,
  LAMBDA_TYPE,
  NodeMap,
  OWN_BODY_TYPES,
  readCallArgs,
  statementsOf,
} from "./ast.js";
import { classesOf, RUBY_EXCEPTIONS } from "./exceptionClasses.js";
import { handlersOver, rescuesAround } from "./handlers.js";
import { isBareMethodCall, localNamesIn } from "./paths/bareCalls.js";
import { caseArmOf } from "./paths/caseArms.js";
import { lowerRubyBody } from "./paths/lowering.js";
import { constructedClass } from "./raises.js";
import { constantRefCandidates, nestingAt } from "./scope.js";

import type {
  CatchClause,
  CaughtBy,
  CaughtClasses,
  RaisedClass,
} from "@suss/behavioral-ir";
import type { CaughtTest, RawBranch } from "@suss/extractor";
import type { ExceptionClass, RunExceptions } from "./exceptionClasses.js";
import type { RbNode } from "./parser.js";
import type { PatternTest } from "./paths/caseArms.js";
import type { InvocationSite } from "./paths/effects.js";
import type { HandlerClasses } from "./raisedStatuses.js";

/** What a `rescue` without a class list catches. */
const DEFAULT_RESCUED = "StandardError";

/** Reads the handlers around a node of one method, innermost first. */
export type HandlersIn = (node: RbNode) => CaughtBy[];

const NO_HANDLERS: HandlersIn = () => [];

/** The words a method with a handler has in it, so one without them is not walked. */
const HANDLER_WORDS = /\b(?:rescue|ensure|suppress)\b/;

/** The handlers written in a method, or in a block or lambda a pack claims. */
export function handlersIn(
  method: RbNode,
  exceptions: RunExceptions = RUBY_EXCEPTIONS,
): HandlersIn {
  const body = statementsOf(method);
  if (body === null || !HANDLER_WORDS.test(body.text)) {
    return NO_HANDLERS;
  }
  const reading: Reading = {
    exceptions,
    nesting: nestingAt(method),
    locals: localNamesIn(method),
    read: new NodeMap(),
  };
  return (node) => handlersAt(node, method, reading);
}

/** Each call, its effect saying which handlers the call is under. */
export function withHandlers(
  sites: readonly InvocationSite[],
  around: HandlersIn,
): InvocationSite[] {
  return sites.map((site) => {
    const caughtBy = around(site.call);
    return caughtBy.length === 0
      ? site
      : { ...site, effect: { ...site.effect, caughtBy } };
  });
}

interface Reading {
  exceptions: RunExceptions;
  nesting: readonly string[];
  locals: ReadonlySet<string>;
  /** Each clause once it has been read, since many calls are under the same one. */
  read: NodeMap<CatchClause>;
}

function handlersAt(
  node: RbNode,
  method: RbNode,
  reading: Reading,
): CaughtBy[] {
  const around = handlersOver(node, (one) => one.id === method.id);
  return around.flatMap(({ at, clauses }): CaughtBy[] => {
    const late = runsLater(node, at) ? { thrown: "may" as const } : {};
    // An `ensure` runs after the rescues of its body, whichever of them ran.
    const cleanup = clauses.filter((one) => one.type === "ensure");
    const rescues = clauses.filter((one) => one.type !== "ensure");
    return [rescues, cleanup.filter((one) => exitsFrom(one).length > 0)]
      .filter((group) => group.length > 0)
      .map((group) => ({
        clauses: group.map((clause) => clauseOf(clause, reading)),
        ...late,
      }));
  });
}

/** Whether a lambda is between the two, so the code may run once the handler is over. */
function runsLater(node: RbNode, handled: RbNode): boolean {
  let parent = node.parent;
  while (parent !== null && parent.id !== handled.id) {
    if (parent.type === LAMBDA_TYPE) {
      return true;
    }
    parent = parent.parent;
  }
  return false;
}

/** The classes a handler catches, as a summary records them. */
export function caughtClassesOf(caught: HandlerClasses): CaughtClasses {
  return {
    catches: caught.classes.map((one) => one.name),
    ...(caught.classes.some((one) => one.inheritableByUnread)
      ? { mayCatchUnreadClasses: true }
      : {}),
    ...(caught.someUnread ? { mayCatchAny: true } : {}),
  };
}

/** What a branch that ends at a raise says about the handlers it is written under. */
export type UnderHandlers = Pick<RawBranch, "raised" | "caughtBy">;

/** What a branch for a raise says when it is written at each of these places, under the handlers around each. */
export function underHandlers(
  places: CaughtBy[][],
  exception: ExceptionClass | null,
): UnderHandlers {
  if (places.every((around) => around.length === 0)) {
    return {};
  }
  return {
    caughtBy: places,
    ...(exception === null ? {} : { raised: raisedClassOf(exception) }),
  };
}

/** The class of what a raise raises, as a summary records it. */
function raisedClassOf(exception: ExceptionClass): RaisedClass {
  const [name, ...ancestors] = classesOf(exception);
  return {
    exceptionType: name ?? exception.name,
    exceptionAncestors: ancestors,
    ...(exception.incomplete ? { ancestryIncomplete: true } : {}),
  };
}

function clauseOf(clause: RbNode, reading: Reading): CatchClause {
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
  (clause: RbNode, reading: Reading) => CatchClause
> = {
  ensure: ensureClause,
  rescue: (clause, reading) => {
    const listed = field(clause, "exceptions");
    return {
      ...caughtClassesOf(
        listed === null
          ? defaultRescued(reading)
          : classesListed(children(listed), reading),
      ),
      ...raisedAgainIn(clause, field(clause, "body"), reading),
    };
  },
  rescue_modifier: (clause, reading) => ({
    ...caughtClassesOf(defaultRescued(reading)),
    ...raisedAgainIn(clause, field(clause, "handler"), reading),
  }),
  // `suppress(KeyError) { ... }`
  call: (clause, reading) => {
    const { positional } = readCallArgs(field(clause, "arguments"));
    return caughtClassesOf(classesListed(positional, reading));
  },
};

function defaultRescued(reading: Reading): HandlerClasses {
  const standard = { text: DEFAULT_RESCUED, candidates: [DEFAULT_RESCUED] };
  return { classes: [reading.exceptions.read(standard)], someUnread: false };
}

/** The classes these constants refer to. Anything but a constant, such as `*ERRORS`, is one the run could not read. */
function classesListed(
  nodes: readonly RbNode[],
  reading: Reading,
): HandlerClasses {
  const classes: ExceptionClass[] = [];
  let someUnread = false;
  for (const node of nodes) {
    const candidates = constantRefCandidates(node, reading.nesting);
    if (candidates.length === 0) {
      someUnread = true;
      continue;
    }
    classes.push(reading.exceptions.read({ text: node.text, candidates }));
  }
  return { classes, someUnread };
}

/** An `ensure` that leaves the method drops whatever was raised, on the paths where it does. */
function ensureClause(clause: RbNode): CatchClause {
  const { statements } = lowerRubyBody(clause, exitsFrom(clause), {
    endings: true,
  });
  return leavesOnEveryPath(statements)
    ? {}
    : { raisesAgain: [{ tests: [], conditional: true }] };
}

function raisedAgainIn(
  clause: RbNode,
  body: RbNode | null,
  reading: Reading,
): Pick<CatchClause, "raisesAgain"> {
  const caught = caughtName(clause);
  const rebound = caught !== null && body !== null && assigns(body, caught);
  const derived = rebound && assignsFromItself(body, caught);
  const name = rebound ? null : caught;
  const raises =
    body === null ? [] : within(body, (one) => isRaise(one, reading));
  const again = raises.filter(
    (raise) =>
      raisesByName(raise, derived ? caught : name) ||
      (raisesCurrent(raise) && !inOtherClause(raise, clause)),
  );
  if (body === null || again.length === 0) {
    return {};
  }
  if (isRaise(body, reading)) {
    return { raisesAgain: true };
  }
  const otherEnds = [
    ...raises.filter((raise) => !again.includes(raise)),
    ...exitsFrom(body),
  ];
  const raisesAgain = raisesAgainOf({
    ...lowerRubyBody(body, [...again, ...otherEnds], { endings: true }),
    again,
    otherEnds,
    // After `e = wrap(e)`, a `raise e` may or may not raise what was rescued.
    unsure: (raise) =>
      rescuesAround(raise, (one) => one.id === clause.id).length > 0 ||
      (derived && raisesByName(raise, caught)),
    testOf: (condition) => testOf(condition, name, reading),
  });
  return raisesAgain === undefined ? {} : { raisesAgain };
}

/** The name the clause gives what it caught. */
function caughtName(clause: RbNode): string | null {
  const variable = field(clause, "variable");
  return (variable === null ? undefined : children(variable)[0]?.text) ?? null;
}

function assigns(node: RbNode, name: string): boolean {
  const left = node.type === "assignment" ? field(node, "left") : null;
  const written = left === null ? [] : [left, ...children(left)];
  return (
    written.some((one) => one.text === name) ||
    children(node).some((child) => assigns(child, name))
  );
}

/** `e = wrap(e)`: an assignment of the name to a value made from what it was. */
function assignsFromItself(node: RbNode, name: string): boolean {
  const assigned =
    node.type === "assignment" &&
    field(node, "left")?.text === name &&
    mentions(field(node, "right"), name);
  return (
    assigned || children(node).some((child) => assignsFromItself(child, name))
  );
}

function mentions(node: RbNode | null, name: string): boolean {
  if (node === null) {
    return false;
  }
  return (
    (node.type === "identifier" && node.text === name) ||
    children(node).some((child) => mentions(child, name))
  );
}

/** `raise` or `raise $!`, which raise whatever is being rescued there. */
function raisesCurrent(raise: RbNode): boolean {
  const first = firstArgument(raise);
  return first === undefined || first.text === "$!";
}

/** `raise e`, or a new error of its class: `raise e.class, "why"`. */
function raisesByName(raise: RbNode, name: string | null): boolean {
  const first = firstArgument(raise);
  if (first === undefined || name === null) {
    return false;
  }
  const raised = constructedClass(first) ?? first;
  return raised.text === name || raised.text === `${name}.class`;
}

function firstArgument(raise: RbNode): RbNode | undefined {
  return readCallArgs(field(raise, "arguments")).positional[0];
}

/** Whether a `rescue` written inside this clause is the one whose error a bare `raise` raises. */
function inOtherClause(raise: RbNode, clause: RbNode): boolean {
  let child = raise;
  let parent = raise.parent;
  while (parent !== null && child.id !== clause.id) {
    const handler =
      child.type === "rescue" ||
      (parent.type === "rescue_modifier" &&
        field(parent, "handler")?.id === child.id);
    if (handler && parent.id !== clause.id) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

function isRaise(node: RbNode, reading: Pick<Reading, "locals">): boolean {
  return (
    isRaiseCall(node) &&
    (node.type === "call" || isBareMethodCall(node, reading.locals))
  );
}

/** Every node that matches, the node itself included, outside the bodies written in it. */
function within(node: RbNode, matches: (node: RbNode) => boolean): RbNode[] {
  if (OWN_BODY_TYPES.has(node.type)) {
    return [];
  }
  return [
    ...(matches(node) ? [node] : []),
    ...children(node).flatMap((child) => within(child, matches)),
  ];
}

const LOOP_EXITS = new Set(["break", "next", "redo"]);

/** What each of these leaves with `break` or `next` is itself. */
const LOOPS = new Set(["while", "until", "for", ...BLOCK_TYPES]);

/** The statements that leave a clause without raising, its own loops left out. */
function exitsFrom(node: RbNode, inLoop = false): RbNode[] {
  if (OWN_BODY_TYPES.has(node.type)) {
    return [];
  }
  const leaves =
    node.type === "return" || (!inLoop && LOOP_EXITS.has(node.type));
  return [
    ...(leaves ? [node] : []),
    ...children(node).flatMap((child) =>
      exitsFrom(child, inLoop || LOOPS.has(node.type)),
    ),
  ];
}

/** `instance_of?` is left out, since it is false for a subclass. */
const CLASS_TEST_METHODS = new Set(["is_a?", "kind_of?"]);

const JOINS: Record<string, "and" | "or"> = {
  "&&": "and",
  and: "and",
  "||": "or",
  or: "or",
};

/** What a condition in a clause tests about the error it caught, or null for anything else. */
function testOf(
  condition: RbNode,
  name: string | null,
  reading: Reading,
): CaughtTest<RbNode> | null {
  if (name === null) {
    return null;
  }
  return TESTS[condition.type]?.(condition, name, reading) ?? null;
}

type ReadTest = (
  node: RbNode,
  name: string,
  reading: Reading,
) => CaughtTest<RbNode> | null;

const TESTS: Record<string, ReadTest> = {
  parenthesized_statements: (node, name, reading) => {
    const [inner, ...rest] = children(node);
    return inner === undefined || rest.length > 0
      ? null
      : testOf(inner, name, reading);
  },
  unary: (node) => {
    const operand = field(node, "operand");
    const operator = field(node, "operator")?.text;
    return operand !== null && (operator === "!" || operator === "not")
      ? { kind: "not", operand }
      : null;
  },
  // `e.is_a?(NotFound) && x`, or `NotFound === e`
  binary: (node, name, reading) => {
    const left = field(node, "left");
    const right = field(node, "right");
    const operator = field(node, "operator")?.text ?? "";
    if (left === null || right === null) {
      return null;
    }
    const join = JOINS[operator];
    if (join !== undefined) {
      return { kind: join, operands: [left, right] };
    }
    return operator === "===" && right.text === name
      ? classTest([left], reading)
      : null;
  },
  call: (node, name, reading) =>
    CLASS_TEST_METHODS.has(field(node, "method")?.text ?? "") &&
    field(node, "receiver")?.text === name
      ? classTest(readCallArgs(field(node, "arguments")).positional, reading)
      : null,
  when: armTest,
  in_clause: armTest,
};

/** An arm of `case e` tests a class with each pattern, and an arm of a bare `case` tests conditions. */
function armTest(
  node: RbNode,
  name: string,
  reading: Reading,
): CaughtTest<RbNode> | null {
  const arm = caseArmOf(node);
  if (arm === null || arm.guard !== null || arm.tests.length === 0) {
    return null;
  }
  const operands = arm.tests.flatMap((test) =>
    test.kind === "condition" ? [test.test] : [],
  );
  if (operands.length === arm.tests.length) {
    return { kind: "or", operands };
  }
  const patterns = arm.tests.flatMap((test) => patternOn(test, name));
  return patterns.length === arm.tests.length
    ? classTest(patterns, reading)
    : null;
}

function patternOn(test: PatternTest, name: string): RbNode[] {
  return test.kind !== "condition" && test.subject.text === name
    ? [test.pattern]
    : [];
}

function classTest(
  nodes: readonly RbNode[],
  reading: Reading,
): CaughtTest<RbNode> | null {
  const listed = classesListed(nodes, reading);
  return nodes.length === 0 || listed.someUnread
    ? null
    : { kind: "class", listed: caughtClassesOf(listed) };
}
