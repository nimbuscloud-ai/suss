/**
 * The raises written in a method body, and the class each one raises. A
 * raise that a `rescue` around it catches goes on in the clause, which
 * the path engine already walks, so a branch that ends at one says which
 * handlers it is under and is dropped when they surely catch it.
 */

import {
  children,
  field,
  isRaiseCall,
  type NodeSet,
  OWN_BODY_TYPES,
  readCallArgs,
  statementsOf,
} from "./ast.js";
import { isClaimed } from "./claims.js";
import { MESSAGE_ONLY_EXCEPTION } from "./exceptionClasses.js";
import { isRaise } from "./paths/lowering.js";
import { constantRefCandidates } from "./scope.js";
import { writtenNodeOf } from "./values/evaluator.js";

import type { Database } from "@suss/datalog";
import type { RbNode } from "./parser.js";
import type { ConstantRef } from "./scope.js";

/**
 * Every raise in a method, or in a block or lambda a pack claims, in
 * source order, the ones in `claimed` left out. `raisingCalls` are the
 * calls that count as one, because the method they run always raises.
 */
export function raisesIn(
  method: RbNode,
  claimed?: ReadonlySet<number>,
  raisingCalls?: NodeSet,
): RbNode[] {
  const body = statementsOf(method);
  if (body === null) {
    return [];
  }
  const found: RbNode[] = [];
  const visit = (node: RbNode): void => {
    if (OWN_BODY_TYPES.has(node.type) || isClaimed(node, claimed)) {
      return;
    }
    if (isRaise(node) || raisingCalls?.has(node) === true) {
      found.push(node);
    }
    children(node).forEach(visit);
  };
  visit(body);
  return found;
}

/**
 * The class a raise raises: `raise NotAllowed`, `raise NotAllowed, "why"`
 * or `raise NotAllowed.new("why")`. A message alone raises RuntimeError.
 * With the facts, `raise unauthorized_error` raises what the method builds.
 * Null for any other call, whose arguments aren't what it raises.
 */
export function raisedClassRef(
  call: RbNode,
  nesting: readonly string[],
  facts?: Database,
): ConstantRef | null {
  if (!isRaiseCall(call)) {
    return null;
  }
  const first = readCallArgs(field(call, "arguments")).positional[0];
  if (first === undefined) {
    return null;
  }
  if (first.type === "string") {
    return {
      text: MESSAGE_ONLY_EXCEPTION,
      candidates: [MESSAGE_ONLY_EXCEPTION],
    };
  }
  const constant = constructedClass(first) ?? first;
  const candidates = constantRefCandidates(constant, nesting);
  if (candidates.length > 0) {
    return { text: constant.text, candidates };
  }
  const built = constructedClassOf(first, facts);
  const builtCandidates =
    built === null ? [] : constantRefCandidates(built, []);
  // `raise klass.new` builds an instance of whatever `klass` is, which isn't a class named "klass".
  return built === null || builtCandidates.length === 0
    ? null
    : { text: built.text, candidates: builtCandidates };
}

/** The class an expression builds, `NotAllowed.new(...)` written there or reached through the facts from a name or a call. */
export function constructedClassOf(
  node: RbNode,
  facts: Database | undefined,
): RbNode | null {
  const direct = constructedClass(node);
  if (direct !== null) {
    return direct;
  }
  const written = facts === undefined ? null : writtenNodeOf(node, facts);
  return written === null || written.id === node.id
    ? null
    : constructedClass(written);
}

/** The class in `NotAllowed.new(...)`, or null for any other expression. */
export function constructedClass(node: RbNode): RbNode | null {
  if (node.type !== "call" || field(node, "method")?.text !== "new") {
    return null;
  }
  return field(node, "receiver");
}
