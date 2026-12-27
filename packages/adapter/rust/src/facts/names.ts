/**
 * Which declaration each read of a name in Rust source refers to.
 *
 * A read is keyed on its own node and says what it refers to: `binds` to
 * a local, an item or a `use`, `imports` from a module or an outside
 * crate's path, or `readsProperty` off the segment before it in a path.
 * A local is keyed on the identifier that declares it and is in scope
 * from the end of its statement, so `let x = x + 1;` reads the `x`
 * before it. A module-level name is looked up in the module the read is
 * in, once for each crate or `cfg` that reaches the file, and every
 * result is kept. Code compiled only for tests sees test declarations,
 * and other code never does. The README has the lookup order.
 */

import {
  startsAtName,
  valueLeftByWrites,
  writesRunInOrder,
} from "@suss/resolution";

import {
  attributesOf,
  buildsUnder,
  cfgPredicates,
  EVERY_BUILD,
  isTestAttribute,
  outerAttributeItems,
} from "../attributes.js";
import {
  boundName,
  canReach,
  identifierName,
  itemNamesIn,
  itemReach,
  pathSegments,
  resolveUsePath,
  targetsOf,
  usePathsOf,
  useReach,
} from "../modules.js";
import { crateNameOf } from "../project.js";
import { fileEnd, fileStart, nodeKey, outerOf, valueKeyOf } from "./keys.js";

import type { Database } from "@suss/datalog";
import type { ChainReads, NameReads, NameWrite } from "@suss/resolution";
import type { CfgPredicate } from "../attributes.js";
import type {
  ItemKind,
  ItemName,
  OneUseTarget,
  ProjectModules,
  Reader,
  RustModule,
  UsePath,
  WrittenUse,
} from "../modules.js";
import type { RustNode } from "../parser.js";
import type {
  CrateTarget,
  Dependency,
  RustProject,
  TestCodeReason,
} from "../project.js";
import type { ImplBlocks } from "./items.js";
import type { FieldWrites } from "./stores.js";

/** A file read and parsed, with each module it is. A file reached from two crates is two. */
export interface RustParsedFile {
  readonly path: string;
  readonly root: RustNode;
  /** Why the file is test code, or null for production code. */
  readonly testCode: TestCodeReason | null;
  readonly modules: readonly RustModule[];
}

/** A module's key: its file, or for `mod x { .. }`, its file and where the declaration starts. */
export function moduleKeyOf(module: RustModule): string {
  return module.start === null ? module.file : `${module.file}#${module.start}`;
}

/** The module as test code sees it, with its test declarations. */
export function testViewOf(key: string): string {
  return `${key}@tests`;
}

/** The key code reads a module's names through. */
export function viewSeenBy(module: RustModule, testOnly: boolean): string {
  const key = moduleKeyOf(module);
  return testOnly ? testViewOf(key) : key;
}

/** The crate an outside target is in, as code spells it: `axum`, or `std` for the standard library. */
function outsideCrate(target: OneUseTarget): string | null {
  if (target.kind === "external") {
    return crateNameOf(target.dependency.package);
  }
  return target.kind === "standard" ? target.crate : null;
}

/** The whole path of an outside target, such as `axum::routing`. */
export function outsidePath(target: OneUseTarget): string | null {
  const crate = outsideCrate(target);
  return crate === null ? null : [crate, ...target.rest].join("::");
}

/**
 * The module of the standard library each name in Rust's prelude comes
 * from, with the 2024 edition's `Future` and `IntoFuture`, and the
 * primitive types a path such as `usize::try_from` starts at. A name is
 * looked for here only once nothing in scope declares it, so the edition
 * makes no difference to code that compiles.
 */
const PRELUDE: ReadonlyMap<string, string> = new Map(
  Object.entries({
    "std::option": ["Option"],
    "std::option::Option": ["Some", "None"],
    "std::result": ["Result"],
    "std::result::Result": ["Ok", "Err"],
    "std::vec": ["Vec"],
    "std::string": ["String", "ToString"],
    "std::boxed": ["Box"],
    "std::borrow": ["ToOwned"],
    "std::clone": ["Clone"],
    "std::default": ["Default"],
    "std::mem": ["drop"],
    "std::marker": ["Copy", "Send", "Sized", "Sync", "Unpin"],
    "std::ops": ["Drop", "Fn", "FnMut", "FnOnce"],
    "std::iter": [
      "Iterator",
      "IntoIterator",
      "DoubleEndedIterator",
      "ExactSizeIterator",
      "Extend",
      "FromIterator",
    ],
    "std::cmp": ["Eq", "PartialEq", "Ord", "PartialOrd"],
    "std::convert": ["AsRef", "AsMut", "Into", "From", "TryFrom", "TryInto"],
    "std::future": ["Future", "IntoFuture"],
    "std::primitive": [
      "bool",
      "char",
      "str",
      "f32",
      "f64",
      "i8",
      "i16",
      "i32",
      "i64",
      "i128",
      "isize",
      "u8",
      "u16",
      "u32",
      "u64",
      "u128",
      "usize",
    ],
  }).flatMap(([module, names]) => names.map((name) => [name, module] as const)),
);

/** How many crates of the project one path is followed through, so two that re-export each other end. */
const MOST_CRATES_FOLLOWED = 8;

/** What a module-level name refers to, as one module sees it. */
export type Found =
  | {
      readonly kind: "item";
      readonly key: string;
      readonly module: RustModule;
      readonly item: ItemName;
    }
  | {
      readonly kind: "use";
      readonly key: string;
      readonly module: RustModule;
      readonly use: UsePath;
    }
  | { readonly kind: "variant"; readonly key: string }
  | {
      readonly kind: "outside";
      readonly module: string;
      readonly name: string;
      readonly dependency: Dependency | null;
    };

/** An item and the file it is written in. */
export interface DeclaredItem {
  readonly file: string;
  readonly item: ItemName;
}

function readerKey(reader: Reader): string {
  return `${reader.testOnly}|${JSON.stringify(reader.predicates)}`;
}

/** Whether a module is the other or is written somewhere inside it. */
export function isWithin(module: RustModule, outer: RustModule): boolean {
  for (let at: RustModule | null = module; at !== null; at = at.parent) {
    if (at === outer) {
      return true;
    }
  }
  return false;
}

/** Whether a declaration has a `pub` of any kind. */
export function isPublic(declaration: RustNode): boolean {
  return declaration.namedChildren.some(
    (child) => child.type === "visibility_modifier",
  );
}

/** The `use` declaration a path of it was read from. */
function declarationOf(use: UsePath): RustNode {
  let at = use.node;
  while (at.type !== "use_declaration" && at.parent !== null) {
    at = at.parent;
  }
  return at;
}

/** The variants an enum declares, by name. */
export function variantsOf(item: ItemName): Map<string, RustNode> {
  const list = item.node.childForFieldName("body");
  const variants = new Map<string, RustNode>();
  if (item.kind !== "enum" || list === null) {
    return variants;
  }
  for (const variant of list.namedChildren) {
    const name = variant.childForFieldName("name")?.text;
    if (variant.type === "enum_variant" && name !== undefined) {
      variants.set(name, variant);
    }
  }
  return variants;
}

/** Rust looks types and values up separately, so one of each can have the same name. */
type Namespace = "type" | "value";

const BOTH_NAMESPACES: readonly Namespace[] = ["type", "value"];

const VALUE_KINDS: ReadonlySet<ItemKind> = new Set([
  "function",
  "const",
  "static",
]);

/** A tuple or unit struct is a value too: its constructor. */
function namespacesOfItem(item: ItemName): readonly Namespace[] {
  if (VALUE_KINDS.has(item.kind)) {
    return ["value"];
  }
  const body = item.node.childForFieldName("body");
  const constructed =
    item.kind === "struct" && body?.type !== "field_declaration_list";
  return constructed ? BOTH_NAMESPACES : ["type"];
}

/** The names a glob brings in, and the outside crates whose globs might bring in the name. */
interface FromGlobs {
  readonly found: Found[];
  readonly outside: Found[];
}

/** Whether a reader can see a declaration through a glob: a public one, or any when the reader is inside the module. */
type Visible = (declaration: RustNode) => boolean;

const SEES_ALL: Visible = () => true;

/** A `use` resolved in the builds both it and its reader are in. */
export function useFrom(reader: Reader, use: UsePath): WrittenUse {
  return {
    segments: use.segments,
    absolute: use.absolute,
    cfgTest: reader.testOnly || use.cfgTest,
    predicates: [...reader.predicates, ...use.predicates],
  };
}

function cached<K extends object, V>(
  cache: WeakMap<K, Map<string, V>>,
  owner: K,
  key: string,
  compute: () => V,
): V {
  const byKey = cache.get(owner) ?? new Map<string, V>();
  cache.set(owner, byKey);
  const known = byKey.get(key);
  if (known !== undefined) {
    return known;
  }
  const value = compute();
  byKey.set(key, value);
  return value;
}

/**
 * Resolves paths and module-level names for the whole project, once per
 * module, name and set of builds. A path into another crate of the
 * project goes on from that crate's root module.
 */
export class PathResolver {
  private readonly resolved = new WeakMap<
    RustModule,
    Map<string, OneUseTarget[]>
  >();
  private readonly looked = new WeakMap<RustModule, Map<string, Found[]>>();
  private readonly globbed = new WeakMap<RustModule, Map<string, FromGlobs>>();
  private readonly roots: ReadonlyMap<CrateTarget, RustModule>;

  constructor(
    private readonly project: RustProject,
    modules: ProjectModules,
  ) {
    const roots = new Map<CrateTarget, RustModule>();
    for (const crate of modules.crates) {
      if (crate.root !== null) {
        roots.set(crate.target, crate.root);
      }
    }
    this.roots = roots;
  }

  /** Where a path written in `from` leads, with a path into another crate of the project followed into it. */
  resolve(use: WrittenUse, from: RustModule): OneUseTarget[] {
    const key = JSON.stringify([
      use.segments,
      use.absolute,
      use.cfgTest === true,
      use.predicates ?? [],
    ]);
    return cached(this.resolved, from, key, () =>
      targetsOf(resolveUsePath(use, from, this.project)).flatMap((target) =>
        this.intoLocalCrate(target),
      ),
    );
  }

  /** A crate can re-export another crate of the project, as `pub use ledger;` does, so the path is followed again from there. */
  private intoLocalCrate(target: OneUseTarget, depth = 0): OneUseTarget[] {
    const root =
      target.kind === "local" && target.target !== null
        ? this.roots.get(target.target)
        : undefined;
    if (
      target.kind !== "local" ||
      root === undefined ||
      depth > MOST_CRATES_FOLLOWED
    ) {
      return [target];
    }
    const inside = { segments: ["crate", ...target.rest], absolute: false };
    return targetsOf(resolveUsePath(inside, root, this.project)).flatMap(
      (next) => this.intoLocalCrate(next, depth + 1),
    );
  }

  /**
   * What a name refers to in `module`, as `reader` sees it: the items it
   * declares, else its `use` declarations, else the names its globs bring
   * in, else Rust's prelude, else the name in the one outside crate a
   * glob reads.
   */
  lookUp(reader: Reader, module: RustModule, name: string): Found[] {
    return cached(this.looked, module, `${name}|${readerKey(reader)}`, () => {
      const declared = this.declaredIn(reader, module, name, SEES_ALL);
      if (declared.length > 0) {
        return declared;
      }

      const globs = this.throughGlobs(reader, module, name, SEES_ALL);
      if (globs.found.length > 0) {
        return uniqueFound(globs.found);
      }
      const prelude = PRELUDE.get(name);
      if (prelude !== undefined) {
        return [{ kind: "outside", module: prelude, name, dependency: null }];
      }
      return globs.outside.length === 1 ? globs.outside : [];
    });
  }

  /** The items and `use` names `module` declares under `name` that `reader` can see. */
  private declaredIn(
    reader: Reader,
    module: RustModule,
    name: string,
    visible: Visible,
  ): Found[] {
    const items = (module.items.get(name) ?? []).filter(
      (item) => visible(item.node) && canReach(reader, itemReach(module, item)),
    );
    if (items.length > 0) {
      return items.map((item) => ({
        kind: "item",
        key: nodeKey(module.file, item.node),
        module,
        item,
      }));
    }
    return this.usesNamed(reader, module, name, visible);
  }

  /** The `use` names `module` declares under `name` that `reader` can see. */
  usesNamed(
    reader: Reader,
    module: RustModule,
    name: string,
    visible: Visible = SEES_ALL,
  ): Extract<Found, { kind: "use" }>[] {
    return module.uses
      .filter(
        (use) =>
          boundName(use) === name &&
          visible(declarationOf(use)) &&
          canReach(reader, useReach(module, use)),
      )
      .map((use) => ({
        kind: "use",
        key: nodeKey(module.file, use.node),
        module,
        use,
      }));
  }

  /** The outside crates a glob in `module` may bring `name` in from. */
  outsideGlobs(reader: Reader, module: RustModule, name: string): Found[] {
    return this.throughGlobs(reader, module, name, SEES_ALL).outside;
  }

  /** The child modules `module`'s globs bring in under `name`, from this crate or another one of the project. */
  globbedModules(
    reader: Reader,
    module: RustModule,
    name: string,
    visiting: ReadonlySet<UsePath> = new Set(),
  ): RustModule[] {
    const globs = module.uses.filter(
      (use) =>
        use.glob &&
        !visiting.has(use) &&
        canReach(reader, useReach(module, use)),
    );
    return globs.flatMap((glob) => {
      const through = new Set([...visiting, glob]);
      return this.resolve(useFrom(reader, glob), module).flatMap((target) => {
        if (target.kind !== "module" || target.rest.length > 0) {
          return [];
        }

        return this.modulesUnder(reader, target.module, name, through);
      });
    });
  }

  /** The child modules a path through `module` reads under `name`: its own, or else the ones its globs bring in. */
  private modulesUnder(
    reader: Reader,
    module: RustModule,
    name: string,
    visiting?: ReadonlySet<UsePath>,
  ): RustModule[] {
    const children = (module.children.get(name) ?? []).filter((child) =>
      canReach(reader, child),
    );
    return children.length > 0
      ? children
      : this.globbedModules(reader, module, name, visiting);
  }

  /**
   * Whether a glob of `target` brings in a module under a name, and nothing
   * else. A module's own `mod` of that name replaces it. A function with
   * the module's name would stay, since Rust looks the two up separately.
   */
  bringsOnlyModule(
    reader: Reader,
    target: OneUseTarget,
    name: string,
  ): boolean {
    return (
      target.kind === "module" &&
      target.rest.length === 0 &&
      this.modulesUnder(reader, target.module, name).length > 0 &&
      this.inGlob(reader, target, name).found.length === 0
    );
  }

  /**
   * The declarations `module`'s globs bring in under `name`, worked out
   * once for each reader. Globs can lead into each other, and a glob met
   * again while it is still being gone into adds nothing.
   */
  private throughGlobs(
    reader: Reader,
    module: RustModule,
    name: string,
    visible: Visible,
  ): FromGlobs {
    const key = `${name}|${visible === SEES_ALL}|${moduleKeyOf(reader.module)}|${readerKey(reader)}`;
    const known = this.globbed.get(module)?.get(key);
    if (known !== undefined) {
      return known;
    }
    const byKey = this.globbed.get(module) ?? new Map<string, FromGlobs>();
    this.globbed.set(module, byKey);
    byKey.set(key, { found: [], outside: [] });
    const found: Found[] = [];
    const outside: Found[] = [];
    const globs = module.uses.filter(
      (use) =>
        use.glob &&
        visible(declarationOf(use)) &&
        canReach(reader, useReach(module, use)),
    );
    for (const glob of globs) {
      for (const target of this.resolve(useFrom(reader, glob), module)) {
        const inside = this.inGlob(reader, target, name);
        found.push(...inside.found);
        outside.push(...inside.outside);
      }
    }
    const result = { found, outside };
    byKey.set(key, result);
    return result;
  }

  private inGlob(
    reader: Reader,
    target: OneUseTarget,
    name: string,
  ): FromGlobs {
    const path = outsidePath(target);
    if (path !== null) {
      const dependency = target.kind === "external" ? target.dependency : null;
      return {
        found: [],
        outside: [{ kind: "outside", module: path, name, dependency }],
      };
    }

    if (target.kind !== "module") {
      return { found: [], outside: [] };
    }

    if (target.rest.length > 0) {
      const variants = this.itemsAt(reader, target).flatMap(
        ({ file, item }) => {
          const variant = variantsOf(item).get(name);
          return variant === undefined
            ? []
            : [{ kind: "variant" as const, key: nodeKey(file, variant) }];
        },
      );
      return { found: variants, outside: [] };
    }
    const inside = isWithin(reader.module, target.module);
    const visible: Visible = (declaration) => inside || isPublic(declaration);
    const declared = this.declaredIn(reader, target.module, name, visible);
    return declared.length > 0
      ? { found: declared, outside: [] }
      : this.throughGlobs(reader, target.module, name, visible);
  }

  /**
   * Whether what a module declares under a name replaces all that a glob
   * of `target` brings in under it. A type and a function can share a
   * name, so a module's own type leaves a glob's function in place.
   */
  replacesGlobbed(
    reader: Reader,
    declared: readonly Found[],
    target: OneUseTarget,
    name: string,
  ): boolean {
    const brought = this.inGlob(reader, target, name).found;
    if (brought.length === 0) {
      return false;
    }
    const own = this.namespacesOf(reader, declared);
    return [...this.namespacesOf(reader, brought)].every((one) => own.has(one));
  }

  /** The namespaces some declarations are in, with both for one that leads outside the project. */
  private namespacesOf(
    reader: Reader,
    found: readonly Found[],
  ): ReadonlySet<Namespace> {
    return new Set(
      found.flatMap((one) => {
        if (one.kind === "item") {
          return namespacesOfItem(one.item);
        }
        return one.kind === "use"
          ? this.namespacesOfUse(reader, one)
          : BOTH_NAMESPACES;
      }),
    );
  }

  private namespacesOfUse(
    reader: Reader,
    found: Extract<Found, { kind: "use" }>,
  ): readonly Namespace[] {
    const targets = this.resolve(useFrom(reader, found.use), found.module);
    const led = targets.flatMap((target): readonly Namespace[] =>
      target.kind === "module" && target.rest.length === 0
        ? ["type"]
        : this.itemsAt(reader, target).flatMap(({ item }) =>
            namespacesOfItem(item),
          ),
    );
    return led.length > 0 ? led : BOTH_NAMESPACES;
  }

  /** The items a path's target names, through any `use` that leads to them. */
  itemsAt(
    reader: Reader,
    target: OneUseTarget,
    visiting: ReadonlySet<UsePath> = new Set(),
  ): DeclaredItem[] {
    if (target.kind !== "module" || target.rest.length !== 1) {
      return [];
    }
    const [name = ""] = target.rest;
    const declared = this.declaredIn(reader, target.module, name, SEES_ALL);
    const found =
      declared.length > 0
        ? declared
        : this.throughGlobs(reader, target.module, name, SEES_ALL).found;
    return found.flatMap((one) => this.itemsOf(reader, one, visiting));
  }

  /** The items a module-level name refers to, following a `use` to what it imports. */
  itemsOf(
    reader: Reader,
    found: Found,
    visiting: ReadonlySet<UsePath> = new Set(),
  ): DeclaredItem[] {
    if (found.kind === "item") {
      return [{ file: found.module.file, item: found.item }];
    }

    if (found.kind !== "use" || visiting.has(found.use)) {
      return [];
    }
    const through = new Set([...visiting, found.use]);
    return this.resolve(useFrom(reader, found.use), found.module).flatMap(
      (target) => this.itemsAt(reader, target, through),
    );
  }
}

function uniqueFound(found: readonly Found[]): Found[] {
  const seen = new Set<string>();
  return found.filter((one) => {
    const key = "key" in one ? one.key : `${one.module}::${one.name}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/** What a read of a name came to, for a measure or a health report. */
export type ReadOutcome =
  | {
      readonly kind:
        | "local"
        | "typeParameter"
        | "self"
        | "item"
        | "variant"
        | "use";
      readonly declaration: string;
    }
  | {
      readonly kind: "outside";
      readonly module: string;
      readonly dependency: Dependency | null;
    }
  /** A path segment or a field the rules settle, off what comes before it. */
  | { readonly kind: "member" }
  | { readonly kind: "unresolved"; readonly reason: string };

/** One read of a name: a name on its own, or a whole path keyed on its last segment. */
export interface NameRead {
  readonly key: string;
  readonly file: string;
  /** 1-based. */
  readonly line: number;
  readonly text: string;
  readonly position: "expression" | "type" | "pattern";
  /** Every result, one or more for each crate or `cfg` that reaches the file. */
  readonly outcomes: readonly ReadOutcome[];
  readonly inTests: boolean;
}

/** What emitting one file's facts needs. */
export interface RustFactContext {
  readonly db: Database;
  readonly file: RustParsedFile;
  readonly paths: PathResolver;
  readonly writes: LocalWrites;
  readonly stores: FieldWrites;
  readonly places: Places;
  readonly impls: ImplBlocks;
  /** Each read, as it is stated, when the caller asked for them. */
  readonly reads: NameRead[] | null;
}

/** An import from an outside crate's path, which the file then imports. */
export function importOutside(
  ctx: RustFactContext,
  key: string,
  module: string,
  name: string,
): void {
  ctx.db.add("imports", [key, module, name]);
  ctx.db.add("importsModule", [ctx.file.path, module]);
}

/** The modules code is in and the builds it is compiled in. */
interface Surroundings {
  readonly modules: readonly RustModule[];
  readonly testOnly: boolean;
  readonly predicates: readonly CfgPredicate[];
}

/** The nodes whose attributes or module change what the code inside them sees. */
const ATTRIBUTED_TYPES: ReadonlySet<string> = new Set([
  "function_item",
  "function_signature_item",
  "impl_item",
  "trait_item",
  "mod_item",
  "struct_item",
  "union_item",
  "enum_item",
  "type_item",
  "const_item",
  "static_item",
  "let_declaration",
  "expression_statement",
]);

/** A name a block, a function or a pattern declares. */
export type LocalName =
  | {
      readonly kind: "local" | "typeParameter";
      readonly key: string;
      /** The identifier that binds a local. */
      readonly node?: RustNode;
    }
  | { readonly kind: "item"; readonly key: string; readonly item: ItemName }
  | { readonly kind: "use"; readonly key: string; readonly use: UsePath };

interface LetBindings {
  readonly statement: RustNode;
  readonly names: ReadonlyMap<string, readonly RustNode[]>;
}

/** Per-file results the walk asks for again and again. */
export class Places {
  private readonly surroundings = new Map<RustNode, Surroundings>();
  private readonly lets = new Map<RustNode, LetBindings[]>();
  private readonly blockNames = new Map<RustNode, Map<string, LocalName[]>>();
  private readonly patternReadsOf = new Map<RustNode, boolean>();

  constructor(private readonly file: RustParsedFile) {}

  /** The modules and builds the code at `node` is in. */
  surroundingsOf(node: RustNode): Surroundings {
    for (let at: RustNode | null = node; at !== null; at = outerOf(at)) {
      if (ATTRIBUTED_TYPES.has(at.type)) {
        return this.surroundingsAt(at);
      }
    }
    return this.fileSurroundings();
  }

  private fileSurroundings(): Surroundings {
    return {
      modules: this.file.modules,
      testOnly: this.file.testCode !== null,
      predicates: [],
    };
  }

  private surroundingsAt(item: RustNode): Surroundings {
    const known = this.surroundings.get(item);
    if (known !== undefined) {
      return known;
    }
    const outer = outerOf(item);
    const around =
      outer === null ? this.fileSurroundings() : this.surroundingsOf(outer);
    const attributes = attributesOf(outerAttributeItems(item));
    if (attributes.length === 0 && item.type !== "mod_item") {
      this.surroundings.set(item, around);
      return around;
    }
    const predicates = [...around.predicates, ...cfgPredicates(attributes)];
    const found: Surroundings = {
      modules:
        item.type === "mod_item"
          ? around.modules.flatMap((module) => inlineChild(module, item))
          : around.modules,
      testOnly:
        around.testOnly ||
        attributes.some(isTestAttribute) ||
        !buildsUnder(predicates, EVERY_BUILD).normal,
      predicates,
    };
    this.surroundings.set(item, found);
    return found;
  }

  /** Each module the code at `node` is in, as a reader with its builds. */
  readersAt(node: RustNode): Reader[] {
    const around = this.surroundingsOf(node);
    return around.modules.map((module) => ({
      module,
      testOnly: around.testOnly || module.testOnly,
      predicates: [...module.predicates, ...around.predicates],
    }));
  }

  /** Whether the code at `node` is compiled only for tests in every module it is in. */
  inTests(node: RustNode): boolean {
    const around = this.surroundingsOf(node);
    return (
      around.testOnly ||
      (around.modules.length > 0 &&
        around.modules.every((module) => module.testOnly))
    );
  }

  /** The `let` declarations of a block, in order, with the names each binds. */
  letsIn(ctx: RustFactContext, block: RustNode): LetBindings[] {
    const known = this.lets.get(block);
    if (known !== undefined) {
      return known;
    }
    const found = block.namedChildren
      .filter((child) => child.type === "let_declaration")
      .map((statement) => ({
        statement,
        names: namesOf(bindingsIn(ctx, statement.childForFieldName("pattern"))),
      }));
    this.lets.set(block, found);
    return found;
  }

  /** The items and `use` names a block declares, which are in scope in all of it. */
  namesIn(block: RustNode): Map<string, LocalName[]> {
    const known = this.blockNames.get(block);
    if (known !== undefined) {
      return known;
    }
    const found = new Map<string, LocalName[]>();
    const declare = (name: string, declared: LocalName): void => {
      found.set(name, [...(found.get(name) ?? []), declared]);
    };
    for (const child of block.namedChildren) {
      for (const item of itemNamesIn(child, outerAttributeItems(child))) {
        declare(item.name, {
          kind: "item",
          key: nodeKey(this.file.path, item.node),
          item,
        });
      }

      const uses = child.type === "use_declaration" ? usePathsOf(child) : [];
      for (const use of uses) {
        const name = boundName(use);
        if (name !== null) {
          declare(name, {
            kind: "use",
            key: nodeKey(this.file.path, use.node),
            use,
          });
        }
      }
    }
    this.blockNames.set(block, found);
    return found;
  }

  /** Whether an identifier in a pattern reads a constant, a unit struct or a variant rather than binding a name. */
  patternReads(ctx: RustFactContext, identifier: RustNode): boolean {
    const known = this.patternReadsOf.get(identifier);
    if (known !== undefined) {
      return known;
    }
    const reads = namesAnItem(ctx, identifier);
    this.patternReadsOf.set(identifier, reads);
    return reads;
  }
}

function namesOf(bindings: readonly RustNode[]): Map<string, RustNode[]> {
  const names = new Map<string, RustNode[]>();
  for (const binding of bindings) {
    names.set(binding.text, [...(names.get(binding.text) ?? []), binding]);
  }
  return names;
}

function inlineChild(module: RustModule, item: RustNode): RustModule[] {
  const name = identifierName(item.childForFieldName("name")?.text ?? "");
  return (module.children.get(name) ?? []).filter(
    (child) => child.start === item.startIndex && child.file === module.file,
  );
}

/** The patterns whose identifiers bind a name or read a constant, other than through a field like `type`. */
const PATTERN_TYPES: ReadonlySet<string> = new Set([
  "ref_pattern",
  "mut_pattern",
  "reference_pattern",
  "or_pattern",
  "captured_pattern",
  "match_pattern",
  "tuple_pattern",
  "tuple_struct_pattern",
  "struct_pattern",
  "field_pattern",
  "slice_pattern",
  "closure_parameters",
]);

/** Parents whose identifier never reads a name: a label, a macro's name, a type parameter's declaration. */
const NOT_READ_PARENTS: ReadonlySet<string> = new Set([
  "lifetime",
  "label",
  "loop_label",
  "macro_invocation",
  "self_parameter",
  "type_parameters",
  "extern_crate_declaration",
  "mod_item",
]);

/** A field whose node is a declaration's own name, on these parents. */
const DECLARING_FIELDS: Readonly<Record<string, string>> = {
  assignment_expression: "left",
  constrained_type_parameter: "left",
};

const SCOPED_PATHS: ReadonlySet<string> = new Set([
  "scoped_identifier",
  "scoped_type_identifier",
]);

const GENERIC_PATHS: ReadonlySet<string> = new Set([
  "generic_type",
  "generic_type_with_turbofish",
]);

/** Whether a node is a segment of a longer path, which the path's own read states. */
export function isPathSegment(node: RustNode): boolean {
  const parent = node.parent;
  if (SCOPED_PATHS.has(parent?.type ?? "")) {
    return node.fieldName === "path" || node.fieldName === "name";
  }
  return (
    GENERIC_PATHS.has(parent?.type ?? "") &&
    node.fieldName === "type" &&
    parent?.fieldName === "path" &&
    SCOPED_PATHS.has(parent.parent?.type ?? "")
  );
}

export type ReadRole = "read" | "pattern" | "other";

/**
 * What a name or a path at its top does where it is written: read a
 * name, stand in a pattern where it binds a name or reads a constant, or
 * something else, such as a declaration's own name or a write.
 */
export function readRole(node: RustNode): ReadRole {
  const parentType = node.parent?.type ?? "";
  if (node.fieldName === "name" && parentType !== "struct_expression") {
    return "other";
  }

  if (
    NOT_READ_PARENTS.has(parentType) ||
    DECLARING_FIELDS[parentType] === node.fieldName
  ) {
    return "other";
  }

  if (node.fieldName === "pattern") {
    return "pattern";
  }

  if (PATTERN_TYPES.has(parentType)) {
    return node.fieldName === "type" || node.fieldName === "condition"
      ? "read"
      : "pattern";
  }
  return "read";
}

/** The identifiers a pattern binds, leaving out those that read a constant or a variant. */
export function bindingsIn(
  ctx: RustFactContext,
  pattern: RustNode | null,
): RustNode[] {
  if (pattern === null) {
    return [];
  }

  if (pattern.type === "identifier") {
    return ctx.places.patternReads(ctx, pattern) ? [] : [pattern];
  }

  if (pattern.type === "shorthand_field_identifier") {
    return [pattern];
  }

  // A path such as `Event::Idle` reads a variant or a constant.
  if (SCOPED_PATHS.has(pattern.type)) {
    return [];
  }
  const parts = pattern.namedChildren.filter(
    (child) =>
      child.fieldName !== "type" &&
      child.fieldName !== "condition" &&
      child.type !== "field_identifier",
  );
  return parts.flatMap((child) =>
    child.type === "identifier" && ALWAYS_BINDING.has(pattern.type)
      ? [child]
      : bindingsIn(ctx, child),
  );
}

/** `mut x`, `ref x` and `x @ ..` bind x whatever else is called x. */
const ALWAYS_BINDING: ReadonlySet<string> = new Set([
  "mut_pattern",
  "ref_pattern",
  "captured_pattern",
]);

/**
 * A climb out from a read stops at a module or a file, where what the
 * module declares or imports decides. A tree parsed again from a macro's
 * tokens has a `source_file` root too, and the climb goes on past it to
 * the code around the macro, whose locals the tokens can read.
 */
function isModuleLevel(node: RustNode): boolean {
  return (
    node.type === "mod_item" ||
    (node.type === "source_file" && outerOf(node) === null)
  );
}

/** The items and `use` names the blocks around a node declare under `name`, nearest first. */
function blockNamed(
  ctx: RustFactContext,
  node: RustNode,
  name: string,
): LocalName[] | null {
  for (
    let at = outerOf(node);
    at !== null && !isModuleLevel(at);
    at = outerOf(at)
  ) {
    const found =
      at.type === "block" ? ctx.places.namesIn(at).get(name) : undefined;
    if (found !== undefined) {
      return found;
    }
  }
  return null;
}

/**
 * Whether an identifier in a pattern reads an item, so it binds nothing.
 * A `let` can't shadow a constant, so only items are looked for.
 */
function namesAnItem(ctx: RustFactContext, identifier: RustNode): boolean {
  const name = identifier.text;
  const declared = blockNamed(ctx, identifier, name);
  if (declared !== null) {
    return declared.some((found) => isPatternRead(found, name));
  }
  return ctx.places
    .readersAt(identifier)
    .some((reader) =>
      ctx.paths
        .lookUp(reader, reader.module, name)
        .some((found) => isPatternRead(found, name)),
    );
}

/** An imported name a pattern reads is a constant or a variant, which Rust writes capitalized. */
function isPatternRead(found: Found | LocalName, name: string): boolean {
  if (found.kind === "item") {
    return isPatternItem(found.item);
  }

  if (found.kind === "use" || found.kind === "outside") {
    return /^[A-Z]/.test(name);
  }
  return found.kind === "variant";
}

/** A constant, a static or a unit struct, which a pattern compares against. */
function isPatternItem(item: ItemName): boolean {
  if (item.kind === "const" || item.kind === "static") {
    return true;
  }
  return item.kind === "struct" && item.node.childForFieldName("body") === null;
}

/** One scope a read climbs out of on its way to the module. */
interface Climb {
  readonly at: RustNode;
  readonly child: RustNode;
  readonly read: RustNode;
  readonly name: string;
  /** Whether the read is inside an item nested in this scope, which sees its items but none of its locals. */
  readonly crossedItem: boolean;
}

type ScopeReader = (ctx: RustFactContext, climb: Climb) => LocalName[] | null;

function locals(
  ctx: RustFactContext,
  nodes: readonly RustNode[],
  name: string,
): LocalName[] | null {
  const named = nodes.filter((node) => node.text === name);
  return named.length > 0
    ? named.map((node) => ({
        kind: "local",
        key: nodeKey(ctx.file.path, node),
        node,
      }))
    : null;
}

/** The bindings of the name in the latest `let` of the block that ended before the read. */
function letBefore(ctx: RustFactContext, climb: Climb): RustNode[] {
  const before = fileStart(climb.read);
  const lets = ctx.places.letsIn(ctx, climb.at);
  for (let index = lets.length - 1; index >= 0; index -= 1) {
    const one = lets[index];
    const nodes = one?.names.get(climb.name);
    if (
      one !== undefined &&
      nodes !== undefined &&
      fileEnd(one.statement) <= before
    ) {
      return [...nodes];
    }
  }
  return [];
}

function genericParameters(
  ctx: RustFactContext,
  climb: Climb,
): LocalName[] | null {
  if (climb.crossedItem) {
    return null;
  }
  const parameters = climb.at.childForFieldName("type_parameters");
  const named = (parameters?.namedChildren ?? []).flatMap((parameter) => {
    const name =
      parameter.type === "type_identifier"
        ? parameter
        : (parameter.childForFieldName("left") ??
          parameter.childForFieldName("name"));
    return name !== null && name.text === climb.name ? [name] : [];
  });
  return named.length > 0
    ? named.map((name) => ({
        kind: "typeParameter",
        key: nodeKey(ctx.file.path, name),
      }))
    : null;
}

/** The names a function's or a closure's parameters bind. */
export function parameterBindings(
  ctx: RustFactContext,
  parameters: RustNode | null,
): RustNode[] {
  return (parameters?.namedChildren ?? []).flatMap((parameter) => {
    if (parameter.type === "identifier") {
      return [parameter];
    }
    return parameter.type === "parameter"
      ? bindingsIn(ctx, parameter.childForFieldName("pattern"))
      : bindingsIn(ctx, parameter);
  });
}

/** The let conditions in a condition or a chain of them, those before `child` when it is given. */
function letConditionsIn(
  condition: RustNode,
  child: RustNode | null,
): RustNode[] {
  if (condition.type === "let_condition") {
    return [condition];
  }
  const all = condition.namedChildren.filter(
    (one) => one.type === "let_condition",
  );
  return child === null
    ? all
    : all.filter((one) => fileStart(one) < fileStart(child));
}

function conditionLocals(
  ctx: RustFactContext,
  conditions: readonly RustNode[],
  name: string,
): LocalName[] | null {
  const bindings = conditions.flatMap((condition) =>
    bindingsIn(ctx, condition.childForFieldName("pattern")),
  );
  return locals(ctx, bindings, name);
}

/** A body the read is in, whose condition's `let`s it sees. */
function inBodyOf(climb: Climb, body: string): RustNode | null {
  return !climb.crossedItem && climb.child.fieldName === body
    ? climb.at.childForFieldName("condition")
    : null;
}

const SCOPE_READERS: Readonly<Record<string, ScopeReader>> = {
  block: (ctx, climb) => {
    const lets = climb.crossedItem ? [] : letBefore(ctx, climb);
    if (lets.length > 0) {
      return locals(ctx, lets, climb.name);
    }
    const items = ctx.places.namesIn(climb.at).get(climb.name) ?? [];
    return items.length > 0 ? items : null;
  },
  function_item: (ctx, climb) => {
    const parameters =
      !climb.crossedItem && climb.child.fieldName === "body"
        ? locals(
            ctx,
            parameterBindings(ctx, climb.at.childForFieldName("parameters")),
            climb.name,
          )
        : null;
    return parameters ?? genericParameters(ctx, climb);
  },
  closure_expression: (ctx, climb) =>
    !climb.crossedItem && climb.child.fieldName === "body"
      ? locals(
          ctx,
          parameterBindings(ctx, climb.at.childForFieldName("parameters")),
          climb.name,
        )
      : null,
  match_arm: (ctx, climb) => {
    const pattern = climb.at.childForFieldName("pattern");
    if (climb.crossedItem || pattern === null) {
      return null;
    }
    return climb.child.fieldName === "value" || climb.child === pattern
      ? locals(ctx, bindingsIn(ctx, pattern), climb.name)
      : null;
  },
  if_expression: (ctx, climb) => {
    const condition = inBodyOf(climb, "consequence");
    return condition === null
      ? null
      : conditionLocals(ctx, letConditionsIn(condition, null), climb.name);
  },
  while_expression: (ctx, climb) => {
    const condition = inBodyOf(climb, "body");
    return condition === null
      ? null
      : conditionLocals(ctx, letConditionsIn(condition, null), climb.name);
  },
  let_chain: (ctx, climb) =>
    climb.crossedItem
      ? null
      : conditionLocals(
          ctx,
          letConditionsIn(climb.at, climb.child),
          climb.name,
        ),
  for_expression: (ctx, climb) =>
    !climb.crossedItem && climb.child.fieldName === "body"
      ? locals(
          ctx,
          bindingsIn(ctx, climb.at.childForFieldName("pattern")),
          climb.name,
        )
      : null,
  impl_item: genericParameters,
  trait_item: genericParameters,
  struct_item: genericParameters,
  enum_item: genericParameters,
  union_item: genericParameters,
  type_item: genericParameters,
  function_signature_item: genericParameters,
};

/** The scopes past which a read sees only items, since a nested item never captures a local. */
const ITEM_BOUNDARIES: ReadonlySet<string> = new Set([
  "function_item",
  "impl_item",
  "trait_item",
  "struct_item",
  "enum_item",
  "union_item",
  "type_item",
  "const_item",
  "static_item",
]);

/**
 * What a name read at `read` refers to inside the function, block or
 * pattern around it, or null when nothing there declares it and the
 * module decides.
 */
export function localNamed(
  ctx: RustFactContext,
  read: RustNode,
  name: string,
): LocalName[] | null {
  let crossedItem = false;
  let child = read;
  for (
    let at = outerOf(read);
    at !== null && !isModuleLevel(at);
    at = outerOf(at)
  ) {
    const found =
      SCOPE_READERS[at.type]?.(ctx, { at, child, read, name, crossedItem }) ??
      null;
    if (found !== null) {
      return found;
    }
    crossedItem ||= ITEM_BOUNDARIES.has(at.type);
    child = at;
  }
  return null;
}

/** The `self` a method declares, for a read of `self` in its body or a closure in it. */
export function selfDeclarationOf(read: RustNode): RustNode | null {
  for (let at = outerOf(read); at !== null; at = outerOf(at)) {
    if (at.type === "function_item") {
      const parameters = at.childForFieldName("parameters");
      const self = parameters?.namedChildren.find(
        (child) => child.type === "self_parameter",
      );
      return self?.namedChildren.find((child) => child.type === "self") ?? null;
    }
  }
  return null;
}

/** What `Self` refers to: the type the impl around it is for, or the trait around it. */
export function selfTypeOf(read: RustNode): RustNode | null {
  for (let at = outerOf(read); at !== null; at = outerOf(at)) {
    if (at.type === "impl_item") {
      return typeNameNode(at.childForFieldName("type"));
    }

    if (at.type === "trait_item") {
      return at;
    }
  }
  return null;
}

/** The name a written type is read through, with generic arguments taken off. */
export function typeNameNode(type: RustNode | null): RustNode | null {
  if (type === null) {
    return null;
  }
  return GENERIC_PATHS.has(type.type)
    ? typeNameNode(type.childForFieldName("type"))
    : type;
}

/** Pointers a method is called through as if on the value they point to, by name, since a type can write the whole path, `std::sync::Arc<T>`. */
const TRANSPARENT_TYPES: ReadonlySet<string> = new Set(["Box", "Arc", "Rc"]);

/** The node types of a type written as a name or a path. */
export const NAMED_TYPES: ReadonlySet<string> = new Set([
  "type_identifier",
  "scoped_type_identifier",
]);

const INSTANCE_TYPE_PEELS: Readonly<
  Record<string, (type: RustNode) => RustNode | null>
> = {
  reference_type: (type) => type.childForFieldName("type"),
  abstract_type: (type) => type.childForFieldName("trait"),
  dynamic_type: (type) => type.childForFieldName("trait"),
  bounded_type: (type) => type.namedChildren[0] ?? null,
  generic_type: (type) => {
    const name = type.childForFieldName("type");
    const [first] =
      type.childForFieldName("type_arguments")?.namedChildren ?? [];
    return name !== null &&
      TRANSPARENT_TYPES.has(name.text.split("::").at(-1) ?? "") &&
      first !== undefined
      ? first
      : name;
  },
};

/**
 * The key of the type a value is written to be one of: a struct, an enum,
 * or a trait for `impl Trait` and `dyn Trait`, with `&`, `Box`, `Arc` and
 * `Rc` taken off. Null for a primitive, a tuple, an array or a function type.
 */
export function instanceTypeKey(
  file: string,
  type: RustNode | null,
): string | null {
  if (type === null) {
    return null;
  }
  const peel = INSTANCE_TYPE_PEELS[type.type];
  if (peel !== undefined) {
    return instanceTypeKey(file, peel(type));
  }
  return NAMED_TYPES.has(type.type) ? nodeKey(file, type) : null;
}

function selfRead(ctx: RustFactContext, read: RustNode): ReadOutcome[] {
  const declaration = selfDeclarationOf(read);
  if (declaration === null) {
    return [{ kind: "unresolved", reason: "no method around it takes self" }];
  }
  const key = nodeKey(ctx.file.path, declaration);
  ctx.db.add("binds", [nodeKey(ctx.file.path, read), key]);
  return [{ kind: "self", declaration: key }];
}

function selfTypeRead(ctx: RustFactContext, read: RustNode): ReadOutcome[] {
  const type = selfTypeOf(read);
  if (type === null) {
    return [{ kind: "unresolved", reason: "no impl or trait is around Self" }];
  }
  const key = nodeKey(ctx.file.path, type);
  ctx.db.add("binds", [nodeKey(ctx.file.path, read), key]);
  return [{ kind: "self", declaration: key }];
}

/**
 * States what a name read on its own refers to, keyed on `read`: a local,
 * an item, a `use`, or an outside crate's name. Returns each result.
 */
export function emitNameRead(
  ctx: RustFactContext,
  read: RustNode,
  name: string,
): ReadOutcome[] {
  if (name === "self") {
    return selfRead(ctx, read);
  }

  if (name === "Self") {
    return selfTypeRead(ctx, read);
  }
  const key = nodeKey(ctx.file.path, read);
  const declared = localNamed(ctx, read, name);
  if (declared !== null) {
    return declared.map((one) => {
      ctx.db.add("binds", [key, one.key]);
      return { kind: one.kind, declaration: one.key };
    });
  }

  const outcomes = ctx.places
    .readersAt(read)
    .flatMap((reader) => ctx.paths.lookUp(reader, reader.module, name))
    .map((found) => emitFound(ctx, key, found));
  return outcomes.length > 0
    ? uniqueOutcomes(outcomes)
    : [{ kind: "unresolved", reason: "nothing in scope declares it" }];
}

function emitFound(
  ctx: RustFactContext,
  key: string,
  found: Found,
): ReadOutcome {
  if (found.kind === "outside") {
    importOutside(ctx, key, found.module, found.name);
    return {
      kind: "outside",
      module: found.module,
      dependency: found.dependency,
    };
  }
  ctx.db.add("binds", [key, found.key]);
  return { kind: found.kind, declaration: found.key };
}

/**
 * States which `use` a macro's name comes from, and says whether one
 * does. An item, a local or a module can have the same name as a macro,
 * so only a `use` is read.
 */
export function emitMacroName(
  ctx: RustFactContext,
  written: RustNode,
): boolean {
  const name = written.text;
  const inBlock = (blockNamed(ctx, written, name) ?? []).filter(
    ({ kind }) => kind === "use",
  );
  const inModule = ctx.places
    .readersAt(written)
    .flatMap((reader) => ctx.paths.usesNamed(reader, reader.module, name));
  const found = inBlock.length > 0 ? inBlock : inModule;
  for (const { key } of found) {
    ctx.db.add("binds", [nodeKey(ctx.file.path, written), key]);
  }
  return found.length > 0;
}

const KEYWORD_SEGMENTS: ReadonlySet<string> = new Set([
  "crate",
  "self",
  "super",
]);

/**
 * States what a path such as `db::users::find` or `axum::routing::get`
 * refers to. A segment that is a module imports it, an outside crate's
 * segments import its path, and every segment after the first reads its
 * name off the one before it. A path into an outside crate imports its
 * last name too, the way a `use` of it would, so a type alias or a
 * constant written as the path comes from the crate as well.
 */
export function emitPathRead(
  ctx: RustFactContext,
  top: RustNode,
): ReadOutcome[] {
  const outcomes = pathOutcomes(ctx, top);
  const name = pathSegments(top).segments.at(-1);
  for (const outcome of outcomes) {
    if (outcome.kind === "outside" && name !== undefined) {
      importOutside(ctx, nodeKey(ctx.file.path, top), outcome.module, name);
    }
  }
  return outcomes;
}

function pathOutcomes(ctx: RustFactContext, top: RustNode): ReadOutcome[] {
  const { segments, nodes, absolute } = pathSegments(top);
  const [first] = segments;
  const firstNode = nodes[0];
  if (
    first === undefined ||
    firstNode === undefined ||
    nodes.length !== segments.length
  ) {
    return [{ kind: "unresolved", reason: "the path has no name" }];
  }

  if (nodes.some((node) => node.type === "bracketed_type")) {
    return [
      {
        kind: "unresolved",
        reason: "a qualified path such as <T as Trait>::f",
      },
    ];
  }
  const keys = nodes.map((node, index) =>
    nodeKey(ctx.file.path, index === nodes.length - 1 ? top : node),
  );
  for (let index = 1; index < nodes.length; index += 1) {
    ctx.db.add("readsProperty", [
      keys[index] ?? "",
      keys[index - 1] ?? "",
      segments[index] ?? "",
    ]);
  }

  const prefix = segments.slice(0, -1);
  if (KEYWORD_SEGMENTS.has(first)) {
    return emitPrefixes(ctx, top, [{ segments: [first], absolute }], keys);
  }
  const firstOutcomes = emitNameRead(ctx, firstNode, first);
  const declared = localNamed(ctx, firstNode, first);
  const starts: Start[] =
    declared === null && first !== "Self"
      ? [{ segments: [first], absolute }]
      : (declared ?? []).flatMap((one) =>
          one.kind === "use"
            ? [{ segments: one.use.segments, absolute: one.use.absolute }]
            : [],
        );
  const fromPrefix = emitPrefixes(ctx, top, starts, keys);
  const known = fromPrefix.filter((outcome) => outcome.kind !== "unresolved");
  if (known.length > 0) {
    return known;
  }
  const outside = firstOutcomes.flatMap((outcome) =>
    outcome.kind === "outside" ? [outcome] : [],
  );
  if (outside.length > 0) {
    return outside.map((outcome) =>
      emitOutsideNamespace(ctx, outcome, [first, ...prefix.slice(1)], keys),
    );
  }
  const members = firstOutcomes
    .filter((outcome) => outcome.kind !== "unresolved")
    .map(() => ({ kind: "member" }) as const);
  if (members.length > 0) {
    return uniqueOutcomes(members);
  }
  // The prefix's reason, such as a module file that is missing, says more than the first name's.
  return uniqueOutcomes(fromPrefix.length > 0 ? fromPrefix : firstOutcomes);
}

/** Where a path starts: its first segment, or the path of the block `use` that binds it. */
type Start = Pick<WrittenUse, "segments" | "absolute">;

/** A path whose first segment is an outside crate's name, such as `Vec` in `Vec::new`, reads each later segment off that name's path. */
function emitOutsideNamespace(
  ctx: RustFactContext,
  first: Extract<ReadOutcome, { kind: "outside" }>,
  prefix: readonly string[],
  keys: readonly string[],
): ReadOutcome {
  for (let index = 0; index < prefix.length; index += 1) {
    const path = [first.module, ...prefix.slice(0, index + 1)].join("::");
    importOutside(ctx, keys[index] ?? "", path, "*");
  }
  return {
    kind: "outside",
    module: [first.module, ...prefix].join("::"),
    dependency: first.dependency,
  };
}

function uniqueOutcomes(outcomes: readonly ReadOutcome[]): ReadOutcome[] {
  const seen = new Set<string>();
  return outcomes.filter((outcome) => {
    const key = JSON.stringify(outcome, (name, value) =>
      name === "dependency" ? undefined : value,
    );
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

/**
 * Resolves each segment of a path's prefix in each module the code is
 * in, from each place the path can start, and states on the segment the
 * module or the outside path it is. Returns where the whole prefix leads.
 */
function emitPrefixes(
  ctx: RustFactContext,
  at: RustNode,
  starts: readonly Start[],
  keys: readonly string[],
): ReadOutcome[] {
  const { segments } = pathSegments(at);
  const outcomes: ReadOutcome[] = [];
  for (const reader of ctx.places.readersAt(at)) {
    for (const start of starts) {
      for (let index = 0; index < segments.length - 1; index += 1) {
        const written = {
          segments: [...start.segments, ...segments.slice(1, index + 1)],
          absolute: start.absolute,
          cfgTest: reader.testOnly,
          predicates: reader.predicates,
        };
        const targets = ctx.paths.resolve(written, reader.module);
        const last = index === segments.length - 2;
        for (const target of targets) {
          const found = emitSegment(ctx, reader, target, keys[index] ?? "");
          if (last) {
            outcomes.push(...found);
          }
        }
      }
    }
  }
  return uniqueOutcomes(outcomes);
}

/**
 * States on a segment of a path the module or the outside path it is,
 * and returns what the path is so far. A name a module re-exports with
 * `pub use` is followed, so `api::Client::new` reads `new` off the
 * outside path `api` re-exports.
 */
function emitSegment(
  ctx: RustFactContext,
  reader: Reader,
  target: OneUseTarget,
  key: string,
): ReadOutcome[] {
  const [name, ...more] = target.kind === "module" ? target.rest : [];
  if (target.kind === "module" && name === undefined) {
    ctx.db.add("imports", [
      key,
      viewSeenBy(target.module, reader.testOnly),
      "*",
    ]);
    return [{ kind: "member" }];
  }

  if (target.kind === "module") {
    const uses =
      more.length > 0
        ? []
        : ctx.paths.lookUp(reader, target.module, name ?? "");
    const through = uses.flatMap((found) =>
      found.kind === "use"
        ? ctx.paths
            .resolve(useFrom(reader, found.use), found.module)
            .filter((one) => one.kind !== "module" || one.rest.length === 0)
            .flatMap((one) => emitSegment(ctx, reader, one, key))
        : [],
    );
    const modules =
      uses.length > 0 || more.length > 0
        ? []
        : ctx.paths.globbedModules(reader, target.module, name ?? "");
    for (const module of modules) {
      ctx.db.add("imports", [key, viewSeenBy(module, reader.testOnly), "*"]);
    }
    return through.length > 0 ? through : [{ kind: "member" }];
  }
  const path = outsidePath(target);
  if (path === null) {
    return [{ kind: "unresolved", reason: unresolvedReason(target) }];
  }
  importOutside(ctx, key, path, "*");
  const dependency = target.kind === "external" ? target.dependency : null;
  return [{ kind: "outside", module: path, dependency }];
}

function unresolvedReason(target: OneUseTarget): string {
  if (target.kind === "missingModule") {
    return `the module ${target.declaration.path.join("::")} was not read: ${target.declaration.reason}`;
  }

  if (target.kind === "local") {
    return `the package ${target.package.name} has no library crate`;
  }
  return target.kind === "unlisted"
    ? `${target.name} is no module, item or crate in reach`
    : "the path leads nowhere";
}

/** One write to a local, in the order it is written. */
interface LocalWrite {
  readonly value: string | null;
  readonly node: RustNode | null;
  readonly at: RustNode;
  readonly direct: boolean;
  readonly narrows: boolean;
  /** The value a parameter or a pattern binding starts with, which other facts state. */
  readonly given: boolean;
}

interface LocalEntry {
  readonly name: string;
  readonly list: RustNode | null;
  readonly writes: LocalWrite[];
}

/** How a write to a local tells whether the local is read before it. */
export const NAME_READS: NameReads<RustNode> = {
  nameTypes: new Set(["identifier"]),
  laterBodies: new Set(["closure_expression", "function_item"]),
  childrenOf: (node) => [...node.namedChildren],
  isRead: (node) => readRole(node) === "read" && !isPathSegment(node),
};

const CHAIN_READS: ChainReads<RustNode> = {
  nameTypes: new Set(["identifier"]),
  readFirst: (node) =>
    node.childForFieldName("function") ??
    node.childForFieldName("value") ??
    (node.type === "try_expression" || node.type === "await_expression"
      ? (node.namedChildren[0] ?? null)
      : null),
};

/** The node types of a value built where it is written. */
const CONSTRUCTIONS: ReadonlySet<string> = new Set([
  "call_expression",
  "struct_expression",
  "macro_invocation",
  "array_expression",
  "tuple_expression",
]);

/** The text of a value built where it is written, which two writes agree on when they build the same thing. */
export function constructionText(node: RustNode | null): string | null {
  return node !== null && CONSTRUCTIONS.has(node.type) ? node.text : null;
}

/**
 * The writes to each local, settled once a file is walked with the
 * policy in @suss/resolution. The Go, Python, Ruby and TypeScript
 * adapters each settle theirs with their own copy of this.
 */
export class LocalWrites {
  private readonly byKey = new Map<string, LocalEntry>();

  /** A `let` with a value, or an assignment, written at `at` in the block `list`. */
  write(
    key: string,
    name: string,
    write: {
      value: RustNode | null;
      at: RustNode;
      list: RustNode | null;
      file: string;
    },
  ): void {
    const { value, at, list } = write;
    const entry = this.entry(key, name, list);
    entry.writes.push({
      value: value === null ? null : valueKeyOf(write.file, value),
      node: value,
      at,
      direct: entry.list !== null && at.parent === entry.list,
      narrows:
        value !== null &&
        value.type === "call_expression" &&
        startsAtName(value, name, CHAIN_READS),
      given: false,
    });
  }

  /** A parameter or a pattern binding, whose first value other facts state. */
  given(key: string, name: string, at: RustNode, list: RustNode | null): void {
    this.entry(key, name, list).writes.unshift({
      value: null,
      node: null,
      at,
      direct: false,
      narrows: false,
      given: true,
    });
  }

  private entry(key: string, name: string, list: RustNode | null): LocalEntry {
    const existing = this.byKey.get(key);
    if (existing !== undefined) {
      return existing;
    }
    const created: LocalEntry = { name, list, writes: [] };
    this.byKey.set(key, created);
    return created;
  }

  emit(db: Database): void {
    for (const [key, entry] of this.byKey) {
      if (entry.writes.some((write) => !write.given)) {
        emitWrites(db, key, entry);
      }
    }
  }
}

function describeWrite(write: LocalWrite, name: string): NameWrite {
  const node = write.node;
  return {
    value: write.given ? name : write.value,
    placeholder: node?.text === "None",
    construction: constructionText(node),
    narrowsName: write.narrows,
  };
}

function emitWrites(db: Database, key: string, entry: LocalEntry): void {
  const { writes } = entry;
  const [only] = writes;
  if (writes.length === 1 && only !== undefined) {
    if (only.value !== null) {
      db.add("binds", [key, only.value]);
    }
    return;
  }
  const given = writes.some((write) => write.given);
  const ordered =
    !given &&
    entry.list !== null &&
    writesRunInOrder(entry.list, entry.name, writes, NAME_READS);
  const settled = given
    ? null
    : valueLeftByWrites(
        writes.map((write) => describeWrite(write, entry.name)),
        ordered,
      );
  if (settled !== null) {
    db.add("endsHolding", [key, settled]);
    return;
  }

  if (given) {
    emitSetAgain(db, key, writes);
  }
  emitCandidates(db, key, writes);
}

/** Each value a parameter is set to in its function. One that narrows it counts, `router = router.layer(auth)`, since the links are on the way. */
function emitSetAgain(
  db: Database,
  key: string,
  writes: readonly LocalWrite[],
): void {
  for (const { value } of writes) {
    if (value !== null) {
      db.add("setAgain", [key, value]);
    }
  }
}

/**
 * Each value a write put in a local the writes leave unsettled. A write
 * stating no value of its own is `writesUnstated`, and when every write
 * stated one, `writesAllStated` lets a reader take each of them.
 */
function emitCandidates(
  db: Database,
  key: string,
  writes: readonly LocalWrite[],
): void {
  let unstated = false;
  let stated = 0;
  for (const write of writes) {
    if (write.value === null) {
      unstated = true;
      if (!write.given) {
        db.add("writesUnstated", [key]);
      }
      continue;
    }

    if (!write.narrows) {
      db.add("mayHold", [key, write.value]);
      stated += 1;
    }
  }

  if (!unstated && stated > 0) {
    db.add("writesAllStated", [key]);
  }
}
