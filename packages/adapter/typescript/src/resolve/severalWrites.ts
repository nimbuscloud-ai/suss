/**
 * Whether a name gets its value in more than one place.
 *
 * The type checker follows `let load = require("./fast").load` to one
 * function and pays no attention to a later `load = require("./slow").load`
 * inside an `if`. It also takes the first of two `var load` declarations,
 * one in a `try` and one in its `catch`. Its answer is then one of the
 * functions a call may run, so the walk has to know not to take it.
 */

import { Node, SyntaxKind, ts } from "ts-morph";

import { valueLeftByWrites } from "@suss/resolution";

import {
  bodyOwning,
  describeWrites,
  isNotYetPlaceholder,
  valuesAssignedTo,
  valuesOfEachWrite,
  writesToBinding,
} from "../facts/assignments.js";
import { createPerFileCache } from "../perFileCache.js";
import { forEachDescendantWhere } from "../walk/rawDescent.js";
import { peelValue } from "../walk/unwrap.js";

import type {
  BindingElement,
  CallExpression,
  Expression,
  SourceFile,
  Symbol as TsSymbol,
  VariableDeclaration,
} from "ts-morph";

/**
 * Each value these declarations of one name give it, with null for one
 * that isn't written out. `undefined` and `null` are left out, since a
 * later write replaces them, and so is `load = trace(load)`, which leads
 * back to what `load` was. Empty when nothing here is a variable.
 */
export function valuesGiven(declarations: readonly Node[]): (Node | null)[] {
  if (!declarations.some(isLocal)) {
    return [];
  }
  const given = new Map<string, Node | null>();
  for (const declaration of new Set(declarations.flatMap(declaredTogether))) {
    for (const value of valuesFrom(declaration)) {
      if (value === null || !addsNoSource(declaration, value)) {
        given.set(sourceKey(value), value);
      }
    }
  }
  return [...given.values()];
}

export function hasSeveralValues(declarations: readonly Node[]): boolean {
  return valuesGiven(declarations).length > 1;
}

/** The values, when there are several and no order says which one the name is left with. */
export function valuesInNoOrder(
  declarations: readonly Node[],
): (Node | null)[] {
  const given = valuesGiven(declarations);
  return given.length > 1 && !endsWithOneValue(declarations) ? given : [];
}

function endsWithOneValue(declarations: readonly Node[]): boolean {
  const [only, ...others] = declarations.flatMap(declaredTogether);
  if (others.length > 0 || !Node.isVariableDeclaration(only)) {
    return false;
  }
  const { values, inOrder } = writesToBinding(only);
  return valueLeftByWrites(describeWrites(values), inOrder) !== null;
}

/**
 * A `var` and every other `var` of that name in the same function. In a
 * JavaScript file the type checker treats `var load = require("./fast").load`
 * as an import, and gives a second one a symbol that nothing leads to.
 */
function declaredTogether(declaration: Node): readonly Node[] {
  const file = declaration.getSourceFile();
  if (!isLocal(declaration) || !JAVASCRIPT.test(file.getFilePath())) {
    return [declaration];
  }
  const owner = bodyOwning(declaration);
  const others = (varsIn(file).get(nameOf(declaration)) ?? []).filter(
    (one) => bodyOwning(one) === owner,
  );
  return others.includes(declaration) ? others : [declaration];
}

const JAVASCRIPT = /\.[cm]?jsx?$/;

function nameOf(declaration: Node): string {
  return isLocal(declaration) ? declaration.getNameNode().getText() : "";
}

const varsByFile = createPerFileCache<Map<string, Node[]>>();

function varsIn(file: SourceFile): Map<string, Node[]> {
  const known = varsByFile.get(file);
  if (known !== undefined) {
    return known;
  }
  const found = new Map<string, Node[]>();
  forEachDescendantWhere(file, isVarName, (node) => {
    found.set(nameOf(node), [...(found.get(nameOf(node)) ?? []), node]);
    return false;
  });
  varsByFile.set(file, found);
  return found;
}

function isVarName(raw: ts.Node): boolean {
  if (!ts.isVariableDeclaration(raw) && !ts.isBindingElement(raw)) {
    return false;
  }
  // A name taken apart from a parameter isn't a `var`.
  const declared = ts.isBindingElement(raw)
    ? ts.walkUpBindingElementsAndPatterns(raw)
    : raw;
  return (
    ts.isIdentifier(raw.name) &&
    ts.isVariableDeclarationList(declared.parent) &&
    (declared.parent.flags & ts.NodeFlags.BlockScoped) === 0
  );
}

function isLocal(
  declaration: Node,
): declaration is VariableDeclaration | BindingElement {
  return (
    Node.isVariableDeclaration(declaration) ||
    Node.isBindingElement(declaration)
  );
}

function valuesFrom(declaration: Node): (Node | null)[] {
  if (Node.isVariableDeclaration(declaration)) {
    return valuesOfEachWrite(declaration);
  }

  if (Node.isBindingElement(declaration)) {
    return [declaration, ...valuesAssignedTo(declaration)];
  }
  return Node.isFunctionDeclaration(declaration) && declaration.hasBody()
    ? [declaration]
    : [];
}

function addsNoSource(declaration: Node, value: Node): boolean {
  return (
    isNotYetPlaceholder(value) ||
    (Node.isCallExpression(value) &&
      value
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .some((one) => refersTo(one, declaration)))
  );
}

function refersTo(name: Node, declaration: Node): boolean {
  return name.getSymbol()?.getDeclarations().includes(declaration) ?? false;
}

/** Writing the same expression twice gives one value. Two functions are never the same one. */
function sourceKey(value: Node | null): string {
  if (value === null) {
    return "";
  }
  return Node.isExpression(value) &&
    !Node.isArrowFunction(value) &&
    !Node.isFunctionExpression(value)
    ? value.getText().replace(/\s+/g, " ")
    : `@${value.getSourceFile().getFilePath()}:${value.getStart()}`;
}

/** Whether `m.load` is read off a module that `m` may be one of several of. */
export function readsVaryingModule(callee: Node): boolean {
  const written = Node.isExpression(callee) ? peelValue(callee) : callee;
  if (!Node.isPropertyAccessExpression(written)) {
    return false;
  }
  const receiver = peelValue(written.getExpression());
  if (!Node.isIdentifier(receiver)) {
    return readsVaryingModule(receiver);
  }
  const given = valuesGiven(receiver.getSymbol()?.getDeclarations() ?? []);
  return given.length > 1 && given.some(isRequireCall);
}

/**
 * The symbol behind `const load = m.load` or `const { load } = m`, where
 * `m` is a module a `require` loaded. The type checker follows a member
 * read straight off the `require`, and stops at one read off a name.
 */
export function memberOfRequiredModule(
  declaration: Node,
): TsSymbol | undefined {
  const read = Node.isBindingElement(declaration)
    ? destructuredMember(declaration)
    : assignedMember(declaration);
  if (read === null || !isModuleName(read.module)) {
    return undefined;
  }
  return read.module.getType().getProperty(read.member);
}

interface MemberRead {
  readonly module: Expression;
  readonly member: string;
}

function assignedMember(declaration: Node): MemberRead | null {
  const value = Node.isVariableDeclaration(declaration)
    ? declaration.getInitializer()
    : undefined;
  const read = value === undefined ? undefined : peelValue(value);
  return Node.isPropertyAccessExpression(read)
    ? { module: peelValue(read.getExpression()), member: read.getName() }
    : null;
}

function destructuredMember(declaration: Node): MemberRead | null {
  const from = Node.isBindingElement(declaration)
    ? declaration.getParent().getParent()
    : undefined;
  const value = Node.isVariableDeclaration(from)
    ? from.getInitializer()
    : undefined;
  if (value === undefined || !Node.isBindingElement(declaration)) {
    return null;
  }
  return {
    module: peelValue(value),
    member: (
      declaration.getPropertyNameNode() ?? declaration.getNameNode()
    ).getText(),
  };
}

function isModuleName(module: Expression): boolean {
  const given = Node.isIdentifier(module)
    ? valuesGiven(module.getSymbol()?.getDeclarations() ?? [])
    : [];
  return given.length === 1 && isRequireCall(given[0] ?? null);
}

function isRequireCall(value: Node | null): value is CallExpression {
  const call =
    value !== null && Node.isExpression(value) ? peelValue(value) : value;
  return (
    call !== null &&
    Node.isCallExpression(call) &&
    call.getExpression().getText() === "require"
  );
}
