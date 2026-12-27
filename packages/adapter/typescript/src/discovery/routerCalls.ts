/**
 * Which router a value is, when a project function makes it. Every other
 * reader identifies a router by the `Router()` that creates it, and a
 * function called twice has only one of those. The project's calls that
 * a value came through tell the two routers apart.
 */

import { Node, SyntaxKind } from "ts-morph";

import { symbolOf } from "../checkerMemo.js";
import { declaresALocal, readsMayDiffer } from "../facts/assignments.js";
import { factKeyOf, nodeId } from "../facts/extract.js";
import { resolveAliasedSymbol } from "../moduleExports.js";
import { createPerFileCache } from "../perFileCache.js";
import { requiredModule } from "./packageValues.js";
import { findEnclosingFunction } from "./shared.js";

import type { ResolutionStore } from "../facts/store.js";

/**
 * The project's calls that made a router, nearest first, by node id. A
 * `new` of a project class counts as one. Empty for a value inside the
 * code that makes the router, and for a router the program makes once.
 */
export type RouterCalls = readonly string[];

/**
 * The calls that made the router `value` is, back to `construction`, or
 * null when suss couldn't follow it all the way. A call that returns a
 * router made somewhere else, as a getter does, isn't one of them.
 */
export function callsBehind(
  value: Node,
  construction: Node,
  resolution: ResolutionStore | undefined,
): RouterCalls | null {
  const maker = codeMaking(construction);
  if (maker === null) {
    return [];
  }

  if (isInside(value, maker)) {
    return runsForEach(value, maker, new Set()) ? [] : null;
  }

  return followed(value, { construction, maker, resolution, seen: new Set() });
}

interface Following {
  construction: Node;
  /** The code that makes a router each time it runs. */
  maker: Node;
  resolution: ResolutionStore | undefined;
  seen: Set<Node>;
}

function followed(value: Node, following: Following): RouterCalls | null {
  const { construction, maker, resolution, seen } = following;
  if (isInside(value, maker)) {
    return [];
  }

  if (seen.has(value)) {
    return null;
  }

  seen.add(value);
  const written = writtenAs(value, resolution);
  if (written === construction) {
    return throughObject(value, following);
  }

  const { from, func } = returnedBy(written, resolution);
  if (from === null || written === null) {
    return null;
  }

  if (func !== maker && isInside(func, maker)) {
    return throughMethod(written, following);
  }

  const rest = followed(from, following);
  if (rest !== null && isInside(from, func)) {
    return [nodeId(written), ...rest];
  }

  // The store went past the call that made the router, so it isn't known.
  return rest?.length === 0 ? null : rest;
}

/**
 * The calls behind a router that a method or a returned closure gives
 * back, which is the router of the object it is called on.
 */
function throughMethod(call: Node, following: Following): RouterCalls | null {
  const callee = Node.isCallExpression(call) ? call.getExpression() : undefined;
  return Node.isPropertyAccessExpression(callee)
    ? objectMadeBy(callee.getExpression(), following)
    : null;
}

/**
 * The calls behind a router read off an object, as in `made.router` or
 * `const { router } = make()`. The store goes from there to the
 * `Router()` without saying which object it was.
 */
function throughObject(value: Node, following: Following): RouterCalls | null {
  const read = factKeyOf(value);
  if (Node.isPropertyAccessExpression(read)) {
    return objectMadeBy(read.getExpression(), following);
  }

  const declared = declarationOf(read);
  if (
    declared !== undefined &&
    declaresALocal(declared) &&
    readsMayDiffer(declared)
  ) {
    const here = following.resolution?.valueAtRead(read) ?? null;
    return here === null ? null : followed(here, following);
  }

  if (Node.isBindingElement(declared)) {
    const taken = declared.getFirstAncestor(Node.isVariableDeclaration);
    const from = taken?.getInitializer();
    return from === undefined ? null : objectMadeBy(from, following);
  }

  if (Node.isExportAssignment(declared)) {
    return followed(declared.getExpression(), following);
  }

  const written = Node.isVariableDeclaration(declared)
    ? declared.getInitializer()
    : undefined;
  return written === undefined ? null : followed(written, following);
}

function objectMadeBy(
  object: Node,
  { maker, resolution }: Following,
): RouterCalls | null {
  if (isInside(object, maker)) {
    return [];
  }

  const made = writtenAs(object, resolution);
  return made !== null && isInside(maker, runBy(made, resolution))
    ? [nodeId(made)]
    : null;
}

/** The function or the class that makes a router each time it runs, or null when the program makes it once. */
function codeMaking(construction: Node): Node | null {
  const field = construction.getParentIfKind(SyntaxKind.PropertyDeclaration);
  if (field !== undefined) {
    return field.isStatic() ? null : field.getParent();
  }

  const maker = findEnclosingFunction(construction);
  const assigned = construction.getParent();
  if (maker === null || !Node.isBinaryExpression(assigned)) {
    return maker;
  }

  const kept = assigned.getLeft();
  if (Node.isPropertyAccessExpression(kept)) {
    const onThis = Node.isThisExpression(kept.getExpression());
    return (
      (onThis ? maker.getFirstAncestor(Node.isClassDeclaration) : null) ?? maker
    );
  }

  const declared = declarationOf(kept);
  return declared === undefined || isInside(declared, maker) ? maker : null;
}

function isInside(node: Node | null, code: Node | null): boolean {
  return (
    node !== null &&
    code !== null &&
    (node === code || node.getAncestors().includes(code))
  );
}

/**
 * Whether the code at `node` runs for every router `maker` makes. In a
 * class that is the constructor and the fields. A method, or a function
 * written inside the maker, runs for each only when code that does calls
 * it, or passes it to a call as in `paths.forEach(add)`.
 */
function runsForEach(node: Node, maker: Node, seen: Set<Node>): boolean {
  const func = findEnclosingFunction(node);
  const accessor =
    node.getFirstAncestorByKind(SyntaxKind.GetAccessor) ??
    node.getFirstAncestorByKind(SyntaxKind.SetAccessor);
  if (accessor !== undefined && isInside(accessor, func ?? maker)) {
    return false;
  }

  if (func === null || !isInside(func, maker) || func === maker) {
    return true;
  }

  if (Node.isConstructorDeclaration(func) && func.getParent() === maker) {
    return true;
  }

  if (seen.has(func)) {
    return false;
  }

  seen.add(func);
  if (isCalledOrPassed(func)) {
    return runsForEach(func, maker, seen);
  }

  const kept = func.getParent();
  const named =
    Node.isVariableDeclaration(kept) || Node.isPropertyDeclaration(kept)
      ? kept
      : func;
  const name = Node.hasName(named) ? named.getName() : undefined;
  return (calledIn(maker).get(name ?? "") ?? []).some(
    (one) => declarationOf(one) === named && runsForEach(one, maker, seen),
  );
}

const calledByMaker = createPerFileCache<Map<Node, Map<string, Node[]>>>();

/** The names a maker calls or passes to a call, by their text. Every route in it asks, so it is read once. */
function calledIn(maker: Node): ReadonlyMap<string, readonly Node[]> {
  const file = maker.getSourceFile();
  const byMaker = calledByMaker.get(file) ?? new Map();
  calledByMaker.set(file, byMaker);
  const known = byMaker.get(maker);
  if (known !== undefined) {
    return known;
  }

  const byName = new Map<string, Node[]>();
  for (const one of maker.getDescendantsOfKind(SyntaxKind.Identifier)) {
    if (isCalledOrPassed(usedAs(one))) {
      const alike = byName.get(one.getText()) ?? [];
      alike.push(one);
      byName.set(one.getText(), alike);
    }
  }
  byMaker.set(maker, byName);
  return byName;
}

/** The whole expression a name is used in, `this.add` for `add`. */
function usedAs(name: Node): Node {
  const parent = name.getParent();
  return Node.isPropertyAccessExpression(parent) &&
    parent.getNameNode() === name
    ? parent
    : name;
}

/** Whether `value` is what a call runs, or one of its arguments. */
function isCalledOrPassed(value: Node): boolean {
  const parent = value.getParent();
  return Node.isParenthesizedExpression(parent)
    ? isCalledOrPassed(parent)
    : Node.isCallExpression(parent) || Node.isNewExpression(parent);
}

/** The one declaration of a name, in the file an import takes it from. */
function declarationOf(name: Node): Node | undefined {
  const symbol = symbolOf(name);
  const [only, ...others] =
    (symbol && (resolveAliasedSymbol(symbol) ?? symbol))?.getDeclarations() ??
    [];
  return others.length === 0 ? only : undefined;
}

/**
 * Whether two values that come from one `Router()` may be the same
 * router. They are when one came through the call the other starts at.
 * A value inside the code that makes the router is every router it
 * makes, and one suss couldn't follow may be any of them.
 */
export function mayBeOneRouter(
  one: RouterCalls | null,
  other: RouterCalls | null,
): boolean {
  if (one === null || other === null) {
    return true;
  }

  const [first] = one;
  const [second] = other;
  return (
    first === undefined ||
    second === undefined ||
    other.includes(first) ||
    one.includes(second)
  );
}

/** In place of the calls in the key of a router suss couldn't follow. */
const NOT_FOLLOWED = "?";

/** One id per router: the `Router()`, with the calls that made it when there are any. */
export function routerKey(id: string, calls: RouterCalls | null): string {
  return [id, ...(calls ?? [NOT_FOLLOWED])].join("\n");
}

export function readRouterKey(key: string): {
  id: string;
  calls: RouterCalls | null;
} {
  const [id = "", ...calls] = key.split("\n");
  return { id, calls: calls[0] === NOT_FOLLOWED ? null : calls };
}

function writtenAs(
  value: Node,
  resolution: ResolutionStore | undefined,
): Node | null {
  const written = factKeyOf(value);
  const makes =
    Node.isNewExpression(written) ||
    (Node.isCallExpression(written) && requiredModule(written) === null);
  return makes ? written : (resolution?.resolveWrittenStep(written) ?? null);
}

/** The project function a call runs, or the class a `new` builds. */
function runBy(
  call: Node,
  resolution: ResolutionStore | undefined,
): Node | null {
  if (Node.isNewExpression(call)) {
    return declarationOf(call.getExpression()) ?? null;
  }

  return resolution !== undefined && Node.isCallExpression(call)
    ? resolution.resolveCallable(call.getExpression())
    : null;
}

/** The project function a call runs, and the value it returns when there is only one. */
function returnedBy(
  call: Node | null,
  resolution: ResolutionStore | undefined,
): { from: Node | null; func: Node | null } {
  const func = call === null ? null : runBy(call, resolution);
  if (resolution === undefined || call === null || func === null) {
    return { from: null, func };
  }

  // One function at a time, so that every call on the way is listed.
  const written = resolution.resolveWrittenStep(call);
  return { from: written === call ? null : written, func };
}
