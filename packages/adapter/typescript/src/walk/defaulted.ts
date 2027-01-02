/**
 * defaulted.ts: whether a read has something behind it.
 *
 * A read is defaulted when the program still works where the value is
 * missing. Either a `??` or `||` supplies a fallback value, or the
 * program tests the value for presence, only uses it where the test
 * passed, and the path a missing value takes does not end in a throw.
 * The test can be on the read itself or on a local the read
 * initializes, in any of the forms the presence reader knows.
 *
 * All of this is ECMAScript, so the packs that record a read ask here
 * instead of each spelling the forms out. The Python and Ruby adapters
 * define the same rule for their own syntax.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { isSafeUse } from "@suss/extractor";

import { symbolOf } from "../checkerMemo.js";
import { findEnclosingFunction } from "../discovery/shared.js";
import { NAN_WITHOUT_VALUE } from "../facts/languageWords.js";
import { functionCalledAt, symbolBehind } from "../resolve/functionBehind.js";
import { absentPathThrows, continuationThrows } from "./absentPath.js";
import {
  conditionOf,
  isShownBy,
  negatedOperand,
  type Tested,
  testAround,
  testsInto,
  testsLeftBefore,
} from "./presence.js";
import { climbSyntax, peelSyntax } from "./unwrap.js";

import type { AskedAt, KeptOutcome, UseReading } from "@suss/extractor";
import type {
  BinaryExpression,
  BindingElement,
  CallExpression,
  ElementAccessExpression,
  Identifier,
  PropertyAccessExpression,
  SourceFile,
  Statement,
  Symbol as TsSymbol,
  VariableDeclaration,
} from "ts-morph";
import type { FunctionRoot } from "../conditions.js";

/**
 * Whether `test` comes out as `outcome` whenever the expression has a
 * value. A presence test of it does, and so do `x !== null` and
 * `x && x !== null`, but `x && ready` also asks something else.
 */
export function decidesPresence(
  test: Node,
  outcome: boolean,
  matches: (expression: Node) => boolean,
): boolean {
  const expression = peelSyntax(test);
  const negated = negatedOperand(expression);
  if (negated !== null) {
    return decidesPresence(negated, !outcome, matches);
  }
  const tested: Tested = {
    is: matches,
    isKeyOf: () => false,
    leavesOut: "typeTests",
  };
  if (!Node.isBinaryExpression(expression)) {
    return isShownBy(expression, outcome, tested);
  }
  const operator = expression.getOperatorToken().getText();
  if (!LOGICAL.has(operator)) {
    return (
      isShownBy(expression, outcome, tested) ||
      differsFromNull(expression, outcome, matches)
    );
  }
  const operands = [expression.getLeft(), expression.getRight()];
  const decides = (operand: Node) => decidesPresence(operand, outcome, matches);
  // `a && b` comes out true only when both do, and `a || b` false only when both do.
  return (operator === "&&") === outcome
    ? operands.every(decides)
    : operands.some(decides);
}

const LOGICAL = new Set(["&&", "||"]);

/** What `x !== null` and `x === null` come out as when `x` has a value. */
const WHEN_NOT_NULL: Readonly<Record<string, boolean>> = {
  "!==": true,
  "===": false,
};

/** `x !== null` is true whenever `x` has a value, though a false one leaves `undefined` open. */
function differsFromNull(
  comparison: BinaryExpression,
  outcome: boolean,
  matches: (expression: Node) => boolean,
): boolean {
  const whenNotNull = WHEN_NOT_NULL[comparison.getOperatorToken().getText()];
  const left = peelSyntax(comparison.getLeft());
  const right = peelSyntax(comparison.getRight());
  const tested = Node.isNullLiteral(left) ? right : left;
  return (
    whenNotNull === outcome &&
    (Node.isNullLiteral(left) || Node.isNullLiteral(right)) &&
    matches(tested)
  );
}

/** A name that is given a value, and the function or the file it is visible in. */
interface Local {
  name: Identifier;
  symbol: TsSymbol;
  scope: FunctionRoot | SourceFile;
}

/** The value a read gives, and what would end the program without it. */
interface ReadValue extends Tested {
  readonly exitCalls: readonly string[];
  /** Whether the read calls a function that may throw by itself for a missing value, before anything compares it. */
  readonly mayThrow: boolean;
}

/**
 * Whether the program copes with this read coming back empty: something
 * falls back from it, or every use of its value runs only after a
 * presence test has passed. A binding's own default covers a missing
 * value the way `??` does after a read. `exitCalls` are the callees that
 * a pack says end the process.
 */
export function copesWithMissing(
  node: Node,
  exitCalls: readonly string[],
): boolean {
  if (Node.isBindingElement(node) && node.getInitializer() !== undefined) {
    return true;
  }
  const ends = { exitCalls, mayThrow: mayThrow(node) };
  if (!Node.isBindingElement(node)) {
    const read = climbSyntax(node);
    if (isSafeUse(read, { ...sameRead(peelSyntax(read)), ...ends }, USES)) {
      return true;
    }
  }
  const local = localNamedBy(node);
  if (local === null) {
    return false;
  }
  const tested = { ...sameLocal(local), ...ends };
  return usesOf(local).every((use) => isSafeUse(use, tested, USES));
}

/** @deprecated Use `copesWithMissing`, which also knows the calls that end the process. */
export const isDefaultedAt = (node: Node): boolean =>
  copesWithMissing(node, []);

/** How many calls of a helper are followed. */
const MAX_HELPER_CALLS = 3;

function mayThrow(read: Node, followed = 0): boolean {
  const call = peelSyntax(read);
  if (!Node.isCallExpression(call) || followed > MAX_HELPER_CALLS) {
    return false;
  }
  const helper = functionCalledAt(call)?.func;
  return (
    helper !== undefined &&
    (helper.getDescendantsOfKind(SyntaxKind.ThrowStatement).length > 0 ||
      helper
        .getDescendantsOfKind(SyntaxKind.CallExpression)
        .some((inner) => mayThrow(inner, followed + 1)))
  );
}

/** How TypeScript writes the uses of a value, for the rule every adapter shares. */
const USES: UseReading<Node, ReadValue> = {
  parentOf: (node) => node.getParent(),
  isFunction: Node.isFunctionLikeDeclaration,
  fallbackOf: (use, tested) => fallbackOperandOf(use, tested.mayThrow),
  askedAround: (use, tested) =>
    testAround(use, tested.mayThrow ? {} : { compares: tested }),
  throwsAfter,
  failingExits,
  keptOutcome,
  testsInto,
  testsLeftBefore,
  isShownBy,
  missingThrowsAt: absentPathThrows,
  assignedBefore,
};

/** Where a test's value ends up: the condition of a branch, a statement of its own, or a boolean kept for later. */
function throwsAfter(
  { parent, child, compared, throughLogical }: AskedAt<Node>,
  tested: Tested,
): boolean | null {
  if (Node.isSwitchStatement(child)) {
    return absentPathThrows(child, tested);
  }
  if (
    conditionOf(parent) === child ||
    (compared && Node.isSwitchStatement(parent))
  ) {
    return absentPathThrows(parent, tested);
  }
  return throughLogical && Node.isExpressionStatement(parent)
    ? continuationThrows(parent)
    : null;
}

/** An exit with no code, or with 0, isn't a failing one. */
function failingExits(
  { parent, child }: AskedAt<Node>,
  { exitCalls }: ReadValue,
): Node[] {
  if (exitCalls.length === 0) {
    return [];
  }
  const branch = Node.isSwitchStatement(child) ? child : parent;
  const isExit = (call: CallExpression): boolean =>
    exitCalls.includes(call.getExpression().getText());
  const inside = branch
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter(isExit);
  // When neither side leaves, the exits after the test end the program either way.
  const leaves =
    inside.length > 0 ||
    LEAVING_KINDS.some((kind) => branch.getDescendantsOfKind(kind).length > 0);
  const after = branch
    .getNextSiblings()
    .filter(Node.isExpressionStatement)
    .map((statement) => statement.getExpression())
    .filter(Node.isCallExpression)
    .filter(isExit);
  return [...inside, ...(leaves ? after : [])].filter(
    (call) => (call.getArguments()[0]?.getText() ?? "0") !== "0",
  );
}

const LEAVING_KINDS = [
  SyntaxKind.ReturnStatement,
  SyntaxKind.ContinueStatement,
  SyntaxKind.BreakStatement,
];

/**
 * A test is about the read when it spells the same expression, so
 * `process.env.X` in the condition guards `process.env.X` in the branch,
 * and `"X" in process.env` asks about both `process.env.X` and
 * `process.env["X"]`.
 */
function sameRead(read: Node): Tested {
  const text = read.getText();
  const key = accessKey(read);
  return {
    is: (expression) => {
      if (expression.getText() === text) {
        return true;
      }
      const other = key === null ? null : accessKey(expression);
      return (
        other !== null &&
        other.container === key?.container &&
        other.key === key.key
      );
    },
    isKeyOf: (keyNode, container) => isKeyOfRead(read, keyNode, container),
  };
}

function accessKey(node: Node): { container: string; key: string } | null {
  if (Node.isPropertyAccessExpression(node)) {
    return { container: node.getExpression().getText(), key: node.getName() };
  }
  if (Node.isElementAccessExpression(node)) {
    const arg = node.getArgumentExpression();
    if (arg !== undefined && Node.isStringLiteral(arg)) {
      return {
        container: node.getExpression().getText(),
        key: arg.getLiteralValue(),
      };
    }
  }
  return null;
}

/** A test is about a local when it refers to the same binding. */
function sameLocal(local: Local): Tested {
  return {
    is: (expression) =>
      Node.isIdentifier(expression) && refersTo(expression, local),
    isKeyOf: () => false,
  };
}

/**
 * The expression that supplies a value when the read comes back empty:
 * the right side of the `??` or `||` the read falls back through, or a
 * destructured read's own default, as in `const { X = "d" } = env`.
 * Null when nothing falls back from the read itself.
 */
export function fallbackOf(read: Node): Node | null {
  if (Node.isBindingElement(read)) {
    return read.getInitializer() ?? null;
  }
  return fallbackOperandOf(read, mayThrow(read));
}

const FALLBACK_OPERATORS = new Set(["??", "||", "??=", "||="]);
const VALUE_ASSIGN_OPERATORS = new Set(["=", "??=", "||="]);

/**
 * `env.X ?? "default"` and `env.X || other` both supply a value, and so
 * does the middle of a chain: in `env.A || env.B || undefined`, B's
 * fallback is the chain's tail. The climb stops when the read is the
 * final operand (`getDefault() ?? env.X`), where the read is itself the
 * fallback and its absence propagates.
 *
 * `Number(env.X) || 5` supplies one too, since `Number(undefined)` is
 * NaN. `??` lets a NaN through, so the climb goes on past it. A read
 * that may throw by itself never gets to the conversion.
 */
function fallbackOperandOf(node: Node, throwsFirst: boolean): Node | null {
  let child = pastOptionalChain(climbSyntax(node));
  let parent = child.getParent();
  let isNaNWithout = false;
  while (parent !== undefined) {
    if (!throwsFirst && makesNaNOf(parent, child)) {
      isNaNWithout = true;
      child = climbSyntax(parent);
      parent = child.getParent();
      continue;
    }

    if (!Node.isBinaryExpression(parent)) {
      return null;
    }
    // The token text rather than the SyntaxKind enum, which renumbers
    // between TypeScript releases.
    const operator = parent.getOperatorToken().getText();
    if (!FALLBACK_OPERATORS.has(operator)) {
      return null;
    }
    if (parent.getLeft() === child && !(isNaNWithout && operator === "??")) {
      return parent.getRight();
    }
    child = climbSyntax(parent);
    parent = child.getParent();
  }
  return null;
}

/** Whether `parent` converts `child` to a number, and a missing value to NaN. */
function makesNaNOf(parent: Node, child: Node): boolean {
  if (!Node.isCallExpression(parent)) {
    return (
      Node.isPrefixUnaryExpression(parent) &&
      parent.getOperatorToken() === SyntaxKind.PlusToken
    );
  }

  const callee = parent.getExpression();
  const [value, base] = parent.getArguments();
  return (
    value === child &&
    NAN_WITHOUT_VALUE.has(callee.getText()) &&
    // From base 31 on, letters of "undefined" are digits.
    (base === undefined || Number(base.getText()) <= 30) &&
    // A project's own function of the name is declared or imported in its source.
    (symbolOf(callee)?.getDeclarations() ?? []).every((one) =>
      one.getSourceFile().isDeclarationFile(),
    )
  );
}

/**
 * The end of an optional chain that starts at the read. `env.X?.trim()`
 * is undefined whenever `env.X` is, so a `||` after the chain falls back
 * from the read. A chain with no `?.` off the read throws on a missing
 * value instead, and the read is returned as it is.
 */
function pastOptionalChain(read: Node): Node {
  let child = read;
  let optional = false;
  for (;;) {
    const parent = child.getParent();
    if (parent === undefined || !continuesChainOf(parent, child)) {
      return optional ? child : read;
    }
    optional ||= parent.hasQuestionDotToken();
    if (!optional) {
      return read;
    }
    child = climbSyntax(parent);
  }
}

/** Whether `parent` reads a member of `child` or calls it, as the next link of a chain. */
function continuesChainOf(
  parent: Node,
  child: Node,
): parent is
  | PropertyAccessExpression
  | ElementAccessExpression
  | CallExpression {
  return (
    (Node.isPropertyAccessExpression(parent) ||
      Node.isElementAccessExpression(parent) ||
      Node.isCallExpression(parent)) &&
    parent.getExpression() === child
  );
}

/**
 * Whether an earlier statement in the same block or module assigned a
 * value to this target (`X = ...`, `X ??= ...`, `X ||= ...`).
 */
function assignedBefore(parent: Node, child: Node, tested: Tested): boolean {
  if (
    !Node.isBlock(parent) &&
    !Node.isSourceFile(parent) &&
    !Node.isCaseClause(parent) &&
    !Node.isDefaultClause(parent)
  ) {
    return false;
  }
  const statements = parent.getStatements();
  const at = statements.indexOf(child as Statement);
  return statements.slice(0, Math.max(at, 0)).some((stmt) => {
    if (!Node.isExpressionStatement(stmt)) {
      return false;
    }
    const expr = peelSyntax(stmt.getExpression());
    if (!Node.isBinaryExpression(expr)) {
      return false;
    }
    const operator = expr.getOperatorToken().getText();
    if (
      !VALUE_ASSIGN_OPERATORS.has(operator) ||
      peelSyntax(expr.getRight()).getText() === "undefined"
    ) {
      return false;
    }
    const left = peelSyntax(expr.getLeft());
    return (operator !== "=" || accessKey(left) !== null) && tested.is(left);
  });
}

function isKeyOfRead(read: Node, key: Node, container: Node): boolean {
  return (
    (Node.isPropertyAccessExpression(read) ||
      Node.isElementAccessExpression(read)) &&
    read.getExpression().getText() === container.getText() &&
    isKeyReadBy(read, key)
  );
}

function isKeyReadBy(
  read: PropertyAccessExpression | ElementAccessExpression,
  key: Node,
): boolean {
  if (Node.isPropertyAccessExpression(read)) {
    return (
      Node.isStringLiteral(key) && key.getLiteralValue() === read.getName()
    );
  }
  return read.getArgumentExpression()?.getText() === key.getText();
}

/** Whether an identifier refers to the local, which the checker settles. */
function refersTo(identifier: Identifier, local: Local): boolean {
  return (
    identifier.getText() === local.name.getText() &&
    symbolBehind(identifier) === local.symbol
  );
}

/**
 * The local this read initializes inside a function: `const v = env.X`,
 * or `const { X } = env` for a binding element. A name at module level
 * can be imported elsewhere, where its uses are out of sight.
 */
function localNamedBy(node: Node): Local | null {
  const local = nameDeclaredWith(node);
  return local === null || Node.isSourceFile(local.scope) ? null : local;
}

function nameDeclaredWith(node: Node): Local | null {
  const name = declarationInitializedBy(node)?.getNameNode();
  return Node.isIdentifier(name) ? visibleIn(name, name) : null;
}

function visibleIn(name: Identifier, declaredAt: Node): Local | null {
  const symbol = symbolBehind(name);
  const scope = findEnclosingFunction(declaredAt) ?? name.getSourceFile();
  return symbol === undefined ? null : { name, symbol, scope };
}

/** The name a test's outcome is declared as or assigned to, at the top of the file too. */
function keptOutcome(
  outcome: Node,
  tested: ReadValue,
): KeptOutcome<Node, ReadValue> | null {
  const kept = nameDeclaredWith(outcome) ?? nameAssigned(outcome);
  if (kept === null) {
    return null;
  }
  return {
    uses: usesOf(kept),
    tested: {
      ...tested,
      followsNames: true,
      outcomeIn: (name) =>
        Node.isIdentifier(name) && refersTo(name, kept)
          ? outcome
          : (tested.outcomeIn?.(name) ?? null),
    },
  };
}

/** The name in `isOn = process.env.X === "true"`. */
function nameAssigned(value: Node): Local | null {
  const written = climbSyntax(value);
  const assignment = written.getParent();
  if (
    !Node.isBinaryExpression(assignment) ||
    assignment.getOperatorToken().getText() !== "=" ||
    assignment.getRight() !== written
  ) {
    return null;
  }
  const name = assignment.getLeft();
  const declared = Node.isIdentifier(name)
    ? symbolBehind(name)?.getValueDeclaration()
    : undefined;
  return Node.isIdentifier(name) && declared !== undefined
    ? visibleIn(name, declared)
    : null;
}

function declarationInitializedBy(
  node: Node,
): VariableDeclaration | BindingElement | null {
  if (Node.isBindingElement(node)) {
    return node;
  }
  const read = climbSyntax(node);
  const parent = read.getParent();
  if (
    parent !== undefined &&
    Node.isVariableDeclaration(parent) &&
    parent.getInitializer() === read
  ) {
    return parent;
  }
  return null;
}

/**
 * Every place the function reads or writes the local, other than where it
 * is declared. The walk reads compiler nodes and wraps only an identifier
 * spelled like the local, since ts-morph keeps every wrapper it makes for
 * the rest of the run, and this runs once for each environment read.
 */
function usesOf(local: Local): Identifier[] {
  const name = local.name.getText();
  const file = local.scope.getSourceFile();
  const uses: Identifier[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const found = file.getDescendantAtPos(node.getStart(file.compilerNode));
      if (
        found !== undefined &&
        Node.isIdentifier(found) &&
        found !== local.name &&
        refersTo(found, local)
      ) {
        uses.push(found);
      }
    }
    ts.forEachChild(node, visit);
  };
  ts.forEachChild(local.scope.compilerNode, visit);
  return uses;
}
