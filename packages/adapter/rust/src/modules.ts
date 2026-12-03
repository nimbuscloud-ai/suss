/**
 * The module tree of each crate, and where the first segment of a `use`
 * path leads.
 *
 * A crate's modules start at its root file and follow each `mod`
 * declaration: `mod x;` to `x.rs`, `x/mod.rs` or the file a `#[path]`
 * attribute gives, and `mod x { .. }` in place. A module under a `cfg`
 * that is true only when compiling tests is marked, and so is every module
 * below it. A name declared more than once, under different `cfg`s, leads
 * to each of its modules. A `mod` inside a macro call is not followed.
 *
 * A `use` path's first segment resolves to a module of the crate, a crate
 * in the repository, an outside crate with its version, or the standard
 * library. DESIGN.md has the rules.
 */

import fs from "node:fs/promises";
import path from "node:path";

import {
  attributesOf,
  buildsUnder,
  COMMENTS,
  cfgPredicates,
  cfgTexts,
  EVERY_BUILD,
  inNoBuild,
  isTestAttribute,
  modPlaces,
  outerAttributeItems,
} from "./attributes.js";
import { parseRust } from "./parser.js";
import { crateNameOf, isTestTarget } from "./project.js";

import type { Builds, CfgPredicate, ModPlace } from "./attributes.js";
import type { RustNode, RustTree } from "./parser.js";
import type {
  CargoPackage,
  CrateTarget,
  Dependency,
  RustProject,
  RustSourceFile,
  TestCodeReason,
} from "./project.js";

/** The `mod` and `extern crate` declarations at the top level of a file or of a `mod x { .. }` body. */
export interface ModuleItems {
  /** What its inner `#![cfg(..)]` attributes require. */
  readonly predicates: readonly CfgPredicate[];
  readonly mods: readonly ModDeclaration[];
  readonly externCrates: readonly ExternCrateDeclaration[];
}

/** `extern crate time as clock;` declares `clock`, which is the crate `time`. */
export interface ExternCrateDeclaration {
  readonly name: string;
  /** The name of a crate, or `self` for the crate it is written in. */
  readonly crate: string;
  readonly predicates: readonly CfgPredicate[];
}

export interface ModDeclaration {
  /** Without the `r#` of a raw identifier. */
  readonly name: string;
  /** The items written in place, or null for `mod x;`, whose items are in another file. */
  readonly body: ModuleItems | null;
  /** Each place its items can be, or for `mod x { .. }`, each folder its own modules' files can be in. */
  readonly places: readonly ModPlace[];
  /** What its `cfg`s require, both the outer ones and those inside its body. */
  readonly predicates: readonly CfgPredicate[];
  /** What each `#[cfg(..)]` says, such as `feature = "private"`, so a missing file can be explained. */
  readonly cfg: readonly string[];
  /** 1-based. */
  readonly line: number;
  /** Where it starts in the source, which tells two `mod x { .. }` blocks apart. */
  readonly start: number;
}

/** Outer attributes come before the item they are on, with comments allowed between them. */
export function moduleItemsIn(container: RustNode): ModuleItems {
  const mods: ModDeclaration[] = [];
  const externCrates: ExternCrateDeclaration[] = [];
  let outer: RustNode[] = [];
  for (const child of container.namedChildren) {
    if (COMMENTS.has(child.type)) {
      continue;
    }

    if (child.type === "attribute_item") {
      outer.push(child);
      continue;
    }

    if (child.type === "mod_item") {
      mods.push(modDeclaration(child, outer));
    }

    if (child.type === "extern_crate_declaration") {
      externCrates.push(...externCrateDeclarations(child, outer));
    }
    outer = [];
  }
  const inner = attributesOf(innerAttributeItems(container));
  return { predicates: cfgPredicates(inner), mods, externCrates };
}

/** `extern crate x as _;` links the crate and doesn't declare a name. */
function externCrateDeclarations(
  item: RustNode,
  outer: readonly RustNode[],
): ExternCrateDeclaration[] {
  const crate = identifierName(item.childForFieldName("name")?.text ?? "");
  const alias = item.childForFieldName("alias");
  const name = alias === null ? crate : identifierName(alias.text);
  const declaresName = name !== "_" && name !== "self" && name !== "";
  const predicates = cfgPredicates(attributesOf(outer));
  return declaresName ? [{ name, crate, predicates }] : [];
}

function innerAttributeItems(container: RustNode): RustNode[] {
  return container.namedChildren.filter(
    (child) => child.type === "inner_attribute_item",
  );
}

function modDeclaration(
  item: RustNode,
  outer: readonly RustNode[],
): ModDeclaration {
  const body = item.childForFieldName("body");
  const inner = body === null ? [] : innerAttributeItems(body);
  const attributes = attributesOf([...outer, ...inner]);
  return {
    name: identifierName(item.childForFieldName("name")?.text ?? ""),
    body: body === null ? null : moduleItemsIn(body),
    places: modPlaces(attributes),
    predicates: cfgPredicates(attributes),
    cfg: cfgTexts(attributes),
    line: item.startPosition.row + 1,
    start: item.startIndex,
  };
}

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
  /** Where an inline module starts in its file, which tells two with one name apart. */
  readonly start: number | null;
  /** Compiled only for tests, because of a `cfg` on this module or one above it. */
  readonly testOnly: boolean;
  /** Left out when compiling for tests, as under `#[cfg(not(test))]`. */
  readonly normalOnly: boolean;
  readonly crate: CrateTarget;
  readonly parent: RustModule | null;
  /** Every module declared under each name. A name can have several, under different `cfg`s. */
  readonly children: ReadonlyMap<string, readonly RustModule[]>;
  /** Child modules declared with `mod x;` whose file could not be found or read. */
  readonly missingChildren: ReadonlyMap<string, readonly UnresolvedMod[]>;
  /** The crates that `extern crate` declares under each name. */
  readonly externCrates: ReadonlyMap<string, readonly ExternCrate[]>;
}

export interface ExternCrate {
  /** The name of a crate, or `self` for the crate it is written in. */
  readonly crate: string;
  readonly testOnly: boolean;
  readonly normalOnly: boolean;
}

/** A `mod` declaration whose file could not be found or read, or a crate root that could not be read. */
export interface UnresolvedMod {
  /** The module path it would have had, empty for a crate root. */
  readonly path: readonly string[];
  readonly declaredIn: string;
  /** 1-based, or 0 for a crate root. */
  readonly line: number;
  readonly testOnly: boolean;
  readonly normalOnly: boolean;
  /** The declaration's `cfg` and `cfg_attr` predicates, which often explain the missing file, as in `feature = "private"`. */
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
  return new CrateWalk(target, new ItemReader(options)).read();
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
  /** True in the builds where this is the folder, for an inline module with a `path` under a `cfg_attr`. */
  readonly predicates: readonly CfgPredicate[];
}

/** A module whose children are still being added. */
type OpenModule = RustModule & {
  readonly parent: OpenModule | null;
  readonly children: Map<string, OpenModule[]>;
  readonly missingChildren: Map<string, UnresolvedMod[]>;
};

/** A child module that a declaration leads to, before the modules below it are read. */
interface FoundMod {
  readonly name: string;
  readonly file: string;
  /** Null when the items are in a file of their own. */
  readonly start: number | null;
  readonly items: ModuleItems;
  readonly placements: readonly Placement[];
  readonly builds: Builds;
}

/** What one place a `mod x;` could be at led to. */
interface Attempt {
  readonly place: ModPlace;
  readonly builds: Builds;
  readonly result: FileRead | FileMissing;
}

interface FileRead {
  readonly file: string;
  readonly items: ModuleItems;
  readonly placement: Placement;
}

interface FileMissing {
  readonly reason: string;
  /** Whether there is no file at all, rather than one that cannot be used. */
  readonly absent: boolean;
}

function buildsOf(module: RustModule): Builds {
  return { normal: !module.testOnly, test: !module.normalOnly };
}

/** The walk down one crate's module tree, from its root file. */
class CrateWalk {
  private readonly modules: RustModule[] = [];
  private readonly unresolved: UnresolvedMod[] = [];

  constructor(
    private readonly target: CrateTarget,
    private readonly reader: ItemReader,
  ) {}

  async read(): Promise<CrateModules> {
    const { target, modules, unresolved } = this;
    const items = await this.reader.itemsOf(target.root);
    if ("reason" in items) {
      unresolved.push({
        path: [],
        declaredIn: target.root,
        line: 0,
        testOnly: false,
        normalOnly: false,
        cfg: [],
        reason: `${path.basename(target.root)}: ${items.reason}`,
      });
      return { target, root: null, modules, unresolved };
    }

    const dir = path.dirname(target.root);
    const found: FoundMod = {
      name: "",
      file: target.root,
      start: null,
      items,
      placements: [{ dir, relative: null, predicates: [] }],
      builds: buildsUnder(items.predicates, EVERY_BUILD),
    };
    const root = this.add(null, found);
    await this.visit(root, found, new Set([target.root]));
    return { target, root, modules, unresolved };
  }

  private add(parent: OpenModule | null, found: FoundMod): OpenModule {
    const module: OpenModule = {
      path: parent === null ? [] : [...parent.path, found.name],
      file: found.file,
      inline: found.start !== null,
      start: found.start,
      testOnly: !found.builds.normal,
      normalOnly: !found.builds.test,
      crate: this.target,
      parent,
      children: new Map(),
      missingChildren: new Map(),
      externCrates: externCratesIn(found),
    };
    this.modules.push(module);
    addTo(parent?.children, found.name, module);
    return module;
  }

  /** Every declaration's files come first, so that two declarations of one file make one module. */
  private async visit(
    module: OpenModule,
    { items, placements }: FoundMod,
    filesAbove: ReadonlySet<string>,
  ): Promise<void> {
    const children: FoundMod[] = [];
    for (const declaration of items.mods) {
      const builds = buildsUnder(declaration.predicates, buildsOf(module));
      if (inNoBuild(builds)) {
        continue;
      }

      if (declaration.body !== null) {
        children.push({
          name: declaration.name,
          file: module.file,
          start: declaration.start,
          items: declaration.body,
          placements: inlinePlacements(placements, declaration),
          builds,
        });
        continue;
      }

      const attempts = await this.attempts(
        declaration,
        placements,
        builds,
        filesAbove,
      );
      this.reportMissing(module, declaration, attempts);
      const { name } = declaration;
      for (const found of attempts.flatMap((one) => foundIn(name, one))) {
        mergeInto(children, found);
      }
    }

    for (const found of children) {
      const child = this.add(module, found);
      await this.visit(child, found, new Set([...filesAbove, found.file]));
    }
  }

  /** Each place a `mod x;` can be at, in each folder it can look in, less the ones that aren't in either build. */
  private async attempts(
    declaration: ModDeclaration,
    placements: readonly Placement[],
    within: Builds,
    filesAbove: ReadonlySet<string>,
  ): Promise<Attempt[]> {
    const attempts: Attempt[] = [];
    for (const place of declaration.places) {
      for (const placement of placements) {
        const predicates = [...placement.predicates, ...place.predicates];
        const builds = buildsUnder(predicates, within);
        if (inNoBuild(builds)) {
          continue;
        }

        const located = await moduleFile(placement, declaration.name, place);
        const result = await this.readLocated(located, filesAbove);
        attempts.push({ place, builds, result });
      }
    }
    return attempts;
  }

  private async readLocated(
    located: Located | FileMissing,
    filesAbove: ReadonlySet<string>,
  ): Promise<FileRead | FileMissing> {
    if ("reason" in located) {
      return located;
    }

    if (filesAbove.has(located.file)) {
      return { reason: "it would include its own file", absent: false };
    }
    const items = await this.reader.itemsOf(located.file);
    return "reason" in items
      ? {
          reason: `${path.basename(located.file)}: ${items.reason}`,
          absent: false,
        }
      : { ...located, items };
  }

  private reportMissing(
    module: OpenModule,
    declaration: ModDeclaration,
    attempts: readonly Attempt[],
  ): void {
    for (const [index, attempt] of attempts.entries()) {
      const { place, builds, result } = attempt;
      const earlier = attempts.slice(0, index);
      if (
        "file" in result ||
        isExpected(attempt, result, attempts) ||
        earlier.some((other) => saysTheSame(other, attempt))
      ) {
        continue;
      }

      const entry: UnresolvedMod = {
        path: [...module.path, declaration.name],
        declaredIn: module.file,
        line: declaration.line,
        testOnly: !builds.normal,
        normalOnly: !builds.test,
        cfg: [...declaration.cfg, ...place.cfg],
        reason: result.reason,
      };
      this.unresolved.push(entry);
      addTo(module.missingChildren, declaration.name, entry);
    }
  }
}

/** One crate declared twice under a name, in different builds, is declared once in both. */
function externCratesIn({
  items,
  builds,
}: FoundMod): Map<string, ExternCrate[]> {
  const found = new Map<string, ExternCrate[]>();
  for (const { name, crate, predicates } of items.externCrates) {
    const { normal, test } = buildsUnder(predicates, builds);
    if (!normal && !test) {
      continue;
    }

    const others = found.get(name) ?? [];
    const same = others.find((other) => other.crate === crate);
    const merged = {
      crate,
      testOnly: !normal && same?.testOnly !== false,
      normalOnly: !test && same?.normalOnly !== false,
    };
    found.set(name, [...others.filter((other) => other !== same), merged]);
  }
  return found;
}

function addTo<T>(
  map: Map<string, T[]> | undefined,
  name: string,
  entry: T,
): void {
  map?.set(name, [...(map.get(name) ?? []), entry]);
}

/**
 * A file absent from one place is expected when the declaration was read
 * from another in the same builds: the place its name gives is rarely there
 * beside a `cfg_attr` path, and a path is in one of the folders it could be.
 */
function isExpected(
  { place, builds }: Attempt,
  missing: FileMissing,
  attempts: readonly Attempt[],
): boolean {
  return (
    missing.absent &&
    attempts.some(
      (other) =>
        "file" in other.result &&
        (place.path === null || other.place === place) &&
        (other.builds.normal || !builds.normal) &&
        (other.builds.test || !builds.test),
    )
  );
}

/** An inline module can look for one file in two folders, and it can be missing from both. */
function saysTheSame(left: Attempt, right: Attempt): boolean {
  return (
    "reason" in left.result &&
    "reason" in right.result &&
    left.place === right.place &&
    left.result.reason === right.result.reason &&
    left.builds.normal === right.builds.normal &&
    left.builds.test === right.builds.test
  );
}

/** The module a place led to, unless a `cfg` inside the file leaves it out of every build the declaration is in. */
function foundIn(
  name: string,
  { builds: within, result }: Attempt,
): FoundMod[] {
  if (!("file" in result)) {
    return [];
  }

  const { file, items, placement } = result;
  const builds = buildsUnder(items.predicates, within);
  return inNoBuild(builds)
    ? []
    : [{ name, file, start: null, items, placements: [placement], builds }];
}

/**
 * `#[cfg(test)] pub mod x;` beside `#[cfg(not(test))] mod x;` is one module
 * from one file. Two declarations of one file look for its modules in
 * different folders when only one has a `#[path]`, and stay two modules.
 */
function mergeInto(children: FoundMod[], found: FoundMod): void {
  const [place] = found.placements;
  const index = children.findIndex(
    (other) =>
      other.start === null &&
      other.name === found.name &&
      other.file === found.file &&
      other.placements[0]?.dir === place?.dir &&
      other.placements[0]?.relative === place?.relative,
  );
  const same = children[index];
  if (same === undefined) {
    children.push(found);
    return;
  }

  const builds = {
    normal: same.builds.normal || found.builds.normal,
    test: same.builds.test || found.builds.test,
  };
  children[index] = { ...same, builds };
}

/**
 * `mod x { .. }` adds `x` to the folder its own `mod y;` declarations
 * look in, after the name of a non-`mod.rs` file it is written in. With
 * a `#[path]`, that folder is the path, from the file's own folder.
 */
function inlinePlacements(
  placements: readonly Placement[],
  declaration: ModDeclaration,
): Placement[] {
  return placements.flatMap(({ dir, relative, predicates }) =>
    declaration.places.map((place) => ({
      dir:
        place.path === null
          ? path.join(dir, relative ?? "", declaration.name)
          : path.resolve(dir, place.path),
      relative: null,
      predicates: [...predicates, ...place.predicates],
    })),
  );
}

interface Located {
  readonly file: string;
  readonly placement: Placement;
}

/**
 * A `#[path]` is resolved from the folder of the file it is written in,
 * or of the inline module it is in. Without one, `x.rs` and `x/mod.rs`
 * are both tried, and having both is an error rustc reports too.
 */
async function moduleFile(
  placement: Placement,
  name: string,
  place: ModPlace,
): Promise<Located | FileMissing> {
  const beside = (file: string): Located => ({
    file,
    placement: { dir: path.dirname(file), relative: null, predicates: [] },
  });

  if (place.path !== null) {
    const file = path.resolve(placement.dir, place.path);
    return (await exists(file))
      ? beside(file)
      : {
          reason: `its #[path] file ${place.path} does not exist`,
          absent: true,
        };
  }

  const dir = path.join(placement.dir, placement.relative ?? "");
  const single = path.join(dir, `${name}.rs`);
  const nested = path.join(dir, name, "mod.rs");
  const [hasSingle, hasNested] = await Promise.all([
    exists(single),
    exists(nested),
  ]);
  if (hasSingle && hasNested) {
    return {
      reason: `both ${name}.rs and ${name}/mod.rs exist`,
      absent: false,
    };
  }

  if (hasSingle) {
    const below = { dir, relative: name, predicates: [] };
    return { file: single, placement: below };
  }

  if (hasNested) {
    return beside(nested);
  }
  return {
    reason: `neither ${name}.rs nor ${name}/mod.rs exists`,
    absent: true,
  };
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
  /** The project's files outside every crate's module tree. Pack health lists them. */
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
      crates.push(await new CrateWalk(target, reader).read());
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

/** A `mod x { .. }` block, with where it starts, since a file can have several called `x`. */
export interface InlineModule {
  readonly name: string;
  readonly start: number;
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
  /** The `mod x { .. }` blocks the declaration is inside, outermost first. */
  readonly inlineModules: readonly InlineModule[];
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

function compiledOnlyForTests(node: RustNode): boolean {
  const predicates: CfgPredicate[] = [];
  for (let at: RustNode | null = node; at !== null; at = at.parent) {
    const attributes = attributesOf(outerAttributeItems(at));
    if (attributes.some(isTestAttribute)) {
      return true;
    }
    predicates.push(...cfgPredicates(attributes));
  }
  return !buildsUnder(predicates, EVERY_BUILD).normal;
}

function inlineModulesAround(node: RustNode): InlineModule[] {
  const around: InlineModule[] = [];
  for (let at = node.parent; at !== null; at = at.parent) {
    if (at.type === "mod_item") {
      const name = identifierName(at.childForFieldName("name")?.text ?? "");
      around.unshift({ name, start: at.startIndex });
    }
  }
  return around;
}

/** The module a `use` is in: its file's module, then the inline modules around it. */
export function innerModule(
  fileModule: RustModule,
  inlineModules: readonly InlineModule[],
): RustModule | null {
  let module: RustModule | null = fileModule;
  for (const { name, start } of inlineModules) {
    const declared: readonly RustModule[] = module?.children.get(name) ?? [];
    module = declared.find((child) => child.start === start) ?? null;
  }
  return module;
}

/**
 * Where a `use` path leads. It is `several` when the one it meets depends
 * on the platform, the features, or whether tests are being compiled.
 */
export type UseTarget =
  | OneUseTarget
  | { kind: "several"; targets: readonly OneUseTarget[] };

export type OneUseTarget =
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
  const resolver = new UseResolver(from, project, use.cfgTest === true);
  const all = resolver.targets(use.segments, use.absolute);
  const targets = all.filter(
    (target, index) =>
      all.findIndex((other) => isSameTarget(other, target)) === index,
  );
  const [only] = targets;
  return targets.length === 1 && only !== undefined
    ? only
    : { kind: "several", targets };
}

/** Two modules of one name can declare the same `extern crate`, and a path through either leads to it. */
function isSameTarget(left: OneUseTarget, right: OneUseTarget): boolean {
  const { rest, ...target } = left;
  const other = new Map(Object.entries(right));
  return (
    rest.join("::") === right.rest.join("::") &&
    Object.entries(target).every(([key, value]) => other.get(key) === value)
  );
}

type Via = Extract<OneUseTarget, { kind: "module" }>["via"];

/** Everything declared under one name in a module. */
interface Declared {
  readonly modules: readonly RustModule[];
  readonly missing: readonly UnresolvedMod[];
  readonly crates: readonly ExternCrate[];
}

function declaredIn(module: RustModule, name: string): Declared {
  return {
    modules: module.children.get(name) ?? [],
    missing: module.missingChildren.get(name) ?? [],
    crates: module.externCrates.get(name) ?? [],
  };
}

type OneDeclared = Declared[keyof Declared][number];

function allOf({ modules, missing, crates }: Declared): OneDeclared[] {
  return [...modules, ...missing, ...crates];
}

/** Resolves the `use` paths of one module, in normal code or in code compiled only for tests. */
class UseResolver {
  private readonly root: RustModule;
  private readonly testOnly: boolean;

  constructor(
    private readonly from: RustModule,
    private readonly project: RustProject,
    cfgTest: boolean,
  ) {
    this.root = rootOf(from);
    this.testOnly = cfgTest || from.testOnly;
  }

  targets(segments: readonly string[], absolute: boolean): OneUseTarget[] {
    const [first, ...after] = segments;
    if (first === undefined) {
      return [{ kind: "unlisted", name: "", rest: [] }];
    }

    const is2015 = this.from.crate.package.edition === "2015";
    if (first === "crate") {
      return this.follow("crate", this.root, after);
    }

    if (first === "self" || first === "super") {
      return this.relative(segments);
    }

    const via = is2015 && absolute ? "crate" : "child";
    const scope = is2015 ? this.root : this.from;
    const inScope = absolute && !is2015 ? [] : allOf(declaredIn(scope, first));
    if (inScope.some((declared) => this.canMeet(declared))) {
      return this.follow(via, scope, segments);
    }

    const crates = this.inExternPrelude(first, after);
    if (crates.length > 0) {
      return crates;
    }

    if (inScope.length > 0) {
      return this.follow(via, scope, segments);
    }
    // A 2015 edition path starts at the crate root, so the name is an item there.
    return is2015
      ? this.follow("crate", this.root, segments)
      : [{ kind: "unlisted", name: first, rest: after }];
  }

  /** Every module of the crate can use the crate root's `extern crate` items, and they come before its dependencies. */
  private inExternPrelude(
    name: string,
    rest: readonly string[],
  ): OneUseTarget[] {
    const declared = (this.root.externCrates.get(name) ?? []).filter((one) =>
      this.canMeet(one),
    );
    return declared.length > 0
      ? declared.flatMap((one) => this.externCrate(one, rest))
      : this.crateNamed(name, rest);
  }

  private externCrate(
    { crate }: ExternCrate,
    rest: readonly string[],
  ): OneUseTarget[] {
    if (crate === "self") {
      return this.follow("crate", this.root, rest);
    }

    const crates = this.crateNamed(crate, rest);
    return crates.length > 0
      ? crates
      : [{ kind: "unlisted", name: crate, rest }];
  }

  /**
   * A module compiled only for tests is never there in a normal build, and
   * one under `cfg(not(test))` is never there for code compiled only for
   * tests. In a test, bench or example crate, the harness decides.
   */
  private canMeet(declared: OneDeclared): boolean {
    if (this.testOnly) {
      return !declared.normalOnly;
    }
    return !declared.testOnly || isTestTarget(this.from.crate);
  }

  /** `self::` and any number of `super::`, then down through child modules. */
  private relative(segments: readonly string[]): OneUseTarget[] {
    const above = segments.findIndex(
      (segment) => segment !== "self" && segment !== "super",
    );
    const keywords = above === -1 ? segments : segments.slice(0, above);
    const rest = segments.slice(keywords.length);
    let module = this.from;
    for (const [index, keyword] of keywords.entries()) {
      if (keyword === "self") {
        continue;
      }

      if (module.parent === null) {
        const after = segments.slice(index + 1);
        return [{ kind: "unlisted", name: "super", rest: after }];
      }
      module = module.parent;
    }
    const via = keywords.includes("super") ? "super" : "self";
    return this.follow(via, module, rest);
  }

  /** Down from `module` while the segments are declared in it, through every declaration of each name. */
  private follow(
    via: Via,
    module: RustModule,
    segments: readonly string[],
  ): OneUseTarget[] {
    const [name, ...rest] = segments;
    const declared = declaredIn(module, name ?? "");
    const all = allOf(declared);
    if (all.length === 0) {
      return [{ kind: "module", via, module, rest: segments }];
    }

    const met = all.filter((one) => this.canMeet(one));
    const led = new Set(met.length > 0 ? met : all);
    const { modules, missing, crates } = declared;
    return [
      ...modules
        .filter((one) => led.has(one))
        .flatMap((child) => this.follow(via, child, rest)),
      ...missing
        .filter((one) => led.has(one))
        .map(
          (declaration): OneUseTarget => ({
            kind: "missingModule",
            declaration,
            rest,
          }),
        ),
      ...crates
        .filter((one) => led.has(one))
        .flatMap((one) => this.externCrate(one, rest)),
    ];
  }

  /** A dependency in reach, then the standard library, then the package's own library from its other crates. */
  private crateNamed(name: string, rest: readonly string[]): OneUseTarget[] {
    const dependencies = this.dependenciesInReach(name);
    if (dependencies.length > 0) {
      return dependencies.map((dependency) =>
        dependencyTarget(dependency, this.project, rest),
      );
    }

    if (STANDARD_CRATES.has(name)) {
      return [{ kind: "standard", crate: name, rest }];
    }

    const { kind, package: pkg } = this.from.crate;
    const library = pkg.targets.find((target) => target.kind === "lib");
    if (kind === "lib" || library?.crateName !== name) {
      return [];
    }
    return [
      {
        kind: "local",
        via: "ownLibrary",
        package: pkg,
        target: library,
        rest,
      },
    ];
  }

  /**
   * A crate's normal dependencies are in reach everywhere in it. Its dev
   * dependencies are in reach in a test, bench or example crate, and in
   * code compiled only for tests. Build dependencies are for the build
   * script alone.
   */
  private dependenciesInReach(name: string): Dependency[] {
    const { crate } = this.from;
    const testBuild = this.testOnly || isTestTarget(crate);
    const named = crate.package.dependencies.filter(
      (dependency) => nameInCode(dependency, this.project) === name,
    );
    const candidates = [
      ...named.filter(({ kind }) => kind === "normal"),
      ...named.filter(({ kind }) => kind === "dev" && testBuild),
    ];
    return candidates.filter(
      (dependency, index) =>
        candidates.findIndex((other) => isSameCrate(other, dependency)) ===
        index,
    );
  }
}

/** One key can be different packages on different platforms, or a different package or version for tests. */
function isSameCrate(left: Dependency, right: Dependency): boolean {
  const sameVersion =
    left.locked !== null || right.locked !== null
      ? left.locked === right.locked
      : left.requirement === right.requirement || left.kind !== right.kind;
  return (
    left.package === right.package &&
    left.path === right.path &&
    left.git === right.git &&
    sameVersion
  );
}

function rootOf(module: RustModule): RustModule {
  let root = module;
  while (root.parent !== null) {
    root = root.parent;
  }
  return root;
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
): OneUseTarget {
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
