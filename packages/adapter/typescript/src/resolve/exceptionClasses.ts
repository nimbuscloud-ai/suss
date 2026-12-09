/**
 * Gives an exception class the same name for a `throw` and for an
 * `instanceof` test in a `catch`, so composition can tell whether the
 * test matches what was thrown.
 *
 * A class the project declares goes by its own name, a library's by its
 * package and its name, and one of JavaScript's own errors by `globalThis`
 * and its name. Ancestors come from `extends` clauses, the library's type
 * declarations included when they are installed. When they are not, a
 * library class keeps the name its import gives it and its ancestry is
 * incomplete, so a test on a library class may match a class the run did
 * not read.
 */

import {
  type ClassDeclaration,
  Node,
  type SourceFile,
  SyntaxKind,
} from "ts-morph";

import { recordFileDependency } from "../depTracking.js";
import { thrownValueOf } from "./thrownValue.js";
import { declarationsBehind } from "./unfollowedCall.js";

import type { CaughtClasses, RaisedClass } from "@suss/behavioral-ir";

/** A class, with the name a test and a throw both give it. */
interface NamedClass {
  name: string;
  /** True for a class from outside the project, whose subclasses the run may not have read. */
  outside: boolean;
  /** Where it is declared, whose `extends` the ancestry follows. */
  declaration: ClassDeclaration | null;
}

const BUILTIN_ERRORS = new Set([
  "Error",
  "AggregateError",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
]);

/** The class an expression written as a class refers to, or null when the run cannot say. */
export function classNamed(written: Node): NamedClass | null {
  const declarations = declarationsBehind(written.getSymbol());
  noteFilesOnTheWay(written);
  for (const declaration of declarations) {
    if (Node.isClassDeclaration(declaration)) {
      const named = declaredClass(declaration);
      if (named !== null) {
        return named;
      }
    }
  }
  const imported = Node.isPropertyAccessExpression(written)
    ? fromNamespace(written)
    : declarations.map(fromImport).find((one) => one !== null);
  return imported ?? builtinError(written, declarations);
}

/** The classes an `instanceof` test lists. */
export function classesListed(written: Node): CaughtClasses {
  const named = classNamed(written);
  if (named === null) {
    return { mayCatchAny: true };
  }
  return {
    catches: [named.name],
    ...(named.outside ? { mayCatchUnreadClasses: true } : {}),
  };
}

/**
 * The class of what a `throw` throws, with the ancestors the run read: the
 * class a `new` makes, and a plain object for an object literal.
 */
export function raisedClassOf(thrown: Node): RaisedClass | null {
  const value = thrownValueOf(thrown);
  if (value === null) {
    return null;
  }
  if (!Node.isNewExpression(value.made)) {
    return { exceptionType: "globalThis.Object", exceptionAncestors: [] };
  }
  const made = value.made.getExpression();
  const named = classNamed(made);
  if (named === null) {
    return { exceptionType: made.getText() };
  }
  const { ancestors, complete } = ancestryOf(named);
  return {
    exceptionType: named.name,
    exceptionAncestors: ancestors,
    ...(complete ? {} : { ancestryIncomplete: true }),
  };
}

function ancestryOf(named: NamedClass): {
  ancestors: string[];
  complete: boolean;
} {
  const ancestors: string[] = [];
  let current = named;
  while (current.declaration !== null) {
    const base = current.declaration.getExtends()?.getExpression();
    if (base === undefined) {
      return { ancestors, complete: true };
    }
    const next = classNamed(base);
    if (next === null || ancestors.includes(next.name)) {
      return { ancestors, complete: false };
    }
    ancestors.push(next.name);
    current = next;
  }
  if (!current.name.startsWith("globalThis.")) {
    return { ancestors, complete: false };
  }
  if (current.name !== "globalThis.Error") {
    ancestors.push("globalThis.Error");
  }
  return { ancestors, complete: true };
}

/** How many imports and re-exports a name is followed through for the cache. */
const MAX_ALIAS_HOPS = 8;

/**
 * Tells the cache about each project file a name's meaning came from: the
 * re-exports it passed through and the file that declares it. A cached
 * file's summary is read again when one of them changes.
 */
function noteFilesOnTheWay(written: Node): void {
  let symbol = written.getSymbol();
  for (let hop = 0; hop < MAX_ALIAS_HOPS && symbol !== undefined; hop++) {
    for (const declaration of symbol.getDeclarations()) {
      const file = declaration.getSourceFile();
      if (packageOf(file) === null && !file.isDeclarationFile()) {
        recordFileDependency(file.getFilePath());
      }
    }
    symbol = symbol.isAlias()
      ? symbol.getImmediatelyAliasedSymbol()
      : undefined;
  }
}

function declaredClass(declaration: ClassDeclaration): NamedClass | null {
  const name = declaration.getName();
  if (name === undefined) {
    return null;
  }
  const library = packageOf(declaration.getSourceFile());
  return library === null
    ? { name, outside: false, declaration }
    : { name: `${library}.${name}`, outside: true, declaration };
}

/** The package an installed file belongs to, or null for one of the project's own. */
function packageOf(file: SourceFile): string | null {
  const path = file.getFilePath();
  const at = path.lastIndexOf("/node_modules/");
  if (at < 0) {
    return null;
  }
  const [first = "", second = ""] = path
    .slice(at + "/node_modules/".length)
    .split("/");
  return packageName(first.startsWith("@") ? `${first}/${second}` : first);
}

/** `@types/express` describes `express`, and `@types/scope__name` describes `@scope/name`. */
function packageName(installed: string): string {
  if (!installed.startsWith("@types/")) {
    return installed;
  }
  const described = installed.slice("@types/".length);
  return described.includes("__")
    ? `@${described.replace("__", "/")}`
    : described;
}

/** The package a module specifier imports from, or null for a path into the project. */
function packageOfSpecifier(module: string): string | null {
  if (module.startsWith(".") || module.startsWith("/")) {
    return null;
  }
  const [first = "", second = ""] = module.split("/");
  return first.startsWith("@") ? `${first}/${second}` : first;
}

/** A class imported from a package the run could not find: `import { NotFoundException } from "@nestjs/common"`. */
function fromImport(declaration: Node): NamedClass | null {
  if (!Node.isImportSpecifier(declaration)) {
    return null;
  }
  const library = packageOfSpecifier(
    declaration.getImportDeclaration().getModuleSpecifierValue(),
  );
  return library === null
    ? null
    : {
        name: `${library}.${declaration.getName()}`,
        outside: true,
        declaration: null,
      };
}

/** `common.NotFoundException`, after `import * as common from "@nestjs/common"`. */
function fromNamespace(written: Node): NamedClass | null {
  if (!Node.isPropertyAccessExpression(written)) {
    return null;
  }
  const namespace = written.getExpression().getSymbol()?.getDeclarations()[0];
  const from = Node.isNamespaceImport(namespace)
    ? namespace.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)
    : undefined;
  const library =
    from === undefined
      ? null
      : packageOfSpecifier(from.getModuleSpecifierValue());
  return library === null
    ? null
    : {
        name: `${library}.${written.getName()}`,
        outside: true,
        declaration: null,
      };
}

/** `Error`, `TypeError` and the rest, when the project declares nothing of that name. */
function builtinError(
  written: Node,
  declarations: readonly Node[],
): NamedClass | null {
  if (!Node.isIdentifier(written) || !BUILTIN_ERRORS.has(written.getText())) {
    return null;
  }
  const declaredHere = declarations.some(
    (one) =>
      !one.getSourceFile().isDeclarationFile() &&
      packageOf(one.getSourceFile()) === null,
  );
  return declaredHere
    ? null
    : {
        name: `globalThis.${written.getText()}`,
        outside: true,
        declaration: null,
      };
}
