/**
 * Whether an error a function returns gets back to the framework, which
 * then responds with it, as echo does with `echo.NewHTTPError(400)`. A
 * helper's error does when its caller returns the same one. A caller can
 * also log it and respond with something else, and then the error is
 * never sent. Anything else a caller does with it, such as wrapping it,
 * leaves suss unsure.
 */

import { heldInLocal } from "../builders.js";
import { enclosingFunction } from "../facts/names.js";
import { jumpTargetOf, statementsOf } from "../paths/syntax.js";
import { bindingNameOf, localDeclarationFor } from "../values/bindings.js";
import { writesIn } from "../values/writes.js";
import { writesOf } from "./writes.js";

import type { GoNode } from "../parser.js";
import type { ErrorsSent, GoResponseScope } from "../terminals.js";
import type { Write } from "./writes.js";

/** Whether the framework gets the errors a handler returns. */
export function errorsSentByUnit(fn: GoNode): ErrorsSent {
  if (fn.childForFieldName("result") === null) {
    return "never";
  }
  return isResultReplaced(fn) ? "maybe" : "always";
}

/** Whether the framework gets the errors `fn` returns to a call of it that `scope` makes. */
export function errorsSentAt(
  call: GoNode,
  fn: GoNode,
  scope: GoResponseScope,
): ErrorsSent {
  return leastSure(scope.errorsSent, [
    () => errorsSentByUnit(fn),
    () => passedOn(call, scope),
  ]);
}

/** What becomes of an error that has to get through each of these, asked only while the ones before let it through. */
function leastSure(
  first: ErrorsSent,
  others: readonly (() => ErrorsSent)[],
): ErrorsSent {
  return others.reduce<ErrorsSent>((sofar, ask) => {
    if (sofar === "never") {
      return sofar;
    }
    const next = ask();
    return next === "always" ? sofar : next;
  }, first);
}

/** Whether something else can change a named result, as a deferred function that wraps the error does. */
function isResultReplaced(fn: GoNode): boolean {
  return namedResults(fn).some(isChangedElsewhere);
}

function namedResults(fn: GoNode): GoNode[] {
  const list = fn.childForFieldName("result");
  return list?.type === "parameter_list"
    ? list.namedChildren.flatMap((one) => one.childrenForFieldName("name"))
    : [];
}

/** What the function does with the error a call gives back. */
function passedOn(call: GoNode, scope: GoResponseScope): ErrorsSent {
  const statement = statementAround(call);
  const isWhole = call.parent?.parent?.id === statement.id;
  if (statement.type === "return_statement") {
    return isWhole ? "always" : "maybe";
  }

  if (writesOf(statement).length === 0) {
    return call.parent?.id === statement.id ? "never" : "maybe";
  }
  return passedOnByName(call, statement, scope);
}

/** Whether the framework gets an error that the function makes and gives a name, as in `err = echo.NewHTTPError(400)`. */
export function sentByName(made: GoNode, scope: GoResponseScope): ErrorsSent {
  const statement = statementAround(made);
  return leastSure(scope.errorsSent, [
    () =>
      writesOf(statement).length === 0
        ? "never"
        : passedOnByName(made, statement, scope),
  ]);
}

/** What the function does with an error it gives a name in `statement`. Go puts an error last among a call's results. */
function passedOnByName(
  error: GoNode,
  statement: GoNode,
  scope: GoResponseScope,
): ErrorsSent {
  const writes = writesOf(statement);
  const name = writes.filter(({ value }) => value?.id === error.id).at(-1);
  if (name !== undefined && isReturnedNext(name, scope)) {
    return "always";
  }
  return writes.every(({ target }) => isDropped(target, scope))
    ? "never"
    : "maybe";
}

/** The nearest node around an expression that isn't part of a larger one. */
function statementAround(expression: GoNode): GoNode {
  let at = expression;
  while (
    at.parent !== null &&
    (at.id === expression.id || EXPRESSION.test(at.type))
  ) {
    at = at.parent;
  }
  return at;
}

const EXPRESSION = /_expression$|^expression_list$|^argument_list$/;

/** Whether the next thing done with an error is to return it, at once or when it isn't `nil`. */
function isReturnedNext(
  { statement, target: error }: Write,
  scope: GoResponseScope,
): boolean {
  if (error.type !== "identifier" || isChangedElsewhere(error)) {
    return false;
  }
  const next = afterWrite(statement);
  return next?.type === "return_statement"
    ? returnsIt(next, error)
    : next !== null &&
        testsForError(next, error) &&
        returnsOnly(error, next.childForFieldName("consequence"), scope);
}

/** What runs after a statement that gives a name a value: the rest of the `if` it is in the header of, or the next statement. */
function afterWrite(statement: GoNode): GoNode | null {
  const isDeclared = statement.parent?.type === "var_declaration";
  const whole = isDeclared ? (statement.parent as GoNode) : statement;
  const around = whole.parent;
  if (around?.type === "if_statement") {
    return around;
  }
  const next = around?.type === "statement_list" ? nextAfter(whole) : null;
  return next?.childForFieldName("initializer") === null ? next : null;
}

/** What the function goes on after once a block in it ends. A loop goes on with its next pass. */
const ENDS_WITH_ITS_BLOCK: ReadonlySet<string> = new Set([
  "if_statement",
  "expression_switch_statement",
  "type_switch_statement",
  "select_statement",
  "labeled_statement",
]);

/** The statement that runs after one in a list, out of the blocks it ends. Null at the end of the function and of a loop's pass. */
function nextAfter(statement: GoNode): GoNode | null {
  const list = statement.parent;
  const next = list?.namedChildren.find(
    ({ type, startIndex }) =>
      type !== "comment" && startIndex >= statement.endIndex,
  );
  if (next?.type === "break_statement") {
    return nextOutOf(jumpTargetOf(next));
  }
  return next ?? nextOutOf(list?.parent ?? null);
}

/** The statement that runs after a block, or after a statement a `break` leaves. */
function nextOutOf(block: GoNode | null): GoNode | null {
  let at = block;
  while (at !== null && at.parent?.type !== "statement_list") {
    const around: GoNode | null = at.parent;
    at =
      around !== null && ENDS_WITH_ITS_BLOCK.has(around.type) ? around : null;
  }
  return at === null ? null : nextAfter(at);
}

/** Whether an `if` tests that the error isn't `nil`, and nothing else. */
function testsForError(test: GoNode, error: GoNode): boolean {
  const condition = test.childForFieldName("condition");
  const left = condition?.childForFieldName("left") ?? null;
  return (
    condition?.childForFieldName("operator")?.text === "!=" &&
    condition.childForFieldName("right")?.type === "nil" &&
    left !== null &&
    isSameName(left, error)
  );
}

/** Whether a block returns the error, and only makes calls before that which can't respond. */
function returnsOnly(
  error: GoNode,
  block: GoNode | null,
  scope: GoResponseScope,
): boolean {
  const statements = statementsOf(block);
  const last = statements.at(-1);
  return (
    last?.type === "return_statement" &&
    returnsIt(last, error) &&
    statements
      .slice(0, -1)
      .every(
        (one) =>
          one.type === "expression_statement" && !usesResponse(one, scope),
      )
  );
}

function returnsIt(statement: GoNode, error: GoNode): boolean {
  const last = lastReturned(statement);
  return last !== null && isSameName(last, error);
}

/** The last thing a return gives back, which is the last named result where it lists none. */
export function lastReturned(statement: GoNode): GoNode | null {
  const given = statement.namedChildren.find(
    ({ type }) => type === "expression_list",
  );
  const fn = enclosingFunction(statement);
  const results = fn === null ? [] : namedResults(fn);
  return (given?.namedChildren ?? results).at(-1) ?? null;
}

/** Whether nothing the function does with a name can get the error returned. */
function isDropped(name: GoNode, scope: GoResponseScope): boolean {
  if (name.text === "_") {
    return true;
  }
  const declared =
    name.type === "identifier" ? localDeclarationFor(name)?.name : undefined;
  return (
    declared !== undefined &&
    enclosingFunction(declared)?.id === scope.fn.id &&
    !namedResults(scope.fn).some(({ id }) => id === declared.id) &&
    !isChangedElsewhere(name) &&
    scope.fn
      .descendantsOfType("identifier")
      .filter((one) => one.id !== declared.id && isSameName(one, name))
      .every((one) => isPassingUse(one, scope))
  );
}

/** A use of an error that doesn't return it: a write, a test for `nil`, a call made as a statement, or a response made with it. */
function isPassingUse(use: GoNode, scope: GoResponseScope): boolean {
  const { parent } = use;
  const isTested =
    parent?.type === "binary_expression" &&
    parent.childForFieldName("right")?.type === "nil";
  if (isTested || parent?.fieldName === "left") {
    return true;
  }
  const statement = statementAround(use);
  return (
    statement.type === "expression_statement" ||
    (statement.type === "return_statement" && usesResponse(statement, scope))
  );
}

function usesResponse(node: GoNode, scope: GoResponseScope): boolean {
  return node
    .descendantsOfType("identifier")
    .some((name) => heldInLocal(name, scope)?.kind === "response");
}

/** Whether a nested function changes the name, or something has a pointer to it. */
function isChangedElsewhere(name: GoNode): boolean {
  const declared = localDeclarationFor(name)?.name;
  const root = declared === undefined ? null : enclosingFunction(declared);
  if (declared === undefined || root === null) {
    return true;
  }
  const written = writesIn(root).get(bindingNameOf(declared));
  return written?.changedInNested === true || written?.addressed === true;
}

function isSameName(one: GoNode, other: GoNode): boolean {
  const declared = localDeclarationFor(one)?.name;
  return (
    one.type === "identifier" &&
    declared !== undefined &&
    declared.id === localDeclarationFor(other)?.name.id
  );
}
