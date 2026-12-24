// registrationLoop.ts (discovery handler): expand a `for-of` loop
// over a literal array of route specs into N virtual registrations.
//
// Recognized shape:
//
//   const routes = [
//     { method: "get", path: "/users", handler: getUsers },
//     ...
//   ];
//   for (const r of routes) app[r.method](r.path, r.handler);
//
// The iterable and each element's handler are asked of the fact
// layer, so an array of routes shared between modules reads the same
// as one written above the loop. Each element must be an object
// whose `method` and `path` settle to strings, written out, as a
// shorthand property, or brought in by a spread.
//
// Body filter: the loop body must reference the loop variable in
// at least one CallExpression. Filters out unrelated loops without
// requiring the body's exact shape.

import { type ForOfStatement, Node, type SourceFile } from "ts-morph";

import {
  registrationSubjectsOf,
  storeCanFindSubjects,
  subjectNodeFor,
} from "./registrationCall.js";
import {
  arrayLiteralOf,
  objectLiteralOf,
  propertyFunctionOf,
  propertyNamed,
  propertyNameOf,
  propertyOf,
  propertyValueOf,
  stringValueOf,
} from "./resolveValue.js";

import type { DiscoveryPattern } from "@suss/extractor";
import type { ObjectLiteralExpression } from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { LocalDeclaration } from "../facts/assignments.js";
import type { ResolutionStore } from "../facts/store.js";
import type { RegistrationSubjects } from "./registrationCall.js";
import type { DiscoveredUnit } from "./shared.js";

type LoopMatch = Extract<
  DiscoveryPattern["match"],
  { type: "registrationLoop" }
>;

type Receiver = NonNullable<LoopMatch["receiver"]>;

/**
 * What a loop has to register on, and the routables this file's own
 * syntax names. Null when the pattern declares no receiver and any
 * subject is accepted.
 */
interface ReceiverGuard {
  receiver: Receiver;
  routables: RegistrationSubjects;
}

export function discoverRegistrationLoops(
  sourceFile: SourceFile,
  match: LoopMatch,
  kind: string,
  resolution?: ResolutionStore,
): DiscoveredUnit[] {
  const results: DiscoveredUnit[] = [];

  const guard = receiverGuard(sourceFile, match.receiver, resolution);
  if (
    guard !== null &&
    guard.routables.size === 0 &&
    !storeCanFindSubjects(sourceFile, guard.receiver, resolution)
  ) {
    // The pack asked for a receiver, this file constructs none, and it
    // never mentions the library, so no loop in it registers routes.
    return results;
  }

  sourceFile.forEachDescendant((node) => {
    if (!Node.isForOfStatement(node)) {
      return;
    }
    const expanded = tryExpandLoop(node, match, kind, resolution, guard);
    if (expanded !== null) {
      results.push(...expanded);
    }
  });

  return results;
}

/**
 * The receiver declaration together with the variables it picks out in
 * this file, merged over every name the library builds a routable under.
 */
function receiverGuard(
  sourceFile: SourceFile,
  receiver: Receiver | undefined,
  resolution: ResolutionStore | undefined,
): ReceiverGuard | null {
  if (receiver === undefined) {
    return null;
  }
  const routables = new Map<LocalDeclaration, Node>();
  for (const importName of receiver.importNames) {
    for (const [declaration, node] of registrationSubjectsOf(
      sourceFile,
      receiver.importModule,
      importName,
      resolution,
    )) {
      routables.set(declaration, node);
    }
  }
  return { receiver, routables };
}

function tryExpandLoop(
  loop: ForOfStatement,
  match: LoopMatch,
  kind: string,
  resolution: ResolutionStore | undefined,
  guard: ReceiverGuard | null,
): DiscoveredUnit[] | null {
  const loopVar = loopVariableName(loop);
  if (loopVar === null) {
    return null;
  }
  if (!bodyReferencesLoopVar(loop, loopVar)) {
    return null;
  }
  if (guard !== null && !bodyCallsOnRoutable(loop, guard, resolution)) {
    // A loop over objects with the right keys that never touches the
    // routable registers nothing, and expanding it would report routes
    // the server does not serve.
    return null;
  }
  const arrayLit = arrayLiteralOf(loop.getExpression(), resolution);
  if (arrayLit === null) {
    return null;
  }

  const out: DiscoveredUnit[] = [];
  for (const element of arrayLit.getElements()) {
    const spec = objectLiteralOf(element, resolution);
    if (spec === null) {
      continue;
    }
    const route = readRouteSpec(spec, match.elementShape, resolution);
    if (route === null) {
      continue;
    }
    out.push({
      func: route.handler,
      kind,
      name: route.handlerName,
      routeInfo: { method: route.method.toUpperCase(), path: route.path },
    });
  }
  return out.length > 0 ? out : null;
}

function loopVariableName(loop: ForOfStatement): string | null {
  const initializer = loop.getInitializer();
  if (Node.isVariableDeclarationList(initializer)) {
    const decls = initializer.getDeclarations();
    if (decls.length !== 1) {
      return null;
    }
    const nameNode = decls[0]?.getNameNode();
    if (nameNode !== undefined && Node.isIdentifier(nameNode)) {
      return nameNode.getText();
    }
  }
  return null;
}

function bodyReferencesLoopVar(loop: ForOfStatement, name: string): boolean {
  const body = loop.getStatement();
  let referenced = false;
  body.forEachDescendant((node) => {
    if (referenced) {
      return;
    }
    if (!Node.isCallExpression(node)) {
      return;
    }
    node.forEachDescendant((inner) => {
      if (referenced) {
        return;
      }
      if (Node.isIdentifier(inner) && inner.getText() === name) {
        referenced = true;
      }
    });
  });
  return referenced;
}

/**
 * Whether the body calls a method on a routable, through a property
 * (`app.get(...)`) or an element access (`app[r.method](...)`). A
 * receiver this file's own syntax does not name goes to the store, the
 * same question route discovery asks, so a loop inside a helper the app
 * was passed to is read and a loop over anything else is not.
 */
function bodyCallsOnRoutable(
  loop: ForOfStatement,
  guard: ReceiverGuard,
  resolution: ResolutionStore | undefined,
): boolean {
  let found = false;
  loop.getStatement().forEachDescendant((node) => {
    if (found || !Node.isCallExpression(node)) {
      return;
    }
    const callee = node.getExpression();
    if (
      !Node.isPropertyAccessExpression(callee) &&
      !Node.isElementAccessExpression(callee)
    ) {
      return;
    }
    const subject = callee.getExpression();
    found = guard.receiver.importNames.some(
      (importName) =>
        subjectNodeFor(
          subject,
          guard.routables,
          { importModule: guard.receiver.importModule, importName },
          resolution,
        ) !== undefined,
    );
  });
  return found;
}

function readRouteSpec(
  element: ObjectLiteralExpression,
  shape: LoopMatch["elementShape"],
  resolution: ResolutionStore | undefined,
): {
  method: string;
  path: string;
  handler: FunctionRoot;
  handlerName: string;
} | null {
  const method = stringUnder(element, shape.methodKey, resolution);
  const path = stringUnder(element, shape.pathKey, resolution);
  const handler = propertyNamed(element, shape.handlerKey, resolution);
  const func =
    handler === null ? null : propertyFunctionOf(handler, resolution);
  if (method === null || path === null || handler === null || func === null) {
    return null;
  }
  return { method, path, handler: func, handlerName: handlerName(handler) };
}

/** The string an element sets one of its keys to, written out, shorthand or spread in. */
function stringUnder(
  element: ObjectLiteralExpression,
  key: string,
  resolution: ResolutionStore | undefined,
): string | null {
  const value = propertyOf(element, key, resolution);
  return value === null ? null : stringValueOf(value, resolution);
}

/**
 * What to call the handler an element is. A name is used where
 * there is one; a function written out in the array has none, and the
 * kind is what the unit has carried there since this handler was
 * written. A method is called by its key.
 */
function handlerName(property: Node): string {
  const value = propertyValueOf(property);
  if (value === null) {
    return propertyNameOf(property) ?? property.getKindName();
  }
  return Node.isIdentifier(value) ? value.getText() : value.getKindName();
}
