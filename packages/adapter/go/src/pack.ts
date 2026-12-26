/**
 * The contract a Go pack is written against, and the runner that reads a
 * pack declared with `@suss/recognize` over Go's facts: route tables over
 * every file at once, the declared discovery patterns in each file, and
 * the request, invocation and read hooks at each site of a body. What a
 * route, a request or an effect becomes in a summary is left to the
 * readers that build units, so the runner hands back what the pack read.
 *
 * A pack is plain data: it describes what a library defines, and nothing
 * a project chose. The README's pack runner section says which hook runs
 * at which site.
 */

import {
  packRecognizers,
  runPackHook,
  runPackRecognizer,
} from "@suss/extractor";
import { composeAppRoutes, discoverDeclared } from "@suss/recognize";
import { factCallOps, factModuleOps, factReadOps } from "@suss/recognize/ops";

import { factSourceOf } from "./factSource.js";
import { nodeKey, specsOf } from "./facts/names.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  CallOps,
  CallScope,
  DeclaredDiscoveryPattern,
  FactSource,
  InvocationRecognizer,
  ModuleOps,
  PackTally,
  ReadOps,
  RequestClaim,
  RequestRecognizer,
} from "@suss/extractor";
import type {
  DeclaredUnit,
  RouteSet,
  RouteTableDeclaration,
} from "@suss/recognize";
import type { GoParsedFile } from "./facts/modules.js";
import type { GoNode } from "./parser.js";

export interface GoPack {
  name: string;
  /** Part of the cache key. Bump it on any change to what the pack reads. */
  version?: string;
  /** Wire protocol for the boundary bindings the pack's units get, such as "http". */
  protocol: string;
  /** The routes the library serves, each table read over every file of the run. */
  routes?: readonly GoRoutePattern[];
  /** Patterns every adapter reads the same way, through the module ops over this adapter's facts. */
  declaredDiscovery?: readonly DeclaredDiscoveryPattern[];
  /** The requests the library sends, as `requestRecognizersOf` compiles them. */
  requestRecognizers?: readonly RequestRecognizer[];
  /** The hooks `pack()` compiles for the walk over calls. */
  invocationRecognizers?: readonly InvocationRecognizer[];
  /** The hooks `pack()` compiles for the walk over reads, which visits calls too. */
  accessRecognizers?: readonly InvocationRecognizer[];
}

/** One route table a pack declares. */
export interface GoRoutePattern {
  readonly table: RouteTableDeclaration;
}

/** A file of the run as the runner reads it, with the path a person sees. */
export interface GoPackFile {
  readonly parsed: GoParsedFile;
  readonly displayPath: string;
}

/** Function bodies run when they are called, so their calls are not the package body's. */
const DEFERRED_BODIES: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
  "func_literal",
]);

/** A nested function's sites belong to the unit it becomes, so a body's walk stops at one. */
const NESTED_BODIES: ReadonlySet<string> = new Set(["func_literal"]);

/** The nodes a read can be at: an index, a member and a call. */
const READ_SITES: ReadonlySet<string> = new Set([
  "index_expression",
  "selector_expression",
  "call_expression",
]);

/** Every node under `root` that passes `keep`, in source order, not going into a node `stop` says to skip. */
function nodesUnder(
  root: GoNode,
  keep: (node: GoNode) => boolean,
  stop: (node: GoNode) => boolean,
): GoNode[] {
  const found: GoNode[] = [];
  const visit = (node: GoNode): void => {
    if (keep(node)) {
      found.push(node);
    }
    for (const child of node.namedChildren) {
      if (!stop(child)) {
        visit(child);
      }
    }
  };
  visit(root);
  return found;
}

/**
 * The file as the declared patterns ask about it. Go keys a package's
 * exports on its directory, so the file's exports are the package-level
 * names it declares itself.
 */
export function goModuleOps(file: GoParsedFile, db: Database): ModuleOps {
  const source = factSourceOf(db);
  return factModuleOps(file.path, source, {
    calls: (scope) => callsWritten(file, source, scope),
    exports: () => {
      const declared = namesDeclaredAtTop(file.root);
      return db
        .lookup("exportsAs", 0, file.packageDir)
        .map((row) => ({ name: String(row[1]), key: String(row[2]) }))
        .filter((member) => declared.has(member.name));
    },
    importedWhole: (modules) => importedWholeIn(file, db, modules),
    mentions: (word) => file.root.text.includes(word),
  });
}

const SPEC_DECLARATIONS: ReadonlySet<string> = new Set([
  "var_declaration",
  "const_declaration",
  "type_declaration",
]);

/**
 * The package-level names a file declares. An export is keyed by its
 * value, which for `var Kept = other` is a name with no node in any
 * file, so the file is told by the names it declares.
 */
function namesDeclaredAtTop(root: GoNode): Set<string> {
  const declared = new Set<string>();
  for (const child of root.namedChildren) {
    if (child.type === "function_declaration") {
      const name = child.childForFieldName("name");
      if (name !== null) {
        declared.add(name.text);
      }
      continue;
    }

    if (!SPEC_DECLARATIONS.has(child.type)) {
      continue;
    }

    for (const spec of specsOf(child)) {
      for (const name of spec.childrenForFieldName("name")) {
        declared.add(name.text);
      }
    }
  }
  return declared;
}

/** The names the file's imports bind to one of the import paths. */
function importedWholeIn(
  file: GoParsedFile,
  db: Database,
  modules: readonly string[],
): Set<string> {
  const prefix = `${file.path}#`;
  return new Set(
    modules.flatMap((module) =>
      db
        .lookup("imports", 1, module)
        .map((row) => String(row[0]))
        .filter((key) => key.startsWith(prefix))
        .map((key) => key.slice(prefix.length)),
    ),
  );
}

/** The calls the package body runs outside every function, or every call in the file for `file`. */
function callsWritten(
  file: GoParsedFile,
  source: FactSource,
  scope: CallScope,
): CallOps[] {
  const stop =
    scope === "moduleBody"
      ? (node: GoNode) => DEFERRED_BODIES.has(node.type)
      : () => false;
  return nodesUnder(
    file.root,
    (node) => node.type === "call_expression",
    stop,
  ).flatMap((call) => factCallOps(nodeKey(file.path, call), source) ?? []);
}

/** What one route table read over the run. */
export interface GoRouteSet {
  readonly pack: GoPack;
  readonly pattern: GoRoutePattern;
  readonly set: RouteSet;
}

/**
 * Each route table the packs declare, read over every file of the run
 * at once, since a router built in one file can be handed to a function
 * in another that registers its routes.
 */
export function goRouteSets(
  files: readonly GoPackFile[],
  packs: readonly GoPack[],
  db: Database,
): GoRouteSet[] {
  const patterns = packs.flatMap((pack) =>
    (pack.routes ?? []).map((pattern) => ({ pack, pattern })),
  );
  if (patterns.length === 0) {
    return [];
  }
  const sources = files.map((file) => ({
    module: goModuleOps(file.parsed, db),
    displayPath: file.displayPath,
  }));
  const tests = new Set(
    files
      .filter(({ parsed }) => parsed.testCode !== null)
      .map(({ parsed }) => parsed.path),
  );
  const inTestCode = (call: CallOps): boolean => tests.has(call.file?.() ?? "");
  return patterns.map(({ pack, pattern }) => ({
    pack,
    pattern,
    set: composeAppRoutes(pattern.table, sources, { inTestCode }),
  }));
}

/** A unit a declared discovery pattern found, with the pack that declared it. */
export interface GoDeclaredUnit {
  readonly pack: GoPack;
  readonly unit: DeclaredUnit;
}

/** The units the packs' declared discovery patterns find in one file. A pattern that throws finds nothing, and the failure goes on its pack's tally. */
export function goDeclaredUnits(
  file: GoPackFile,
  packs: readonly GoPack[],
  db: Database,
  tallies?: ReadonlyMap<string, PackTally>,
): GoDeclaredUnit[] {
  let module: ModuleOps | null = null;
  return packs.flatMap((pack) =>
    (pack.declaredDiscovery ?? []).flatMap((pattern) => {
      module ??= goModuleOps(file.parsed, db);
      const inModule = module;
      return runPackHook(
        tallies?.get(pack.name),
        { pack: pack.name, hook: "discovery", file: file.parsed.path },
        () => discoverDeclared(pattern.match, pattern.kind, inModule),
        [],
      ).map((unit) => ({ pack, unit }));
    }),
  );
}

/** The requests one pack's hook read at a call. */
export interface GoRequestRead {
  readonly pack: GoPack;
  readonly hook: RequestRecognizer;
  readonly claims: readonly RequestClaim[];
}

/** The requests the packs' request hooks read at a call. A hook that throws reads none, and the failure goes on its pack's tally. */
export function goRequestsAt(
  call: GoNode,
  file: string,
  packs: readonly GoPack[],
  db: Database,
  tallies?: ReadonlyMap<string, PackTally>,
): GoRequestRead[] {
  const hooks = packs.flatMap((pack) =>
    (pack.requestRecognizers ?? []).map((hook) => ({ pack, hook })),
  );
  const ops =
    hooks.length === 0 || call.type !== "call_expression"
      ? null
      : factCallOps(nodeKey(file, call), factSourceOf(db));
  if (ops === null) {
    return [];
  }
  const line = call.startPosition.row + 1;
  return hooks.flatMap(({ pack, hook }) => {
    const claims = runPackHook(
      tallies?.get(pack.name),
      { pack: pack.name, hook: "requestRecognizers", file, line },
      () => hook(call, { ops }),
      null,
    );
    return claims === null || claims.length === 0
      ? []
      : [{ pack, hook, claims }];
  });
}

/** The sites under `root` a pack's invocation and read hooks run at, in source order. `root` itself is not one; a nested function's sites are its own. */
export function goReadSites(root: GoNode): GoNode[] {
  return nodesUnder(
    root,
    (node) => node !== root && READ_SITES.has(node.type),
    (node) => NESTED_BODIES.has(node.type),
  );
}

/** The ops a hook asks of one site, each built the first time it is asked for. */
interface SiteContext {
  readonly read: ReadOps;
  readonly ops: CallOps | null;
}

function siteContext(
  key: string,
  site: GoNode,
  source: FactSource,
): SiteContext {
  let read: ReadOps | undefined;
  let ops: CallOps | null | undefined;
  return {
    get read() {
      read ??= factReadOps(key, source);
      return read;
    },
    get ops() {
      if (ops === undefined) {
        ops = site.type === "call_expression" ? factCallOps(key, source) : null;
      }
      return ops;
    },
  };
}

/**
 * The effects the packs' invocation and read hooks make at one site.
 * An invocation hook runs at a call, and a read hook at any site, since
 * a getter such as `os.Getenv("PORT")` is a call that reads.
 */
export function goDeclaredEffectsAt(
  site: GoNode,
  file: string,
  packs: readonly GoPack[],
  db: Database,
  tallies?: ReadonlyMap<string, PackTally>,
): Effect[] {
  const hooks = packRecognizers(packs, tallies).filter(
    (hook) =>
      site.type === "call_expression" || hook.hook === "accessRecognizers",
  );
  if (hooks.length === 0 || !READ_SITES.has(site.type)) {
    return [];
  }
  const context = siteContext(nodeKey(file, site), site, factSourceOf(db));
  const at = { file, line: site.startPosition.row + 1 };
  return hooks.flatMap(
    (hook) => runPackRecognizer(hook, at, site, context) ?? [],
  );
}
