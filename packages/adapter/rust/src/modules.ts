/**
 * The module tree of each crate, and where the first segment of a `use`
 * path leads.
 *
 * A crate's modules start at its root file and follow each `mod`
 * declaration: `mod x;` to `x.rs`, `x/mod.rs` or the file a `#[path]`
 * attribute gives, and `mod x { .. }` in place. A module under a `cfg`
 * that is true only when compiling tests is marked, and so is every module
 * below it. A `mod` inside a macro call is not followed.
 *
 * A `use` path's first segment resolves to a module of the crate, a crate
 * in the repository, an outside crate with its version, or the standard
 * library. DESIGN.md has the rules.
 */

import fs from "node:fs/promises";
import path from "node:path";

import { parseRust } from "./parser.js";
import { crateNameOf, isTestTarget } from "./project.js";

import type { RustNode, RustTree } from "./parser.js";
import type {
  CargoPackage,
  CrateTarget,
  Dependency,
  RustProject,
  RustSourceFile,
  TestCodeReason,
} from "./project.js";

/** The `mod` declarations at the top level of a file or of a `mod x { .. }` body. */
export interface ModuleItems {
  /** An inner `#![cfg(..)]` that is true only when compiling tests. */
  readonly cfgTest: boolean;
  readonly mods: readonly ModDeclaration[];
}

export interface ModDeclaration {
  /** Without the `r#` of a raw identifier. */
  readonly name: string;
  /** The items written in place, or null for `mod x;`, whose items are in another file. */
  readonly body: ModuleItems | null;
  /** A `#[path = ".."]` attribute's value, as written. */
  readonly path: string | null;
  /** An outer `#[cfg(..)]`, or an inner one in its body, that is true only when compiling tests. */
  readonly cfgTest: boolean;
  /** What each outer `#[cfg(..)]` says, such as `feature = "private"`, so a missing file can be explained. */
  readonly cfg: readonly string[];
  /** 1-based. */
  readonly line: number;
}

const COMMENTS = new Set(["line_comment", "block_comment"]);

/** Outer attributes come before the item they are on, with comments allowed between them. */
export function moduleItemsIn(container: RustNode): ModuleItems {
  const mods: ModDeclaration[] = [];
  let attributes: RustNode[] = [];
  let cfgTest = false;
  for (const child of container.namedChildren) {
    if (COMMENTS.has(child.type)) {
      continue;
    }

    if (child.type === "attribute_item") {
      attributes.push(child);
      continue;
    }

    if (child.type === "inner_attribute_item") {
      cfgTest = cfgTest || isCfgTest(child);
    }

    if (child.type === "mod_item") {
      mods.push(modDeclaration(child, attributes));
    }
    attributes = [];
  }
  return { cfgTest, mods };
}

function modDeclaration(
  item: RustNode,
  attributes: readonly RustNode[],
): ModDeclaration {
  const bodyNode = item.childForFieldName("body");
  const body = bodyNode === null ? null : moduleItemsIn(bodyNode);
  const written = attributes
    .map(pathAttributeOf)
    .find((value) => value !== null);
  return {
    name: identifierName(item.childForFieldName("name")?.text ?? ""),
    body,
    path: written ?? null,
    cfgTest: attributes.some(isCfgTest) || body?.cfgTest === true,
    cfg: attributes.flatMap((attribute) => {
      const parts = attributeParts(attribute);
      return parts?.name === "cfg" && parts.tokens !== null
        ? [parts.tokens.text.slice(1, -1).trim()]
        : [];
    }),
    line: item.startPosition.row + 1,
  };
}

interface AttributeParts {
  name: string;
  /** The `(..)` after the name. */
  tokens: RustNode | null;
  /** The value after `=`. */
  value: RustNode | null;
}

function attributeParts(item: RustNode): AttributeParts | null {
  const attribute = item.namedChildren.find(
    (child) => child.type === "attribute",
  );
  const name = attribute?.namedChildren[0];
  if (attribute === undefined || name === undefined) {
    return null;
  }
  return {
    name: name.text,
    tokens: attribute.childForFieldName("arguments"),
    value: attribute.childForFieldName("value"),
  };
}

function pathAttributeOf(item: RustNode): string | null {
  const parts = attributeParts(item);
  if (parts?.name !== "path" || parts.value === null) {
    return null;
  }
  return stringValue(parts.value);
}

const ESCAPES: Readonly<Record<string, string>> = {
  "\\\\": "\\",
  '\\"': '"',
  "\\'": "'",
};

/** The text of a string literal, with the escapes a file path can have read back. */
function stringValue(literal: RustNode): string | null {
  if (
    literal.type !== "string_literal" &&
    literal.type !== "raw_string_literal"
  ) {
    return null;
  }
  return literal.namedChildren
    .map((part) => ESCAPES[part.text] ?? part.text)
    .join("");
}

function isCfgTest(item: RustNode): boolean {
  const parts = attributeParts(item);
  if (parts?.name !== "cfg" || parts.tokens === null) {
    return false;
  }
  const [predicate] = predicatesIn(parts.tokens);
  return predicate !== undefined && requiresTest(predicate);
}

/** The comma-separated predicates inside a `(..)` token tree. */
function predicatesIn(tokens: RustNode): RustNode[][] {
  const groups: RustNode[][] = [[]];
  for (const token of tokens.children.slice(1, -1)) {
    if (token.type === ",") {
      groups.push([]);
      continue;
    }
    groups[groups.length - 1]?.push(token);
  }
  return groups.filter((group) => group.length > 0);
}

/**
 * `test` is true only when compiling tests, and so is `all(..)` with
 * such a predicate in it, and `any(..)` when every branch is one.
 * `not(test)` and every other predicate can be true in a normal build.
 */
function requiresTest(predicate: readonly RustNode[]): boolean {
  const [head, inner] = predicate;
  if (head?.type !== "identifier") {
    return false;
  }

  if (predicate.length === 1) {
    return head.text === "test";
  }
  if (predicate.length !== 2 || inner?.type !== "token_tree") {
    return false;
  }
  return CFG_COMBINATORS[head.text]?.(predicatesIn(inner)) ?? false;
}

const CFG_COMBINATORS: Readonly<
  Record<string, (predicates: RustNode[][]) => boolean>
> = {
  all: (predicates) => predicates.some(requiresTest),
  any: (predicates) => predicates.length > 0 && predicates.every(requiresTest),
  not: () => false,
};

/** `r#type` is the identifier `type`, which is also the name of its file. */
function identifierName(text: string): string {
  return text.startsWith("r#") ? text.slice(2) : text;
}

export interface RustModule {
  /** From the crate root: empty for the root, `["api", "v1"]` for `crate::api::v1`. */
  readonly path: readonly string[];
  /** The file the module's items are in. An inline module's file is the file it is written in. */
  readonly file: string;
  readonly inline: boolean;
  /** Compiled only for tests, because of a `cfg` on this module or one above it. */
  readonly testOnly: boolean;
  readonly crate: CrateTarget;
  readonly parent: RustModule | null;
  readonly children: ReadonlyMap<string, RustModule>;
  /** Child modules declared with `mod x;` whose file could not be found or read. */
  readonly missingChildren: ReadonlyMap<string, UnresolvedMod>;
}

/** A `mod` declaration whose file could not be found or read, or a crate root that could not be read. */
export interface UnresolvedMod {
  /** The module path it would have had, empty for a crate root. */
  readonly path: readonly string[];
  readonly declaredIn: string;
  /** 1-based, or 0 for a crate root. */
  readonly line: number;
  readonly testOnly: boolean;
  /** The declaration's `cfg` attributes, which often explain the missing file, as in `feature = "private"`. */
  readonly cfg: readonly string[];
  readonly reason: string;
}

export interface CrateModules {
  readonly target: CrateTarget;
  /** Null when the crate root file cannot be read. */
  readonly root: RustModule | null;
  /** Depth first, in declaration order. */
  readonly modules: readonly RustModule[];
  readonly unresolved: readonly UnresolvedMod[];
}

export interface ReadModulesOptions {
  /** A caller that keeps its trees passes its own parse, so each file is parsed once. */
  parse?: (source: string) => Promise<RustTree>;
}

type ItemsRead = ModuleItems | { reason: string };

/** Each file's top-level `mod` declarations, read once however many crates reach it. */
class ItemReader {
  private readonly read = new Map<string, Promise<ItemsRead>>();
  private readonly parse: (source: string) => Promise<RustTree>;

  constructor(options: ReadModulesOptions) {
    this.parse = options.parse ?? parseRust;
  }

  itemsOf(file: string): Promise<ItemsRead> {
    const known = this.read.get(file);
    if (known !== undefined) {
      return known;
    }

    const items = fs.readFile(file, "utf8").then(
      async (source): Promise<ItemsRead> =>
        moduleItemsIn((await this.parse(source)).rootNode),
      (err: unknown): ItemsRead => ({
        reason: `it cannot be read: ${err instanceof Error ? err.message : String(err)}`,
      }),
    );
    this.read.set(file, items);
    return items;
  }
}

export function crateModules(
  target: CrateTarget,
  options: ReadModulesOptions = {},
): Promise<CrateModules> {
  return walkCrate(target, new ItemReader(options));
}

/**
 * Where a module's `mod x;` declarations look for their files. A crate
 * root, a `mod.rs` file and a file a `#[path]` attribute gives look
 * beside themselves. Any other file `a.rs` looks in `a/`, which
 * `relative` gives.
 */
interface Placement {
  readonly dir: string;
  readonly relative: string | null;
}

/** A module whose children are still being added. */
type OpenModule = RustModule & {
  readonly parent: OpenModule | null;
  readonly children: Map<string, OpenModule>;
  readonly missingChildren: Map<string, UnresolvedMod>;
};

async function walkCrate(
  target: CrateTarget,
  reader: ItemReader,
): Promise<CrateModules> {
  const modules: RustModule[] = [];
  const unresolved: UnresolvedMod[] = [];
  const rootItems = await reader.itemsOf(target.root);
  if ("reason" in rootItems) {
    unresolved.push({
      path: [],
      declaredIn: target.root,
      line: 0,
      testOnly: false,
      cfg: [],
      reason: `${path.basename(target.root)}: ${rootItems.reason}`,
    });
    return { target, root: null, modules, unresolved };
  }

  const addModule = (
    parent: OpenModule | null,
    name: string,
    file: string,
    inline: boolean,
    testOnly: boolean,
  ): OpenModule => {
    const module: OpenModule = {
      path: parent === null ? [] : [...parent.path, name],
      file,
      inline,
      testOnly,
      crate: target,
      parent,
      children: new Map(),
      missingChildren: new Map(),
    };
    modules.push(module);
    parent?.children.set(name, module);
    return module;
  };

  const visit = async (
    module: OpenModule,
    items: ModuleItems,
    placement: Placement,
    filesAbove: ReadonlySet<string>,
  ): Promise<void> => {
    for (const declaration of items.mods) {
      const testOnly = module.testOnly || declaration.cfgTest;
      if (declaration.body !== null) {
        const inline = addModule(
          module,
          declaration.name,
          module.file,
          true,
          testOnly,
        );
        await visit(
          inline,
          declaration.body,
          inlinePlacement(placement, declaration),
          filesAbove,
        );
        continue;
      }

      const missing = (reason: string): void => {
        const entry: UnresolvedMod = {
          path: [...module.path, declaration.name],
          declaredIn: module.file,
          line: declaration.line,
          testOnly,
          cfg: declaration.cfg,
          reason,
        };
        unresolved.push(entry);
        module.missingChildren.set(declaration.name, entry);
      };
      const found = await moduleFile(placement, declaration);
      if ("reason" in found) {
        missing(found.reason);
        continue;
      }
      if (filesAbove.has(found.file)) {
        missing("it would include its own file");
        continue;
      }

      const childItems = await reader.itemsOf(found.file);
      if ("reason" in childItems) {
        missing(`${path.basename(found.file)}: ${childItems.reason}`);
        continue;
      }
      const child = addModule(
        module,
        declaration.name,
        found.file,
        false,
        testOnly || childItems.cfgTest,
      );
      await visit(
        child,
        childItems,
        found.placement,
        new Set([...filesAbove, found.file]),
      );
    }
  };

  const root = addModule(null, "", target.root, false, rootItems.cfgTest);
  await visit(
    root,
    rootItems,
    { dir: path.dirname(target.root), relative: null },
    new Set([target.root]),
  );
  return { target, root, modules, unresolved };
}

/**
 * `mod x { .. }` adds `x` to the folder its own `mod y;` declarations
 * look in, after the name of a non-`mod.rs` file it is written in. With
 * a `#[path]`, that folder is the path, from the file's own folder.
 */
function inlinePlacement(
  placement: Placement,
  declaration: ModDeclaration,
): Placement {
  if (declaration.path !== null) {
    return {
      dir: path.resolve(placement.dir, declaration.path),
      relative: null,
    };
  }
  return {
    dir: path.join(placement.dir, placement.relative ?? "", declaration.name),
    relative: null,
  };
}

/**
 * A `#[path]` is resolved from the folder of the file it is written in,
 * or of the inline module it is in. Without one, `x.rs` and `x/mod.rs`
 * are both tried, and having both is an error rustc reports too.
 */
async function moduleFile(
  placement: Placement,
  declaration: ModDeclaration,
): Promise<{ file: string; placement: Placement } | { reason: string }> {
  if (declaration.path !== null) {
    const file = path.resolve(placement.dir, declaration.path);
    if (!(await exists(file))) {
      return { reason: `its #[path] file ${declaration.path} does not exist` };
    }
    return { file, placement: { dir: path.dirname(file), relative: null } };
  }

  const { name } = declaration;
  const dir = path.join(placement.dir, placement.relative ?? "");
  const single = path.join(dir, `${name}.rs`);
  const nested = path.join(dir, name, "mod.rs");
  const [hasSingle, hasNested] = await Promise.all([
    exists(single),
    exists(nested),
  ]);
  if (hasSingle && hasNested) {
    return { reason: `both ${name}.rs and ${name}/mod.rs exist` };
  }

  if (hasSingle) {
    return { file: single, placement: { dir, relative: name } };
  }
  if (hasNested) {
    return {
      file: nested,
      placement: { dir: path.dirname(nested), relative: null },
    };
  }
  return { reason: `neither ${name}.rs nor ${name}/mod.rs exists` };
}

async function exists(file: string): Promise<boolean> {
  try {
    return (await fs.stat(file)).isFile();
  } catch {
    return false;
  }
}

export interface ProjectModules {
  readonly crates: readonly CrateModules[];
  /** Each file a crate's module tree reaches, with every module whose items are in it. */
  readonly modulesByFile: ReadonlyMap<string, readonly RustModule[]>;
  /** The project's files that no crate's module tree reaches. Pack health lists them. */
  readonly unreached: readonly RustSourceFile[];
}

/** Every target of every package, with each file parsed once. */
export async function readModules(
  project: RustProject,
  options: ReadModulesOptions = {},
): Promise<ProjectModules> {
  const reader = new ItemReader(options);
  const crates: CrateModules[] = [];
  for (const pkg of project.packages.values()) {
    for (const target of pkg.targets) {
      crates.push(await walkCrate(target, reader));
    }
  }

  const modulesByFile = new Map<string, RustModule[]>();
  for (const crate of crates) {
    for (const module of crate.modules) {
      const inFile = modulesByFile.get(module.file) ?? [];
      inFile.push(module);
      modulesByFile.set(module.file, inFile);
    }
  }
  const unreached = project.files.filter(
    (file) => !modulesByFile.has(file.path),
  );
  return { crates, modulesByFile, unreached };
}

/**
 * Every test file in the project, and why it is one. Past the reasons a
 * file's path gives, a file is test code when each module in it is
 * compiled only for tests or belongs to a test, bench or example crate.
 */
export function testCodeIn(
  project: RustProject,
  modules: ProjectModules,
): Map<string, TestCodeReason> {
  const reasons = new Map<string, TestCodeReason>();
  for (const file of project.files) {
    const reason = file.testCode ?? testCodeByModules(file, modules);
    if (reason !== null) {
      reasons.set(file.path, reason);
    }
  }
  return reasons;
}

function testCodeByModules(
  file: RustSourceFile,
  modules: ProjectModules,
): TestCodeReason | null {
  const inFile = modules.modulesByFile.get(file.path) ?? [];
  if (inFile.length === 0) {
    return null;
  }

  if (inFile.every((module) => module.testOnly)) {
    return "cfgTest";
  }
  const testOnly = inFile.every(
    (module) => module.testOnly || isTestTarget(module.crate),
  );
  return testOnly ? "testTarget" : null;
}

/** One name a `use` declaration brings into scope, with the path written to it. */
export interface UsePath {
  /** As written, with `crate`, `self` and `super` kept. `use a::{self}` gives `["a"]`. */
  readonly segments: readonly string[];
  /** `as x`, or `_` for `as _`. */
  readonly alias: string | null;
  /** `use a::*`, whose segments are the module's. */
  readonly glob: boolean;
  /** Written with a leading `::`. */
  readonly absolute: boolean;
  /** `pub`, `pub(crate)` and the like as written, which make the `use` a re-export. */
  readonly visibility: string | null;
  /** The names of the `mod x { .. }` blocks the declaration is inside, outermost first. */
  readonly inlineModules: readonly string[];
  /** The declaration or an item around it compiles only for tests, through `#[cfg(test)]` or a `#[test]` function. */
  readonly cfgTest: boolean;
  /** 1-based. */
  readonly line: number;
}

/** Each `use` declaration in a tree, with its braces opened out into one path per name. */
export function usePathsIn(root: RustNode): UsePath[] {
  const found: UsePath[] = [];
  for (const declaration of root.descendantsOfType("use_declaration")) {
    const argument = declaration.childForFieldName("argument");
    if (argument === null) {
      continue;
    }

    const shared = {
      visibility:
        declaration.namedChildren.find(
          (child) => child.type === "visibility_modifier",
        )?.text ?? null,
      inlineModules: inlineModulesAround(declaration),
      cfgTest: compiledOnlyForTests(declaration),
      line: declaration.startPosition.row + 1,
    };
    for (const leaf of useLeaves(argument, [], false)) {
      found.push({ ...leaf, ...shared });
    }
  }
  return found;
}

type UseLeaf = Pick<UsePath, "segments" | "alias" | "glob" | "absolute">;

type UseTreeReader = (
  node: RustNode,
  prefix: readonly string[],
  absolute: boolean,
) => UseLeaf[];

function useLeaves(
  node: RustNode,
  prefix: readonly string[],
  absolute: boolean,
): UseLeaf[] {
  return USE_TREE_READERS[node.type]?.(node, prefix, absolute) ?? [];
}

/** `{self}` in a list imports the module the list is in. */
const singleSegment: UseTreeReader = (node, prefix, absolute) => {
  const segments =
    node.type === "self" && prefix.length > 0
      ? prefix
      : [...prefix, identifierName(node.text)];
  return [{ segments, alias: null, glob: false, absolute }];
};

/** A leading `::` counts only at the start of the whole path. */
function startsAbsolute(
  prefix: readonly string[],
  absolute: boolean,
  written: { absolute: boolean },
): boolean {
  return absolute || (prefix.length === 0 && written.absolute);
}

const USE_TREE_READERS: Readonly<Record<string, UseTreeReader>> = {
  identifier: singleSegment,
  crate: singleSegment,
  self: singleSegment,
  super: singleSegment,
  scoped_identifier: (node, prefix, absolute) => {
    const written = pathSegments(node);
    return [
      {
        segments: [...prefix, ...written.segments],
        alias: null,
        glob: false,
        absolute: startsAbsolute(prefix, absolute, written),
      },
    ];
  },
  use_as_clause: (node, prefix, absolute) => {
    const target = node.childForFieldName("path");
    const alias = node.childForFieldName("alias");
    if (target === null) {
      return [];
    }
    return useLeaves(target, prefix, absolute).map((leaf) => ({
      ...leaf,
      alias: alias === null ? null : identifierName(alias.text),
    }));
  },
  use_wildcard: (node, prefix, absolute) => {
    const module = node.namedChildren[0];
    const written =
      module === undefined
        ? { segments: [], absolute: node.children[0]?.type === "::" }
        : pathSegments(module);
    return [
      {
        segments: [...prefix, ...written.segments],
        alias: null,
        glob: true,
        absolute: startsAbsolute(prefix, absolute, written),
      },
    ];
  },
  scoped_use_list: (node, prefix, absolute) => {
    const module = node.childForFieldName("path");
    const list = node.childForFieldName("list");
    if (list === null) {
      return [];
    }
    const written =
      module === null
        ? { segments: [], absolute: node.children[0]?.type === "::" }
        : pathSegments(module);
    return useLeaves(
      list,
      [...prefix, ...written.segments],
      startsAbsolute(prefix, absolute, written),
    );
  },
  use_list: (node, prefix, absolute) =>
    node.namedChildren
      .filter((child) => !COMMENTS.has(child.type))
      .flatMap((child) => useLeaves(child, prefix, absolute)),
};

/** A path such as `crate::a::b`, and whether it starts with `::`. */
function pathSegments(node: RustNode): {
  segments: string[];
  absolute: boolean;
} {
  if (node.type !== "scoped_identifier") {
    return { segments: [identifierName(node.text)], absolute: false };
  }

  const name = identifierName(node.childForFieldName("name")?.text ?? "");
  const above = node.childForFieldName("path");
  if (above === null) {
    return { segments: [name], absolute: node.children[0]?.type === "::" };
  }
  const inner = pathSegments(above);
  return { segments: [...inner.segments, name], absolute: inner.absolute };
}

/** `#[test]` and the test attributes of async runtimes, such as `#[tokio::test]`, compile a function only for tests. */
function isTestAttribute(item: RustNode): boolean {
  const name = attributeParts(item)?.name;
  return name === "test" || name?.endsWith("::test") === true;
}

/** The attribute items immediately before a node among its siblings, with comments allowed between them. */
function outerAttributes(node: RustNode): RustNode[] {
  const siblings = node.parent?.children ?? [];
  const found: RustNode[] = [];
  for (let index = siblings.indexOf(node) - 1; index >= 0; index--) {
    const sibling = siblings[index];
    if (sibling === undefined || COMMENTS.has(sibling.type)) {
      continue;
    }

    if (sibling.type !== "attribute_item") {
      break;
    }
    found.push(sibling);
  }
  return found;
}

function compiledOnlyForTests(node: RustNode): boolean {
  for (let at: RustNode | null = node; at !== null; at = at.parent) {
    const attributes = outerAttributes(at);
    if (attributes.some((item) => isCfgTest(item) || isTestAttribute(item))) {
      return true;
    }
  }
  return false;
}

function inlineModulesAround(node: RustNode): string[] {
  const names: string[] = [];
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type === "mod_item") {
      names.unshift(identifierName(at.childForFieldName("name")?.text ?? ""));
    }
  }
  return names;
}

/** The module a `use` is in: its file's module, then the inline modules around it. */
export function innerModule(
  fileModule: RustModule,
  inlineModules: readonly string[],
): RustModule | null {
  let module: RustModule | null = fileModule;
  for (const name of inlineModules) {
    module = module?.children.get(name) ?? null;
  }
  return module;
}

export type UseTarget =
  | {
      kind: "module";
      via: "crate" | "self" | "super" | "child";
      module: RustModule;
      rest: readonly string[];
    }
  | {
      kind: "local";
      via: "path" | "ownLibrary";
      package: CargoPackage;
      target: CrateTarget | null;
      rest: readonly string[];
    }
  | { kind: "external"; dependency: Dependency; rest: readonly string[] }
  | { kind: "standard"; crate: string; rest: readonly string[] }
  | {
      kind: "missingModule";
      declaration: UnresolvedMod;
      rest: readonly string[];
    }
  | { kind: "unlisted"; name: string; rest: readonly string[] };

const STANDARD_CRATES = new Set(["std", "core", "alloc", "proc_macro", "test"]);

/**
 * Where a `use` path written in `from` leads. A module target follows
 * the path down the crate's modules as far as they go, and `rest` is
 * what is left. Any other target's `rest` is the path after the crate.
 * `cfgTest` puts the crate's dev dependencies in reach.
 */
export function resolveUsePath(
  use: Pick<UsePath, "segments" | "absolute"> & { cfgTest?: boolean },
  from: RustModule,
  project: RustProject,
): UseTarget {
  const [first, ...after] = use.segments;
  if (first === undefined) {
    return { kind: "unlisted", name: "", rest: [] };
  }

  const pkg = from.crate.package;
  const is2015 = pkg.edition === "2015";
  const crateRoot = rootOf(from);
  if (first === "crate") {
    return intoModules("crate", crateRoot, after);
  }
  if (use.absolute && is2015) {
    return intoModules("crate", crateRoot, use.segments);
  }

  if (first === "self" || first === "super") {
    return relativeTarget(from, use.segments);
  }
  const scope = is2015 ? crateRoot : from;
  if (!use.absolute && scope.children.has(first)) {
    return intoModules("child", scope, use.segments);
  }
  const missing = use.absolute ? undefined : scope.missingChildren.get(first);
  if (missing !== undefined) {
    return { kind: "missingModule", declaration: missing, rest: after };
  }

  const testBuild =
    use.cfgTest === true || from.testOnly || isTestTarget(from.crate);
  const dependency = dependencyInReach(from, first, testBuild, project);
  if (dependency !== undefined) {
    return dependencyTarget(dependency, project, after);
  }
  if (STANDARD_CRATES.has(first)) {
    return { kind: "standard", crate: first, rest: after };
  }

  const library = pkg.targets.find((target) => target.kind === "lib");
  if (from.crate.kind !== "lib" && library?.crateName === first) {
    return {
      kind: "local",
      via: "ownLibrary",
      package: pkg,
      target: library,
      rest: after,
    };
  }
  return { kind: "unlisted", name: first, rest: after };
}

function rootOf(module: RustModule): RustModule {
  let root = module;
  while (root.parent !== null) {
    root = root.parent;
  }
  return root;
}

/** `self::` and any number of `super::`, then down through child modules. */
function relativeTarget(
  from: RustModule,
  segments: readonly string[],
): UseTarget {
  let module = from;
  let index = 0;
  while (segments[index] === "self" || segments[index] === "super") {
    if (segments[index] === "super" && module.parent === null) {
      return {
        kind: "unlisted",
        name: "super",
        rest: segments.slice(index + 1),
      };
    }

    if (segments[index] === "super" && module.parent !== null) {
      module = module.parent;
    }
    index++;
  }
  const via = segments.slice(0, index).includes("super") ? "super" : "self";
  return intoModules(via, module, segments.slice(index));
}

/** Down from `start` while the segments of `rest` are child modules, stopping at a child whose file is missing. */
function intoModules(
  via: "crate" | "self" | "super" | "child",
  start: RustModule,
  rest: readonly string[],
): UseTarget {
  let module = start;
  let index = 0;
  let next = module.children.get(rest[index] ?? "");
  while (next !== undefined) {
    module = next;
    index++;
    next = module.children.get(rest[index] ?? "");
  }

  const missing = module.missingChildren.get(rest[index] ?? "");
  if (missing !== undefined) {
    return {
      kind: "missingModule",
      declaration: missing,
      rest: rest.slice(index + 1),
    };
  }
  return { kind: "module", via, module, rest: rest.slice(index) };
}

/**
 * A crate's normal dependencies are in reach everywhere in it. Its dev
 * dependencies are in reach in a test, bench or example crate, and in
 * code compiled only for tests. Build dependencies are for the build
 * script alone.
 */
function dependencyInReach(
  from: RustModule,
  name: string,
  testBuild: boolean,
  project: RustProject,
): Dependency | undefined {
  const candidates = from.crate.package.dependencies.filter(
    (dependency) =>
      nameInCode(dependency, project) === name &&
      (dependency.kind === "normal" ||
        (dependency.kind === "dev" && testBuild)),
  );
  return (
    candidates.find((dependency) => dependency.kind === "normal") ??
    candidates[0]
  );
}

/**
 * A dependency's name in code is its table key when Cargo.toml renames
 * the package, and otherwise the name of the package's library. Only a
 * package in the project shows its library's name, so a published crate
 * whose library is named differently, such as `astral-tokio-tar`'s
 * `tokio_tar`, is not matched.
 */
function nameInCode(dependency: Dependency, project: RustProject): string {
  if (dependency.name !== crateNameOf(dependency.package)) {
    return dependency.name;
  }
  const local =
    dependency.path === null
      ? undefined
      : project.packages.get(dependency.path);
  const library = local?.targets.find((target) => target.kind === "lib");
  return library?.crateName ?? dependency.name;
}

/** A path dependency on a package of the project is local. One that points outside it is as unread as a published crate. */
function dependencyTarget(
  dependency: Dependency,
  project: RustProject,
  rest: readonly string[],
): UseTarget {
  const local =
    dependency.path === null
      ? undefined
      : project.packages.get(dependency.path);
  if (local === undefined) {
    return { kind: "external", dependency, rest };
  }
  return {
    kind: "local",
    via: "path",
    package: local,
    target: local.targets.find((target) => target.kind === "lib") ?? null,
    rest,
  };
}
