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
 * incomplete. A test on a library class may match an unread class of the
 * same package, or of the same scope for a scoped one, such as `@nestjs`.
 */

import { type ClassDeclaration, Node, type SourceFile } from "ts-morph";

import { NAMESPACE_IMPORT_NAME } from "@suss/resolution";

import { symbolOf } from "../checkerMemo.js";
import { isTrackingReads, recordFileDependency } from "../depTracking.js";
import { isModuleItself, loadsBehind } from "../facts/moduleLoads.js";
import { nextAliasedSymbol } from "../moduleExports.js";
import { thrownValueOf } from "./thrownValue.js";
import { declarationsBehind } from "./unfollowedCall.js";

import type {
  CaughtClasses,
  ClassLibraries,
  RaisedClass,
  UnreadSubclasses,
} from "@suss/behavioral-ir";

/** A class, with the name a test and a throw both give it. */
interface NamedClass {
  name: string;
  /** Which classes the run did not read may be under it. Null for a project class. */
  subclassesFrom: UnreadSubclasses | null;
  /** Where it is declared, whose `extends` the ancestry follows. */
  declaration: ClassDeclaration | null;
}

/** Whether the project declares the class, which makes it the only kind no unread class may be under. */
export function isProjectClass(named: NamedClass): boolean {
  return named.subclassesFrom === null;
}

/** Whether the class is one of JavaScript's own errors, such as `TypeError`. */
export function isBuiltinError(named: NamedClass): boolean {
  return !isProjectClass(named) && named.name.startsWith("globalThis.");
}

/** The library a package belongs to: its scope for a scoped package, `@nestjs` for `@nestjs/common`. */
function libraryOfPackage(name: string): UnreadSubclasses {
  const library = name.startsWith("@") ? (name.split("/")[0] ?? name) : name;
  return { from: "library", library };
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
  const declarations = declarationsBehind(symbolOf(written));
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
  const ancestry = ancestryOf(named);
  return {
    catches: [named.name],
    ...(named.subclassesFrom === null ? {} : { mayCatchUnreadClasses: true }),
    catchesAncestry: {
      [named.name]: {
        ancestors: ancestry.ancestors,
        ...(ancestry.complete ? {} : { incomplete: true }),
        ...librariesOf(named, ancestry),
      },
    },
  };
}

/** The libraries a class's unread subclasses and unread parents come from, as composition matches them. */
function librariesOf(named: NamedClass, ancestry: Ancestry): ClassLibraries {
  return {
    ...(named.subclassesFrom === null
      ? {}
      : { subclassesFrom: named.subclassesFrom }),
    ...(ancestry.unreadFrom === null
      ? {}
      : { unreadFrom: ancestry.unreadFrom }),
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
  const ancestry = ancestryOf(named);
  return {
    exceptionType: named.name,
    exceptionAncestors: ancestry.ancestors,
    ...(ancestry.complete ? {} : { ancestryIncomplete: true }),
    ...librariesOf(named, ancestry),
  };
}

/** An instance of one of JavaScript's own error classes, as a `throw new Error()` raises it. */
export function raisedBuiltin(name: string): RaisedClass {
  const named: NamedClass = {
    name: `globalThis.${name}`,
    subclassesFrom: { from: "anyLibrary" },
    declaration: null,
  };
  const ancestry = ancestryOf(named);
  return {
    exceptionType: named.name,
    exceptionAncestors: ancestry.ancestors,
    ...librariesOf(named, ancestry),
  };
}

/** What a class inherits from, as far as the run read it, and the libraries of the classes it couldn't read, null when it can't tell. */
interface Ancestry {
  ancestors: string[];
  complete: boolean;
  unreadFrom: string[] | null;
}

function ancestryOf(named: NamedClass): Ancestry {
  const ancestors: string[] = [];
  let current = named;
  while (current.declaration !== null) {
    const base = current.declaration.getExtends()?.getExpression();
    if (base === undefined) {
      return { ancestors, complete: true, unreadFrom: null };
    }
    const next = classNamed(base);
    if (next === null || ancestors.includes(next.name)) {
      return { ancestors, complete: false, unreadFrom: null };
    }
    ancestors.push(next.name);
    current = next;
  }
  if (!current.name.startsWith("globalThis.")) {
    const library = current.subclassesFrom;
    return {
      ancestors,
      complete: false,
      unreadFrom: library?.from === "library" ? [library.library] : null,
    };
  }
  if (current.name !== "globalThis.Error") {
    ancestors.push("globalThis.Error");
  }
  return { ancestors, complete: true, unreadFrom: null };
}

/** How many imports and re-exports a name is followed through for the cache. */
const MAX_ALIAS_HOPS = 8;

/**
 * Tells the cache about each project file a name's meaning came from: the
 * re-exports it passed through and the file that declares it. A cached
 * file's summary is read again when one of them changes.
 */
function noteFilesOnTheWay(written: Node): void {
  if (!isTrackingReads()) {
    return;
  }
  let symbol = symbolOf(written);
  for (let hop = 0; hop < MAX_ALIAS_HOPS && symbol !== undefined; hop++) {
    for (const declaration of symbol.getDeclarations()) {
      const file = declaration.getSourceFile();
      if (packageOf(file) === null) {
        recordFileDependency(file.getFilePath());
      }
    }
    symbol = nextAliasedSymbol(symbol);
  }
}

function declaredClass(declaration: ClassDeclaration): NamedClass | null {
  const name = declaration.getName();
  if (name === undefined) {
    return null;
  }
  const library = packageOf(declaration.getSourceFile());
  return library === null
    ? { name, subclassesFrom: null, declaration }
    : {
        name: `${library}.${name}`,
        subclassesFrom: libraryOfPackage(library),
        declaration,
      };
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
  const [taken] = loadsBehind(declaration).filter(
    ({ name }) => !isModuleItself(name.canonical),
  );
  return taken === undefined
    ? null
    : libraryClass(taken.load.specifier, taken.name.canonical);
}

function libraryClass(module: string, name: string): NamedClass | null {
  const library = packageOfSpecifier(module);
  return library === null
    ? null
    : {
        name: `${library}.${name}`,
        subclassesFrom: libraryOfPackage(library),
        declaration: null,
      };
}

/** `common.NotFoundException`, after `import * as common from "@nestjs/common"` or a `require` of it. */
function fromNamespace(written: Node): NamedClass | null {
  if (!Node.isPropertyAccessExpression(written)) {
    return null;
  }
  const namespace = symbolOf(written.getExpression())?.getDeclarations()[0];
  const whole =
    namespace === undefined
      ? undefined
      : loadsBehind(namespace).find(
          ({ name }) => name.canonical === NAMESPACE_IMPORT_NAME,
        );
  return whole === undefined
    ? null
    : libraryClass(whole.load.specifier, written.getName());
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
        subclassesFrom: { from: "anyLibrary" },
        declaration: null,
      };
}
