/**
 * The contract a Go pack is written against, and the shared pack runner
 * over Go's facts: route tables over every file at once, the declared
 * discovery patterns in each file, and the request, invocation and read
 * hooks at each site of a body. What a route, a request or an effect
 * becomes in a summary is left to the readers that build units, so the
 * runner hands back what the pack read.
 *
 * A pack is plain data: it describes what a library defines, and nothing
 * a project chose. The README's pack runner section says which hook runs
 * at which site.
 */

import {
  composeAppRoutes,
  type RouteSet,
  type RouteTableDeclaration,
} from "@suss/recognize";
import {
  factCallOps,
  factModuleOps,
  nodesUnder,
  packRunner,
} from "@suss/recognize/ops";
import { askResolution } from "@suss/resolution";

import { factSourceOf, goNodeAt } from "./factSource.js";
import { nodeKey, specsOf } from "./facts/names.js";
import { structFields } from "./fieldSets.js";
import { passesUnused } from "./functionUses.js";
import { handedValues } from "./handedValues.js";
import { libraryRouters } from "./libraryRouters.js";
import { goMounts } from "./mountReads.js";
import { packageVariables, withNamesSetAgain } from "./namesSetAgain.js";
import { nameUses } from "./nameUses.js";
import { once } from "./once.js";
import { goPathReaders } from "./pathReads.js";
import { goRouterFlow } from "./routerFlow.js";
import { withSpreadRead } from "./spreadArguments.js";
import { handlersBehind } from "./structHandlers.js";
import { throughCalls } from "./throughCalls.js";
import { whenUsed } from "./whenUsed.js";

import type { Effect } from "@suss/behavioral-ir";
import type { Database } from "@suss/datalog";
import type {
  CallOps,
  CallScope,
  ModuleOps,
  ProgramStarts,
} from "@suss/extractor";
import type {
  DeclaredPack,
  PackFile,
  PackRequestRead,
  PackTallies,
  PackUnit,
} from "@suss/recognize/ops";
import type { GoParsedFile } from "./facts/modules.js";
import type { StructFields } from "./fieldSets.js";
import type { GoHandlerWords, ValuesElsewhere } from "./handlerReads.js";
import type { GoSharedRouter, LibraryRouters } from "./libraryRouters.js";
import type { NamesSet, PackageVariables } from "./namesSetAgain.js";
import type { NameUses } from "./nameUses.js";
import type { GoNode } from "./parser.js";
import type { GoRouterFlow } from "./routerFlow.js";
import type { GoRouterTypes } from "./routerTypes.js";

export interface GoPack extends DeclaredPack {
  /** The routes the library serves, each table read over every file of the run. */
  routes?: readonly GoRoutePattern[];
}

/** One route table a pack declares. */
export interface GoRoutePattern extends GoHandlerWords {
  readonly table: RouteTableDeclaration;
  /** The router the library builds for the whole program. Unset leaves what is registered on one out. */
  readonly sharedRouter?: GoSharedRouter;
  /** The methods of the library's router that start a server with it, as gin's `Run` does. */
  readonly startsServer?: readonly string[];
}

/** A file of the run as the runner reads it, with the path a person sees. */
export type GoPackFile = PackFile<GoParsedFile>;

/** A unit a declared discovery pattern found, with the pack that declared it. */
export type GoDeclaredUnit = PackUnit<GoPack>;

/** The requests one pack's hook read at a call. */
export type GoRequestRead = PackRequestRead<GoPack>;

/** Function bodies run when they are called, so their calls are not the package body's. */
const DEFERRED_BODIES: ReadonlySet<string> = new Set([
  "function_declaration",
  "method_declaration",
  "func_literal",
]);

/** A nested function's sites belong to the unit it becomes, so a body's walk stops at one. */
const NESTED_BODIES: ReadonlySet<string> = new Set(["func_literal"]);

const NO_BODIES: ReadonlySet<string> = new Set();

/** The nodes a read can be at: an index, a member and a call. */
const READ_SITES: ReadonlySet<string> = new Set([
  "index_expression",
  "selector_expression",
  "call_expression",
]);

/** The children a walk goes into, less the ones of a type it stops at. */
function childrenOutside(
  stop: ReadonlySet<string>,
): (node: GoNode) => readonly GoNode[] {
  return (node) => node.namedChildren.filter((child) => !stop.has(child.type));
}

/**
 * The file as the declared patterns ask about it. Go keys a package's
 * exports on its directory, so the file's exports are the package-level
 * names it declares itself. With `names`, a call's receiver and
 * arguments are read as what a name was set to by then.
 */
export function goModuleOps(
  file: GoParsedFile,
  db: Database,
  names?: NamesSet,
  routers?: LibraryRouters,
): ModuleOps {
  const source = factSourceOf(db);
  // A route table asks for a file's calls many times over.
  const known = new Map<CallScope, CallOps[]>();
  return factModuleOps(file.path, source, {
    calls: (scope) => {
      const calls = known.get(scope) ?? [
        ...(routers?.madeIn(file.path) ?? []),
        ...callsWritten(file, db, scope).flatMap(({ ops, call }) => {
          if (names?.passesUnused({ node: call, file }) === true) {
            return [];
          }
          const read =
            names === undefined
              ? ops
              : withNamesSetAgain(ops, call, file, names, db);
          return [routers?.onShared(read, call, file.path) ?? read];
        }),
      ];
      known.set(scope, calls);
      return calls;
    },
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
  db: Database,
  scope: CallScope,
): { ops: CallOps; call: GoNode }[] {
  const source = factSourceOf(db);
  return nodesUnder(
    file.root,
    (node) => node.type === "call_expression",
    childrenOutside(scope === "moduleBody" ? DEFERRED_BODIES : NO_BODIES),
  ).flatMap((call) => {
    const ops = factCallOps(nodeKey(file.path, call), source);
    return ops === null
      ? []
      : [{ ops: withSpreadRead(ops, call, file.path, db), call }];
  });
}

/** What one route table read over the run. */
export interface GoRouteSet {
  readonly pack: GoPack;
  readonly pattern: GoRoutePattern;
  readonly set: RouteSet;
  readonly routerFlow: GoRouterFlow;
}

/** What reads a value given anywhere in the program. Every route table of a run shares one, since each indexes the files. */
export interface ProgramReaders extends Required<ValuesElsewhere> {
  readonly routers: LibraryRouters;
  readonly uses: () => NameUses;
  readonly variables: () => PackageVariables;
  readonly fields: StructFields;
  /** The type of any expression, with every table's routers counted. */
  readonly routerTypes: GoRouterTypes;
  /** What each table says about its library's servers. */
  readonly startsServer: readonly Pick<GoRoutePattern, "startsServer">[];
}

export function programReaders(
  files: readonly GoPackFile[],
  packs: readonly GoPack[],
  db: Database,
): ProgramReaders {
  const parsed = files.map((file) => file.parsed);
  const patterns = packs.flatMap(({ routes }) => routes ?? []);
  const uses = nameUses(parsed, db);
  const variables = once(() => packageVariables(parsed));
  const routers = libraryRouters(parsed, patterns, db);
  const fields = structFields(parsed, patterns, db, uses, variables);
  const handed = handedValues(files, db, variables);
  return {
    uses,
    variables,
    fields,
    routers,
    routerTypes: fields.types,
    startsServer: patterns,
    sharedRouter: routers.shared?.site ?? null,
    handed,
    behind: handlersBehind(fields, db),
    whenUsed: whenUsed(fields, uses, handed, variables, db),
  };
}

/** Reads all of a pack but its route tables, which ask for more about routers than the runner knows. */
const RUNNER = packRunner<GoPack, GoParsedFile, GoNode, Database>({
  moduleOps: (file, db) => goModuleOps(file, db),
  source: factSourceOf,
  keyOf: nodeKey,
  lineOf: (node) => node.startPosition.row + 1,
  isCall: (node) => node.type === "call_expression",
  isReadSite: (node) => READ_SITES.has(node.type),
});

/** Each route table the packs declare, read over every file of the run at once. */
export function goRouteSets(
  files: readonly GoPackFile[],
  packs: readonly GoPack[],
  db: Database,
  readers: ProgramReaders = programReaders(files, packs, db),
): GoRouteSet[] {
  const { uses, variables, fields, routers, ...elsewhere } = readers;
  const patterns = packs.flatMap((pack) =>
    (pack.routes ?? []).map((pattern) => ({ pack, pattern })),
  );
  if (patterns.length === 0) {
    return [];
  }
  const everyCall = (): readonly CallOps[] =>
    sources.flatMap(({ module }) => module.calls("file"));
  // One question about the whole program costs less than one for each file,
  // and Go has no replay cache that would charge each callee for the rest.
  const readingCallees = once(() => askCallees(everyCall(), db));
  const byPath = new Map(files.map(({ parsed }) => [parsed.path, parsed]));
  const fileOf = (site: string): GoParsedFile | undefined =>
    byPath.get(site.slice(0, site.lastIndexOf(":")));
  const { convertedTo } = fields.types;
  const isPassedUnused = passesUnused(uses, db);
  const sources = files.map((file) => ({
    module: goModuleOps(
      file.parsed,
      db,
      {
        passesUnused: isPassedUnused,
        variables: variables(),
        whenUsed: elsewhere.whenUsed,
        through: (written) =>
          throughCalls(written, { db, fileOf, convertedTo }),
      },
      routers,
    ),
    displayPath: file.displayPath,
  }));
  const programStarts = goProgramStarts(files, db);
  const mounts = goMounts(
    files,
    patterns.map(({ pattern }) => pattern),
    db,
    elsewhere,
    everyCall,
  );
  const paths = goPathReaders(db, elsewhere);
  return patterns.map(({ pack, pattern }) => {
    const routerFlow = goRouterFlow(files, db, pattern, {
      mounts,
      paths,
      uses,
      variables,
      fields,
      whenUsed: elsewhere.whenUsed,
    });
    const set = composeAppRoutes(pattern.table, sources, {
      inTestCode: (call) => programStarts.isTest(call.file?.() ?? ""),
      readingCallees,
      programStarts,
      routerFlow,
      constructions: { loopAround: routerFlow.loopAround },
    });
    return { pack, pattern, set, routerFlow };
  });
}

/** Go runs each package's variables, then every `init`, then `main`. */
function goProgramStarts(
  files: readonly GoPackFile[],
  db: Database,
): ProgramStarts {
  const byPath = new Map(files.map(({ parsed }) => [parsed.path, parsed]));
  return {
    isTest: (path) => (byPath.get(path)?.testCode ?? null) !== null,
    startOf: (site) => {
      const node = goNodeAt(db, site);
      const name =
        node?.type === "function_declaration"
          ? node.childForFieldName("name")?.text
          : undefined;
      if (name === "init") {
        return "setup";
      }
      const file = byPath.get(site.slice(0, site.lastIndexOf(":")));
      return name === "main" && file?.packageName === "main" ? "program" : null;
    },
  };
}

/** Asks what these calls' callees come to in one question, so the table's own question about each finds its answer there. */
function askCallees(calls: readonly CallOps[], db: Database): void {
  const callees = calls.flatMap((call) =>
    db.lookup("call", 0, call.site?.() ?? "").map((row) => String(row[1])),
  );
  askResolution(db, callees, "wanted");
}

/** The units the packs' declared discovery patterns find in one file. */
export function goDeclaredUnits(
  file: GoPackFile,
  packs: readonly GoPack[],
  db: Database,
  tallies?: PackTallies,
): GoDeclaredUnit[] {
  return RUNNER.declaredUnits(file, packs, db, tallies);
}

/** The requests the packs' request hooks read at a call. */
export function goRequestsAt(
  call: GoNode,
  file: string,
  packs: readonly GoPack[],
  db: Database,
  tallies?: PackTallies,
): GoRequestRead[] {
  return RUNNER.requestsAt(call, file, packs, db, tallies);
}

/** The effects the packs' invocation and read hooks make at one site. */
export function goDeclaredEffectsAt(
  site: GoNode,
  file: string,
  packs: readonly GoPack[],
  db: Database,
  tallies?: PackTallies,
): Effect[] {
  return RUNNER.effectsAt(site, file, packs, db, tallies);
}

/** The sites under `root` a pack's invocation and read hooks run at, in source order. `root` itself is not one; a nested function's sites are its own. */
export function goReadSites(root: GoNode): GoNode[] {
  return nodesUnder(
    root,
    (node) => node !== root && READ_SITES.has(node.type),
    childrenOutside(NESTED_BODIES),
  );
}
