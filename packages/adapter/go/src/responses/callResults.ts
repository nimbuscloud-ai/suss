/**
 * What a function gives back on each of its paths, and what a caller's
 * tests say it gave back. `if !ok(w, r) { return }` is only taken after
 * the paths of `ok` that return `false`.
 *
 * A value is told apart by the call it comes from and its place among
 * that call's results. A name gets the value of the last write before it,
 * and nothing is known of a name when suss can't tell which write that is.
 * Both sides have to be certain, since leaving out a path that can run is
 * worse than listing one that can't.
 */

import { IdSet } from "@suss/extractor";

import { enclosingFunction, FUNCTION_TYPES } from "../facts/names.js";
import { deferredCallsOf, recoveringDeferOf } from "../paths/deferred.js";
import { localDeclarationFor } from "../values/bindings.js";
import { peelParens } from "../values/nodes.js";
import { originOf } from "../values/origin.js";
import { caseValuesOf, switchOfValue, tagOf } from "../values/switches.js";
import { canGoOnPast } from "./placing.js";
import { variableAt, writesToName } from "./writes.js";

import type { ConditionInfo } from "@suss/extractor";
import type { GoNode } from "../parser.js";
import type { GoResponseScope } from "../terminals.js";
import type { Write } from "./writes.js";

type Test = ConditionInfo<GoNode>;

type Known = "true" | "false" | "nil" | "not nil";

const OPPOSITE: Record<Known, Known> = {
  true: "false",
  false: "true",
  nil: "not nil",
  "not nil": "nil",
};

/** A result that is known, with the type the function declares for it. */
export interface KnownResult {
  readonly value: Known;
  readonly type: string;
}

/** What a path gives back at each position, with null where suss can't tell. */
export type Results = readonly (KnownResult | null)[];

/** What the calls on a path gave back, by the call's node id. */
export type ResultsByCall = ReadonlyMap<number, Results>;

/** One value, wherever the code reads it. */
interface Source {
  /** The same for two reads that are sure to get the same value. */
  readonly key: string;
  readonly from: { readonly call: number; readonly position: number } | null;
  /** Whether the value has the type its call gives it. A nil pointer in an `error` isn't `nil`. */
  readonly keepsType: boolean;
}

/** What a path's tests say about one value. */
export interface TestedValue extends Source {
  readonly value: Known;
}

/** Everything a path's tests say about the values they read. */
export function testedValues(path: readonly Test[]): TestedValue[] {
  return path.flatMap(({ expression, polarity }) =>
    expression === null ? [] : impliedBy(expression, polarity === "positive"),
  );
}

type Implies = (node: GoNode, isTrue: boolean) => TestedValue[];

/** What follows when an expression comes out one way, by the expression's type. */
const IMPLIED_BY: Readonly<Record<string, Implies>> = {
  unary_expression: (node, isTrue) => {
    const operand = node.childForFieldName("operand");
    return operand !== null && operatorOf(node) === "!"
      ? impliedBy(operand, !isTrue)
      : [];
  },
  binary_expression: (node, isTrue) => {
    const left = node.childForFieldName("left");
    const right = node.childForFieldName("right");
    if (left === null || right === null) {
      return [];
    }
    const operator = operatorOf(node);
    // A true `&&` needs both sides true, and a false `||` needs both false.
    if (operator === (isTrue ? "&&" : "||")) {
      return [...impliedBy(left, isTrue), ...impliedBy(right, isTrue)];
    }
    return operator === "==" || operator === "!="
      ? compared(left, right, isTrue === (operator === "=="))
      : [];
  },
  expression_case: (clause, isTrue) => {
    const statement = switchOfValue(clause);
    const tag = statement === null ? null : tagOf(statement);
    const values = caseValuesOf(clause);
    // One of several values matched, and the test doesn't say which.
    if (isTrue && values.length !== 1) {
      return [];
    }
    return values.flatMap((value) =>
      tag === null ? impliedBy(value, isTrue) : compared(tag, value, isTrue),
    );
  },
  call_expression: (node, isTrue) => isKnown(node, isTrue ? "true" : "false"),
  identifier: (node, isTrue) => isKnown(node, isTrue ? "true" : "false"),
};

function impliedBy(node: GoNode, isTrue: boolean): TestedValue[] {
  const bare = peelParens(node);
  return IMPLIED_BY[bare.type]?.(bare, isTrue) ?? [];
}

function operatorOf(node: GoNode): string {
  return node.childForFieldName("operator")?.text ?? "";
}

/** The constants a test can compare a value with. */
const CONSTANTS: Readonly<Record<string, Known>> = {
  true: "true",
  false: "false",
  nil: "nil",
};

function compared(one: GoNode, other: GoNode, isEqual: boolean): TestedValue[] {
  const sides = [peelParens(one), peelParens(other)];
  return sides.flatMap((side, at) => {
    const constant = CONSTANTS[sides[1 - at]?.type ?? ""];
    return constant === undefined
      ? []
      : isKnown(side, isEqual ? constant : OPPOSITE[constant]);
  });
}

function isKnown(node: GoNode, value: Known): TestedValue[] {
  const source = sourceOf(node);
  return source === null ? [] : [{ ...source, value }];
}

/** Where an expression's value comes from, or null when suss can't tell. */
function sourceOf(node: GoNode): Source | null {
  const bare = peelParens(node);
  if (bare.type === "call_expression") {
    return resultOf(bare, 0, true);
  }

  if (bare.type !== "identifier") {
    return null;
  }
  const declaration = localDeclarationFor(bare)?.name ?? null;
  const last = declaration === null ? null : lastWrite(declaration, bare);
  return declaration === null || last === null
    ? null
    : sourceWritten(declaration, last);
}

function resultOf(call: GoNode, position: number, keepsType: boolean): Source {
  return {
    key: `${call.id}:${position}`,
    from: { call: call.id, position },
    keepsType,
  };
}

function sourceWritten(declaration: GoNode, last: LastWrite): Source {
  if (last === "at the start") {
    return { key: `${declaration.id}`, from: null, keepsType: false };
  }
  const { statement, target, value, taken } = last;
  const call = value === null ? null : peelParens(value);
  const position = taken?.from === "results" ? taken.position : 0;
  const isResult = taken === null || taken.from === "results";
  if (call?.type !== "call_expression" || !isResult) {
    return { key: `${target.id}`, from: null, keepsType: false };
  }
  const type = declaration.parent?.childForFieldName("type")?.text ?? null;
  const isDeclared =
    target.id === declaration.id &&
    statement.childForFieldName("type") === null;
  return resultOf(call, position, isDeclared || isPointer(type ?? ""));
}

/** The write a read gets its value from. `at the start` is what the variable had when its function began. */
type LastWrite = Write | "at the start";

/**
 * The last write to a variable before `at`, on every path that gets
 * there. Null when that depends on the path, or when something else can
 * write to it, through a pointer or in a function literal.
 */
function lastWrite(declaration: GoNode, at: GoNode): LastWrite | null {
  const fn = enclosingFunction(declaration);
  const uses = variableAt(declaration);
  if (
    fn === null ||
    enclosingFunction(at)?.id !== fn.id ||
    uses?.addressed === true ||
    uses?.changedInNested === true ||
    fn.descendantsOfType("goto_statement").length > 0
  ) {
    return null;
  }
  const writes = writesToName(declaration);
  const returns = new IdSet(fn.descendantsOfType("return_statement"));
  // A write ahead of a `return`, as in `if bad { err = errBad; return }`, never gets past the `if`.
  const writesInside = (around: GoNode) =>
    writes.filter(
      ({ statement }) =>
        statement.startIndex >= around.startIndex &&
        statement.endIndex <= around.endIndex &&
        (isItsOwn(statement, around) ||
          canGoOnPast(statement, around, returns)),
    );
  let node = at;
  while (node.parent !== null && !FUNCTION_TYPES.has(node.parent.type)) {
    const { parent } = node;
    for (const statement of ranBefore(node, parent)) {
      const [only, ...more] = writesInside(statement);
      if (only !== undefined) {
        return more.length === 0 && isItsOwn(only.statement, statement)
          ? only
          : null;
      }
    }

    if (mayComeBack(parent) && writesInside(parent).length > 0) {
      return null;
    }
    node = parent;
  }
  return "at the start";
}

/** Whether a write is the statement itself, or a `var` of its own, rather than one somewhere inside it. */
function isItsOwn(write: GoNode, statement: GoNode): boolean {
  return write.id === statement.id
    ? write.type !== "type_switch_statement"
    : write.type === "var_spec" && statement.type === "var_declaration";
}

/** The fields whose code runs ahead of the rest of what they are in. */
const RUNS_FIRST: Readonly<Record<string, string>> = {
  if_statement: "initializer",
  expression_switch_statement: "initializer",
  type_switch_statement: "initializer",
  communication_case: "communication",
};

/** What has run by the time `node` does, among the other parts of what it is in, the last to run first. */
function ranBefore(node: GoNode, parent: GoNode): GoNode[] {
  if (parent.type === "statement_list") {
    return parent.namedChildren
      .filter((one) => one.endIndex <= node.startIndex)
      .reverse();
  }
  const first = parent.childForFieldName(RUNS_FIRST[parent.type] ?? "");
  return first === null || first.id === node.id ? [] : [first];
}

/** Whether code further down in a statement can run before code further up: a loop, or a case another one falls into. */
function mayComeBack(statement: GoNode): boolean {
  return (
    statement.type === "for_statement" ||
    (statement.type === "expression_switch_statement" &&
      statement.descendantsOfType("fallthrough_statement").length > 0)
  );
}

interface DeclaredResult {
  readonly type: string;
  readonly name: GoNode | null;
}

function declaredResults(fn: GoNode): DeclaredResult[] {
  const result = fn.childForFieldName("result");
  if (result === null) {
    return [];
  }

  if (result.type !== "parameter_list") {
    return [{ type: result.text, name: null }];
  }
  return result.namedChildren
    .filter((one) => one.type === "parameter_declaration")
    .flatMap((one) => {
      const type = one.childForFieldName("type")?.text ?? "";
      const names = one.childrenForFieldName("name");
      const each = names.length === 0 ? [null] : names;
      return each.map((name) => ({ type, name }));
    });
}

/** What a path knows by the time it returns. */
export interface KnownOnPath {
  readonly tested: readonly TestedValue[];
  readonly byCall: ResultsByCall;
}

/** What a function gives back at a return, on a path that knows this much. */
export function resultsAt(
  statement: GoNode,
  scope: GoResponseScope,
  known: KnownOnPath,
): Results {
  const declared = declaredResults(scope.fn);
  const values =
    statement.namedChildren.find((one) => one.type === "expression_list")
      ?.namedChildren ?? [];
  const [only] = values;
  return declared.map((result, position) => {
    if (isChangedLeaving(result)) {
      return null;
    }

    if (values.length === 0) {
      return result.name === null
        ? null
        : valueOfName(result.name, statement, result.type, scope, known);
    }

    if (values.length === declared.length) {
      const value = values[position];
      return value === undefined
        ? null
        : knownValueOf(value, result.type, scope, known);
    }
    const call = only === undefined ? null : peelParens(only);
    return call?.type === "call_expression"
      ? fromSource(resultOf(call, position, true), result.type, known)
      : null;
  });
}

/** Whether a deferred call can give a named result another value after the return. */
function isChangedLeaving({ name }: DeclaredResult): boolean {
  const uses = name === null ? null : variableAt(name);
  return uses?.addressed === true || uses?.changedInNested === true;
}

/** The library functions that never give back `nil`. */
const NEVER_NIL_FROM: Readonly<Record<string, ReadonlySet<string>>> = {
  errors: new Set(["New"]),
  fmt: new Set(["Errorf"]),
  builtin: new Set(["new"]),
};

/** What an expression comes to as a value of this type, or null when suss can't tell. */
function knownValueOf(
  node: GoNode,
  type: string,
  scope: GoResponseScope,
  known: KnownOnPath,
): KnownResult | null {
  const bare = peelParens(node);
  const written = writtenValue(bare, type, scope);
  if (written !== null) {
    return written;
  }

  if (bare.type === "unary_expression" && operatorOf(bare) === "!") {
    const operand = bare.childForFieldName("operand");
    const inner =
      operand === null ? null : knownValueOf(operand, type, scope, known);
    return inner === null || type !== "bool"
      ? null
      : { type, value: OPPOSITE[inner.value] };
  }

  if (bare.type === "identifier") {
    const declaration = localDeclarationFor(bare)?.name ?? null;
    return declaration === null
      ? null
      : valueOfName(declaration, bare, type, scope, known);
  }
  const source = sourceOf(bare);
  return source === null ? null : fromSource(source, type, known);
}

/** What an expression is by the way it is written, whatever ran before it. */
function writtenValue(
  node: GoNode,
  type: string,
  { names }: GoResponseScope,
): KnownResult | null {
  const constant = CONSTANTS[node.type];
  if (constant !== undefined) {
    return constant === "nil" || type === "bool"
      ? { type, value: constant }
      : null;
  }
  const built =
    node.type === "unary_expression" && operatorOf(node) === "&"
      ? node.childForFieldName("operand")
      : node;
  if (built?.type === "composite_literal" || node.type === "func_literal") {
    return { type, value: "not nil" };
  }
  const callee =
    node.type === "call_expression" ? node.childForFieldName("function") : null;
  const origin = callee === null ? null : originOf(callee, { names });
  return origin !== null && NEVER_NIL_FROM[origin.module]?.has(origin.name)
    ? { type, value: "not nil" }
    : null;
}

/** What a variable has at a place in its function. */
function valueOfName(
  declaration: GoNode,
  at: GoNode,
  type: string,
  scope: GoResponseScope,
  known: KnownOnPath,
): KnownResult | null {
  const last = lastWrite(declaration, at);
  if (last === null) {
    return null;
  }
  const source = sourceWritten(declaration, last);
  const found = fromSource(source, type, known);
  if (found !== null) {
    return found;
  }

  if (last === "at the start") {
    const isResult = declaredResults(scope.fn).some(
      ({ name }) => name?.id === declaration.id,
    );
    return isResult ? zeroOf(type) : null;
  }
  const { value, taken } = last;
  if (taken !== null) {
    return null;
  }
  const hasType = declaration.parent?.childForFieldName("type")?.text === type;
  if (value === null) {
    return hasType ? zeroOf(type) : null;
  }
  const written = knownValueOf(value, type, scope, known);
  // A `nil` in a variable of a pointer type isn't `nil` once it is returned as an `error`.
  const isKept = written?.value !== "nil" || hasType || isPointer(type);
  return isKept ? written : null;
}

function isPointer(type: string): boolean {
  return type.startsWith("*");
}

function zeroOf(type: string): KnownResult | null {
  if (type === "bool") {
    return { type, value: "false" };
  }
  return type === "error" || isPointer(type) ? { type, value: "nil" } : null;
}

/** What the path knows about a value, as a value of this type. */
function fromSource(
  { key, from, keepsType }: Source,
  type: string,
  { tested, byCall }: KnownOnPath,
): KnownResult | null {
  const isKept = (value: Known, fromType: string | null) =>
    value !== "nil" || isPointer(type) || (keepsType && fromType === type);
  const given = from === null ? null : byCall.get(from.call)?.[from.position];
  if (given != null && isKept(given.value, given.type)) {
    return { type, value: given.value };
  }
  const test = tested.find((one) => one.key === key);
  return test !== undefined && isKept(test.value, null)
    ? { type, value: test.value }
    : null;
}

/** The results of a path whose last one is an error that did come. */
export function withErrorLast(results: Results): Results {
  return results.map((one, at) =>
    at === results.length - 1 ? { type: "error", value: "not nil" } : one,
  );
}

/** The results every one of these paths gives back. */
export function sharedResults(each: readonly Results[]): Results {
  const [first = [], ...rest] = each;
  return first.map((one, at) =>
    one !== null && rest.every((other) => other[at]?.value === one.value)
      ? one
      : null,
  );
}

/** Whether a path of the called function can be the one the caller's tests found. */
export function fitsTests(
  results: Results,
  call: GoNode,
  tested: readonly TestedValue[],
): boolean {
  return tested.every(({ from, value, keepsType }) => {
    const given = from?.call === call.id ? results[from.position] : null;
    if (given == null || given.value !== OPPOSITE[value]) {
      return true;
    }
    return given.value === "nil" && !keepsType && given.type !== "error";
  });
}

/** Whether a deferred call of the function can stop a panic, which makes it return from anywhere with whatever its results are by then. */
export function mayRecover({
  fn,
  names,
  functionsOf,
}: GoResponseScope): boolean {
  return recoveringDeferOf(deferredCallsOf(fn), names, functionsOf) !== null;
}
