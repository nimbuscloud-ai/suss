/**
 * The member reads whose declaration nobody has asked for yet.
 *
 * What `orders.list` refers to is a question for the type checker, and no
 * other fact costs as much. The rules look for few of them, so the store
 * leaves each read here and asks once something looks for its `binds`.
 *
 * A lookup from the declaration's side has a method or a field in place
 * of the read. A read and the declaration it refers to have the same
 * name, so every read of that name is asked. That finds the reads that
 * refer to it, whatever object they are written on.
 */

import { Node, ts } from "ts-morph";

import { writesItsWholeValue } from "../walk/nameWrites.js";
import { keyNameOf } from "../walk/propertyName.js";
import { VALUE_WRAPPER_KINDS } from "../walk/unwrap.js";
import { nodeId } from "./extract.js";

import type { BinaryExpression, PropertyAccessExpression } from "ts-morph";

/** What a default export is called on its module, whatever its own name. */
const DEFAULT_MEMBER = "default";

export class MemberReferences {
  private readonly byId = new Map<string, PropertyAccessExpression>();
  private readonly idsByName = new Map<string, string[]>();
  private readonly lookedForIds = new Set<string>();
  private readonly lookedForDeclarations = new Set<Node>();
  private readonly lookedForNames = new Set<string>();
  /** Set once something looked for a declaration whose name could be any. */
  private everyName = false;

  /**
   * Keeps the read until something looks for it, and says whether it did.
   * Nothing looks twice, so a read that something looked for before it was
   * extracted has to be asked about now.
   */
  leave(read: PropertyAccessExpression): boolean {
    const id = nodeId(read);
    const name = read.getName();
    if (
      this.everyName ||
      this.lookedForNames.has(name) ||
      this.lookedForIds.has(id)
    ) {
      return false;
    }
    this.byId.set(id, read);
    const ids = this.idsByName.get(name);
    if (ids === undefined) {
      this.idsByName.set(name, [id]);
    } else {
      ids.push(id);
    }
    return true;
  }

  /** The read with this id, unless it was taken before. */
  take(id: string): PropertyAccessExpression[] {
    const read = this.byId.get(id);
    if (read === undefined) {
      this.lookedForIds.add(id);
      return [];
    }
    this.byId.delete(id);
    return [read];
  }

  /** Every read left that could refer to this declaration, or to a field with this value. */
  takeReferencesTo(declaration: Node): PropertyAccessExpression[] {
    if (this.lookedForDeclarations.has(declaration)) {
      return [];
    }
    this.lookedForDeclarations.add(declaration);
    const names = memberNamesOf(declaration);
    this.everyName ||= names === null;
    return (names ?? [...this.idsByName.keys()]).flatMap((name) =>
      this.takeNamed(name),
    );
  }

  private takeNamed(name: string): PropertyAccessExpression[] {
    this.lookedForNames.add(name);
    const ids = this.idsByName.get(name) ?? [];
    this.idsByName.delete(name);
    return ids.flatMap((id) => this.take(id));
  }
}

/**
 * The names a read that refers to this node is written under, or null
 * when they can't be told from the syntax. `binds` takes a read of a
 * parameter property to the value the constructor leaves in it, so a
 * value has the names of the fields it is written into.
 */
function memberNamesOf(node: Node): readonly string[] | null {
  const names = [DEFAULT_MEMBER];
  let at: Node | undefined = node;
  while (at !== undefined && Node.isExpression(at)) {
    const parent: Node | undefined = at.getParent();
    const written = parent === undefined ? null : fieldWritten(parent, at);
    if (written !== null) {
      names.push(written);
    }
    at = parent !== undefined && passesOn(parent, at) ? parent : undefined;
  }
  if (at === undefined || !Node.hasName(at)) {
    return names;
  }
  const name = at.getNameNode();
  if (Node.isObjectBindingPattern(name) || Node.isArrayBindingPattern(name)) {
    return names;
  }
  const key = keyNameOf(name);
  return key === null ? null : [...names, key];
}

/** The name in `this.orders = value`, for the value. A JavaScript class has no parameter properties. */
function fieldWritten(parent: Node, value: Node): string | null {
  if (!isWriteOf(parent, value) || isInJavaScript(parent)) {
    return null;
  }
  const target = parent.getLeft();
  return Node.isPropertyAccessExpression(target) ? target.getName() : null;
}

const isInJavaScript = (node: Node): boolean =>
  (node.compilerNode.flags & ts.NodeFlags.JavaScriptFile) !== 0;

/** Whether the parent's own value, or the name it declares, is this value. */
const passesOn = (parent: Node, value: Node): boolean =>
  VALUE_WRAPPER_KINDS.has(parent.getKind()) ||
  isWriteOf(parent, value) ||
  ((Node.isVariableDeclaration(parent) ||
    Node.isParameterDeclaration(parent) ||
    Node.isPropertyDeclaration(parent)) &&
    parent.getInitializer() === value);

const isWriteOf = (parent: Node, value: Node): parent is BinaryExpression =>
  Node.isBinaryExpression(parent) &&
  writesItsWholeValue(parent.getOperatorToken().getKind()) &&
  parent.getRight() === value;
