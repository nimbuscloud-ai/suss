/**
 * The places a program writes a name after declaring it. An assignment,
 * a `++`, the head of a `for ... of` and a destructuring assignment all
 * write one, through any parentheses or casts around it, so every reader
 * of a local asks here.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { isTypeLevelWrapper, peelSyntax } from "./unwrap.js";

import type { Expression, VariableDeclaration } from "ts-morph";

/** One name a node writes, or one read of a field it writes. */
export interface WrittenName {
  target: Node;
  /** What it is set to, or null when the source doesn't write that out. */
  value: Expression | null;
}

/** Whether a token is `=` or one of the compound assignments. */
export function isAssignmentOperator(kind: SyntaxKind): boolean {
  return (
    kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment
  );
}

/**
 * `??=` and `||=` only run when the left side is nullish or falsy, but
 * the value they assign when they do run is the whole right side, the
 * same as a plain `=`. `+=` and the rest combine the right side with
 * whatever is already there, so their value is not written anywhere.
 */
export function writesItsWholeValue(kind: SyntaxKind): boolean {
  return (
    kind === SyntaxKind.EqualsToken ||
    kind === SyntaxKind.QuestionQuestionEqualsToken ||
    kind === SyntaxKind.BarBarEqualsToken
  );
}

/** Whether `namesWrittenAt` may find a name in a compiler node. */
export function mayWriteAName(raw: ts.Node): boolean {
  if (ts.isBinaryExpression(raw)) {
    return (
      isAssignmentOperator(raw.operatorToken.kind) &&
      !ts.isElementAccessExpression(raw.left)
    );
  }
  if (ts.isPrefixUnaryExpression(raw) || ts.isPostfixUnaryExpression(raw)) {
    return (
      isIncrement(raw.operator) && !ts.isElementAccessExpression(raw.operand)
    );
  }
  if (ts.isForOfStatement(raw) || ts.isForInStatement(raw)) {
    return !ts.isVariableDeclarationList(raw.initializer);
  }
  return isVarDeclaration(raw);
}

/** A `var` can be declared twice, and the second declaration writes the first one's name. */
export function isVarDeclaration(raw: ts.Node): boolean {
  return (
    ts.isVariableDeclaration(raw) &&
    ts.isVariableDeclarationList(raw.parent) &&
    (raw.parent.flags & ts.NodeFlags.BlockScoped) === 0
  );
}

/** Every name a node writes, and every field it writes through a property access. */
export function namesWrittenAt(node: Node): WrittenName[] {
  if (Node.isBinaryExpression(node)) {
    const operator = node.getOperatorToken().getKind();
    return isAssignmentOperator(operator)
      ? namesIn(
          node.getLeft(),
          writesItsWholeValue(operator) ? node.getRight() : null,
        )
      : [];
  }
  if (
    Node.isPrefixUnaryExpression(node) ||
    Node.isPostfixUnaryExpression(node)
  ) {
    return isIncrement(node.getOperatorToken())
      ? namesIn(node.getOperand(), null)
      : [];
  }
  if (Node.isForOfStatement(node) || Node.isForInStatement(node)) {
    const head = node.getInitializer();
    return Node.isVariableDeclarationList(head) ? [] : namesIn(head, null);
  }
  return Node.isVariableDeclaration(node) && isVarDeclaration(node.compilerNode)
    ? namesSetByVar(node)
    : [];
}

/** What a `var` sets, with a value, in a pattern or as the head of a loop. One that only declares a name doesn't write it. */
function namesSetByVar(node: VariableDeclaration): WrittenName[] {
  const name = node.getNameNode();
  const value = node.getInitializer();
  if (value === undefined && !isLoopHead(node)) {
    return [];
  }
  return Node.isIdentifier(name)
    ? [{ target: name, value: value ?? null }]
    : name
        .getDescendantsOfKind(SyntaxKind.BindingElement)
        .map((element) => element.getNameNode())
        .filter(Node.isIdentifier)
        .map((target) => ({ target, value: null }));
}

function isLoopHead(node: VariableDeclaration): boolean {
  const owner = node.getParent().getParent();
  return Node.isForOfStatement(owner) || Node.isForInStatement(owner);
}

/** The names an assignment's target writes: the target, or each name in a pattern. */
function namesIn(target: Node, value: Expression | null): WrittenName[] {
  const written = peelSyntax(target);
  if (Node.isIdentifier(written) || Node.isPropertyAccessExpression(written)) {
    return [{ target: written, value }];
  }
  if (Node.isArrayLiteralExpression(written)) {
    return written.getElements().flatMap(namesInPart);
  }
  return Node.isObjectLiteralExpression(written)
    ? written.getProperties().flatMap(namesInProperty)
    : [];
}

function namesInProperty(property: Node): WrittenName[] {
  if (Node.isShorthandPropertyAssignment(property)) {
    return namesIn(property.getNameNode(), null);
  }
  if (Node.isSpreadAssignment(property)) {
    return namesIn(property.getExpression(), null);
  }
  const part = Node.isPropertyAssignment(property)
    ? property.getInitializer()
    : undefined;
  return part === undefined ? [] : namesInPart(part);
}

/** The names one part of a pattern writes, `a` for `a`, `...a` and `a = 1`. */
function namesInPart(part: Node): WrittenName[] {
  if (Node.isSpreadElement(part)) {
    return namesIn(part.getExpression(), null);
  }
  return namesIn(Node.isBinaryExpression(part) ? part.getLeft() : part, null);
}

/** Whether a name is written where it is, through any destructuring pattern around it. */
export function isAssignedTo(name: Node): boolean {
  let current: Node = name;
  for (;;) {
    const parent = current.getParent();
    if (parent === undefined) {
      return false;
    }
    if (
      Node.isBinaryExpression(parent) &&
      isAssignmentOperator(parent.getOperatorToken().getKind())
    ) {
      return parent.getLeft() === current;
    }
    if (
      (Node.isPrefixUnaryExpression(parent) ||
        Node.isPostfixUnaryExpression(parent)) &&
      isIncrement(parent.getOperatorToken())
    ) {
      return true;
    }
    if (
      (Node.isForOfStatement(parent) || Node.isForInStatement(parent)) &&
      parent.getInitializer() === current
    ) {
      return true;
    }
    if (!isPatternLayer(parent, current)) {
      return false;
    }
    current = parent;
  }
}

function isIncrement(operator: SyntaxKind): boolean {
  return (
    operator === SyntaxKind.PlusPlusToken ||
    operator === SyntaxKind.MinusMinusToken
  );
}

/** Whether `parent` passes an assignment target through to `child`, as a pattern or a wrapper does. */
function isPatternLayer(parent: Node, child: Node): boolean {
  if (
    isTypeLevelWrapper(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isObjectLiteralExpression(parent) ||
    Node.isSpreadElement(parent) ||
    Node.isSpreadAssignment(parent)
  ) {
    return true;
  }
  if (Node.isShorthandPropertyAssignment(parent)) {
    return parent.getNameNode() === child;
  }
  return Node.isPropertyAssignment(parent) && parent.getInitializer() === child;
}
