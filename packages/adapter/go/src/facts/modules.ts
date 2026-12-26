/**
 * Reads a Go project's files, groups them into packages, binds each
 * import, and states the facts about every name the files declare.
 *
 * A folder can have more than one package clause, such as an external
 * test package `shop_test` beside `shop`. The package the folder's
 * importers get is keyed on the folder, and any other on the folder and
 * its name. An import binds its alias, else the package clause name
 * of a package in the run, else the name goimports assumes from the
 * path. A file that cannot be read or parsed is listed as unread with
 * the reason, and the rest of the project is still read.
 */

import fs from "node:fs";
import path from "node:path";

import { builtOnlyForTests } from "../buildConstraint.js";
import { declarationsLeftOut, withoutNodes } from "../buildConstraints.js";
import { mockReasonsIn } from "../mocks.js";
import { importsIn, resolveImport } from "../modules.js";
import { parseGo } from "../parser.js";
import { testCodeIn } from "../project.js";
import { goReleaseOf } from "../standardLibrary.js";
import { STANDARD_LIBRARY_PACKAGES } from "../standardLibraryTypes.js";
import {
  declaredAsOneOf,
  declaringSidesOf,
  emitFunctionFacts,
  emitPackageItems,
  emitTypeMembers,
  emitTypeSpec,
  functionTypesOf,
  packageItemsOf,
} from "./items.js";
import { emitLibraryValueTypes } from "./libraryValues.js";
import { STRING_LITERAL_TYPES } from "./literals.js";
import { emitMethodTypes } from "./methodTypes.js";
import {
  BLANK,
  collectAssignment,
  collectLocalSpecs,
  collectRange,
  collectReceive,
  collectShortVar,
  collectStep,
  emitCaseVariable,
  emitDotImportRead,
  emitQualifiedType,
  emitSelector,
  isExported,
  NameWrites,
  nameKey,
} from "./names.js";
import { PropertyWrites } from "./stores.js";
import {
  emitAssertion,
  emitBinary,
  emitCall,
  emitCollectionType,
  emitComposite,
  emitConversion,
  emitElidedComposite,
  emitGoroutine,
  emitIndex,
  emitLiteral,
  emitRange,
  emitReturn,
  emitSend,
  emitUnary,
  emitWrittenValue,
} from "./values.js";

import type { Database } from "@suss/datalog";
import type { MockReason } from "../mocks.js";
import type { GoImport, GoModule, ImportTarget } from "../modules.js";
import type { GoNode, GoTree } from "../parser.js";
import type { GoProject, TestCodeReason } from "../project.js";
import type { ItemScope } from "./items.js";
import type { GoFactContext, GoFileNames, GoImportBinding } from "./names.js";

/** The name each standard library package declares, such as `rand` for `math/rand/v2`. */
const STANDARD_PACKAGE_NAMES: ReadonlySet<string> = new Set(
  STANDARD_LIBRARY_PACKAGES.map(assumedPackageName),
);

/** A file read and parsed, with what its package clause and imports say. */
export interface GoParsedFile {
  readonly path: string;
  readonly packageDir: string;
  readonly module: GoModule | null;
  readonly root: GoNode;
  readonly packageName: string;
  /** Why the file is test code, or null for production code. */
  readonly testCode: TestCodeReason | null;
  /** Why the file is a mock or a test helper, or null. */
  readonly mock: MockReason | null;
  readonly imports: readonly GoImport[];
}

export interface UnreadGoFile {
  readonly path: string;
  readonly reason: string;
}

export interface GoFilesRead {
  readonly files: readonly GoParsedFile[];
  readonly unread: readonly UnreadGoFile[];
}

export type GoParse = (source: string) => Promise<GoTree>;

interface FileParsed {
  readonly root: GoNode;
  readonly packageName: string;
}

type FileOutcome = FileParsed | { readonly reason: string };

function packageClauseOf(root: GoNode): string | null {
  const clause = root.namedChildren.find(
    (child) => child.type === "package_clause",
  );
  return clause?.namedChildren[0]?.text ?? null;
}

async function readOne(file: string, parse: GoParse): Promise<FileOutcome> {
  try {
    const tree = await parse(await fs.promises.readFile(file, "utf8"));
    const packageName = packageClauseOf(tree.rootNode);
    if (packageName === null) {
      return { reason: "the file has no package clause" };
    }
    return { root: tree.rootNode, packageName };
  } catch (error) {
    return { reason: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The files of one package, each parsed again without the declarations
 * an ordinary build takes from another file. The rest of a file keeps
 * its lines and columns.
 */
async function asBuilt<T extends FileParsed & { readonly path: string }>(
  files: readonly T[],
  parse: GoParse,
): Promise<T[]> {
  const leftOut = declarationsLeftOut(files);
  return Promise.all(
    files.map(async (file) => {
      const nodes = leftOut.get(file) ?? [];
      if (nodes.length === 0) {
        return file;
      }
      const source = await fs.promises.readFile(file.path, "utf8");
      const tree = await parse(withoutNodes(source, nodes));
      return { ...file, root: tree.rootNode };
    }),
  );
}

/**
 * Parses every file the project found. A file that fails is unread, with
 * the reason, and does not stop the others. `parse` is for a test that
 * needs a parse to fail.
 */
export async function readGoFiles(
  project: GoProject,
  parse: GoParse = parseGo,
): Promise<GoFilesRead> {
  const parsed: Omit<GoParsedFile, "testCode" | "mock" | "imports">[] = [];
  const unread: UnreadGoFile[] = [];
  for (const file of project.files) {
    const outcome = await readOne(file.path, parse);
    if ("reason" in outcome) {
      unread.push({ path: file.path, reason: outcome.reason });
      continue;
    }

    parsed.push({
      path: file.path,
      packageDir: file.packageDir,
      module: file.module,
      ...outcome,
    });
  }
  const packages = groupBy(
    parsed,
    (file) => `${file.packageDir}\n${file.packageName}`,
  );
  const built = new Map<string, GoNode>();
  for (const files of packages.values()) {
    for (const file of await asBuilt(files, parse)) {
      built.set(file.path, file.root);
    }
  }
  const read = parsed.map((file) => {
    const root = built.get(file.path) ?? file.root;
    return { ...file, root, imports: importsIn(root) };
  });
  const testCode = testCodeIn(
    project,
    new Map(
      read.map((file) => [file.path, file.imports.map((one) => one.path)]),
    ),
    new Set(
      read
        .filter((file) => builtOnlyForTests(file.root))
        .map((file) => file.path),
    ),
  );
  const mocks = mockReasonsIn(read, project.root, STANDARD_PACKAGE_NAMES);
  return {
    files: read.map((file) => ({
      ...file,
      testCode: testCode.get(file.path) ?? null,
      mock: mocks.get(file.path) ?? null,
    })),
    unread,
  };
}

/** One package: the files of a folder that share a package clause. */
export interface GoPackageScope extends ItemScope {
  readonly dir: string;
  readonly name: string;
  readonly files: readonly GoParsedFile[];
}

function groupBy<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key) ?? [];
    group.push(item);
    groups.set(key, group);
  }
  return groups;
}

function productionCount(files: readonly GoParsedFile[]): number {
  return files.filter((file) => file.testCode === null).length;
}

/**
 * Orders a folder's package names so the one the folder's importers get
 * comes first: not an external test package, then the most production
 * files, then the folder's own name, then alphabetical.
 */
function primaryFirst(
  dir: string,
  byName: ReadonlyMap<string, readonly GoParsedFile[]>,
): (a: string, b: string) => number {
  const rank = (name: string): number[] => [
    name.endsWith("_test") ? 1 : 0,
    -productionCount(byName.get(name) ?? []),
    name === path.basename(dir) ? 0 : 1,
  ];
  return (a, b) => {
    const left = rank(a);
    const right = rank(b);
    const differs = left.findIndex((value, index) => value !== right[index]);
    if (differs !== -1) {
      return (left[differs] ?? 0) - (right[differs] ?? 0);
    }
    return a < b ? -1 : 1;
  };
}

function scopeOf(
  key: string,
  dir: string,
  name: string,
  files: readonly GoParsedFile[],
): GoPackageScope {
  const items = packageItemsOf(
    files.map((file) => ({
      path: file.path,
      root: file.root,
      inTests: file.testCode !== null,
    })),
  );
  const names = declaringSidesOf(items);
  const production = productionCount(files) > 0;
  const testDeclared = [...names.values()].some((sides) => sides.tests);
  return {
    key,
    dir,
    name,
    files,
    items,
    names,
    typeNames: declaredAsOneOf(items, ["type", "alias"]),
    functionTypes: functionTypesOf(items),
    variableNames: declaredAsOneOf(items, ["variable"]),
    production,
    testView: production && testDeclared ? `${key}@tests` : null,
  };
}

/** Every package the files make up, the one a folder's importers get first in its folder. */
export function packageScopesOf(
  files: readonly GoParsedFile[],
): GoPackageScope[] {
  const scopes: GoPackageScope[] = [];
  for (const [dir, inDir] of groupBy(files, (file) => file.packageDir)) {
    const byName = groupBy(inDir, (file) => file.packageName);
    const names = [...byName.keys()].sort(primaryFirst(dir, byName));
    names.forEach((name, index) => {
      const key = index === 0 ? dir : `${dir}@${name}`;
      scopes.push(scopeOf(key, dir, name, byName.get(name) ?? []));
    });
  }
  return scopes;
}

/**
 * The name an import with no alias binds when suss has not read the
 * package, by the rule goimports uses: the last element of the path,
 * or the one before it when the last is a major version such as `v5`,
 * without a `go-` prefix, cut at the first character that cannot start
 * or continue an identifier. `gopkg.in/yaml.v3` binds `yaml`.
 */
export function assumedPackageName(importPath: string): string {
  const parts = importPath.split("/");
  const last = parts.at(-1) ?? importPath;
  const major = /^v\d+$/.test(last) && parts.length > 1;
  const base = (major ? (parts.at(-2) ?? last) : last).replace(/^go-/, "");
  const cut = base.search(/[^\p{L}\p{Nd}_]/u);
  return cut === -1 ? base : base.slice(0, cut);
}

/**
 * The key a file's import of `imported` reads exports from, or null when
 * the file may not read it. Go builds a package's own `_test.go` files
 * only into that package's tests, so only a test in the same folder sees
 * them, but every test sees a file that has a build tag for tests.
 * Production code never sees a package that is all test code.
 */
function viewSeenBy(
  file: GoParsedFile,
  imported: GoPackageScope,
): string | null {
  const inTests = file.testCode !== null;
  if (!imported.production) {
    return inTests ? imported.key : null;
  }
  const seesTestCode =
    inTests &&
    (file.packageDir === imported.dir ||
      imported.files.some((one) => one.testCode === "buildTag"));
  return seesTestCode && imported.testView !== null
    ? imported.testView
    : imported.key;
}

/** The capitalized names a dot import of a package in the run brings into a file. */
function exportedNames(
  imported: GoPackageScope,
  view: string | null,
): ReadonlySet<string> {
  if (view === null) {
    return new Set();
  }
  const seesTests = view === imported.testView || !imported.production;
  const names = [...imported.names]
    .filter(
      ([name, sides]) =>
        isExported(name) && (sides.production || (seesTests && sides.tests)),
    )
    .map(([name]) => name);
  return new Set(names);
}

/** `resolveImport`, asked once per import path and module. */
class ImportResolver {
  private readonly project: GoProject;
  private readonly known = new Map<string, ImportTarget>();

  constructor(project: GoProject) {
    this.project = project;
  }

  resolve(importPath: string, from: GoModule | null): ImportTarget {
    const key = `${from?.root ?? ""}\n${importPath}`;
    const cached = this.known.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const target = resolveImport(importPath, from, this.project);
    this.known.set(key, target);
    return target;
  }
}

function bindingOf(
  file: GoParsedFile,
  spec: GoImport,
  imports: ImportResolver,
  primaryByDir: ReadonlyMap<string, GoPackageScope>,
): GoImportBinding {
  const target = imports.resolve(spec.path, file.module);
  const imported =
    target.kind === "local" ? (primaryByDir.get(target.dir) ?? null) : null;
  const view = imported === null ? null : viewSeenBy(file, imported);
  return {
    name: spec.name ?? imported?.name ?? assumedPackageName(spec.path),
    path: spec.path,
    spec: spec.node,
    scope: view,
    exported:
      spec.name === "." && imported !== null
        ? exportedNames(imported, view)
        : null,
    types: imported?.typeNames ?? null,
    functionTypes: imported?.functionTypes ?? null,
  };
}

function fileNamesOf(
  file: GoParsedFile,
  scope: GoPackageScope,
  bindings: readonly GoImportBinding[],
): GoFileNames {
  const imports = new Map<string, GoImportBinding>();
  const dotImports: GoImportBinding[] = [];
  for (const binding of bindings) {
    if (binding.name === ".") {
      dotImports.push(binding);
      continue;
    }

    if (binding.name !== BLANK) {
      imports.set(binding.name, binding);
    }
  }
  return {
    path: file.path,
    inTests: file.testCode !== null,
    mock: file.mock,
    goRelease: goReleaseOf(file.module),
    package: scope,
    imports,
    dotImports,
  };
}

/**
 * Each import is a namespace bound in its file, by the path it imports,
 * and by the package in the run it resolves to, so a read of `pkg.Name`
 * comes from the path and reaches the declaration.
 */
function emitImportFacts(
  db: Database,
  file: string,
  bindings: readonly GoImportBinding[],
): void {
  for (const binding of bindings) {
    db.add("importsModule", [file, binding.path]);
    if (binding.name === BLANK || binding.name === ".") {
      continue;
    }

    const key = nameKey(file, binding.name);
    db.add("imports", [key, binding.path, "*"]);
    if (binding.scope !== null) {
      db.add("imports", [key, binding.scope, "*"]);
      db.add("namesPackage", [key, binding.scope]);
    }
  }
}

type Visitor = (ctx: GoFactContext, node: GoNode) => void;

/** The node types of a value written out in the source. */
const LITERAL_TYPES: readonly string[] = [
  ...STRING_LITERAL_TYPES,
  "int_literal",
  "float_literal",
  "imaginary_literal",
  "rune_literal",
  "true",
  "false",
  "nil",
  "iota",
];

const COLLECTION_TYPES: readonly string[] = [
  "slice_type",
  "array_type",
  "implicit_length_array_type",
  "map_type",
  "channel_type",
];

function visitEach(
  types: readonly string[],
  visit: Visitor,
): Record<string, Visitor> {
  return Object.fromEntries(types.map((type) => [type, visit]));
}

/** An assignment can write a variable, a field or an entry. */
function collectAssignmentWrites(ctx: GoFactContext, statement: GoNode): void {
  collectAssignment(ctx, statement);
  ctx.stores.collect(ctx, statement);
}

/** A range clause writes the names it gives, and may run what it ranges over. */
function collectRangeFacts(ctx: GoFactContext, clause: GoNode): void {
  collectRange(ctx, clause);
  emitRange(ctx, clause);
}

/** What the walk of a file states at each kind of node. */
const VISITORS: Record<string, Visitor> = {
  ...visitEach(LITERAL_TYPES, emitLiteral),
  ...visitEach(COLLECTION_TYPES, emitCollectionType),
  function_declaration: emitFunctionFacts,
  method_declaration: emitFunctionFacts,
  func_literal: emitFunctionFacts,
  struct_type: emitTypeMembers,
  interface_type: emitTypeMembers,
  type_spec: emitTypeSpec,
  selector_expression: emitSelector,
  qualified_type: emitQualifiedType,
  short_var_declaration: collectShortVar,
  assignment_statement: collectAssignmentWrites,
  inc_statement: collectStep,
  dec_statement: collectStep,
  var_declaration: collectLocalSpecs,
  const_declaration: collectLocalSpecs,
  range_clause: collectRangeFacts,
  receive_statement: collectReceive,
  send_statement: emitSend,
  type_case: emitCaseVariable,
  default_case: emitCaseVariable,
  identifier: emitDotImportRead,
  type_identifier: emitDotImportRead,
  call_expression: emitCall,
  type_conversion_expression: emitConversion,
  go_statement: emitGoroutine,
  composite_literal: emitComposite,
  literal_value: emitElidedComposite,
  return_statement: emitReturn,
  binary_expression: emitBinary,
  unary_expression: emitUnary,
  index_expression: emitIndex,
  slice_expression: emitWrittenValue,
  type_assertion_expression: emitAssertion,
};

/** Visits a file's nodes in source order, which the writes to a name are settled in. */
function walkFile(ctx: GoFactContext, root: GoNode): void {
  const stack: GoNode[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    VISITORS[node.type]?.(ctx, node);
    const children = node.namedChildren;
    for (let index = children.length - 1; index >= 0; index -= 1) {
      const child = children[index];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }
}

export interface GoFacts {
  readonly scopes: readonly GoPackageScope[];
  /** What each file read can see, by its path. */
  readonly files: ReadonlyMap<string, GoFileNames>;
}

/**
 * States the facts about every package the files make up. The writes to
 * a package's variables are settled once every package is walked, since
 * any of them can write one, `hooks.OnSave = save`.
 */
export function emitGoFacts(
  db: Database,
  project: GoProject,
  read: GoFilesRead,
): GoFacts {
  const scopes = packageScopesOf(read.files);
  const primaryByDir = new Map(
    scopes
      .filter((scope) => scope.key === scope.dir)
      .map((scope) => [scope.dir, scope]),
  );
  const imports = new ImportResolver(project);
  const files = new Map<string, GoFileNames>();
  const packageWrites = new NameWrites();
  for (const scope of scopes) {
    const writes = new NameWrites();
    const stores = new PropertyWrites();
    for (const file of scope.files) {
      const bindings = file.imports.map((spec) =>
        bindingOf(file, spec, imports, primaryByDir),
      );
      files.set(file.path, fileNamesOf(file, scope, bindings));
      emitImportFacts(db, file.path, bindings);
    }
    emitPackageItems(db, scope, files, packageWrites);
    for (const file of scope.files) {
      const names = files.get(file.path);
      if (names !== undefined) {
        walkFile({ db, file: names, writes, packageWrites, stores }, file.root);
      }
    }
    writes.emit(db);
    stores.emit(db);
  }
  packageWrites.emit(db);
  emitLibraryValueTypes(db, files.values());
  emitMethodTypes(db, scopes, files);
  return { scopes, files };
}
