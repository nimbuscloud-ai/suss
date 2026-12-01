/**
 * Whether a read of a local comes before every write to it, so that the
 * local is still what its declaration set it to. JavaScript runs a body
 * in the order it is written, so the source is enough to tell wherever
 * nothing goes back: the declaration, the read and the write are in one
 * body, and no loop runs the read again after the write. Anything this
 * can't see to be before a write counts as after it.
 */

import { Node, SyntaxKind } from "ts-morph";

import { takenApartBy } from "../walk/bindingPattern.js";
import { isVarDeclaration } from "../walk/nameWrites.js";
import { peelSyntax } from "../walk/unwrap.js";
import { bodyOwning, runsAsItsOwnBody, writeNodesOf } from "./assignments.js";

import type {
  BinaryExpression,
  CaseBlock,
  IterationStatement,
  ParameterDeclaration,
  VariableDeclaration,
} from "ts-morph";
import type { LocalDeclaration } from "./assignments.js";

type Declared = VariableDeclaration | ParameterDeclaration;

/** A node, and the nodes around it up to the body that runs it, innermost first. */
interface Place {
  node: Node;
  around: readonly Node[];
}

/** Whether a local is still what its declaration set it to where `name` reads it. */
export function isReadBeforeWrites(
  name: Node,
  declaration: LocalDeclaration,
): boolean {
  const declared = Node.isBindingElement(declaration)
    ? takenApartBy(declaration)
    : declaration;
  const body = bodyOwning(declared);
  const read = placeIn(body, name);
  return (
    read !== null &&
    hasRunBy(declared, read, body) &&
    writeNodesOf(declaration).every((node) => {
      const write = placeIn(body, node);
      return (
        write !== null &&
        !loopRunsBoth(read, write, declared) &&
        runsBefore(read, write)
      );
    })
  );
}

/** Where a node is in a body, or null when a nested function or a class runs it some other time. */
function placeIn(body: Node, node: Node): Place | null {
  const around: Node[] = [];
  for (let at = node.getParent(); at !== body; at = at.getParent()) {
    if (at === undefined || runsAsItsOwnBody(at) || isClass(at)) {
      return null;
    }
    around.push(at);
  }
  return { node, around };
}

function isClass(node: Node): boolean {
  return Node.isClassDeclaration(node) || Node.isClassExpression(node);
}

function isWithin(place: Place, node: Node): boolean {
  return place.node === node || place.around.includes(node);
}

/** A `var` can be read where its declaration has not run, so it has to be earlier in a list of statements around the read. */
function hasRunBy(declared: Declared, read: Place, body: Node): boolean {
  if (!Node.isVariableDeclaration(declared) || !isVar(declared)) {
    return true;
  }
  const list = declared.getVariableStatement()?.getParent();
  return (
    list !== undefined &&
    Node.isStatemented(list) &&
    (list === body || isWithin(read, list)) &&
    declared.getEnd() <= read.node.getStart()
  );
}

function isVar(declared: Declared): boolean {
  return isVarDeclaration(declared.compilerNode);
}

/** Whether a loop can run the read after the write, on the same local. */
function loopRunsBoth(read: Place, write: Place, declared: Declared): boolean {
  return read.around.some(
    (node) =>
      Node.isIterationStatement(node) &&
      isWithin(write, node) &&
      !isDeclaredEachTime(declared, node),
  );
}

/** Whether each time round a loop has a local of its own. */
function isDeclaredEachTime(
  declared: Declared,
  loop: IterationStatement,
): boolean {
  return (
    Node.isVariableDeclaration(declared) &&
    !isVar(declared) &&
    declared.getAncestors().includes(loop.getStatement())
  );
}

/** Whether the read runs before the write, where nothing goes back. */
function runsBefore(read: Place, write: Place): boolean {
  const value = valueWrittenBy(write.node);
  if (value !== undefined && isWithin(read, value)) {
    return true;
  }
  return (
    read.node.getEnd() <= write.node.getStart() && !runsOutOfOrder(read, write)
  );
}

/** The expression a write works out before it writes. */
function valueWrittenBy(write: Node): Node | undefined {
  if (Node.isBinaryExpression(write)) {
    return write.getRight();
  }
  return Node.isVariableDeclaration(write) ? write.getInitializer() : undefined;
}

/**
 * Whether a read runs after a write that comes later in the source. A
 * pattern runs after the value it takes apart, and every `case` is
 * tested before a `default` runs.
 */
function runsOutOfOrder(read: Place, write: Place): boolean {
  const shared = read.around.find((node) => isWithin(write, node));
  if (
    Node.isVariableDeclaration(shared) ||
    Node.isParameterDeclaration(shared) ||
    Node.isBindingElement(shared)
  ) {
    return isWithin(read, shared.getNameNode());
  }
  if (Node.isBinaryExpression(shared)) {
    return isWithin(read, shared.getLeft()) && isPatternAssignment(shared);
  }
  return (
    Node.isCaseBlock(shared) &&
    !isInTest(read, shared) &&
    isInTest(write, shared)
  );
}

function isPatternAssignment(node: BinaryExpression): boolean {
  if (node.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) {
    return false;
  }
  const target = peelSyntax(node.getLeft());
  return (
    Node.isArrayLiteralExpression(target) ||
    Node.isObjectLiteralExpression(target)
  );
}

/** Whether a place is in what one of a `switch`'s own clauses tests. */
function isInTest(place: Place, clauses: CaseBlock): boolean {
  const clause = place.around.find((node) => node.getParent() === clauses);
  return Node.isCaseClause(clause) && isWithin(place, clause.getExpression());
}
