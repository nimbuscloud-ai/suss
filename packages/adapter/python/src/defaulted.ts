/**
 * Decides whether a read is defaulted, meaning the program still works
 * when the value is missing. Either an `or` supplies a fallback, or the
 * program tests the value for presence and uses it only where the test
 * passed, and the path a missing value takes does not end in a raise.
 *
 * The test can be on the read itself or on a local the read initializes
 * inside a function: a truthiness check, a comparison with `None`, or an
 * `in` membership test. The TypeScript and Ruby adapters apply the same
 * rule to their own syntax. A read that raises when the value is missing,
 * `os.environ["X"]`, is defaulted only by a test that runs before it.
 */

import {
  children,
  enclosingFunction,
  field,
  fields,
  stringLiteralValue,
} from "./ast.js";
import { readKey } from "./facts/values.js";
import {
  environmentReadAt,
  spellsEnvironment,
} from "./stdlib/environmentRead.js";

import type { SiteRead } from "@suss/recognize";
import type { PythonFactSource } from "./factSource.js";
import type { PyNode } from "./parser.js";

/**
 * An environment read as the environment chain reads it, and the facts
 * to ask the chain about another expression, so a test that writes the
 * read another way still counts.
 */
export interface VariableRead {
  readonly site: SiteRead;
  readonly source: PythonFactSource;
}

/**
 * What a presence test can be about: the variable an environment read
 * looks up, however the test writes its own read of it; a local the read
 * initializes; or, for any other read, the read's source text.
 */
type ReadSubject =
  | { kind: "variable"; read: VariableRead }
  | { kind: "local"; local: Local }
  | { kind: "spelling"; text: string }
  // Whatever expression a caller picks out.
  | { kind: "matching"; matches: (expression: PyNode) => boolean };

/**
 * Whether an expression the caller picks out has a value once `test` has
 * evaluated to `outcome`, read the way a presence test of a read is.
 */
export function isPresentAfter(
  test: PyNode,
  outcome: boolean,
  matches: (expression: PyNode) => boolean,
): boolean {
  return isPresentWhen(test, outcome, { kind: "matching", matches });
}

/**
 * Whether `test` comes out as `outcome` whenever the expression has a
 * value. A presence test of it does, and so does `x and x is not None`,
 * but `x and ready` also asks something else.
 */
export function decidesPresence(
  test: PyNode,
  outcome: boolean,
  matches: (expression: PyNode) => boolean,
): boolean {
  const expression = peelParens(test);
  if (expression.type === "not_operator") {
    const operand = field(expression, "argument");
    return operand !== null && decidesPresence(operand, !outcome, matches);
  }
  if (expression.type !== "boolean_operator") {
    return isPresentAfter(expression, outcome, matches);
  }
  const operands = [field(expression, "left"), field(expression, "right")];
  const decides = (operand: PyNode | null) =>
    operand !== null && decidesPresence(operand, outcome, matches);
  // `a and b` comes out true only when both do, and `a or b` false only when both do.
  return (field(expression, "operator")?.text === "and") === outcome
    ? operands.every(decides)
    : operands.some(decides);
}

/**
 * Whether the program copes with this read coming back empty. Pass
 * `variable` for a read of the environment, so a test that writes the
 * read another way still counts.
 */
export function isDefaultedAt(read: PyNode, variable?: VariableRead): boolean {
  const subject: ReadSubject =
    variable === undefined
      ? { kind: "spelling", text: read.text }
      : { kind: "variable", read: variable };
  if (hasFallbackOperand(read) || isPresentAt(read, subject)) {
    return true;
  }
  if (variable?.site.raises === true) {
    return false;
  }
  if (isPresenceTest(read, subject)) {
    return true;
  }
  const local = localNamedBy(read);
  return (
    local !== null &&
    usesOf(local).every((use) => isSafeUse(use, { kind: "local", local }))
  );
}

function isSubject(subject: ReadSubject, expression: PyNode): boolean {
  if (subject.kind === "local") {
    return refersTo(expression, subject.local);
  }
  if (subject.kind === "variable") {
    return readsVariable(expression, subject.read);
  }
  if (subject.kind === "matching") {
    return subject.matches(expression);
  }
  return expression.text === subject.text;
}

function readsVariable(expression: PyNode, read: VariableRead): boolean {
  const other = environmentReadAt(expression, read.source);
  return other !== null && isSameKey(other, read.site);
}

/** Two reads of one written-out entry, or of one computed key written the same way. */
function isSameKey(one: SiteRead, other: SiteRead): boolean {
  return one.entry === null
    ? other.entry === null && one.keySource === other.keySource
    : one.entry === other.entry;
}

/** Only an environment read has a key that `"X" in os.environ` asks about. */
function isKeyOfSubject(
  subject: ReadSubject,
  key: PyNode,
  container: PyNode,
): boolean {
  if (
    subject.kind !== "variable" ||
    !spellsEnvironment(container, subject.read.source)
  ) {
    return false;
  }
  const { site } = subject.read;
  const written = stringLiteralValue(key);
  return written === null
    ? site.entry === null && key.text === site.keySource
    : written === site.entry;
}

/**
 * Whether an `or` supplies a value when this read comes back empty. The
 * climb continues through a chain, so B in `A or B or "d"` counts, and
 * stops where the read is the final operand and is itself the fallback.
 */
function hasFallbackOperand(node: PyNode): boolean {
  return fallbackOperandOf(node) !== null;
}

/** The right side of the `or` this read falls back through, or null when nothing falls back from it. */
export function fallbackOperandOf(node: PyNode): PyNode | null {
  let child = node;
  let parent = node.parent;
  while (parent !== null) {
    if (parent.type === "parenthesized_expression") {
      child = parent;
      parent = parent.parent;
      continue;
    }
    if (
      parent.type !== "boolean_operator" ||
      field(parent, "operator")?.text !== "or"
    ) {
      return null;
    }
    if (field(parent, "left")?.id === child.id) {
      return field(parent, "right");
    }
    child = parent;
    parent = parent.parent;
  }
  return null;
}

/**
 * Whether the value is only tested here and never passed on: `if x:`,
 * `not x`, `x is None`, or a conditional expression's condition. An
 * `and` or `or` operand counts when the whole expression is tested the
 * same way or its result is thrown away. A test that branches counts
 * only when the path a missing value takes does not raise, so
 * `if not x: raise ...` leaves the read required.
 */
function isPresenceTest(node: PyNode, subject: ReadSubject): boolean {
  let child = climbParens(node);
  const seen = { tested: false, throughLogical: false };
  let parent = child.parent;
  while (parent !== null) {
    if (parent.type === "not_operator") {
      seen.tested = true;
    } else if (parent.type === "comparison_operator") {
      if (comparedWithNone(parent)?.tested.id !== child.id) {
        return false;
      }
      seen.tested = true;
    } else if (parent.type === "boolean_operator") {
      seen.throughLogical = true;
    } else {
      return isTestedAt(parent, child, subject, seen);
    }
    child = climbParens(parent);
    parent = child.parent;
  }
  return false;
}

/** Where a test's value ends up: the condition of a branch, a statement of its own, or a boolean kept for later. */
function isTestedAt(
  parent: PyNode,
  child: PyNode,
  subject: ReadSubject,
  seen: { tested: boolean; throughLogical: boolean },
): boolean {
  if (conditionOf(parent)?.id === child.id) {
    return !absentPathRaises(parent, subject);
  }
  if (seen.throughLogical && parent.type === "expression_statement") {
    return !continuationRaises(parent);
  }
  return seen.tested;
}

/** The test an `if`, an `elif`, a loop or a conditional expression branches on. */
function conditionOf(node: PyNode): PyNode | null {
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

/**
 * Whether some enclosing test has already passed by the time `node`
 * runs: `node` is in the branch a present value takes, or it follows an
 * `if` that leaves on the absent branch.
 */
function isPresentAt(node: PyNode, subject: ReadSubject): boolean {
  let child = node;
  let parent = node.parent;
  while (parent !== null) {
    if (
      (isBranchWherePresent(parent, child, subject) &&
        !absentPathRaises(parent, subject)) ||
      followsExitWhenAbsent(parent, child, subject)
    ) {
      return true;
    }
    child = parent;
    parent = parent.parent;
  }
  return false;
}

/** Whether `child` is the branch of `parent` that runs only once the subject is present. */
function isBranchWherePresent(
  parent: PyNode,
  child: PyNode,
  subject: ReadSubject,
): boolean {
  if (parent.type === "conditional_expression") {
    const [whenTrue, test, whenFalse] = children(parent);
    return (
      test !== undefined &&
      test !== null &&
      ((whenTrue?.id === child.id && isPresentWhen(test, true, subject)) ||
        (whenFalse?.id === child.id && isPresentWhen(test, false, subject)))
    );
  }
  if (parent.type === "boolean_operator") {
    const left = field(parent, "left");
    return (
      field(parent, "right")?.id === child.id &&
      left !== null &&
      isPresentWhen(left, field(parent, "operator")?.text === "and", subject)
    );
  }
  const test = conditionOf(parent);
  if (test === null) {
    return false;
  }
  const body =
    parent.type === "while_statement"
      ? field(parent, "body")
      : field(parent, "consequence");
  if (body?.id === child.id) {
    return isPresentWhen(test, true, subject);
  }
  return (
    parent.type === "if_statement" &&
    isAlternativeWherePresent(parent, child, subject)
  );
}

/**
 * An `elif` or `else` runs once the `if` test and every `elif` before
 * it came out false, so any one of them saying present is enough.
 */
function isAlternativeWherePresent(
  statement: PyNode,
  child: PyNode,
  subject: ReadSubject,
): boolean {
  const tests: PyNode[] = [];
  const own = field(statement, "condition");
  if (own !== null) {
    tests.push(own);
  }
  for (const alternative of fields(statement, "alternative")) {
    if (alternative.id === child.id) {
      return tests.some((test) => isPresentWhen(test, false, subject));
    }
    const test = field(alternative, "condition");
    if (test !== null) {
      tests.push(test);
    }
  }
  return false;
}

/**
 * Whether an earlier statement in the same block is an `if` that tests
 * for the missing value and leaves when it is missing. Raising does not
 * count: a program that raises has not coped with the missing value.
 */
function followsExitWhenAbsent(
  parent: PyNode,
  child: PyNode,
  subject: ReadSubject,
): boolean {
  if (parent.type !== "block" && parent.type !== "module") {
    return false;
  }
  const statements = children(parent);
  const at = statements.findIndex((statement) => statement?.id === child.id);
  return statements
    .slice(0, at)
    .some(
      (statement) => statement !== null && leavesWhenAbsent(statement, subject),
    );
}

function leavesWhenAbsent(statement: PyNode, subject: ReadSubject): boolean {
  const test = field(statement, "condition");
  const body = field(statement, "consequence");
  return (
    statement.type === "if_statement" &&
    test !== null &&
    body !== null &&
    exitOf(body) === "leave" &&
    isPresentWhen(test, false, subject)
  );
}

/**
 * Whether a missing value can end in a raise once it reaches this
 * branch point. For an `if` or `elif`, that is any branch a missing
 * value can take which raises, or falls through to a raise after the
 * whole `if`. For a conditional expression, a loop or `and`, it is what
 * runs after the whole expression.
 */
function absentPathRaises(owner: PyNode, subject: ReadSubject): boolean {
  const test = field(owner, "condition");
  const statement = owner.type === "elif_clause" ? owner.parent : owner;
  if (
    (owner.type !== "if_statement" && owner.type !== "elif_clause") ||
    test === null ||
    statement === null
  ) {
    return continuationRaises(owner);
  }
  const arms: (PyNode | null)[] = [];
  if (!isPresentWhen(test, true, subject)) {
    arms.push(field(owner, "consequence"));
  }
  if (!isPresentWhen(test, false, subject)) {
    arms.push(alternativeAfter(statement, owner));
  }
  return arms.some((arm) => armRaises(arm, statement, subject));
}

/** The `elif` or `else` that runs when this clause's test fails, or null when the `if` falls through. */
function alternativeAfter(statement: PyNode, clause: PyNode): PyNode | null {
  const alternatives = fields(statement, "alternative");
  const at = alternatives.findIndex((one) => one.id === clause.id);
  return alternatives[at + 1] ?? null;
}

/** Whether one branch of an `if` raises, itself or in what runs after the `if`. */
function armRaises(
  arm: PyNode | null,
  statement: PyNode,
  subject: ReadSubject,
): boolean {
  if (arm?.type === "elif_clause") {
    return absentPathRaises(arm, subject);
  }
  const body = arm?.type === "else_clause" ? field(arm, "body") : arm;
  const exit = body === null || body === undefined ? null : exitOf(body);
  return exit === "raise" || (exit === null && continuationRaises(statement));
}

/**
 * Whether the statements that run after this node, up to the end of the
 * function, reach a `raise` before a `return`, `continue` or `break`.
 * A loop body that falls off its end goes round again, so the climb
 * stops at a loop as it does at a function.
 */
function continuationRaises(from: PyNode): boolean {
  let current = from;
  let parent = current.parent;
  while (parent !== null) {
    if (parent.type === "block" || parent.type === "module") {
      const statements = children(parent);
      const at = statements.findIndex((one) => one?.id === current.id);
      const exit = firstExit(statements.slice(at + 1));
      if (exit !== null) {
        return exit === "raise";
      }
    }
    if (PATH_END_TYPES.has(parent.type)) {
      return false;
    }
    current = parent;
    parent = current.parent;
  }
  return false;
}

const PATH_END_TYPES = new Set([
  "function_definition",
  "lambda",
  "class_definition",
  "while_statement",
  "for_statement",
  "return_statement",
]);

const LEAVING_TYPES = new Set([
  "return_statement",
  "continue_statement",
  "break_statement",
]);

type Exit = "raise" | "leave";

/** How the first of these statements that ends the path ends it, or null when they all fall through. */
function firstExit(statements: readonly (PyNode | null)[]): Exit | null {
  for (const statement of statements) {
    const exit = statement === null ? null : exitOf(statement);
    if (exit !== null) {
      return exit;
    }
  }
  return null;
}

/** A `raise`, or a `return`, `continue` or `break`, alone or among a block's own statements. */
function exitOf(statement: PyNode): Exit | null {
  if (statement.type === "raise_statement") {
    return "raise";
  }
  if (LEAVING_TYPES.has(statement.type)) {
    return "leave";
  }
  return statement.type === "block" ? firstExit(children(statement)) : null;
}

/**
 * Whether the subject has a value once `test` has come out as `outcome`.
 * Falsy counts as missing, so the empty string takes the branch an unset
 * variable does.
 */
function isPresentWhen(
  test: PyNode,
  outcome: boolean,
  subject: ReadSubject,
): boolean {
  const expression = peelParens(test);
  if (isSubject(subject, expression)) {
    return outcome;
  }
  if (expression.type === "not_operator") {
    const operand = field(expression, "argument");
    return operand !== null && isPresentWhen(operand, !outcome, subject);
  }
  if (expression.type === "boolean_operator") {
    return isPresentAfterLogical(expression, outcome, subject);
  }
  if (expression.type === "comparison_operator") {
    return isPresentAfterComparison(expression, outcome, subject);
  }
  return false;
}

function isPresentAfterLogical(
  expression: PyNode,
  outcome: boolean,
  subject: ReadSubject,
): boolean {
  // `a and b` true says both are true, `a or b` false says both are false.
  if ((field(expression, "operator")?.text === "and") !== outcome) {
    return false;
  }
  return [field(expression, "left"), field(expression, "right")].some(
    (operand) => operand !== null && isPresentWhen(operand, outcome, subject),
  );
}

/** `x is not None`, `x != None`, `"X" in os.environ`, and their opposites. */
function isPresentAfterComparison(
  comparison: PyNode,
  outcome: boolean,
  subject: ReadSubject,
): boolean {
  const parts = comparisonParts(comparison);
  if (parts === null) {
    return false;
  }
  if (parts.operator === "in" || parts.operator === "not in") {
    return (
      outcome === (parts.operator === "in") &&
      isKeyOfSubject(subject, parts.left, parts.right)
    );
  }
  const compared = comparedWithNone(comparison);
  return (
    compared !== null &&
    isSubject(subject, compared.tested) &&
    outcome === compared.saysDifferent
  );
}

/** The two sides of a comparison with one operator, with parentheses peeled. */
function comparisonParts(
  comparison: PyNode,
): { left: PyNode; operator: string; right: PyNode } | null {
  const operators = fields(comparison, "operators");
  const operands = children(comparison).filter(
    (child): child is PyNode =>
      child !== null && !operators.some((one) => one.id === child.id),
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
function comparedWithNone(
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

function peelParens(node: PyNode): PyNode {
  const inner =
    node.type === "parenthesized_expression" ? node.namedChild(0) : null;
  return inner === null || inner === undefined ? node : peelParens(inner);
}

function climbParens(node: PyNode): PyNode {
  let current = node;
  while (current.parent?.type === "parenthesized_expression") {
    current = current.parent;
  }
  return current;
}

/** A local the read initializes, the function it belongs to, and the key its uses share. */
interface Local {
  name: PyNode;
  scope: PyNode;
  key: string;
}

/**
 * The local `x = <read>` writes, when `x` belongs to the function the
 * assignment is in. A name at module level can be imported elsewhere,
 * where its uses are out of sight.
 */
function localNamedBy(read: PyNode): Local | null {
  const value = climbParens(read);
  const assignment = value.parent;
  if (
    assignment === null ||
    assignment.type !== "assignment" ||
    field(assignment, "right")?.id !== value.id
  ) {
    return null;
  }
  const name = field(assignment, "left");
  const scope = enclosingFunction(assignment);
  if (name === null || name.type !== "identifier" || scope === null) {
    return null;
  }
  const key = bindingKeyOf(name);
  return key === readKey("", name, null) ? null : { name, scope, key };
}

/**
 * The key the value facts give a name where it is written. The file path
 * only prefixes the key, and every key compared here comes from one file.
 */
function bindingKeyOf(name: PyNode): string {
  return readKey("", name, enclosingFunction(name));
}

function refersTo(identifier: PyNode, local: Local): boolean {
  return (
    identifier.type === "identifier" &&
    identifier.text === local.name.text &&
    bindingKeyOf(identifier) === local.key
  );
}

/** Every place the function reads or writes the local, other than the assignment the read is in. */
function usesOf(local: Local): PyNode[] {
  return local.scope
    .descendantsOfType("identifier")
    .filter(
      (identifier): identifier is PyNode =>
        identifier !== null &&
        identifier.id !== local.name.id &&
        !isMemberName(identifier) &&
        refersTo(identifier, local),
    );
}

/** `obj.x` and `f(x=1)` contain the name `x` without reading a local called `x`. */
function isMemberName(identifier: PyNode): boolean {
  return memberNameIn(identifier.parent)?.id === identifier.id;
}

function memberNameIn(parent: PyNode | null): PyNode | null {
  if (parent?.type === "attribute") {
    return field(parent, "attribute");
  }
  if (parent?.type === "keyword_argument") {
    return field(parent, "name");
  }
  return null;
}

/** Whether a missing value never reaches this use. */
function isSafeUse(use: PyNode, subject: ReadSubject): boolean {
  return (
    hasFallbackOperand(use) ||
    isPresenceTest(use, subject) ||
    isPresentAt(use, subject)
  );
}
