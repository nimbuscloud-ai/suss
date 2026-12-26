/**
 * The contract a Rust pack is written against, and the shared pack
 * runner over Rust's facts: route tables over every file at once, the
 * declared discovery patterns in each file, and the request, invocation
 * and read hooks at each site of a body. What a route, a request or an
 * effect becomes in a summary is left to the readers that build units,
 * so the runner hands back what the pack read.
 *
 * A pack is plain data: it describes what a library defines, and nothing
 * a project chose. DESIGN.md says which hook runs at which site, and how
 * a table spells a Rust path.
 */

import {
  calleeKeyOf,
  factCallOps,
  factModuleOps,
  nameOriginsOf,
  nodesUnder,
  packRunner,
} from "@suss/recognize/ops";
import { askResolution, inSourceOrder, spanOfKey } from "@suss/resolution";

import { boundRootsOf, factSourceOf, rustNodeAt } from "./factSource.js";
import { fileLine, fileStart, nodeKey } from "./facts/keys.js";
import { inTestOnlyItem, valuesIn } from "./facts/values.js";
import { attributedItem, attributesIn } from "./macros/attributes.js";
import { macroPathOf } from "./macros/forms.js";
import { boundName, usePathsOf } from "./modules.js";
import { macroReading } from "./values/macros.js";
import { responseRows } from "./values/responses.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type { CallScope, ModuleOps, OtherMethods } from "@suss/extractor";
import type {
  DeclaredPack,
  DeclaredRoutePattern,
  PackFile,
  PackRequestRead,
  PackRouteSet,
  PackTallies,
  PackUnit,
} from "@suss/recognize/ops";
import type { PackWords, UnwrapsByName } from "@suss/resolution";
import type { Row } from "@suss/values";
import type { RustParsedFile } from "./facts/names.js";
import type { MacroDeclaration, MacroReading } from "./macros/forms.js";
import type { RustNode } from "./parser.js";
import type { RustExtractor } from "./routes/extractors.js";
import type { RustResponseWords } from "./values/responses.js";

export interface RustPack extends DeclaredPack {
  /** Functions the library exports that hand back the argument at `argument`, as `tokio::sync::Mutex`'s `new` does. */
  readonly transparentWrappers?: readonly UnwrapsByName[];
  /** Methods the library offers that hand back what they are called on, as anyhow's `context` does. */
  readonly returnsReceiver?: readonly string[];
  /** How the tokens of the library's macros are read. `emitRustFacts` takes these before the pack runs. */
  readonly macros?: readonly MacroDeclaration[];
  /** The library's macros that return an error from the function they are called in, as anyhow's `bail!` does. */
  readonly errorReturns?: readonly ErrorReturningMacro[];
  /** What the library sends as a response, for a web framework. */
  readonly responses?: RustResponseWords;
  /** The library's types that a handler's parameters take from the request. */
  readonly extractors?: readonly RustExtractor[];
  /** The links of a router whose handler gets every request no route takes, as axum's `fallback` does. */
  readonly fallbacks?: readonly string[];
  /** The methods a route serves beside its own, such as HEAD for GET. */
  readonly otherMethods?: OtherMethods;
}

/** A macro that returns an `Err` early. */
export interface ErrorReturningMacro {
  /** The paths it can be written as, `anyhow::bail`. */
  readonly path: readonly string[];
  /** The argument whose being true keeps the function going, as `ensure!(ok, ..)` returns unless `ok`. Unset always returns. */
  readonly unless?: number;
}

/**
 * When a macro call returns an error: every time, unless its condition is
 * true, or on a condition its tokens weren't read far enough to give. The
 * last is a branch with an unknown test, and never a return every time.
 */
export type ErrorReturn =
  | { readonly returns: "always" }
  | { readonly returns: "unless"; readonly condition: RustNode }
  | { readonly returns: "unreadCondition" };

/** What the packs say their libraries' calls give back, for `bindRustProject` to state. */
export function rustPackWords(packs: readonly RustPack[]): PackWords {
  return {
    unwrapsByName: packs.flatMap((pack) => pack.transparentWrappers ?? []),
    returnsReceiver: packs.flatMap((pack) => pack.returnsReceiver ?? []),
  };
}

/** What the calls of the packs' libraries give the value engine, for `bindRustProject` to hand on. */
export function rustPackRows(packs: readonly RustPack[]): Row[] {
  return packs.flatMap((pack) =>
    pack.responses === undefined ? [] : responseRows(pack.responses),
  );
}

/** One route table a pack declares. */
export type RustRoutePattern = DeclaredRoutePattern;

/** A file of the run as the runner reads it, with the path a person sees. */
export type RustPackFile = PackFile<RustParsedFile>;

/** What one route table read over the run. */
export type RustRouteSet = PackRouteSet<RustPack>;

/** A unit a declared discovery pattern found, with the pack that declared it. */
export type RustDeclaredUnit = PackUnit<RustPack>;

/** The requests one pack's hook read at a call. */
export type RustRequestRead = PackRequestRead<RustPack>;

/** Calls and macro calls, since a library can take a request or a query as either. */
const CALLS: ReadonlySet<string> = new Set([
  "call_expression",
  "macro_invocation",
]);

/** The nodes a read can be at: an index, a field and a call. */
const READ_SITES: ReadonlySet<string> = new Set([
  "index_expression",
  "field_expression",
  ...CALLS,
]);

/** The functions nested in a body, whose sites belong to the unit each becomes. */
const NESTED_BODIES: ReadonlySet<string> = new Set([
  "closure_expression",
  "async_block",
  "function_item",
]);

const CLASS_ITEMS: ReadonlySet<string> = new Set(["struct_item", "enum_item"]);

/** The expressions a macro's tokens were read as, in the forms that have any. */
const EXPRESSIONS_READ: {
  readonly [K in MacroReading["form"]]?: (
    reading: Extract<MacroReading, { form: K }>,
  ) => readonly RustNode[];
} = {
  argumentList: ({ call }) => valuesIn(call.childForFieldName("arguments")),
  list: ({ list }) => valuesIn(list),
};

/** A node's children, and for a macro call the expressions its tokens were read as. */
function childrenOf(node: RustNode): readonly RustNode[] {
  if (node.type !== "macro_invocation") {
    return node.namedChildren;
  }
  const reading = macroReading(node);
  const read = EXPRESSIONS_READ[reading.form] as
    | ((reading: MacroReading) => readonly RustNode[])
    | undefined;
  return read?.(reading) ?? [];
}

/** The calls of one file, in the order the source writes them. */
interface FileCalls {
  readonly all: readonly string[];
  /** The ones a `static` or a `const` runs, outside every function. */
  readonly moduleBody: readonly string[];
}

const NO_CALLS: FileCalls = { all: [], moduleBody: [] };

/** Kept by the trees that are bound, so binding another project starts it again. */
const callsByFile = new WeakMap<
  ReadonlyMap<string, RustNode>,
  ReadonlyMap<string, FileCalls>
>();

/**
 * Every call the facts state, by its file. The facts have the calls in a
 * macro's tokens too, which a walk of the file's own tree doesn't reach.
 * A struct literal and an attribute are stated as calls, and are left out
 * here. So is a call in a `#[cfg(test)]` module: nothing serves its routes.
 */
function callsIn(db: Database, file: string): FileCalls {
  const roots = boundRootsOf(db);
  let known = callsByFile.get(roots);
  if (known === undefined) {
    known = indexCalls(db);
    callsByFile.set(roots, known);
  }
  return known.get(file) ?? NO_CALLS;
}

function indexCalls(db: Database): ReadonlyMap<string, FileCalls> {
  const found = new Map<string, string[]>();
  for (const row of db.facts("call")) {
    const key = String(row[0]);
    const file = spanOfKey(key)?.file;
    if (file === undefined || db.lookup("decoratedWith", 1, key).length > 0) {
      continue;
    }

    const node = rustNodeAt(db, key);
    if (
      node !== null &&
      (node.type === "struct_expression" || inTestOnlyItem(node))
    ) {
      continue;
    }

    const inFile = found.get(file) ?? [];
    inFile.push(key);
    found.set(file, inFile);
  }
  return new Map(
    [...found].map(([file, keys]) => {
      const all = inSourceOrder(keys);
      return [
        file,
        {
          all,
          moduleBody: all.filter(
            (key) => db.lookup("makesCall", 1, key).length === 0,
          ),
        },
      ];
    }),
  );
}

/**
 * The names a file's calls are written with, to the name one of the
 * modules exports: `get` for `get(..)` and for `routing::get(..)`. A path
 * that makes a type is listed as the type, so `Router::new` is `Router`.
 * A method on a value isn't an imported name, and is left out. Where the
 * rest came from is asked in one question for the file.
 */
function importedNamesIn(
  file: RustParsedFile,
  db: Database,
  modules: readonly string[],
): Map<string, string> {
  const source = factSourceOf(db);
  const paths = callsIn(db, file.path).all.flatMap((call) => {
    const callee = calleeKeyOf(db, call);
    if (
      callee === null ||
      rustNodeAt(db, callee)?.type === "field_expression"
    ) {
      return [];
    }
    const made = source.constructedClass?.(callee) ?? null;
    const [type] = made === null ? [] : db.lookup("readsProperty", 0, callee);
    return [
      {
        written: source.textOf(callee),
        from: type === undefined ? callee : String(type[1]),
      },
    ];
  });
  askResolution(
    db,
    [...new Set(paths.map(({ from }) => from))],
    "wantedNameOrigin",
  );
  const names = new Map<string, string>();
  for (const { written, from } of paths) {
    const exported = names.has(written)
      ? null
      : exportedFrom(db, from, modules);
    if (exported !== null) {
      names.set(written, exported);
    }
  }
  return names;
}

/** The name one of the modules exports the value at the key under, or null for a value from anywhere else. */
function exportedFrom(
  db: Database,
  key: string,
  modules: readonly string[],
): string | null {
  for (const { module, name } of nameOriginsOf(db, key)) {
    // A path's segment is stated as the whole path it is, `axum::Router`.
    const path = name === "*" ? module : `${module}::${name}`;
    const at = path.lastIndexOf("::");
    if (at !== -1 && modules.includes(path.slice(0, at))) {
      return path.slice(at + 2);
    }
  }
  return null;
}

/** Whether the text has the word, or for a path such as `axum::routing`, each of its parts, since a `use` can write them apart. */
function writesWord(text: string, word: string): boolean {
  return word.split("::").every((part) => text.includes(part));
}

/** The file as the declared patterns ask about it. Its exports are the items it declares, private ones included. */
export function rustModuleOps(file: RustParsedFile, db: Database): ModuleOps {
  const source = factSourceOf(db);
  const text = file.root.text;
  return factModuleOps(file.path, source, {
    calls: (scope: CallScope) => {
      const calls = callsIn(db, file.path);
      return (scope === "moduleBody" ? calls.moduleBody : calls.all).flatMap(
        (call) => factCallOps(call, source) ?? [],
      );
    },
    exports: () => itemsDeclared(file),
    classes: () =>
      nodesUnder(
        file.root,
        (node) => CLASS_ITEMS.has(node.type),
        childrenOf,
      ).map((node) => nodeKey(file.path, node)),
    decorated: () =>
      nodesUnder(
        file.root,
        (node) =>
          node.type.endsWith("_item") &&
          db.lookup("decoratedWith", 0, nodeKey(file.path, node)).length > 0,
        childrenOf,
      ).map((node) => ({
        key: nodeKey(file.path, node),
        name: node.childForFieldName("name")?.text ?? null,
      })),
    importedNames: (modules) => importedNamesIn(file, db, modules),
    readingReceivers: (methods, of) => {
      if (of === "calls") {
        askReceivers(db, callsIn(db, file.path).all, methods);
      }
    },
    mentions: (word) => writesWord(text, word),
  });
}

/** The items a file's modules declare at their top level, by name. */
function itemsDeclared(file: RustParsedFile): { name: string; key: string }[] {
  const items = file.modules.flatMap((module) =>
    [...module.items].flatMap(([name, declared]) =>
      declared.map((item) => ({ name, key: nodeKey(file.path, item.node) })),
    ),
  );
  // A file can be a module of two crates, and declares its items once.
  return [...new Map(items.map((item) => [item.key, item])).values()];
}

/** Asks what the receivers of the calls to these methods were written as, in one question. */
function askReceivers(
  db: Database,
  calls: readonly string[],
  methods: ReadonlySet<string>,
): void {
  const receivers = calls.flatMap((call) => {
    const callee = calleeKeyOf(db, call);
    return callee === null
      ? []
      : db
          .lookup("readsProperty", 0, callee)
          .filter((row) => methods.has(String(row[2])))
          .map((row) => String(row[1]));
  });
  askResolution(db, [...new Set(receivers)], "wantedWritten");
}

const RUNNER = packRunner<RustPack, RustParsedFile, RustNode, Database>({
  moduleOps: rustModuleOps,
  source: factSourceOf,
  keyOf: nodeKey,
  lineOf: fileLine,
  isCall: (node) => CALLS.has(node.type),
  isReadSite: (node) => READ_SITES.has(node.type),
});

/** Each route table the packs declare, read over every file of the run at once. */
export function rustRouteSets(
  files: readonly RustPackFile[],
  packs: readonly RustPack[],
  db: Database,
  tallies?: PackTallies,
): RustRouteSet[] {
  return RUNNER.routeSets(files, packs, db, tallies);
}

/** The units the packs' declared discovery patterns find in one file. */
export function rustDeclaredUnits(
  file: RustPackFile,
  packs: readonly RustPack[],
  db: Database,
  tallies?: PackTallies,
): RustDeclaredUnit[] {
  return RUNNER.declaredUnits(file, packs, db, tallies);
}

/** The requests the packs' request hooks read at a call or a macro call. */
export function rustRequestsAt(
  call: RustNode,
  file: string,
  packs: readonly RustPack[],
  db: Database,
  tallies?: PackTallies,
): RustRequestRead[] {
  return RUNNER.requestsAt(call, file, packs, db, tallies);
}

/** The effects the packs' invocation and read hooks make at one site. */
export function rustDeclaredEffectsAt(
  site: RustNode,
  file: string,
  packs: readonly RustPack[],
  db: Database,
  tallies?: PackTallies,
): Effect[] {
  return RUNNER.effectsAt(site, file, packs, db, tallies);
}

/**
 * The sites under `root` a pack's hooks run at, in source order, the
 * ones in a macro's arguments included. `root` itself is not one, and
 * the sites of a closure or an `async` block in it are its own.
 */
export function rustReadSites(root: RustNode): RustNode[] {
  return nodesUnder(
    root,
    (node) => node !== root && READ_SITES.has(node.type),
    (node) =>
      childrenOf(node).filter((child) => !NESTED_BODIES.has(child.type)),
  );
}

/** The macros the project's files bring in or define for every file, whatever each file imports. */
interface SharedMacros {
  /** The names of the project's own `macro_rules!`. */
  readonly defined: ReadonlySet<string>;
  /** The crates an `extern crate` takes every macro of, with `#[macro_use]`. */
  readonly usedFrom: readonly string[];
}

const sharedMacros = new WeakMap<ReadonlyMap<string, RustNode>, SharedMacros>();

function sharedMacrosOf(db: Database): SharedMacros {
  const roots = boundRootsOf(db);
  let known = sharedMacros.get(roots);
  if (known === undefined) {
    const written = (type: string) =>
      [...roots.values()].flatMap((root) => root.descendantsOfType(type));
    known = {
      defined: new Set(written("macro_definition").flatMap(nameWritten)),
      usedFrom: written("attribute_item")
        .flatMap(macrosTakenFrom)
        .flatMap(nameWritten),
    };
    sharedMacros.set(roots, known);
  }
  return known;
}

const nameWritten = (item: RustNode): string[] => [
  item.childForFieldName("name")?.text ?? "",
];

/** The `extern crate` a `#[macro_use]` is written on. */
function macrosTakenFrom(attribute: RustNode): RustNode[] {
  const item = attributesIn(attribute).some(({ path }) => path === "macro_use")
    ? attributedItem(attribute)
    : null;
  return item?.type === "extern_crate_declaration" ? [item] : [];
}

/** The `use` declarations in scope at the macro: the ones in each block around it, out to its module. */
function usesInScope(macro: RustNode, root: RustNode | undefined): RustNode[] {
  const uses: RustNode[] = [];
  // A macro inside another's tokens was parsed again, so its place in the
  // file's own tree is found by where it starts.
  let at = root?.descendantForIndex(fileStart(macro)) ?? null;
  while (at !== null && at.type !== "mod_item") {
    uses.push(
      ...at.namedChildren.filter((child) => child.type === "use_declaration"),
    );
    at = at.parent;
  }
  return uses;
}

/**
 * The full paths a macro's name can lead to. A `use` that binds the first
 * name decides it, and the rules say where that came from, through the
 * project's own re-exports too. The project's own macro comes next, ahead
 * of a glob and `#[macro_use]`, the way Rust takes it.
 */
function macroPathsOf(macro: RustNode, file: string, db: Database): string[] {
  const written = macroPathOf(macro);
  const [first = "", ...rest] = written.split("::");
  const uses = usesInScope(macro, boundRootsOf(db).get(file)).flatMap(
    usePathsOf,
  );
  const named = uses.filter((use) => boundName(use) === first);
  if (named.length > 0) {
    return named
      .flatMap((use) => nameOriginsOf(db, nodeKey(file, use.node)))
      .map(({ module, name }) =>
        [module, ...(name === "*" ? [] : [name]), ...rest].join("::"),
      );
  }

  if (rest.length > 0) {
    return [written];
  }
  const { defined, usedFrom } = sharedMacrosOf(db);
  if (defined.has(first)) {
    return [];
  }
  const opened = uses
    .filter((use) => use.glob)
    .map((use) => use.segments.join("::"));
  return [...opened, ...usedFrom].map((module) => `${module}::${first}`);
}

/** When a macro call returns an error, by what the packs declare, or null for a macro no pack says returns one. */
export function rustErrorReturnAt(
  macro: RustNode,
  file: string,
  packs: readonly RustPack[],
  db: Database,
): ErrorReturn | null {
  const declared = packs.flatMap((pack) => pack.errorReturns ?? []);
  const paths = declared.length === 0 ? [] : macroPathsOf(macro, file, db);
  const found = declared.find(({ path }) =>
    path.some((one) => paths.includes(one)),
  );
  if (found === undefined) {
    return null;
  }

  if (found.unless === undefined) {
    return { returns: "always" };
  }
  const condition = childrenOf(macro)[found.unless];
  return condition === undefined
    ? { returns: "unreadCondition" }
    : { returns: "unless", condition };
}
