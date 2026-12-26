/**
 * Runs a pack over one language's facts: route tables over every file at
 * once, the declared discovery patterns in each file, and the request,
 * invocation and read hooks at each site of a body. What a route, a
 * request or an effect becomes in a summary is left to the readers that
 * build units, so the runner hands back what the pack read.
 *
 * An adapter says how its language keys a node and which nodes are calls
 * and reads, and gets the runner back. A hook that throws finds nothing,
 * and the failure goes on its pack's tally.
 */

import {
  packRecognizers,
  runPackHook,
  runPackRecognizer,
} from "@suss/extractor";

import { discoverDeclared } from "./discovery.js";
import { factCallOps, factReadOps } from "./factOps.js";
import { composeAppRoutes } from "./routeTable.js";

import type { Effect } from "@suss/behavioral-ir";
import type {
  CallOps,
  DeclaredDiscoveryPattern,
  FactSource,
  InvocationRecognizer,
  ModuleOps,
  PackTally,
  ReadOps,
  RequestClaim,
  RequestRecognizer,
} from "@suss/extractor";
import type { DeclaredUnit } from "./discovery.js";
import type { RouteSet, RouteTableDeclaration } from "./routeTable.js";

/** One route table a pack declares. */
export interface DeclaredRoutePattern {
  readonly table: RouteTableDeclaration;
}

/** What a pack says about its library that reads the same in every language the runner runs over. */
export interface DeclaredPack {
  name: string;
  /** Part of the cache key. Bump it on any change to what the pack reads. */
  version?: string;
  /** Wire protocol for the boundary bindings the pack's units get, such as "http". */
  protocol: string;
  /** The routes the library serves, each table read over every file of the run. */
  routes?: readonly DeclaredRoutePattern[];
  /** Patterns every adapter reads the same way, through the module ops over its facts. */
  declaredDiscovery?: readonly DeclaredDiscoveryPattern[];
  /** The requests the library sends, as `requestRecognizersOf` compiles them. */
  requestRecognizers?: readonly RequestRecognizer[];
  /** The hooks `pack()` compiles for the walk over calls. */
  invocationRecognizers?: readonly InvocationRecognizer[];
  /** The hooks `pack()` compiles for the walk over reads, which visits calls too. */
  accessRecognizers?: readonly InvocationRecognizer[];
}

/** A file of the run as the runner reads it, with the path a person sees. */
export interface PackFile<File> {
  readonly parsed: File;
  readonly displayPath: string;
}

/** What the runner asks of a language. */
export interface PackLanguage<File, Node, Db> {
  readonly moduleOps: (file: File, db: Db) => ModuleOps;
  readonly source: (db: Db) => FactSource;
  /** The key the facts give a node of a file. */
  readonly keyOf: (file: string, node: Node) => string;
  readonly lineOf: (node: Node) => number;
  readonly isCall: (node: Node) => boolean;
  /** Whether a read can be written as the node: an index, a member or a call. */
  readonly isReadSite: (node: Node) => boolean;
}

/** What one route table read over the run. */
export interface PackRouteSet<Pack> {
  readonly pack: Pack;
  readonly pattern: DeclaredRoutePattern;
  readonly set: RouteSet;
}

/** A unit a declared discovery pattern found, with the pack that declared it. */
export interface PackUnit<Pack> {
  readonly pack: Pack;
  readonly unit: DeclaredUnit;
}

/** The requests one pack's hook read at a call. */
export interface PackRequestRead<Pack> {
  readonly pack: Pack;
  readonly hook: RequestRecognizer;
  readonly claims: readonly RequestClaim[];
}

/** Each pack's tally for the run, by pack name, where a hook's failures are counted. */
export type PackTallies = ReadonlyMap<string, PackTally>;

export interface PackRunner<Pack, File, Node, Db> {
  /**
   * Each route table the packs declare, read over every file of the run
   * at once, since a router built in one file can be handed to a function
   * in another that registers its routes.
   */
  routeSets(
    files: readonly PackFile<File>[],
    packs: readonly Pack[],
    db: Db,
    tallies?: PackTallies,
  ): PackRouteSet<Pack>[];
  /** The units the packs' declared discovery patterns find in one file. */
  declaredUnits(
    file: PackFile<File>,
    packs: readonly Pack[],
    db: Db,
    tallies?: PackTallies,
  ): PackUnit<Pack>[];
  /** The requests the packs' request hooks read at a call. */
  requestsAt(
    call: Node,
    file: string,
    packs: readonly Pack[],
    db: Db,
    tallies?: PackTallies,
  ): PackRequestRead<Pack>[];
  /**
   * The effects the packs' invocation and read hooks make at one site. An
   * invocation hook runs at a call, and a read hook at any site, since a
   * getter such as `os.Getenv("PORT")` is a call that reads.
   */
  effectsAt(
    site: Node,
    file: string,
    packs: readonly Pack[],
    db: Db,
    tallies?: PackTallies,
  ): Effect[];
}

/** The ops a hook asks of one site, each built the first time it is asked for. */
interface SiteContext {
  readonly read: ReadOps;
  readonly ops: CallOps | null;
}

function siteContext(
  key: string,
  isCall: boolean,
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
        ops = isCall ? factCallOps(key, source) : null;
      }
      return ops;
    },
  };
}

/** The runner for one language. */
export function packRunner<
  Pack extends DeclaredPack,
  File extends { readonly path: string },
  Node,
  Db,
>(language: PackLanguage<File, Node, Db>): PackRunner<Pack, File, Node, Db> {
  return {
    routeSets: (files, packs, db, tallies) => {
      const patterns = packs.flatMap((pack) =>
        (pack.routes ?? []).map((pattern) => ({ pack, pattern })),
      );
      if (patterns.length === 0) {
        return [];
      }
      const sources = files.map((file) => ({
        module: language.moduleOps(file.parsed, db),
        displayPath: file.displayPath,
      }));
      // A table reads every file at once, so a failure says the first.
      const file = files[0]?.parsed.path ?? "";
      return patterns.flatMap(({ pack, pattern }) =>
        runPackHook(
          tallies?.get(pack.name),
          { pack: pack.name, hook: "routes", file },
          () => [
            { pack, pattern, set: composeAppRoutes(pattern.table, sources) },
          ],
          [],
        ),
      );
    },
    declaredUnits: (file, packs, db, tallies) => {
      let module: ModuleOps | null = null;
      return packs.flatMap((pack) =>
        (pack.declaredDiscovery ?? []).flatMap((pattern) => {
          module ??= language.moduleOps(file.parsed, db);
          const inModule = module;
          return runPackHook(
            tallies?.get(pack.name),
            { pack: pack.name, hook: "discovery", file: file.parsed.path },
            () => discoverDeclared(pattern.match, pattern.kind, inModule),
            [],
          ).map((unit) => ({ pack, unit }));
        }),
      );
    },
    requestsAt: (call, file, packs, db, tallies) => {
      const hooks = packs.flatMap((pack) =>
        (pack.requestRecognizers ?? []).map((hook) => ({ pack, hook })),
      );
      const ops =
        hooks.length === 0 || !language.isCall(call)
          ? null
          : factCallOps(language.keyOf(file, call), language.source(db));
      if (ops === null) {
        return [];
      }
      const line = language.lineOf(call);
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
    },
    effectsAt: (site, file, packs, db, tallies) => {
      const isCall = language.isCall(site);
      const hooks = packRecognizers(packs, tallies).filter(
        (hook) => isCall || hook.hook === "accessRecognizers",
      );
      if (hooks.length === 0 || !language.isReadSite(site)) {
        return [];
      }
      const context = siteContext(
        language.keyOf(file, site),
        isCall,
        language.source(db),
      );
      const at = { file, line: language.lineOf(site) };
      return hooks.flatMap(
        (hook) => runPackRecognizer(hook, at, site, context) ?? [],
      );
    },
  };
}

/**
 * Every node under `root` that passes `keep`, `root` included, in source
 * order. `childrenOf` says which children to look in, so a walk leaves
 * out a nested function by not giving it.
 */
export function nodesUnder<Node>(
  root: Node,
  keep: (node: Node) => boolean,
  childrenOf: (node: Node) => readonly Node[],
): Node[] {
  const found: Node[] = [];
  const visit = (node: Node): void => {
    if (keep(node)) {
      found.push(node);
    }
    for (const child of childrenOf(node)) {
      visit(child);
    }
  };
  visit(root);
  return found;
}
