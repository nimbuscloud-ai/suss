/**
 * The TypeScript lowering a sound evaluator runs over: the plain one
 * with four things made strict, since a sound run must never give a
 * value some run of the program would not have.
 *
 * - A call inlines only when it calls, by its plain name, the function
 *   declared under that name, and an async one only when awaited.
 * - A name is read only when the function binds it once and the run
 *   reaches every later write to it, and only where that binding is in
 *   scope, so a shadowed name or a `++` never leaves a stale value.
 * - A `try` with a `catch` lowers to both, since either may end the
 *   function, and a statement that only declares something does nothing.
 * - A `switch` with no `default` can run none of its clauses.
 */

import { Node, SyntaxKind, VariableDeclarationKind } from "ts-morph";

import { isAssignedTo } from "../walk/nameWrites.js";
import { peelSyntax } from "../walk/unwrap.js";
import {
  assignmentStatementOf,
  caughtInSameFunction,
  endOfClause,
  fallsThrough,
  statementOf,
  switchArms,
  typescriptLowering,
} from "./lowering.js";
import { typescriptSoundRows } from "./rows.js";

import type { Lowering, Statement } from "@suss/values";
import type {
  CaseClause,
  DefaultClause,
  SwitchStatement,
  TryStatement,
} from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";

const NO_OP: Statement<Node> = { kind: "block", body: [] };

/** Statements that declare something or move control within a loop or switch, and give the function no value. */
const DECLARING_KINDS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.ImportDeclaration,
  SyntaxKind.EmptyStatement,
  SyntaxKind.DebuggerStatement,
  SyntaxKind.BreakStatement,
  SyntaxKind.ContinueStatement,
]);

export function typescriptSoundLowering(
  resolution: ResolutionStore | undefined,
): Lowering<Node> {
  const base = typescriptLowering(
    resolution === undefined
      ? { rows: typescriptSoundRows }
      : { resolution, rows: typescriptSoundRows },
  );
  const followedByRoot = new WeakMap<Node, ReadonlySet<string>>();
  return {
    ...base,
    statement: (node) => soundStatementOf(node) ?? base.statement(node),
    callable: (node) => {
      const target = base.callable(node);
      return target !== null && callsExactly(node, target) ? target : null;
    },
    followsWrites: (root, name) => {
      let names = followedByRoot.get(root);
      if (names === undefined) {
        names = namesFollowed(root);
        followedByRoot.set(root, names);
      }
      return names.has(name);
    },
  };
}

function soundStatementOf(node: Node): Statement<Node> | null {
  if (DECLARING_KINDS.has(node.getKind())) {
    return NO_OP;
  }
  if (Node.isSwitchStatement(node)) {
    return soundSwitchOf(node);
  }
  // The `catch` it lands in may read what the steps before it changed.
  if (Node.isThrowStatement(node) && caughtInSameFunction(node)) {
    return { kind: "opaque" };
  }
  return Node.isTryStatement(node) ? soundTryOf(node) : null;
}

function soundTryOf(node: TryStatement): Statement<Node> {
  const handler = node.getCatchClause();
  const cleanup = node.getFinallyBlock();
  // A `return` in a `finally` replaces whatever the body returned.
  if (
    cleanup !== undefined &&
    (handler !== undefined || returnsFrom(cleanup))
  ) {
    return { kind: "opaque" };
  }
  if (handler === undefined) {
    return statementOf(node);
  }
  return {
    kind: "branch",
    condition: null,
    arms: [
      node.getTryBlock().getStatements(),
      handler.getBlock().getStatements(),
    ],
  };
}

/**
 * A `switch` as a branch, with an empty arm for a value no clause lists
 * when it has no `default`. A clause that runs into the next one, or
 * that a `break` leaves partway, is not an arm of its own.
 */
function soundSwitchOf(node: SwitchStatement): Statement<Node> {
  const clauses = switchArms(node);
  if (fallsThrough(node) || clauses.some(breaksPartway)) {
    return { kind: "opaque" };
  }
  const arms = clauses.map((clause) => clause.getStatements());
  return {
    kind: "branch",
    condition: null,
    arms: node.getClauses().some(Node.isDefaultClause) ? arms : [...arms, []],
  };
}

/** Whether a `break` anywhere but at the clause's end leaves its `switch`. */
function breaksPartway(clause: CaseClause | DefaultClause): boolean {
  const end = endOfClause(clause);
  let found = false;
  clause.forEachDescendant((node, traversal) => {
    if (
      Node.isFunctionLikeDeclaration(node) ||
      Node.isIterationStatement(node) ||
      Node.isSwitchStatement(node)
    ) {
      traversal.skip();
      return;
    }
    if (Node.isBreakStatement(node) && node !== end) {
      found = true;
      traversal.stop();
    }
  });
  return found;
}

/** Whether a block returns from the function it is written in. */
function returnsFrom(block: Node): boolean {
  let found = false;
  block.forEachDescendant((node, traversal) => {
    if (Node.isFunctionLikeDeclaration(node)) {
      traversal.skip();
      return;
    }
    if (Node.isReturnStatement(node)) {
      found = true;
      traversal.stop();
    }
  });
  return found;
}

/**
 * Whether the call runs `target` and nothing else: it calls the name
 * `target` is declared under, and gets back what `target` returns.
 */
function callsExactly(node: Node, target: Node): boolean {
  const outer = peelSyntax(node);
  const awaited = Node.isAwaitExpression(outer);
  const call = Node.isAwaitExpression(outer)
    ? peelSyntax(outer.getExpression())
    : outer;
  if (!Node.isCallExpression(call)) {
    return false;
  }
  const callee = peelSyntax(call.getExpression());
  if (!Node.isIdentifier(callee) || !declaredUnder(target, callee.getText())) {
    return false;
  }
  if (Node.isGeneratorable(target) && target.isGenerator()) {
    return false;
  }
  // A `this` parameter states the receiver's type and takes no argument,
  // so the engine would hand it the first one.
  if (
    Node.isFunctionLikeDeclaration(target) &&
    target.getParameters().some((parameter) => parameter.getName() === "this")
  ) {
    return false;
  }
  return awaited || !(Node.isAsyncable(target) && target.isAsync());
}

/** Whether `target` is the function a name declares: `function name`, or a `const name` bound to an arrow or a function expression. */
function declaredUnder(target: Node, name: string): boolean {
  if (Node.isFunctionDeclaration(target)) {
    return target.getName() === name;
  }
  if (!Node.isArrowFunction(target) && !Node.isFunctionExpression(target)) {
    return false;
  }
  const declaration = target.getParent();
  return (
    Node.isVariableDeclaration(declaration) &&
    declaration.getName() === name &&
    declaration.getVariableStatement()?.getDeclarationKind() ===
      VariableDeclarationKind.Const
  );
}

/**
 * The names `root` binds exactly once, reads only inside the scope that
 * binding is in, and writes again only where the run reaches each write
 * in order. Every identifier that binds or writes counts, a nested
 * function's included, so a shadowing declaration or a callback's
 * parameter makes the name untrusted.
 */
function namesFollowed(root: Node): ReadonlySet<string> {
  const bindings = new Map<string, Node[]>();
  const writes = new Map<string, Node[]>();
  const uses = new Map<string, Node[]>();
  root.forEachDescendant((node) => {
    if (!Node.isIdentifier(node)) {
      return;
    }
    const name = node.getText();
    listUnder(uses, name, node);
    if (bindsName(node)) {
      listUnder(bindings, name, node);
    } else if (isAssignedTo(node)) {
      listUnder(writes, name, node);
    }
  });
  const followed = new Set<string>();
  for (const [name, bound] of bindings) {
    const [only, another] = bound;
    const scope =
      only === undefined || another !== undefined
        ? null
        : trustedScopeOf(only, root);
    if (
      scope !== null &&
      uses.get(name)?.every((use) => isWithin(use, scope)) === true &&
      (writes.get(name) ?? []).every((write) => isRunInOrder(write, root))
    ) {
      followed.add(name);
    }
  }
  return followed;
}

/**
 * Whether a write is an assignment statement the run reaches in order:
 * one of `root`'s own statements, or inside a block, an `if`, a `catch`
 * or a `switch` the run takes apart. A loop can run a write any number
 * of times, and a `try` can stop before one.
 */
function isRunInOrder(written: Node, root: Node): boolean {
  const statement = assignmentStatementOf(written);
  if (statement === null) {
    return false;
  }
  let child: Node = statement;
  let parent: Node | undefined = statement.getParent();
  while (parent !== undefined && parent !== root) {
    if (!passesThrough(parent, child)) {
      return false;
    }
    child = parent;
    parent = parent.getParent();
  }
  return parent === root;
}

/** Whether a run that takes a statement apart reaches `child` inside it once, in order. */
function passesThrough(parent: Node, child: Node): boolean {
  if (Node.isTryStatement(parent)) {
    return (
      child === parent.getCatchClause() && soundTryOf(parent).kind === "branch"
    );
  }
  if (Node.isSwitchStatement(parent)) {
    return soundSwitchOf(parent).kind === "branch";
  }
  return (
    Node.isBlock(parent) ||
    Node.isIfStatement(parent) ||
    Node.isCatchClause(parent) ||
    Node.isCaseBlock(parent) ||
    Node.isCaseClause(parent) ||
    Node.isDefaultClause(parent)
  );
}

/** The names `root` and the functions inside it write more than once. */
export function namesWrittenAgain(root: Node): ReadonlySet<string> {
  const writes = new Map<string, number>();
  root.forEachDescendant((node) => {
    if (Node.isIdentifier(node) && (bindsName(node) || isAssignedTo(node))) {
      const name = node.getText();
      writes.set(name, (writes.get(name) ?? 0) + 1);
    }
  });
  return new Set(
    [...writes].flatMap(([name, count]) => (count > 1 ? [name] : [])),
  );
}

function listUnder(map: Map<string, Node[]>, name: string, node: Node): void {
  const listed = map.get(name);
  if (listed === undefined) {
    map.set(name, [node]);
    return;
  }
  listed.push(node);
}

function isWithin(node: Node, scope: Node): boolean {
  let current: Node | undefined = node;
  while (current !== undefined) {
    if (current === scope) {
      return true;
    }
    current = current.getParent();
  }
  return false;
}

/** Whether this identifier declares a name, or imports one. */
function bindsName(id: Node): boolean {
  const parent = id.getParent();
  if (parent === undefined) {
    return false;
  }
  if (
    (Node.isVariableDeclaration(parent) ||
      Node.isBindingElement(parent) ||
      Node.isParameterDeclaration(parent) ||
      Node.isFunctionDeclaration(parent) ||
      Node.isFunctionExpression(parent) ||
      Node.isClassDeclaration(parent) ||
      Node.isClassExpression(parent)) &&
    parent.getNameNode() === id
  ) {
    return true;
  }
  return (
    Node.isImportSpecifier(parent) ||
    Node.isImportClause(parent) ||
    Node.isNamespaceImport(parent) ||
    Node.isImportEqualsDeclaration(parent)
  );
}

/**
 * Where a binding the engine can follow is in scope, or null for one it
 * cannot. A `let` or `const` statement of `root`'s own is in scope in
 * its block, and a `var` or a parameter of `root` everywhere in `root`.
 * A parameter with a default is left out, since a call that passes
 * `undefined` gets the default.
 */
function trustedScopeOf(id: Node, root: Node): Node | null {
  const parent = id.getParent();
  if (Node.isParameterDeclaration(parent)) {
    return parent.getParent() === root &&
      !parent.isRestParameter() &&
      !parent.hasInitializer()
      ? root
      : null;
  }
  if (!Node.isVariableDeclaration(parent)) {
    return null;
  }
  const statement = parent.getVariableStatement();
  if (statement === undefined || enclosingFunctionOf(statement) !== root) {
    return null;
  }
  if (statement.getDeclarationKind() === VariableDeclarationKind.Var) {
    return root;
  }
  return statement.getParent() ?? null;
}

function enclosingFunctionOf(node: Node): Node | undefined {
  let current = node.getParent();
  while (
    current !== undefined &&
    !Node.isSourceFile(current) &&
    !Node.isFunctionLikeDeclaration(current)
  ) {
    current = current.getParent();
  }
  return current;
}
