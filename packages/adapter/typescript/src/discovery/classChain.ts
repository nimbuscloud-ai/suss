/**
 * A class and the project classes it extends, and the method an instance
 * of it runs. The nearest class that writes a member decides, as in
 * JavaScript.
 *
 * The store says which class an `extends` clause comes down to. So a base
 * from another file is followed, and the cache knows that the answer came
 * from that file.
 */

import { type ClassDeclaration, type ClassExpression, Node } from "ts-morph";

import { hasBody, isInExternalCode } from "../resolve/unfollowedCall.js";
import { memberNameOf } from "../walk/propertyName.js";
import { propertyFunctionOf } from "./resolveValue.js";

import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

export type ClassNode = ClassDeclaration | ClassExpression;

/** Whether this is a class the project writes, rather than one a declaration file describes. */
export function isProjectClassNode(node: Node | null): node is ClassNode {
  return (
    node !== null &&
    (Node.isClassDeclaration(node) || Node.isClassExpression(node)) &&
    !isInExternalCode(node.getSourceFile())
  );
}

/** The class and the project classes it extends, the nearest first. */
export function classChain(
  cls: ClassNode,
  resolution: ResolutionStore,
): ClassNode[] {
  const chain: ClassNode[] = [];
  let current: ClassNode | null = cls;
  while (current !== null && !chain.includes(current)) {
    chain.push(current);
    current = projectBaseOf(current, resolution);
  }
  return chain;
}

function projectBaseOf(
  cls: ClassNode,
  resolution: ResolutionStore,
): ClassNode | null {
  const written = cls.getExtends()?.getExpression();
  const base =
    written === undefined ? null : resolution.resolveWrittenClass(written);
  return isProjectClassNode(base) ? base : null;
}

/** A method an instance runs, and the class that writes it. */
export interface InstanceMethod {
  func: FunctionRoot;
  owner: ClassNode;
}

/** The method an instance of the first class runs under this name, or null when none of them writes it or it's abstract. */
export function instanceMethodIn(
  chain: readonly ClassNode[],
  name: string,
  resolution: ResolutionStore,
): InstanceMethod | null {
  for (const owner of chain) {
    const member = owner
      .getInstanceMembers()
      .find(
        (one) =>
          (Node.isMethodDeclaration(one) || Node.isPropertyDeclaration(one)) &&
          memberNameOf(one) === name,
      );
    if (member !== undefined) {
      const func = propertyFunctionOf(member, resolution);
      // An abstract method has no body to read.
      return func === null || !hasBody(func) ? null : { func, owner };
    }
  }
  return null;
}
