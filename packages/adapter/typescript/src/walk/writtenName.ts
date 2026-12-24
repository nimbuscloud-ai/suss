/**
 * What a function goes by, read from the function and where it's written.
 *
 * A unit's id has its name in it, so two runs over the same function have to
 * agree on the name. The calls that reach a function can't give it one: the
 * first call is a different one as soon as somebody adds a call in an earlier
 * file, and then every caller's summary refers to a new id. A function goes by
 * the variable, key or field it's set to, or else by its own name. One with
 * neither goes by the nearest variable or key around it, and by the name of
 * the function around it with `<anon>` added when that comes first.
 */

import { Node, SyntaxKind } from "ts-morph";

import { FUNCTION_ROOT_KINDS, isFunctionRoot } from "../discovery/shared.js";
import { createPerFileCache } from "../perFileCache.js";
import { keyNameOf, memberNameOf } from "./propertyName.js";
import { forEachDescendantOfKinds } from "./rawDescent.js";
import { climbSyntax } from "./unwrap.js";

import type {
  BinaryExpression,
  PropertyAssignment,
  SourceFile,
} from "ts-morph";
import type { FunctionRoot } from "../conditions.js";

export const NO_NAME = "<anon>";

/** What a default export with no name goes by, as `export default () => 1` does. */
const DEFAULT_EXPORT = "default";

type NameGiven = (around: Node) => string | null;

export function writtenNameOf(func: FunctionRoot): string {
  return nameOf(func, nameGivenBy);
}

/**
 * What a unit goes by when a pack finds it through a call written in `func`,
 * such as a request or a query. Null for a callback with no name anywhere
 * around it, as in a test case. The number after `<anon>.<anon>` counts every
 * callback in the file, so a new test case would change the ids below it.
 *
 * An entry in a table goes by its key alone here, as `load` in
 * `const api = { load: () => fetch("/orders") }`. That's what the ids of
 * these units have always had.
 */
export function callerNameOf(func: FunctionRoot): string | null {
  const name = nameOf(func, callerNameGivenBy);
  return name.split(".").every((part) => part === NO_NAME) ? null : name;
}

function callerNameGivenBy(around: Node): string | null {
  return Node.isPropertyAssignment(around)
    ? memberNameOf(around)
    : nameGivenBy(around);
}

function nameOf(func: FunctionRoot, nameGiven: NameGiven): string {
  if (Node.isConstructorDeclaration(func)) {
    return `${classNameOf(func.getParent())}.constructor`;
  }

  if (Node.isMethodDeclaration(func)) {
    return memberNameOf(func);
  }

  if (Node.isFunctionDeclaration(func)) {
    return func.getName() ?? DEFAULT_EXPORT;
  }

  const own = Node.isFunctionExpression(func) ? func.getName() : undefined;
  return own === undefined
    ? nameOfPlace(func, nameGiven)
    : (nameSetTo(func) ?? own);
}

/** The variable, key or field that is set to this value, as `list` in `exports.list = function run() {}`. That's the name other files know it by. */
function nameSetTo(value: Node): string | null {
  const holder = climbSyntax(value).getParent();
  if (holder === undefined) {
    return null;
  }

  // The key alone, the same as for a method that's written under it.
  const name = Node.isPropertyAssignment(holder)
    ? keyNameOf(holder.getNameNode())
    : nameGivenBy(holder);
  return name === DEFAULT_EXPORT ? null : name;
}

const startsByFile = createPerFileCache<ReadonlyMap<string, number[]>>();

/**
 * Which of the file's functions with this name `func` is, from the second on.
 * Empty for the first, and for a function that a pack gave another name.
 */
export function ordinalOf(
  func: FunctionRoot,
  name: string,
): { ordinal?: number } {
  const file = func.getSourceFile();
  let starts = startsByFile.get(file);
  if (starts === undefined) {
    starts = startsByName(file);
    startsByFile.set(file, starts);
  }
  const at = starts.get(name)?.indexOf(func.getStart()) ?? -1;
  return at > 0 ? { ordinal: at + 1 } : {};
}

/** Where each function with a body starts, by its name and in the order of the file. */
function startsByName(file: SourceFile): Map<string, number[]> {
  const starts = new Map<string, number[]>();
  forEachDescendantOfKinds(file, FUNCTION_ROOT_KINDS, (node) => {
    if (isFunctionRoot(node) && node.getBody() !== undefined) {
      const name = writtenNameOf(node);
      const sharing = starts.get(name) ?? [];
      sharing.push(node.getStart());
      starts.set(name, sharing);
    }
    return false;
  });
  return starts;
}

function classNameOf(owner: Node): string {
  if (Node.isClassExpression(owner)) {
    return owner.getName() ?? nameOfPlace(owner);
  }
  return (Node.isClassDeclaration(owner) ? owner.getName() : null) ?? NO_NAME;
}

/** The nearest name around a value, before the function it's written in. */
function nameOfPlace(value: Node, nameGiven: NameGiven = nameGivenBy): string {
  for (const around of value.getAncestors()) {
    if (isFunctionRoot(around)) {
      return `${writtenNameOf(around)}.${NO_NAME}`;
    }

    if (Node.isGetAccessorDeclaration(around)) {
      const name = around.getNameNode();
      return `${keyNameOf(name) ?? name.getText()}.${NO_NAME}`;
    }

    const name = nameGiven(around);
    if (name !== null) {
      return name;
    }
  }
  return NO_NAME;
}

/** The name `around` gives a value written in it, or null when it gives none. */
function nameGivenBy(around: Node): string | null {
  if (Node.isPropertyAssignment(around)) {
    return keyPathOf(around);
  }

  if (Node.isPropertyDeclaration(around)) {
    return memberNameOf(around);
  }

  if (
    Node.isVariableDeclaration(around) ||
    Node.isParameterDeclaration(around) ||
    Node.isBindingElement(around)
  ) {
    const name = around.getNameNode();
    return Node.isIdentifier(name) ? name.getText() : null;
  }

  if (Node.isExportAssignment(around)) {
    return DEFAULT_EXPORT;
  }
  return Node.isBinaryExpression(around) ? nameAssignedTo(around) : null;
}

/**
 * A key with the table it's in, as `jobLoaders.welcome-user-job`. An object
 * no variable is set to, as one a factory returns, leaves the key alone.
 */
function keyPathOf(property: PropertyAssignment): string {
  const key = memberNameOf(property);
  const holder = climbSyntax(property.getParentOrThrow()).getParent();
  const table =
    Node.isPropertyAssignment(holder) || Node.isVariableDeclaration(holder)
      ? nameGivenBy(holder)
      : null;
  if (table === null) {
    return key;
  }
  // A computed key comes with its brackets, as in `HANDLERS[Kind.Paid]`.
  return key.startsWith("[") ? `${table}${key}` : `${table}.${key}`;
}

const ASSIGNS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.EqualsToken,
  SyntaxKind.BarBarEqualsToken,
  SyntaxKind.QuestionQuestionEqualsToken,
]);

/** `find` for `api.find = () => 1`, and the default export for `module.exports = () => 1`. */
export function nameAssignedTo(assignment: BinaryExpression): string | null {
  if (!ASSIGNS.has(assignment.getOperatorToken().getKind())) {
    return null;
  }
  const target = assignment.getLeft();
  if (Node.isIdentifier(target)) {
    const name = target.getText();
    return name === "exports" ? DEFAULT_EXPORT : name;
  }

  if (Node.isElementAccessExpression(target)) {
    const key = target.getArgumentExpression();
    // `api[kind] = ...` writes under whatever `kind` has at the time.
    return key === undefined || Node.isIdentifier(key) ? null : keyNameOf(key);
  }

  if (!Node.isPropertyAccessExpression(target)) {
    return null;
  }
  return target.getText() === "module.exports"
    ? DEFAULT_EXPORT
    : target.getName();
}
