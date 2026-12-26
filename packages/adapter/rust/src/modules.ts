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
 * A `use` path's first segment resolves to a module, a name the module
 * declares or imports, or a crate. DESIGN.md has the rules.
 */

import fs from "node:fs/promises";
import path from "node:path";

import {
  attributesOf,
  buildsUnder,
  cfgPredicates,
  cfgTexts,
  couldAllBeTrue,
  EVERY_BUILD,
  inNoBuild,
  isTestAttribute,
  modPlaces,
  outerAttributeItems,
} from "./attributes.js";
import { COMMENTS, parseRust } from "./parser.js";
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

/** The declarations at the top level of a file or of a `mod x { .. }` body. */
export interface ModuleItems {
  /** What its inner `#![cfg(..)]` attributes require. */
  readonly predicates: readonly CfgPredicate[];
  readonly mods: readonly ModDeclaration[];
  readonly externCrates: readonly ExternCrateDeclaration[];
  /** Every other item that declares a name, in source order. */
  readonly items: readonly ItemName[];
  /** The names its `use` declarations bring in, one per name. */
  readonly uses: readonly UsePath[];
  readonly macros: readonly MacroDefinition[];
}

/** A `macro_rules!` written among a module's items. A macro's name is read only with `!`, so it is kept apart from the items. */
export interface MacroDefinition {
  readonly name: string;
  readonly node: RustNode;
}

export type ItemKind =
  | "function"
  | "struct"
  | "union"
  | "enum"
  | "trait"
  | "type"
  | "const"
  | "static";

/** An item that declares a name, such as `struct User` or `fn handle`. */
export interface ItemName {
  readonly name: string;
  readonly kind: ItemKind;
  readonly node: RustNode;
  readonly predicates: readonly CfgPredicate[];
  /** A `#[test]` function, or one with a runtime's test attribute such as `#[tokio::test]`. */
  readonly testFunction: boolean;
}

const ITEM_KINDS: Readonly<Record<string, ItemKind>> = {
  function_item: "function",
  struct_item: "struct",
  union_item: "union",
  enum_item: "enum",
  trait_item: "trait",
  type_item: "type",
  const_item: "const",
  static_item: "static",
};

const TYPE_KINDS: ReadonlySet<ItemKind> = new Set([
  "struct",
  "union",
  "enum",
  "trait",
  "type",
]);

/** The item a statement or declaration is, when it declares a name. A `_` const declares none, and a macro's name is read only with `!`. */
export function itemNamesIn(
  item: RustNode,
  outer: readonly RustNode[],
): ItemName[] {
  const kind = ITEM_KINDS[item.type];
  const name = identifierName(item.childForFieldName("name")?.text ?? "");
  if (kind === undefined || name === "" || name === "_") {
    return [];
  }
  const attributes = attributesOf(outer);
  return [
    {
      name,
      kind,
      node: item,
      predicates: cfgPredicates(attributes),
      testFunction: attributes.some(isTestAttribute),
    },
  ];
}

/** `extern crate time as clock;` declares `clock`, which is the crate `time`. */
export interface ExternCrateDeclaration {
  readonly name: string;
  /** The name of a crate, or `self` for the crate it is written in. */
  readonly crate: string;
  readonly takesMacros: boolean;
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
  const items: ItemName[] = [];
  const uses: UsePath[] = [];
  const macros: MacroDefinition[] = [];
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

    if (child.type === "use_declaration") {
      uses.push(...usePathsOf(child));
    }

    if (child.type === "macro_definition") {
      const name = identifierName(child.childForFieldName("name")?.text ?? "");
      macros.push({ name, node: child });
    }
    items.push(...itemNamesIn(child, outer));
    outer = [];
  }
  const inner = attributesOf(innerAttributeItems(container));
  return {
    predicates: cfgPredicates(inner),
    mods,
    externCrates,
    items,
    uses,
    macros,
  };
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
  const attributes = attributesOf(outer);
  const predicates = cfgPredicates(attributes);
  const takesMacros = attributes.some(
    ({ name: attribute }) => attribute === "macro_use",
  );
  return declaresName ? [{ name, crate, takesMacros, predicates }] : [];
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

/**
 * `r#type` is the identifier `type`: the name of a module's file, an
 * item, a field or a member is the same with or without the `r#`.
 */
export function identifierName(text: string): string {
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
  /** What the `cfg`s on this module and every module above it require. */
  readonly predicates: readonly CfgPredicate[];
  readonly crate: CrateTarget;
  readonly parent: RustModule | null;
  /** Every module declared under each name. A name can have several, under different `cfg`s. */
  readonly children: ReadonlyMap<string, readonly RustModule[]>;
  /** Child modules declared with `mod x;` whose file could not be found or read. */
  readonly missingChildren: ReadonlyMap<string, readonly UnresolvedMod[]>;
  /** The crates that `extern crate` declares under each name. */
  readonly externCrates: ReadonlyMap<string, readonly ExternCrate[]>;
  /** The other items the module declares under each name, such as an enum `use Action::*` reads. */
  readonly items: ReadonlyMap<string, readonly ItemName[]>;
  /** The names the module's own `use` declarations bring in, globs included. */
  readonly uses: readonly UsePath[];
  /** The `macro_rules!` the module writes among its items, under each name. */
  readonly macros: ReadonlyMap<string, readonly MacroDefinition[]>;
}

export interface ExternCrate {
  /** The name of a crate, or `self` for the crate it is written in. */
  readonly crate: string;
  /** Whether `#[macro_use]` brings every macro of the crate into scope. */
  readonly takesMacros: boolean;
  readonly testOnly: boolean;
  readonly normalOnly: boolean;
  readonly predicates: readonly CfgPredicate[];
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
  /** What those `cfg`s and the ones on every module above require. */
  readonly predicates: readonly CfgPredicate[];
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
  parse?: (source: string, file: string) => Promise<RustTree>;
}

/** A file a `mod` declaration or a crate root leads to that could not be read or parsed. */
export interface UnreadFile {
  readonly path: string;
  readonly reason: string;
}

type ItemsRead = ModuleItems | { reason: string };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Each file's top-level items, read once however many crates reach it. A
 * file that cannot be read or parsed is unread, and the walk goes on.
 */
class ItemReader {
  private readonly read = new Map<string, Promise<ItemsRead>>();
  private readonly parse: (source: string, file: string) => Promise<RustTree>;
  readonly unread: UnreadFile[] = [];

  constructor(options: ReadModulesOptions) {
    this.parse = options.parse ?? parseRust;
  }

  itemsOf(file: string): Promise<ItemsRead> {
    const known = this.read.get(file);
    if (known !== undefined) {
      return known;
    }

    const items = this.readItems(file);
    this.read.set(file, items);
    return items;
  }

  private async readItems(file: string): Promise<ItemsRead> {
    let source: string;
    try {
      source = await fs.readFile(file, "utf8");
    } catch (error) {
      return this.failed(file, `it cannot be read: ${messageOf(error)}`);
    }

    try {
      return moduleItemsIn((await this.parse(source, file)).rootNode);
    } catch (error) {
      return this.failed(file, `it cannot be parsed: ${messageOf(error)}`);
    }
  }

  private failed(file: string, reason: string): ItemsRead {
    this.unread.push({ path: file, reason });
    return { reason };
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
  /** What the module's `cfg`s and those of every module above require. */
  readonly predicates: readonly CfgPredicate[];
}

/** What one place a `mod x;` could be at led to. */
interface Attempt {
  readonly place: ModPlace;
  readonly builds: Builds;
  /** What has to be true for the declaration to lead to this place. */
  readonly predicates: readonly CfgPredicate[];
  readonly result: FileRead | FileMissing;
}

/** True where one of the two lists of predicates is all true, for one module that two declarations lead to. */
function eitherOf(
  left: readonly CfgPredicate[],
  right: readonly CfgPredicate[],
): CfgPredicate[] {
  return [
    {
      kind: "any",
      of: [
        { kind: "all", of: left },
        { kind: "all", of: right },
      ],
    },
  ];
}

function namedMap<T extends { readonly name: string }>(
  entries: readonly T[],
): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const entry of entries) {
    addTo(map, entry.name, entry);
  }
  return map;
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
        predicates: [],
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
      predicates: items.predicates,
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
      predicates: found.predicates,
      crate: this.target,
      parent,
      children: new Map(),
      missingChildren: new Map(),
      externCrates: externCratesIn(found),
      items: namedMap(found.items.items),
      uses: found.items.uses,
      macros: namedMap(found.items.macros),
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
      const predicates = [...module.predicates, ...declaration.predicates];
      const builds = buildsUnder(predicates, buildsOf(module));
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
          predicates,
        });
        continue;
      }

      const attempts = await this.attempts(
        declaration,
        placements,
        { builds, predicates },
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
    within: { builds: Builds; predicates: readonly CfgPredicate[] },
    filesAbove: ReadonlySet<string>,
  ): Promise<Attempt[]> {
    const attempts: Attempt[] = [];
    for (const place of declaration.places) {
      for (const placement of placements) {
        const predicates = [
          ...within.predicates,
          ...placement.predicates,
          ...place.predicates,
        ];
        const builds = buildsUnder(predicates, within.builds);
        if (inNoBuild(builds)) {
          continue;
        }

        const located = await moduleFile(placement, declaration.name, place);
        const result = await this.readLocated(located, filesAbove);
        attempts.push({ place, builds, predicates, result });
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
        predicates: attempt.predicates,
        reason: result.reason,
      };
      this.unresolved.push(entry);
      addTo(module.missingChildren, declaration.name, entry);
    }
  }
}

/** One crate declared twice under a name, in different builds, is declared once in both. */
function externCratesIn(module: FoundMod): Map<string, ExternCrate[]> {
  const found = new Map<string, ExternCrate[]>();
  for (const declared of module.items.externCrates) {
    const { name, crate, takesMacros } = declared;
    const predicates = [...module.predicates, ...declared.predicates];
    const { normal, test } = buildsUnder(predicates, module.builds);
    if (!normal && !test) {
      continue;
    }

    const others = found.get(name) ?? [];
    const same = others.find((other) => other.crate === crate);
    const merged = {
      crate,
      takesMacros: takesMacros || same?.takesMacros === true,
      testOnly: !normal && same?.testOnly !== false,
      normalOnly: !test && same?.normalOnly !== false,
      predicates:
        same === undefined ? predicates : eitherOf(same.predicates, predicates),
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
  { builds: within, predicates: leading, result }: Attempt,
): FoundMod[] {
  if (!("file" in result)) {
    return [];
  }

  const { file, items, placement } = result;
  const predicates = [...leading, ...items.predicates];
  const builds = buildsUnder(predicates, within);
  return inNoBuild(builds)
    ? []
    : [
        {
          name,
          file,
          start: null,
          items,
          placements: [placement],
          builds,
          predicates,
        },
      ];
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
  const predicates = eitherOf(same.predicates, found.predicates);
  children[index] = { ...same, builds, predicates };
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
  /** Each file a module tree leads to that could not be read or parsed, with the reason. */
  readonly unread: readonly UnreadFile[];
}

/** Every target of every package, with each file parsed once. A test target whose root file the project leaves out isn't read. */
export async function readModules(
  project: RustProject,
  options: ReadModulesOptions = {},
): Promise<ProjectModules> {
  const reader = new ItemReader(options);
  const crates: CrateModules[] = [];
  const listed = new Set(project.files.map((file) => file.path));
  for (const pkg of project.packages.values()) {
    for (const target of pkg.targets) {
      if (!isTestTarget(target) || listed.has(target.root)) {
        crates.push(await new CrateWalk(target, reader).read());
      }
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
  return { crates, modulesByFile, unreached, unread: reader.unread };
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
  /** The node each segment is written at. */
  readonly segmentNodes: readonly RustNode[];
  /** The node that declares the name: the alias, the last segment, the `self` in `a::{self}`, or the `*`. */
  readonly node: RustNode;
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
  /** What the `cfg`s on the declaration and on every item around it in the file require. */
  readonly predicates: readonly CfgPredicate[];
  /** 1-based. */
  readonly line: number;
}

/** The name a `use` brings into scope, or null for a glob and for `as _`. */
export function boundName(use: UsePath): string | null {
  if (use.glob || use.alias === "_") {
    return null;
  }
  return use.alias ?? use.segments.at(-1) ?? null;
}

/** Each `use` declaration in a tree, with its braces opened out into one path per name. */
export function usePathsIn(root: RustNode): UsePath[] {
  return root.descendantsOfType("use_declaration").flatMap(usePathsOf);
}

/** One `use` declaration's paths, one per name. */
export function usePathsOf(declaration: RustNode): UsePath[] {
  const argument = declaration.childForFieldName("argument");
  if (argument === null) {
    return [];
  }

  const around = cfgsAround(declaration);
  const shared = {
    visibility:
      declaration.namedChildren.find(
        (child) => child.type === "visibility_modifier",
      )?.text ?? null,
    inlineModules: inlineModulesAround(declaration),
    cfgTest:
      around.testAttribute ||
      !buildsUnder(around.predicates, EVERY_BUILD).normal,
    predicates: around.predicates,
    line: declaration.startPosition.row + 1,
  };
  return useLeaves(argument, NO_PREFIX, false).map((leaf) => ({
    ...leaf,
    ...shared,
  }));
}

type UseLeaf = Pick<
  UsePath,
  "segments" | "segmentNodes" | "node" | "alias" | "glob" | "absolute"
>;

interface WrittenPath {
  readonly segments: readonly string[];
  readonly nodes: readonly RustNode[];
}

const NO_PREFIX: WrittenPath = { segments: [], nodes: [] };

type UseTreeReader = (
  node: RustNode,
  prefix: WrittenPath,
  absolute: boolean,
) => UseLeaf[];

function useLeaves(
  node: RustNode,
  prefix: WrittenPath,
  absolute: boolean,
): UseLeaf[] {
  return USE_TREE_READERS[node.type]?.(node, prefix, absolute) ?? [];
}

function joined(prefix: WrittenPath, written: WrittenPath): WrittenPath {
  return {
    segments: [...prefix.segments, ...written.segments],
    nodes: [...prefix.nodes, ...written.nodes],
  };
}

/** `{self}` in a list imports the module the list is in. */
const singleSegment: UseTreeReader = (node, prefix, absolute) => {
  const path =
    node.type === "self" && prefix.segments.length > 0
      ? prefix
      : joined(prefix, {
          segments: [identifierName(node.text)],
          nodes: [node],
        });
  return [
    {
      segments: path.segments,
      segmentNodes: path.nodes,
      node,
      alias: null,
      glob: false,
      absolute,
    },
  ];
};

/** A leading `::` counts only at the start of the whole path. */
function startsAbsolute(
  prefix: WrittenPath,
  absolute: boolean,
  written: { absolute: boolean },
): boolean {
  return absolute || (prefix.segments.length === 0 && written.absolute);
}

/** The path before a list or a `*`, which a `::` alone can stand for. */
function modulePath(
  node: RustNode,
  module: RustNode | null | undefined,
): WrittenPath & { absolute: boolean } {
  return module === null || module === undefined
    ? { ...NO_PREFIX, absolute: node.children[0]?.type === "::" }
    : pathSegments(module);
}

const USE_TREE_READERS: Readonly<Record<string, UseTreeReader>> = {
  identifier: singleSegment,
  crate: singleSegment,
  self: singleSegment,
  super: singleSegment,
  scoped_identifier: (node, prefix, absolute) => {
    const written = pathSegments(node);
    const path = joined(prefix, written);
    return [
      {
        segments: path.segments,
        segmentNodes: path.nodes,
        node: path.nodes.at(-1) ?? node,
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
      node: alias ?? leaf.node,
      alias: alias === null ? null : identifierName(alias.text),
    }));
  },
  use_wildcard: (node, prefix, absolute) => {
    const written = modulePath(node, node.namedChildren[0]);
    const path = joined(prefix, written);
    return [
      {
        segments: path.segments,
        segmentNodes: path.nodes,
        node,
        alias: null,
        glob: true,
        absolute: startsAbsolute(prefix, absolute, written),
      },
    ];
  },
  scoped_use_list: (node, prefix, absolute) => {
    const list = node.childForFieldName("list");
    if (list === null) {
      return [];
    }
    const written = modulePath(node, node.childForFieldName("path"));
    return useLeaves(
      list,
      joined(prefix, written),
      startsAbsolute(prefix, absolute, written),
    );
  },
  use_list: (node, prefix, absolute) =>
    node.namedChildren
      .filter((child) => !COMMENTS.has(child.type))
      .flatMap((child) => useLeaves(child, prefix, absolute)),
};

const SCOPED_PATHS: ReadonlySet<string> = new Set([
  "scoped_identifier",
  "scoped_type_identifier",
]);

/** The written type of `Vec::<u8>` and `Json<User>`, whose arguments are no segment of the path. */
const GENERIC_PATHS: ReadonlySet<string> = new Set([
  "generic_type",
  "generic_type_with_turbofish",
]);

/** A path such as `crate::a::b`, with the node of each segment, and whether it starts with `::`. */
export function pathSegments(node: RustNode): WrittenPath & {
  absolute: boolean;
} {
  const generic = GENERIC_PATHS.has(node.type)
    ? node.childForFieldName("type")
    : null;
  if (generic !== null) {
    return pathSegments(generic);
  }

  if (!SCOPED_PATHS.has(node.type)) {
    return {
      segments: [identifierName(node.text)],
      nodes: [node],
      absolute: false,
    };
  }

  const nameNode = node.childForFieldName("name");
  const name = identifierName(nameNode?.text ?? "");
  const nodes = nameNode === null ? [] : [nameNode];
  const above = node.childForFieldName("path");
  if (above === null) {
    return {
      segments: [name],
      nodes,
      absolute: node.children[0]?.type === "::",
    };
  }
  const inner = pathSegments(above);
  return {
    segments: [...inner.segments, name],
    nodes: [...inner.nodes, ...nodes],
    absolute: inner.absolute,
  };
}

/** The `cfg`s on a node and the items around it, and whether one of them is a test function. */
export function cfgsAround(node: RustNode): {
  predicates: CfgPredicate[];
  testAttribute: boolean;
} {
  const predicates: CfgPredicate[] = [];
  let testAttribute = false;
  for (let at: RustNode | null = node; at !== null; at = at.parent) {
    const attributes = attributesOf(outerAttributeItems(at));
    testAttribute ||= attributes.some(isTestAttribute);
    predicates.push(...cfgPredicates(attributes));
  }
  return { predicates, testAttribute };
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
      /** `scope` is a name the module declares or imports, such as an enum `use Action::*` reads. */
      via: "crate" | "self" | "super" | "child" | "scope";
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

/** A use path, or any path written in code, and the builds it is compiled in. */
export type WrittenUse = Pick<UsePath, "segments" | "absolute"> & {
  cfgTest?: boolean;
  predicates?: readonly CfgPredicate[];
};

/**
 * Where a `use` path written in `from` leads. A module target follows
 * the path down the crate's modules as far as they go, and `rest` is
 * what is left. Any other target's `rest` is the path after the crate.
 * `cfgTest` puts the crate's dev dependencies in reach, and `predicates`
 * leave out a declaration under a `cfg` the path's own can't be true with.
 */
export function resolveUsePath(
  use: WrittenUse,
  from: RustModule,
  project: RustProject,
): UseTarget {
  const resolver = new UseResolver(from, project, {
    cfgTest: use.cfgTest === true,
    predicates: use.predicates ?? [],
    visiting: new Set(),
    globsSeen: new Map(),
  });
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

/** Each target a resolved path leads to. */
export function targetsOf(target: UseTarget): readonly OneUseTarget[] {
  return target.kind === "several" ? target.targets : [target];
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

/** Which builds a declaration is in, and what its `cfg`s require. */
export interface Reach {
  readonly testOnly: boolean;
  readonly normalOnly: boolean;
  readonly predicates: readonly CfgPredicate[];
}

/** Code that reads a name: the module it is in, and the builds it is compiled in. */
export interface Reader {
  readonly module: RustModule;
  /** Compiled only for tests, as the module or an item around the code is. */
  readonly testOnly: boolean;
  /** What the `cfg`s on the module and on the items around the code require. */
  readonly predicates: readonly CfgPredicate[];
}

/**
 * Whether code can meet a declaration in some build. A declaration
 * compiled only for tests is never there in a normal build, and one under
 * `cfg(not(test))` is never there for code compiled only for tests. In a
 * test, bench or example crate, the harness decides. One under
 * `cfg(windows)` is never there for code under `cfg(unix)`.
 */
export function canReach(reader: Reader, declared: Reach): boolean {
  const inTests = reader.testOnly
    ? !declared.normalOnly
    : !declared.testOnly || isTestTarget(reader.module.crate);
  return (
    inTests && couldAllBeTrue([...reader.predicates, ...declared.predicates])
  );
}

/** An item's builds, within the module it is declared in. */
export function itemReach(module: RustModule, item: ItemName): Reach {
  const predicates = [...module.predicates, ...item.predicates];
  const builds = buildsUnder(predicates, buildsOf(module));
  return {
    testOnly: item.testFunction || !builds.normal,
    normalOnly: !builds.test,
    predicates,
  };
}

/** A `use` declaration's builds, within the module it is in. */
export function useReach(module: RustModule, use: UsePath): Reach {
  const predicates = [...module.predicates, ...use.predicates];
  const builds = buildsUnder(predicates, buildsOf(module));
  return {
    testOnly: use.cfgTest || !builds.normal,
    normalOnly: !builds.test,
    predicates,
  };
}

interface ResolverOptions {
  readonly cfgTest: boolean;
  readonly predicates: readonly CfgPredicate[];
  /** The `use` declarations a path already went through, so that two that name each other end. */
  readonly visiting: ReadonlySet<UsePath>;
  /**
   * Each glob one resolution already went into, with the paths it went
   * in with. Globs that read each other would otherwise be gone into
   * once for every order they can be met in.
   */
  readonly globsSeen: Map<UsePath, Set<string>>;
}

/** Resolves the `use` paths of one module, in normal code or in code compiled only for tests. */
class UseResolver {
  private readonly root: RustModule;
  private readonly testOnly: boolean;
  private readonly predicates: readonly CfgPredicate[];
  private readonly visiting: ReadonlySet<UsePath>;
  private readonly globsSeen: Map<UsePath, Set<string>>;

  constructor(
    private readonly from: RustModule,
    private readonly project: RustProject,
    options: ResolverOptions,
  ) {
    this.root = rootOf(from);
    this.testOnly = options.cfgTest || from.testOnly;
    this.predicates = [...from.predicates, ...options.predicates];
    this.visiting = options.visiting;
    this.globsSeen = options.globsSeen;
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
    const scoped = !absolute || is2015;
    const inScope = scoped ? allOf(declaredIn(scope, first)) : [];
    if (inScope.some((declared) => this.canMeet(declared))) {
      return this.follow(via, scope, segments);
    }

    // Rust rejects a use path whose first name means two things that could be
    // modules, so a dependency comes before an import or function of its name.
    const crates = this.inExternPrelude(first, after);
    if (crates.length > 0 && !(scoped && this.declaresType(scope, first))) {
      return crates;
    }

    const named = scoped ? this.throughScope(scope, segments) : [];
    if (named.length > 0) {
      return named;
    }

    if (inScope.length > 0) {
      return this.follow(via, scope, segments);
    }
    // A 2015 edition path starts at the crate root, so the name is an item there.
    return is2015
      ? this.follow("crate", this.root, segments)
      : [{ kind: "unlisted", name: first, rest: after }];
  }

  /**
   * A path through a name `module` declares or imports, other than a child
   * module: an item, a `use`, or a name a glob brings in. An explicit name
   * comes before a glob's. Empty when the module has none of that name.
   */
  private throughScope(
    module: RustModule,
    segments: readonly string[],
  ): OneUseTarget[] {
    const [name = ""] = segments;
    return this.declaresItem(module, name)
      ? [{ kind: "module", via: "scope", module, rest: segments }]
      : this.throughUses(module, segments);
  }

  private declaresItem(module: RustModule, name: string): boolean {
    return (module.items.get(name) ?? []).some((item) =>
      this.canMeet(itemReach(module, item)),
    );
  }

  /** Whether the module declares a type or trait of this name, which a path can go through. */
  private declaresType(module: RustModule, name: string): boolean {
    return (module.items.get(name) ?? []).some(
      (item) =>
        TYPE_KINDS.has(item.kind) && this.canMeet(itemReach(module, item)),
    );
  }

  /** A path through a name the module's `use` declarations bring in, its explicit ones before its globs. */
  private throughUses(
    module: RustModule,
    segments: readonly string[],
  ): OneUseTarget[] {
    const [name, ...rest] = segments;
    const bindings = this.usesIn(module).filter(
      (use) => boundName(use) === name,
    );
    if (bindings.length > 0) {
      return bindings.flatMap((use) => this.through(module, use, rest));
    }
    return this.usesIn(module)
      .filter((use) => use.glob)
      .flatMap((glob) => this.throughGlob(module, glob, segments));
  }

  /** The module's `use` declarations this path has not been through, in the builds the code can meet. */
  private usesIn(module: RustModule): UsePath[] {
    return module.uses.filter(
      (use) => !this.visiting.has(use) && this.canMeet(useReach(module, use)),
    );
  }

  private resolverFor(module: RustModule, use: UsePath): UseResolver {
    return new UseResolver(module, this.project, {
      cfgTest: this.testOnly || use.cfgTest,
      predicates: [...this.predicates, ...use.predicates],
      visiting: new Set([...this.visiting, use]),
      globsSeen: this.globsSeen,
    });
  }

  /** Whether this resolution already went into the glob with this path, in these builds. */
  private seenBefore(glob: UsePath, segments: readonly string[]): boolean {
    const key = `${segments.join("::")}|${this.testOnly}|${JSON.stringify(this.predicates)}`;
    const seen = this.globsSeen.get(glob) ?? new Set<string>();
    this.globsSeen.set(glob, seen);
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
    return false;
  }

  /** Where a `use` in `module` leads, and then the rest of the path from there. */
  private through(
    module: RustModule,
    use: UsePath,
    rest: readonly string[],
  ): OneUseTarget[] {
    const resolver = this.resolverFor(module, use);
    return resolver
      .targets(use.segments, use.absolute)
      .flatMap((target) => resolver.extended(target, rest));
  }

  private extended(
    target: OneUseTarget,
    rest: readonly string[],
  ): OneUseTarget[] {
    if (rest.length === 0) {
      return [target];
    }

    if (target.kind === "module" && target.rest.length === 0) {
      return this.follow(target.via, target.module, rest);
    }
    return [{ ...target, rest: [...target.rest, ...rest] }];
  }

  /** The path's first name in the module a glob reads, when that module has it. */
  private throughGlob(
    module: RustModule,
    glob: UsePath,
    segments: readonly string[],
  ): OneUseTarget[] {
    if (this.seenBefore(glob, segments)) {
      return [];
    }
    const resolver = this.resolverFor(module, glob);
    const [name = ""] = segments;
    return resolver.targets(glob.segments, glob.absolute).flatMap((target) => {
      if (target.kind !== "module" || target.rest.length > 0) {
        return [];
      }

      const children = allOf(declaredIn(target.module, name));
      return children.some((one) => resolver.canMeet(one))
        ? resolver.follow("scope", target.module, segments)
        : resolver.throughScope(target.module, segments);
    });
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

  private canMeet(declared: Reach): boolean {
    return canReach(
      {
        module: this.from,
        testOnly: this.testOnly,
        predicates: this.predicates,
      },
      declared,
    );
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

  /**
   * Down from `module` while the segments are declared in it, through every
   * declaration of each name. A name a `use` brings in leads on when more
   * of the path comes after it.
   */
  private follow(
    via: Via,
    module: RustModule,
    segments: readonly string[],
  ): OneUseTarget[] {
    const [name, ...rest] = segments;
    const declared = declaredIn(module, name ?? "");
    const all = allOf(declared);
    if (all.length === 0) {
      const imported =
        rest.length > 0 && !this.declaresItem(module, name ?? "")
          ? this.throughUses(module, segments)
          : [];
      return imported.length > 0
        ? imported
        : [{ kind: "module", via, module, rest: segments }];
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
