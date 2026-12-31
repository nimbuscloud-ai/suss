/**
 * presence.ts: what a test says about whether a value is there.
 *
 * `if (x)`, `typeof x === "string"`, `"k" in o`, `Array.isArray(x)` and a
 * project's own type guard all answer the same question, so every pass
 * that asks it asks here, and a form added to this file counts for all of
 * them. Environment reads, `catch` clauses and the fields a client reads
 * off a response are the ones that do.
 *
 * `isShownBy` says what is known once a test has come out one way.
 * `testsBefore` lists the tests that have come out one way by the time a
 * node runs. `testAround` says whether a read is only asked about.
 */

import { Node, SyntaxKind } from "ts-morph";

import { isFunctionRoot } from "../discovery/shared.js";
import { caseArmOf } from "../paths/caseArms.js";
import { functionTargetOf, symbolBehind } from "../resolve/functionBehind.js";
import { runsInline } from "./descent.js";
import { returnedValues } from "./returnedValues.js";
import { writesUndefined } from "./undefinedValue.js";
import { climbSyntax, peelSyntax } from "./unwrap.js";

import type { PassedTest, RuledOut } from "@suss/extractor";
import type {
  BinaryExpression,
  CallExpression,
  CaseClause,
  Expression,
  Statement,
} from "ts-morph";

/** The value a test is asked about. `members` are read off the expression first. */
export interface Tested {
  is(expression: Node, members?: readonly string[]): boolean;
  /** Whether the value is what `container` has under `key`. */
  isKeyOf(key: Node, container: Node, members?: readonly string[]): boolean;
  /** What the test has to rule out. Left out for a value that is missing. */
  readonly what?: RuledOut;
  /**
   * Which tests don't count. `valueTests` leaves out `x === "a"`, and
   * `typeTests` leaves out `typeof x === "string"` as well, which can be
   * false for a value that is there.
   */
  readonly leavesOut?: "typeTests" | "valueTests";
  /** Whether to go on into a `const` the test reads and a function it calls. */
  readonly followsNames?: boolean;
}

/** How many names and calls one test is followed through. */
const MAX_FOLLOWED = 3;

/** Whether the value is there once `test` has come out as `outcome`. */
export function isShownBy(
  test: Node,
  outcome: boolean,
  tested: Tested,
  followed = 0,
): boolean {
  const expression = peelSyntax(test);
  if (Node.isCaseClause(expression)) {
    return isShownByCase(expression, outcome, tested);
  }
  if (tested.is(expression)) {
    return outcome;
  }
  const negated = negatedOperand(expression);
  if (negated !== null) {
    return isShownBy(negated, !outcome, tested, followed);
  }
  if (Node.isBinaryExpression(expression)) {
    const shown = BY_OPERATOR[expression.getOperatorToken().getText()];
    return shown?.({ expression, outcome, tested, followed }) ?? false;
  }
  if (Node.isCallExpression(expression)) {
    return isShownByCall(expression, outcome, tested, followed);
  }
  const written =
    tested.followsNames === true && followed < MAX_FOLLOWED
      ? constantBehind(expression)
      : null;
  return written !== null && isShownBy(written, outcome, tested, followed + 1);
}

interface OperatorTest {
  expression: BinaryExpression;
  outcome: boolean;
  tested: Tested;
  followed: number;
}

type ShownByOperator = (test: OperatorTest) => boolean;

const BY_OPERATOR: Readonly<Record<string, ShownByOperator>> = {
  "&&": (test) => isShownByLogical(test, true),
  "||": (test) => isShownByLogical(test, false),
  "===": isShownByEquality,
  "==": isShownByEquality,
  "!==": isShownByEquality,
  "!=": isShownByEquality,
  "<": isShownByOrder,
  "<=": isShownByOrder,
  ">": isShownByOrder,
  ">=": isShownByOrder,
  in: ({ expression, outcome, tested }) =>
    outcome &&
    asksFor(tested, "missing") &&
    tested.isKeyOf(
      peelSyntax(expression.getLeft()),
      peelSyntax(expression.getRight()),
    ),
  instanceof: ({ expression, outcome, tested }) =>
    outcome && countsTypes(tested) && isOperand(expression.getLeft(), tested),
};

/** `both` is what `a && b` comes out as only when both operands do, and `a || b` the other way round. */
function isShownByLogical(
  { expression, outcome, tested, followed }: OperatorTest,
  both: boolean,
): boolean {
  const operands = [expression.getLeft(), expression.getRight()];
  const shown = (operand: Expression): boolean =>
    isShownBy(operand, outcome, tested, followed);
  return outcome === both ? operands.some(shown) : operands.every(shown);
}

function isShownByEquality({
  expression,
  outcome,
  tested,
}: OperatorTest): boolean {
  const operator = expression.getOperatorToken().getText();
  const compared = {
    same: operator.startsWith("=") === outcome,
    loose: operator.length === 2,
    tested,
  };
  const left = peelSyntax(expression.getLeft());
  const right = peelSyntax(expression.getRight());
  return (
    isShownByComparison(left, right, compared) ||
    isShownByComparison(right, left, compared)
  );
}

/** What is known of `operand` once it did or didn't equal `other`. */
function isShownByComparison(
  operand: Node,
  other: Node,
  { same, loose, tested }: { same: boolean; loose: boolean; tested: Tested },
): boolean {
  if (Node.isTypeOfExpression(operand)) {
    return (
      Node.isStringLiteral(other) &&
      isOperand(operand.getExpression(), tested) &&
      isShownByType(other.getLiteralValue(), same, tested)
    );
  }
  if (!tested.is(operand)) {
    return false;
  }
  if (writesUndefined(other)) {
    return !same && (loose || asksFor(tested, "missing"));
  }
  // A strict comparison with null says nothing about `undefined`.
  if (Node.isNullLiteral(other)) {
    return !same && (loose || asksFor(tested, "null"));
  }
  return same && countsValues(tested) && isLiteral(other);
}

function isShownByType(type: string, same: boolean, tested: Tested): boolean {
  if (type === "undefined") {
    return !same && asksFor(tested, "missing");
  }
  // `typeof null` is "object" too.
  return (
    same &&
    countsTypes(tested) &&
    (type !== "object" || asksFor(tested, "missing"))
  );
}

/** `x > 0` is false for `undefined`, and not always for null. */
function isShownByOrder({
  expression,
  outcome,
  tested,
}: OperatorTest): boolean {
  return (
    outcome &&
    countsValues(tested) &&
    asksFor(tested, "missing") &&
    [expression.getLeft(), expression.getRight()].some((operand) =>
      isOperand(operand, tested),
    )
  );
}

/** An arm runs when the subject is one of its labels, and a `default` when it is none of the others'. */
function isShownByCase(
  clause: CaseClause,
  outcome: boolean,
  tested: Tested,
): boolean {
  const arm = caseArmOf(clause);
  if (arm === null) {
    return false;
  }
  const subject = peelSyntax(arm.subject);
  const shown = (label: Expression): boolean =>
    isShownByComparison(subject, peelSyntax(label), {
      same: outcome,
      loose: false,
      tested,
    });
  return outcome ? arm.labels.every(shown) : arm.labels.some(shown);
}

/** Functions of the language that are true only for a value of one type. */
const TYPE_TESTS: ReadonlySet<string> = new Set([
  "Array.isArray",
  "Number.isFinite",
  "Number.isInteger",
  "Number.isSafeInteger",
]);

/** Functions of the language that take an object and a key it may have. */
const KEY_TESTS: ReadonlySet<string> = new Set([
  "Object.hasOwn",
  "Object.prototype.hasOwnProperty.call",
  "Reflect.has",
]);

function isShownByCall(
  call: CallExpression,
  outcome: boolean,
  tested: Tested,
  followed: number,
): boolean {
  const callee = call.getExpression();
  const written = callee.getText();
  const [first, second] = call.getArguments();
  if (first === undefined) {
    return false;
  }
  if (written === "Boolean") {
    return isShownBy(first, outcome, tested, followed);
  }
  if (TYPE_TESTS.has(written)) {
    return outcome && countsTypes(tested) && isOperand(first, tested);
  }
  const keyed = keyTested(call, written, first, second);
  if (keyed !== null) {
    return (
      outcome &&
      asksFor(tested, "missing") &&
      tested.isKeyOf(keyed.key, peelSyntax(keyed.container))
    );
  }
  const guard = guardCalled(call, tested, followed);
  return (
    guard !== null &&
    isShownBy(
      guard.returns,
      outcome,
      throughParameters(tested, guard.passed),
      followed + 1,
    )
  );
}

/** The object and the key of `Object.hasOwn(o, "k")` and `o.hasOwnProperty("k")`. */
function keyTested(
  call: CallExpression,
  written: string,
  first: Node,
  second: Node | undefined,
): { container: Node; key: Node } | null {
  if (KEY_TESTS.has(written)) {
    return second === undefined ? null : { container: first, key: second };
  }
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) &&
    callee.getName() === "hasOwnProperty"
    ? { container: callee.getExpression(), key: first }
    : null;
}

/** A project function a test calls: the one value it returns, and what it was passed. */
interface Guard {
  returns: Node;
  passed: ReadonlyMap<string, Node>;
}

function guardCalled(
  call: CallExpression,
  tested: Tested,
  followed: number,
): Guard | null {
  const callee = call.getExpression();
  if (
    tested.followsNames !== true ||
    followed >= MAX_FOLLOWED ||
    !Node.isIdentifier(callee)
  ) {
    return null;
  }
  const func = functionTargetOf(callee)?.func;
  const [returns, ...others] = func === undefined ? [] : returnedValues(func);
  if (func === undefined || returns === undefined || others.length > 0) {
    return null;
  }
  const passed = new Map<string, Node>();
  const written = call.getArguments();
  func.getParameters().forEach((parameter, at) => {
    const argument = written[at];
    if (
      argument !== undefined &&
      !Node.isSpreadElement(argument) &&
      Node.isIdentifier(parameter.getNameNode())
    ) {
      passed.set(parameter.getName(), argument);
    }
  });
  return { returns, passed };
}

/** The same value, for a test written on the parameters it was passed for. */
function throughParameters(
  tested: Tested,
  passed: ReadonlyMap<string, Node>,
): Tested {
  const outside = (
    expression: Node,
    members: readonly string[],
    ask: (argument: Node, members: readonly string[]) => boolean,
  ): boolean => {
    const { root, read } = membersOff(expression);
    const argument = Node.isIdentifier(root)
      ? passed.get(root.getText())
      : undefined;
    return argument !== undefined && ask(argument, [...read, ...members]);
  };
  return {
    ...tested,
    is: (expression, members = []) =>
      outside(expression, members, (argument, off) => tested.is(argument, off)),
    isKeyOf: (key, container, members = []) =>
      outside(container, members, (argument, off) =>
        tested.isKeyOf(key, argument, off),
      ),
  };
}

/**
 * The expression a chain of reads starts at, and what it reads off it. An
 * entry with a computed key, and what a method gives back, are read off
 * the object too: `items?.includes("a")` is only true when there are items.
 */
export function membersOff(expression: Node): { root: Node; read: string[] } {
  const read: string[] = [];
  let root = peelSyntax(expression);
  for (;;) {
    if (Node.isPropertyAccessExpression(root)) {
      read.unshift(root.getName());
      root = peelSyntax(root.getExpression());
    } else if (Node.isElementAccessExpression(root)) {
      const key = root.getArgumentExpression();
      read.unshift(Node.isStringLiteral(key) ? key.getLiteralValue() : "[]");
      root = peelSyntax(root.getExpression());
    } else if (
      Node.isCallExpression(root) &&
      Node.isPropertyAccessExpression(root.getExpression())
    ) {
      root = root.getExpression();
    } else {
      return { root, read };
    }
  }
}

/** What a `const` was declared as, when the expression is its name. */
function constantBehind(expression: Node): Expression | null {
  if (!Node.isIdentifier(expression)) {
    return null;
  }
  const declaration = symbolBehind(expression)?.getValueDeclaration();
  return Node.isVariableDeclaration(declaration) &&
    declaration.getVariableStatement()?.getDeclarationKind() === "const" &&
    Node.isIdentifier(declaration.getNameNode())
    ? (declaration.getInitializer() ?? null)
    : null;
}

function isOperand(operand: Node, tested: Tested): boolean {
  return tested.is(peelSyntax(operand));
}

function asksFor(tested: Tested, what: RuledOut): boolean {
  return (tested.what ?? "missing") === what;
}

const countsTypes = ({ leavesOut }: Tested): boolean =>
  leavesOut !== "typeTests";
const countsValues = ({ leavesOut }: Tested): boolean =>
  leavesOut === undefined;

function isLiteral(node: Node): boolean {
  return (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    Node.isNumericLiteral(node) ||
    Node.isTrueLiteral(node) ||
    Node.isFalseLiteral(node)
  );
}

/** The operand of a `!`, or null for anything else. */
export function negatedOperand(node: Node): Node | null {
  return Node.isPrefixUnaryExpression(node) &&
    node.getOperatorToken() === SyntaxKind.ExclamationToken
    ? node.getOperand()
    : null;
}

// ---------------------------------------------------------------------------
// The tests that ran before a node
// ---------------------------------------------------------------------------

/**
 * Every test that has come out one way by the time `node` runs. A callback
 * runs after the tests in front of it too, so the search goes on out of
 * one, up to the declaration it is written in.
 */
export function testsBefore(node: Node): PassedTest<Node>[] {
  const passed: PassedTest<Node>[] = [];
  let child = node;
  let parent = child.getParent();
  while (
    parent !== undefined &&
    (runsInline(child) || !isFunctionRoot(child))
  ) {
    passed.push(
      ...testsInto(parent, child),
      ...testsLeftBefore(parent, child, () => true),
    );
    child = parent;
    parent = child.getParent();
  }
  return passed;
}

/** The tests `parent` makes before it runs `child`, one of its own parts. */
export function testsInto(parent: Node, child: Node): PassedTest<Node>[] {
  if (Node.isIfStatement(parent)) {
    return armTests(parent.getExpression(), child, {
      whenTrue: parent.getThenStatement(),
      whenFalse: parent.getElseStatement(),
    });
  }
  if (Node.isConditionalExpression(parent)) {
    return armTests(parent.getCondition(), child, {
      whenTrue: parent.getWhenTrue(),
      whenFalse: parent.getWhenFalse(),
    }).map(writtenInExpression);
  }
  if (Node.isWhileStatement(parent)) {
    return armTests(parent.getExpression(), child, {
      whenTrue: parent.getStatement(),
    });
  }
  if (Node.isForStatement(parent)) {
    const condition = parent.getCondition();
    return condition === undefined
      ? []
      : armTests(condition, child, { whenTrue: parent.getStatement() });
  }
  if (Node.isCaseClause(parent)) {
    return child === parent.getExpression()
      ? []
      : [{ test: parent, outcome: true }];
  }
  if (Node.isDefaultClause(parent)) {
    return otherCases(parent).map((test) => ({ test, outcome: false }));
  }
  if (!Node.isBinaryExpression(parent) || parent.getRight() !== child) {
    return [];
  }
  const operator = parent.getOperatorToken().getText();
  return operator === "&&" || operator === "||"
    ? [{ test: parent.getLeft(), outcome: operator === "&&" }].map(
        writtenInExpression,
      )
    : [];
}

const writtenInExpression = (passed: PassedTest<Node>): PassedTest<Node> => ({
  ...passed,
  inExpression: true,
});

function armTests(
  test: Node,
  child: Node,
  arms: { whenTrue: Node; whenFalse?: Node | undefined },
): PassedTest<Node>[] {
  if (child === arms.whenTrue) {
    return [{ test, outcome: true }];
  }
  return child === arms.whenFalse ? [{ test, outcome: false }] : [];
}

function otherCases(clause: Node): CaseClause[] {
  const block = clause.getParent();
  return Node.isCaseBlock(block)
    ? block.getClauses().filter(Node.isCaseClause)
    : [];
}

/** How a statement leaves the code around it: with a `throw`, or with a `return`, `continue` or `break`. */
export type Exit = "throw" | "leave";

/**
 * The tests of each earlier `if` beside `child` that leaves by one of its
 * arms, since `child` only runs when the test came out the other way.
 */
export function testsLeftBefore(
  parent: Node,
  child: Node,
  counts: (exit: Exit) => boolean,
): PassedTest<Node>[] {
  if (
    !Node.isBlock(parent) &&
    !Node.isSourceFile(parent) &&
    !Node.isCaseClause(parent) &&
    !Node.isDefaultClause(parent)
  ) {
    return [];
  }
  const statements = parent.getStatements();
  return statements
    .slice(0, Math.max(statements.indexOf(child as Statement), 0))
    .flatMap((statement) => testsPast(statement, counts));
}

/** What is known after an `if` whose arms leave. An `else if` counts when the arm before it left. */
function testsPast(
  statement: Node | undefined,
  counts: (exit: Exit) => boolean,
): PassedTest<Node>[] {
  if (!Node.isIfStatement(statement)) {
    return [];
  }
  const leaves = (arm: Node | undefined): boolean => {
    const exit = arm === undefined ? null : exitOf(arm);
    return exit !== null && counts(exit);
  };
  const test = statement.getExpression();
  const otherwise = statement.getElseStatement();
  if (leaves(statement.getThenStatement())) {
    return [{ test, outcome: false }, ...testsPast(otherwise, counts)];
  }
  return leaves(otherwise) ? [{ test, outcome: true }] : [];
}

/** A `throw`, or a `return`, `continue` or `break`, alone or among a block's own statements. */
export function exitOf(statement: Node): Exit | null {
  if (Node.isThrowStatement(statement)) {
    return "throw";
  }
  if (
    Node.isReturnStatement(statement) ||
    Node.isContinueStatement(statement) ||
    Node.isBreakStatement(statement)
  ) {
    return "leave";
  }
  return Node.isBlock(statement) ? firstExit(statement.getStatements()) : null;
}

/** How the first of these statements that ends the path ends it, or null when they all fall through. */
export function firstExit(statements: readonly Node[]): Exit | null {
  for (const statement of statements) {
    const exit = exitOf(statement);
    if (exit !== null) {
      return exit;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// The test around a read
// ---------------------------------------------------------------------------

/** The question a read is part of, and where its answer goes. */
export interface AskedAt {
  /** What takes the answer. */
  parent: Node;
  /** The whole question, as `parent` has it. */
  child: Node;
  /** Whether it asks in so many words: a comparison with missing, or a test of the type. */
  compared: boolean;
  negated: boolean;
  throughLogical: boolean;
  /** Whether the read is on the left side of an `&&`, guarding its right side. */
  guardsAnd: boolean;
}

/**
 * Climbs from a read through everything that only asks whether its value
 * is there. Null when something on the way uses the value.
 */
export function testAround(read: Node, followsNames = false): AskedAt | null {
  const seen = {
    compared: false,
    negated: false,
    throughLogical: false,
    guardsAnd: false,
  };
  let child = climbSyntax(read);
  let parent = child.getParent();
  while (parent !== undefined) {
    const isAnswer = seen.compared || seen.negated;
    // `log(!x)` passes on the answer, and `Array.isArray(x)` asks.
    const step =
      isAnswer && Node.isCallExpression(parent)
        ? "answer"
        : stepOf(parent, child, followsNames);
    if (step === "uses") {
      return null;
    }
    if (step === "answer") {
      return { parent, child, ...seen };
    }
    seen[step] = true;
    if (
      step === "throughLogical" &&
      Node.isBinaryExpression(parent) &&
      parent.getOperatorToken().getText() === "&&" &&
      parent.getLeft() === child
    ) {
      seen.guardsAnd = true;
    }
    child = climbSyntax(parent);
    parent = child.getParent();
  }
  return null;
}

type Step = "compared" | "negated" | "throughLogical" | "uses" | "answer";

/** What `parent` does with the value or the question in `child`. */
function stepOf(parent: Node, child: Node, followsNames: boolean): Step {
  if (negatedOperand(parent) !== null) {
    return "negated";
  }
  if (Node.isTypeOfExpression(parent)) {
    return "compared";
  }
  if (Node.isBinaryExpression(parent)) {
    return operatorStep(parent, child);
  }
  if (Node.isCallExpression(parent) && parent.getExpression() !== child) {
    return argumentStep(parent, child, followsNames);
  }
  return "answer";
}

function operatorStep(parent: BinaryExpression, child: Node): Step {
  const operator = parent.getOperatorToken().getText();
  if (operator === "&&" || operator === "||") {
    return "throughLogical";
  }
  const operand = peelSyntax(child);
  if (operator === "instanceof") {
    return parent.getLeft() === child ? "compared" : "uses";
  }
  if (ORDER_OPERATORS.has(operator)) {
    return isLength(operand) ? "compared" : "uses";
  }
  // `typeof x === "string"` is false for a missing value as surely as a
  // comparison with "undefined" is true for one.
  return EQUALITY_OPERATORS.has(operator) &&
    (Node.isTypeOfExpression(operand) || missingSideOf(parent) === operand)
    ? "compared"
    : "uses";
}

const ORDER_OPERATORS = new Set(["<", "<=", ">", ">="]);
const EQUALITY_OPERATORS = new Set(["===", "==", "!==", "!="]);

/** `items?.length > 0` asks whether there are items. */
function isLength(node: Node): boolean {
  return Node.isPropertyAccessExpression(node) && node.getName() === "length";
}

/**
 * The operand an equality compares with missing: `x !== undefined` and
 * `x != null`, either way round. A strict comparison with `null` says
 * nothing about `undefined`, so it has none.
 */
function missingSideOf(comparison: BinaryExpression): Node | null {
  const loose = comparison.getOperatorToken().getText().length === 2;
  const left = peelSyntax(comparison.getLeft());
  const right = peelSyntax(comparison.getRight());
  const isMissing = (other: Node): boolean =>
    writesUndefined(other) || (loose && Node.isNullLiteral(other));
  if (isMissing(right)) {
    return left;
  }
  return isMissing(left) ? right : null;
}

function argumentStep(
  call: CallExpression,
  argument: Node,
  followsNames: boolean,
): Step {
  const written = call.getExpression().getText();
  if (written === "Boolean") {
    return "negated";
  }
  if (TYPE_TESTS.has(written)) {
    return "compared";
  }
  const tested: Tested = {
    is: (expression) => expression === peelSyntax(argument),
    isKeyOf: () => false,
    leavesOut: "valueTests",
    followsNames,
  };
  const asks = [true, false].some((outcome) =>
    isShownBy(call, outcome, tested),
  );
  return asks ? "compared" : "uses";
}

/** The test an `if`, a loop or a ternary branches on. */
export function conditionOf(node: Node): Node | undefined {
  if (
    Node.isIfStatement(node) ||
    Node.isWhileStatement(node) ||
    Node.isDoStatement(node)
  ) {
    return node.getExpression();
  }
  if (Node.isConditionalExpression(node) || Node.isForStatement(node)) {
    return node.getCondition();
  }
  return undefined;
}
