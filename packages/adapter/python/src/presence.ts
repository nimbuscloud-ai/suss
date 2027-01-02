/**
 * What a test says about whether a value is there.
 *
 * `if x`, `x is not None`, `"k" in d`, `isinstance(x, dict)` and a `case`
 * all answer the same question, so everything that asks it asks here:
 * environment reads, `except` clauses and the fields a client reads off a
 * response. The TypeScript and Ruby adapters have the same reader for
 * their own syntax.
 *
 * `isShownBy` says what is known once a test has come out one way,
 * `testsBefore` lists the tests that have come out one way by the time a
 * node runs, and `testAround` says whether a read is only asked about.
 */

import { askedAround, eitherWayRound, isShownByFixed } from "@suss/extractor";

import {
  children,
  field,
  fields,
  isFunction,
  numberLiteralValue,
  stringLiteralValue,
} from "./ast.js";
import { onlyValueSetTo } from "./facts/values.js";
import {
  caseArmOf,
  matchesAnything,
  type PatternTest,
} from "./paths/caseArms.js";

import type {
  AskedAt,
  ComparisonReading,
  FixedComparison,
  FixedValue,
  PassedTest,
  RuledOut,
  TestStep,
} from "@suss/extractor";
import type { PyNode } from "./parser.js";

/** The value a test is asked about. */
export interface Tested {
  is(expression: PyNode): boolean;
  /** Whether the value is what `container` has under `key`. */
  isKeyOf(key: PyNode, container: PyNode): boolean;
  /** What the test has to rule out. Left out for a value that is missing. */
  readonly what?: RuledOut;
  /**
   * Which tests don't count. `valueTests` leaves out `x == "a"`, and
   * `typeTests` leaves out `isinstance(x, str)` as well, which can be
   * false for a value that is there.
   */
  readonly leavesOut?: "typeTests" | "valueTests";
  /** Whether to go on into what a name in the test was set to. */
  readonly followsNames?: boolean;
  /** The test whose outcome a name has, for a name the caller followed itself. */
  outcomeIn?(name: PyNode): PyNode | null;
}

/** How many names one test is followed through. */
const MAX_FOLLOWED = 3;

/** Whether the value is there once `test` has come out as `outcome`. */
export function isShownBy(
  test: PyNode,
  outcome: boolean,
  tested: Tested,
  followed = 0,
): boolean {
  const expression = peelParens(test);
  if (tested.is(expression)) {
    return outcome;
  }
  if (isShownByFixed(expression, outcome, tested, comparisonsOf(tested))) {
    return true;
  }
  const shown = SHOWN_BY[expression.type];
  return shown?.({ expression, outcome, tested, followed }) ?? false;
}

/** How Python compares the value with fixed ones. */
const comparisonsOf = (tested: Tested): ComparisonReading<PyNode> => ({
  comparisonsAt,
  fixedValue,
  whenMissing: (node) => (tested.is(peelParens(node)) ? null : undefined),
});

const LIST_TYPES = new Set(["list", "tuple", "set"]);

/** `x == "a"`, `x != "a"`, `x in ("a", "b")`, `x not in ["a"]` and a `case "a"`. */
function comparisonsAt(node: PyNode): FixedComparison<PyNode>[] {
  const arm = caseArmOf(node);
  if (arm !== null) {
    return arm.guard === null
      ? [comparedByCase(arm.tests)].filter((one) => one !== null)
      : [];
  }
  const parts =
    node.type === "comparison_operator" ? comparisonParts(node) : null;
  if (parts === null) {
    return [];
  }
  const { left, operator, right } = parts;
  if (LIST_TYPES.has(right.type) && operator.endsWith("in")) {
    const whenEqual = operator === "in";
    return [{ value: left, fixed: children(right), whenEqual }];
  }
  const whenEqual = EQUAL_OPERATORS[operator];
  return whenEqual === undefined ? [] : eitherWayRound(left, right, whenEqual);
}

/** Null for a case with a pattern that isn't a value, such as a class. */
function comparedByCase(
  tests: readonly PatternTest[],
): FixedComparison<PyNode> | null {
  const values = tests.filter((test) => test.kind !== "matches");
  const [first] = values;
  return first === undefined || values.length < tests.length
    ? null
    : {
        value: first.subject,
        fixed: values.map(({ pattern }) => pattern),
        whenEqual: true,
      };
}

const KEYWORD_VALUES: Readonly<Record<string, FixedValue>> = {
  none: null,
  true: true,
  false: false,
};

function fixedValue(node: PyNode): FixedValue | undefined {
  const written = peelParens(node);
  if (written.type === "integer" || written.type === "float") {
    return numberLiteralValue(written) ?? undefined;
  }
  return written.type in KEYWORD_VALUES
    ? KEYWORD_VALUES[written.type]
    : (stringLiteralValue(written) ?? undefined);
}

/** Whether a test asks nothing except whether the value is there: every operand of an `and` or an `or` has to. */
export function asksOnlyPresence(test: PyNode, tested: Tested): boolean {
  const expression = peelParens(test);
  const operands = OPERANDS[expression.type]?.map((name) =>
    field(expression, name),
  );
  if (operands !== undefined) {
    return operands.every(
      (operand) => operand !== null && asksOnlyPresence(operand, tested),
    );
  }
  return (
    (caseArmOf(expression)?.guard ?? null) === null &&
    [true, false].some((outcome) =>
      isShownBy(expression, outcome, { ...tested, leavesOut: "valueTests" }),
    )
  );
}

const OPERANDS: Readonly<Record<string, readonly string[]>> = {
  not_operator: ["argument"],
  boolean_operator: ["left", "right"],
};

interface Asked {
  expression: PyNode;
  outcome: boolean;
  tested: Tested;
  followed: number;
}

const SHOWN_BY: Readonly<Record<string, (asked: Asked) => boolean>> = {
  not_operator: ({ expression, outcome, tested, followed }) => {
    const operand = field(expression, "argument");
    return operand !== null && isShownBy(operand, !outcome, tested, followed);
  },
  named_expression: ({ expression, outcome, tested, followed }) => {
    const value = field(expression, "value");
    return value !== null && isShownBy(value, outcome, tested, followed);
  },
  boolean_operator: isShownByLogical,
  comparison_operator: isShownByComparison,
  call: isShownByCall,
  case_clause: isShownByCase,
  identifier: ({ expression, outcome, tested, followed }) => {
    const value =
      tested.followsNames === true && followed < MAX_FOLLOWED
        ? (tested.outcomeIn?.(expression) ?? onlyValueSetTo(expression))
        : null;
    return value !== null && isShownBy(value, outcome, tested, followed + 1);
  },
};

/** `a and b` is true only when both are, and `a or b` is false only when both are. */
function isShownByLogical({
  expression,
  outcome,
  tested,
  followed,
}: Asked): boolean {
  const operands = [field(expression, "left"), field(expression, "right")];
  const shown = (operand: PyNode | null): boolean =>
    operand !== null && isShownBy(operand, outcome, tested, followed);
  return (field(expression, "operator")?.text === "and") === outcome
    ? operands.some(shown)
    : operands.every(shown);
}

/** `x is not None`, `x != None`, `x == "a"`, `"k" in d`, and their opposites. */
function isShownByComparison({ expression, outcome, tested }: Asked): boolean {
  const parts = comparisonParts(expression);
  if (parts === null) {
    return false;
  }
  if (parts.operator === "in" || parts.operator === "not in") {
    return (
      outcome === (parts.operator === "in") &&
      asksFor(tested, "missing") &&
      tested.isKeyOf(parts.left, parts.right)
    );
  }
  const compared = comparedWithNone(expression);
  if (compared !== null) {
    return tested.is(compared.tested) && outcome === compared.saysDifferent;
  }
  const other = tested.is(parts.left) ? parts.right : parts.left;
  return (
    countsValues(tested) &&
    outcome === EQUAL_OPERATORS[parts.operator] &&
    isLiteral(other) &&
    (tested.is(parts.left) || tested.is(parts.right))
  );
}

/** Whether the two sides are equal when the comparison is true. */
const EQUAL_OPERATORS: Readonly<Record<string, boolean>> = {
  "==": true,
  "!=": false,
};

/** `isinstance(x, dict)` and `bool(x)`. */
function isShownByCall({
  expression,
  outcome,
  tested,
  followed,
}: Asked): boolean {
  const callee = field(expression, "function");
  const [first] = children(field(expression, "arguments"));
  if (callee?.type !== "identifier" || first === undefined) {
    return false;
  }
  if (callee.text === "bool") {
    return isShownBy(first, outcome, tested, followed);
  }
  return (
    callee.text === "isinstance" &&
    outcome &&
    countsTypes(tested) &&
    tested.is(peelParens(first))
  );
}

/** A `case` runs when the subject matches one of its patterns, and a value that matches one that isn't `None` is there. */
function isShownByCase({ expression, outcome, tested }: Asked): boolean {
  const arm = caseArmOf(expression);
  const subject = subjectOf(expression);
  if (arm === null || subject === null || !tested.is(peelParens(subject))) {
    return false;
  }
  if (!outcome) {
    return (
      arm.guard === null && arm.tests.some(({ kind }) => kind === "isNone")
    );
  }
  return (
    arm.tests.length > 0 &&
    arm.tests.every(
      ({ kind }) =>
        (kind === "equals" && countsValues(tested)) ||
        (kind === "matches" && countsTypes(tested)),
    )
  );
}

/** The value a `case` is matched against, or null when its `match` has several. */
function subjectOf(clause: PyNode): PyNode | null {
  const match = clause.parent?.parent ?? null;
  const [subject, ...others] =
    match?.type === "match_statement" ? fields(match, "subject") : [];
  return others.length > 0 ? null : (subject ?? null);
}

function asksFor(tested: Tested, what: RuledOut): boolean {
  return (tested.what ?? "missing") === what;
}

const countsTypes = ({ leavesOut }: Tested): boolean =>
  leavesOut !== "typeTests";
const countsValues = ({ leavesOut }: Tested): boolean =>
  leavesOut === undefined;

const LITERAL_TYPES = new Set([
  "string",
  "concatenated_string",
  "integer",
  "float",
  "true",
  "false",
]);

const isLiteral = (node: PyNode): boolean => LITERAL_TYPES.has(node.type);

/** The two sides of a comparison with one operator, with parentheses peeled. */
function comparisonParts(
  comparison: PyNode,
): { left: PyNode; operator: string; right: PyNode } | null {
  const operators = fields(comparison, "operators");
  const operands = children(comparison).filter(
    (child) => !operators.some((one) => one.id === child.id),
  );
  const [left, right] = operands;
  const operator = operators[0]?.type;
  if (
    operators.length !== 1 ||
    operator === undefined ||
    left === undefined ||
    right === undefined
  ) {
    return null;
  }
  return { left: peelParens(left), operator, right: peelParens(right) };
}

/**
 * The operand a comparison sets against `None` with `is`, `is not`, `==`
 * or `!=`, and whether the comparison is true when the two differ.
 */
export function comparedWithNone(
  comparison: PyNode,
): { tested: PyNode; saysDifferent: boolean } | null {
  const parts = comparisonParts(comparison);
  if (parts === null || !NONE_OPERATORS.has(parts.operator)) {
    return null;
  }
  const saysDifferent = parts.operator === "is not" || parts.operator === "!=";
  if (parts.right.type === "none") {
    return { tested: parts.left, saysDifferent };
  }
  return parts.left.type === "none"
    ? { tested: parts.right, saysDifferent }
    : null;
}

const NONE_OPERATORS = new Set(["is", "is not", "==", "!="]);

export function peelParens(node: PyNode): PyNode {
  const inner =
    node.type === "parenthesized_expression" ? node.namedChild(0) : null;
  return inner === null || inner === undefined ? node : peelParens(inner);
}

export function climbParens(node: PyNode): PyNode {
  let current = node;
  while (current.parent?.type === "parenthesized_expression") {
    current = current.parent;
  }
  return current;
}

/** Every test that has come out one way by the time `node` runs, out to the function it is written in. */
export function testsBefore(node: PyNode): PassedTest<PyNode>[] {
  const passed: PassedTest<PyNode>[] = [];
  let child = node;
  let parent = node.parent;
  while (parent !== null && !isFunction(child)) {
    passed.push(
      ...testsInto(parent, child),
      ...testsLeftBefore(parent, child, () => true),
    );
    child = parent;
    parent = parent.parent;
  }
  return passed;
}

/** The tests `parent` makes before it runs `child`, one of its own parts. */
export function testsInto(parent: PyNode, child: PyNode): PassedTest<PyNode>[] {
  return INTO[parent.type]?.(parent, child) ?? [];
}

type IntoPart = (parent: PyNode, child: PyNode) => PassedTest<PyNode>[];

const INTO: Readonly<Record<string, IntoPart>> = {
  conditional_expression: (parent, child) => {
    const [whenTrue, test, whenFalse] = children(parent);
    if (test === undefined || child.id === test.id) {
      return [];
    }
    return [whenTrue, whenFalse].flatMap((arm, at) =>
      arm?.id === child.id
        ? [{ test, outcome: at === 0, inExpression: true as const }]
        : [],
    );
  },
  boolean_operator: (parent, child) => {
    const left = field(parent, "left");
    return left === null || field(parent, "right")?.id !== child.id
      ? []
      : [
          {
            test: left,
            outcome: field(parent, "operator")?.text === "and",
            inExpression: true as const,
          },
        ];
  },
  if_statement: (parent, child) =>
    field(parent, "consequence")?.id === child.id
      ? conditionAs(parent, true)
      : testsBeforeClause(parent, child),
  elif_clause: (parent, child) =>
    field(parent, "consequence")?.id === child.id
      ? conditionAs(parent, true)
      : [],
  while_statement: (parent, child) =>
    field(parent, "body")?.id === child.id ? conditionAs(parent, true) : [],
  case_clause: (parent, child) =>
    field(parent, "consequence")?.id === child.id
      ? [
          { test: parent, outcome: true },
          ...casesBefore(parent).map((test) => ({ test, outcome: false })),
        ]
      : [],
};

function conditionAs(clause: PyNode, outcome: boolean): PassedTest<PyNode>[] {
  const test = field(clause, "condition");
  return test === null ? [] : [{ test, outcome }];
}

/** An `elif` or `else` runs once the `if` test and every `elif` before it came out false. */
function testsBeforeClause(
  statement: PyNode,
  clause: PyNode,
): PassedTest<PyNode>[] {
  const alternatives = fields(statement, "alternative");
  const at = alternatives.findIndex(({ id }) => id === clause.id);
  return at === -1
    ? []
    : [statement, ...alternatives.slice(0, at)].flatMap((one) =>
        conditionAs(one, false),
      );
}

function casesBefore(clause: PyNode): PyNode[] {
  const cases = children(clause.parent).filter(
    ({ type }) => type === "case_clause",
  );
  return cases.slice(
    0,
    cases.findIndex(({ id }) => id === clause.id),
  );
}

/** How a statement leaves the code around it: with a `raise`, or with a `return`, `continue` or `break`. */
export type Exit = "raise" | "leave";

/**
 * The tests of each earlier statement beside `child` that leaves when its
 * test comes out the other way: an `if` with an arm that does, and an
 * `assert`.
 */
export function testsLeftBefore(
  parent: PyNode,
  child: PyNode,
  counts: (exit: Exit) => boolean,
): PassedTest<PyNode>[] {
  if (parent.type !== "block" && parent.type !== "module") {
    return [];
  }
  const statements = children(parent);
  const at = statements.findIndex(({ id }) => id === child.id);
  return statements.slice(0, Math.max(at, 0)).flatMap((statement) => {
    const asserted =
      statement.type === "assert_statement" ? statement.namedChild(0) : null;
    return asserted !== null && counts("raise")
      ? [{ test: asserted, outcome: true }]
      : testsPast(statement, counts);
  });
}

/** What is known after an `if` whose arms leave. An `elif` counts when every arm before it left. */
function testsPast(
  statement: PyNode,
  counts: (exit: Exit) => boolean,
): PassedTest<PyNode>[] {
  if (statement.type !== "if_statement") {
    return [];
  }
  const leaves = (body: PyNode | null): boolean => {
    const exit = body === null ? null : exitOf(body);
    return exit !== null && counts(exit);
  };
  const alternatives = fields(statement, "alternative");
  const past: PassedTest<PyNode>[] = [];
  for (const clause of [statement, ...alternatives]) {
    if (!leaves(field(clause, "consequence"))) {
      break;
    }
    past.push(...conditionAs(clause, false));
  }
  const [only] = alternatives;
  return past.length === 0 &&
    alternatives.length === 1 &&
    only?.type === "else_clause" &&
    leaves(field(only, "body"))
    ? conditionAs(statement, true)
    : past;
}

export const LEAVING_TYPES = new Set([
  "return_statement",
  "continue_statement",
  "break_statement",
]);

/** A `raise`, or a `return`, `continue` or `break`, alone or among a block's own statements. */
export function exitOf(statement: PyNode): Exit | null {
  if (statement.type === "raise_statement") {
    return "raise";
  }
  if (LEAVING_TYPES.has(statement.type)) {
    return "leave";
  }
  return statement.type === "block" ? firstExit(children(statement)) : null;
}

/** How the first of these statements that ends the path ends it, or null when they all fall through. */
export function firstExit(statements: readonly PyNode[]): Exit | null {
  for (const statement of statements) {
    const exit = exitOf(statement);
    if (exit !== null) {
      return exit;
    }
  }
  return null;
}

interface Asking {
  /** Goes on through `if (x := value)`, for a caller that reads each use of the name as well. */
  readonly namesCount?: boolean;
  /** The value, for a caller that counts a comparison with a fixed value as a test too. */
  readonly compares?: Tested;
}

/**
 * Climbs from a read through everything that only asks whether its value
 * is there. Null when something on the way uses the value.
 */
export function testAround(
  read: PyNode,
  { namesCount = false, compares }: Asking = {},
): AskedAt<PyNode> | null {
  return askedAround(
    read,
    {
      parentOf: (node) => node.parent,
      climbed: (node) =>
        climbParens(
          node.type === "argument_list" ? (node.parent ?? node) : node,
        ),
      // `log(x is None)` passes on the answer, and `isinstance(x, str)` asks.
      stepOf: (parent, child, isAnswer) =>
        (isAnswer && parent.type === "argument_list") ||
        (!namesCount && parent.type === "named_expression")
          ? "answer"
          : (STEPS[parent.type]?.(parent, child) ?? "answer"),
      isLeftOfAnd: (parent, child) =>
        parent.type === "boolean_operator" &&
        field(parent, "operator")?.text === "and" &&
        field(parent, "left")?.id === child.id,
      armsOf: (node) =>
        node.type === "match_statement"
          ? children(field(node, "body")).filter((clause) => {
              const arm = caseArmOf(clause);
              return arm !== null && !matchesAnything(arm);
            })
          : null,
    },
    compares && comparisonsOf(compares),
  );
}

/** What `parent` does with the value or the question in `child`. Anything not here takes it as it is. */
const STEPS: Readonly<
  Record<string, (parent: PyNode, child: PyNode) => TestStep>
> = {
  not_operator: () => "negated",
  boolean_operator: () => "throughLogical",
  // The value goes on to whatever the walrus is written in.
  named_expression: () => "throughLogical",
  comparison_operator: (parent, child) =>
    comparedWithNone(parent)?.tested.id === peelParens(child).id
      ? "compared"
      : "uses",
  argument_list: (parent, child) => {
    const callee = field(parent.parent ?? parent, "function")?.text;
    if (callee === "bool") {
      return "negated";
    }
    return callee === "isinstance" && children(parent)[0]?.id === child.id
      ? "compared"
      : "uses";
  },
  match_statement: (parent) => (asksForType(parent) ? "compared" : "uses"),
};

/** Whether a `match` tells its subject apart by type or `None`, and never by a value it writes out. */
function asksForType(match: PyNode): boolean {
  return children(field(match, "body"))
    .flatMap((clause) => caseArmOf(clause)?.tests ?? [])
    .every(({ kind }) => kind !== "equals");
}

/** The test an `if`, an `elif`, a loop or a conditional expression branches on. */
export function conditionOf(node: PyNode): PyNode | null {
  if (node.type === "conditional_expression") {
    return node.namedChild(1) ?? null;
  }
  return CONDITIONED_TYPES.has(node.type) ? field(node, "condition") : null;
}

const CONDITIONED_TYPES = new Set([
  "if_statement",
  "elif_clause",
  "while_statement",
]);
