// extract.ts - turn one source file into facts.
//
// No resolution happens here. This pass records what the file
// syntactically contains: functions, what variables are declared as,
// what is imported and exported, which calls wrap which arguments.
// The resolution store has the rules that connect them.
//
// Node identity is `absolutePath:start-end`. Start alone collides a
// call with its callee. The extractor fills a side table from id back
// to ts-morph Node, so a resolved value comes back as a Node the rest
// of the adapter can use.

import {
  type BindingElement,
  type Expression,
  type ExpressionStatement,
  ModuleDeclarationKind,
  Node,
  type SourceFile,
  type Statement,
  SyntaxKind,
  type Symbol as TsSymbol,
  ts,
  VariableDeclarationKind,
  type VariableStatement,
} from "ts-morph";

import { Database } from "@suss/datalog";
import {
  type AddRow,
  addEntryRows,
  addRestParameterRows,
  addSpreadRestRows,
  addTemplateRows,
  classMemberName,
  DEFAULT_IMPORT_NAME,
  GLOBAL_MODULE,
  memberNameFacts,
  NAMED_STORE_NAME,
  NAMESPACE_IMPORT_NAME,
  RECEIVER_STORE_NAME,
  restEntryKeys,
  SELF_AS_CLASS_NAME,
  SELF_AS_INSTANCE_NAME,
  SPREAD_ENTRY,
  type TemplatePiece,
  UNPLACED_STORE_NAME,
  VALUE_ENTRY,
  valueLeftByWrites,
  WHOLE_EXPORT_NAME,
  type WrittenEntry,
  writesBehindRead,
} from "@suss/resolution";

import { declaresGlobals } from "../bootstrap/moduleScope.js";
import { symbolOf } from "../checkerMemo.js";
import { withReadsNoted } from "../depTracking.js";
import {
  declarationCarryingTheBody,
  FUNCTION_ROOT_KINDS,
  isFunctionRoot,
} from "../discovery/shared.js";
import { resolveAliasedSymbol } from "../moduleExports.js";
import { typeOf } from "../resolve/typeOrigins.js";
import { inTestFile } from "../testCode.js";
import {
  bindingPathOf,
  partTakenBy,
  propertyTakenBy,
  takenApartBy,
} from "../walk/bindingPattern.js";
import { runsInline } from "../walk/descent.js";
import {
  isReExport,
  type LoadsModule,
  moduleFileOf,
  moduleSpecifierOf,
} from "../walk/moduleSpecifier.js";
import { isAssignmentOperator } from "../walk/nameWrites.js";
import { memberNameOf, propertyNameOf } from "../walk/propertyName.js";
import {
  forEachDescendantOfKinds,
  forEachDescendantWhere,
  statementsOfKind,
} from "../walk/rawDescent.js";
import { writesUndefined } from "../walk/undefinedValue.js";
import { climbSyntax, peelValue, VALUE_WRAPPER_KINDS } from "../walk/unwrap.js";
import {
  type BodyPropertyWrites,
  declaresALocal,
  describeWrites,
  type FieldDeclaration,
  isWrittenAgain,
  keepsWhatCallersPass,
  type LocalDeclaration,
  type MemberWritten,
  mayBeWrittenAgain,
  namedStoresOf,
  notePropertyWrite,
  readsMayDiffer,
  storesToField,
  type UnplacedStore,
  unplacedStoresOf,
  valuesOfEachWrite,
  writesToBinding,
  writesToField,
} from "./assignments.js";
import {
  commonJsDefaultOf,
  commonJsExportsOf,
  exportReadBy,
  isExportedObject,
  isOwnExportsObject,
  namesOnExportsOf,
  type RuntimeLoad,
  runtimeLoadOf,
} from "./commonJs.js";
import { directivesOf, jsxTagOf } from "./directives.js";
import { folderFilesBehind, folderFilesNamed } from "./folderLoads.js";
import { type GeneratedModules, NO_GENERATOR } from "./generatedModules.js";
import {
  CONVERTING_GLOBALS,
  CONVERTING_METHODS,
  ELEMENT_CALLBACK_METHODS,
  MAP_ENTRY_READ,
  MAP_ENTRY_WRITE,
  MAPPING_METHOD,
} from "./languageWords.js";
import { isSubpathOf } from "./moduleGraph.js";
import {
  compilerResolvedPathOf,
  importEqualsSpecifierOf,
} from "./moduleLoads.js";
import {
  keepsItsEntries,
  parameterReadByPosition,
  restParameterBehind,
} from "./restParameters.js";
import {
  type RewrittenReads,
  rewrittenReadsIn,
  type Span,
} from "./rewrittenNames.js";
import { specifierTargets } from "./specifierTargets.js";

import type { WritesBehind } from "@suss/values";
import type {
  BinaryExpression,
  CallExpression,
  ClassDeclaration,
  ClassExpression,
  Decorator,
  ElementAccessExpression,
  ExportDeclaration,
  Identifier,
  ImportDeclaration,
  JsxAttribute,
  JsxElement,
  JsxSelfClosingElement,
  MethodDeclaration,
  NamespaceImport,
  NewExpression,
  ParameterDeclaration,
  PropertyAccessExpression,
  PropertyDeclaration,
  SpreadAssignment,
  SpreadElement,
  TemplateExpression,
  TypeNode,
  TypeReferenceNode,
  VariableDeclaration,
} from "ts-morph";
import type { MemberReferences } from "./memberReferences.js";

/** Arity sugar over `Database.add`, which takes a tuple array. */
function fact(db: Database, relation: string, ...tuple: string[]): void {
  db.add(relation, tuple);
}

/** `fact` in the form the shared row helpers take. */
function rowsInto(db: Database): AddRow {
  return (relation, row) => db.add(relation, row);
}

export interface NodeTable {
  byId: Map<string, Node>;
  /** Functions whose facts are already emitted, per store. */
  seenFunctions: Set<Node>;
  /** Binding elements whose facts are already emitted, per store. */
  seenBindings: Set<Node>;
  /** Expressions whose facts are already emitted, per store. */
  seenValues: Set<Node>;
  /** Classes whose facts are already emitted, per store. */
  seenClasses: Set<Node>;
  /** Import declarations whose module keys are already emitted, per store. */
  seenImports: Set<Node>;
  /** Where each member read waits until something looks for its `binds`, or null when they are all stated at once. */
  unasked: MemberReferences | null;
  /** The reads whose declarations `emitReferenceFacts` still has to state. */
  waitingReferences: Expression[];
  /** Whether a call of `emitReferenceFacts` is stating the ones that wait. */
  statesReferences: boolean;
  /** What the locals a file writes more than once have at each read, or null for a file without any. */
  rewritten: WeakMap<ts.SourceFile, RewrittenReads | null>;
  /**
   * Dotted paths the packs call the process environment. Nothing in
   * this adapter knows which object that is; a pack says so.
   */
  environmentObjects: readonly string[];
  /** Dotted paths the packs call the process's output streams, the same way. */
  streamObjects: readonly string[];
  /** Callees a pack says end the process, such as `process.exit`. */
  exitCalls: readonly string[];
  /** Dotted paths a pack says the exit code is assigned to. */
  exitCodeWrites: readonly string[];
  /**
   * Paths of properties whose writes are noted, through whatever object
   * they are written on: the base URL a client library keeps for every
   * client, `["defaults", "baseURL"]` for axios.
   */
  watchedWrites: readonly (readonly string[])[];
  /**
   * The watched paths a call of sets as well, as a client's setter
   * method does: `["setConfig"]` for `client.setConfig({ baseUrl })`.
   */
  watchedCalls: readonly (readonly string[])[];
  /** The modules the packs' generators write into the project. */
  generated: GeneratedModules;
  /** The export rows stated for what an import takes from a CommonJS file. The file's own export table works these out for itself, in its own order. */
  importedFromCommonJs: Database;
}

/** How the packs in a run spell the parts of the process nothing declares, and the library defaults they watch. */
export interface RuntimeSpellings {
  streamObjects: readonly string[];
  exitCalls: readonly string[];
  exitCodeWrites: readonly string[];
  watchedWrites: readonly (readonly string[])[];
  watchedCalls: readonly (readonly string[])[];
}

export const NO_RUNTIME_SPELLINGS: RuntimeSpellings = {
  streamObjects: [],
  exitCalls: [],
  exitCodeWrites: [],
  watchedWrites: [],
  watchedCalls: [],
};

export function createNodeTable(
  environmentObjects: readonly string[] = [],
  runtime: RuntimeSpellings = NO_RUNTIME_SPELLINGS,
  generated: GeneratedModules = NO_GENERATOR,
): NodeTable {
  return {
    byId: new Map(),
    seenFunctions: new Set(),
    seenBindings: new Set(),
    seenValues: new Set(),
    seenClasses: new Set(),
    seenImports: new Set(),
    unasked: null,
    waitingReferences: [],
    statesReferences: false,
    rewritten: new WeakMap(),
    environmentObjects,
    ...runtime,
    generated,
    importedFromCommonJs: new Database(),
  };
}

export function nodeId(node: Node): string {
  const raw = node.compilerNode;
  // One string per node, shared by every fact that mentions it, where a
  // fresh one per call kept a copy in each fact.
  const known = idByNode.get(raw);
  if (known !== undefined) {
    return known;
  }
  const file = node.getSourceFile();
  const start = raw.getStart(file.compilerNode);
  const id = nodeIdAt({ start, end: raw.getEnd() }, file);
  idByNode.set(raw, id);
  return id;
}

const idByNode = new WeakMap<ts.Node, string>();

/**
 * `nodeId`, for a reader that has the place of a node. Start alone is
 * ambiguous: a call and its callee, or a declaration and its name, begin
 * at the same offset. The end disambiguates.
 */
export const nodeIdAt = ({ start, end }: Span, file: SourceFile): string =>
  `${file.getFilePath()}:${start}-${end}`;

/**
 * Module key for an import or re-export target: the resolved file path
 * when the specifier points inside the project, otherwise the raw
 * specifier (a package name). Package keys join against nothing, which
 * is correct: a package has no facts, and reaching a package key is
 * what the gate query is looking for.
 */
function moduleKeyOf(declaration: LoadsModule): string | null {
  const resolved = moduleFileOf(declaration);
  if (resolved !== undefined) {
    return resolved.getFilePath();
  }

  const specifier = moduleSpecifierOf(declaration);
  if (specifier === undefined) {
    return null;
  }
  // ts-morph only sees files already in the project, but the compiler
  // can resolve a dependency's declaration file that nothing loaded
  // yet, and the export-table frontier adds it by this path.
  return compilerResolvedPathOf(declaration, specifier) ?? specifier;
}

/** A reference to an import: what the import is, and what the reference is bound to. */
function emitImportFacts(
  db: Database,
  table: NodeTable,
  referenceId: string,
  declaration: Node,
  importDecl: ImportDeclaration,
  name: string,
): void {
  if (stateImport(db, table, declaration, importDecl, name)) {
    fact(db, "binds", referenceId, nodeId(declaration));
  }
}

/**
 * One import, recorded under every key a question can ask by. The
 * resolved file path is what `moduleExport` joins on. A pack asks by
 * package name, and the same package arrives as a subpath (`pkg/esm`),
 * through a symlinked workspace path with no node_modules in it, or
 * through a barrel in the project that re-exports it. So the specifier
 * as written, its package part, and every package the imported
 * declaration turns out to live in are keys too. An import declaration
 * is referenced from many places, and its keys are written once. False
 * for an import whose module doesn't read.
 */
function stateImport(
  db: Database,
  table: NodeTable,
  declaration: Node,
  importDecl: ImportDeclaration,
  name: string,
): boolean {
  if (table.seenImports.has(declaration)) {
    return true;
  }
  const moduleKey = moduleKeyOf(importDecl);
  if (moduleKey === null) {
    return false;
  }
  table.seenImports.add(declaration);

  const declarationId = nodeId(declaration);
  const specifier = moduleSpecifierOf(importDecl);
  const keys = new Set([
    ...moduleKeysOf(moduleKey, specifier),
    ...packagesBehind(declaration),
    ...unresolvedPathOf(moduleKey, specifier, importDecl),
    ...generatedPackagesOf(table.generated, specifier, importDecl),
  ]);
  for (const key of keys) {
    fact(db, "imports", declarationId, key, name);
  }
  return true;
}

/** `import * as ns` is recorded under "*", so a member read off the namespace resolves to the module's export of that name. */
function stateNamespaceImport(
  db: Database,
  table: NodeTable,
  declaration: NamespaceImport,
): boolean {
  const importDecl = declaration.getFirstAncestorByKind(
    SyntaxKind.ImportDeclaration,
  );
  return (
    importDecl !== undefined &&
    stateImport(db, table, declaration, importDecl, NAMESPACE_IMPORT_NAME)
  );
}

/**
 * The packages whose generated module the import points into, so a pack
 * asks about a generated client by the package's name, the same as for
 * an installed one.
 */
function generatedPackagesOf(
  generated: GeneratedModules,
  specifier: string | undefined,
  importDecl: Node,
): string[] {
  if (specifier === undefined || !generated.declared) {
    return [];
  }
  return generated.packagesAt(
    importDecl.getSourceFile().getFilePath(),
    specifier,
    importDecl.getProject().getCompilerOptions(),
  );
}

/**
 * Where an import that resolves to no file points, as absolute paths. A
 * generator's output directory is one of these until the generator
 * runs, and a pack asks about it by directory. A bare specifier points
 * somewhere through the project's `baseUrl` and `paths`.
 */
function unresolvedPathOf(
  moduleKey: string,
  specifier: string | undefined,
  importDecl: Node,
): string[] {
  if (specifier === undefined || moduleKey !== specifier) {
    return [];
  }
  return specifierTargets(
    importDecl.getSourceFile().getFilePath(),
    specifier,
    importDecl.getProject().getCompilerOptions(),
  );
}

/**
 * The keys an import of one module is recorded under, leaving out the
 * packages its names turn out to be declared in.
 */
function moduleKeysOf(
  moduleKey: string,
  specifier: string | undefined,
): string[] {
  const packageKeys =
    specifier === undefined || specifier.startsWith(".")
      ? []
      : [specifier, ...packageAbove(specifier)];
  return [moduleKey, ...packageKeys, ...packagesDeclaring(moduleKey)];
}

/** The package a specifier imports a subpath of, when it imports one. */
function packageAbove(specifier: string): string[] {
  const owner = packagePartOf(specifier);
  return isSubpathOf(specifier, owner) ? [owner] : [];
}

/**
 * What `import run = require("./run.js")` or an expression that loads a
 * module loads, or null for any other node.
 */
function loadOf(node: Node): RuntimeLoad | null {
  if (!Node.isImportEqualsDeclaration(node)) {
    return runtimeLoadOf(node);
  }
  const specifier = importEqualsSpecifierOf(node);
  return specifier === null ? null : { specifier, gives: "exports" };
}

/**
 * The project file that `require("./run.js")` or
 * `import run = require("./run.js")` loads, or null when the node is
 * something else or loads a package.
 */
export function requiredProjectFile(node: Node): string | null {
  const load = loadOf(node);
  return load?.gives === "exports"
    ? projectFileBehind(node, load.specifier)
    : null;
}

function projectFileBehind(from: Node, specifier: string): string | null {
  const resolved = compilerResolvedPathOf(from, specifier);
  return resolved === null || resolved.includes("/node_modules/")
    ? null
    : resolved;
}

/** Whether a node is a `require` of a project file, whichever file of a folder that is. */
function requiresProjectFile(node: Node): boolean {
  return (
    requiredProjectFile(node) !== null ||
    (folderFilesBehind(node)?.some((one) => one.gives === "exports") ?? false)
  );
}

/** Whether a value is a `require` of a project file, or a variable set to one. */
export function loadsProjectFile(node: Node): boolean {
  const value = Node.isVariableDeclaration(node) ? node.getInitializer() : node;
  return value !== undefined && requiresProjectFile(value);
}

/**
 * Says what module `id` is, when `loads` loads one. It is said of each
 * reference to a name for the module too, since the rule for a member
 * read off a namespace takes the import from what the member is read off.
 */
function emitLoadedModule(db: Database, id: string, loads: Node): void {
  for (const [module, name] of runtimeImportsOf(loads) ?? []) {
    fact(db, "imports", id, module, name);
  }
}

type ImportedNames = ReadonlyArray<readonly [module: string, name: string]>;

/**
 * What a load in a loop imports from each file of a folder, and what a name
 * is when the loop gives it a loaded module.
 */
function folderImportsOf(node: Node): ImportedNames | null {
  const files = folderFilesBehind(node);
  return (
    files?.flatMap(({ file, gives }) =>
      gives === "exports"
        ? requiredNamesOf(file)
        : [[file, NAMESPACE_IMPORT_NAME] as const],
    ) ?? null
  );
}

/**
 * `loaded.register` is what each file a loop loads exports as `register`.
 * The rules find the calls to a function from the import of the callee, so
 * the read has to be one for `loaded.register(app)` to count.
 */
function emitFolderMember(
  db: Database,
  id: string,
  read: PropertyAccessExpression,
): void {
  for (const { file } of folderFilesNamed(read.getExpression()) ?? []) {
    fact(db, "imports", id, file, read.getName());
  }
}

function requiredNamesOf(file: string): ImportedNames {
  return [
    [file, NAMESPACE_IMPORT_NAME],
    [file, WHOLE_EXPORT_NAME],
  ];
}

/**
 * The names a module is imported under by what loads it as the program
 * runs, or null for any other node. `await import(x)` and `require(x)`
 * both give the namespace, the way `import * as ns` does. A `require` also
 * gives whatever `module.exports` was set to, which for a package is what
 * `import x from "p"` gives.
 */
function runtimeImportsOf(loads: Node): ImportedNames | null {
  const load = loadOf(loads);
  if (load === null) {
    return folderImportsOf(loads);
  }
  const { specifier } = load;
  const file =
    load.gives === "exports" ? projectFileBehind(loads, specifier) : null;
  if (file !== null) {
    return requiredNamesOf(file);
  }
  const key = compilerResolvedPathOf(loads, specifier) ?? specifier;
  const names =
    load.gives === "exports"
      ? [NAMESPACE_IMPORT_NAME, DEFAULT_IMPORT_NAME]
      : [NAMESPACE_IMPORT_NAME];
  return [...new Set(moduleKeysOf(key, specifier))].flatMap((module) =>
    names.map((name) => [module, name] as const),
  );
}

/**
 * What `require("p").load` imports, the way `import { load } from "p"`
 * does, or null for any other node. A project file gives null, since a
 * member of one may be a property of whatever it exports.
 */
function packageMemberOf(value: Expression): ImportedNames | null {
  const read = peelValue(value);
  if (
    !Node.isPropertyAccessExpression(read) ||
    requiresProjectFile(read.getExpression())
  ) {
    return null;
  }
  const modules = runtimeImportsOf(read.getExpression())?.map(([one]) => one);
  return modules === undefined
    ? null
    : [...new Set(modules)].map((one) => [one, read.getName()] as const);
}

function emitRuntimeImportFacts(
  db: Database,
  id: string,
  call: CallExpression,
): boolean {
  const imported = runtimeImportsOf(call);
  for (const [module, name] of imported ?? []) {
    fact(db, "imports", id, module, name);
  }
  return imported !== null;
}

/**
 * The packages an imported name is declared in, which a project barrel
 * that re-exports the library hides from the specifier. What a namespace
 * import brings in is the whole module, so for one of those this is the
 * package the module's file is in.
 */
function packagesBehind(declaration: Node): string[] {
  const symbol = declaration.getSymbol();
  if (symbol === undefined) {
    return [];
  }
  const aliased = resolveAliasedSymbol(symbol) ?? symbol;
  return aliased
    .getDeclarations()
    .filter(declaresAValue)
    .flatMap((one) => packagesDeclaring(one.getSourceFile().getFilePath()));
}

/** The name the source module exports this import-shaped declaration under. */
function importedNameOf(declaration: Node): string {
  if (Node.isImportSpecifier(declaration)) {
    return declaration.getName();
  }

  if (Node.isNamespaceImport(declaration)) {
    return NAMESPACE_IMPORT_NAME;
  }

  return DEFAULT_IMPORT_NAME;
}

/** The module an import's declaration comes from, null when its path isn't finished. */
export function importSpecifierOf(declaration: Node): string | null {
  if (Node.isImportSpecifier(declaration)) {
    return moduleSpecifierOf(declaration.getImportDeclaration()) ?? null;
  }
  if (Node.isImportEqualsDeclaration(declaration)) {
    return importEqualsSpecifierOf(declaration);
  }
  const owner = Node.isNamespaceImport(declaration)
    ? declaration.getParent()
    : declaration;
  if (Node.isImportClause(owner)) {
    const importDecl = owner.getParent();
    if (Node.isImportDeclaration(importDecl)) {
      return moduleSpecifierOf(importDecl) ?? null;
    }
  }
  return null;
}

/** "@scope/pkg/sub" and "pkg/sub" both name their package. */
export function packagePartOf(specifier: string): string {
  const parts = specifier.split("/");
  const take = specifier.startsWith("@") ? 2 : 1;
  return parts.slice(0, take).join("/");
}

/**
 * A member reached through a type annotation is not evidence of where
 * the value came from. An object written locally and annotated with a
 * library's interface resolves its members to that interface, and
 * taking those at face value hands a local function the library's name.
 * So only a declaration that introduces a value counts.
 */
function declaresAValue(declaration: Node): boolean {
  return (
    !Node.isPropertySignature(declaration) &&
    !Node.isMethodSignature(declaration)
  );
}

/**
 * The packages a file inside node_modules speaks for. Usually one.
 * Types published separately are the exception: a declaration in
 * `@types/foo` is how `foo` describes itself, and a pack refers to the
 * package people import, so both have to be listed.
 */
export function packagesDeclaring(filePath: string): string[] {
  const marker = "/node_modules/";
  const at = filePath.lastIndexOf(marker);
  if (at === -1) {
    return [];
  }
  const rest = filePath.slice(at + marker.length);
  // TypeScript ships its own lib files, which declare every global
  // there is, and a call to one of those says nothing about anybody's
  // dependency. The compiler API is in that same directory, so match on
  // the lib files rather than on the directory they are in.
  if (rest.startsWith("typescript/lib/lib.") && rest.endsWith(".d.ts")) {
    return [];
  }
  const owner = packagePartOf(rest);
  return [owner, ...packagesDescribedByTypes(owner)];
}

/** A `.d.ts` file an installed package or the language ships. */
function isLibraryDeclarationFile(file: SourceFile): boolean {
  return file.isDeclarationFile() && file.isInNodeModules();
}

/**
 * A name declared at the top of a library's own declaration file, or of
 * a namespace in one, is that library's name however the project got to
 * it: a member of a namespace a project barrel re-exports, a member of a
 * default import of a module written with `export =`, or a global the
 * library declares. The reference already arrived at the declaration, so
 * the declaration is where the library is written down, once.
 */
function emitLibraryDeclarationFacts(
  db: Database,
  declaration: Node,
  declarationId: string,
  name: string,
): void {
  const statement = Node.isVariableDeclaration(declaration)
    ? declaration.getVariableStatement()
    : declaration;
  const scope = statement?.getParent();
  if (
    scope === undefined ||
    !(Node.isSourceFile(scope) || Node.isModuleBlock(scope)) ||
    !isLibraryDeclarationFile(declaration.getSourceFile())
  ) {
    return;
  }
  for (const owner of packagesDeclaring(
    declaration.getSourceFile().getFilePath(),
  )) {
    fact(db, "imports", declarationId, owner, name);
  }
}

/**
 * The dotted name a callee goes by when only library declaration files
 * declare it, as with `Object.assign` or `console.log`. No file imports
 * a global, and this is what a pack word keys on in place of an import.
 */
export function globalNameOf(callee: Node): string | null {
  const dotted = dottedPathOf(callee);
  if (dotted === null) {
    return null;
  }
  let root = callee;
  while (Node.isPropertyAccessExpression(root)) {
    root = root.getExpression();
  }
  const member = Node.isPropertyAccessExpression(callee)
    ? callee.getNameNode()
    : callee;
  return declaredOnlyByLibraries(root) && declaredOnlyByLibraries(member)
    ? dotted
    : null;
}

function declaredOnlyByLibraries(name: Node): boolean {
  const declarations = declarationsOf(name);
  return declarations.length > 0 && !declaredInProgram(declarations);
}

/**
 * Whether the program binds this name itself, to an import or to a
 * declaration in one of its own files. A local `setTimeout`, or one
 * imported from a module, is not the runtime's global of that name. A
 * name nothing declares, as in a project without the runtime's types,
 * is not bound.
 */
export function boundInProgram(name: Node): boolean {
  return declaredInProgram(declarationsOf(name));
}

function declarationsOf(name: Node): Node[] {
  return symbolOf(name)?.getDeclarations() ?? [];
}

function declaredInProgram(declarations: readonly Node[]): boolean {
  return declarations.some(
    (one) => !isLibraryDeclarationFile(one.getSourceFile()),
  );
}

/**
 * "@types/foo" describes "foo", and "@types/scope__name" describes
 * "@scope/name". A double underscore is how a scope is spelled here and
 * also a legal character in a plain name, so both spellings are listed
 * and whichever a pack asked for will match.
 */
function packagesDescribedByTypes(owner: string): string[] {
  if (!owner.startsWith("@types/")) {
    return [];
  }
  const name = owner.slice("@types/".length);
  const scoped = name.split("__");
  return scoped.length === 2 ? [name, `@${scoped[0]}/${scoped[1]}`] : [name];
}

/**
 * The node a value's facts are keyed under. `emitValue` records the
 * value inside the wrappers, so anything asking the rules about
 * `local as H` has to ask about `local`, or it looks up an id nothing
 * ever emitted a fact for.
 */
export function factKeyOf(value: Node): Node {
  return Node.isExpression(value) ? peelValue(value) : value;
}

/** The name an index expression states, when it states one at all. */
export function literalIndexOf(index: Expression | undefined): string | null {
  if (index === undefined) {
    return null;
  }
  if (Node.isNumericLiteral(index)) {
    return String(index.getLiteralValue());
  }
  if (
    Node.isStringLiteral(index) ||
    Node.isNoSubstitutionTemplateLiteral(index)
  ) {
    return index.getLiteralValue();
  }
  return null;
}

/**
 * The names a key's type allows, when the type is a string or number
 * literal or a union of them, as `kind: "created" | "deleted"` or
 * `name as keyof typeof table` is. Any other type allows every name,
 * which is an empty list.
 */
function keyNamesOf(db: Database, key: Node): string[] {
  const { value: type, reads } = withReadsNoted(() => typeOf(key, "all"));
  const keyIn = key.getSourceFile().getFilePath();
  for (const typedIn of reads.files()) {
    fact(db, "typesKeysOf", typedIn, keyIn);
  }

  const members = type.isUnion() ? type.getUnionTypes() : [type];
  const names: string[] = [];
  for (const member of members) {
    const value = member.getLiteralValue();
    if (typeof value !== "string" && typeof value !== "number") {
      return [];
    }
    names.push(String(value));
  }
  return names;
}

/**
 * Which entries a read at a key worked out at run time may take: the
 * ones under the names its key allows, the ones whose name starts and
 * ends the way a template key is written, or any of them. A rule cannot
 * say "any, unless the key is narrowed", so only one of these is stated.
 */
function emitEntryChoice(
  db: Database,
  site: string,
  container: string,
  key: Node,
): void {
  const names = keyNamesOf(db, key);
  for (const name of names) {
    fact(db, "choosesNamedEntry", site, container, name);
  }
  if (names.length > 0) {
    return;
  }
  const ends = templateEnds(key);
  if (ends !== null) {
    fact(db, "choosesEntryLike", site, container, ends.start, ends.end);
    return;
  }
  fact(db, "choosesEntry", site, container);
}

/**
 * What a template key writes before and after what it interpolates:
 * `` `on_${kind}` `` starts with `on_` and ends with nothing. Null for
 * any other key, and for one that writes neither.
 */
function templateEnds(key: Node): { start: string; end: string } | null {
  if (!Node.isTemplateExpression(key)) {
    return null;
  }
  const start = key.getHead().getLiteralText();
  const end = key.getTemplateSpans().at(-1)?.getLiteral().getLiteralText();
  return start === "" && (end ?? "") === "" ? null : { start, end: end ?? "" };
}

/**
 * The facts for one property of an object written out, and the entry it
 * puts in the object. Null for one that puts nothing a fact can name,
 * such as a getter.
 */
function emitObjectEntry(
  db: Database,
  table: NodeTable,
  entry: ObjectEntry,
): WrittenEntry | null {
  if (Node.isSpreadAssignment(entry.property)) {
    return spreadEntry(table, entry.property);
  }
  const held = emitObjectProperty(db, table, entry);
  return held === null ? null : { key: held, form: VALUE_ENTRY };
}

/** One property of an object written out, and the position its entry takes among the object's entries. */
interface ObjectEntry {
  readonly objectId: string;
  readonly property: Node;
  readonly position: number;
}

/** The key of what a named or computed property puts in the object, after its facts are stated. */
function emitObjectProperty(
  db: Database,
  table: NodeTable,
  entry: ObjectEntry,
): string | null {
  const { property } = entry;
  if (Node.isPropertyAssignment(property)) {
    const initializer = property.getInitializer();
    if (initializer === undefined) {
      return null;
    }
    const held = emitValue(db, table, initializer);
    emitHeld(db, table, entry, held);
    return held;
  }

  if (Node.isShorthandPropertyAssignment(property)) {
    // `{ handler }` is whatever the name refers to.
    const held = emitValue(db, table, property.getNameNode());
    emitHeld(db, table, entry, held);
    return held;
  }

  if (Node.isMethodDeclaration(property)) {
    const methodId = nodeId(property);
    table.byId.set(methodId, property);
    fact(db, "func", methodId);
    emitFunctionFacts(db, table, property);
    emitHeld(db, table, entry, methodId);
    return methodId;
  }
  return null;
}

/** A spread's entry is the collection it unpacks, whose entries a reader puts in its place. */
function spreadEntry(
  table: NodeTable,
  spread: SpreadElement | SpreadAssignment,
): WrittenEntry {
  return {
    key: keyLeftUnstated(table, spread.getExpression()),
    form: SPREAD_ENTRY,
  };
}

/** A template literal's text and the values it puts between the text, in source order. */
function templatePieces(
  table: NodeTable,
  template: TemplateExpression,
): TemplatePiece[] {
  return [
    { text: template.getHead().getLiteralText() },
    ...template
      .getTemplateSpans()
      .flatMap((span) => [
        { hole: keyLeftUnstated(table, span.getExpression()) },
        { text: span.getLiteral().getLiteralText() },
      ]),
  ];
}

/**
 * The key `emitValue` gives an expression, with its facts left for the
 * reader that follows the key. The README says why they wait.
 */
function keyLeftUnstated(table: NodeTable, value: Expression): string {
  const expression = peelValue(value);
  const id = nodeId(expression);
  table.byId.set(id, expression);
  return id;
}

/**
 * An object literal's property, under the name it is written with. A
 * computed key, `[kind]: handler`, is under a name only the program
 * knows, which is what `holdsUnderKey` says, and `computedKeyAt` says
 * which expression computes it.
 */
function emitHeld(
  db: Database,
  table: NodeTable,
  entry: ObjectEntry,
  held: string,
): void {
  const { objectId, property, position } = entry;
  const written = propertyNameOf(property);
  if (written !== null) {
    fact(db, "holdsProperty", objectId, written, held);
    return;
  }
  fact(db, "holdsUnderKey", objectId, held);
  const name =
    Node.isPropertyAssignment(property) || Node.isMethodDeclaration(property)
      ? property.getNameNode()
      : null;
  if (name !== null && Node.isComputedPropertyName(name)) {
    // Kept as written rather than through `keyLeftUnstated`, which peels
    // a cast off: `nameOf` reads a key the way `readName` reads the
    // expression the source wrote.
    const key = name.getExpression();
    const keyId = nodeId(key);
    table.byId.set(keyId, key);
    fact(db, "computedKeyAt", objectId, String(position), keyId);
  }
}

/**
 * Whether an expression spells the process environment. The check is on
 * how it is written, since a pack declares the environment as the
 * dotted path a program spells, and the global it names has no
 * declaration to resolve to.
 */
export function isEnvironmentObject(table: NodeTable, node: Node): boolean {
  return spellsOneOf(table.environmentObjects, node);
}

/** Whether an expression spells one of the output streams a pack declared. */
export function isStreamObject(table: NodeTable, node: Node): boolean {
  return spellsOneOf(table.streamObjects, node);
}

/** The declared stream path an expression spells, or null for any other expression. */
export function spelledStreamPath(table: NodeTable, node: Node): string | null {
  const path = dottedPathOf(node);
  return path !== null && table.streamObjects.includes(path) ? path : null;
}

function spellsOneOf(paths: readonly string[], node: Node): boolean {
  if (paths.length === 0) {
    return false;
  }
  const path = dottedPathOf(node);
  return path !== null && paths.includes(path);
}

/**
 * An element access whose index the source computes: the read the rules
 * follow back to whoever wrote the key. A literal index already spells
 * it, so that stays a property read like any other.
 */
export function isKeyedRead(node: Node): node is ElementAccessExpression {
  if (!Node.isElementAccessExpression(node)) {
    return false;
  }
  const argument = node.getArgumentExpression();
  return argument !== undefined && literalIndexOf(argument) === null;
}

/**
 * Every expression in a file that spells the environment. A dotted read
 * off it is not one: `process.env.PORT` spells its variable outright
 * and hands the object to nobody, so a file with only those has nothing for
 * the rules to follow. A file that never writes a declared path cannot
 * contain one, and reading its text costs far less than walking it.
 */
export function environmentObjectsIn(
  table: NodeTable,
  sourceFile: SourceFile,
): Node[] {
  return spellingsHandedOn(table.environmentObjects, sourceFile);
}

/** The same for the output streams: `out.write(...)` hands nothing on. */
export function streamObjectsIn(
  table: NodeTable,
  sourceFile: SourceFile,
): Node[] {
  return spellingsHandedOn(table.streamObjects, sourceFile);
}

function spellingsHandedOn(
  paths: readonly string[],
  sourceFile: SourceFile,
): Node[] {
  if (paths.length === 0) {
    return [];
  }
  const text = sourceFile.getFullText();
  if (!paths.some((path) => text.includes(path))) {
    return [];
  }
  const file = sourceFile.compilerNode;
  const found: Node[] = [];
  forEachDescendantWhere(
    sourceFile,
    (raw) =>
      ts.isPropertyAccessExpression(raw) &&
      paths.includes(compilerDottedPathOf(raw, file) ?? ""),
    (node) => {
      if (flowsOnward(node)) {
        found.push(node);
      }
      return false;
    },
  );
  return found;
}

/** `dottedPathOf`, read off the compiler node so nothing is wrapped to ask. */
function compilerDottedPathOf(
  raw: ts.Node,
  file: ts.SourceFile,
): string | null {
  if (ts.isIdentifier(raw)) {
    return raw.getText(file);
  }
  if (ts.isMetaProperty(raw)) {
    const keyword = ts.tokenToString(raw.keywordToken);
    return `${keyword}.${raw.name.getText(file)}`;
  }
  if (!ts.isPropertyAccessExpression(raw)) {
    return null;
  }
  const object = compilerDottedPathOf(raw.expression, file);
  return object === null ? null : `${object}.${raw.name.getText(file)}`;
}

/** Whether anything but a named read of one variable is done with the object. */
function flowsOnward(node: Node): boolean {
  const parent = node.getParent();
  if (Node.isPropertyAccessExpression(parent)) {
    return parent.getExpression() !== node;
  }
  if (Node.isElementAccessExpression(parent)) {
    return parent.getExpression() !== node || isKeyedRead(parent);
  }
  return true;
}

/**
 * The dotted path an expression spells, when every part of it is an
 * identifier or it starts at `import.meta`, as `import.meta.env` does.
 */
export function dottedPathOf(expression: Node): string | null {
  if (Node.isIdentifier(expression)) {
    return expression.getText();
  }
  if (Node.isMetaProperty(expression)) {
    const keyword = ts.tokenToString(expression.getKeywordToken());
    return `${keyword}.${expression.getName()}`;
  }
  if (!Node.isPropertyAccessExpression(expression)) {
    return null;
  }
  const object = dottedPathOf(expression.getExpression());
  return object === null ? null : `${object}.${expression.getName()}`;
}

function isPlainAssignment(node: Node): node is BinaryExpression {
  return (
    Node.isBinaryExpression(node) &&
    node.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  );
}

/** `a || b` or `a ?? b`: an expression that is one of its branches. */
function asFallbackExpression(expression: Expression): BinaryExpression | null {
  if (!Node.isBinaryExpression(expression)) {
    return null;
  }
  const operator = expression.getOperatorToken().getKind();
  return operator === SyntaxKind.BarBarToken ||
    operator === SyntaxKind.QuestionQuestionToken
    ? expression
    : null;
}

/**
 * Record that `value` is a value of interest and emit the facts that
 * let the rules resolve it: its own identity, and a binds edge when it
 * is an identifier or property access referencing a declaration.
 *
 * Exported for the store: file extraction only reaches values that
 * hang off exports, so a query rooted anywhere else (a registration
 * call's argument, say) seeds its own value through this.
 */
export function emitValue(
  db: Database,
  table: NodeTable,
  value: Expression,
): string {
  const expression = peelValue(value);

  // Ahead of the guard below, since the key is the class's rather than
  // this node's and every read of `this` has to arrive at the same one.
  if (expression.getKind() === SyntaxKind.ThisKeyword) {
    const receiver = receiverKeyOf(db, table, expression);
    if (receiver !== null) {
      return receiver;
    }
  }

  const id = nodeId(expression);
  table.byId.set(id, expression);

  // A value can contain itself: `const routes = [{ handler: routes }]`
  // goes array to object to the name and back to the array. The facts
  // for this expression are already being written, so the name refers
  // back to it and no further, which is what the code says. Nothing
  // resolves through such a name, and the caller is told so.
  if (table.seenValues.has(expression)) {
    return id;
  }
  table.seenValues.add(expression);

  if (isFunctionRoot(expression)) {
    fact(db, "func", id);
    emitFunctionFacts(db, table, expression);
    return id;
  }

  // `exports.list` read in the file that wrote it is the same value another
  // file gets with `require`, so the rules for a module follow it.
  if (isOwnExportsObject(expression)) {
    if (isExportedObject(expression)) {
      const file = expression.getSourceFile().getFilePath();
      fact(db, "imports", id, file, NAMESPACE_IMPORT_NAME);
      fact(db, "imports", id, file, WHOLE_EXPORT_NAME);
    }
    return id;
  }
  const written = exportReadBy(expression);
  if (written !== null && Node.isExpression(written)) {
    fact(db, "binds", id, emitValue(db, table, written));
    return id;
  }

  if (Node.isPropertyAccessExpression(expression)) {
    // Both readings are emitted and whichever finds facts wins. The
    // symbol route works when the property resolves to a declaration,
    // and the structural route works when the object is a literal with a
    // value under that property.
    fact(
      db,
      "readsProperty",
      id,
      emitValue(db, table, expression.getExpression()),
      memberReadName(expression),
    );
    emitFolderMember(db, id, expression);
    if (isEnvironmentObject(table, expression)) {
      fact(db, "environmentObject", id);
    }
    if (isStreamObject(table, expression)) {
      fact(db, "streamObject", id);
    }
    if (table.unasked?.leave(expression) !== true) {
      emitReferenceFacts(db, table, expression);
    }
    return id;
  }

  if (writesUndefined(expression)) {
    fact(db, "placeholderValue", id);
    return id;
  }

  if (Node.isIdentifier(expression)) {
    emitReferenceFacts(db, table, expression);
    return id;
  }

  if (Node.isElementAccessExpression(expression)) {
    // `routes[0]` and `routes["list"]` say the same thing as
    // `routes.list`: the value the container has under a name.
    const index = literalIndexOf(expression.getArgumentExpression());
    if (index !== null) {
      fact(
        db,
        "readsProperty",
        id,
        emitValue(db, table, expression.getExpression()),
        index,
      );
      emitRestEntryRead(db, id, expression.getExpression(), index);
      return id;
    }
    // A computed index states the container and the expression the key
    // comes from. Which containers are the environment is the rules'
    // business, so the fact says nothing about that either way.
    const argument = expression.getArgumentExpression();
    if (argument !== undefined) {
      const container = emitValue(db, table, expression.getExpression());
      fact(db, "readsKeyed", id, container, emitValue(db, table, argument));
      emitEntryChoice(db, id, container, argument);
    }
    fact(db, "writtenValue", id);
    return id;
  }

  if (Node.isArrayLiteralExpression(expression)) {
    // An array has its elements under their positions, which is what
    // lets the property rule cover `routes[0]` unchanged.
    fact(db, "objectValue", id);
    const entries: WrittenEntry[] = [];
    for (const [position, element] of expression.getElements().entries()) {
      const held = emitValue(db, table, element);
      fact(db, "holdsProperty", id, String(position), held);
      entries.push(
        Node.isSpreadElement(element)
          ? spreadEntry(table, element)
          : { key: held, form: VALUE_ENTRY },
      );
    }
    addEntryRows(rowsInto(db), id, entries);
    return id;
  }

  if (Node.isObjectLiteralExpression(expression)) {
    fact(db, "objectValue", id);
    const entries: WrittenEntry[] = [];
    for (const property of expression.getProperties()) {
      const entry = emitObjectEntry(db, table, {
        objectId: id,
        property,
        position: entries.length,
      });
      if (entry !== null) {
        entries.push(entry);
      }
    }
    addEntryRows(rowsInto(db), id, entries);
    return id;
  }

  // `a || b` and `a ?? b` say the value is one of the branches, so each
  // branch is written down and the rules take whichever one resolves.
  const fallback = asFallbackExpression(expression);
  if (fallback !== null) {
    fact(db, "fallbackBranch", id, emitValue(db, table, fallback.getLeft()));
    fact(db, "fallbackBranch", id, emitValue(db, table, fallback.getRight()));
    return id;
  }

  // `const list = exports.list = (req, res) => {}` gives the name the
  // value on the right.
  if (isPlainAssignment(expression)) {
    fact(db, "binds", id, emitValue(db, table, expression.getRight()));
    return id;
  }

  if (
    Node.isCallExpression(expression) &&
    emitRuntimeImportFacts(db, id, expression)
  ) {
    return id;
  }

  if (Node.isNewExpression(expression) && isMapConstruction(expression)) {
    fact(db, "collectionValue", id);
    emitMapEntries(db, table, id, expression);
  }

  // Making one of a class is calling it: the rules read `Foo()` as
  // arriving at an instance, and `new Foo(dao)` puts its argument in
  // the constructor's parameter the way any call does.
  if (Node.isCallExpression(expression) || Node.isNewExpression(expression)) {
    emitCallFacts(db, table, expression);
    fact(db, "writtenValue", id);
    return id;
  }

  // The value evaluator reads a ternary with its test, so it stays a
  // written value. Its branches are stated for a call through one, as
  // `(c ? T[k] : undefined)(args)` is, the way Python and Ruby state them.
  if (Node.isConditionalExpression(expression)) {
    for (const branch of [
      expression.getWhenTrue(),
      expression.getWhenFalse(),
    ]) {
      fact(db, "conditionalBranch", id, emitValue(db, table, branch));
    }
  }

  if (Node.isTemplateExpression(expression)) {
    addTemplateRows(rowsInto(db), id, templatePieces(table, expression));
  }

  // A tag is handed the template's pieces, so the pieces go under the
  // whole expression, which is what an argument written that way is.
  if (Node.isTaggedTemplateExpression(expression)) {
    const template = expression.getTemplate();
    addTemplateRows(
      rowsInto(db),
      id,
      Node.isTemplateExpression(template)
        ? templatePieces(table, template)
        : [{ text: template.getLiteralText() }],
    );
  }

  // The tag's own facts are stated when a reader asks for them, since no
  // rule follows an element to the component it renders.
  const tag = jsxTagOf(expression);
  if (tag !== null) {
    const tagId = nodeId(tag);
    table.byId.set(tagId, tag);
    fact(db, "jsxElement", id, tagId);
  }

  if (Node.isClassExpression(expression)) {
    emitValuesInFields(db, table, expression);
  }

  if (expression.getKind() === SyntaxKind.NullKeyword) {
    fact(db, "nullValue", id);
  }

  // Everything left is written out here and refers to nothing further:
  // a template literal, a tag call's result, a ternary. A name for one
  // of these ends its chain here, and the caller decides whether what
  // it found is the thing it was looking for.
  fact(db, "writtenValue", id);
  return id;
}

/**
 * The key `this` joins on, one per class, and null where `this` means
 * something the rules have nothing to say about.
 *
 * A `function` declaration takes a receiver of its own, so `this` inside
 * one is not the class around it. An arrow and a function expression
 * both keep the enclosing `this`, which is why the walk goes through
 * them. Whichever method read it makes no difference to any rule, so
 * one node per class is enough. In a static member `this` is the class.
 *
 * The class's own facts go in here as well, since a read off the
 * receiver goes through what the class contains and a lazy extraction
 * may never have reached the class any other way.
 */
function receiverKeyOf(
  db: Database,
  table: NodeTable,
  expression: Node,
): string | null {
  for (let at = expression.getParent(); at !== undefined; at = at.getParent()) {
    if (Node.isFunctionDeclaration(at)) {
      return null;
    }
    if (Node.isClassDeclaration(at)) {
      emitClassFacts(db, table, at);
      const onClass = thisIsTheClass(expression);
      const receiver = onClass ? nodeId(at) : `${nodeId(at)}#this`;
      if (!onClass) {
        fact(db, "instanceOf", receiver, nodeId(at));
      }
      const member = enclosingClassMember(expression);
      if (member !== undefined) {
        fact(
          db,
          "selfReceiver",
          nodeId(member),
          receiver,
          onClass ? SELF_AS_CLASS_NAME : SELF_AS_INSTANCE_NAME,
        );
      }
      return receiver;
    }
  }
  return null;
}

/**
 * The name a class records a member under. A static is read off the class
 * itself, so its name is spelled as a class member's.
 */
function recordedMemberName(
  owner: ClassDeclaration,
  member: MethodDeclaration | PropertyDeclaration,
): string {
  const name = memberNameOf(member);
  return member.isStatic() && spellsClassMembers(owner)
    ? classMemberName(name)
    : name;
}

/**
 * Whether a class's statics are spelled as class members. A library's
 * class keeps plain names, so a pack that matches one of its statics by
 * the name the library exports still finds it.
 */
function spellsClassMembers(declaration: ClassDeclaration): boolean {
  const file = declaration.getSourceFile();
  return !file.isDeclarationFile() && !file.isInNodeModules();
}

/**
 * Whether `this` here is the class itself, as it is in a static member.
 * The nearest member decides, since an arrow function keeps the `this`
 * of the member around it.
 */
function thisIsTheClass(expression: Node): boolean {
  const member = enclosingClassMember(expression);
  if (member === undefined || Node.isConstructorDeclaration(member)) {
    return false;
  }
  return Node.isClassStaticBlockDeclaration(member) || member.isStatic();
}

/** The member of a class an expression is written in: a method, an accessor, a field's initializer or a static block. */
function enclosingClassMember(expression: Node) {
  return expression.getFirstAncestor(
    (at) =>
      Node.isClassStaticBlockDeclaration(at) ||
      Node.isConstructorDeclaration(at) ||
      Node.isMethodDeclaration(at) ||
      Node.isPropertyDeclaration(at) ||
      Node.isGetAccessorDeclaration(at) ||
      Node.isSetAccessorDeclaration(at),
  );
}

/**
 * The name a property read looks its member up by. A read off the class
 * itself, `Orders.list` or `this.list` in a static method, finds a
 * static, and a read off anything else finds what an instance has.
 */
function memberReadName(read: PropertyAccessExpression): string {
  return readsOffClassItself(read.getExpression())
    ? classMemberName(read.getName())
    : read.getName();
}

function readsOffClassItself(receiver: Expression): boolean {
  const written = peelValue(receiver);
  if (written.getKind() === SyntaxKind.ThisKeyword) {
    return thisIsTheClass(written);
  }
  return isClassReference(written, new Set());
}

/** Whether an expression is a name or a property read that refers to a class. */
function isClassReference(written: Node, seen: Set<Node>): boolean {
  if (Node.isPropertyAccessExpression(written)) {
    return refersToAClass(written.getNameNode(), seen);
  }
  return Node.isIdentifier(written) && refersToAClass(written, seen);
}

/**
 * Whether a name is a class whose statics are spelled as class members,
 * through an import or not, or a variable every write gives such a class,
 * as in `const Jobs = ReportJob`.
 */
function refersToAClass(nameNode: Node, seen: Set<Node>): boolean {
  const symbol = referencedSymbol(nameNode);
  const target = symbol?.isAlias() ? resolveAliasedSymbol(symbol) : symbol;
  return (target?.getDeclarations() ?? []).some(
    (declaration) =>
      (Node.isClassDeclaration(declaration) &&
        spellsClassMembers(declaration)) ||
      holdsAClass(declaration, seen),
  );
}

function holdsAClass(declaration: Node, seen: Set<Node>): boolean {
  if (!Node.isVariableDeclaration(declaration) || seen.has(declaration)) {
    return false;
  }
  seen.add(declaration);
  const { values } = writesToBinding(declaration);
  return (
    values.length > 0 &&
    values.every((value) => isClassReference(peelValue(value), seen))
  );
}

/**
 * The write a name comes down to, by the policy every adapter shares.
 * Null when the writes settle on nothing.
 */
function settledWrite<T extends Node>(
  values: ReadonlyArray<T>,
  inOrder: boolean,
): T | null {
  const key = valueLeftByWrites(describeWrites(values), inOrder);
  if (key === null) {
    return null;
  }
  return values[Number(key)] ?? null;
}

/**
 * What a declaration's name comes down to for another module, or for a
 * read the walk doesn't get to. A name written once is its initializer,
 * and `binds` says so. A name the module writes again is what the module
 * leaves in it once it's done.
 *
 * A name of a function has no such end, so `valueLeftByWrites` looks for
 * the one write its other writes agree with. When it finds none, each
 * write is recorded with `mayHold`.
 */
function emitBindingValues(
  db: Database,
  table: NodeTable,
  declaration: VariableDeclaration,
): void {
  const declarationId = nodeId(declaration);

  if (!isWrittenAgain(declaration)) {
    const initializer = declaration.getInitializer();
    // `const mod = await import("x")` is `import * as mod from "x"`
    // written at run time, so it is recorded as one.
    const imported =
      initializer === undefined
        ? null
        : (runtimeImportsOf(initializer) ?? packageMemberOf(initializer));
    for (const [module, name] of imported ?? []) {
      fact(db, "imports", declarationId, module, name);
    }
    if (initializer !== undefined && imported === null) {
      fact(db, "binds", declarationId, emitValue(db, table, initializer));
    }
    const over = loopCollectionOf(declaration);
    if (over !== null) {
      fact(db, "elementOf", declarationId, emitValue(db, table, over));
      emitLoadedModule(db, declarationId, declaration);
    }
    return;
  }

  if (stateKnownRead(db, table, declaration, declaration)) {
    return;
  }

  const { values, inOrder } = writesToBinding(declaration);
  const settled = settledWrite(values, inOrder);
  if (settled === null) {
    reassignedUnstated.add(declarationId);
    emitCandidateWrites(db, table, declaration);
    return;
  }

  fact(db, "endsHolding", declarationId, emitValue(db, table, settled));
}

/**
 * Each value a write gives a name whose writes don't settle on one, as
 * `mayHold`, the way the Ruby and Python facts state them. A write whose
 * value is written nowhere, such as `count += 1`, `[a, b] = pair` or a
 * loop variable's element, adds `writesUnstated`, and `writesAllStated`
 * says every write had a value.
 */
function emitCandidateWrites(
  db: Database,
  table: NodeTable,
  declaration: VariableDeclaration,
): void {
  const declarationId = nodeId(declaration);
  let unstated = false;
  for (const value of valuesOfEachWrite(declaration)) {
    if (value === null) {
      unstated = true;
      continue;
    }

    fact(db, "mayHold", declarationId, emitValue(db, table, value));
  }

  fact(db, unstated ? "writesUnstated" : "writesAllStated", declarationId);
}

const reassignedUnstated = new Set<string>();

/** How many names written again this run gave no one value, where the walk over the file couldn't say what a read gets. */
export function reassignedNamesUnstated(): number {
  return reassignedUnstated.size;
}

export function forgetReassignedNamesUnstated(): void {
  reassignedUnstated.clear();
}

/**
 * What a class field comes down to. `writesToField` says whether the
 * field takes one value every reader sees, which is the case a
 * constructor assignment makes, and the shared policy settles the rest.
 * A field it settles on nothing for comes down to nothing rather than
 * to its first value.
 */
function emitFieldValues(
  db: Database,
  table: NodeTable,
  declaration: PropertyDeclaration,
): void {
  const settled = settledFieldValue(declaration);
  if (settled === null || !Node.isExpression(settled)) {
    return;
  }

  fact(db, "binds", nodeId(declaration), emitValue(db, table, settled));
}

/** The one value every body of the class leaves in a field, or null. */
function settledFieldValue(declaration: FieldDeclaration): Node | null {
  const { values, inOrder } = writesToField(declaration);
  return settledWrite(values, inOrder);
}

/**
 * What reading `this.dao` off a parameter property comes down to. The
 * field and the parameter are one declaration, so the read binds to
 * what the field ends up with, which is the parameter itself unless the
 * constructor writes over it.
 */
function emitParameterPropertyRead(
  db: Database,
  table: NodeTable,
  referenceId: string,
  declaration: ParameterDeclaration,
): void {
  const settled = settledFieldValue(declaration);
  if (settled === null) {
    return;
  }
  fact(db, "binds", referenceId, storedKey(db, table, settled));
}

/**
 * What a name taken off a container by destructuring comes down to.
 *
 * `const { handler } = holder` reads `holder.handler` and `const { [key]:
 * value } = holder` reads `holder[key]`, so each is written down as that
 * read. No recognizer asks about the position an array pattern takes yet.
 *
 * A default is a second value the name could be. When the container has
 * the property and it is a different function, two candidates reach the
 * name and the store returns neither. Beside no read, a default would be
 * the one candidate, so it is written down only for a parameter, where a
 * call through the name may run it. A name written again is left out.
 */
export function emitBindingElementFacts(
  db: Database,
  table: NodeTable,
  element: BindingElement,
): string {
  const id = nodeId(element);
  table.byId.set(id, element);
  // One pattern is read from every name it binds, and the container
  // behind it would be walked whole each time it is asked about.
  if (table.seenBindings.has(element)) {
    return id;
  }
  table.seenBindings.add(element);
  if (isWrittenAgain(element)) {
    reassignedUnstated.add(id);
    return id;
  }

  const hasRead = emitPropertyTaken(db, table, element);
  const fallback = element.getInitializer();
  if (
    fallback !== undefined &&
    (hasRead || Node.isParameterDeclaration(takenApartBy(element)))
  ) {
    fact(db, "binds", id, emitValue(db, table, fallback));
  }
  emitLoopPart(db, table, element);

  const pattern = element.getParent();
  const parameter = Node.isObjectBindingPattern(pattern)
    ? pattern.getParent()
    : undefined;
  if (
    element.getDotDotDotToken() !== undefined &&
    parameter !== undefined &&
    Node.isParameterDeclaration(parameter)
  ) {
    const parameterId = nodeId(parameter);
    table.byId.set(parameterId, parameter);
    fact(db, "restOf", id, parameterId);
  }
  return id;
}

/**
 * The collection a `for...of` or `for await...of` loop goes through, when
 * the declaration is the one its head writes. The loop gives the
 * variable one element each time round, as `map` gives its callback's
 * parameter one.
 */
function loopCollectionOf(declaration: VariableDeclaration): Expression | null {
  const loop = declaration.getParent().getParent();
  return Node.isForOfStatement(loop) ? loop.getExpression() : null;
}

/**
 * The collection a declaration is given one element of, by the rules the
 * `elementOf` facts follow: the variable of a `for...of` that nothing
 * writes again, or the first parameter of a function written into `map`
 * or `forEach`. Null for any other declaration.
 */
export function collectionGivenTo(declaration: Node): Expression | null {
  if (Node.isVariableDeclaration(declaration)) {
    return isWrittenAgain(declaration) ? null : loopCollectionOf(declaration);
  }
  const callback = declaration.getParent();
  const call = callback?.getParent();
  if (
    !Node.isParameterDeclaration(declaration) ||
    !(Node.isArrowFunction(callback) || Node.isFunctionExpression(callback)) ||
    !Node.isCallExpression(call) ||
    call.getArguments()[0] !== callback ||
    callback.getParameters()[0] !== declaration ||
    declaration.isRestParameter()
  ) {
    return null;
  }
  const callee = peelValue(call.getExpression());
  return Node.isPropertyAccessExpression(callee) &&
    ELEMENT_CALLBACK_METHODS.has(callee.getName())
    ? callee.getExpression()
    : null;
}

/**
 * `for (const { id } of orders)`: the name a loop's head takes each
 * element apart into is given that part of every element.
 */
function emitLoopPart(
  db: Database,
  table: NodeTable,
  element: BindingElement,
): void {
  const pattern = element.getParent();
  const declaration = pattern.getParent();
  const over = Node.isVariableDeclaration(declaration)
    ? loopCollectionOf(declaration)
    : null;
  const part = partsTakenApart(pattern).find((one) => one.variable === element);
  if (over !== null && part !== undefined) {
    fact(
      db,
      "elementPartOf",
      nodeId(element),
      emitValue(db, table, over),
      part.key,
    );
  }
}

/** The expression a read takes its key from: `name` in `env[name]`, in `map.get(name)` and in `const { [name]: value } = env`. */
export function keyExpressionAt(site: Node): Node | null {
  if (Node.isElementAccessExpression(site)) {
    return site.getArgumentExpression() ?? null;
  }
  if (Node.isCallExpression(site)) {
    return site.getArguments()[0] ?? null;
  }
  return Node.isBindingElement(site) ? computedKeyOf(site) : null;
}

/** The expression that works out the key of `{ [key]: value }`, or null for a key the source writes out. */
function computedKeyOf(element: BindingElement): Expression | null {
  const property = element.getPropertyNameNode();
  return Node.isComputedPropertyName(property)
    ? property.getExpression()
    : null;
}

/**
 * Writes down the read a name in a pattern makes of what the pattern
 * takes apart, and says whether there was one to write down. A name in
 * `const [url] = args` reads its place in the list, as `args[0]` does.
 */
function emitPropertyTaken(
  db: Database,
  table: NodeTable,
  element: BindingElement,
): boolean {
  const owner = element.getParent().getParent();
  const container = Node.isVariableDeclaration(owner)
    ? owner.getInitializer()
    : undefined;
  const property = propertyTakenBy(element);
  // `const { runCli } = await import("./run.js")` is a named import
  // written at run time, so it is recorded as one.
  const taken =
    container === undefined
      ? folderImportsOf(owner)
      : runtimeImportsOf(container);
  const imported = property === null ? null : taken;
  const id = nodeId(element);
  if (imported !== null && property !== null) {
    for (const [module] of imported) {
      fact(db, "imports", id, module, property);
    }

    // `module.exports = { runCli }` gives the name to a property of the
    // value exported, which only a read off the module finds.
    if (container !== undefined && requiresProjectFile(container)) {
      const read = emitValue(db, table, container);
      fact(db, "readsProperty", id, read, property);
    }
    return true;
  }

  const part = partTakenBy(element);
  const computed = computedKeyOf(element);
  const read =
    part === null && computed === null ? null : takenApartKey(db, table, owner);
  if (read === null) {
    return false;
  }

  if (part !== null) {
    fact(db, "readsProperty", id, read, part);
    if (container !== undefined) {
      emitRestEntryRead(db, id, container, part);
      for (const module of modulesBehindNamespace(db, table, container)) {
        fact(db, "imports", id, module, part);
      }
    }
  }

  if (computed !== null) {
    fact(db, "readsKeyed", id, read, emitValue(db, table, computed));
  }
  return true;
}

/**
 * The module an `import * as ns` gives `ns`, under each of its keys, so a
 * name taken out of `ns` is a named import from there. Empty for any
 * other value. The import is stated first, since a reference to `ns` may
 * still be waiting for its facts.
 */
function modulesBehindNamespace(
  db: Database,
  table: NodeTable,
  container: Expression,
): string[] {
  return (peelValue(container).getSymbol()?.getDeclarations() ?? [])
    .filter(Node.isNamespaceImport)
    .filter((one) => stateNamespaceImport(db, table, one))
    .flatMap((one) => db.lookup("imports", 0, nodeId(one)))
    .map(([, module]) => String(module));
}

/**
 * The value a pattern takes apart: what a variable is set to, or what
 * the element around a nested pattern takes off one. Null when nothing
 * in the pattern's own function says what it is, as for a parameter.
 */
function takenApartKey(
  db: Database,
  table: NodeTable,
  owner: VariableDeclaration | ParameterDeclaration | BindingElement,
): string | null {
  if (Node.isBindingElement(owner)) {
    const path = bindingPathOf(owner);
    return path !== null &&
      Node.isVariableDeclaration(path.declaration) &&
      path.declaration.getInitializer() !== undefined
      ? emitBindingElementFacts(db, table, owner)
      : null;
  }

  const container = Node.isVariableDeclaration(owner)
    ? owner.getInitializer()
    : undefined;
  return container === undefined ? null : emitValue(db, table, container);
}

/**
 * `o.n = v` and `o[k] = v`: the value assigned to a site, as the source
 * writes it on the right of the `=`. The value keeps any `await` or cast
 * around it, since what a reader records is what the program wrote there,
 * and its own facts are stated when something asks about it.
 */
export function emitAssignedValue(
  db: Database,
  table: NodeTable,
  site: Node,
): void {
  const assignment = site.getParent();
  if (
    !(
      Node.isPropertyAccessExpression(site) ||
      Node.isElementAccessExpression(site)
    ) ||
    assignment === undefined ||
    !Node.isBinaryExpression(assignment) ||
    assignment.getLeft() !== site ||
    assignment.getOperatorToken().getKind() !== SyntaxKind.EqualsToken
  ) {
    return;
  }
  const value = assignment.getRight();
  const valueId = nodeId(value);
  table.byId.set(valueId, value);
  fact(db, "assigns", nodeId(site), valueId);
}

/**
 * What a name refers to. `{ Panel }` writes one identifier where two
 * things meet: the property on the object, and the local the value
 * comes from. Asking the name for its symbol gives the property, and
 * following that arrives back where it started, so for a shorthand ask
 * for the local instead.
 */
export function referencedSymbol(nameNode: Node): TsSymbol | undefined {
  const parent = nameNode.getParent();
  if (
    parent !== undefined &&
    Node.isShorthandPropertyAssignment(parent) &&
    parent.getNameNode() === nameNode
  ) {
    return parent.getValueSymbol();
  }
  return symbolOf(nameNode);
}

/**
 * States what `reference` refers to, with the facts of its declaration
 * and of everything that declaration refers to in turn. A read found on
 * the way waits for the outermost call, because following each one where
 * it is found ran out of stack on 300 functions that call one another in
 * a row. When a declaration throws, the next call goes on with the rest.
 */
export function emitReferenceFacts(
  db: Database,
  table: NodeTable,
  reference: Expression,
): void {
  const waiting = table.waitingReferences;
  waiting.push(reference);
  if (table.statesReferences) {
    return;
  }
  table.statesReferences = true;
  let taken = 0;
  try {
    for (const next of waiting) {
      taken += 1;
      emitDeclarationsOf(db, table, next);
    }
  } finally {
    waiting.splice(0, taken);
    table.statesReferences = false;
  }
}

/**
 * binds(reference, declaration) for an identifier or property access.
 * The declaration may be an import specifier (rules follow it through
 * the imports relation), a variable declaration, or a function.
 */
function emitDeclarationsOf(
  db: Database,
  table: NodeTable,
  reference: Expression,
): void {
  const referenceId = nodeId(reference);
  table.byId.set(referenceId, reference);

  const nameNode = Node.isPropertyAccessExpression(reference)
    ? reference.getNameNode()
    : reference;

  const symbol = referencedSymbol(nameNode);
  if (symbol === undefined) {
    return;
  }

  for (const spelling of symbol.getDeclarations()) {
    const declaration = declarationCarryingTheBody(spelling);
    const declarationId = nodeId(declaration);
    table.byId.set(declarationId, declaration);

    if (Node.isImportSpecifier(declaration)) {
      const importDecl = declaration.getImportDeclaration();
      emitImportFacts(
        db,
        table,
        referenceId,
        declaration,
        importDecl,
        declaration.getName(),
      );
      continue;
    }

    if (Node.isImportClause(declaration)) {
      // Default import: `import handler from "./mod"`.
      const importDecl = declaration.getParentIfKind(
        SyntaxKind.ImportDeclaration,
      );
      if (importDecl !== undefined) {
        emitImportFacts(
          db,
          table,
          referenceId,
          declaration,
          importDecl,
          DEFAULT_IMPORT_NAME,
        );
      }
      continue;
    }

    if (Node.isNamespaceImport(declaration)) {
      if (stateNamespaceImport(db, table, declaration)) {
        fact(db, "binds", referenceId, declarationId);
      }
      continue;
    }

    emitLibraryDeclarationFacts(
      db,
      declaration,
      declarationId,
      nameNode.getText(),
    );

    if (Node.isImportEqualsDeclaration(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitLoadedModule(db, declarationId, declaration);
      emitLoadedModule(db, referenceId, declaration);
      continue;
    }

    if (
      Node.isIdentifier(reference) &&
      declaresALocal(declaration) &&
      stateRewrittenRead(db, table, reference, declaration)
    ) {
      continue;
    }

    if (Node.isVariableDeclaration(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitBindingValues(db, table, declaration);
      if (!isWrittenAgain(declaration)) {
        const loaded = declaration.getInitializer() ?? declaration;
        emitLoadedModule(db, referenceId, loaded);
      }
      continue;
    }

    if (Node.isPropertyDeclaration(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitFieldValues(db, table, declaration);
      continue;
    }

    if (Node.isParameterDeclaration(declaration)) {
      // `this.dao` where dao is a parameter property reads the field, and
      // a bare `dao` reads the parameter.
      if (
        declaration.isParameterProperty() &&
        Node.isPropertyAccessExpression(reference)
      ) {
        emitParameterPropertyRead(db, table, referenceId, declaration);
      } else if (keepsWhatCallersPass(declaration)) {
        fact(db, "binds", referenceId, declarationId);
        emitLoadedModule(db, declarationId, declaration);
        emitLoadedModule(db, referenceId, declaration);
      } else {
        reassignedUnstated.add(declarationId);
      }
      continue;
    }

    if (Node.isClassDeclaration(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitClassFacts(db, table, declaration);
      continue;
    }

    if (Node.isBindingElement(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitBindingElementFacts(db, table, declaration);
      emitLoadedModule(db, declarationId, declaration);
      emitLoadedModule(db, referenceId, declaration);
      continue;
    }

    if (isFunctionRoot(declaration)) {
      fact(db, "binds", referenceId, declarationId);
      emitFunctionDeclaration(db, table, declaration);
    }
  }
}

/**
 * What a local written more than once has where `reference` reads it. The
 * read binds to that and not to the declaration, which has the values of
 * every write. False for a local written once, and for a read the walk
 * doesn't get to.
 */
function stateRewrittenRead(
  db: Database,
  table: NodeTable,
  reference: Identifier,
  declaration: LocalDeclaration,
): boolean {
  if (!stateKnownRead(db, table, reference, declaration)) {
    return false;
  }
  fact(db, "readsName", nodeId(reference), nodeId(declaration));
  return true;
}

/** `read` is the name where it is read, or the declaration for a read by another module. */
function stateKnownRead(
  db: Database,
  table: NodeTable,
  read: Identifier | LocalDeclaration,
  declaration: LocalDeclaration,
): boolean {
  if (!readsMayDiffer(declaration)) {
    return false;
  }
  const reads = rewrittenReadsOf(db, table, read.getSourceFile());
  const id = nodeId(read);
  if (reads === null || !reads.values.isKnown(id)) {
    return false;
  }
  reads.values.stateRead(db, id, id);
  return true;
}

/** Where a read may have got its value, for a local written more than once, as `Lowering.writesBehind` asks. */
export function writesBehind(
  db: Database,
  table: NodeTable,
  read: Identifier,
): WritesBehind<Node> | null {
  const reads = mayBeWrittenAgain(read)
    ? rewrittenReadsOf(db, table, read.getSourceFile())
    : null;
  const points =
    reads === null ? null : writesBehindRead(reads.points, nodeId(read));
  if (reads === null || points === null || points.length === 0) {
    return null;
  }

  const behind = points.map((point) => {
    const target = reads.targets.get(point);
    const declared = target?.getParent();
    return Node.isParameterDeclaration(declared)
      ? { write: null, parameter: declared }
      : // A write that isn't known is listed as the read, which no run goes through as a write.
        { write: target ?? read, parameter: null };
  });
  return {
    writes: behind.flatMap(({ write }) => write ?? []),
    parameter: behind.find((one) => one.parameter !== null)?.parameter ?? null,
  };
}

/** What each read of a file's rewritten locals has, worked out the first time the file is asked about. */
function rewrittenReadsOf(
  db: Database,
  table: NodeTable,
  file: SourceFile,
): RewrittenReads | null {
  const known = table.rewritten.get(file.compilerNode);
  if (known !== undefined) {
    return known;
  }
  const reads = rewrittenReadsIn(file, {
    exitCalls: table.exitCalls,
    keyAt: nodeIdAt,
    stateValue: (value) => emitValue(db, table, value),
    noteNode: (node) => {
      const id = nodeId(node);
      table.byId.set(id, node);
      return id;
    },
  });
  table.rewritten.set(file.compilerNode, reads);
  return reads;
}

/**
 * States every read of a file's rewritten locals, for a question that
 * needs all of them at once. A read inside a spread or a condition is
 * stated only when a question reaches it, and the environment is asked
 * about once, before any reader gets there. False for a file without one.
 */
export function stateRewrittenReadsIn(
  db: Database,
  table: NodeTable,
  file: SourceFile,
): boolean {
  const reads = rewrittenReadsOf(db, table, file);
  reads?.values.stateReads(db);
  return reads !== null;
}

/**
 * Whether a call runs with a receiver, which is what gives it a context.
 * A callback nested in a method runs as part of that method, so the walk
 * goes through everything up to the method itself.
 */
function insideMethodBody(call: Node): boolean {
  for (let at = call.getParent(); at !== undefined; at = at.getParent()) {
    if (Node.isConstructorDeclaration(at)) {
      return true;
    }
    if (Node.isMethodDeclaration(at)) {
      return !at.isStatic();
    }
  }
  return false;
}

function emitCallFacts(
  db: Database,
  table: NodeTable,
  call: Node & {
    getExpression(): Expression;
    getArguments(): Node[];
  },
): void {
  const callId = nodeId(call as unknown as Node);
  table.byId.set(callId, call as unknown as Node);

  const callee = peelValue(call.getExpression());
  const calleeId = emitValue(db, table, callee);
  fact(db, "call", callId, calleeId);
  if (!insideMethodBody(call as unknown as Node)) {
    fact(db, "callOutsideMethod", callId);
  }
  if (!inTestFile(call as unknown as Node)) {
    fact(db, "callOutsideTests", callId);
  }
  if (spellsOneOf(table.exitCalls, callee)) {
    fact(db, "exitCall", callId);
  }
  emitWatchedCall(db, table, callee);

  const global = globalNameOf(callee);
  if (global !== null) {
    fact(db, "imports", calleeId, GLOBAL_MODULE, global);
  }

  const args = call.getArguments();
  const firstArgument = emitArguments(db, table, callId, args);
  emitConversion(db, table, callId, callee, global, args);
  emitMapAccess(db, table, callId, callee, args);
  emitElementParameters(db, table, callee, args);
  emitMappedElement(db, callId, callee, firstArgument);
}

/**
 * `callArg` for each argument, and the key of the first one. Nothing
 * says how many arguments a spread passes, so the ones after it have no
 * position.
 */
function emitArguments(
  db: Database,
  table: NodeTable,
  callId: string,
  args: readonly Node[],
): string | undefined {
  const keys: (string | undefined)[] = [];
  let isAfterSpread = false;
  for (const [position, argument] of args.entries()) {
    const key = Node.isExpression(argument)
      ? emitValue(db, table, argument)
      : undefined;
    keys.push(key);
    if (key === undefined || isAfterSpread) {
      continue;
    }

    const spread = Node.isSpreadElement(argument)
      ? argument.getExpression()
      : null;
    isAfterSpread = spread !== null;
    const rest = spread === null ? null : restParameterBehind(spread);
    if (rest !== null) {
      addSpreadRestRows(rowsInto(db), callId, { key: nodeId(rest), position });
      continue;
    }
    if (spread !== null) {
      const list = emitValue(db, table, spread);
      fact(db, "callSpreadAt", callId, String(position), list);
    }
    fact(db, "callArg", callId, String(position), key);
  }
  return keys[0];
}

/**
 * A read of one entry, `args[1]`, `arguments[1]` or `url` in
 * `const [method, url] = args`, is a name for the parameter at that
 * position, which the rules that follow names need. For any other list
 * the read says enough by itself.
 */
function emitRestEntryRead(
  db: Database,
  id: string,
  list: Expression,
  part: string,
): void {
  const entry = passedParameterKey(list, Number(part));
  if (entry !== undefined) {
    fact(db, "binds", id, entry);
  }
}

function passedParameterKey(
  list: Expression,
  position: number,
): string | undefined {
  const rest = restParameterBehind(list);
  if (rest !== null) {
    return restEntryKeys(nodeId(rest))[position];
  }

  const parameter = parameterReadByPosition(list, position);
  return parameter === null ? undefined : nodeId(parameter);
}

/**
 * `items.map(toRow)` builds a list whose every element is what `toRow`
 * returns for one element of `items`, whether the callback is written
 * into the call or named. `forEach` builds nothing, so it is left out.
 */
function emitMappedElement(
  db: Database,
  callId: string,
  callee: Expression,
  callback: string | undefined,
): void {
  if (
    callback === undefined ||
    !Node.isPropertyAccessExpression(callee) ||
    callee.getName() !== MAPPING_METHOD
  ) {
    return;
  }
  fact(db, "eachElement", callId, callback);
}

/**
 * `items.map((item, at) => ...)` runs the function once for each element
 * of `items`, so `item` is given an element and `at` its position. Only
 * a function written into the call says so, since a named function can
 * be called from anywhere else as well.
 */
function emitElementParameters(
  db: Database,
  table: NodeTable,
  callee: Expression,
  args: Node[],
): void {
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !ELEMENT_CALLBACK_METHODS.has(callee.getName())
  ) {
    return;
  }
  const [callback] = args;
  if (
    !(Node.isArrowFunction(callback) || Node.isFunctionExpression(callback))
  ) {
    return;
  }
  const [element, position] = callback.getParameters();
  if (element === undefined || element.isRestParameter()) {
    return;
  }
  const elementId = nodeId(element);
  const over = emitValue(db, table, callee.getExpression());
  fact(db, "elementOf", elementId, over);
  for (const part of partsTakenApart(element.getNameNode())) {
    const partId = nodeId(part.variable);
    table.byId.set(partId, part.variable);
    fact(db, "elementPartOf", partId, over, part.key);
  }
  if (position !== undefined && !position.isRestParameter()) {
    fact(db, "positionOf", nodeId(position), elementId);
  }
}

/**
 * The names a parameter written as a pattern takes out of its value,
 * each with the position or the property it takes. A nested pattern and
 * a rest element take more than one part, so they are left out.
 */
function partsTakenApart(
  pattern: Node,
): { variable: BindingElement; key: string }[] {
  if (Node.isArrayBindingPattern(pattern)) {
    return pattern
      .getElements()
      .flatMap((element, position) =>
        Node.isBindingElement(element) && takesOnePart(element)
          ? [{ variable: element, key: String(position) }]
          : [],
      );
  }
  if (Node.isObjectBindingPattern(pattern)) {
    return pattern.getElements().flatMap((element) => {
      const key = takesOnePart(element) ? propertyTakenBy(element) : null;
      return key === null ? [] : [{ variable: element, key }];
    });
  }
  return [];
}

function takesOnePart(element: BindingElement): boolean {
  return (
    element.getDotDotDotToken() === undefined &&
    Node.isIdentifier(element.getNameNode())
  );
}

/** `new Map(...)`, the language's own map, which a program fills through `set`. */
function isMapConstruction(construction: NewExpression): boolean {
  return globalNameOf(peelValue(construction.getExpression())) === "Map";
}

/** Whether a value is a map, by the type the checker gives it. */
function isMapValue(value: Node): boolean {
  const name = value.getType().getSymbol()?.getName();
  return name === "Map" || name === "ReadonlyMap";
}

/**
 * The entries a map is built with, `new Map([["created", onCreated]])`:
 * under the key a string writes out, or under a key the program computes.
 */
function emitMapEntries(
  db: Database,
  table: NodeTable,
  mapId: string,
  construction: NewExpression,
): void {
  const [entries] = construction.getArguments();
  if (entries === undefined || !Node.isArrayLiteralExpression(entries)) {
    return;
  }
  for (const entry of entries.getElements()) {
    const [key, value] = Node.isArrayLiteralExpression(entry)
      ? entry.getElements()
      : [];
    if (key === undefined || value === undefined) {
      continue;
    }
    const held = emitValue(db, table, value);
    const name = literalIndexOf(key);
    if (name === null) {
      fact(db, "holdsUnderKey", mapId, held);
      continue;
    }
    fact(db, "holdsProperty", mapId, name, held);
  }
}

/**
 * A map's `get(k)` reads an entry by a key the program works out, which
 * is what `m[k]` says of an object, and its `set(k, v)` puts one in.
 */
function emitMapAccess(
  db: Database,
  table: NodeTable,
  callId: string,
  callee: Expression,
  args: readonly Node[],
): void {
  if (
    !Node.isPropertyAccessExpression(callee) ||
    !MAP_METHODS.has(callee.getName()) ||
    !isMapValue(callee.getExpression())
  ) {
    return;
  }
  const map = emitValue(db, table, callee.getExpression());
  const [key, value] = args;
  if (callee.getName() === MAP_ENTRY_WRITE) {
    if (value !== undefined && Node.isExpression(value)) {
      fact(db, "holdsUnderKey", map, emitValue(db, table, value));
    }
    return;
  }
  if (key !== undefined && Node.isExpression(key)) {
    fact(db, "readsKeyed", callId, map, emitValue(db, table, key));
    emitEntryChoice(db, callId, map, key);
  }
}

const MAP_METHODS: ReadonlySet<string> = new Set([
  MAP_ENTRY_READ,
  MAP_ENTRY_WRITE,
]);

/** `converts` for a call of one of the language's own conversions. */
function emitConversion(
  db: Database,
  table: NodeTable,
  callId: string,
  callee: Expression,
  global: string | null,
  args: readonly Node[],
): void {
  const [first] = args;
  if (
    global !== null &&
    CONVERTING_GLOBALS.has(global) &&
    first !== undefined &&
    Node.isExpression(first)
  ) {
    fact(db, "converts", callId, emitValue(db, table, first), global);
    return;
  }
  if (
    Node.isPropertyAccessExpression(callee) &&
    CONVERTING_METHODS.has(callee.getName()) &&
    args.length === 0
  ) {
    const receiver = emitValue(db, table, callee.getExpression());
    fact(db, "converts", callId, receiver, callee.getName());
  }
}

/**
 * A class is an object containing its methods, which is the treatment an
 * object literal already gets. That is what lets a method read off an
 * instance resolve to the method the class declares.
 *
 * Its parameters are its constructor's, so `new Service(dao)` puts the
 * argument in the parameter the same way a call puts one in a
 * function's, and a field the constructor was handed reaches it.
 */
export function emitClassFacts(
  db: Database,
  table: NodeTable,
  declaration: ClassDeclaration,
): void {
  if (table.seenClasses.has(declaration)) {
    return;
  }
  table.seenClasses.add(declaration);

  const id = nodeId(declaration);
  table.byId.set(id, declaration);
  fact(db, "objectValue", id);
  // The class is used as its constructor, since `emitConstructorParameters`
  // puts the constructor's parameters on it.
  fact(db, "initializes", id, id);

  emitBaseClassFacts(db, table, declaration, id);
  emitConstructorFacts(db, table, declaration, id);
  emitDecorators(db, table, id, declaration.getDecorators());

  for (const method of declaration.getMethods()) {
    const methodId = emitFunctionDeclaration(db, table, method);
    const name = recordedMemberName(declaration, method);
    fact(db, "holdsProperty", id, name, methodId);
    emitMemberName(db, method, name);
    emitDecorators(db, table, methodId, method.getDecorators());
  }

  for (const property of declaration.getProperties()) {
    const name = recordedMemberName(declaration, property);
    emitMemberName(db, property, name);
    emitFieldStores(db, table, id, name, property);
    const initializer = property.getInitializer();
    if (initializer !== undefined && settlesOnItsInitializer(property)) {
      fact(db, "holdsProperty", id, name, emitValue(db, table, initializer));
    }
  }

  for (const parameter of parameterProperties(declaration)) {
    emitFieldStores(db, table, id, parameter.getName(), parameter);
  }

  emitBodyCallPositions(
    db,
    table,
    id,
    declaration.getStaticBlocks().flatMap((block) => block.getStatements()),
  );
}

/** A `#name` stays with the class that writes it, so only other names reach a subclass's member. */
function emitMemberName(
  db: Database,
  member: MethodDeclaration | PropertyDeclaration,
  name: string,
): void {
  const overridable = !Node.isPrivateIdentifier(member.getNameNode());
  for (const [relation, ...row] of memberNameFacts(name, { overridable })) {
    fact(db, relation, ...row);
  }
}

/**
 * The class a class extends. `extends` is keyed on the base as written, so
 * the rules follow it like any other name to the class it declares.
 * `extendsNamed` is the name as written, which is how a pack matches a
 * library base that no node in the run declares.
 */
function emitBaseClassFacts(
  db: Database,
  table: NodeTable,
  declaration: ClassDeclaration,
  classId: string,
): void {
  const heritage = declaration.getExtends();
  if (heritage === undefined) {
    return;
  }
  const base = heritage.getExpression();
  fact(db, "extends", classId, emitValue(db, table, base));
  const written = dottedPathOf(base);
  if (written !== null) {
    fact(db, "extendsNamed", classId, written);
  }
}

/**
 * Whether a field's initializer is the value every reader sees. The
 * constructor runs after it, so stating the initializer beside the
 * store the class already has would answer both of them.
 */
function settlesOnItsInitializer(declaration: PropertyDeclaration): boolean {
  return settledFieldValue(declaration) === declaration.getInitializer();
}

/**
 * What the fields of a class written as an expression come down to. Its
 * other facts aren't stated, and a read of a field is left until something
 * looks for it.
 */
function emitValuesInFields(
  db: Database,
  table: NodeTable,
  written: ClassExpression,
): void {
  for (const property of written.getProperties()) {
    emitFieldValues(db, table, property);
  }

  for (const parameter of parameterProperties(written)) {
    const settled = settledFieldValue(parameter);
    if (settled !== null) {
      storedKey(db, table, settled);
    }
  }
}

/** The parameters a constructor declares as fields: `constructor(private dao: Dao)`. */
function parameterProperties(
  declaration: ClassDeclaration | ClassExpression,
): ParameterDeclaration[] {
  return declaration
    .getConstructors()
    .flatMap((candidate) => candidate.getParameters())
    .filter((parameter) => parameter.isParameterProperty());
}

/**
 * What each body of the class puts in one field. The rules put what the
 * constructor stored on every construction of the class, and what a
 * method stored on the class, so a read through an instance finds either.
 */
function emitFieldStores(
  db: Database,
  table: NodeTable,
  classId: string,
  name: string,
  declaration: FieldDeclaration,
): void {
  for (const store of storesToField(declaration)) {
    const settled = settledWrite(store.values, store.inOrder);
    if (settled === null) {
      continue;
    }
    const owner = store.method === null ? classId : nodeId(store.method);
    fact(
      db,
      "storesProperty",
      owner,
      name,
      storedKey(db, table, settled),
      RECEIVER_STORE_NAME,
    );
  }
}

/** The values `emitFieldStores` states for each class, so a write that puts one of them there isn't stated a second time. */
const valuesInFields = new WeakMap<ClassDeclaration, ReadonlySet<Node>>();

function valuesInFieldsOf(declaration: ClassDeclaration): ReadonlySet<Node> {
  const known = valuesInFields.get(declaration);
  if (known !== undefined) {
    return known;
  }
  const fields = [
    ...declaration.getProperties(),
    ...parameterProperties(declaration),
  ];
  const found = new Set(
    fields
      .flatMap(storesToField)
      .map(({ values, inOrder }) => settledWrite(values, inOrder))
      .filter((value) => value !== null),
  );
  valuesInFields.set(declaration, found);
  return found;
}

/** Whether a fact about an export or a field of the class already says where this write puts its value. */
function isStatedElsewhere({ target, value }: UnplacedStore): boolean {
  const receiver = target.getExpression();
  if (Node.isThisExpression(receiver)) {
    const declaration = receiver.getFirstAncestor(Node.isClassDeclaration);
    return (
      declaration !== undefined && valuesInFieldsOf(declaration).has(value)
    );
  }
  return (
    isOwnExportsObject(target) ||
    (isOwnExportsObject(receiver) && nameWritten(target) !== null)
  );
}

/** The name a write puts its value under, or null for one the program computes. */
function nameWritten(target: MemberWritten): string | null {
  return Node.isPropertyAccessExpression(target)
    ? target.getName()
    : literalIndexOf(target.getArgumentExpression());
}

/** What a body leaves in each property it writes through a name, and what it writes somewhere else. */
function emitPropertyStores(
  db: Database,
  table: NodeTable,
  writes: BodyPropertyWrites,
): void {
  const named = namedStoresOf(writes);
  for (const { receiver, property, value } of named) {
    fact(
      db,
      "storesProperty",
      emitValue(db, table, receiver),
      property,
      emitValue(db, table, value),
      NAMED_STORE_NAME,
    );
  }

  for (const store of unplacedStoresOf(writes, named)) {
    if (!isStatedElsewhere(store)) {
      const { target, value } = store;
      emitUnplacedStore(db, table, target, emitValue(db, table, value));
    }
  }
}

/**
 * `getApp().save = save` or `box[name] = save`: a value written to an
 * object the source doesn't settle on, under a name when it writes one.
 */
export function emitUnplacedStore(
  db: Database,
  table: NodeTable,
  target: MemberWritten,
  value: string,
): void {
  const object = emitValue(db, table, target.getExpression());
  const name = nameWritten(target);
  if (name === null) {
    fact(db, "holdsUnderKey", object, value);
    return;
  }
  fact(db, "storesProperty", object, name, value, UNPLACED_STORE_NAME);
}

/** A collector for the property writes of the body `statements` belongs to. */
function propertyWritesOf(owner: Node, statements: Node): BodyPropertyWrites {
  return { owner, statements, found: [] };
}

/**
 * The key a stored value joins on. A parameter property's value is the
 * parameter, which is not an expression, so it is written down here
 * rather than walked as one.
 */
function storedKey(db: Database, table: NodeTable, value: Node): string {
  if (Node.isExpression(value)) {
    return emitValue(db, table, value);
  }
  table.byId.set(nodeId(value), value);
  return nodeId(value);
}

/**
 * The parameters a construction fills in, and the calls the constructor
 * makes. A class written with no constructor has neither, and an
 * overload signature has no body, so both come from the implementation.
 * They go on the class, which is the key `initializes` points at.
 */
function emitConstructorFacts(
  db: Database,
  table: NodeTable,
  declaration: ClassDeclaration,
  classId: string,
): void {
  const implementation = declaration
    .getConstructors()
    .find((candidate) => candidate.getBody() !== undefined);
  if (implementation === undefined) {
    return;
  }
  emitParameters(db, table, classId, implementation.getParameters());
  emitParameterDecorators(db, table, implementation.getParameters());

  const body = implementation.getBody();
  if (body === undefined) {
    return;
  }
  const writes = propertyWritesOf(implementation, body);
  forEachDescendantOfKinds(body, BODY_FACT_KINDS, (descendant) =>
    recordBodyCalls(db, table, classId, descendant, writes),
  );
  emitPropertyStores(db, table, writes);
}

/**
 * `...args` as the list of the arguments from `position` on, or the
 * names of `...[url, options]`, which are parameters like any other.
 */
function emitRestParameter(
  db: Database,
  table: NodeTable,
  ownerId: string,
  parameter: ParameterDeclaration,
  position: number,
): void {
  const pattern = parameter.getNameNode();
  if (Node.isArrayBindingPattern(pattern)) {
    for (const [place, element] of pattern.getElements().entries()) {
      if (Node.isBindingElement(element) && partTakenBy(element) !== null) {
        const id = nodeId(element);
        table.byId.set(id, element);
        fact(db, "paramOf", ownerId, String(position + place), id);
      }
    }
    return;
  }

  const key = nodeId(parameter);
  fact(db, "paramNamed", ownerId, parameter.getName(), key);
  if (keepsItsEntries(parameter)) {
    addRestParameterRows(rowsInto(db), ownerId, { key, position });
    for (const entry of restEntryKeys(key)) {
      table.byId.set(entry, parameter);
    }
  }
}

/** paramOf and paramNamed for everything a call fills in. */
function emitParameters(
  db: Database,
  table: NodeTable,
  ownerId: string,
  parameters: ParameterDeclaration[],
): void {
  const [first] = parameters;
  if (first !== undefined && inTestFile(first)) {
    fact(db, "functionInTests", ownerId);
  }
  for (let position = 0; position < parameters.length; position++) {
    const parameter = parameters[position];
    if (parameter === undefined) {
      continue;
    }
    const parameterId = nodeId(parameter);
    table.byId.set(parameterId, parameter);
    if (parameter.isRestParameter()) {
      emitRestParameter(db, table, ownerId, parameter, position);
      continue;
    }
    fact(db, "paramOf", ownerId, String(position), parameterId);
    fact(db, "paramNamed", ownerId, parameter.getName(), parameterId);
    const fallback = parameter.getInitializer();
    if (fallback !== undefined) {
      fact(db, "paramDefault", parameterId, emitValue(db, table, fallback));
    }
  }
}

/**
 * A container can fill a constructor parameter from the call written as
 * its decorator, `@InjectRepository(User) repo`, and a pack word says
 * which decorators do. The call is emitted as a value so the rule can
 * see where its callee was imported from.
 */
function emitParameterDecorators(
  db: Database,
  table: NodeTable,
  parameters: ParameterDeclaration[],
): void {
  for (const parameter of parameters) {
    for (const decorator of parameter.getDecorators()) {
      const written = decorator.getExpression();
      if (Node.isCallExpression(written)) {
        fact(
          db,
          "decoratedWith",
          nodeId(parameter),
          emitValue(db, table, written),
        );
      }
    }
  }
}

/** The decorators a class or a method is written under, each as the value its expression is. */
function emitDecorators(
  db: Database,
  table: NodeTable,
  decoratedId: string,
  decorators: Decorator[],
): void {
  for (const decorator of decorators) {
    fact(
      db,
      "decoratedWith",
      decoratedId,
      emitValue(db, table, decorator.getExpression()),
    );
  }
}

/**
 * A function written as a declaration rather than as a value: its key,
 * that it is a function, and the facts of its body. Returns the key.
 */
export function emitFunctionDeclaration(
  db: Database,
  table: NodeTable,
  declaration: Node,
): string {
  const id = nodeId(declaration);
  table.byId.set(id, declaration);
  fact(db, "func", id);
  emitFunctionFacts(db, table, declaration);
  return id;
}

/**
 * Parameters, returned values, and body calls of a function. Body
 * calls are what the unwraps rule needs: an inner function that calls
 * a parameter of its enclosing factory.
 */
function emitFunctionFacts(db: Database, table: NodeTable, fn: Node): void {
  if (table.seenFunctions.has(fn)) {
    return;
  }
  table.seenFunctions.add(fn);

  const fnId = nodeId(fn);
  table.byId.set(fnId, fn);

  if (
    Node.isFunctionDeclaration(fn) ||
    Node.isFunctionExpression(fn) ||
    Node.isArrowFunction(fn) ||
    Node.isMethodDeclaration(fn)
  ) {
    emitParameters(db, table, fnId, fn.getParameters());

    const returns: ReturnState = { stated: false };
    const body = fn.getBody?.();
    if (body === undefined) {
      fact(db, "signatureOnly", fnId);
    }

    if (body !== undefined && Node.isBlock(body)) {
      for (const word of directivesOf(body.getStatements())) {
        fact(db, "marks", fnId, word);
      }
    }
    if (body !== undefined) {
      const writes = propertyWritesOf(fn, body);
      // An arrow written without braces returns its body, and the body
      // is a node the descendant walk never visits, so drive the same
      // handling from it first. Writing that case out separately is
      // what hid `containsFn` for a function nested in a shorthand
      // body, which is how a factory delegating to another factory
      // resolved to nothing.
      if (Node.isExpression(body)) {
        fact(db, "returnsValue", fnId, emitValue(db, table, body));
        returns.stated = true;
        recordBodyNode(db, table, fnId, body, returns, writes);
      }
      forEachDescendantOfKinds(body, BODY_FACT_KINDS, (descendant) =>
        recordBodyNode(db, table, fnId, descendant, returns, writes),
      );
      emitPropertyStores(db, table, writes);
      if (Node.isBlock(body)) {
        emitBodyCallPositions(db, table, fnId, body.getStatements());
      }
    }

    if (!returns.stated) {
      emitReturnAnnotation(db, table, fnId, fn.getReturnTypeNode());
    }
  }
}

/** Whether a function's body has said what it gives back. */
interface ReturnState {
  stated: boolean;
}

/**
 * What a signature says a call arrives at, read only when the body said
 * nothing, so a caller never gets two different results for one
 * function.
 */
function emitReturnAnnotation(
  db: Database,
  table: NodeTable,
  fnId: string,
  annotation: TypeNode | undefined,
): void {
  const reference = returnedTypeReference(annotation);
  if (reference === null) {
    return;
  }

  const cls = classBehindTypeName(reference);
  if (cls === null) {
    return;
  }
  emitClassFacts(db, table, cls);
  fact(db, "returnsClass", fnId, nodeId(cls));
}

/**
 * The type a call arrives at. A promise is read through, since awaiting
 * it is what every caller does; any other generic hands back the
 * container itself, so its arguments say nothing about the result.
 */
function returnedTypeReference(
  annotation: TypeNode | undefined,
): TypeReferenceNode | null {
  if (annotation === undefined || !Node.isTypeReference(annotation)) {
    return null;
  }
  if (annotation.getTypeName().getText() !== "Promise") {
    return annotation;
  }
  const [inner] = annotation.getTypeArguments();
  return returnedTypeReference(inner);
}

/**
 * The class a type name refers to. An import brings in the alias rather
 * than the class, so following it is the second try; warming a
 * re-export chain is expensive enough to skip when the first try lands.
 */
function classBehindTypeName(
  reference: TypeReferenceNode,
): ClassDeclaration | null {
  const symbol = symbolOf(reference.getTypeName());
  if (symbol === undefined) {
    return null;
  }
  const written = symbol.getDeclarations().find(Node.isClassDeclaration);
  if (written !== undefined) {
    return written;
  }
  return (
    resolveAliasedSymbol(symbol)
      ?.getDeclarations()
      .find(Node.isClassDeclaration) ?? null
  );
}

/**
 * What one node inside a function body says about that function.
 * Returns whether the walk should stop descending, which it does at a
 * nested function: that function is walked in its own right, and
 * `containsFn` is what brings its calls back up.
 *
 * A closure declared here runs as part of this function, so a wrapper
 * delegating to its parameter inside one still delegates.
 */
function recordBodyNode(
  db: Database,
  table: NodeTable,
  fnId: string,
  node: Node,
  returns: ReturnState,
  writes: BodyPropertyWrites,
): boolean {
  if (isFunctionRoot(node) && descendantIsReturned(node)) {
    fact(db, "returnsValue", fnId, emitValue(db, table, node as Expression));
    returns.stated = true;
    emitContainedFunction(db, fnId, node);
    return true;
  }

  if (Node.isReturnStatement(node)) {
    const returned = node.getExpression();
    if (returned !== undefined) {
      fact(db, "returnsValue", fnId, emitValue(db, table, returned));
      returns.stated = true;
    }
    return false;
  }

  return recordBodyCalls(db, table, fnId, node, writes);
}

/**
 * The kinds `recordBodyNode` states anything about: a function, a return,
 * a keyed read, an assignment, and a call, with the wrappers
 * `peelValue` peels off one.
 */
const BODY_FACT_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_ROOT_KINDS,
  SyntaxKind.ReturnStatement,
  SyntaxKind.ElementAccessExpression,
  SyntaxKind.BinaryExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.JsxElement,
  SyntaxKind.JsxSelfClosingElement,
  ...VALUE_WRAPPER_KINDS,
]);

/**
 * An element the body renders, with its tag and each attribute it writes.
 * A fragment has no tag and is not stated. The value's own facts are
 * stated when a reader asks, as a tag's are, since no rule reads them.
 */
function emitRenderedElement(
  db: Database,
  table: NodeTable,
  fnId: string,
  element: JsxElement | JsxSelfClosingElement,
): void {
  if (jsxTagOf(element) === null) {
    return;
  }
  const id = keyedIn(table, element);
  fact(db, "rendersElement", fnId, id);
  emitElementRows(db, table, element, id);
}

/**
 * An element's tag and each attribute it writes, the value keyed after
 * `peelValue` as the body walk keys every value. A reader asking which
 * elements a function writes states them here too, so an attribute
 * written in parentheses still has one row.
 */
export function emitElementRows(
  db: Database,
  table: NodeTable,
  element: JsxElement | JsxSelfClosingElement,
  id: string,
): void {
  const tag = jsxTagOf(element);
  if (tag !== null) {
    fact(db, "jsxElement", id, keyedIn(table, tag));
  }
  const opening = Node.isJsxElement(element)
    ? element.getOpeningElement()
    : element;
  for (const attribute of opening.getAttributes()) {
    if (Node.isJsxAttribute(attribute)) {
      fact(
        db,
        "jsxAttribute",
        id,
        attribute.getNameNode().getText(),
        keyedIn(table, attributeValueOf(attribute)),
      );
    }
  }
}

/** The value an attribute is written with, through casts and parentheses. One written with none is set by being there, so it is its own value. */
function attributeValueOf(attribute: JsxAttribute): Node {
  const initializer = attribute.getInitializer();
  if (initializer === undefined) {
    return attribute;
  }
  const written = Node.isJsxExpression(initializer)
    ? initializer.getExpression()
    : initializer;
  return written === undefined ? attribute : peelValue(written);
}

function keyedIn(table: NodeTable, node: Node): string {
  const id = nodeId(node);
  table.byId.set(id, node);
  return id;
}

/**
 * The same walk with what the body gives back left out, which is what a
 * constructor wants: it is keyed on the class, and a class is not a
 * function that returns anything.
 */
function recordBodyCalls(
  db: Database,
  table: NodeTable,
  fnId: string,
  node: Node,
  writes: BodyPropertyWrites,
): boolean {
  if (isFunctionRoot(node)) {
    emitValue(db, table, node as Expression);
    emitContainedFunction(db, fnId, node);
    return true;
  }

  if (Node.isJsxElement(node) || Node.isJsxSelfClosingElement(node)) {
    emitRenderedElement(db, table, fnId, node);
    return false;
  }

  if (!Node.isExpression(node)) {
    return false;
  }
  // The body walk records calls and nothing else, so a keyed read and a
  // property write have to be picked out here or their facts are never stated.
  if (isKeyedRead(node)) {
    emitValue(db, table, node);
  }
  notePropertyWrite(writes, node);
  emitExitCodeWrite(db, table, node);
  emitWatchedWrite(db, table, node);
  const call = peelValue(node);
  if (!isCall(call)) {
    return false;
  }
  fact(db, "makesCall", fnId, emitValue(db, table, call));
  const callee = peelValue(call.getExpression());
  // A name or a property read: `body(e)` and `opts.body(e)` both say
  // this function runs its argument, and the property rule needs the
  // second to see which property it was.
  if (
    Node.isCallExpression(call) &&
    (Node.isIdentifier(callee) || Node.isPropertyAccessExpression(callee))
  ) {
    fact(db, "bodyCalls", fnId, emitValue(db, table, callee));
  }
  return false;
}

/**
 * A function written in another one's body. The summary walk descends
 * into one that runs inline, so its calls count as the outer body's.
 */
function emitContainedFunction(db: Database, fnId: string, fn: Node): void {
  fact(db, "containsFn", fnId, nodeId(fn));
  if (runsInline(fn)) {
    fact(db, "inlineFn", nodeId(fn));
  }
}

/** `process.exitCode = code`: the value that becomes the process's exit code. */
function emitExitCodeWrite(db: Database, table: NodeTable, node: Node): void {
  if (
    table.exitCodeWrites.length === 0 ||
    !Node.isBinaryExpression(node) ||
    node.getOperatorToken().getKind() !== SyntaxKind.EqualsToken ||
    !spellsOneOf(table.exitCodeWrites, node.getLeft())
  ) {
    return;
  }
  fact(db, "exitCodeWrite", emitValue(db, table, node.getRight()));
}

/**
 * `axios.defaults.baseURL = url`: a write to a property path the packs
 * watch, stated as the member read it is made through, `axios.defaults`,
 * so a question can ask where that read's object came from.
 */
function emitWatchedWrite(db: Database, table: NodeTable, node: Node): void {
  if (
    table.watchedWrites.length === 0 ||
    !Node.isBinaryExpression(node) ||
    !isAssignmentOperator(node.getOperatorToken().getKind())
  ) {
    return;
  }
  for (const path of table.watchedWrites) {
    const read = readWrittenThrough(node.getLeft(), path);
    if (read !== null) {
      fact(db, "writesThrough", emitValue(db, table, read), path.join("."));
    }
  }
}

/**
 * `client.setConfig({ baseUrl })`: a call of a watched path that sets it,
 * stated the way a write to the path is, through the member read the
 * call is made on.
 */
function emitWatchedCall(db: Database, table: NodeTable, callee: Node): void {
  for (const path of table.watchedCalls) {
    const read = readWrittenThrough(callee, path);
    if (read !== null) {
      fact(db, "writesThrough", emitValue(db, table, read), path.join("."));
    }
  }
}

/** The read of `path[0]` a write's target is made through, or null when the target does not end with the path. */
function readWrittenThrough(
  target: Node,
  path: readonly string[],
): PropertyAccessExpression | null {
  let at = target;
  for (let index = path.length - 1; index >= 0; index -= 1) {
    if (!Node.isPropertyAccessExpression(at) || at.getName() !== path[index]) {
      return null;
    }
    if (index === 0) {
      return at;
    }
    at = at.getExpression();
  }
  return null;
}

/** A call or a construction, which the rules read as a call of the class. */
function isCall(node: Node): node is CallExpression | NewExpression {
  return Node.isCallExpression(node) || Node.isNewExpression(node);
}

/**
 * The facts of a call written as a statement, so an argument reaches
 * the parameter it lands in. Nothing else records one: extraction
 * follows a file's exports, and `registerRoutes(app)` is a statement.
 */
function emitStatementCall(db: Database, table: NodeTable, call: Node): void {
  if (isCall(call)) {
    emitValue(db, table, call);
  }
}

/**
 * The calls a module's own body runs, which is where a service that
 * builds its app at the top level hands it to another file, and the
 * properties it writes through the names it declares.
 */
function emitTopLevelStatements(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
): void {
  const writes = propertyWritesOf(sourceFile, sourceFile);
  for (const statement of sourceFile.getStatements()) {
    if (Node.isExpressionStatement(statement)) {
      const expression = statementExpressionOf(statement);
      emitStatementCall(db, table, expression);
      for (const assignment of assignmentsChained(expression)) {
        notePropertyWrite(writes, assignment);
      }
      emitExitCodeWrite(db, table, expression);
      emitWatchedWrite(db, table, expression);
      continue;
    }
    // A write under a branch or a loop settles nothing on its own, but
    // it still decides whether the other writes to that property do.
    if (TOP_LEVEL_BLOCKS.has(statement.getKind())) {
      forEachDescendantOfKinds(statement, TOP_LEVEL_WRITE_KINDS, (node) => {
        if (isFunctionRoot(node) || Node.isClassDeclaration(node)) {
          return true;
        }
        notePropertyWrite(writes, node);
        emitWatchedWrite(db, table, node);
        return false;
      });
    }
  }
  emitPropertyStores(db, table, writes);
  emitBodyCallPositions(
    db,
    table,
    sourceFile.getFilePath(),
    sourceFile.getStatements(),
  );
}

/** A call written as a statement, and whether it is written inside another statement of the body. */
interface StatementCall {
  readonly call: CallExpression;
  readonly nested: boolean;
}

/**
 * The calls written as statements among `statements`, in order, through
 * a block and the branches of an `if`, a `switch` or a `try`, and not into
 * a loop or a nested function. A call reached through one of those is
 * nested.
 */
function callStatementsIn(
  statements: readonly Node[],
  nested = false,
): StatementCall[] {
  return statements.flatMap((statement): StatementCall[] => {
    if (Node.isExpressionStatement(statement)) {
      const expression = statementExpressionOf(statement);
      return Node.isCallExpression(expression)
        ? [{ call: expression, nested }]
        : [];
    }
    if (Node.isBlock(statement)) {
      return callStatementsIn(statement.getStatements(), true);
    }
    if (Node.isIfStatement(statement)) {
      const otherwise = statement.getElseStatement();
      return callStatementsIn(
        [
          statement.getThenStatement(),
          ...(otherwise === undefined ? [] : [otherwise]),
        ],
        true,
      );
    }
    if (Node.isSwitchStatement(statement)) {
      return statement
        .getClauses()
        .flatMap((clause) => callStatementsIn(clause.getStatements(), true));
    }
    if (Node.isTryStatement(statement)) {
      const caught = statement.getCatchClause()?.getBlock();
      const last = statement.getFinallyBlock();
      return callStatementsIn(
        [
          statement.getTryBlock(),
          ...(caught === undefined ? [] : [caught]),
          ...(last === undefined ? [] : [last]),
        ],
        true,
      );
    }
    return [];
  });
}

/**
 * `bodyCallAt` for each call written as a statement among `statements`,
 * which the function or file at `ownerKey` runs in that order, and
 * `nestedBodyCall` for each one written inside another statement.
 */
function emitBodyCallPositions(
  db: Database,
  table: NodeTable,
  ownerKey: string,
  statements: readonly Node[],
): void {
  callStatementsIn(statements).forEach(({ call, nested }, position) => {
    const callKey = emitValue(db, table, call);
    fact(db, "bodyCallAt", ownerKey, String(position), callKey);
    if (nested) {
      fact(db, "nestedBodyCall", callKey);
    }
  });
}

/**
 * What a statement runs. `void main()` runs `main()` and throws the
 * promise away, so the call is what runs.
 */
function statementExpressionOf(statement: ExpressionStatement): Expression {
  const expression = peelValue(statement.getExpression());
  return Node.isVoidExpression(expression)
    ? peelValue(expression.getExpression())
    : expression;
}

/** Each assignment of `app.save = box.save = save`, or none for an expression that isn't one. */
function assignmentsChained(expression: Expression): BinaryExpression[] {
  return Node.isBinaryExpression(expression) &&
    isAssignmentOperator(expression.getOperatorToken().getKind())
    ? [expression, ...assignmentsChained(peelValue(expression.getRight()))]
    : [];
}

/** The statements at the top of a file that run code under them in place. */
const TOP_LEVEL_BLOCKS: ReadonlySet<SyntaxKind> = new Set([
  SyntaxKind.Block,
  SyntaxKind.IfStatement,
  SyntaxKind.TryStatement,
  SyntaxKind.SwitchStatement,
  SyntaxKind.LabeledStatement,
  SyntaxKind.ForStatement,
  SyntaxKind.ForOfStatement,
  SyntaxKind.ForInStatement,
  SyntaxKind.WhileStatement,
  SyntaxKind.DoStatement,
]);

/** An assignment, and the bodies a top-level write under a block is not part of. */
const TOP_LEVEL_WRITE_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_ROOT_KINDS,
  SyntaxKind.BinaryExpression,
  SyntaxKind.ClassDeclaration,
]);

/** Whether a nested function expression is directly under a return. */
function descendantIsReturned(fn: Node): boolean {
  const consumer = climbSyntax(fn).getParent();
  return consumer !== undefined && Node.isReturnStatement(consumer);
}

/** The names `export *` leaves out of a file: `default`, and each name the file exports itself, which wins. */
function ownExportNames(sourceFile: SourceFile): Set<string> {
  const own = new Set(["default"]);
  for (const [name] of directExportsOf(sourceFile)) {
    own.add(name);
  }
  for (const exportDecl of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportDeclaration,
  )) {
    for (const named of exportDecl.getNamedExports()) {
      own.add(named.getAliasNode()?.getText() ?? named.getName());
    }
    const namespace = exportDecl.getNamespaceExport()?.getName();
    if (namespace !== undefined) {
      own.add(namespace);
    }
  }
  return own;
}

/** What a file re-exports from another module, under which names. */
function extractReExportFacts(db: Database, sourceFile: SourceFile): void {
  const filePath = sourceFile.getFilePath();
  let own: Set<string> | undefined;

  for (const exportDecl of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportDeclaration,
  )) {
    const moduleKey = moduleKeyOf(exportDecl);
    if (moduleKey === null) {
      // `export { local }` without a specifier: handled by the full
      // tier through exported declarations.
      continue;
    }

    if (exportDecl.isNamespaceExport()) {
      own ??= ownExportNames(sourceFile);
      for (const name of own) {
        fact(db, "exportsOver", filePath, name, moduleKey);
      }
      fact(db, "reExportsAll", filePath, moduleKey);
      continue;
    }
    const modules = reExportedKeysOf(moduleKey, exportDecl);
    for (const named of exportDecl.getNamedExports()) {
      const exportedName = named.getAliasNode()?.getText() ?? named.getName();
      for (const module of modules) {
        fact(db, "reExports", filePath, exportedName, module, named.getName());
      }
    }
  }
}

/**
 * The keys a re-export's module is recorded under. A pack asks about an
 * installed package by the specifier the file writes, `next/navigation`,
 * so that is one of them. A project file has its path alone.
 */
function reExportedKeysOf(
  moduleKey: string,
  declaration: ImportDeclaration | ExportDeclaration,
): string[] {
  return packagesDeclaring(moduleKey).length === 0
    ? [moduleKey]
    : [...new Set(moduleKeysOf(moduleKey, moduleSpecifierOf(declaration)))];
}

/**
 * Full facts for a file: its re-exports plus every exported value,
 * so resolution can start from any export.
 */
export function extractFileFacts(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
): void {
  extractReExportFacts(db, sourceFile);
  const filePath = sourceFile.getFilePath();
  for (const word of directivesOf(sourceFile.getStatements())) {
    fact(db, "marks", filePath, word);
  }

  emitExports(db, table, sourceFile, emitExportedValue);
  emitTopLevelStatements(db, table, sourceFile);
}

/**
 * What an import takes from a CommonJS file: `module.exports` as its
 * default, and each name on the object the file exports. These are export
 * rows like any other, so every rule that follows an import follows them.
 *
 * A package's file states none. Packs and types say what a package gives,
 * and following these would open the files behind it.
 */
function emitImportedFromCommonJs(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
  emitExport: ExportEmitter,
): void {
  if (sourceFile.isInNodeModules()) {
    return;
  }
  const filePath = sourceFile.getFilePath();
  const given = commonJsDefaultOf(sourceFile);
  const { members, passedOn } = namesOnExportsOf(sourceFile);
  const values: Iterable<readonly [name: string, value: Node]> = [
    ...(given === null ? [] : [[DEFAULT_IMPORT_NAME, given] as const]),
    ...members,
  ];
  for (const [name, value] of values) {
    emitExport(db, table, filePath, name, value);
    const exported = exportedValueOf(value);
    if (exported !== null) {
      const row = [filePath, name, nodeId(exported)];
      table.importedFromCommonJs.add("exportsAs", row);
    }
  }

  for (const { loads, replaced } of passedOn) {
    const from = requiredProjectFile(loads);
    if (from === null) {
      continue;
    }
    for (const name of [...replaced, DEFAULT_IMPORT_NAME, WHOLE_EXPORT_NAME]) {
      fact(db, "exportsOver", filePath, name, from);
    }
    fact(db, "reExportsAll", filePath, from);
    table.importedFromCommonJs.add("reExportsAll", [filePath, from]);
  }
}

/**
 * A file's export statements alone: its re-exports, and an `exportsAs`
 * row for each value it exports, under the same key the full facts give
 * it, with none of the value's own facts. A later full read of the file
 * states the same rows again beside the values.
 */
export function extractExportFacts(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
): void {
  extractReExportFacts(db, sourceFile);
  emitExports(db, table, sourceFile, emitExportedKey);
}

/** What states one value a file exports, with or without the value's own facts. */
type ExportEmitter = (
  db: Database,
  table: NodeTable,
  filePath: string,
  name: string,
  spelling: Node,
) => void;

function emitExports(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
  emitExport: ExportEmitter,
): void {
  const filePath = sourceFile.getFilePath();
  for (const [name, spelling] of directExportsOf(sourceFile)) {
    emitExport(db, table, filePath, name, spelling);
  }

  for (const [name, value] of commonJsExportsOf(sourceFile)) {
    emitExport(db, table, filePath, name, value);
  }
  emitImportedFromCommonJs(db, table, sourceFile, emitExport);

  emitLocalExportLists(db, table, sourceFile, filePath, emitExport);
}

/** The nodes `extractCallFacts` states: every function, class and call, and what a namespace exports. */
const CALLER_FACT_KINDS: ReadonlySet<SyntaxKind> = new Set([
  ...FUNCTION_ROOT_KINDS,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.CallExpression,
  SyntaxKind.NewExpression,
  SyntaxKind.ModuleBlock,
]);

/**
 * Every call the file makes, each with the body it is written in. The
 * file's own facts reach only what its exports refer to and the
 * statements at its top level, so a call inside a function nothing
 * exports, or under a block at the top of the file, is stated here or
 * only when some other question happens to reach it.
 *
 * A function's facts already cover the calls in its body and in the
 * functions written inside it, so the walk stops at one. It goes on into
 * a class, since a field's value can be a function the class's facts
 * leave out, and into a constructor, which only a declared class states.
 * A variable read as `orders.list` is stated here too, since the read
 * itself is left until something looks for it.
 */
export function extractCallFacts(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
): void {
  if (declaresGlobals(sourceFile)) {
    emitVariables(db, table, sourceFile.getStatements(), declaresWithVar);
  }

  forEachDescendantOfKinds(sourceFile, CALLER_FACT_KINDS, (node) => {
    if (Node.isModuleBlock(node)) {
      emitVariables(db, table, node.getStatements(), isExported);
      return false;
    }

    if (Node.isClassDeclaration(node)) {
      emitClassFacts(db, table, node);
      return false;
    }

    if (Node.isFunctionDeclaration(node) || Node.isMethodDeclaration(node)) {
      if (node.hasBody()) {
        emitFunctionDeclaration(db, table, node);
      }
      return true;
    }

    if (Node.isExpression(node)) {
      emitValue(db, table, node);
      return isFunctionRoot(node);
    }

    return false;
  });
}

/** What the variables come down to in the statements that `chosen` picks. */
function emitVariables(
  db: Database,
  table: NodeTable,
  statements: readonly Statement[],
  chosen: (statement: VariableStatement) => boolean,
): void {
  for (const statement of statements) {
    if (!Node.isVariableStatement(statement) || !chosen(statement)) {
      continue;
    }
    for (const [, declared] of namesDeclaredIn(statement)) {
      if (Node.isBindingElement(declared)) {
        emitBindingElementFacts(db, table, declared);
      } else {
        emitBindingValues(db, table, declared);
      }
    }
  }
}

const isExported = (statement: VariableStatement): boolean =>
  statement.hasExportKeyword();

/** A script's `var` is a property of the global object, and its `let` and `const` aren't. */
const declaresWithVar = (statement: VariableStatement): boolean =>
  statement.getDeclarationKind() === VariableDeclarationKind.Var;

type DeclaredName = [string, VariableDeclaration | BindingElement];

/** What a variable statement declares: each name, with the variable or the part of a pattern. */
function namesDeclaredIn(statement: VariableStatement): DeclaredName[] {
  return statement.getDeclarations().flatMap((declaration) => {
    const name = declaration.getNameNode();
    const declared = Node.isIdentifier(name)
      ? [declaration]
      : name.getDescendantsOfKind(SyntaxKind.BindingElement);
    return declared.flatMap((one): DeclaredName[] => {
      const bound = one.getNameNode();
      return Node.isIdentifier(bound) ? [[bound.getText(), one]] : [];
    });
  });
}

/**
 * The exports this file states in its own syntax, with no chain
 * following: the `moduleExport` rules flatten re-exports, so the
 * emitter's whole job is one file's own statements.
 */
function directExportsOf(sourceFile: SourceFile): Array<[string, Node]> {
  const found: Array<[string, Node]> = [];
  collectDirectExports(sourceFile.getStatements(), found);
  return found;
}

function collectDirectExports(
  statements: Node[],
  found: Array<[string, Node]>,
): void {
  for (const statement of statements) {
    // A `declare module "name"` block wraps a package's whole surface,
    // so its exported statements are the file's exports.
    if (
      Node.isModuleDeclaration(statement) &&
      statement.getDeclarationKind() === ModuleDeclarationKind.Module &&
      statement.getBody() !== undefined
    ) {
      collectDirectExports(statement.getStatements(), found);
      continue;
    }

    if (
      Node.isFunctionDeclaration(statement) ||
      Node.isClassDeclaration(statement)
    ) {
      if (!statement.hasExportKeyword()) {
        continue;
      }
      if (statement.hasDefaultKeyword()) {
        found.push(["default", statement]);
        continue;
      }
      const name = statement.getName();
      if (name !== undefined && name.length > 0) {
        found.push([name, statement]);
      }
      continue;
    }

    if (Node.isVariableStatement(statement) && statement.hasExportKeyword()) {
      found.push(...namesDeclaredIn(statement));
      continue;
    }

    if (Node.isExportAssignment(statement) && !statement.isExportEquals()) {
      const expression = statement.getExpression();
      // A bare name goes through the local-declaration path with the
      // export lists; anything else is the exported value itself.
      if (!Node.isIdentifier(expression)) {
        found.push(["default", expression]);
      }
    }
  }
}

/**
 * `export { a, b as c }` with no module specifier: each name points at
 * a declaration in this file, or at an import, which makes the export
 * a re-export the rules flatten.
 */
function emitLocalExportLists(
  db: Database,
  table: NodeTable,
  sourceFile: SourceFile,
  filePath: string,
  emitExport: ExportEmitter,
): void {
  for (const exportDecl of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportDeclaration,
  )) {
    if (isReExport(exportDecl)) {
      continue;
    }
    for (const named of exportDecl.getNamedExports()) {
      const alias = named.getAliasNode()?.getText() ?? named.getName();
      for (const declaration of named.getLocalTargetDeclarations()) {
        emitExportedDeclaration(
          db,
          table,
          filePath,
          alias,
          declaration,
          emitExport,
        );
      }
    }
  }

  // `export default x` takes the value x has where the statement runs,
  // and an export list gives the live binding.
  for (const assignment of statementsOfKind(
    sourceFile,
    SyntaxKind.ExportAssignment,
  )) {
    if (assignment.isExportEquals()) {
      continue;
    }
    const expression = assignment.getExpression();
    if (!Node.isIdentifier(expression)) {
      continue;
    }
    const declarations = symbolOf(expression)?.getDeclarations() ?? [];
    for (const declaration of declarations) {
      if (declaresALocal(declaration) && readsMayDiffer(declaration)) {
        emitExport(db, table, filePath, "default", expression);
        continue;
      }
      emitExportedDeclaration(
        db,
        table,
        filePath,
        "default",
        declaration,
        emitExport,
      );
    }
  }
}

/**
 * An exported name backed by an import becomes a `reExports` fact for
 * the rules to flatten; one backed by a local declaration is stated as
 * the exported value.
 */
function emitExportedDeclaration(
  db: Database,
  table: NodeTable,
  filePath: string,
  alias: string,
  declaration: Node,
  emitExport: ExportEmitter,
): void {
  const required = Node.isImportEqualsDeclaration(declaration)
    ? runtimeImportsOf(declaration)
    : null;
  if (required !== null) {
    for (const [module, name] of required) {
      fact(db, "reExports", filePath, alias, module, name);
    }
    return;
  }

  const specifier = importSpecifierOf(declaration);
  if (specifier !== null) {
    const importDecl = declaration.getFirstAncestorByKind(
      SyntaxKind.ImportDeclaration,
    );
    const moduleKey = importDecl === undefined ? null : moduleKeyOf(importDecl);
    if (importDecl !== undefined && moduleKey !== null) {
      const name = importedNameOf(declaration);
      for (const module of reExportedKeysOf(moduleKey, importDecl)) {
        fact(db, "reExports", filePath, alias, module, name);
      }
    }

    return;
  }

  emitExport(db, table, filePath, alias, declaration);
}

/** The exported value's own facts, and its `exportsAs` row. */
function emitExportedValue(
  db: Database,
  table: NodeTable,
  filePath: string,
  name: string,
  spelling: Node,
): void {
  const exported = exportedValueOf(spelling);
  if (exported === null) {
    return;
  }
  // A variable's row has always been stated before its value's facts.
  if (Node.isVariableDeclaration(exported)) {
    emitExportedKey(db, table, filePath, name, exported);
    emitBindingValues(db, table, exported);
    return;
  }
  stateExportedValue(db, table, exported);
  emitExportedKey(db, table, filePath, name, exported);
}

/** The `exportsAs` row alone. */
function emitExportedKey(
  db: Database,
  table: NodeTable,
  filePath: string,
  name: string,
  spelling: Node,
): void {
  const exported = exportedValueOf(spelling);
  if (exported === null) {
    return;
  }
  const id = nodeId(exported);
  table.byId.set(id, exported);
  fact(db, "exportsAs", filePath, name, id);
}

/**
 * The node an export's `exportsAs` row is keyed on: the function, class,
 * variable or binding element declared, or the expression a default
 * export writes. Anything else states no row.
 */
function exportedValueOf(spelling: Node): Node | null {
  const declaration = declarationCarryingTheBody(spelling);
  if (
    isFunctionRoot(declaration) ||
    Node.isClassDeclaration(declaration) ||
    Node.isVariableDeclaration(declaration) ||
    Node.isBindingElement(declaration)
  ) {
    return declaration;
  }
  return Node.isExpression(declaration) ? peelValue(declaration) : null;
}

function stateExportedValue(
  db: Database,
  table: NodeTable,
  exported: Node,
): void {
  if (isFunctionRoot(exported)) {
    emitFunctionDeclaration(db, table, exported);
    return;
  }

  if (Node.isClassDeclaration(exported)) {
    emitClassFacts(db, table, exported);
    return;
  }

  if (Node.isBindingElement(exported)) {
    emitBindingElementFacts(db, table, exported);
    return;
  }

  if (Node.isExpression(exported)) {
    emitValue(db, table, exported);
  }
}
