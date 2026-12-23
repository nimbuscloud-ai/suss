/**
 * Which modules a file loads, and what it calls the things it loads.
 *
 * A file can load a module with an import statement, with
 * `import x = require("p")`, or with a `require("p")` or `import("p")`
 * anywhere in its code. Whatever asks about a file's imports asks here,
 * so a package counts the same however the file loads it.
 */

import { Node, type SourceFile, SyntaxKind, ts } from "ts-morph";

import { DEFAULT_IMPORT_NAME, NAMESPACE_IMPORT_NAME } from "@suss/resolution";

import { resolutionCacheFor } from "../bootstrap/lazyProjectInit.js";
import { isJavaScript } from "../bootstrap/sourceFileLookup.js";
import { createPerFileCache } from "../perFileCache.js";
import { propertyTakenBy } from "../walk/bindingPattern.js";
import { moduleFileOf, moduleSpecifierOf } from "../walk/moduleSpecifier.js";
import { nodeLoadsItsOwn } from "../walk/nodeOwnModules.js";
import {
  forEachDescendantWhere,
  statementsOfKind,
} from "../walk/rawDescent.js";
import { climbValue } from "../walk/unwrap.js";
import { isNotYetPlaceholder, writesToBinding } from "./assignments.js";
import {
  declarationsAt,
  isInteropHelper,
  type RuntimeLoad,
  runtimeLoadOf,
} from "./commonJs.js";

import type { ObjectBindingPattern, VariableDeclaration } from "ts-morph";

/** One thing a file loads from a module, and the variable it gives it to. */
export interface LoadedName {
  /** What this file calls it. */
  readonly local: string;
  /** What the module exports it as, `default` or `*` for the module itself. */
  readonly canonical: string;
  /** The declaration that introduces `local`. */
  readonly declaration: Node;
}

/** One place a file loads a module. */
export interface ModuleLoad {
  /** The module as the file writes it. */
  readonly specifier: string;
  /** The import statement, or the expression that loads the module. */
  readonly at: Node;
  readonly names: readonly LoadedName[];
}

/**
 * Every module a file's text loads or re-exports from, without parsing
 * it into a project. A comment or a project's own `require` can add one
 * that isn't loaded, so this is for deciding which files to read.
 */
export function specifiersInText(text: string): string[] {
  const listed = ts
    .preProcessFile(text, true, true)
    .importedFiles.map((one) => one.fileName);
  if (!text.includes("createRequire")) {
    return listed;
  }
  // The compiler only looks for calls to `require`, and a file can give
  // what `createRequire` returns any name.
  const called = [...text.matchAll(/\b\w+\(\s*["']([^"'\s]+)["']\s*\)/g)];
  return [...new Set([...listed, ...called.map((one) => one[1] ?? "")])];
}

/**
 * Those of a file's specifiers that the compiler doesn't count as imports:
 * what a TypeScript file loads with `require`, and what any file loads
 * through `createRequire`.
 */
export function unlistedSpecifiersInText(
  filePath: string,
  text: string,
): ReadonlySet<string> {
  if (!/\brequire\b|createRequire/.test(text)) {
    return new Set();
  }

  const listed = new Set(
    ts
      .preProcessFile(text, true, isJavaScript(filePath))
      .importedFiles.map((one) => one.fileName),
  );
  return new Set(specifiersInText(text).filter((one) => !listed.has(one)));
}

const loadsByFile = createPerFileCache<readonly ModuleLoad[]>();

/** Every module a file loads, its import statements first. */
export function moduleLoadsOf(sourceFile: SourceFile): readonly ModuleLoad[] {
  const known = loadsByFile.get(sourceFile);
  if (known !== undefined) {
    return known;
  }
  const loads = [
    ...statementsOfKind(sourceFile, SyntaxKind.ImportDeclaration).flatMap(
      (one) => {
        const specifier = moduleSpecifierOf(one);
        return specifier === undefined
          ? []
          : [{ specifier, at: one, names: importedNamesIn(one) }];
      },
    ),
    ...importEqualsIn(sourceFile),
    ...runtimeLoadsIn(sourceFile),
  ];
  loadsByFile.set(sourceFile, loads);
  return loads;
}

/** The modules a file loads or re-exports from, as it writes them. */
export function loadedSpecifiersOf(sourceFile: SourceFile): string[] {
  return [
    ...moduleLoadsOf(sourceFile).map((load) => load.specifier),
    ...statementsOfKind(sourceFile, SyntaxKind.ExportDeclaration).flatMap(
      (one) => moduleSpecifierOf(one) ?? [],
    ),
  ];
}

/** The file a load resolves to, when the project has loaded it. */
export function loadedFileOf(load: ModuleLoad): SourceFile | undefined {
  if (Node.isImportDeclaration(load.at)) {
    return moduleFileOf(load.at);
  }
  const resolved = compilerResolvedPathOf(load.at, load.specifier);
  return resolved === null
    ? undefined
    : load.at.getProject().getSourceFile(resolved);
}

const withMembersByLoad = new WeakMap<ModuleLoad, ModuleLoad>();

/**
 * A load with the names the file takes off the module afterwards too, as
 * `const { Router } = lib` and `const Make = lib.Router` do. This asks the
 * checker which `lib` is meant, so call it once the project's files are in.
 */
export function withMembersTaken(load: ModuleLoad): ModuleLoad {
  const known = withMembersByLoad.get(load);
  if (known !== undefined) {
    return known;
  }
  const taken = membersTakenFrom(load);
  const whole =
    taken.length === 0 ? load : { ...load, names: [...load.names, ...taken] };
  withMembersByLoad.set(load, whole);
  return whole;
}

function membersTakenFrom(load: ModuleLoad): readonly LoadedName[] {
  const roots = new Map(
    load.names
      .filter((name) => isModuleItself(name.canonical))
      .map((name) => [name.local, name.declaration]),
  );
  if (roots.size === 0) {
    return [];
  }
  const found: LoadedName[] = [];
  forEachDescendantWhere(
    load.at.getSourceFile(),
    ts.isVariableDeclaration,
    (declaration) => {
      if (Node.isVariableDeclaration(declaration)) {
        found.push(...membersIn(declaration, roots));
      }
      return false;
    },
  );
  return found;
}

function membersIn(
  declaration: VariableDeclaration,
  roots: ReadonlyMap<string, Node>,
): readonly LoadedName[] {
  const value = declaration.getInitializer();
  const pattern = declaration.getNameNode();
  if (Node.isObjectBindingPattern(pattern)) {
    return isOneOf(value, roots) ? membersTakenBy(pattern) : [];
  }
  return Node.isPropertyAccessExpression(value) &&
    value.getName() !== DEFAULT_IMPORT_NAME &&
    isOneOf(value.getExpression(), roots)
    ? namesSetTo(value, [value.getName()])
    : [];
}

/** Whether an expression is one of these variables, or the `default` read off one. */
function isOneOf(
  value: Node | undefined,
  roots: ReadonlyMap<string, Node>,
): boolean {
  const root =
    Node.isPropertyAccessExpression(value) &&
    value.getName() === DEFAULT_IMPORT_NAME
      ? value.getExpression()
      : value;
  const declaration = Node.isIdentifier(root)
    ? roots.get(root.getText())
    : undefined;
  return (
    declaration !== undefined &&
    root !== undefined &&
    declarationsAt(root).includes(declaration)
  );
}

/** Whether an exported name means the module itself, its default export included. */
export function isModuleItself(canonical: string): boolean {
  return (
    canonical === DEFAULT_IMPORT_NAME || canonical === NAMESPACE_IMPORT_NAME
  );
}

const loadsByDeclaration =
  createPerFileCache<ReadonlyMap<Node, readonly BoundLoad[]>>();

/** A load, and the one name of it that a declaration introduces. */
export interface BoundLoad {
  readonly load: ModuleLoad;
  readonly name: LoadedName;
}

/**
 * What a declaration loads from another module, empty when it introduces
 * anything else. `const x = require("p")` gives both the module and its
 * default, since either is what an import of `p` could mean by it.
 */
export function loadsBehind(declaration: Node): readonly BoundLoad[] {
  const sourceFile = declaration.getSourceFile();
  let known = loadsByDeclaration.get(sourceFile);
  if (known === undefined) {
    known = indexByDeclaration(moduleLoadsOf(sourceFile));
    loadsByDeclaration.set(sourceFile, known);
  }
  return known.get(declaration) ?? [];
}

function indexByDeclaration(
  loads: readonly ModuleLoad[],
): ReadonlyMap<Node, readonly BoundLoad[]> {
  const index = new Map<Node, BoundLoad[]>();
  for (const load of loads) {
    for (const name of load.names) {
      index.set(name.declaration, [
        ...(index.get(name.declaration) ?? []),
        { load, name },
      ]);
    }
  }
  return index;
}

/** The path the compiler resolves a specifier to, whether or not the project has loaded that file. */
export function compilerResolvedPathOf(
  from: Node,
  specifier: string,
): string | null {
  const project = from.getProject();
  const options = project.getCompilerOptions();
  const resolved = ts.resolveModuleName(
    specifier,
    from.getSourceFile().getFilePath(),
    options,
    project.getModuleResolutionHost(),
    resolutionCacheFor(project, options),
  ).resolvedModule?.resolvedFileName;
  return resolved === undefined || nodeLoadsItsOwn(specifier, resolved)
    ? null
    : resolved;
}

function importedNamesIn(statement: Node): readonly LoadedName[] {
  if (!Node.isImportDeclaration(statement)) {
    return [];
  }
  const clause = statement.getImportClause();
  const whole = clause?.getDefaultImport();
  const namespace = clause?.getNamespaceImport();
  return [
    ...(clause === undefined || whole === undefined
      ? []
      : [
          {
            local: whole.getText(),
            canonical: DEFAULT_IMPORT_NAME,
            declaration: clause,
          },
        ]),
    ...(namespace === undefined
      ? []
      : [
          {
            local: namespace.getText(),
            canonical: NAMESPACE_IMPORT_NAME,
            declaration: namespace.getParentOrThrow(),
          },
        ]),
    ...statement.getNamedImports().map((named) => ({
      local: named.getAliasNode()?.getText() ?? named.getName(),
      canonical: named.getName(),
      declaration: named,
    })),
  ];
}

/** Each `import x = require("p")`, which has no counterpart among the import declarations. */
function importEqualsIn(sourceFile: SourceFile): ModuleLoad[] {
  return statementsOfKind(
    sourceFile,
    SyntaxKind.ImportEqualsDeclaration,
  ).flatMap((one) => {
    const specifier = importEqualsSpecifierOf(one);
    return specifier === null
      ? []
      : [{ specifier, at: one, names: wholeModuleAs(one.getName(), one) }];
  });
}

/** The module `import x = require("p")` loads, or null for `import x = Space.member`. */
export function importEqualsSpecifierOf(declaration: Node): string | null {
  const reference = Node.isImportEqualsDeclaration(declaration)
    ? declaration.getModuleReference()
    : undefined;
  const specifier = Node.isExternalModuleReference(reference)
    ? reference.getExpression()
    : undefined;
  return Node.isStringLiteral(specifier) ? specifier.getLiteralValue() : null;
}

function wholeModuleAs(local: string, declaration: Node): LoadedName[] {
  return [NAMESPACE_IMPORT_NAME, DEFAULT_IMPORT_NAME].map((canonical) => ({
    local,
    canonical,
    declaration,
  }));
}

/** Each `require("p")` and `import("p")` in the file, wherever it is. */
function runtimeLoadsIn(sourceFile: SourceFile): ModuleLoad[] {
  if (!/require|\bimport\s*\(/i.test(sourceFile.getFullText())) {
    return [];
  }
  const loads: ModuleLoad[] = [];
  forEachDescendantWhere(sourceFile, takesOneString, (call) => {
    const load = runtimeLoadOf(call);
    if (load !== null) {
      const at = insideInteropHelper(call);
      loads.push({
        specifier: load.specifier,
        at,
        names: namesGiven(at, runtimeLoadOf(at) ?? load),
      });
    }
    return false;
  });
  return loads;
}

function takesOneString(raw: ts.Node): boolean {
  const [argument] = ts.isCallExpression(raw) ? raw.arguments : [];
  return argument !== undefined && ts.isStringLiteral(argument);
}

/** The helper call around a `require`, or the `require` itself when none is. */
function insideInteropHelper(call: Node): Node {
  const outermost = climbValue(call);
  const parent = outermost.getParent();
  return Node.isCallExpression(parent) &&
    parent.getArguments()[0] === outermost &&
    isInteropHelper(parent.getExpression())
    ? parent
    : call;
}

/** The variables an expression that loads a module sets, and what each gets. */
function namesGiven(at: Node, load: RuntimeLoad): readonly LoadedName[] {
  const value = climbValue(at);
  const parent = value.getParent();
  if (
    Node.isPropertyAccessExpression(parent) &&
    parent.getExpression() === value
  ) {
    return namesSetTo(climbValue(parent), [parent.getName()]);
  }
  const whole =
    load.gives === "exports"
      ? [NAMESPACE_IMPORT_NAME, DEFAULT_IMPORT_NAME]
      : [NAMESPACE_IMPORT_NAME];
  return namesSetTo(value, whole);
}

function namesSetTo(
  value: Node,
  canonicals: readonly string[],
): readonly LoadedName[] {
  const declaration = variableSetTo(value);
  if (declaration === null) {
    return [];
  }
  const name = declaration.getNameNode();
  if (Node.isObjectBindingPattern(name)) {
    return canonicals.includes(NAMESPACE_IMPORT_NAME)
      ? membersTakenBy(name)
      : [];
  }
  const written = writesToBinding(declaration).values.filter(
    (one) => !isNotYetPlaceholder(one),
  );
  return Node.isIdentifier(name) && written.length === 1 && written[0] === value
    ? canonicals.map((canonical) => ({
        local: name.getText(),
        canonical,
        declaration,
      }))
    : [];
}

function membersTakenBy(pattern: ObjectBindingPattern): readonly LoadedName[] {
  return pattern.getElements().flatMap((element) => {
    const local = element.getNameNode();
    const canonical = propertyTakenBy(element);
    return Node.isIdentifier(local) && canonical !== null
      ? [{ local: local.getText(), canonical, declaration: element }]
      : [];
  });
}

/** The variable a value is written to, where it is declared or in `x = value` after it. */
function variableSetTo(value: Node): VariableDeclaration | null {
  const parent = value.getParent();
  if (Node.isVariableDeclaration(parent)) {
    return parent;
  }
  if (
    !Node.isBinaryExpression(parent) ||
    parent.getRight() !== value ||
    parent.getOperatorToken().getKind() !== SyntaxKind.EqualsToken
  ) {
    return null;
  }
  const target = parent.getLeft();
  const declarations = Node.isIdentifier(target) ? declarationsAt(target) : [];
  return declarations.find(Node.isVariableDeclaration) ?? null;
}
