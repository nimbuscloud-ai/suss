/**
 * The evaluator for code that lists a folder and loads what is in it. It
 * reads the same syntax as the one every other value goes through, with the
 * rows of `folderRows` in front, and it knows where a file is on disk.
 *
 * Without a store it never asks the type checker. The files behind a loop
 * are part of what the project loads, so they have to be known before the
 * program is complete. A name from another file is then unread.
 */

import path from "node:path";

import { Node, SyntaxKind } from "ts-morph";

import { folderFilesFrom } from "@suss/recognize/ops";
import {
  Evaluator,
  type Expression,
  hole,
  type Row,
  siteOfItsCalls,
  type Value,
} from "@suss/values";

import { recordListingDependency } from "../depTracking.js";
import { isFunctionRoot } from "../discovery/shared.js";
import { isModuleRequire, runtimeLoadOf } from "../facts/commonJs.js";
import { moduleLoadsOf } from "../facts/moduleLoads.js";
import { startLineOf } from "../lines.js";
import { packageFolderOf } from "../packageFolder.js";
import { createPerFileCache } from "../perFileCache.js";
import { createProgramMemo } from "../programMemo.js";
import { noteFunctionUnread } from "../readFailure.js";
import { runReadsOf, runRootOf } from "../runReads.js";
import { partTakenBy } from "../walk/bindingPattern.js";
import { peelValue } from "../walk/unwrap.js";
import { writtenNameOf } from "../walk/writtenName.js";
import {
  CALLED,
  FOLDER_MODULES,
  folderRows,
  LOADED_FROM,
} from "./folderRows.js";
import {
  declarationOf,
  functionShapeOf,
  siteUnder,
  typescriptLowering,
} from "./lowering.js";
import { ITEM_AT, regexLiteral } from "./nameRows.js";
import { typescriptRows } from "./rows.js";

import type { FolderEntry } from "@suss/extractor";
import type {
  Declaration,
  GivenValues,
  Lowering,
  Origin,
  Statement,
} from "@suss/values";
import type {
  BindingElement,
  CallExpression,
  NewExpression,
  SourceFile,
} from "ts-morph";
import type { ResolutionStore } from "../facts/store.js";
import type { FunctionNode } from "./lowering.js";

export interface FolderEvaluator {
  valueOf(node: Node, given: GivenValues<Node>): Value;
  /** Whether a folder it listed has a file that gets another name when it's compiled. */
  listedSource(): boolean;
}

/** Whether a listed `orders.ts` is called that, or `orders.js` as it is once compiled. */
export type NamedAs = "source" | "compiled";

const COMPILED: Readonly<Record<string, string>> = {
  ".ts": ".js",
  ".tsx": ".js",
  ".mts": ".mjs",
  ".cts": ".cjs",
};

function compiledName(name: string): string {
  const ending = path.extname(name);
  const compiled = COMPILED[ending];
  return compiled === undefined || /\.d\.[cm]?ts$/.test(name)
    ? name
    : name.slice(0, -ending.length) + compiled;
}

const NAMES: Readonly<Record<NamedAs, (name: string) => string>> = {
  source: (name) => name,
  compiled: compiledName,
};

const evaluators = createProgramMemo<
  SourceFile,
  Map<string, FolderEvaluator>
>();

/** The evaluator for one file, which with a store also follows a name into another file. */
export function folderEvaluatorFor(
  sourceFile: SourceFile,
  namedAs: NamedAs,
  resolution?: ResolutionStore,
): FolderEvaluator {
  const project = sourceFile.getProject();
  const known = evaluators.get(project, sourceFile) ?? new Map();
  evaluators.set(project, sourceFile, known);
  const key = `${namedAs}${resolution === undefined ? "" : " with a store"}`;
  const evaluator =
    known.get(key) ?? createEvaluator(sourceFile, namedAs, resolution);
  known.set(key, evaluator);
  return evaluator;
}

function createEvaluator(
  sourceFile: SourceFile,
  namedAs: NamedAs,
  resolution: ResolutionStore | undefined,
): FolderEvaluator {
  const project = sourceFile.getProject();
  const from = path.dirname(sourceFile.getFilePath());
  const reads = runReadsOf(project);
  // A folder is asked about again for each file in it.
  const listed = new Map<string, FolderEntry[] | null>();
  const listUpTo = (glob: string, most: number): FolderEntry[] | null => {
    const known = listed.get(glob);
    const entries = known === undefined ? reads.listUpTo(glob, most) : known;
    listed.set(glob, entries);
    return entries;
  };
  let listedSource = false;
  const nameAsRun = (name: string): string => {
    listedSource ||= compiledName(name) !== name;
    return NAMES[namedAs](name);
  };
  const rows: readonly Row[] = [
    ...folderRows({
      files: folderFilesFrom({
        root: runRootOf(project) ?? from,
        reads: { listUpTo },
        noted: recordListingDependency,
      }),
      from,
      cwd: packageFolderOf(project, sourceFile.getFilePath()) ?? from,
      nameAsRun,
    }),
    ...typescriptRows,
  ];
  const evaluator = new Evaluator(loweringWith(rows, resolution));
  return {
    // The evaluator remembers what it read only when nothing is given.
    valueOf: (node, given) =>
      unlessItThrows(node, hole("value"), () =>
        evaluator.evaluate(
          node,
          given.size === 0 ? {} : { given, givenForOneRun: true },
        ),
      ),
    listedSource: () => listedSource,
  };
}

/**
 * What `read` gives, or `otherwise` when suss throws on it. What a loop
 * loads is one part of a file, so a bug here leaves that loop unread and
 * lists the function it's in. The rest of the file is read as always.
 */
export function unlessItThrows<T>(at: Node, otherwise: T, read: () => T): T {
  try {
    return read();
  } catch (error) {
    const around = at.getFirstAncestor(isFunctionRoot);
    const file = at.getSourceFile();
    noteFunctionUnread(
      {
        file: file.getFilePath(),
        line: around === undefined ? 1 : startLineOf(around),
        name: around === undefined ? file.getBaseName() : writtenNameOf(around),
        missing: "calls",
      },
      error,
    );
    return otherwise;
  }
}

function loweringWith(
  rows: readonly Row[],
  resolution: ResolutionStore | undefined,
): Lowering<Node> {
  const lowering = typescriptLowering(
    resolution === undefined ? { rows } : { rows, resolution },
  );
  const functionOf = (node: Node) =>
    isFunction(node) ? functionShapeOf(node) : lowering.functionOf(node);
  const withStore = {
    ...lowering,
    expression: (node: Node) =>
      folderExpression(node) ?? lowering.expression(node),
    statement: (node: Node) => takingApart(node) ?? lowering.statement(node),
    callable: (node: Node) => functionCalledIn(node) ?? lowering.callable(node),
    // The lowering takes `function (file) { ... }` for part of the code around
    // it, and older apps write their callbacks that way.
    siteOf: (node: Node) => {
      const site = siteUnder(node, runsOnItsOwn);
      return site !== null && Node.isFunctionDeclaration(node)
        ? siteOfItsCalls(site, functionOf(site.root))
        : site;
    },
    functionOf,
  };
  return resolution === undefined
    ? {
        ...withStore,
        ownerOf: () => null,
        fieldsSpreadMaySet: () => null,
        declaredValueOf: () => null,
      }
    : withStore;
}

export function isFunction(node: Node): node is FunctionNode {
  return (
    Node.isFunctionLikeDeclaration(node) || Node.isFunctionExpression(node)
  );
}

function runsOnItsOwn(node: Node): boolean {
  return Node.isSourceFile(node) || isFunction(node);
}

/** How an expression reads where code lists a folder, or null when it reads as it does anywhere. */
function folderExpression(node: Node): Expression<Node> | null {
  if (Node.isBindingElement(node)) {
    return partOfPattern(node);
  }

  const written = peelValue(node);
  const place = placeOnDisk(written);
  if (place !== null) {
    return { kind: "literal", value: place };
  }

  if (Node.isRegularExpressionLiteral(written)) {
    return { kind: "literal", value: regexLiteral(written.getText()) };
  }

  if (Node.isPrefixUnaryExpression(written)) {
    const operand = written.getOperand();
    return written.getOperatorToken() === SyntaxKind.MinusToken &&
      Node.isNumericLiteral(operand)
      ? { kind: "literal", value: -operand.getLiteralValue() }
      : null;
  }

  if (Node.isPropertyAccessExpression(written)) {
    return {
      kind: "member",
      object: written.getExpression(),
      name: written.getName(),
    };
  }

  if (Node.isElementAccessExpression(written)) {
    const position = written.getArgumentExpression();
    return Node.isNumericLiteral(position)
      ? {
          kind: "operator",
          operator: ITEM_AT,
          operands: [written.getExpression(), position],
        }
      : null;
  }

  if (Node.isCallExpression(written) || Node.isNewExpression(written)) {
    return callLowered(written);
  }

  const named = Node.isIdentifier(written) ? functionNamed(written) : null;
  return named === null ? null : { kind: "function", node: named };
}

/** `__dirname` and what `import.meta` says, for a file that doesn't set the name itself. */
function placeOnDisk(written: Node): string | null {
  const file = written.getSourceFile().getFilePath();
  if (Node.isIdentifier(written)) {
    const name = written.getText();
    if (name !== "__dirname" && name !== "__filename") {
      return null;
    }
    if (written.getSourceFile().getVariableDeclaration(name) !== undefined) {
      return null;
    }
    return name === "__dirname" ? path.dirname(file) : file;
  }

  if (!Node.isPropertyAccessExpression(written)) {
    return null;
  }
  if (written.getExpression().getText() === "import.meta") {
    return IMPORT_META[written.getName()]?.(file) ?? null;
  }
  const origin = written.getName() === "sep" ? originOf(written) : null;
  return origin?.module === FOLDER_MODULES.path ? path.sep : null;
}

const IMPORT_META: Readonly<Record<string, (file: string) => string>> = {
  dirname: (file) => path.dirname(file),
  filename: (file) => file,
  url: (file) => `file://${file}`,
};

function callLowered(
  written: CallExpression | NewExpression,
): Expression<Node> | null {
  const callee = peelValue(written.getExpression());
  const args = written.getArguments();
  const kind =
    Node.isIdentifier(callee) && Node.isCallExpression(written)
      ? loaderBehind(callee)
      : null;
  if (kind === "each" && args.length === 0) {
    return { kind: "operator", operator: CALLED, operands: [callee] };
  }

  const [key] = args;
  if (kind === "context" && key !== undefined) {
    return { kind: "operator", operator: LOADED_FROM, operands: [callee, key] };
  }

  const origin = originOf(callee);
  return origin === null
    ? null
    : {
        kind: "call",
        callee: { receiver: null, name: origin.name, origin: () => origin },
        args: args.map((one) =>
          Node.isSpreadElement(one)
            ? { kind: "spread", node: one.getExpression() }
            : { kind: "value", node: one },
        ),
        constructs: Node.isNewExpression(written),
      };
}

/** Whether a call is to one of the functions that list a folder. */
export function listsAFolder(call: CallExpression): boolean {
  const module = originOf(peelValue(call.getExpression()))?.module;
  return module === FOLDER_MODULES.files || module === FOLDER_MODULES.globs;
}

/** Whether a call loads a module, and only a value says which. */
export function loadsByValue(call: Node): boolean {
  if (!Node.isCallExpression(call)) {
    return false;
  }
  const lowered = callLowered(call);
  const [specifier] = call.getArguments();
  return (
    lowered?.kind === "operator" ||
    (lowered?.kind === "call" &&
      lowered.callee.origin()?.module === FOLDER_MODULES.loads &&
      specifier !== undefined &&
      !Node.isStringLiteral(specifier))
  );
}

/**
 * What a name that is called loads with: one of the functions that a lazy
 * `import.meta.glob` gives, set by a loop, or what `require.context` gives.
 */
function loaderBehind(callee: Node): "each" | "context" | null {
  const declared = declaredInSight(callee);
  if (Node.isVariableDeclaration(declared)) {
    const value = declared.getInitializer();
    if (value !== undefined) {
      return /^require\.context\b/.test(value.getText()) ? "context" : null;
    }
    return "each";
  }
  return Node.isBindingElement(declared) ||
    Node.isParameterDeclaration(declared)
    ? "each"
    : null;
}

/** What a function called here is: the module it comes from without `node:`, and its name there. */
function originOf(callee: Node): Origin | null {
  if (callee.getKind() === SyntaxKind.ImportKeyword) {
    return { module: FOLDER_MODULES.loads, name: "import" };
  }

  if (isModuleRequire(callee)) {
    return { module: FOLDER_MODULES.loads, name: "require" };
  }

  const names: string[] = [];
  let root = callee;
  while (Node.isPropertyAccessExpression(root)) {
    names.unshift(root.getName());
    root = peelValue(root.getExpression());
  }
  if (Node.isMetaProperty(root)) {
    return { module: "import.meta", name: names.join(".") };
  }

  const loaded = runtimeLoadOf(root)?.specifier;
  if (loaded !== undefined) {
    return { module: folderModule(loaded), name: names.at(-1) ?? "default" };
  }

  if (!Node.isIdentifier(root)) {
    return null;
  }

  const local = root.getText();
  if (local === "require" && names.length > 0) {
    return { module: "require", name: names.join(".") };
  }

  const [from] = moduleLoadsOf(root.getSourceFile()).flatMap((load) =>
    load.names
      .filter((one) => one.local === local)
      .map((one) => ({ load, canonical: one.canonical })),
  );
  if (from !== undefined) {
    const own = from.canonical === "*" ? "default" : from.canonical;
    return {
      module: folderModule(from.load.specifier),
      name: names.at(-1) ?? own,
    };
  }
  return declaredInSight(root) === undefined
    ? { module: FOLDER_MODULES.global, name: [local, ...names].join(".") }
    : null;
}

const MODULE_BY_SPECIFIER: Readonly<Record<string, string>> = {
  "path/posix": FOLDER_MODULES.path,
  url: FOLDER_MODULES.url,
  "fs/promises": FOLDER_MODULES.files,
  "fs-extra": FOLDER_MODULES.files,
  "graceful-fs": FOLDER_MODULES.files,
  "fast-glob": FOLDER_MODULES.globs,
  globby: FOLDER_MODULES.globs,
  tinyglobby: FOLDER_MODULES.globs,
  "tiny-glob": FOLDER_MODULES.globs,
};

function folderModule(specifier: string): string {
  const module = specifier.replace(/^node:/, "");
  return MODULE_BY_SPECIFIER[module] ?? module;
}

/** The function of this file that a call calls, or null for any other. */
function functionCalledIn(node: Node): Node | null {
  const call = peelValue(node);
  const callee = Node.isCallExpression(call)
    ? peelValue(call.getExpression())
    : null;
  return callee === null ? null : functionNamed(callee);
}

/** The function a name is given to in this file. */
export function functionNamed(name: Node): Node | null {
  const declared = declaredInSight(name);
  if (Node.isFunctionDeclaration(declared)) {
    return declared;
  }

  const value = Node.isVariableDeclaration(declared)
    ? declared.getInitializer()
    : undefined;
  return Node.isArrowFunction(value) || Node.isFunctionExpression(value)
    ? value
    : null;
}

/** What a name in this file is set to, and which part of that for a name in a pattern. */
export interface SetTo {
  readonly value: Node;
  /** Left out for the whole value, and null for a part that no key leads to. */
  readonly part?: string | null;
}

/** One step from a name to what its own file sets it to, or null for a name that isn't set there. */
export function setTo(name: Node): SetTo | null {
  const declared = declaredInSight(name);
  if (Node.isBindingElement(declared)) {
    return { value: takenApart(declared), part: partTakenBy(declared) };
  }

  const value = Node.isVariableDeclaration(declared)
    ? declared.getInitializer()
    : undefined;
  return value === undefined ? null : { value };
}

/** What the pattern around an element takes apart, which is the declaration itself when a loop or a call gives it. */
function takenApart(element: BindingElement): Node {
  const owner = element.getParent().getParent();
  return Node.isVariableDeclaration(owner)
    ? (owner.getInitializer() ?? owner)
    : owner;
}

/**
 * What a name is declared by in its own file, found by the scopes around it.
 * An import isn't among them.
 */
export function declaredInSight(name: Node): Node | undefined {
  if (!Node.isIdentifier(name)) {
    return undefined;
  }

  const text = name.getText();
  for (const scope of name.getAncestors()) {
    const found = declaredByName(scope).get(text);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

const DECLARES_NOTHING: ReadonlyMap<string, Node> = new Map();

const namesByScope = createPerFileCache<Map<Node, ReadonlyMap<string, Node>>>();

/** The first declaration of each name in a scope. An app file may have hundreds, and each name read asks for one. */
function declaredByName(scope: Node): ReadonlyMap<string, Node> {
  if (!declaresNames(scope)) {
    return DECLARES_NOTHING;
  }

  const sourceFile = scope.getSourceFile();
  const scopes = namesByScope.get(sourceFile) ?? new Map();
  namesByScope.set(sourceFile, scopes);
  const known = scopes.get(scope);
  if (known !== undefined) {
    return known;
  }

  const byName = new Map<string, Node>();
  for (const declaration of declarationsIn(scope)) {
    const name = nameOf(declaration);
    if (name !== undefined && !byName.has(name)) {
      byName.set(name, declaration);
    }
  }
  scopes.set(scope, byName);
  return byName;
}

function declaresNames(node: Node): boolean {
  return (
    Node.isForOfStatement(node) ||
    Node.isParametered(node) ||
    Node.isStatemented(node)
  );
}

function nameOf(declaration: Node): string | undefined {
  return Node.isVariableDeclaration(declaration) ||
    Node.isBindingElement(declaration) ||
    Node.isParameterDeclaration(declaration) ||
    Node.isFunctionDeclaration(declaration)
    ? declaration.getNameNode()?.getText()
    : undefined;
}

/** What a scope declares directly, with each name of a pattern on its own. */
function declarationsIn(scope: Node): Node[] {
  if (Node.isForOfStatement(scope)) {
    const list = scope.getInitializer();
    return Node.isVariableDeclarationList(list)
      ? list.getDeclarations().flatMap(namesUnder)
      : [];
  }

  if (Node.isParametered(scope)) {
    return scope.getParameters().flatMap(namesUnder);
  }

  return Node.isStatemented(scope)
    ? scope
        .getStatements()
        .flatMap((one) =>
          Node.isVariableStatement(one)
            ? one.getDeclarations().flatMap(namesUnder)
            : [one],
        )
    : [];
}

/** A declaration, or the elements of the pattern it takes a value apart with. */
export function namesUnder(declaration: Node): Node[] {
  const name =
    Node.isVariableDeclaration(declaration) ||
    Node.isParameterDeclaration(declaration) ||
    Node.isBindingElement(declaration)
      ? declaration.getNameNode()
      : undefined;
  return Node.isObjectBindingPattern(name) || Node.isArrayBindingPattern(name)
    ? name
        .getElements()
        .flatMap((one) => (Node.isBindingElement(one) ? namesUnder(one) : []))
    : [declaration];
}

/** `const { name } = path.parse(file)` gives each name the part it takes. */
function takingApart(node: Node): Statement<Node> | null {
  if (!Node.isVariableStatement(node)) {
    return null;
  }

  const declarations = node.getDeclarations();
  return declarations.every((one) => Node.isIdentifier(one.getNameNode()))
    ? null
    : {
        kind: "declare",
        bindings: declarations.flatMap(namesUnder).flatMap(givenBy),
      };
}

function givenBy(declaration: Node): Declaration<Node>[] {
  const isPart = Node.isBindingElement(declaration);
  if (!isPart && !Node.isVariableDeclaration(declaration)) {
    return [];
  }
  const name = declaration.getNameNode();
  const value = isPart ? declaration : (declaration.getInitializer() ?? null);
  return Node.isIdentifier(name) ? [declarationOf(name, value)] : [];
}

function partOfPattern(element: BindingElement): Expression<Node> {
  const whole = element.getParent().getParent();
  const value = Node.isVariableDeclaration(whole)
    ? whole.getInitializer()
    : whole;
  const key = partTakenBy(element);
  return value === undefined || key === null
    ? { kind: "opaque" }
    : { kind: "member", object: value, name: key };
}
