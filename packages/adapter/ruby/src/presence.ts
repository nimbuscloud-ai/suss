/**
 * What a test says about whether a value is there.
 *
 * `if x`, `x.nil?`, `h.key?("k")`, `x.is_a?(Hash)` and a `when` all
 * answer the same question, so everything that asks it asks here:
 * environment reads, `rescue` clauses and the fields a client reads off a
 * response. The TypeScript and Python adapters have the same reader for
 * their own syntax.
 *
 * `isShownBy` says what is known once a test has come out one way,
 * `testsBefore` lists the tests that have come out one way by the time a
 * node runs, and `testAround` says whether a read is only asked about.
 */

import { askedAround, eitherWayRound, isShownByFixed } from "@suss/extractor";

import {
  children,
  enclosingDefinition,
  field,
  isRaiseCall,
  readCallArgs,
  stringLiteralValue,
} from "./ast.js";
import { soleValueOf } from "./facts/locals.js";
import { caseArmOf, matchesAnything } from "./paths/caseArms.js";

import type { Database } from "@suss/datalog";
import type {
  AskedAt,
  ComparisonReading,
  FixedComparison,
  FixedValue,
  PassedTest,
  RuledOut,
  TestStep,
} from "@suss/extractor";
import type { RbNode } from "./parser.js";

/** Methods a library adds to every object, nil included, and what each returns for a receiver that is present. */
export type PresenceMethods = ReadonlyMap<string, boolean>;

const PRESENCE_METHOD = "rbPresenceMethod";

/** Records the presence methods the run's packs declare, for the readers that ask about a test. */
export function emitPresenceMethodFacts(
  db: Database,
  declared: readonly Record<string, boolean>[],
): void {
  for (const methods of declared) {
    for (const [method, whenPresent] of Object.entries(methods)) {
      db.add(PRESENCE_METHOD, [method, whenPresent ? "present" : "missing"]);
    }
  }
}

export const NO_PRESENCE_METHODS: PresenceMethods = new Map();

export function presenceMethodsIn(db: Database | undefined): PresenceMethods {
  const rows = db?.facts(PRESENCE_METHOD) ?? [];
  if (rows.length === 0) {
    return NO_PRESENCE_METHODS;
  }

  return new Map(rows.map((row) => [String(row[0]), row[1] === "present"]));
}

/** The value a test is asked about. */
export interface Tested {
  is(expression: RbNode): boolean;
  /** Whether the value is what `container` has under `key`. */
  isKeyOf(key: RbNode, container: RbNode): boolean;
  readonly methods: PresenceMethods;
  /** What the test has to rule out. Left out for a value that is missing. */
  readonly what?: RuledOut;
  /**
   * Which tests don't count. `valueTests` leaves out `x == "a"`, and
   * `typeTests` leaves out `x.is_a?(Hash)` as well, which can be false
   * for a value that is there.
   */
  readonly leavesOut?: "typeTests" | "valueTests";
  /** Whether to go on into what a local in the test was set to. */
  readonly followsNames?: boolean;
  /** The test whose outcome a name has, for a name the caller followed itself. */
  outcomeIn?(name: RbNode): RbNode | null;
}

/** How many locals one test is followed through. */
const MAX_FOLLOWED = 3;

/**
 * Whether the value is there once `test` has come out as `outcome`. Only
 * `nil` and `false` are falsy in Ruby, so a truthy test rules out a
 * missing value and nothing else.
 */
export function isShownBy(
  test: RbNode,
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
  const kept =
    followed < MAX_FOLLOWED ? (tested.outcomeIn?.(expression) ?? null) : null;
  if (kept !== null) {
    return isShownBy(kept, outcome, tested, followed + 1);
  }
  const shown = SHOWN_BY[expression.type];
  return shown?.({ expression, outcome, tested, followed }) ?? false;
}

/** How Ruby compares the value with fixed ones. */
const comparisonsOf = (tested: Tested): ComparisonReading<RbNode> => ({
  comparisonsAt,
  fixedValue,
  whenMissing: (node) => whenMissing(node, tested),
});

/** Methods of a string that give an empty one back for an empty one. */
const TEXT_METHODS = new Set([
  "to_s",
  "strip",
  "downcase",
  "upcase",
  "capitalize",
  "chomp",
]);

/** What an expression is when the value is missing: `x&.strip` is nil, `x.to_s.strip` is "", and `x.strip` raises. */
function whenMissing(node: RbNode, tested: Tested): "" | null | undefined {
  const value = peelParens(node);
  if (tested.is(value)) {
    return null;
  }
  const receiver = value.type === "call" ? field(value, "receiver") : null;
  const missing = receiver === null ? undefined : whenMissing(receiver, tested);
  if (missing === null && field(value, "operator")?.text === "&.") {
    return null;
  }
  const method = field(value, "method")?.text ?? "";
  const givesText =
    (missing === null && method === "to_s") ||
    (missing === "" && TEXT_METHODS.has(method));
  return givesText ? "" : undefined;
}

const LIST_TYPES = new Set(["array", "string_array", "symbol_array"]);

/** `x == "a"`, `x != "a"`, `["a", "b"].include?(x)` and a `when "a"`. */
function comparisonsAt(node: RbNode): FixedComparison<RbNode>[] {
  const arm = caseArmOf(node);
  if (arm !== null) {
    const values = arm.tests.filter((test) => test.kind === "equals");
    const [first] = values;
    const isDecided = arm.guard === null && values.length === arm.tests.length;
    const fixed = values.map(({ pattern }) => pattern);
    return isDecided && first !== undefined
      ? [{ value: first.subject, fixed, whenEqual: true }]
      : [];
  }
  const left = field(node, "left");
  const right = field(node, "right");
  const whenEqual = EQUAL_OPERATORS[field(node, "operator")?.text ?? ""];
  if (left !== null && right !== null && whenEqual !== undefined) {
    return eitherWayRound(left, right, whenEqual);
  }
  const receiver = node.type === "call" ? field(node, "receiver") : null;
  const [value] = readCallArgs(field(node, "arguments")).positional;
  const method = field(node, "method")?.text;
  return receiver !== null &&
    value !== undefined &&
    LIST_TYPES.has(receiver.type) &&
    (method === "include?" || method === "member?")
    ? [{ value, fixed: children(receiver), whenEqual: true }]
    : [];
}

const KEYWORD_VALUES: Readonly<Record<string, FixedValue>> = {
  nil: null,
  true: true,
  false: false,
};

const WORD_TYPES = new Set(["bare_string", "bare_symbol", "simple_symbol"]);

function fixedValue(node: RbNode): FixedValue | undefined {
  const written = peelParens(node);
  if (written.type === "integer" || written.type === "float") {
    return Number(written.text.replaceAll("_", ""));
  }
  if (WORD_TYPES.has(written.type)) {
    return written.text;
  }
  return written.type in KEYWORD_VALUES
    ? KEYWORD_VALUES[written.type]
    : (stringLiteralValue(written) ?? undefined);
}

/** Whether a test asks nothing except whether the value is there: both operands of an `&&` or an `||` have to. */
export function asksOnlyPresence(test: RbNode, tested: Tested): boolean {
  const expression = peelParens(test);
  if (isNegation(expression)) {
    const operand = field(expression, "operand");
    return operand !== null && asksOnlyPresence(operand, tested);
  }
  if (isLogical(expression)) {
    return [field(expression, "left"), field(expression, "right")].every(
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

interface Asked {
  expression: RbNode;
  outcome: boolean;
  tested: Tested;
  followed: number;
}

const SHOWN_BY: Readonly<Record<string, (asked: Asked) => boolean>> = {
  unary: ({ expression, outcome, tested, followed }) => {
    const operand = isNegation(expression)
      ? field(expression, "operand")
      : null;
    return operand !== null && isShownBy(operand, !outcome, tested, followed);
  },
  assignment: ({ expression, outcome, tested, followed }) => {
    const value = field(expression, "right");
    return value !== null && isShownBy(value, outcome, tested, followed);
  },
  binary: (asked) =>
    isLogical(asked.expression)
      ? isShownByLogical(asked)
      : isShownByComparison(asked),
  call: isShownByCall,
  when: isShownByArm,
  in_clause: isShownByArm,
  identifier: ({ expression, outcome, tested, followed }) => {
    const value =
      tested.followsNames === true && followed < MAX_FOLLOWED
        ? soleValueOf(expression)
        : null;
    return value !== null && isShownBy(value, outcome, tested, followed + 1);
  },
};

/** `a && b` is true only when both are, and `a || b` is false only when both are. */
function isShownByLogical({
  expression,
  outcome,
  tested,
  followed,
}: Asked): boolean {
  const operands = [field(expression, "left"), field(expression, "right")];
  const shown = (operand: RbNode | null): boolean =>
    operand !== null && isShownBy(operand, outcome, tested, followed);
  return isAnd(expression) === outcome
    ? operands.some(shown)
    : operands.every(shown);
}

/** `x != nil`, `x == "a"`, `Hash === x`, and their opposites. */
function isShownByComparison({ expression, outcome, tested }: Asked): boolean {
  const compared = comparedWithNil(expression);
  if (compared !== null) {
    return tested.is(compared.tested) && outcome === compared.saysDifferent;
  }
  const operator = field(expression, "operator")?.text ?? "";
  const left = field(expression, "left");
  const right = field(expression, "right");
  if (left === null || right === null) {
    return false;
  }
  const [one, other] = [peelParens(left), peelParens(right)];
  if (operator === "===") {
    return outcome && countsTypes(tested) && isClass(one) && tested.is(other);
  }
  return (
    countsValues(tested) &&
    outcome === EQUAL_OPERATORS[operator] &&
    ((tested.is(one) && isLiteral(other)) ||
      (tested.is(other) && isLiteral(one)))
  );
}

/** Whether the two sides are equal when the comparison is true. */
const EQUAL_OPERATORS: Readonly<Record<string, boolean>> = {
  "==": true,
  "!=": false,
};

/** Hash methods that test for a key. `ENV` has them too. */
const MEMBERSHIP_METHODS = new Set(["key?", "has_key?", "include?", "member?"]);

/** Methods that are true for a receiver of the class they are passed. */
const TYPE_METHODS = new Set(["is_a?", "kind_of?", "instance_of?"]);

/** `x.nil?` being false, `x.is_a?(Hash)`, a pack's `x.present?`, or `h.key?("k")` being true. */
function isShownByCall({ expression, outcome, tested }: Asked): boolean {
  const receiver = field(expression, "receiver");
  const method = field(expression, "method")?.text ?? "";
  if (receiver === null) {
    return false;
  }
  const on = peelParens(receiver);
  if (method === "nil?") {
    return !outcome && tested.is(on);
  }
  const whenPresent = tested.methods.get(method);
  if (whenPresent !== undefined) {
    return (
      outcome === whenPresent &&
      field(expression, "arguments") === null &&
      tested.is(on)
    );
  }
  const [first] = readCallArgs(field(expression, "arguments")).positional;
  if (!outcome || first === undefined) {
    return false;
  }
  if (TYPE_METHODS.has(method)) {
    return countsTypes(tested) && isClass(first) && tested.is(on);
  }
  return (
    MEMBERSHIP_METHODS.has(method) &&
    asksFor(tested, "missing") &&
    tested.isKeyOf(first, on)
  );
}

/** An arm runs when the subject matches one of its patterns, and a value that matches one that isn't `nil` is there. */
function isShownByArm({ expression, outcome, tested }: Asked): boolean {
  const arm = caseArmOf(expression);
  if (arm === null || arm.tests.length === 0) {
    return false;
  }
  const isNil = (pattern: RbNode): boolean => pattern.type === "nil";
  if (!outcome) {
    return (
      arm.guard === null &&
      arm.tests.some(
        (test) =>
          test.kind === "equals" &&
          isNil(test.pattern) &&
          tested.is(peelParens(test.subject)),
      )
    );
  }
  return arm.tests.every((test) => {
    if (test.kind === "condition" || !tested.is(peelParens(test.subject))) {
      return false;
    }
    return test.kind === "equals"
      ? countsValues(tested) && !isNil(test.pattern)
      : countsTypes(tested) && isClass(test.pattern);
  });
}

/** `Hash`, `Api::Error` or a pattern such as `Hash => error`. `NilClass` and `Object` are classes of nil too. */
function isClass(node: RbNode): boolean {
  const named = node.type === "as_pattern" ? field(node, "value") : node;
  return (
    named !== null &&
    (named.type === "constant" || named.type === "scope_resolution") &&
    !CLASSES_OF_NIL.has(named.text)
  );
}

const CLASSES_OF_NIL = new Set([
  "NilClass",
  "Object",
  "BasicObject",
  "Kernel",
  "Comparable",
]);

function asksFor(tested: Tested, what: RuledOut): boolean {
  return (tested.what ?? "missing") === what;
}

const countsTypes = ({ leavesOut }: Tested): boolean =>
  leavesOut !== "typeTests";
const countsValues = ({ leavesOut }: Tested): boolean =>
  leavesOut === undefined;

const LITERAL_TYPES = new Set([
  "string",
  "simple_symbol",
  "integer",
  "float",
  "true",
  "false",
]);

const isLiteral = (node: RbNode): boolean => LITERAL_TYPES.has(node.type);

/**
 * The operand an `==` or `!=` comparison tests against `nil`, and whether
 * the comparison is true when the two differ.
 */
export function comparedWithNil(
  comparison: RbNode,
): { tested: RbNode; saysDifferent: boolean } | null {
  const operator = field(comparison, "operator")?.text;
  const left = field(comparison, "left");
  const right = field(comparison, "right");
  if (
    (operator !== "==" && operator !== "!=") ||
    left === null ||
    right === null
  ) {
    return null;
  }
  const saysDifferent = operator === "!=";
  if (peelParens(right).type === "nil") {
    return { tested: peelParens(left), saysDifferent };
  }
  return peelParens(left).type === "nil"
    ? { tested: peelParens(right), saysDifferent }
    : null;
}

const AND_OPERATORS = new Set(["&&", "and"]);
const OR_OPERATORS = new Set(["||", "or"]);

const operatorOf = (node: RbNode): string =>
  node.type === "binary" ? (field(node, "operator")?.text ?? "") : "";

export const isAnd = (node: RbNode): boolean =>
  AND_OPERATORS.has(operatorOf(node));

export const isLogical = (node: RbNode): boolean =>
  isAnd(node) || OR_OPERATORS.has(operatorOf(node));

export function isNegation(node: RbNode): boolean {
  const operator = field(node, "operator")?.text;
  return node.type === "unary" && (operator === "!" || operator === "not");
}

/** The expression inside parentheses that contain only that expression, or the node itself. */
export function peelParens(node: RbNode): RbNode {
  const inner =
    node.type === "parenthesized_statements" && node.namedChildCount === 1
      ? node.namedChild(0)
      : null;
  return inner === null || inner === undefined ? node : peelParens(inner);
}

export function climbParens(node: RbNode): RbNode {
  let current = node;
  while (
    current.parent?.type === "parenthesized_statements" &&
    current.parent.namedChildCount === 1
  ) {
    current = current.parent;
  }
  return current;
}

/**
 * Which branch of each conditional form runs for each outcome of its
 * condition. A `while` body runs while the condition is true, and an
 * `until` body while it is false.
 */
export const BRANCHES: Readonly<
  Record<string, { whenTrue?: string; whenFalse?: string }>
> = {
  if: { whenTrue: "consequence", whenFalse: "alternative" },
  elsif: { whenTrue: "consequence", whenFalse: "alternative" },
  conditional: { whenTrue: "consequence", whenFalse: "alternative" },
  unless: { whenTrue: "alternative", whenFalse: "consequence" },
  if_modifier: { whenTrue: "body" },
  unless_modifier: { whenFalse: "body" },
  while: { whenTrue: "body" },
  while_modifier: { whenTrue: "body" },
  until: { whenFalse: "body" },
  until_modifier: { whenFalse: "body" },
};

/** The forms a method can return early through: `return x unless ok`, or an `if` whose body returns. */
const EARLY_EXIT_TYPES = new Set([
  "if",
  "unless",
  "if_modifier",
  "unless_modifier",
]);

export const LEAVING_TYPES = new Set(["return", "next", "break"]);

/** Nodes whose statements run one after another. */
export const STATEMENT_LIST_TYPES = new Set([
  "program",
  "body_statement",
  "then",
  "else",
  "do",
  "begin",
  "block_body",
]);

/**
 * What the condition of `parent` has to come to for `child` to run, or
 * null when `parent` has no condition or `child` runs either way.
 */
export function outcomeThatRuns(parent: RbNode, child: RbNode): boolean | null {
  const branches = BRANCHES[parent.type];
  if (branches === undefined) {
    return null;
  }
  const runs = (part: string | undefined): boolean =>
    part !== undefined && field(parent, part)?.id === child.id;
  if (runs(branches.whenTrue)) {
    return true;
  }
  return runs(branches.whenFalse) ? false : null;
}

/** Every test that has come out one way by the time `node` runs, out to the method it is written in. */
export function testsBefore(node: RbNode): PassedTest<RbNode>[] {
  const method = enclosingDefinition(node);
  const passed: PassedTest<RbNode>[] = [];
  let child = node;
  let parent = node.parent;
  while (parent !== null && child.id !== method?.id) {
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
export function testsInto(parent: RbNode, child: RbNode): PassedTest<RbNode>[] {
  if (parent.type === "binary") {
    const left = field(parent, "left");
    return left === null ||
      !isLogical(parent) ||
      field(parent, "right")?.id !== child.id
      ? []
      : [{ test: left, outcome: isAnd(parent), inExpression: true }];
  }
  if (parent.type === "when" || parent.type === "in_clause") {
    return field(parent, "body")?.id === child.id
      ? [
          { test: parent, outcome: true },
          ...armsBefore(parent).map((test) => ({ test, outcome: false })),
        ]
      : [];
  }
  if (child.type === "else" && CASE_TYPES.has(parent.type)) {
    return armsBefore(child).map((test) => ({ test, outcome: false }));
  }
  const test = field(parent, "condition");
  const outcome = outcomeThatRuns(parent, child);
  if (test === null || outcome === null) {
    return [];
  }
  return parent.type === "conditional"
    ? [{ test, outcome, inExpression: true }]
    : [{ test, outcome }];
}

export const CASE_TYPES = new Set(["case", "case_match"]);

function armsBefore(clause: RbNode): RbNode[] {
  const clauses = clause.parent === null ? [] : children(clause.parent);
  return clauses
    .slice(
      0,
      clauses.findIndex(({ id }) => id === clause.id),
    )
    .filter(({ type }) => type === "when" || type === "in_clause");
}

/** How a statement leaves the code around it: with a `raise`, or with a `return`, `next` or `break`. */
export type Exit = "raise" | "leave";

/**
 * The tests of each earlier statement beside `child` that leaves by one
 * of its arms: `return unless x`, or an `if !x` whose body returns.
 */
export function testsLeftBefore(
  parent: RbNode,
  child: RbNode,
  counts: (exit: Exit) => boolean,
): PassedTest<RbNode>[] {
  if (!STATEMENT_LIST_TYPES.has(parent.type)) {
    return [];
  }
  const statements = children(parent);
  const at = statements.findIndex(({ id }) => id === child.id);
  return statements
    .slice(0, Math.max(at, 0))
    .flatMap((statement) => testsPast(statement, counts));
}

/** What is known after a conditional whose arms leave. An `elsif` counts when the arm before it left. */
function testsPast(
  statement: RbNode,
  counts: (exit: Exit) => boolean,
): PassedTest<RbNode>[] {
  const branches = BRANCHES[statement.type];
  const test = field(statement, "condition");
  if (
    branches === undefined ||
    test === null ||
    !(EARLY_EXIT_TYPES.has(statement.type) || statement.type === "elsif")
  ) {
    return [];
  }
  const armOf = (part: string | undefined): RbNode | null =>
    part === undefined ? null : field(statement, part);
  const leaves = (arm: RbNode | null): boolean => {
    const exit = arm === null ? null : exitOf(arm);
    return exit !== null && counts(exit);
  };
  const [whenTrue, whenFalse] = [
    armOf(branches.whenTrue),
    armOf(branches.whenFalse),
  ];
  if (leaves(whenTrue)) {
    const later =
      whenFalse?.type === "elsif" ? testsPast(whenFalse, counts) : [];
    return [{ test, outcome: false }, ...later];
  }
  return leaves(whenFalse) ? [{ test, outcome: true }] : [];
}

/** How the first statement that ends the path ends it, or null when every statement falls through. */
export function firstExit(statements: readonly RbNode[]): Exit | null {
  for (const statement of statements) {
    const exit = exitOf(statement);
    if (exit !== null) {
      return exit;
    }
  }
  return null;
}

/** A `raise` or `fail`, or a `return`, `next` or `break`, alone or as the first exit in a statement list. */
export function exitOf(statement: RbNode): Exit | null {
  if (isRaiseCall(statement)) {
    return "raise";
  }
  if (LEAVING_TYPES.has(statement.type)) {
    return "leave";
  }
  return STATEMENT_LIST_TYPES.has(statement.type)
    ? firstExit(children(statement))
    : null;
}

interface Asking {
  readonly methods: PresenceMethods;
  /** Goes on through `if (x = value)`, for a caller that reads each use of the name as well. */
  readonly namesCount?: boolean;
  /** The value, for a caller that counts a comparison with a fixed value as a test too. */
  readonly compares?: Tested;
}

/**
 * Climbs from a read through everything that only asks whether its value
 * is there. Null when something on the way uses the value.
 */
export function testAround(
  read: RbNode,
  { methods, namesCount = false, compares }: Asking,
): AskedAt<RbNode> | null {
  return askedAround(
    read,
    {
      // An argument is a part of its call, and the list around it says nothing.
      parentOf: ({ parent }) =>
        parent?.type === "argument_list" ? parent.parent : parent,
      climbed: climbParens,
      stepOf: (parent, child) =>
        namesCount && isAssignedInTest(parent, child)
          ? "throughLogical"
          : stepOf(parent, child, methods),
      isLeftOfAnd: (parent, child) =>
        isAnd(parent) && field(parent, "left")?.id === child.id,
      armsOf: (node) =>
        CASE_TYPES.has(node.type)
          ? children(node).filter((clause) => {
              const arm = caseArmOf(clause);
              return arm !== null && !matchesAnything(arm);
            })
          : null,
    },
    compares && comparisonsOf(compares),
  );
}

/** What `parent` does with the value or the question in `child`. */
function stepOf(
  parent: RbNode,
  child: RbNode,
  methods: PresenceMethods,
): TestStep {
  if (isNegation(parent)) {
    return "negated";
  }
  if (isLogical(parent)) {
    return "throughLogical";
  }
  if (parent.type === "binary") {
    const isOperand =
      comparedWithNil(parent)?.tested.id === peelParens(child).id;
    return isOperand ? "compared" : "uses";
  }
  if (isPresenceCheckOn(parent, child, methods)) {
    return "compared";
  }
  if (CASE_TYPES.has(parent.type) && field(parent, "value")?.id === child.id) {
    return asksForClass(parent) ? "compared" : "uses";
  }
  return "answer";
}

/** Whether `parent` gives the value to a local and passes it on, as the condition of `if (x = value)` does. */
function isAssignedInTest(parent: RbNode, child: RbNode): boolean {
  return (
    parent.type === "assignment" &&
    field(parent, "right")?.id === child.id &&
    !STATEMENT_LIST_TYPES.has(climbParens(parent).parent?.type ?? "")
  );
}

/** Whether a call asks only about its receiver: `nil?`, `is_a?`, or a presence method a pack declares. */
function isPresenceCheckOn(
  call: RbNode,
  receiver: RbNode,
  methods: PresenceMethods,
): boolean {
  if (call.type !== "call" || field(call, "receiver")?.id !== receiver.id) {
    return false;
  }

  const method = field(call, "method")?.text ?? "";
  return (
    method === "nil?" ||
    TYPE_METHODS.has(method) ||
    (methods.has(method) && field(call, "arguments") === null)
  );
}

/** Whether a `case` tells its subject apart by class or `nil`, and never by a value it writes out. */
function asksForClass(statement: RbNode): boolean {
  return children(statement)
    .flatMap((clause) => caseArmOf(clause)?.tests ?? [])
    .every((test) =>
      test.kind === "equals"
        ? test.pattern.type === "nil"
        : test.kind !== "condition" && isClass(test.pattern),
    );
}

/** The test a conditional, a loop or a ternary branches on. */
export function conditionOf(node: RbNode): RbNode | null {
  return node.type in BRANCHES ? field(node, "condition") : null;
}
