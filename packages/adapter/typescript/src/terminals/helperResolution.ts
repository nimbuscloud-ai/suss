// helperResolution.ts: follow a return statement into the helper it
// calls, and read what that helper returns.
//
// A handler usually builds its response in a helper rather than at the
// return site:
//
//   return json(200, { status: "ok" });
//
// with `json` a few files away:
//
//   export function json(statusCode: number, payload: unknown) {
//     return { statusCode, headers: {...}, body: JSON.stringify(payload) };
//   }
//
// A pack cannot describe that helper. It does not know the name, since
// the next project calls it `respond`, and it does not know the argument
// order, since that is the author's choice. Guessing either produces a
// confident wrong answer: one service had every status and body swapped
// because the pack assumed `json(payload, status)`.
//
// What a pack does know is the shape the platform requires, and it
// already declares it: an object with a `statusCode` on it. So instead
// of listing helper names, follow the call and apply that declaration to
// what the helper returns, keeping track of which argument the caller
// passed for each parameter.
//
// A helper that branches returns more than one value, and each becomes
// its own transition. Branches that cannot run at a given call site are
// left out.

import { Node, SyntaxKind } from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import {
  isWrittenAgain,
  onlyValueOf,
  valuesReplacedIn,
} from "../facts/assignments.js";
import { resolveAliasedSymbol } from "../moduleExports.js";
import { createProgramMemo, type ProgramMemo } from "../programMemo.js";
import { propertyTakenBy } from "../walk/bindingPattern.js";
import { propertyWrittenAs } from "../walk/propertyName.js";
import { peelParens, peelSyntax } from "../walk/unwrap.js";

import type {
  ArrowFunction,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionExpression,
  Identifier,
  MethodDeclaration,
  NoSubstitutionTemplateLiteral,
  NumericLiteral,
  ObjectBindingPattern,
  ObjectLiteralExpression,
  ParameterDeclaration,
  PropertyAccessExpression,
  StringLiteral,
  Node as TsNode,
} from "ts-morph";
import type { ReplacedValues } from "../facts/assignments.js";

export type HelperResolution =
  | {
      kind: "resolved";
      /**
       * Every value the helper can return, in source order. A helper
       * that branches returns more than one, and each becomes its own
       * transition, which is how the IR writes down alternatives.
       *
       * A branch that cannot run once the caller's arguments are bound
       * is left out: `if (status > 399)` does not run when the caller
       * passed 200.
       */
      returnValues: ObjectLiteralExpression[];
      /** Parameter name to the argument the caller passed for it. */
      substitutions: Map<string, Expression>;
    }
  /**
   * The callee is not a function in this project, so there is nothing to
   * follow. The caller goes on with its own matching.
   */
  | { kind: "notLocal" }
  /** The callee is in this project, and nothing in it could be read. */
  | { kind: "unreadable" };

/** Resolves a helper callee to its declaration; the adapter binds the store's ask. */
export type ResolveCallee = (callee: Node) => Node | null;

/** Follow a call in return position and read what the callee returns. */
export function resolveHelperReturn(
  call: CallExpression,
  resolveCallee?: ResolveCallee,
): HelperResolution {
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee)) {
    return { kind: "notLocal" };
  }

  const helper = localHelperFor(callee, resolveCallee);
  if (helper.kind !== "local") {
    return helper.kind === "external"
      ? { kind: "notLocal" }
      : { kind: "unreadable" };
  }

  const substitutions = bindArguments(
    call.getArguments() as Expression[],
    helper.params,
  );
  const returnValues = helper.returnValues.filter((value) =>
    branchCanRun(value, substitutions),
  );

  return returnValues.length === 0
    ? { kind: "unreadable" }
    : { kind: "resolved", returnValues, substitutions };
}

/**
 * Can the branch this return statement is in run, given what the caller
 * passed? False means it cannot, so the branch is dead at this call
 * site. True covers both "it runs" and "cannot tell", which come to the
 * same instruction: keep the branch.
 *
 * Only a comparison between a bound parameter and a number is decided,
 * which is what a status guard looks like. Anything else keeps its
 * branch: dropping one wrongly loses behaviour, while keeping one
 * needlessly costs an extra transition.
 */
export function branchCanRun(
  returnValue: TsNode,
  substitutions: ReadonlyMap<string, Expression>,
): boolean {
  for (const guard of guardsAbove(returnValue)) {
    const holds = evaluateComparison(guard.condition, substitutions);
    if (holds !== null && holds !== guard.whenTrue) {
      return false;
    }
  }
  return true;
}

/**
 * Everything that has to be true for this return to run.
 *
 * Two sources. An enclosing `if` contributes its condition, true or
 * false depending on which arm the return is in. And an earlier `if` in
 * the same block that returns contributes its condition negated, because
 * reaching anything after an early return means that guard was false:
 *
 *   if (statusCode > 399) { return ... }   // needs the guard true
 *   return ...                             // needs the guard false
 */
function guardsAbove(
  returnValue: TsNode,
): Array<{ condition: TsNode; whenTrue: boolean }> {
  const guards: Array<{ condition: TsNode; whenTrue: boolean }> = [];
  let child: TsNode = returnValue;
  let current: TsNode | undefined = returnValue.getParent();

  while (current !== undefined) {
    if (Node.isIfStatement(current)) {
      guards.push({
        condition: current.getExpression(),
        whenTrue: current.getThenStatement() === child,
      });
    }
    if (Node.isBlock(current)) {
      guards.push(...earlyReturnGuardsBefore(current, child));
    }
    if (
      Node.isFunctionDeclaration(current) ||
      Node.isArrowFunction(current) ||
      Node.isFunctionExpression(current) ||
      Node.isMethodDeclaration(current)
    ) {
      break;
    }
    child = current;
    current = current.getParent();
  }
  return guards;
}

/** Earlier `if (…) { return … }` statements in `block`, before `child`. */
function earlyReturnGuardsBefore(
  block: TsNode,
  child: TsNode,
): Array<{ condition: TsNode; whenTrue: boolean }> {
  if (!Node.isBlock(block)) {
    return [];
  }
  const guards: Array<{ condition: TsNode; whenTrue: boolean }> = [];
  for (const statement of block.getStatements()) {
    if (statement === child) {
      break;
    }
    if (!Node.isIfStatement(statement) || statement.getElseStatement()) {
      continue;
    }
    if (alwaysReturns(statement.getThenStatement())) {
      guards.push({ condition: statement.getExpression(), whenTrue: false });
    }
  }
  return guards;
}

/** Does every path through this statement leave the function? */
function alwaysReturns(statement: TsNode): boolean {
  if (Node.isReturnStatement(statement) || Node.isThrowStatement(statement)) {
    return true;
  }
  if (!Node.isBlock(statement)) {
    return false;
  }
  const statements = statement.getStatements();
  const last = statements[statements.length - 1];
  return last !== undefined && alwaysReturns(last);
}

const COMPARISONS: Record<string, (a: number, b: number) => boolean> = {
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
  "===": (a, b) => a === b,
  "==": (a, b) => a === b,
  "!==": (a, b) => a !== b,
  "!=": (a, b) => a !== b,
};

/**
 * A comparison between a bound parameter and a number, worked out. Null
 * for anything else.
 */
function evaluateComparison(
  condition: TsNode,
  substitutions: ReadonlyMap<string, Expression>,
): boolean | null {
  if (!Node.isBinaryExpression(condition)) {
    return null;
  }

  const left = numberFor(condition.getLeft(), substitutions);
  const right = numberFor(condition.getRight(), substitutions);
  if (left === null || right === null) {
    return null;
  }

  const compare = COMPARISONS[condition.getOperatorToken().getText()];
  return compare === undefined ? null : compare(left, right);
}

function numberFor(
  node: TsNode,
  substitutions: ReadonlyMap<string, Expression>,
): number | null {
  const resolved =
    Node.isIdentifier(node) && substitutions.has(node.getText())
      ? (substitutions.get(node.getText()) as TsNode)
      : node;
  return Node.isNumericLiteral(resolved) ? resolved.getLiteralValue() : null;
}

type LocalHelper =
  | {
      kind: "local";
      params: ParameterDeclaration[];
      returnValues: ObjectLiteralExpression[];
    }
  | { kind: "external" }
  | { kind: "unreadable" };

/** A function whose body a helper call can be read through. */
export type HelperFunction =
  | FunctionDeclaration
  | ArrowFunction
  | FunctionExpression
  | MethodDeclaration;

type ProjectFunction =
  | { kind: "local"; fn: HelperFunction }
  | { kind: "external" };

const EXTERNAL = { kind: "external" } as const;

/**
 * One resolution per callee symbol per program. Ten handlers returning
 * `json(...)` used to re-resolve `json` and re-read its body ten
 * times; the symbol is the identity every one of those shares.
 */
const functionBySymbol = createProgramMemo<object, ProjectFunction>();
const helperBySymbol = createProgramMemo<object, LocalHelper>();

/**
 * The function a call runs, when its body is in this project. A call
 * into node_modules, a declaration with no body, or a name nothing
 * declares gives null, and there the pack's own description is the one
 * to use. A method called on a value is resolved for each call, since
 * which class the value is decides which body runs.
 */
export function projectFunctionCalled(
  call: CallExpression,
  resolveCallee?: ResolveCallee,
): HelperFunction | null {
  const callee = call.getExpression();
  if (!Node.isIdentifier(callee) && !Node.isPropertyAccessExpression(callee)) {
    return null;
  }
  const found = bySymbol(functionBySymbol, callee, () =>
    resolveProjectFunction(callee, resolveCallee),
  );
  if (found.kind !== "local") {
    return null;
  }
  recordFileDependency(found.fn.getSourceFile().getFilePath());
  return found.fn;
}

/**
 * The callee's declaration, when it is a function in this project that
 * returns an object. Covers `function json(...)` and
 * `const json = (...) => ...`, both of which show up as a project's
 * response helper.
 */
function localHelperFor(
  callee: Identifier,
  resolveCallee: ResolveCallee | undefined,
): LocalHelper {
  const found = bySymbol(functionBySymbol, callee, () =>
    resolveProjectFunction(callee, resolveCallee),
  );
  if (found.kind !== "local") {
    return EXTERNAL;
  }
  recordFileDependency(found.fn.getSourceFile().getFilePath());
  return bySymbol(helperBySymbol, callee, () => {
    const returnValues = returnedObjects(found.fn);
    return returnValues.length === 0
      ? { kind: "unreadable" }
      : { kind: "local", params: found.fn.getParameters(), returnValues };
  });
}

/** `read()` once per symbol per program when the callee is a plain name, and every time otherwise. */
function bySymbol<T>(
  memo: ProgramMemo<object, T>,
  callee: TsNode,
  read: () => T,
): T {
  const symbol = Node.isIdentifier(callee) ? callee.getSymbol() : undefined;
  if (symbol === undefined) {
    return read();
  }
  const project = callee.getProject();
  const cached = memo.get(project, symbol);
  if (cached !== undefined) {
    return cached;
  }
  const value = read();
  memo.set(project, symbol, value);
  return value;
}

function resolveProjectFunction(
  callee: Identifier | PropertyAccessExpression,
  resolveCallee: ResolveCallee | undefined,
): ProjectFunction {
  for (const declaration of declarationsFor(callee, resolveCallee)) {
    const file = declaration.getSourceFile();
    if (file.isFromExternalLibrary()) {
      return EXTERNAL;
    }

    // A .d.ts describes a helper without saying what it does. When the
    // implementation is beside it, which is how a compiled package in a
    // workspace ships, read that instead.
    if (file.isDeclarationFile()) {
      const implementation = implementationBeside(
        declaration,
        nameCalled(callee),
      );
      return implementation === null
        ? EXTERNAL
        : { kind: "local", fn: implementation };
    }

    const fn = asFunctionLike(declaration);
    if (fn === null) {
      continue;
    }
    // `declare function json(...)` has no body to read. It refers to
    // something defined elsewhere, so treat it like a library call.
    if (fn.getBody() === undefined) {
      return EXTERNAL;
    }
    return { kind: "local", fn };
  }
  // Nothing resolved. Without the project's dependencies installed a
  // library import lands here too, so treat it as external and leave the
  // pack's description in charge.
  return EXTERNAL;
}

function nameCalled(callee: Identifier | PropertyAccessExpression): string {
  return Node.isIdentifier(callee) ? callee.getText() : callee.getName();
}

/**
 * The function a `.d.ts` describes, found in the implementation file
 * beside it. `response.d.ts` is next to `response.js`, so the export of
 * the same name in that file is the one being described.
 */
function implementationBeside(
  declaration: TsNode,
  name: string,
): HelperFunction | null {
  const declarationPath = declaration.getSourceFile().getFilePath();
  const base = declarationPath.replace(/\.d\.[cm]?ts$/, "");
  const project = declaration.getProject();

  for (const extension of [".js", ".ts", ".mjs", ".cjs", ".mts", ".cts"]) {
    const source = project.getSourceFile(`${base}${extension}`);
    if (source === undefined) {
      continue;
    }
    for (const candidate of source.getFunctions()) {
      if (candidate.getName() === name) {
        return candidate;
      }
    }
    const variable = source.getVariableDeclaration(name);
    const fn = variable === undefined ? null : asFunctionLike(variable);
    if (fn !== null) {
      return fn;
    }
  }
  return null;
}

/**
 * Declarations for an identifier, following an import to its source.
 * With the store's ask bound, the chain runs through the facts, which
 * follows a project barrel too; without one, the checker's aliasing.
 */
function declarationsFor(
  callee: Identifier | PropertyAccessExpression,
  resolveCallee: ResolveCallee | undefined,
): TsNode[] {
  if (resolveCallee !== undefined) {
    const target = resolveCallee(callee);
    return target === null ? [] : [target];
  }

  const named = Node.isIdentifier(callee) ? callee : callee.getNameNode();
  const symbol = named.getSymbol();
  if (symbol === undefined) {
    return [];
  }
  const aliased = resolveAliasedSymbol(symbol);
  return (aliased ?? symbol).getDeclarations();
}

function asFunctionLike(declaration: TsNode): HelperFunction | null {
  if (
    Node.isFunctionDeclaration(declaration) ||
    Node.isArrowFunction(declaration) ||
    Node.isFunctionExpression(declaration) ||
    Node.isMethodDeclaration(declaration)
  ) {
    return declaration;
  }
  if (Node.isVariableDeclaration(declaration)) {
    const initializer = onlyValueOf(declaration);
    if (
      initializer !== undefined &&
      (Node.isArrowFunction(initializer) ||
        Node.isFunctionExpression(initializer))
    ) {
      return initializer;
    }
  }
  return null;
}

/** Every object literal a helper returns, in source order. */
function returnedObjects(fn: HelperFunction): ObjectLiteralExpression[] {
  const body = fn.getBody();
  if (body === undefined) {
    return [];
  }

  // Expression-bodied arrow: `(s, p) => ({ statusCode: s, body: p })`.
  // The parentheses are required by the grammar, so unwrap them.
  if (!Node.isBlock(body)) {
    const expression = peelParens(body);
    return Node.isObjectLiteralExpression(expression) ? [expression] : [];
  }

  // Every return in this function, including the ones nested in an `if`.
  // A return inside a callback belongs to the callback, so it is skipped.
  const found: ObjectLiteralExpression[] = [];
  for (const statement of body.getDescendantsOfKind(
    SyntaxKind.ReturnStatement,
  )) {
    if (enclosingFunctionOf(statement) !== body) {
      continue;
    }
    const expression = statement.getExpression();
    if (expression === undefined) {
      continue;
    }
    const unwrapped = peelParens(expression);
    if (Node.isObjectLiteralExpression(unwrapped)) {
      found.push(unwrapped);
    }
  }
  return found;
}

/**
 * The body block a statement belongs to, skipping past any nested
 * function. A `return` inside a callback yields the callback's value,
 * not the helper's, so it does not count as one of the helper's.
 */
function enclosingFunctionOf(node: TsNode): TsNode | undefined {
  let current = node.getParent();
  while (current !== undefined) {
    if (
      Node.isFunctionDeclaration(current) ||
      Node.isArrowFunction(current) ||
      Node.isFunctionExpression(current) ||
      Node.isMethodDeclaration(current)
    ) {
      return current.getBody();
    }
    current = current.getParent();
  }
  return undefined;
}

/**
 * Line the call's arguments up with the helper's parameters. A parameter
 * the helper writes again is left out, since what the caller passed is
 * not what the helper goes on to read.
 *
 * A parameter the caller omitted takes its default, which is the value
 * that call actually produces: `redirect(url, cookie)` against
 * `(location, cookie?, status = 302)` redirects with 302, and reporting
 * nothing there would lose a status the code plainly states.
 *
 * A parameter written as `{ status = 200 }` binds each name it takes
 * out of the object the caller wrote, or its default when the object
 * leaves the name out. When the caller is a helper too, `outer` maps
 * its own parameters to the values its caller passed, so a value passed
 * down through two helpers is still the first caller's.
 */
export function bindArguments(
  callArgs: ReadonlyArray<Expression>,
  params: ReadonlyArray<ParameterDeclaration>,
  outer?: ReadonlyMap<string, Expression>,
): Map<string, Expression> {
  const bound = new Map<string, Expression>();
  for (const [index, param] of params.entries()) {
    if (param.isRestParameter()) {
      break;
    }
    const passed = callArgs[index];
    const supplied =
      passed === undefined
        ? param.getInitializer()
        : inCallerTerms(passed, outer);
    const name = param.getNameNode();
    if (Node.isObjectBindingPattern(name)) {
      bindProperties(name, supplied, bound, outer);
      continue;
    }
    if (
      supplied !== undefined &&
      SURVIVES[valuesReplacedIn(param)](peelSyntax(supplied))
    ) {
      bound.set(param.getName(), supplied);
    }
  }
  return bound;
}

/** Whether the helper goes on to read what its caller wrote out, by which values its writes replace. */
const SURVIVES: Record<ReplacedValues, (passed: TsNode) => boolean> = {
  none: () => true,
  missing: isPresentAsWritten,
  falsy: (passed) => isPresentAsWritten(passed) && !isFalsyAsWritten(passed),
  any: () => false,
};

function isPresentAsWritten(value: TsNode): boolean {
  return (
    hasLiteralText(value) ||
    Node.isTrueLiteral(value) ||
    Node.isFalseLiteral(value) ||
    Node.isObjectLiteralExpression(value) ||
    Node.isArrayLiteralExpression(value)
  );
}

function isFalsyAsWritten(value: TsNode): boolean {
  return (
    Node.isFalseLiteral(value) ||
    (hasLiteralText(value) && !value.getLiteralValue())
  );
}

function hasLiteralText(
  value: TsNode,
): value is NumericLiteral | StringLiteral | NoSubstitutionTemplateLiteral {
  return (
    Node.isNumericLiteral(value) ||
    Node.isStringLiteral(value) ||
    Node.isNoSubstitutionTemplateLiteral(value)
  );
}

/**
 * Only an object literal written at the call says which properties it
 * has. A spread can put any property there, so an object with one binds
 * nothing.
 */
function bindProperties(
  pattern: ObjectBindingPattern,
  supplied: Expression | undefined,
  bound: Map<string, Expression>,
  outer: ReadonlyMap<string, Expression> | undefined,
): void {
  const object = supplied === undefined ? null : peelSyntax(supplied);
  if (
    object === null ||
    !Node.isObjectLiteralExpression(object) ||
    object.getProperties().some((one) => Node.isSpreadAssignment(one))
  ) {
    return;
  }
  for (const element of pattern.getElements()) {
    const local = element.getNameNode();
    const key = propertyTakenBy(element);
    if (!Node.isIdentifier(local) || key === null) {
      continue;
    }

    const written = valueWrittenFor(object, key);
    const value =
      written === undefined
        ? element.getInitializer()
        : inCallerTerms(written, outer);
    if (value !== undefined && !isWrittenAgain(element)) {
      bound.set(local.getText(), value);
    }
  }
}

function valueWrittenFor(
  object: ObjectLiteralExpression,
  key: string,
): Expression | undefined {
  const property = propertyWrittenAs(object, key);
  if (property !== undefined && Node.isPropertyAssignment(property)) {
    return property.getInitializer();
  }
  if (property !== undefined && Node.isShorthandPropertyAssignment(property)) {
    return property.getNameNode();
  }
  return undefined;
}

/** A parameter of the caller is replaced by the value passed for it. */
function inCallerTerms(
  value: Expression,
  outer: ReadonlyMap<string, Expression> | undefined,
): Expression {
  if (outer === undefined || !Node.isIdentifier(value)) {
    return value;
  }
  return outer.get(value.getText()) ?? value;
}
