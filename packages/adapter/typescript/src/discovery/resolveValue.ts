/**
 * What a value at a discovery site turns out to be, whether it was
 * written out there or referred to by name.
 *
 * A recognizer reading an argument, a property or a loop's iterable is
 * asking one of two things: which function is this, and which object is
 * this. The resolution store settles both over the fact layer, which
 * follows a name through a property read, an array element, an alias, an
 * import and a barrel. A recognizer that reads the syntax at the
 * position instead sees an identifier and gets no further.
 */

import { Node } from "ts-morph";

import { lastValueWins } from "@suss/extractor";
import {
  constantOf,
  force,
  literalOf,
  literalsOf,
  scalarOf,
  takenOverUnread,
} from "@suss/values";

import { factKeyOf, loadsProjectFile } from "../facts/extract.js";
import { evaluatedValue } from "../values/evaluator.js";
import { propertyNameOf } from "../walk/propertyName.js";
import { peelValue } from "../walk/unwrap.js";
import { toFunctionRoot } from "./shared.js";

export { propertyNameOf } from "../walk/propertyName.js";

import type { LibraryStatusConstants } from "@suss/extractor";
import type {
  ArrayLiteralExpression,
  CallExpression,
  ObjectLiteralElementLike,
  ObjectLiteralExpression,
  SpreadAssignment,
} from "ts-morph";
import type { FunctionRoot } from "../conditions.js";
import type { ResolutionStore } from "../facts/store.js";

/**
 * Whether a value is a name rather than something written out where it
 * is used. A route's path argument is a string, and asking the fact
 * layer about that pulls in the file's import closure to produce a null
 * that was never in doubt.
 */
export function couldNameAValue(value: Node): boolean {
  return (
    Node.isIdentifier(value) ||
    Node.isPropertyAccessExpression(value) ||
    Node.isElementAccessExpression(value) ||
    Node.isCallExpression(value)
  );
}

/**
 * The expression a property of an object literal or a field of a class
 * is set to, when it has one. A shorthand property is set to whatever
 * its name refers to, so the name node is the expression.
 */
export function propertyValueOf(property: Node): Node | null {
  if (
    Node.isPropertyAssignment(property) ||
    Node.isPropertyDeclaration(property)
  ) {
    return property.getInitializer() ?? null;
  }

  if (Node.isShorthandPropertyAssignment(property)) {
    return property.getNameNode();
  }
  return null;
}

/**
 * What a chain of keys reads out of a value, going through each object
 * literal on the way. Null when one isn't written out, or when a spread
 * or a computed key after the property may replace it.
 */
export function valueWrittenAt(
  value: Node,
  path: readonly string[],
): Node | null {
  const [key, ...rest] = path;
  if (key === undefined) {
    return value;
  }
  const object = peelValue(value);
  if (!Node.isObjectLiteralExpression(object)) {
    return null;
  }
  const properties = object.getProperties();
  const names = properties.map(propertyNameOf);
  const at = names.lastIndexOf(key);
  const property = properties[at];
  const written =
    property === undefined || at < names.lastIndexOf(null)
      ? null
      : propertyValueOf(property);
  return written === null ? null : valueWrittenAt(written, rest);
}

/**
 * The function this value is, whether it was written out here or
 * referred to by name.
 *
 * A value the rules can reach two different functions from returns null,
 * because picking one would report a boundary's behaviour from a
 * function that may not be the one that runs. So does a handler that
 * arrives as a parameter, which nothing here can follow.
 */
export function functionValueOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): FunctionRoot | null {
  return functionValuesOf([value], resolution).get(value) ?? null;
}

/**
 * `functionValueOf` for several values, asked of the store as one
 * question, which costs one derivation rather than one per value.
 */
export function functionValuesOf(
  values: readonly Node[],
  resolution: ResolutionStore | undefined,
): Map<Node, FunctionRoot | null> {
  const found = new Map<Node, FunctionRoot | null>();
  const asked: Node[] = [];
  for (const value of values) {
    const written = factKeyOf(value);
    const here = toFunctionRoot(written);
    if (
      here !== null ||
      resolution === undefined ||
      !couldNameAValue(written)
    ) {
      found.set(value, here);
      continue;
    }
    asked.push(value);
  }
  if (resolution === undefined || asked.length === 0) {
    return found;
  }
  // A pack's unwrapping answer wins; only then is a call, or a name
  // written as one, what its factory returns.
  for (const [value, resolved] of resolution.resolveCalledFunctions(asked)) {
    found.set(value, resolved === null ? null : toFunctionRoot(resolved));
  }
  return found;
}

/**
 * The function a property of an object literal or a field of a class is
 * set to. A method written there is that function; a property set to a
 * name or a call is followed the way `functionValueOf` follows any value.
 */
export function propertyFunctionOf(
  property: Node,
  resolution: ResolutionStore | undefined,
): FunctionRoot | null {
  if (Node.isMethodDeclaration(property)) {
    return property;
  }
  const held = propertyValueOf(property);
  return held === null ? null : functionValueOf(held, resolution);
}

/**
 * The object literal this value is: written out here, named, or returned
 * by the project function the value calls.
 */
export function objectLiteralOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): ObjectLiteralExpression | null {
  const literal = literalValueOf(
    value,
    resolution,
    (node): node is ObjectLiteralExpression =>
      Node.isObjectLiteralExpression(node),
  );
  if (literal !== null) {
    return literal;
  }
  const returned = writtenNodeOf(value, resolution);
  return returned !== null && Node.isObjectLiteralExpression(returned)
    ? returned
    : null;
}

/**
 * The properties an object literal has once it is built, with a spread
 * replaced by the properties of whatever it spreads.
 *
 * A name written twice, `{ ...base, label }` where `base` sets `label`
 * too, keeps the place it was first written at and takes the property
 * written last, as JavaScript does. A spread is a name in property
 * position, so it is the same question `objectLiteralOf` settles. A
 * spread of something the rules cannot reach an object from contributes
 * nothing here, and `unreadSpreadsOf` lists it. An object that spreads
 * its way back into itself adds nothing the second time.
 */
export function propertiesOf(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
): ObjectLiteralElementLike[] {
  return lastValueWins(
    propertiesReached(object, resolution, new Set())
      .filter((property) => !Node.isSpreadAssignment(property))
      .map((property) => ({ key: propertyNameOf(property), property })),
  ).map(({ property }) => property);
}

/** The spreads `propertiesOf` leaves out of an object, because suss couldn't tell what they spread. */
export function unreadSpreadsOf(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
): SpreadAssignment[] {
  return propertiesReached(object, resolution, new Set()).filter(
    Node.isSpreadAssignment,
  );
}

/** The literal, and each one that it spreads, or that those spread. */
export function literalsSpreadInto(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
  within: ReadonlySet<ObjectLiteralExpression> = new Set(),
): ObjectLiteralExpression[] {
  if (within.has(object)) {
    return [];
  }
  const inside = new Set(within).add(object);
  const spread = object
    .getProperties()
    .filter(Node.isSpreadAssignment)
    .flatMap((one) => objectLiteralOf(one.getExpression(), resolution) ?? []);
  return [
    object,
    ...spread.flatMap((one) => literalsSpreadInto(one, resolution, inside)),
  ];
}

/**
 * What an object literal is written with: the values it spreads, and the
 * properties of its own. A reader that follows each spread further than
 * `objectLiteralOf` does asks this.
 */
export function writtenInObject(object: ObjectLiteralExpression): {
  spreads: Node[];
  properties: ObjectLiteralElementLike[];
} {
  const written = object.getProperties();
  return {
    spreads: written
      .filter(Node.isSpreadAssignment)
      .map((one) => one.getExpression()),
    properties: written.filter((one) => !Node.isSpreadAssignment(one)),
  };
}

/** Every property written into the object, with a spread left as it is when nothing says what it spreads. */
function propertiesReached(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
  within: ReadonlySet<ObjectLiteralExpression>,
): ObjectLiteralElementLike[] {
  if (within.has(object)) {
    return [];
  }
  const inside = new Set(within).add(object);

  return object.getProperties().flatMap((property) => {
    if (!Node.isSpreadAssignment(property)) {
      return [property];
    }
    const spread = objectLiteralOf(property.getExpression(), resolution);
    return spread === null
      ? [property]
      : propertiesReached(spread, resolution, inside);
  });
}

/**
 * The name a property is set under once the object is built. A computed
 * key, `{ [ROUTE]: handler }`, is the string its expression comes to,
 * and null when that does not settle to one string.
 */
export function propertyKeyOf(
  property: Node,
  resolution: ResolutionStore | undefined,
): string | null {
  const name =
    Node.isPropertyAssignment(property) || Node.isMethodDeclaration(property)
      ? property.getNameNode()
      : null;
  if (name !== null && Node.isComputedPropertyName(name)) {
    return stringValueOf(name.getExpression(), resolution);
  }
  return propertyNameOf(property);
}

/** A function an object hands over, and the property it is set under. */
export interface HeldFunction {
  /** The name it is set under, or null for a computed key that does not settle. */
  key: string | null;
  property: ObjectLiteralElementLike;
  func: FunctionRoot;
}

/**
 * The functions an object literal hands over once it is built: a method
 * written into it, a property set to a function or to a name for one,
 * a shorthand property, and whatever a spread brings in. A key written
 * twice keeps the function set last, as JavaScript does. The values are
 * asked of the store as one question.
 */
export function heldFunctionsOf(
  object: ObjectLiteralExpression,
  resolution: ResolutionStore | undefined,
): HeldFunction[] {
  const properties = lastValueWins(
    propertiesOf(object, resolution).map((property) => ({
      key: propertyKeyOf(property, resolution),
      property,
    })),
  );
  const values = properties.flatMap(({ property }) => {
    const value = propertyValueOf(property);
    return value === null ? [] : [value];
  });
  const resolved = functionValuesOf(values, resolution);
  return properties.flatMap(({ key, property }) => {
    const func = heldFunction(property, resolved);
    return func === null ? [] : [{ key, property, func }];
  });
}

/** A method is the function itself. Any other property is set to a value, and `resolved` says which function that is. */
function heldFunction(
  property: ObjectLiteralElementLike,
  resolved: ReadonlyMap<Node, FunctionRoot | null>,
): FunctionRoot | null {
  if (Node.isMethodDeclaration(property)) {
    return property;
  }
  const value = propertyValueOf(property);
  return value === null ? null : (resolved.get(value) ?? null);
}

/** The property an object has under one name, as `propertiesOf` reads it, or null. */
export function propertyNamed(
  object: ObjectLiteralExpression,
  name: string,
  resolution: ResolutionStore | undefined,
): ObjectLiteralElementLike | null {
  return (
    propertiesOf(object, resolution).find(
      (property) => propertyNameOf(property) === name,
    ) ?? null
  );
}

/**
 * What an object sets one named property to, with a spread walked and
 * a shorthand giving back the name it forwards. Null when nothing in
 * the object sets that name.
 */
export function propertyOf(
  object: ObjectLiteralExpression,
  name: string,
  resolution: ResolutionStore | undefined,
): Node | null {
  const property = propertyNamed(object, name, resolution);
  return property === null ? null : propertyValueOf(property);
}

/**
 * The expression `value` comes down to, whatever kind of expression that
 * turns out to be, whether it was a name or written out where it is
 * used. A mount call's target argument is sometimes a call or `new`
 * expression right there (`app.use("/x", Router())`) and sometimes a
 * name imported from wherever the sub-router is declared. A caller
 * comparing that against another value's creation site does not care
 * which.
 */
export function writtenNodeOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): Node | null {
  return writtenNodesOf([value], resolution).get(value) ?? null;
}

/**
 * `writtenNodeOf` for several values, asked of the store in at most
 * three questions however many values there are: what each name is
 * written as, which callees resolve, and what those calls return.
 */
export function writtenNodesOf(
  values: readonly Node[],
  resolution: ResolutionStore | undefined,
): Map<Node, Node | null> {
  const found = new Map<Node, Node | null>();
  const names = new Map<Node, Node>();
  const calls = new Map<Node, CallExpression>();
  for (const value of values) {
    const written = factKeyOf(value);
    if (Node.isNewExpression(written)) {
      found.set(value, written);
      continue;
    }
    // `require("./router")` comes to what that file exports, as a name does.
    if (Node.isCallExpression(written) && !loadsProjectFile(written)) {
      calls.set(value, written);
      continue;
    }
    if (resolution === undefined || !couldNameAValue(written)) {
      found.set(value, null);
      continue;
    }
    names.set(value, written);
  }

  if (resolution !== undefined && names.size > 0) {
    const resolved = resolution.resolveWrittenValues([...names.values()]);
    for (const [value, name] of names) {
      const one = resolved.get(name) ?? null;
      if (one !== null && Node.isCallExpression(one)) {
        calls.set(value, one);
      } else {
        found.set(value, one);
      }
    }
  }

  const throughCalls = writtenThroughCalls([...calls.values()], resolution);
  for (const [value, call] of calls) {
    found.set(value, throughCalls.get(call) ?? call);
  }
  return found;
}

/**
 * Each call's own construction, or what its callee's return value is
 * written as when the callee is a project function. A name bound to
 * `client()` and `client()` itself both land here, so a wrapper called
 * through a variable resolves the same way as one called directly.
 */
function writtenThroughCalls(
  calls: readonly CallExpression[],
  resolution: ResolutionStore | undefined,
): Map<CallExpression, Node> {
  const found = new Map<CallExpression, Node>(
    calls.map((call) => [call, call]),
  );
  if (resolution === undefined || calls.length === 0) {
    return found;
  }
  const callees = resolution.resolveCallables(
    calls.map((call) => call.getExpression()),
  );
  const intoProject = calls.filter(
    (call) => callees.get(call.getExpression()) !== null,
  );
  if (intoProject.length === 0) {
    return found;
  }
  const returned = resolution.resolveWrittenValues(intoProject);
  for (const call of intoProject) {
    const resolved = returned.get(call) ?? null;
    if (resolved !== null) {
      found.set(call, resolved);
    }
  }
  return found;
}

/**
 * The string this value comes to, with every name the evaluator can
 * follow folded in. Null rather than the empty string when the value
 * does not settle to one string, so a caller can tell "stated as
 * empty" from "could not read" (#123).
 */
export function stringValueOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): string | null {
  return literalOf(evaluatedValue(value, resolution));
}

/**
 * `stringValueOf`, and whether that string is only a fallback's default
 * taken over a value that did not read, as `""` is in
 * `process.env.BASE ?? ""`. The deployment may set the value to anything.
 */
export function stringReadOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): { text: string | null; defaulted: boolean } {
  const evaluated = evaluatedValue(value, resolution);
  return { text: literalOf(evaluated), defaulted: takenOverUnread(evaluated) };
}

/**
 * The library exports this value is, each as its path from the module
 * (`HttpStatus.NO_CONTENT`). A member read is looked up as a member of
 * the export it reads, so this still works when the library is not
 * installed and its declarations cannot say what the member is.
 */
export function libraryExportPathsOf(
  value: Node,
  modules: string[],
  resolution: ResolutionStore | undefined,
): string[] {
  if (resolution === undefined || modules.length === 0) {
    return [];
  }
  const written = writtenNodeOf(value, resolution) ?? value;
  const [asked, member] = Node.isPropertyAccessExpression(written)
    ? [written.getExpression(), [written.getName()]]
    : [written, []];
  return resolution
    .importOriginsOf(asked, modules)
    .map((origin) => [...origin.path, ...member].join("."));
}

/**
 * The number a library constant is equal to, when the value is one of the
 * library's exports the pack lists.
 */
export function libraryConstantOf(
  value: Node,
  { modules, values }: LibraryStatusConstants,
  resolution: ResolutionStore | undefined,
): number | null {
  const listed = libraryExportPathsOf(value, modules, resolution).find(
    (path) => values[path] !== undefined,
  );
  return listed === undefined ? null : values[listed];
}

/** The one string, number or boolean this value comes to, or null when it does not settle to one. */
export function scalarValueOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): string | number | boolean | null {
  return scalarOf(evaluatedValue(value, resolution));
}

/** The number this value comes to, or null when it does not settle to one. */
export function numberValueOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): number | null {
  const settled = constantOf(evaluatedValue(value, resolution));
  return typeof settled === "number" && Number.isFinite(settled)
    ? settled
    : null;
}

/**
 * Every string this value can come to, when the evaluator settles it to
 * a few: a template over a string literal union, or a name two branches
 * set. Null when part of it could be anything, or past `cap` strings.
 */
export function stringValuesOf(
  value: Node,
  resolution: ResolutionStore | undefined,
  cap: number,
): readonly string[] | null {
  return literalsOf(evaluatedValue(value, resolution), cap);
}

/**
 * The string a named property of an object is set to, with the object
 * and the value each read through whatever name they were given.
 * `fetch(url, { method })`, `fetch(url, opts)` and `{ ...base, method }`
 * are all read here. Null when the property is absent or not a string.
 */
export function stringPropertyOf(
  object: Node,
  name: string,
  resolution: ResolutionStore | undefined,
  site?: string,
): string | null {
  const record = evaluatedValue(object, resolution, site);
  if (record.kind !== "record") {
    return null;
  }
  const field = record.fields.get(name);
  return field === undefined ? null : literalOf(force(field.value));
}

/** The array literal this value is, written out here or named. */
export function arrayLiteralOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): ArrayLiteralExpression | null {
  return literalValueOf(
    value,
    resolution,
    (node): node is ArrayLiteralExpression =>
      Node.isArrayLiteralExpression(node),
  );
}

/** The elements of the array literal this value is, or null when it is no array literal. */
export function arrayElementsOf(
  value: Node,
  resolution: ResolutionStore | undefined,
): Node[] | null {
  return arrayLiteralOf(value, resolution)?.getElements() ?? null;
}

function literalValueOf<T extends Node>(
  value: Node,
  resolution: ResolutionStore | undefined,
  isWanted: (node: Node) => node is T,
): T | null {
  const written = factKeyOf(value);
  if (isWanted(written)) {
    return written;
  }
  if (resolution === undefined || !couldNameAValue(written)) {
    return null;
  }
  const resolved = resolution.resolveObject(written);
  return resolved !== null && isWanted(resolved) ? resolved : null;
}
