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
import { statementsOf } from "../paths/syntax.js";
import { bindingNameOf, localDeclarationFor } from "../values/bindings.js";
import { writesIn } from "../values/writes.js";

import type { GoNode } from "../parser.js";
import type { ErrorsSent, GoResponseScope } from "../terminals.js";

const WRITES: ReadonlySet<string> = new Set([
  "short_var_declaration",
  "assignment_statement",
]);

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
  if (scope.errorsSent === "never") {
    return "never";
  }
  const each = [scope.errorsSent, errorsSentByUnit(fn), passedOn(call, scope)];
  if (each.includes("never")) {
    return "never";
  }
  return each.includes("maybe") ? "maybe" : "always";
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

  if (!WRITES.has(statement.type)) {
    return call.parent?.id === statement.id ? "never" : "maybe";
  }
  const names = statement.childForFieldName("left")?.namedChildren ?? [];
  const error = names.at(-1);
  if (isWhole && error?.type === "identifier" && isReturnedNext(error, scope)) {
    return "always";
  }
  return names.every((name) => isDropped(name, scope)) ? "never" : "maybe";
}

/** Whether the framework may get an error that the function makes and gives a name, as in `err = echo.NewHTTPError(400)`. */
export function sentByName(
  call: GoNode,
  scope: GoResponseScope,
): Exclude<ErrorsSent, "always"> {
  const statement = statementAround(call);
  const names = WRITES.has(statement.type)
    ? (statement.childForFieldName("left")?.namedChildren ?? [])
    : [];
  return scope.errorsSent !== "never" &&
    names.some((one) => one.type === "identifier" && !isDropped(one, scope))
    ? "maybe"
    : "never";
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

/** Whether the next thing done with an error is to return it when it isn't `nil`. */
function isReturnedNext(error: GoNode, scope: GoResponseScope): boolean {
  const test = testAfter(error);
  return (
    test !== null &&
    !isChangedElsewhere(error) &&
    testsForError(test, error) &&
    returnsOnly(error, test.childForFieldName("consequence"), scope)
  );
}

/** The `if` whose header writes the error, or the one right after the statement that does. */
function testAfter(error: GoNode): GoNode | null {
  const statement = error.parent?.parent ?? null;
  const around = statement?.parent ?? null;
  if (around?.type === "if_statement") {
    return around;
  }
  const beside = (around?.namedChildren ?? []).filter(
    ({ type }) => type !== "comment",
  );
  const next = beside[beside.findIndex(({ id }) => id === statement?.id) + 1];
  return next?.type === "if_statement" &&
    next.childForFieldName("initializer") === null
    ? next
    : null;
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
  const returned = last?.namedChildren[0]?.namedChildren.at(-1);
  return (
    last?.type === "return_statement" &&
    returned !== undefined &&
    isSameName(returned, error) &&
    statements
      .slice(0, -1)
      .every(
        (one) =>
          one.type === "expression_statement" && !usesResponse(one, scope),
      )
  );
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
      .filter((one) => isSameName(one, name))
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
