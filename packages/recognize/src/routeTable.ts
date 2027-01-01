/**
 * A route table a library writes, read into the routes each handler
 * serves: Rails' `config/routes.rb`, or React Router's `<Route>` elements
 * and route objects, which route to the component each one renders.
 *
 * A pack states what each entry is called and what it does, as a role: it
 * serves a method at a path, expands to a fixed set of routes, opens a
 * scope, replays a fragment, includes another file, or mounts another
 * table. An entry is a call, a JSX element, or an object in a list.
 * `composeRoutes` walks the entries through the module ops and gives back
 * every route with the entries it could not read. The declaration's types
 * are in `@suss/extractor`, so a discovery pattern can contain a table.
 */

import { patternHole } from "@suss/behavioral-ir";
import { bySourceOrder, joinMountedPath, spanOfKey } from "@suss/resolution";

import { chainsBehind, keyOfLink } from "./chainsBehind.js";
import { calledOn, constructions, isAmong } from "./constructions.js";
import { coverageBetween, coverageByReturn, runsInside } from "./coverage.js";
import { madeAgain } from "./madeAgain.js";
import { constructedFrom } from "./ops.js";
import {
  bodyRunIn,
  byEnd,
  calledByName,
  encloses,
  NO_STARTS,
  runOrder,
} from "./runOrder.js";

import type {
  BaseRole,
  BuildsLink,
  BuildsRole,
  CallOps,
  CarrierRule,
  ChildrenIn,
  Coverage,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
  HandlersRole,
  Imported,
  IncludeRole,
  ModuleOps,
  MountHop,
  MountRole,
  NameInPath,
  NoValue,
  PairArg,
  PathAt,
  PathDoubt,
  ReceiverUnread,
  ReplayRole,
  RootPath,
  RouteAround,
  RouteGap,
  RouteOutcome,
  RouteRole,
  RouterFlow,
  RouterWritten,
  RouteSet,
  RouteSources,
  RouteTableDeclaration,
  ScopesRole,
  ServesRole,
  TableOwner,
  TableRoute,
  UnreadMount,
  UrlTarget,
  ValueOps,
  WrapperUnread,
  WrapsRole,
} from "@suss/extractor";
import type { Chain, ChainLink } from "./chainsBehind.js";
import type { CallInto, Construction, Constructions } from "./constructions.js";
import type { Ran, RanAt, RunOrder } from "./runOrder.js";

export type {
  BaseRole,
  BuildsLink,
  BuildsRole,
  CarrierRule,
  ChildrenIn,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
  HandlersRole,
  IncludeRole,
  MountHop,
  MountRole,
  NoValue,
  PathDoubt,
  ReceiverUnread,
  ReplayRole,
  RootRule,
  RouteGap,
  RouteOutcome,
  RouteRole,
  RouteSet,
  RouteSources,
  RouteTableDeclaration,
  RouteUnread,
  ScopesRole,
  ServesRole,
  TableOwner,
  TableRoute,
  WrapsRole,
} from "@suss/extractor";

/**
 * An item the walk meets that is no entry, which it reports where it is:
 * a spread or a value in a list of objects, or a list that did not read.
 * `at` is the root call whose own list did not read.
 */
interface UnreadItem {
  readonly form: "unread";
  readonly reason: "spread" | "notAnEntry" | "listUnread" | "rootListUnread";
  readonly value: ValueOps;
  readonly at?: CallOps;
}

/** An entry made on a value, which `ChildrenIn` `receiver` finds by the value its receiver comes to. */
interface ReceiverEntry {
  /** The role's name: the method the entry calls on the value. */
  readonly name: string;
  /** The entry as written, whose arguments the roles read: the call, or the decorator. */
  readonly call: CallOps;
  /** The call made on the value: `call`, or the library call a project wrapper the decorator calls returns. */
  readonly made: CallOps;
  /** The function or class the decorator is written over, for a role whose handler is decorated. */
  readonly decorated: ValueOps | null;
  /** The call that built the value, or null when the receiver comes to no one call. */
  readonly value: CallOps | null;
  /** When the receiver comes to no one call, each call it is written as, such as a name assigned two routers. */
  readonly shared: readonly CallOps[];
  /** Set for a decorator written as a name the file imports from the table's modules, which is made on no value and serves at its own path. */
  readonly bare?: true;
}

interface ReceiverItem extends Doubtful {
  readonly form: "receiver";
  readonly entry: ReceiverEntry;
}

/** What says whether an item covers another, for a table whose adapter gives a `routerFlow`. */
interface Doubtful {
  /** Where the item runs. */
  readonly at?: RanAt;
  /** For an item on a name that may be one of several routers, those routers, so two items on the one name are known to be on the same one. */
  readonly amongst?: string;
  /** The objects whose router the item is on, when one call builds a router for each of several and they can be told apart. */
  readonly only?: readonly Construction[];
}

/**
 * A call that hands a router to a project function, which registers
 * entries on the parameter it is handed at. Those entries are walked at
 * this call, with the function's parameters read as its arguments.
 */
interface HelperCall {
  readonly call: CallOps;
  /** The function the call reaches. */
  readonly callee: ValueOps;
  /** The position the router is handed at, which is the callee's parameter there. */
  readonly at: number;
  /** The `parameterKey` the callee's entries on that parameter are found by. */
  readonly key: string;
  /** Set when the call hands no router, since the callee reaches one another way: that router, as the callee writes it. */
  readonly reaches?: RouterWritten;
}

/** The position in a call that hands no router. */
const NOT_HANDED = -1;

interface HelperItem extends Doubtful {
  readonly form: "helper";
  readonly helper: HelperCall;
}

/** An entry made on a value or on a parameter: a call a role reads, or a call that hands it to a project function. */
type Made = ReceiverItem | HelperItem;

/**
 * What another program makes on the value, which it builds for itself by
 * calling the same function, such as a test beside the server. Its
 * entries start from the value's own scope.
 */
interface RebuiltItem {
  readonly form: "rebuilt";
  readonly made: readonly Ran<Made>[];
}

/** A link of a chain, read by the role its name has. */
interface LinkItem {
  readonly form: "link";
  readonly call: CallOps;
  /** Set for the first call of a chain written in an argument, which is made on nothing and is named the way a root is. */
  readonly first: boolean;
  /** The links its chain says hand the value on and serve nothing. */
  readonly passes: readonly string[];
  /** The calls the reading went into to come to the link, or null for none. Unset when the scope around the chain says. */
  readonly into?: CallInto | null;
}

type Walked = EntrySource | UnreadItem | Made | RebuiltItem | LinkItem;

type ChainRule = Extract<ChildrenIn, { in: "chain" }>;

/** The link that did not read, said where it is. */
type LinkUnread = Extract<RouteOutcome, { link: CallOps }>;

/**
 * An entry's children, and the list they are the entries of, so a list
 * inside itself stops. For a value's entries, the list is the value, so
 * a mount that leads back into it is a cycle.
 */
interface Children {
  readonly entries: readonly Walked[];
  readonly list: string | null;
}

/** Entries on one router the table can't trace, in the order they run, with the router as the source writes it. */
interface Untraced {
  readonly on: RouterWritten;
  readonly items: readonly Made[];
  /** Set when the router is one of several that one call builds. */
  readonly isOneOfSeveral?: true;
}

/** A call that registers wrappers, with the router it is on. */
interface Registering {
  readonly call: CallOps;
  readonly on: RouterWritten;
  /** The objects whose router it is on, when they can be told apart. */
  readonly only?: readonly Construction[];
}

/** The entries made on each value in the files read, found the first time a table asks for them. */
interface Receivers {
  /**
   * By the site of the call that built the value, in the order the files
   * are read and then the source order. A table with a `wraps` role has
   * them in the order they run.
   */
  readonly byValue: ReadonlyMap<string, readonly (Made | RebuiltItem)[]>;
  readonly returnedRouters: RoutersReturned;
  /** Whether any entry is on the router of only some of the objects one call builds a router for. */
  readonly hasApart: boolean;
  /**
   * The entries made on a function's parameter, where the receiver comes
   * to no one call, by `parameterKey`, in the same order. A callback's are
   * read where it is handed, and a project function's at each call to it.
   */
  readonly byParameter: ReadonlyMap<string, readonly Made[]>;
  /** The entries on routers the table can't trace, which only a table with a `routerFlow` keeps. */
  readonly untraced: readonly Untraced[];
  /** Each entry whose handler is decorated, so the ones no walk reads are said to be unreached. */
  readonly decorated: readonly ReceiverEntry[];
  /** Each mount written in a loop the table cannot list. */
  readonly unlisted: readonly ReceiverEntry[];
  /** By the site of the call that built a value, each mount entry that mounts it, so a value no walk reaches can say what it is mounted onto. */
  readonly mountedBy: ReadonlyMap<string, readonly ReceiverEntry[]>;
  /** Each mount entry of a value, with the calls that built the values it mounts. */
  readonly mounts: readonly {
    readonly entry: ReceiverEntry;
    readonly values: readonly CallOps[];
  }[];
  /** The names each file imports from the table's modules, by its path, so a value built in another file is named the way that file names it. */
  readonly names: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** By the site of a root, each call that hands it a carrier after it is built. */
  readonly handed: ReadonlyMap<string, readonly CallOps[]>;
  /** By the site of the call that built a carrier, each call that registers it. */
  readonly registered: ReadonlyMap<string, readonly CallOps[]>;
  /** Each file read, by its path, so a carrier's constructor is read under the name its own file imports it as. */
  readonly modules: ReadonlyMap<string, ModuleOps>;
}

/** Why an entry whose handler is a value gave no route, with the loops that may mount it and the value the reason is about. */
interface UnreadWhy {
  readonly reason: "pathUnread" | "prefixUnread" | ReceiverUnread;
  readonly loops?: readonly CallOps[];
  readonly router?: CallOps;
  readonly shared?: true;
  readonly unreadLink?: string;
}

/**
 * Why no path under a scope is claimed: something above it, or for a
 * root only mounts reach, that no walk reached it. Never the entry itself.
 */
interface ScopeUnread extends UnreadWhy {
  readonly reason: Exclude<UnreadWhy["reason"], "pathUnread" | "unlistedLoop">;
  /** Set under a router the table can't trace. The path below it is still kept. */
  readonly untraced?: true;
  /** Set with `untraced` when the router is one of several that one call builds. */
  readonly isOneOfSeveral?: true;
}

/**
 * Why the path of a scope may be wrong: the first reason on the way down.
 * `after` is the scope's path where the last prefix that did not read
 * goes, so what the walk joins on below it is certain.
 */
interface ScopeDoubt extends ScopeUnread {
  readonly after: string;
}

/**
 * Whether a table that keeps a path below a prefix that did not read
 * keeps it for the reason: the path is then missing one prefix or has
 * the wrong one. For the others the route is in several places, or
 * nowhere the table knows of.
 */
const KEEPS_PATH: Readonly<Record<ScopeUnread["reason"], boolean>> = {
  prefixUnread: true,
  prefixUnstated: true,
  mountUnread: true,
  rootPrefixUnread: true,
  carrierUnfollowed: true,
  carrierPrefixUnread: true,
  carrierRegistrationUnread: true,
  carrierSeveral: false,
  carrierShared: false,
  carrierNested: false,
  carrierRegisteredTwice: false,
  rivalledMount: false,
  unreached: false,
  cycle: false,
  methodUnread: false,
  routeLinkUnread: false,
  conditionalRoute: false,
};

function keepsPath(reason: ScopeUnread["reason"], walk: Walk): boolean {
  return walk.table.unreadPrefix === "keepsPath" && KEEPS_PATH[reason];
}

/** An expansion the walk is inside, with the bases an entry inside it starts from. */
interface Expansion {
  readonly controllerKey: string;
  readonly collectionBase: string;
  readonly memberBase: string;
  /** Where an expansion nested one level inside goes. */
  readonly nestedBase: string;
  /** Where an entry with no `on` starts: the nested base, or the base a `member` or `collection` block chose. */
  readonly ambientBase: string;
}

/**
 * The base path the deployment serves a scope's routes under, read from
 * the first piece of their path that adds any text.
 */
interface Base {
  /** The hole the base is written as in a route's path, `{RootPath}`. */
  readonly hole: string;
  /**
   * Why the piece the base was read from claims no path where it cannot
   * be the base: under a mount that puts text in front of a root, and for
   * a route with nothing below the base.
   */
  readonly unread: ScopeUnread;
}

interface Scope {
  /** The path under the base when there is one, which goes in front of it once a route's path is finished. */
  readonly pathPrefix: string;
  readonly base: Base | null;
  readonly namespace: string;
  readonly expansion?: Expansion;
  /** Keywords a defaults entry gave every entry inside it; an entry's own keyword wins. */
  readonly defaults: Readonly<Record<string, ValueOps>>;
  /** The loop variables an enclosing literal loop binds, each to one element. */
  readonly bindings: ReadonlyMap<string, string>;
  /** What the names an enclosing entry's path was written from are at this one of its paths, by where each is declared. */
  readonly names: ReadonlyMap<string, PathAt>;
  /** What the arguments written from those names are, by the value's site. */
  readonly words: ReadonlyMap<string, string>;
  /** The base and the text after it, for each of those arguments that starts with one, and null for one that doesn't read and isn't a base. */
  readonly bases: ReadonlyMap<string, BaseRead | null>;
  /** Set where an entry's path takes several values that can't be listed, so it is no deployment's base. */
  readonly severalPaths?: true;
  /** Whether a shallow expansion encloses this scope. */
  readonly shallow: boolean;
  /** Where a shallow expansion's member routes start: the mount's prefix and each scope that starts the shallow path. */
  readonly shallowPath: string;
  /** Why no path inside an enclosing entry is claimed, or null while every path above reads. */
  readonly unread: ScopeUnread | null;
  /** Why the path here may be wrong, for a table that keeps a path below a prefix that did not read. */
  readonly doubt: ScopeDoubt | null;
  /** The mounts of values the walk went through to get here, outermost first. */
  readonly mounts: readonly MountHop[];
  /** What the scopes around run around every route under them, outermost first. */
  readonly wrappers: readonly ValueOps[];
  /** The registrations that may put something around that the table can't say. */
  readonly wrappersUnread: readonly WrapperUnread[];
  /** The call that built the root, then each mount with the call that built what it mounts, and each call to a project function the walk went through, outermost first. */
  readonly through: readonly CallOps[];
  /** The call to a project function the walk is inside, whose arguments its parameters read as. */
  readonly frame: Frame | null;
  /** The object whose router the walk is inside, when the mount says which. */
  readonly construction: Construction | null;
  /** The link names that narrow which requests reach this scope, inherited by every route under it. */
  readonly narrowedBy: readonly string[];
  /** The HTTP methods an enclosing `builds` scope restricts its routes to, or `"unread"` when unsettled. */
  readonly scopeMethods?: readonly string[] | "unread";
}

/** A call to a project function the walk went into, and the scope the call is written in. */
interface Frame {
  readonly callee: ValueOps;
  readonly call: CallOps;
  readonly outer: Scope;
}

/** An entry's arguments, as the picks read them. */
interface EntryArgs {
  readonly positional: readonly ValueOps[];
  readonly keyword: Readonly<Record<string, ValueOps>>;
  /** The last pair whose key is a value rather than a keyword. */
  readonly pair: PairArg | null;
  /** An element's attribute or an object's own property, by name. */
  readonly keyed: (key: string) => ValueOps | undefined;
}

interface Entry {
  readonly source: EntrySource;
  readonly name: string;
  readonly args: EntryArgs;
  /** The function or class a decorator entry is written over. */
  readonly decorated?: ValueOps | null;
  /** For an entry made on a value, the call that built it. */
  readonly on?: CallOps | null;
  /** For a decorator written as a call to a project wrapper, the library call the wrapper returns. */
  readonly made?: CallOps;
  /** For a mounted router, the path its mount states in place of the router's own, null when that did not read. */
  readonly inPlace?: string | null;
}

interface Walk {
  readonly table: RouteTableDeclaration;
  readonly sources: RouteSources;
  /** Every keyword a role picks, and so every one a defaults entry can hand down. */
  readonly keywords: readonly string[];
  readonly routes: Map<string, Map<string, TableRoute[]>>;
  readonly routed: Array<RouteSet["routed"][number]>;
  readonly gaps: RouteGap[];
  readonly outcomes: RouteOutcome[];
  readonly fragments: Map<string, Children>;
  /** Names an include has read, so a file that includes itself stops. */
  readonly included: Set<string>;
  /** The files that calls such as `load file` are running, so a file that runs itself stops. */
  readonly running: Set<string>;
  /** The first root of each mounted table, by the table's name. */
  readonly mounted: Map<string, Root>;
  /** Tables being walked under a mount, so a table that mounts itself stops. */
  readonly mounting: Set<string>;
  /** The lists being walked, outermost first, so a list inside itself stops. */
  readonly opened: string[];
  /** The file a gap is attributed to. */
  file: string;
  /** The names the file being read imports from the table's modules, by the name it uses. */
  names: ReadonlyMap<string, string>;
  /** The same names for each file that imports any, by the file's path, once asked. */
  imported: ReadonlyMap<string, ReadonlyMap<string, string>> | null;
  /** The entries made on each value, once a `receiver` child asks. */
  receivers: Receivers | null;
  /** The receiver entries a walk has read. */
  readonly read: Set<ReceiverEntry>;
  /** The values whose entries a cycle has walked once with no path, so the cycle stops. */
  readonly cycled: Set<string>;
  /** The sites of the roots left out because their function drops them. */
  readonly dropped: Set<string>;
  /** By site, whether a value a root would mount is kept by its function, once asked. */
  readonly kept: Map<string, boolean>;
  /** By site, the scope a root's entries walk under, once read. */
  readonly rootScopes: Map<string, Scope>;
  /** The calls made on each value a chain goes through, once a chain asks. */
  chains: ReadonlyMap<string, readonly CallOps[]> | null;
  /** The first calls of the chain each call ends, kept once they are worked out. */
  readonly starts: Map<string | CallOps, readonly CallOps[]>;
  /** Every call to a project function, by the function's site, once asked. */
  readonly callers: Map<string, readonly CallOps[] | null>;
  /** Where each call comes in its file's list, by the file's path, once asked. */
  readonly callPlaces: Map<string, ReadonlyMap<string | CallOps, number>>;
  /** The links a walk read. */
  readonly linked: Set<string | CallOps>;
  /** The link names of any `builds` role that open a child router, worked out once for the walk. */
  readonly buildsScopeMethods: ReadonlySet<string>;
  /** The calls made on each value in a file, once a `builds` role asks for the links of its route builders. */
  buildsAfter: ReadonlyMap<string, readonly CallOps[]> | null;
  /** The sites of the roots a program serves as the app, once a root a mount reaches asks. */
  served: ServedRoots | null;
  /** The sites of the roots a walk went into, as the app or through a mount. */
  readonly entered: Set<string>;
  /** The registrations on routers the table can't trace, once asked. */
  doubted: readonly Registering[] | null;
  /** What tells the objects a router is built for apart, once asked. */
  constructions: Constructions | null;
  /** The entries on only some objects' routers that a walk of one of those read. */
  readonly placed: Set<string | CallOps>;
  /** The ones a walk left out because it couldn't tell whose router it was in. */
  readonly undecided: Set<string | CallOps>;
}

interface Root {
  readonly kind: string;
  /** The root call, or null for a file's elements walked in place. */
  readonly call: CallOps | null;
  readonly children: Children;
  readonly displayPath: string;
  readonly names: ReadonlyMap<string, string>;
}

const EMPTY_SCOPE: Scope = {
  pathPrefix: "",
  base: null,
  namespace: "",
  defaults: {},
  bindings: new Map(),
  names: new Map(),
  words: new Map(),
  bases: new Map(),
  shallow: false,
  shallowPath: "",
  unread: null,
  doubt: null,
  mounts: [],
  wrappers: [],
  wrappersUnread: [],
  through: [],
  frame: null,
  construction: null,
  narrowedBy: [],
};

const NO_KEYS = (): undefined => undefined;

/**
 * Reads the files into the app's route set, for a table whose roots are
 * all the app's and whose entries include no file and inflect no name,
 * as a table whose handlers are values is.
 */
export function composeAppRoutes(
  table: RouteTableDeclaration,
  files: RouteSources["files"],
  hooks: Pick<
    RouteSources,
    | "inTestCode"
    | "readingCallees"
    | "programStarts"
    | "routerFlow"
    | "constructions"
  > = {},
): RouteSet {
  return composeRoutes(table, {
    files,
    ownerOf: () => ({ table: "app" }),
    include: () => null,
    naming: { singular: (word) => word, plural: (word) => word },
    ...hooks,
  });
}

/**
 * Reads every root the files write into one route set. The app's roots
 * run in the order their kinds give, then the order the files write them;
 * a mounted table's first root is walked wherever a mount refers to it.
 */
export function composeRoutes(
  table: RouteTableDeclaration,
  sources: RouteSources,
): RouteSet {
  const walk: Walk = {
    table,
    sources,
    keywords: [...keywordsPicked(table.roles, new Set<string>())],
    routes: new Map(),
    routed: [],
    gaps: [],
    outcomes: [],
    fragments: new Map(),
    included: new Set(),
    running: new Set(),
    mounted: new Map(),
    mounting: new Set(),
    opened: [],
    file: "",
    names: new Map(),
    imported: null,
    receivers: null,
    read: new Set(),
    cycled: new Set(),
    dropped: new Set(),
    kept: new Map(),
    rootScopes: new Map(),
    chains: null,
    starts: new Map(),
    buildsScopeMethods: buildsScopeMethodsOf(table),
    buildsAfter: null,
    served: null,
    entered: new Set(),
    doubted: null,
    constructions: null,
    placed: new Set(),
    undecided: new Set(),
    callers: new Map(),
    callPlaces: new Map(),
    linked: new Set(),
  };
  const appRoots: Root[] = [];
  let isImported = false;
  for (const file of sources.files) {
    const { module, displayPath } = file;
    const names = namesImported(module, table);
    if (names === null) {
      continue;
    }
    isImported = true;
    walk.names = names;
    for (const { owner, root } of rootsIn(file, walk)) {
      collectRoot(walk, appRoots, sources.ownerOf(owner), root);
    }
    if (table.roots.elements === true) {
      appRoots.push(elementRoot(module, displayPath, names));
    }
  }
  // Asking which routers entries may be on reads every call in the program.
  if (sources.routerFlow !== undefined && !isImported) {
    return routeSetOf(walk);
  }
  const mounted = rootsMounted(walk);
  const inDoubt = rootsMaybeMounted(appRoots, mounted, walk);
  const ordered = appRoots
    .filter((root) => isApp(root, mounted, walk))
    .map((root, position) => ({ root, position }))
    .sort(
      (a, b) =>
        (table.roots.kinds[a.root.kind] ?? 0) -
          (table.roots.kinds[b.root.kind] ?? 0) || a.position - b.position,
    );
  for (const { root } of ordered) {
    walk.names = root.names;
    if (root.call !== null) {
      walk.entered.add(siteOf(root.call));
    }
    const scope = root.call === null ? EMPTY_SCOPE : rootScope(root.call, walk);
    inFile(walk, root.displayPath, () => {
      walkChildren(
        entriesServed(root, walk),
        root.call !== null && inDoubt.has(siteOf(root.call))
          ? { ...scope, doubt: scope.doubt ?? MAYBE_MOUNTED }
          : scope,
        walk,
      );
    });
  }
  walkUntraced(walk);
  walkUnreachedRoots(appRoots, mounted, walk);
  walkUnreachedLinks(walk);
  sayUnreached(walk);
  return routeSetOf(walk);
}

function routeSetOf(walk: Walk): RouteSet {
  return {
    routesFor: (controllerKey, action) =>
      walk.routes.get(controllerKey)?.get(action) ?? [],
    routed: walk.routed,
    gaps: walk.gaps,
    outcomes: readsChains(walk.table)
      ? withoutRepeats(walk.outcomes)
      : walk.outcomes,
    roots: new Map(
      [...walk.rootScopes].map(([site, scope]) => [site, rootPathOf(scope)]),
    ),
  };
}

/**
 * The outcomes with each one once. Two routers a branch chooses between
 * share the links written after it, so the walk of each one reads those.
 */
function withoutRepeats(outcomes: readonly RouteOutcome[]): RouteOutcome[] {
  const seen = new Set<string>();
  return outcomes.filter((outcome) => {
    const call = callBehind(outcome);
    if (call === null) {
      return true;
    }

    const what =
      outcome.kind === "route"
        ? [outcome.method, outcome.path]
        : [outcome.reason, "method" in outcome ? outcome.method : ""];
    const key = [...what, siteOf(call)].join("\n");
    const isNew = !seen.has(key);
    seen.add(key);
    return isNew;
  });
}

/** The call an outcome is about: the link no role reads, or the call that makes the entry. */
function callBehind(outcome: RouteOutcome): CallOps | null {
  if ("link" in outcome) {
    return outcome.link;
  }
  return "entry" in outcome && outcome.entry.form === "call"
    ? outcome.entry.call
    : null;
}

function rootPathOf(scope: Scope): RootPath {
  if (scope.unread !== null) {
    return { path: null };
  }

  const { doubt } = doubtOf(scope);
  if (doubt === undefined) {
    return { path: scope.pathPrefix };
  }
  return doubt.below === undefined
    ? { path: null }
    : { path: null, below: doubt.below };
}

function namesByFile(
  walk: Walk,
): ReadonlyMap<string, ReadonlyMap<string, string>> {
  walk.imported ??= new Map(
    walk.sources.files.flatMap(({ module }) => {
      const names = namesImported(module, walk.table);
      return names === null ? [] : [[module.path(), names] as const];
    }),
  );
  return walk.imported;
}

/**
 * The names the file imports from the table's modules, by the name the
 * file uses, or null when it imports none the table starts from or reads
 * as an entry. A module imported whole gives each name a root or a scope
 * is built by under the module's name, `fastapi.APIRouter` after `import
 * fastapi`. The file's text is asked first, since stating a file's
 * imports to learn it writes none of them costs more than the answer.
 * A table with no modules matches names as written, in every file.
 */
function namesImported(
  module: ModuleOps,
  table: RouteTableDeclaration,
): ReadonlyMap<string, string> | null {
  if (table.from === undefined) {
    return new Map();
  }
  // `from pkg import mod` writes only the module's last part.
  if (
    !table.from.some((name) =>
      module.mentions(name.slice(name.lastIndexOf(".") + 1)),
    )
  ) {
    return null;
  }
  const names = namesFrom(module, table.from, namesUnderModule(table));
  const read = new Set([
    ...Object.keys(table.roles),
    ...Object.keys(table.roots.kinds),
  ]);
  return [...names.values()].some((name) => read.has(name)) ? names : null;
}

/** What a file writes for each name it imports from the modules, and for each of `members` under a module it imports whole. */
function namesFrom(
  module: ModuleOps,
  from: readonly string[],
  members: readonly string[],
): Map<string, string> {
  const names = new Map(module.importedNames(from));
  for (const alias of module.importedWhole?.(from) ?? []) {
    for (const name of members) {
      names.set(`${alias}.${name}`, name);
    }
  }
  return names;
}

/**
 * The names a module imported whole is read under: the calls a root or
 * a scope is built by, which a walk reads by the call rather than through
 * a receiver, and the decorators a serves role reads as the library's own.
 */
function namesUnderModule(table: RouteTableDeclaration): string[] {
  return [
    ...Object.keys(table.roots.kinds),
    ...Object.entries(table.roles)
      .filter(
        ([, role]) => role.role === "scopes" || foundBy(role) === "decorator",
      )
      .map(([name]) => name),
  ];
}

/** The elements of the file that no element written with children encloses, as one root walked in place. */
function elementRoot(
  module: ModuleOps,
  displayPath: string,
  names: ReadonlyMap<string, string>,
): Root {
  const entries = module
    .elements()
    .map((value): EntrySource => ({ form: "element", value }));
  return {
    kind: "",
    call: null,
    children: { entries, list: null },
    displayPath,
    names,
  };
}

/**
 * Whether a root is walked as the app: one no mount reaches, or one the
 * program serves as well. A root a mount reaches is otherwise walked only
 * through that mount, since axum and chi build an app and a router they
 * mount with the same call.
 */
function isApp(
  root: Root,
  mounted: ReadonlyMap<string, CallOps | null>,
  walk: Walk,
): boolean {
  if (root.call === null || !mounted.has(siteOf(root.call))) {
    return true;
  }
  return (
    servedRoots(walk).has(siteOf(root.call)) || mayMountUnread(root.call, walk)
  );
}

/** Whether a mount whose router the table couldn't read may mount this root, which is then walked on its own as well for the adapter to place. */
function mayMountUnread(root: CallOps, walk: Walk): boolean {
  const { routerFlow } = walk.sources;
  if (routerFlow === undefined) {
    return false;
  }
  const { mounts, unlisted } = receiversOf(walk);
  const unread = mounts
    .filter(
      ({ values }) =>
        values.length === 0 || values.some((value) => !isRoot(value, walk)),
    )
    .map(({ entry }) => entry);
  return [...unread, ...unlisted].some(({ call, name }) => {
    const at = mountedAt(walk.table.roles[name]);
    return at !== null && routerFlow.mayMount(call, at, root);
  });
}

/** The position of the argument a mount's value is written at, or null when it is written some other way. */
function mountedAt(role: RouteRole | undefined): number | null {
  const picks = role?.role === "mount" ? role.table : [];
  const [at = null] = picks.flatMap((pick) => ("at" in pick ? [pick.at] : []));
  return at;
}

/**
 * Each root a mount reaches that no walk went into, walked with no path
 * claimed, so its routes are said to be unreached rather than lost or
 * served at the top level. A mount made on a value no walk reaches, such
 * as one of two routers that mount each other, leaves a root this way.
 */
function walkUnreachedRoots(
  roots: readonly Root[],
  mounted: ReadonlyMap<string, CallOps | null>,
  walk: Walk,
): void {
  for (const root of roots) {
    const { call } = root;
    const onto = call === null ? undefined : mounted.get(siteOf(call));
    if (call === null || onto === undefined || walk.entered.has(siteOf(call))) {
      continue;
    }

    walk.entered.add(siteOf(call));
    walk.names = root.names;
    inFile(walk, root.displayPath, () => {
      walkChildren(
        root.children,
        withUnread(
          rootScope(call, walk),
          {
            reason: "unreached",
            ...(onto === null ? {} : { router: onto }),
          },
          walk,
        ),
        walk,
      );
    });
  }
}

/**
 * The links that add routes and that no walk read, such as a `route` on
 * a router kept in a struct's field, walked with no path claimed. What
 * is left after that is a method written where no link has it, such as
 * the `get(list)` in a tuple.
 */
function walkUnreachedLinks(walk: Walk): void {
  if (!readsChains(walk.table)) {
    return;
  }
  const scope: Scope = { ...EMPTY_SCOPE, unread: { reason: "unreached" } };
  const passes = chainRules(walk.table).flatMap((rule) => rule.passes ?? []);
  const readUnread = (isFirst: boolean): void => {
    for (const { module, displayPath } of walk.sources.files) {
      const names = namesImported(module, walk.table);
      if (names === null) {
        continue;
      }
      walk.names = names;
      for (const call of module.calls("file")) {
        const isUnread =
          !walk.linked.has(keyOf(call)) && !inTestCode(call, walk);
        const adds = isFirst
          ? isMethodStart(call, walk)
          : addsRoutes(call, walk);
        if (isUnread && adds) {
          const after = isFirst ? chainAfter(call, walk) : [];
          const links = linksOf(
            [call, ...after],
            { in: "chain", passes },
            isFirst,
          );
          inFile(walk, displayPath, () => {
            walkEntries(links, scope, walk);
          });
        }
      }
    }
  };
  readUnread(false);
  readUnread(true);
}

/** Whether a call starts the methods of a route, as `get(list)` does. */
function isMethodStart(call: CallOps, walk: Walk): boolean {
  const name = chainStartName(call, walk.names, walk.table);
  return (
    name !== null &&
    Object.hasOwn(walk.table.roles, name) &&
    walk.table.roles[name]?.role === "serves"
  );
}

/** The name of a call that can start a chain, or null for any other. A table that takes names as they are written can't tell a link by its name, so there the call is one made bare. */
function chainStartName(
  call: CallOps,
  names: ReadonlyMap<string, string>,
  table: RouteTableDeclaration,
): string | null {
  const name =
    table.from === undefined && hasReceiver(call)
      ? null
      : callNameIn(call, names, table);
  const isKnown =
    name !== null &&
    (Object.hasOwn(table.roots.kinds, name) ||
      Object.hasOwn(table.roles, name));
  return isKnown ? name : null;
}

/** Whether a method called on some value adds routes to it: one that states a path with the methods it serves, or with the handler. */
function addsRoutes(call: CallOps, walk: Walk): boolean {
  const name = call.method() ?? "";
  const role = Object.hasOwn(walk.table.roles, name)
    ? walk.table.roles[name]
    : undefined;
  if (role?.role === "serves") {
    return Array.isArray(role.path) && call.argumentCount() > 1;
  }
  if (role?.role === "handlers") {
    return handlersListed(role, positionalOf(call)[role.list.at]) !== null;
  }
  if (role?.role !== "scopes") {
    return false;
  }
  const source: EntrySource = { form: "call", call };
  const [first] =
    linksWritten(role.children, source, EMPTY_SCOPE, walk)?.entries ?? [];
  return first?.form === "link";
}

/**
 * The entries on routers the table can't trace, walked with no path
 * claimed, so each route on one is listed with its handler and the part
 * of its path that reads, and a router mounted there is served somewhere
 * the table can't say. Any registration that may be on the same router is
 * unread around them.
 */
function walkUntraced(walk: Walk): void {
  if (walk.sources.routerFlow === undefined) {
    return;
  }
  const { untraced, names } = receiversOf(walk);
  const shown = new Map(
    walk.sources.files.map(({ module, displayPath }) => [
      module.path(),
      displayPath,
    ]),
  );
  const registering = [
    ...doubtedRegistrations(walk),
    ...tracedRegistrations(walk),
  ];
  for (const { on, items: every, isOneOfSeveral } of untraced) {
    const items = every.flatMap((item): Made[] => {
      const { only: _, ...anywhere } = item;
      return isPlaced(item, walk) ? [] : [anywhere];
    });
    const [first] = items;
    if (first === undefined) {
      continue;
    }
    const file = callOfMade(first).file?.() ?? "";
    walk.names = names.get(file) ?? new Map();
    const scope: Scope = {
      ...EMPTY_SCOPE,
      unread: {
        reason: "unreached",
        untraced: true,
        ...(isOneOfSeveral === true ? { isOneOfSeveral } : {}),
      },
    };
    inFile(walk, shown.get(file) ?? file, () => {
      walkEntries(items, doubting(scope, on, registering, walk), walk);
    });
  }
}

/** Whether every walk that may have reached an entry's router read it, or knew it wasn't there. */
function isPlaced(item: Made, walk: Walk): boolean {
  const key = placeKey(item);
  return walk.placed.has(key) && !walk.undecided.has(key);
}

/** An entry's key among the ones placed. One call may lead to entries on its parameter and to others the function reaches another way. */
function placeKey(item: Made): string | CallOps {
  const key = keyOf(callOfMade(item));
  return item.form === "helper" && typeof key === "string"
    ? `${key}>${item.helper.key}`
    : key;
}

/** The scope with each registration on a router the table can't trace, which may be this one, as unread around it. */
function withDoubts(scope: Scope, router: RouterWritten, walk: Walk): Scope {
  return walk.sources.routerFlow === undefined
    ? scope
    : doubting(scope, router, doubtedRegistrations(walk), walk);
}

function doubting(
  scope: Scope,
  router: RouterWritten,
  registering: readonly Registering[],
  walk: Walk,
): Scope {
  const flow = walk.sources.routerFlow;
  const known = new Set(scope.wrappersUnread.map(({ call }) => keyOf(call)));
  const found = registering.filter(
    ({ call, on, only }) =>
      !known.has(keyOf(call)) &&
      // The walk of this object's router reads its own, and none of another's.
      isOnConstruction(only, scope) === null &&
      flow?.mayBeSame(router, on) === true,
  );
  return found.length === 0
    ? scope
    : {
        ...scope,
        wrappersUnread: [
          ...scope.wrappersUnread,
          ...found.map(
            ({ call }): WrapperUnread => ({ call, reason: "untraced" }),
          ),
        ],
      };
}

function doubtedRegistrations(walk: Walk): readonly Registering[] {
  walk.doubted ??= receiversOf(walk).untraced.flatMap(({ on, items }) =>
    items.flatMap((item) =>
      registeredBy(item, walk).map((call) => ({
        call,
        on,
        ...(item.only === undefined ? {} : { only: item.only }),
      })),
    ),
  );
  return walk.doubted;
}

/** The registrations on routers the table does trace. */
function tracedRegistrations(walk: Walk): Registering[] {
  return [...receiversOf(walk).byValue.values()].flatMap((items) =>
    items.flatMap((item) => {
      const made = item.form === "rebuilt" ? null : item;
      const built = made?.form === "receiver" ? made.entry.value : null;
      return made === null || built === null
        ? []
        : registeredBy(made, walk).map((call) => ({ call, on: { built } }));
    }),
  );
}

/** The calls an item registers wrappers with on the router it is made on: its own, or those in the function it hands the router to. */
function registeredBy(
  item: Made,
  walk: Walk,
  passed: ReadonlySet<string> = new Set(),
): CallOps[] {
  if (item.form === "receiver") {
    return walk.table.roles[item.entry.name]?.role === "wraps"
      ? [item.entry.call]
      : [];
  }
  const { key } = item.helper;
  return passed.has(key)
    ? []
    : (receiversOf(walk).byParameter.get(key) ?? []).flatMap((inner) =>
        registeredBy(inner, walk, new Set([...passed, key])),
      );
}

/**
 * The roots a mount of a value reaches, by site, each with the router
 * the first such mount is made on, null when that comes to no one call.
 * A mount counts wherever it is made, since a root a mount the walk does
 * not reach mounts is still no app, and is said to be unreached.
 */
function rootsMounted(walk: Walk): ReadonlyMap<string, CallOps | null> {
  const found = new Map<string, CallOps | null>();
  if (!mountsValues(walk.table)) {
    return found;
  }
  for (const { entry, values } of receiversOf(walk).mounts) {
    const onto = entry.value === null ? null : routerOf(entry.value, walk);
    for (const value of values) {
      const site = value.site?.();
      if (site !== undefined && !found.has(site) && isRoot(value, walk)) {
        found.set(site, onto);
      }
    }
  }
  return found;
}

/** Why the path of a root is in doubt when a mount suss couldn't follow may mount it: the mount's path may go in front of it. */
const MAYBE_MOUNTED: ScopeDoubt = { reason: "unreached", after: "" };

/**
 * The roots nothing mounts or serves, by site, in a program with a mount
 * whose router the table can't place. That mount may put its path in
 * front of one of them. A table that doesn't state what serves a root
 * has none.
 */
function rootsMaybeMounted(
  roots: readonly Root[],
  mounted: ReadonlyMap<string, CallOps | null>,
  walk: Walk,
): ReadonlySet<string> {
  if (walk.table.roots.servedBy === undefined) {
    return new Set();
  }

  const isAnyUnplaced = receiversOf(walk).mounts.some(
    ({ entry, values }) =>
      !inTestCode(entry.call, walk) &&
      (values.length === 0 ||
        values.some((value) => isUnplacedRouter(value, walk))),
  );
  const served = servedRoots(walk);
  return new Set(
    roots
      .flatMap(({ call }) => (call === null ? [] : [siteOf(call)]))
      .filter(
        (site) => isAnyUnplaced && !served.has(site) && !mounted.has(site),
      ),
  );
}

/** Whether a mounted value may be one of the project's own routers: a call that builds none the table knows, and that no library is known to answer. */
function isUnplacedRouter(value: CallOps, walk: Walk): boolean {
  return (
    !tableValue(value, walk) && (value.calleeImportedFrom?.() ?? null) === null
  );
}

/** Whether a role mounts a value the source built, the only mount that can reach a root. */
function mountsValues(table: RouteTableDeclaration): boolean {
  return Object.values(table.roles).some(
    (role) => role.role === "mount" && role.prefix !== undefined,
  );
}

/** The call that built the router a call is made on: the call itself, or for a table that reads chains, its chain's first call. */
function routerOf(call: CallOps, walk: Walk): CallOps {
  return readsChains(walk.table) ? chainStart(call) : call;
}

/** Each call that may have built the router that `call` is made on. */
function routersBefore(call: CallOps, walk: Walk): readonly CallOps[] {
  return readsChains(walk.table)
    ? linksBefore(call).flatMap((before) => chainStarts(before, walk))
    : callsBefore(call);
}

/** Each root the program serves, by its site, with the chains it serves it at the end of, or null when some of those don't read. */
type ServedRoots = ReadonlyMap<string, readonly Chain[] | null>;

function servedRoots(walk: Walk): ServedRoots {
  walk.served ??= indexServed(walk);
  return walk.served;
}

/** A root's entries as the app. For a chain these are the links on the way to where it is served, when that reads. */
function entriesServed({ call, children }: Root, walk: Walk): Children {
  if (call === null || !readsChains(walk.table)) {
    return children;
  }
  const chains = servedRoots(walk).get(siteOf(call)) ?? null;
  return (chains === null ? null : rootLinks(chains, walk)) ?? children;
}

/**
 * The roots the program serves as the app, as `servedBy` says: each a
 * method that serves is called on, or that a function that serves is
 * handed.
 */
function indexServed(walk: Walk): ServedRoots {
  const rule = walk.table.roots.servedBy;
  const served = new Map<string, readonly Chain[] | null>();
  if (rule === undefined) {
    return served;
  }
  const add = (serving: CallOps, router: CallOps, chain: Chain | null) => {
    if (onlyTestsSay(serving, router, walk)) {
      return;
    }
    const site = siteOf(router);
    const others = served.has(site) ? (served.get(site) ?? null) : [];
    const isRead = others !== null && chain !== null;
    served.set(site, isRead ? [...others, chain] : null);
  };
  const methods = new Set(rule.methods ?? []);
  for (const { module } of walk.sources.files) {
    for (const call of callsTo(module, methods)) {
      const chains = chainsTo(calledOn(call), call, null, walk);
      chains?.forEach((chain) => add(call, chain.start.call, chain));
      if (chains === null) {
        for (const router of routersBefore(call, walk)) {
          add(call, router, null);
        }
      }
    }
    for (const { call: origin, at } of rule.handedTo ?? []) {
      for (const call of callsFrom(module, origin)) {
        const from = { mount: call, into: null };
        const handed = routersAt(call.valueAt(at), from, walk);
        handed.forEach((router) => add(call, router.call, router.chain));
      }
    }
  }
  return served;
}

/**
 * The calls a file writes to a function imported as the origin says, in
 * a file whose text writes one of its names, or the last part of one of
 * its modules, `http` for `net/http`, when it names none.
 */
function callsFrom(module: ModuleOps, origin: Imported): CallOps[] {
  const words =
    origin.named ??
    origin.importedFrom.map((name) => name.split(/[./:]+/).pop() ?? name);
  if (!words.some((word) => module.mentions(word))) {
    return [];
  }
  const calls = module.calls("file");
  if (origin.named === undefined) {
    return calls.filter((call) => call.isFrom(origin));
  }

  // One question lists the file's imported names. Without them, `isFrom` asks one about every call.
  const names = namesFrom(module, origin.importedFrom, origin.named);
  return calls.filter(
    (call) => names.has(call.calleeText()) && call.isFrom(origin),
  );
}

/** The key a call's site gives, or "" for ops that cannot say. */
function siteOf(call: CallOps): string {
  return call.site?.() ?? "";
}

function inTestCode(call: CallOps, walk: Walk): boolean {
  return walk.sources.inTestCode?.(call) ?? false;
}

/**
 * Whether only tests run a call and production makes the value it is
 * about. The table then reads the value as if the call weren't there.
 */
function onlyTestsSay(call: CallOps, value: CallOps, walk: Walk): boolean {
  return inTestCode(call, walk) && !inTestCode(value, walk);
}

function collectRoot(
  walk: Walk,
  appRoots: Root[],
  owner: TableOwner | null,
  root: Root,
): void {
  if (owner === null) {
    return;
  }
  if (owner.table === "app") {
    appRoots.push(root);
    return;
  }
  if (!walk.mounted.has(owner.name)) {
    walk.mounted.set(owner.name, root);
  }
}

/** Every keyword any pick in the roles names. */
function keywordsPicked(value: unknown, into: Set<string>): Set<string> {
  if (typeof value !== "object" || value === null) {
    return into;
  }
  if ("keyword" in value && typeof value.keyword === "string") {
    into.add(value.keyword);
  }
  for (const inner of Object.values(value)) {
    keywordsPicked(inner, into);
  }
  return into;
}

function inFile(walk: Walk, file: string, run: () => void): void {
  const previous = walk.file;
  walk.file = file;
  run();
  walk.file = previous;
}

/**
 * Every root the file writes: among the calls the module body runs, or
 * among the children of a call there, however deep, since a library's
 * hook such as `after_initialize do` can hold one. A table read `in` the
 * whole file lists every call the file writes, inside functions too, so
 * there is nothing more to look inside. In a file that is only there for
 * routes, a call that runs other code may write roots of its own.
 */
function rootsIn(
  { module, displayPath, onlyRoutes }: RouteSources["files"][number],
  walk: Walk,
): { owner: string; root: Root }[] {
  const scope = walk.table.roots.in ?? "moduleBody";
  const found: { owner: string; root: Root }[] = [];
  const visit = (call: CallOps): void => {
    const root = asRoot(call, displayPath, walk);
    if (root !== null) {
      found.push(root);
      return;
    }
    if (onlyRoutes === true) {
      const files = filesOpened(call, EMPTY_SCOPE, walk) ?? [];
      if (files === "unread") {
        const name = hasReceiver(call) ? call.calleeText() : nameOf(call);
        walk.gaps.push({ kind: "unread", file: displayPath, name });
        return;
      }
      found.push(...rootsOfFilesRun(files, walk));
    }
    if (scope === "file") {
      return;
    }
    const inner = childrenOf(
      { form: "call", call },
      walk.table.roots.children,
      null,
      walk,
    );
    for (const child of inner?.entries ?? []) {
      if (child.form === "call") {
        visit(child.call);
      }
    }
  };
  for (const call of module.calls(scope)) {
    visit(call);
  }
  return found;
}

function rootsOfFilesRun(
  files: readonly OpenedFile[],
  walk: Walk,
): { owner: string; root: Root }[] {
  return files.flatMap((file) => {
    if (walk.running.has(file.displayPath)) {
      return [];
    }

    walk.running.add(file.displayPath);
    const roots = rootsIn({ ...file, onlyRoutes: true }, walk);
    walk.running.delete(file.displayPath);
    return roots;
  });
}

function asRoot(
  call: CallOps,
  displayPath: string,
  walk: Walk,
): { owner: string; root: Root } | null {
  const rule = walk.table.roots;
  const kind = callName(call, walk);
  if (
    kind === null ||
    !Object.hasOwn(rule.kinds, kind) ||
    dropped(call, walk)
  ) {
    return null;
  }
  const owner = ownerWritten(call, rule, walk);
  const children =
    owner === null
      ? null
      : childrenOf({ form: "call", call }, rule.children, null, walk);
  if (owner === null || children === null) {
    return null;
  }
  return {
    owner,
    root: {
      kind,
      call,
      children: rootListAt(children, call),
      displayPath,
      names: walk.names,
    },
  };
}

/** Whether the root's function drops what it builds, which the walk then leaves out with every entry made on it. */
function dropped(call: CallOps, walk: Walk): boolean {
  const rule = walk.table.roots.unlessDropped;
  if (rule === undefined) {
    return false;
  }
  const owned = new Set([...Object.keys(walk.table.roles), ...rule.owned]);
  if (call.dropped?.(owned) !== true) {
    return false;
  }
  walk.dropped.add(call.site?.() ?? "");
  return true;
}

/** Whether a value a root would mount is dropped by its function the way a root can be, asked once per value. */
function droppedValue(value: CallOps, walk: Walk): boolean {
  const site = value.site?.() ?? "";
  const known = walk.kept.get(site);
  if (known !== undefined) {
    return !known;
  }
  const isDropped = dropped(value, walk);
  walk.kept.set(site, !isDropped);
  return isDropped;
}

/** A root's own list that did not read is said at the root call, where the router is created. */
function rootListAt(children: Children, call: CallOps): Children {
  return {
    ...children,
    entries: children.entries.map(
      (entry): Walked =>
        entry.form === "unread" && entry.reason === "listUnread"
          ? { ...entry, reason: "rootListUnread", at: call }
          : entry,
    ),
  };
}

/**
 * The scope a root's entries walk under: the path its carrier puts in
 * front, then the root's own, or no path claimed when either does not
 * read, read once for each root.
 */
function rootScope(root: CallOps, walk: Walk): Scope {
  const site = root.site?.() ?? "";
  const known = walk.rootScopes.get(site);
  if (known !== undefined) {
    return known;
  }
  const scope = withDoubts(
    { ...scopeOfRoot(root, walk), through: [root] },
    { built: root },
    walk,
  );
  walk.rootScopes.set(site, scope);
  return scope;
}

/**
 * The scope a root's own path and its carrier's give, read as the app's,
 * with nothing in front. A walk through a mount reads it under the mount
 * as `underRoot` says, since it is read once for every walk.
 */
function scopeOfRoot(root: CallOps, walk: Walk): Scope {
  const rule = walk.table.roots;
  if (rule.path === undefined && rule.carrier === undefined) {
    return EMPTY_SCOPE;
  }
  const ownValue = pickedFrom(root, rule.path ?? []);
  const own = prefixRead(ownValue, rule.noValue ?? "unreadable", EMPTY_SCOPE);
  const carried =
    rule.carrier === undefined
      ? NO_CARRIER
      : carriedPath(root, rule.carrier, walk);
  const front = carriedScope(carried, root, walk);
  const rootUnread: ScopeUnread = { reason: "rootPrefixUnread", router: root };
  const ownBase = prefixBase(ownValue, own, front, walk);
  if (ownBase !== null) {
    return withBase(EMPTY_SCOPE, ownBase, rootUnread, walk);
  }
  if (own.kind === "unreadable") {
    return withOwnUnread(front, rootUnread, walk);
  }
  return own.kind === "stated" ? scopeUnder(front, own.value, walk) : front;
}

/** The scope in front of a root's own path, which its carrier gives it. */
function carriedScope(carried: Carried, root: CallOps, walk: Walk): Scope {
  if (carried.kind === "based") {
    return withBase(
      EMPTY_SCOPE,
      carried.base,
      { reason: "carrierPrefixUnread", router: root },
      walk,
    );
  }
  const front = { ...EMPTY_SCOPE, pathPrefix: carried.path };
  return carried.kind === "path"
    ? front
    : withUnread(front, { reason: carried.reason, router: root }, walk);
}

/** The reasons a carrier gives a root no path. */
type CarrierUnread = Extract<
  ReceiverUnread,
  | "carrierSeveral"
  | "carrierUnfollowed"
  | "carrierShared"
  | "carrierPrefixUnread"
  | "carrierRegistrationUnread"
  | "carrierNested"
  | "carrierRegisteredTwice"
>;

/** What a root's carrier puts in front of the root's own path, or why that did not read, with the part of it that did. */
type Carried =
  | { readonly kind: "path"; readonly path: string }
  | { readonly kind: "based"; readonly base: BaseRead }
  | {
      readonly kind: "unread";
      readonly reason: CarrierUnread;
      readonly path: string;
    };

const NO_CARRIER: Carried = { kind: "path", path: "" };

function carrierUnread(reason: CarrierUnread, path = ""): Carried {
  return { kind: "unread", reason, path };
}

/**
 * What the value a root is built within, or is handed later, puts in
 * front of the root's path: the path its registration states, or else
 * the one its construction does, nothing for a construction from the
 * carrier's modules that states none, or why it gives the root no path.
 */
function carriedPath(root: CallOps, rule: CarrierRule, walk: Walk): Carried {
  const handed =
    rule.handedBy === undefined
      ? []
      : (receiversOf(walk).handed.get(root.site?.() ?? "") ?? []);
  const candidates = [root, ...handed].flatMap(
    (call) => pickedFrom(call, rule.at) ?? [],
  );
  if (candidates.length > 1) {
    return carrierUnread("carrierSeveral");
  }
  const [candidate] = candidates;
  if (candidate === undefined) {
    return NO_CARRIER;
  }
  const built = candidate.asCall?.({ follow: "namesAndFields" }) ?? null;
  if (built === null) {
    const shared = (candidate.asCalls?.() ?? []).length > 0;
    return carrierUnread(shared ? "carrierShared" : "carrierUnfollowed");
  }
  const name = carrierName(built, rule, walk);
  if (name === null) {
    return carrierUnread("carrierUnfollowed");
  }
  if (!Object.hasOwn(rule.paths, name)) {
    return NO_CARRIER;
  }
  const registered = registrationOf(built, rule, walk);
  if (registered.kind === "unplaced") {
    return carrierUnread(registered.reason);
  }
  if (registered.kind === "stated") {
    return { kind: "path", path: registered.value };
  }
  const own = carrierOwnPath(built, rule.paths[name] ?? [], rule, walk);
  return registered.kind === "unreadable"
    ? carrierUnread(
        "carrierRegistrationUnread",
        own.kind === "path" ? own.path : "",
      )
    : own;
}

/** The path a carrier is built with, nothing when it states none. */
function carrierOwnPath(
  built: CallOps,
  picks: readonly EntryPick[],
  rule: CarrierRule,
  walk: Walk,
): Carried {
  const value = pickedFrom(built, picks);
  const path = prefixRead(value, rule.noValue ?? "unreadable", EMPTY_SCOPE);
  const base = prefixBase(value, path, EMPTY_SCOPE, walk);
  if (base !== null) {
    return { kind: "based", base };
  }
  if (path.kind === "unreadable") {
    return carrierUnread("carrierPrefixUnread");
  }
  return { kind: "path", path: path.kind === "stated" ? path.value : "" };
}

/** The path a carrier's registration states in place of the carrier's own, or why the carrier is somewhere neither path says. */
type Registration =
  | PrefixRead
  | {
      readonly kind: "unplaced";
      readonly reason: Extract<
        CarrierUnread,
        "carrierNested" | "carrierRegisteredTwice"
      >;
    };

function registrationOf(
  carrier: CallOps,
  rule: CarrierRule,
  walk: Walk,
): Registration {
  const made = receiversOf(walk).registered.get(carrier.site?.() ?? "") ?? [];
  const [only, ...others] = made;
  if (rule.registeredBy === undefined || only === undefined) {
    return { kind: "unstated" };
  }
  if (others.length > 0) {
    return { kind: "unplaced", reason: "carrierRegisteredTwice" };
  }
  const onto = only.receiver();
  const ontoName = onto === null ? null : carrierName(onto, rule, walk);
  if (ontoName !== null && Object.hasOwn(rule.paths, ontoName)) {
    return { kind: "unplaced", reason: "carrierNested" };
  }
  const { path, noValue = "unreadable" } = rule.registeredBy;
  return prefixRead(pickedFrom(only, path), noValue, EMPTY_SCOPE);
}

/**
 * The name a carrier's construction is imported under from the carrier's
 * modules, read the way its own file imports it, as a name or off a
 * module it imports whole. Null for a construction from anywhere else.
 */
function carrierName(
  built: CallOps,
  rule: CarrierRule,
  walk: Walk,
): string | null {
  const module = receiversOf(walk).modules.get(built.file?.() ?? "");
  if (module === undefined) {
    return null;
  }
  const written = built.calleeText();
  const named = module.importedNames(rule.from).get(written);
  if (named !== undefined) {
    return named;
  }
  const dot = written.indexOf(".");
  const whole = module.importedWhole?.(rule.from) ?? new Set<string>();
  return dot > 0 && whole.has(written.slice(0, dot))
    ? written.slice(dot + 1)
    : null;
}

/** The value the first pick that gives one reads off a call, with only the keywords those picks name read. */
export function pickedFrom(
  call: CallOps,
  picks: readonly EntryPick[],
): ValueOps | undefined {
  const keywords = picks.flatMap((pick) =>
    "keyword" in pick ? [pick.keyword] : [],
  );
  return firstPicked(callArgs(call, keywords, {}), picks);
}

/**
 * The owner as the source writes it before `.<calledOn>`, such as
 * `Rails.application`, or "" for a root called bare or on a module the
 * file imports whole. Null when the call is not made where the rule says.
 */
function ownerWritten(
  call: CallOps,
  rule: RouteTableDeclaration["roots"],
  walk: Walk,
): string | null {
  if (rule.calledOn === undefined) {
    return hasReceiver(call) && !walk.names.has(call.calleeText()) ? null : "";
  }
  const receiver = call.receiver();
  const suffix = `.${rule.calledOn}`;
  const written = receiver?.calleeText() ?? "";
  if (receiver?.method() !== rule.calledOn || !written.endsWith(suffix)) {
    return null;
  }
  return written.slice(0, -suffix.length);
}

/** The name an entry is matched against the roles by: its method, or the name it calls bare. */
function nameOf(call: CallOps): string {
  return call.method() ?? call.calleeText();
}

/**
 * The name a call is matched against the roots and roles by. Where the
 * table says which modules its names come from, that is the name the
 * module exports, for a call made bare on a name the file imports from
 * one of them or made on a module the file imports whole, and null for
 * any other call.
 */
function callName(call: CallOps, walk: Walk): string | null {
  return callNameIn(call, walk.names, walk.table);
}

function callNameIn(
  call: CallOps,
  names: ReadonlyMap<string, string>,
  table: RouteTableDeclaration,
): string | null {
  if (table.from === undefined) {
    return nameOf(call);
  }
  const written = hasReceiver(call) ? call.calleeText() : nameOf(call);
  return names.get(written) ?? null;
}

/** The name an element is matched against the roles by: its tag, read the way a call's name is. */
function elementName(value: ValueOps, walk: Walk): string | null {
  const written = value.tag?.()?.source?.() ?? null;
  if (written === null || walk.table.from === undefined) {
    return written;
  }
  return walk.names.get(written) ?? null;
}

const ENTRY_NAMES: {
  readonly [F in EntrySource["form"]]: (
    source: Extract<EntrySource, { form: F }>,
    walk: Walk,
  ) => string | null;
} = {
  call: (source, walk) => callName(source.call, walk),
  element: (source, walk) => elementName(source.value, walk),
  object: (_source, walk) => walk.table.objects ?? null,
};

function entryName(source: EntrySource, walk: Walk): string | null {
  const read = ENTRY_NAMES[source.form] as (
    source: EntrySource,
    walk: Walk,
  ) => string | null;
  return read(source, walk);
}

/** Whether the call is written on a receiver, which an entry never is. */
function hasReceiver(call: CallOps): boolean {
  return call.calleeText() !== nameOf(call);
}

/** The call's positional arguments, leaving out a position the call writes nothing readable at. */
function positionalOf(call: CallOps): ValueOps[] {
  const positional: ValueOps[] = [];
  for (let at = 0; at < call.argumentCount(); at++) {
    const value = call.valueAt(at);
    if (value !== null) {
      positional.push(value);
    }
  }
  return positional;
}

/** The entries an entry's children are, or null when it has none where the rule says. */
function childrenOf(
  source: EntrySource,
  rule: ChildrenIn,
  args: EntryArgs | null,
  walk: Walk,
): Children | null {
  const read = CHILDREN_READERS[rule.in] as (
    source: EntrySource,
    rule: ChildrenIn,
    args: EntryArgs | null,
    walk: Walk,
  ) => Children | null;
  const children = read(source, rule, args, walk);
  return children === null || source.form !== "call"
    ? children
    : reachedFrom(source.call, children, walk);
}

/**
 * The entries a call reaches, without the ones production makes when only
 * tests run the call. A test that hands its own app to a function that
 * adds production's routes doesn't change where production serves them.
 */
function reachedFrom(call: CallOps, children: Children, walk: Walk): Children {
  if (!inTestCode(call, walk)) {
    return children;
  }
  return {
    ...children,
    entries: children.entries.filter((item) => {
      const written = callWritten(item);
      return written === null || inTestCode(written, walk);
    }),
  };
}

/** The call an entry is written as, or null for one that is an element, an object or unread. */
function callWritten(item: Walked): CallOps | null {
  if (item.form === "receiver" || item.form === "helper") {
    return callOfMade(item);
  }
  return "call" in item ? item.call : null;
}

function callsAsChildren(calls: readonly CallOps[]): Children {
  return {
    entries: calls.map((call): EntrySource => ({ form: "call", call })),
    list: null,
  };
}

const CHILDREN_READERS: {
  readonly [K in ChildrenIn["in"]]: (
    source: EntrySource,
    rule: Extract<ChildrenIn, { in: K }>,
    args: EntryArgs | null,
    walk: Walk,
  ) => Children | null;
} = {
  block: (source) => {
    const block =
      source.form === "call" ? (source.call.block?.() ?? null) : null;
    return block === null ? null : callsAsChildren(block.bodyCalls?.() ?? []);
  },
  callback: (source, rule, _args, walk) => {
    const handed =
      source.form === "call" ? positionalOf(source.call)[rule.at] : undefined;
    return handed === undefined ? null : callbackEntries(handed, walk);
  },
  list: (source, rule, args, walk) => {
    const keywords = "keyword" in rule.pick ? [rule.pick.keyword] : [];
    const list = picked(args ?? argsOf(source, keywords, {}), rule.pick);
    if (list === undefined) {
      return null;
    }
    if (walk.table.objects === undefined) {
      return callsAsChildren(
        list.items().flatMap((item) => item.asCall?.() ?? []),
      );
    }
    return objectsListed(list, walk);
  },
  elements: (source) =>
    source.form === "element"
      ? {
          entries: (source.value.elementsWithin?.() ?? []).map(
            (value): EntrySource => ({ form: "element", value }),
          ),
          list: null,
        }
      : null,
  chain: (source, rule, _args, walk) =>
    source.form === "call" ? chainOf(source.call, rule, walk) : null,
  receiver: (source, _rule, _args, walk) => {
    const site = source.form === "call" ? source.call.site?.() : undefined;
    if (site === undefined) {
      return null;
    }
    const { byValue, returnedRouters } = receiversOf(walk);
    const value = returnedRouters.entryAt(site)?.value?.site?.() ?? site;
    return {
      entries: byValue.get(value) ?? [],
      list: value,
    };
  },
};

/**
 * The entries in the body of a function an entry is handed: the calls it
 * writes bare, and the calls made on its first parameter, in source
 * order. A call made on the parameter is read through the role for its
 * method, so it is left out of the bare ones.
 */
function callbackEntries(handed: ValueOps, walk: Walk): Children {
  const fn = handed.function?.() ?? handed;
  const key = parameterKey(fn, 0);
  const made =
    key === null ? [] : (receiversOf(walk).byParameter.get(key) ?? []);
  const madeKeys = new Set(made.map((item) => keyOf(callOfMade(item))));
  const bare = (handed.bodyCalls?.() ?? [])
    .filter((call) => !madeKeys.has(keyOf(call)))
    .map((call): BareCall => ({ form: "call", call }));
  const entries: (BareCall | Made)[] = [...bare, ...made];
  if (walk.sources.routerFlow !== undefined) {
    return { entries, list: null };
  }
  const inOrder = wrapsAsItGoes(walk.table) ? byEnd : bySourceOrder;
  return {
    entries: entries.sort((a, b) =>
      inOrder(siteOf(callOfItem(a)), siteOf(callOfItem(b))),
    ),
    list: null,
  };
}

type BareCall = Extract<EntrySource, { form: "call" }>;

/** The call an entry made on a value or a parameter is written as. */
function callOfMade(item: Made): CallOps {
  return item.form === "receiver" ? item.entry.call : item.helper.call;
}

function callOfItem(item: BareCall | Made): CallOps {
  return item.form === "call" ? item.call : callOfMade(item);
}

/**
 * The key the entries made on a function's parameter at a position are
 * found by, or null for ops that cannot say where the function is.
 */
function parameterKey(fn: ValueOps, at: number): string | null {
  const site = fn.site?.();
  return site === undefined ? null : `${site}#${at}`;
}

/**
 * The links of the chain after a call, or of the one written in its
 * argument at `at`, or null when that argument comes to no call.
 */
function chainOf(call: CallOps, rule: ChainRule, walk: Walk): Children | null {
  // The links after a value are its own, so a mount that leads back into
  // the value is a cycle.
  if (rule.at === undefined) {
    const site = siteOf(call);
    const isSame = (list: string): boolean => list.startsWith(`${site}<`);
    return {
      entries: linksOf(chainAfter(call, walk), rule, false),
      list: walk.opened.find(isSame) ?? site,
    };
  }
  const written = positionalOf(call)[rule.at];
  const last = written?.asCall?.({ follow: "writtenAs" }) ?? null;
  if (last === null) {
    return null;
  }
  const first = chainStart(last);
  return {
    entries: linksOf([first, ...chainAfter(first, walk)], rule, true),
    list: null,
  };
}

/** The chains a value read inside these calls is the end of, or null when they don't read or the table doesn't read chains. */
function chainsTo(
  value: ValueOps | null | undefined,
  writtenIn: CallOps,
  into: CallInto | null,
  walk: Walk,
): readonly Chain[] | null {
  const isAsked = value !== undefined && value !== null;
  if (!isAsked || !readsChains(walk.table)) {
    return null;
  }
  return chainsBehind(
    value,
    { body: bodyRunIn(writtenIn), into },
    {
      isStart: (call) => {
        const names = namesByFile(walk).get(call.file?.() ?? "");
        return (
          names !== undefined &&
          chainStartName(call, names, walk.table) !== null
        );
      },
      callersOf: (fn) =>
        callersOfFunction(fn, walk)?.filter(
          (call) => !inTestCode(call, walk),
        ) ?? [],
    },
  );
}

/** Every call to a function, in the order the files are read, or null when the function can't say. */
function callersOfFunction(
  fn: ValueOps,
  walk: Walk,
): readonly CallOps[] | null {
  const site = fn.site?.() ?? "";
  const known = walk.callers.get(site);
  if (known !== undefined) {
    return known;
  }
  const said = fn.callers?.() ?? null;
  const callers = said === null ? null : inFilesRead(said, walk);
  walk.callers.set(site, callers);
  return callers;
}

/** The calls that a file the table reads lists as its own, in the order it lists them. A file can leave some out, such as the ones in a function nothing calls. */
function inFilesRead(calls: readonly CallOps[], walk: Walk): CallOps[] {
  const byFile = new Map<string, CallOps[]>();
  for (const call of calls) {
    pushTo(byFile, call.file?.() ?? "", call);
  }
  return walk.sources.files.flatMap(({ module }) => {
    const here = byFile.get(module.path());
    if (here === undefined) {
      return [];
    }

    const places = placesOfCalls(module, walk);
    const placeOf = (call: CallOps) => places.get(keyOf(call)) ?? -1;
    return here
      .filter((call) => placeOf(call) >= 0)
      .sort((a, b) => placeOf(a) - placeOf(b));
  });
}

/** Where each call comes in a file's own list, kept for the walk since every function called in the file asks. */
function placesOfCalls(
  module: ModuleOps,
  walk: Walk,
): ReadonlyMap<string | CallOps, number> {
  const known = walk.callPlaces.get(module.path());
  if (known !== undefined) {
    return known;
  }

  const places = new Map(
    module.calls("file").map((call, place) => [keyOf(call), place] as const),
  );
  walk.callPlaces.set(module.path(), places);
  return places;
}

/** The entries of the router that chains from one call lead to, or null when a root's entries aren't links. */
function rootLinks(chains: readonly Chain[], walk: Walk): Children | null {
  const { children } = walk.table.roots;
  const [first] = chains;
  if (children.in !== "chain" || first === undefined) {
    return null;
  }
  const links = new Map(
    chains.flatMap((chain) =>
      chain.links.map((link) => [keyOfLink(link), link] as const),
    ),
  );
  const entries = linksRead([...links.values()], children, null);
  return reachedFrom(
    first.start.call,
    { entries, list: keyOfLink(first.start) },
    walk,
  );
}

/** The links of the chain in an entry's argument, read back from its end, or null when they don't read that way. */
function linksWritten(
  rule: ChildrenIn,
  source: EntrySource,
  scope: Scope,
  walk: Walk,
): Children | null {
  if (rule.in !== "chain" || rule.at === undefined || source.form !== "call") {
    return null;
  }
  const written = positionalOf(source.call)[rule.at];
  const chains = chainsTo(written, source.call, callsAround(scope.frame), walk);
  return chains === null
    ? null
    : {
        entries: chains.flatMap(({ start, links }) =>
          linksRead([start, ...links], rule, start),
        ),
        list: null,
      };
}

/** Links read back from the value they lead to, as entries. */
function linksRead(
  links: readonly ChainLink[],
  { passes = [] }: ChainRule,
  first: ChainLink | null,
): LinkItem[] {
  return links.map((link) => ({
    form: "link",
    call: link.call,
    first: link === first,
    passes,
    into: link.into,
  }));
}

/** A chain's links as entries, the first named the way a root is when the chain starts with a call made on nothing. */
function linksOf(
  links: readonly CallOps[],
  rule: ChainRule,
  startsBare: boolean,
): LinkItem[] {
  const passes = rule.passes ?? [];
  return links.map((call, position) => ({
    form: "link",
    call,
    first: startsBare && position === 0,
    passes,
  }));
}

/** What a call can be told apart by in a walk: its site, or the ops themselves for an adapter that cannot say. */
function keyOf(call: CallOps): string | CallOps {
  return call.site?.() ?? call;
}

/**
 * The links after a call in its chain, in the order they run: the call
 * chained on what it returns, or each call made on the name it is kept
 * in, then the links after each of those. A link reached twice is read
 * once.
 */
function chainAfter(call: CallOps, walk: Walk): CallOps[] {
  const seen = new Set<string | CallOps>([keyOf(call)]);
  const links: CallOps[] = [];
  const visit = (at: CallOps): void => {
    for (const next of linksOn(at, walk)) {
      if (seen.has(keyOf(next))) {
        continue;
      }

      seen.add(keyOf(next));
      links.push(next);
      visit(next);
    }
  };
  visit(call);
  return links;
}

/** The calls made on what a call returns: the one chained on it in place, and those made on a name it is kept in. */
function linksOn(call: CallOps, walk: Walk): CallOps[] {
  const site = call.site?.();
  const kept =
    site === undefined ? [] : (chainsOf(walk).get(site) ?? ([] as const));
  const chained = call.chainedOn?.() ?? null;
  if (chained === null) {
    return [...kept];
  }
  return [chained, ...kept.filter((one) => keyOf(one) !== keyOf(chained))];
}

/** The calls a call is made on: its receiver, or each call a name it is made on was written as. */
function callsBefore(call: CallOps): readonly CallOps[] {
  const receiver = call.receiver();
  if (receiver !== null) {
    return [receiver];
  }
  return (call.receiverCalls?.() ?? []).filter(
    (one) => keyOf(one) !== keyOf(call),
  );
}

/** The calls a link of a chain comes after. For a chain that starts at a call to a function with several returns, that's each call it returns. */
function linksBefore(call: CallOps): readonly CallOps[] {
  const returned = call.receiver()?.returnedCalls?.() ?? [];
  return returned.length > 0 ? returned : callsBefore(call);
}

/**
 * The first call of the chain a call ends: the call it is made on, and
 * that one's in turn, back to a call made on nothing. A call made on a
 * name written as two values goes back through both, and stops where
 * the two do not come to one first call.
 */
function chainStart(
  call: CallOps,
  passed: ReadonlySet<string | CallOps> = new Set(),
): CallOps {
  const here = new Set([...passed, keyOf(call)]);
  const starts = distinctCalls(
    linksBefore(call)
      .filter((before) => !here.has(keyOf(before)))
      .map((before) => chainStart(before, here)),
  );
  const [only] = starts;
  return only !== undefined && starts.length === 1 ? only : call;
}

/** Each first call the chain a call ends may have, several where a call on the way is made on one of several values. */
function chainStarts(call: CallOps, walk: Walk): readonly CallOps[] {
  return startsFrom(call, walk, new Set()).calls;
}

/** The starts, and whether they are all of them. A chain that leads back into itself, as one built in a loop does, stops where the search already is. */
function startsFrom(
  call: CallOps,
  walk: Walk,
  inside: Set<string | CallOps>,
): { readonly calls: readonly CallOps[]; readonly isWhole: boolean } {
  const key = keyOf(call);
  const known = walk.starts.get(key);
  if (known !== undefined) {
    return { calls: known, isWhole: true };
  }

  const before = linksBefore(call);
  if (before.length === 0) {
    return { calls: [call], isWhole: true };
  }

  inside.add(key);
  const each = before
    .filter((one) => !inside.has(keyOf(one)))
    .map((one) => startsFrom(one, walk, inside));
  inside.delete(key);
  const calls = distinctCalls(each.flatMap((one) => one.calls));
  const isWhole =
    inside.size === 0 ||
    (each.length === before.length && each.every((one) => one.isWhole));
  if (isWhole) {
    walk.starts.set(key, calls);
  }
  return { calls, isWhole };
}

/**
 * Whether a link is on a router around the one being walked. After
 * `app = nest_under(app)`, a call on `app` may be on either router, and a
 * walk that came into the inner one through the outer one knows it is the
 * outer one's.
 */
function isOnRouterAround(link: CallOps, scope: Scope, walk: Walk): boolean {
  const here = scope.mounts.at(-1)?.value;
  if (here === undefined) {
    return false;
  }

  const starts = chainStarts(link, walk);
  return (
    starts.length > 1 &&
    starts.some(
      (start) => keyOf(start) !== keyOf(here) && isAround(start, scope),
    )
  );
}

function distinctCalls(calls: readonly CallOps[]): CallOps[] {
  const seen = new Set<string | CallOps>();
  return calls.filter((call) => {
    const key = keyOf(call);
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function chainsOf(walk: Walk): ReadonlyMap<string, readonly CallOps[]> {
  walk.chains ??= indexChains(walk);
  return walk.chains;
}

/**
 * The calls made on each value in the files read, by the site of each
 * call they are made on, for a chain kept in a name. Each call to a
 * method a link can have is one, and so is each call such a call is made
 * on, back to the start of its chain, so a link no role reads is found
 * between two that are. Each list is in source order.
 */
function indexChains(walk: Walk): ReadonlyMap<string, readonly CallOps[]> {
  const after = new Map<string, CallOps[]>();
  const indexed = new Set<string>();
  const add = (call: CallOps): void => {
    const site = call.site?.();
    if (site === undefined || indexed.has(site)) {
      return;
    }
    indexed.add(site);
    for (const before of linksBefore(call)) {
      const key = before.site?.();
      if (key !== undefined) {
        pushTo(after, key, call);
      }
      add(before);
    }
  };
  const methods = linkMethods(walk.table);
  for (const { module } of walk.sources.files) {
    for (const call of callsTo(module, methods)) {
      add(call);
    }
  }
  for (const calls of after.values()) {
    calls.sort((a, b) => bySourceOrder(siteOf(a), siteOf(b)));
  }
  return after;
}

/** The methods a link of the table's chains can be called with: a role's, one a chain passes, and one that serves the app. */
function linkMethods(table: RouteTableDeclaration): Set<string> {
  return new Set([
    ...Object.keys(table.roles),
    ...chainRules(table).flatMap((rule) => rule.passes ?? []),
    ...(table.roots.servedBy?.methods ?? []),
  ]);
}

function chainRules(table: RouteTableDeclaration): ChainRule[] {
  return everyChildrenRule(table).filter(
    (rule): rule is ChainRule => rule.in === "chain",
  );
}

/** Whether some entry's children are the links of a chain. */
function readsChains(table: RouteTableDeclaration): boolean {
  return chainRules(table).length > 0;
}

/**
 * The entries a list of objects writes. A spread, or an item written as
 * anything but an object, is unread where it is. A value that is no list
 * is unread where the pick read it, unless it is an element or a call
 * that turns elements into entries, whose elements are read where they
 * are written. A list reached again inside itself stops.
 */
function objectsListed(list: ValueOps, walk: Walk): Children {
  if (list.form?.() === "element" || turnsElementsIntoEntries(list, walk)) {
    return { entries: [], list: null };
  }
  const listed = list.listed?.() ?? null;
  if (listed === null) {
    return {
      entries: [{ form: "unread", reason: "listUnread", value: list }],
      list: null,
    };
  }
  if (walk.opened.includes(listed.key)) {
    return { entries: [], list: null };
  }
  return {
    entries: listed.entries.map(({ form, value }) => listItemOf(form, value)),
    list: listed.key,
  };
}

function listItemOf(form: "value" | "spread", value: ValueOps): Walked {
  if (form === "spread") {
    return { form: "unread", reason: "spread", value };
  }
  return value.form?.() === "object"
    ? { form: "object", value }
    : { form: "unread", reason: "notAnEntry", value };
}

function turnsElementsIntoEntries(value: ValueOps, walk: Walk): boolean {
  const call = value.asCall?.() ?? null;
  const name = call === null ? null : callName(call, walk);
  return name !== null && (walk.table.elementLists ?? []).includes(name);
}

function receiversOf(walk: Walk): Receivers {
  walk.receivers ??= indexReceivers(walk);
  return walk.receivers;
}

/**
 * Every entry made on a value in the files read, by the value its
 * receiver comes to: the decorators of a serves role whose handler is
 * decorated, and the calls of the other roles. An entry whose receiver
 * comes to no one call and is a parameter of the function it is written
 * in is kept by that parameter, and each call that hands a router to such
 * a function is an entry of what it hands. Each mount written in a loop
 * the table cannot list is kept as well, and so is each call that hands
 * a root a carrier or registers one.
 */
function indexReceivers(walk: Walk): Receivers {
  const decoratedRoles = rolesFoundBy("decorator", walk.table);
  const calledRoles = rolesFoundBy("call", walk.table);
  const carrier = carrierMethods(walk.table.roots.carrier);
  const byValue = new Map<string, Made[]>();
  const onParameter = readsParameters(walk.table);
  const onParameters: OnParameters = {
    byParameter: new Map(),
    inFunction: new Map(),
    functions: new Map(),
    madeIn: new Map(),
  };
  const entries: ReceiverEntry[] = [];
  const decorated: ReceiverEntry[] = [];
  const unlisted: ReceiverEntry[] = [];
  const mountedBy = new Map<string, ReceiverEntry[]>();
  const mounts: Receivers["mounts"][number][] = [];
  const names = namesByFile(walk);
  const handed = new Map<string, CallOps[]>();
  const registered = new Map<string, CallOps[]>();
  const modules = new Map<string, ModuleOps>();
  const lost: Lost[] = [];
  for (const { module } of walk.sources.files) {
    modules.set(module.path(), module);
    const decoratedInFile = decoratedEntries(
      module,
      decoratedRoles,
      names.get(module.path()) ?? null,
      walk,
    );
    const called = callsTo(module, new Set([...calledRoles, ...carrier]));
    const inFile = [
      ...decoratedInFile,
      ...calledEntries(called, calledRoles, walk.table),
    ].sort((a, b) =>
      bySourceOrder(a.call.site?.() ?? "", b.call.site?.() ?? ""),
    );
    indexCarrierCalls(called, walk, { handed, registered });
    entries.push(...inFile);
    for (const entry of inFile) {
      if (entry.decorated !== null) {
        decorated.push(entry);
      }
      const mounted = valueMounted(entry, walk);
      if (mounted?.kind === "unlisted") {
        unlisted.push(entry);
      }
      if (mounted?.kind === "values") {
        const values = mounted.values
          .map(({ call }) => call)
          .filter((one) => !onlyTestsSay(entry.call, one, walk));
        mounts.push({ entry, values });
        for (const one of values) {
          pushTo(mountedBy, siteOf(one), entry);
        }
      }
    }
  }
  const returnedRouters = routersReturned(entries, walk.table);
  for (const entry of entries) {
    const on = returnedRouters.entryOn(entry);
    const parameter = onParameter ? parameterOf(on, walk) : null;
    const value = on.value?.site?.();
    // On a parameter, the calls that hand it the router say when it is lost.
    const isUnplaced = parameter === null && on.value !== null;
    if (isUnplaced && !isTablesCall(on.value, names, walk)) {
      lost.push({
        item: { form: "receiver", entry },
        on: { on: on.call },
        among: [],
      });
    }
    if (parameter !== null) {
      madeOnParameter(onParameters, parameter, { form: "receiver", entry });
    }
    if (parameter === null && value !== undefined) {
      pushTo(byValue, value, { form: "receiver", entry });
    }
    if (parameter === null && on.value === null) {
      const receiver = on.call.receiverValue?.() ?? null;
      const looped = routersLooped(receiver, returnedRouters, walk);
      for (const one of looped) {
        pushTo(byValue, siteOf(one), { form: "receiver", entry });
      }
      if (looped.length === 0) {
        lost.push({
          item: { form: "receiver", entry },
          on: { on: on.call },
          among: on.shared,
        });
      }
    }
  }
  const callees = calleesRead(walk, calledRoles);
  indexHelperCalls(
    walk,
    callees,
    byValue,
    onParameters,
    returnedRouters,
    lost,
    names,
  );
  const builders = indexPerCaller(walk, byValue, onParameters);
  const untraced = placeLost(lost, names, byValue, walk);
  const { byParameter } = onParameters;
  const order = runOrder(
    walk.sources.files,
    callees.every,
    walk.sources.programStarts,
    walk.sources.routerFlow?.isDeferred,
  );
  const onOneOfSeveral = takeFromSeveral(
    byValue,
    byParameter,
    names,
    builders,
    order,
    walk,
  );
  tellApart(byValue, walk);
  const hasApart = [...byValue.values()].some((made) =>
    made.some(({ only }) => only !== undefined),
  );
  const ordered = wrapsAsItGoes(walk.table)
    ? inRunOrder(byValue, onParameters, order, builders)
    : { byValue, byParameter };
  return {
    ...ordered,
    hasApart,
    untraced: [
      ...untraced,
      ...onOneOfSeveral,
      ...runUnseen(ordered.byParameter, onParameters, walk),
    ],
    returnedRouters,
    decorated,
    unlisted,
    mountedBy,
    mounts,
    names,
    handed,
    registered,
    modules,
  };
}

/** An entry whose router comes to no one call. */
interface Lost {
  readonly item: Made;
  readonly on: RouterWritten;
  /** Each call the router may be, when the source says which. */
  readonly among: readonly CallOps[];
}

/**
 * Puts each entry on a name that may be one of several routers among the
 * entries of each, and gives back the ones on a router the table can't
 * trace. Only an adapter that says where routers go has either, and only
 * outside test code.
 */
function placeLost(
  lost: readonly Lost[],
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
  byValue: Map<string, Made[]>,
  walk: Walk,
): Untraced[] {
  const flow = walk.sources.routerFlow;
  if (flow === undefined) {
    return [];
  }
  return lost.flatMap(({ item, on, among }) => {
    const isSettled = among.every((one) => isTablesCall(one, names, walk));
    if (among.length > 0 && isSettled) {
      const amongst = among.map(siteOf).sort().join(" ");
      for (const site of new Set(among.map(siteOf))) {
        pushTo(byValue, site, {
          ...item,
          ...(among.length > 1 ? { amongst } : {}),
        });
      }
      return [];
    }
    const call = callOfMade(item);
    const isTest = walk.sources.programStarts?.isTest(call.file?.() ?? "");
    return isTest !== true && flow.isOnRouter(on)
      ? [{ on, items: [item] }]
      : [];
  });
}

/** Whether an entry on the router of only some objects is on the one the walk is inside, or null when that can't be told. */
function isOnConstruction(
  only: readonly Construction[] | undefined,
  { construction }: Scope,
): boolean | null {
  return only === undefined || construction === null
    ? null
    : isAmong(only, construction);
}

/** The items under a scope, without the ones on another object's router. */
function onConstruction(
  items: readonly Walked[],
  scope: Scope,
  walk: Walk,
): readonly Walked[] {
  if (!walk.receivers?.hasApart) {
    return items;
  }
  const isOn = (item: Made): boolean => {
    if (item.only === undefined) {
      return true;
    }
    const known = isOnConstruction(item.only, scope);
    if (known !== null) {
      if (known) {
        walk.placed.add(placeKey(item));
      }
      return known;
    }
    walk.undecided.add(placeKey(item));
    // With a flow, `untraced` lists an entry some walk couldn't decide on.
    return walk.sources.routerFlow === undefined;
  };
  return items.flatMap((item): Walked[] => {
    if (item.form === "rebuilt") {
      const made = item.made.filter((one) => isOn(one.item));
      return [{ ...item, made }];
    }
    const isMade = item.form === "receiver" || item.form === "helper";
    return isMade && !isOn(item) ? [] : [item];
  });
}

function constructionsOf(walk: Walk): Constructions | null {
  const { constructions: asked, routerFlow, programStarts } = walk.sources;
  if (asked === undefined) {
    return null;
  }
  walk.constructions ??= constructions({
    loopAround: asked.loopAround,
    callersOf: (fn) =>
      routerFlow?.mayRunUnseen(fn.site?.() ?? "") === true
        ? null
        : (callersOfFunction(fn, walk)?.filter(
            (call) => programStarts?.isTest(call.file?.() ?? "") !== true,
          ) ?? null),
  });
  return walk.constructions;
}

/** An entry with the objects whose router it is on, when each of them has one router built at the call. */
function withConstructions(item: Made, built: CallOps, walk: Walk): Made {
  const reads = constructionsOf(walk);
  const found = reads === null ? null : constructionsOn(item, reads);
  return reads !== null && found !== null && reads.hasOneEach(built, found)
    ? { ...item, only: found }
    : item;
}

function constructionsOn(
  item: Made,
  reads: Constructions,
): readonly Construction[] | null {
  if (item.form === "receiver") {
    const { call } = item.entry;
    return reads.of(call.receiverValue?.() ?? null, call);
  }
  const { call, callee, at, reaches } = item.helper;
  if (reaches === undefined) {
    return reads.of(call.valueAt(at), call);
  }
  const { on = null } = "on" in reaches ? reaches : {};
  const { passedTo = null } = "passedTo" in reaches ? reaches : {};
  const inner = on ?? passedTo;
  const router =
    "at" in reaches
      ? reaches.passedTo.valueAt(reaches.at)
      : (on?.receiverValue?.() ?? null);
  return inner === null
    ? null
    : reads.reachedFrom(router, inner, { callee, call });
}

/** Marks each entry on a router that one call builds for several objects, for a table with no `routerFlow` to say which entries are in doubt. */
function tellApart(byValue: Map<string, Made[]>, walk: Walk): void {
  if (
    walk.sources.constructions === undefined ||
    walk.sources.routerFlow !== undefined
  ) {
    return;
  }
  for (const [router, made] of byValue) {
    const built = builderOf(made, router, walk);
    if (built !== undefined && bodyRunIn(built) !== null) {
      byValue.set(
        router,
        made.map((item) => withConstructions(item, built, walk)),
      );
    }
  }
}

/** The object whose router a mount mounts, or null when the source doesn't say which one of several it is. */
function constructionMounted(
  value: ValueOps | undefined,
  mount: CallOps | null,
  router: CallOps,
  scope: Scope,
  walk: Walk,
): Construction | null {
  if (mount === null || !receiversOf(walk).hasApart) {
    return null;
  }
  const reads = constructionsOf(walk);
  const found = reads?.of(value ?? null, mount, callsAround(scope.frame)) ?? [];
  const within =
    found.length > 1
      ? found.filter((one) => isOnConstruction([one], scope) === true)
      : found;
  const [only, ...others] = within;
  return only !== undefined &&
    others.length === 0 &&
    reads?.hasOneEach(router, [only]) === true
    ? only
    : null;
}

/** The scope inside a call that makes one, as the scope made by the calls the walk came through. A function that returns a group makes another at each call. */
function insideScope(made: CallOps, scope: Scope, walk: Walk): Scope {
  if (scope.frame === null || !receiversOf(walk).hasApart) {
    return scope;
  }
  const construction = constructionsOf(walk)?.madeIn(
    made,
    callsAround(scope.frame),
  );
  return construction == null ? scope : { ...scope, construction };
}

function callsAround(frame: Frame | null): CallInto | null {
  return frame === null
    ? null
    : {
        callee: frame.callee,
        call: frame.call,
        outer: callsAround(frame.outer.frame),
      };
}

/**
 * Takes out of each router's entries the ones that may be on another
 * router the same call builds, as `a.Get(...)` is after `a := build()`
 * and `b := build()`, and gives them back as entries the table can't
 * trace. A scope made twice on one router at one path serves the same
 * paths each time, so only what it registers around its routes is taken.
 */
function takeFromSeveral(
  byValue: Map<string, Made[]>,
  byParameter: ReadonlyMap<string, readonly Made[]>,
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
  builders: ReadonlyMap<string, CallOps>,
  { callersOf }: RunOrder,
  walk: Walk,
): Untraced[] {
  const { routerFlow: flow, programStarts: starts = NO_STARTS } = walk.sources;
  if (flow === undefined) {
    return [];
  }

  const isMadeAgain = madeAgain({
    callersOf,
    starts,
    loopAround: flow.loopAround,
  });
  const isAnother = (
    built: CallOps,
    { item, call }: { item: Made; call: CallOps },
  ): boolean => {
    if (!isMadeAgain(built, call)) {
      return false;
    }
    if (
      isRootCall(built, names, walk) ||
      registersAround(item, byParameter, walk) ||
      // `e.Group("/" + v)` is at another path for each `v` its function is passed.
      flow.readsParameters({ on: built })
    ) {
      return true;
    }
    const outer = routerSettled(
      built.receiverValue?.() ?? null,
      built,
      callersOf,
      walk,
    );
    return outer === null || isAnother(outer, { item, call });
  };
  const taken: Untraced[] = [];
  for (const [router, made] of byValue) {
    const built = builderOf(made, router, walk) ?? builders.get(router);
    if (built === undefined || !isTablesCall(built, names, walk)) {
      continue;
    }
    const afterwards = made.filter((item) => {
      const call = callOfMade(item);
      return !starts.isTest(call.file?.() ?? "") && isMadeAgain(built, call);
    });
    const others = new Set(
      afterwards.filter((item) =>
        isAnother(built, { item, call: callOfMade(item) }),
      ),
    );
    if (others.size === 0) {
      continue;
    }
    // A walk that knows whose router it is in takes the rest for being on it, so either all of these are told apart or none is.
    const told = new Map(
      afterwards.map((item) => [item, withConstructions(item, built, walk)]),
    );
    const isTold = afterwards.every(
      (item) => others.has(item) || told.get(item)?.only !== undefined,
    );
    const kept = made.flatMap((item) => {
      const placed = isTold ? told.get(item) : undefined;
      if (placed === undefined && !others.has(item)) {
        return [item];
      }
      const items = [placed ?? item];
      taken.push({ on: routerWrittenIn(item), items, isOneOfSeveral: true });
      return placed?.only === undefined ? [] : [placed];
    });
    byValue.set(router, kept);
  }
  return taken;
}

/** The call that built the router a value is, or null when it isn't the same one at each call of the function whose parameter the value is. */
function routerSettled(
  value: ValueOps | null,
  writtenIn: CallOps,
  callersOf: RunOrder["callersOf"],
  walk: Walk,
  passed: ReadonlySet<string> = new Set(),
): CallOps | null {
  if (value === null) {
    return null;
  }

  const parameter = parameterWritten(value, writtenIn, false, walk);
  if (parameter === null) {
    return routerBuilt(value, walk);
  }

  const { key, fn } = parameter;
  const at = value.parameterAt?.(fn) ?? null;
  if (at === null || passed.has(key)) {
    return null;
  }

  const inner = new Set([...passed, key]);
  const handed = callersOf(fn.site?.() ?? "")
    .filter(
      (call) =>
        walk.sources.programStarts?.isTest(call.file?.() ?? "") !== true,
    )
    .map((call) =>
      routerSettled(call.valueAt(at), call, callersOf, walk, inner),
    );
  const [first = null] = handed;
  const isOne =
    first !== null &&
    handed.every((one) => one !== null && siteOf(one) === siteOf(first));
  return isOne ? first : null;
}

/** The call that built the router at a site, off an entry made on it or a call that hands it on. */
function builderOf(
  made: readonly Made[],
  router: string,
  walk: Walk,
): CallOps | undefined {
  for (const item of made) {
    const handed =
      item.form === "helper" ? item.helper.call.valueAt(item.helper.at) : null;
    const built =
      item.form === "receiver"
        ? item.entry.value
        : handed && routerBuilt(handed, walk);
    if (built?.site?.() === router) {
      return built;
    }
  }
  return undefined;
}

function isRootCall(
  call: CallOps,
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
  walk: Walk,
): boolean {
  const inFile = names.get(call.file?.() ?? "") ?? new Map();
  const name = callNameIn(call, inFile, walk.table);
  return name !== null && Object.hasOwn(walk.table.roots.kinds, name);
}

/** Whether an entry registers something around the entries after it, itself or in the function it hands the router to. */
function registersAround(
  item: Made,
  byParameter: ReadonlyMap<string, readonly Made[]>,
  walk: Walk,
  passed: ReadonlySet<string> = new Set(),
): boolean {
  if (item.form === "receiver") {
    return walk.table.roles[item.entry.name]?.role === "wraps";
  }
  const { key } = item.helper;
  return (
    !passed.has(key) &&
    (byParameter.get(key) ?? []).some((inner) =>
      registersAround(inner, byParameter, walk, new Set([...passed, key])),
    )
  );
}

/**
 * Whether what a call gives back is a router whose entries the table
 * reads, by the names its own file imports. A scope read from its block,
 * as chi's `Route` is, has nothing read on what it gives back.
 */
function isTablesCall(
  call: CallOps,
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
  walk: Walk,
): boolean {
  const inFile = names.get(call.file?.() ?? "");
  const name =
    inFile === undefined ? null : callNameIn(call, inFile, walk.table);
  const { roots, roles } = walk.table;
  const method = call.method() ?? "";
  const role = Object.hasOwn(roles, method) ? roles[method] : undefined;
  return (
    (name !== null && Object.hasOwn(roots.kinds, name)) ||
    (role?.role === "scopes" && role.children?.in !== "callback") ||
    walk.buildsScopeMethods.has(method) ||
    returnsItsRouter(role)
  );
}

/** The entries of each function that takes a router and may be called where the table can't see. */
function runUnseen(
  byParameter: ReadonlyMap<string, readonly Made[]>,
  { inFunction, functions }: OnParameters,
  walk: Walk,
): Untraced[] {
  const { routerFlow: flow, programStarts } = walk.sources;
  if (flow === undefined) {
    return [];
  }
  return [...byParameter].flatMap(([key, made]) => {
    const site = inFunction.get(key) ?? "";
    const items = made.filter((item) => flow.isOnRouter(routerWrittenIn(item)));
    const fn = functions.get(site);
    const [first] = items;
    const isRead =
      first === undefined ||
      fn === undefined ||
      !calledByName(fn) ||
      programStarts?.isTest(callOfMade(first).file?.() ?? "") === true;
    return isRead || !flow.mayRunUnseen(site)
      ? []
      : [{ on: routerWrittenIn(first), items }];
  });
}

/** The router an entry is on, as the entry writes it. */
function routerWrittenIn(item: Made): RouterWritten {
  if (item.form === "receiver") {
    return { on: item.entry.call };
  }
  const { call, at, reaches } = item.helper;
  return reaches ?? { passedTo: call, at };
}

/**
 * Which entry's receiver an entry is made on. gin's `Use` returns the
 * router it is called on, so in `r.Use(a).Use(b)` both are made on `r`.
 */
interface RoutersReturned {
  readonly entryOn: (entry: ReceiverEntry) => ReceiverEntry;
  /** The entry that returns its own router at a call's site, or undefined when the call is no such entry. */
  readonly entryAt: (site: string) => ReceiverEntry | undefined;
}

function routersReturned(
  entries: readonly ReceiverEntry[],
  table: RouteTableDeclaration,
): RoutersReturned {
  const bySite = new Map(
    entries
      .filter(({ name }) => returnsItsRouter(table.roles[name]))
      .map((entry) => [siteOf(entry.call), entry]),
  );
  const entryOn = (entry: ReceiverEntry): ReceiverEntry => {
    // In `s.r = s.r.Use(a).Use(b)` each `Use` comes to the other.
    const passed = new Set<ReceiverEntry>();
    let on = entry;
    for (
      let next: ReceiverEntry | undefined = entry;
      next !== undefined && !passed.has(next);
      next = bySite.get(next.value?.site?.() ?? "")
    ) {
      passed.add(next);
      on = next;
    }
    return on;
  };
  return {
    entryOn,
    entryAt: (site) => {
      const entry = bySite.get(site);
      return entry === undefined ? undefined : entryOn(entry);
    },
  };
}

/** Whether some entry covers the entries after it, so the order they run in changes what they mean. */
function wrapsAsItGoes(table: RouteTableDeclaration): boolean {
  return Object.values(table.roles).some(
    (role) => role.role === "wraps" && role.covers === undefined,
  );
}

function returnsItsRouter(role: RouteRole | undefined): boolean {
  return (
    (role?.role === "wraps" && role.children?.in === "receiver") ||
    (role?.role === "serves" && role.returnsRouter === true)
  );
}

/**
 * The calls the files write to a project function, each with the calls
 * its callee writes, found the first time each is asked for. A call to
 * one of the roles' methods reaches the library.
 */
interface CalleesRead {
  /** The calls that pass something, the only ones that can hand a router on. */
  readonly withArguments: () => readonly CalleeRead[];
  readonly every: () => readonly CalleeRead[];
}

type CalleeRead = readonly [call: CallOps, inCallee: readonly CallOps[]];

function calleesRead(walk: Walk, roles: ReadonlySet<string>): CalleesRead {
  const read = (passes: boolean): CalleeRead[] =>
    walk.sources.files.flatMap(({ module }) => {
      const calls = module
        .calls("file")
        .filter(
          (call) =>
            call.argumentCount() > 0 === passes &&
            !roles.has(call.method() ?? ""),
        );
      if (calls.length > 0) {
        walk.sources.readingCallees?.(calls);
      }
      return calls
        .map((call): CalleeRead => [call, call.callsInCallee?.() ?? []])
        .filter(([, inner]) => inner.length > 0);
    });
  let passing: readonly CalleeRead[] | null = null;
  const withArguments = (): readonly CalleeRead[] => {
    passing ??= read(true);
    return passing;
  };
  return {
    withArguments,
    every: () => [...withArguments(), ...read(false)],
  };
}

/** Puts each value's and each parameter's entries in the order they run, since a `wraps` entry covers the ones after it. */
function inRunOrder(
  byValue: ReadonlyMap<string, readonly Made[]>,
  { byParameter, inFunction }: OnParameters,
  order: RunOrder,
  builders: ReadonlyMap<string, CallOps>,
): Pick<Receivers, "byValue" | "byParameter"> {
  const valueRuns = [...byValue].map(([value, made]) => {
    const built = builderIn(made, value) ?? builders.get(value);
    const [first = [], ...more] = order.runs(made, callOfMade, { built });
    const rebuilt = more.map(
      (made): RebuiltItem => ({ form: "rebuilt", made }),
    );
    return [value, [...first.map(itemPlaced), ...rebuilt]] as const;
  });
  const parameterRuns = [...byParameter].map(([key, made]) => {
    const runs = order.runs(made, callOfMade, { inside: inFunction.get(key) });
    const once = runs.flatMap((run) => run.filter(({ again }) => !again));
    return [key, once.map(itemPlaced)] as const;
  });
  return {
    byValue: new Map(valueRuns),
    byParameter: new Map(parameterRuns),
  };
}

/** The call that built the value at a site, off an entry made on it. */
function builderIn(made: readonly Made[], value: string): CallOps | undefined {
  return made.flatMap((item) =>
    item.form === "receiver" && item.entry.value?.site?.() === value
      ? [item.entry.value]
      : [],
  )[0];
}

function itemPlaced({ item, at }: Ran<Made>): Made {
  return { ...item, at };
}

/** The entries made on functions' parameters, and the functions themselves, as the index of receivers builds them. */
interface OnParameters {
  /** By `parameterKey`. */
  readonly byParameter: Map<string, Made[]>;
  /** The site of the function whose parameter it is, by `parameterKey`. */
  readonly inFunction: Map<string, string>;
  /** Each function with an entry made on a parameter, by its site. */
  readonly functions: Map<string, ValueOps>;
  /** The site of the function each such entry is written in, by the entry's call. */
  readonly madeIn: Map<string | CallOps, string>;
}

/** A function's parameter an entry is made on: the key its entries are found by, and the function. */
interface OnParameter {
  readonly key: string;
  readonly fn: ValueOps;
}

/**
 * The parameter an entry's receiver is, when the receiver comes to no one
 * call. An entry made through a project wrapper is read where the
 * decorator is. With an adapter that says where routers go, a parameter
 * every caller passes the same router is one too, since the callers may
 * pass different paths with it.
 */
function parameterOf(entry: ReceiverEntry, walk: Walk): OnParameter | null {
  const isSettled =
    entry.value !== null && walk.sources.routerFlow === undefined;
  if (isSettled || entry.made !== entry.call) {
    return null;
  }
  return parameterWritten(
    entry.call.receiverValue?.() ?? null,
    entry.call,
    entry.value !== null,
    walk,
  );
}

/**
 * The parameter of the function a call is written in that a value the
 * call writes is. An adapter that says where routers go has a closure's
 * calls read on the parameters of the functions around it as well. When
 * the value is settled, a closure its function returns keeps its own
 * calls, since they run after that function does.
 */
function parameterWritten(
  value: ValueOps | null,
  call: CallOps,
  isSettled: boolean,
  walk: Walk,
): OnParameter | null {
  let fn = call.enclosingBody?.() ?? null;
  while (fn !== null) {
    const at = value?.parameterAt?.(fn) ?? null;
    const key = at === null ? null : parameterKey(fn, at);
    if (key !== null) {
      return { key, fn };
    }
    const around: ValueOps | null = fn.enclosingBody?.() ?? null;
    const goesOut =
      walk.sources.routerFlow !== undefined &&
      !(isSettled && around !== null && givesBack(around, fn));
    fn = goesOut ? around : null;
  }
  return isSettled || walk.sources.routerFlow === undefined
    ? null
    : keptByCallback(value);
}

/** The callback's parameter a value was kept from, when nothing else sets it. */
function keptByCallback(value: ValueOps | null): OnParameter | null {
  const kept = value?.callbackParameter?.() ?? null;
  const key = kept === null ? null : parameterKey(kept.fn, kept.at);
  return kept === null || key === null ? null : { key, fn: kept.fn };
}

/** Whether a function returns one written inside it. */
function givesBack(fn: ValueOps, inner: ValueOps): boolean {
  return (fn.returns?.() ?? []).some(
    (one) => one.function?.()?.site?.() === inner.site?.(),
  );
}

function madeOnParameter(
  into: OnParameters,
  parameter: OnParameter,
  item: Made,
): void {
  pushTo(into.byParameter, parameter.key, item);
  const site = parameter.fn.site?.() ?? "";
  into.inFunction.set(parameter.key, site);
  into.functions.set(site, parameter.fn);
  into.madeIn.set(keyOf(callOfMade(item)), site);
}

/**
 * Each call that hands a router to a project function with entries made
 * on that parameter, kept as an entry of what it hands: the value it
 * comes to, or the caller's own parameter, which makes the caller such a
 * function too. Read only when some function other than a callback has
 * such entries, since a callback is read where it is handed.
 */
function indexHelperCalls(
  walk: Walk,
  callees: CalleesRead,
  byValue: Map<string, Made[]>,
  found: OnParameters,
  returned: RoutersReturned,
  lost: Lost[],
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
): void {
  if (![...found.functions.values()].some(calledByName)) {
    return;
  }
  const pending = new Map(callees.withArguments());
  const placed = new Map<CallOps, ReadonlySet<number | string>>();
  const touched = new Set<Made[]>();
  let added = true;
  while (added) {
    added = false;
    for (const [call, inner] of pending) {
      const done = placed.get(call) ?? new Set();
      const { callees, isPerFile } = calleesWithEntries(
        call,
        inner,
        found,
        walk,
      );
      const positions = callees
        .flatMap((callee) =>
          positionsHanded(call, callee, found).map((one) => ({
            callee,
            ...one,
            place: isPerFile ? one.key : one.at,
          })),
        )
        .filter(({ place }) => !done.has(place));
      if (positions.length === 0) {
        continue;
      }

      // A later round may find entries on the router a call hands second,
      // or in the function of another file.
      if (walk.sources.routerFlow === undefined && !isPerFile) {
        pending.delete(call);
      }
      placed.set(
        call,
        new Set([...done, ...positions.map(({ place }) => place)]),
      );
      added = true;
      for (const { callee, at, key } of positions) {
        const lists = placeHelper(
          { call, callee, at, key },
          walk,
          byValue,
          found,
          returned,
          lost,
          names,
        );
        for (const list of lists) {
          touched.add(list);
        }
      }
    }
  }
  const order = new Map(
    walk.sources.files.map(({ module }, position) => [module.path(), position]),
  );
  for (const list of touched) {
    list.sort(inReadOrder(order));
  }
}

/**
 * The function a call reaches, when entries are made on one of its
 * parameters: the outermost of the functions those entries are written
 * in among the calls the callee writes. A callback is left out, since it
 * is read where it is handed. With a closure's calls kept by the function
 * around it, a call to the closure reaches neither. In a loop over the
 * files of a folder, `module.setup(app)` reaches one function per file.
 */
function calleesWithEntries(
  call: CallOps,
  inCallee: readonly CallOps[],
  found: OnParameters,
  walk: Walk,
): { callees: readonly ValueOps[]; isPerFile: boolean } {
  const sites = new Set(
    inCallee.flatMap((inner) => found.madeIn.get(keyOf(inner)) ?? []),
  );
  const fns = [...sites]
    .flatMap((site) => found.functions.get(site) ?? [])
    .filter(calledByName);
  if (fns.length === 0) {
    return { callees: [], isPerFile: false };
  }

  const times = call.eachTime?.() ?? null;
  const isPerFile = times !== null;
  const called =
    walk.sources.routerFlow === undefined
      ? [undefined]
      : (times ?? [call]).map((one) => one.functionCalled?.());
  if (!called.includes(undefined)) {
    const callees = fns.filter((fn) =>
      called.some((one) => one?.site?.() === fn.site?.()),
    );
    return { callees, isPerFile };
  }

  const outermost = fns.filter(
    (fn) => !fns.some((other) => other !== fn && encloses(other, fn)),
  );
  return {
    callees: outermost.length === 1 || isPerFile ? outermost : [],
    isPerFile,
  };
}

/** The positions a call hands its arguments at where the callee has entries made on its parameter, each with the key they are found by. */
function positionsHanded(
  call: CallOps,
  callee: ValueOps,
  found: OnParameters,
): { at: number; key: string }[] {
  const positions: { at: number; key: string }[] = [];
  for (let at = 0; at < call.argumentCount(); at++) {
    const key = parameterKey(callee, at);
    if (key !== null && found.byParameter.has(key)) {
      positions.push({ at, key });
    }
  }
  return positions;
}

/**
 * Keeps a call to a function that registers on its parameter as an entry
 * of what it hands there: the caller's own parameter, or the value it
 * comes to, or each value when a loop hands them in turn. Gives the
 * lists it went into, none when it hands neither.
 */
function placeHelper(
  helper: HelperCall,
  walk: Walk,
  byValue: Map<string, Made[]>,
  found: OnParameters,
  returned: RoutersReturned,
  lost: Lost[],
  names: ReadonlyMap<string, ReadonlyMap<string, string>>,
): Made[][] {
  const item: HelperItem = { form: "helper", helper };
  const handed = helper.call.valueAt(helper.at);
  const value = handed === null ? null : routerBuilt(handed, walk);
  const on = returned.entryAt(value?.site?.() ?? "");
  // Where order counts, a router known by its value keeps the call beside
  // the entries made on that value, which are in the value's list too.
  const byItsValue =
    value !== null &&
    wrapsAsItGoes(walk.table) &&
    walk.sources.routerFlow === undefined;
  const written =
    handed === null || byItsValue
      ? null
      : parameterWritten(handed, helper.call, value !== null, walk);
  const parameter = on === undefined ? written : parameterOf(on, walk);
  if (parameter !== null) {
    madeOnParameter(found, parameter, item);
    return [found.byParameter.get(parameter.key) ?? []];
  }
  const built = on?.value ?? value;
  const routers =
    built === null ? routersLooped(handed, returned, walk) : [built];
  const passedTo = { passedTo: helper.call, at: helper.at };
  if (built === null && routers.length === 0) {
    lost.push({ item, on: passedTo, among: handed?.asCalls?.() ?? [] });
  }
  const isOnTables = (found.byParameter.get(helper.key) ?? []).some((made) =>
    walk.sources.routerFlow?.isOnRouter(routerWrittenIn(made)),
  );
  if (built !== null && isOnTables && !isTablesCall(built, names, walk)) {
    // `routes(build())` hands on what `build` gets from yet another function.
    lost.push({ item, on: passedTo, among: [] });
  }
  const sites = routers.flatMap((router) => router.site?.() ?? []);
  return sites.map((site) => {
    pushTo(byValue, site, item);
    return byValue.get(site) ?? [];
  });
}

/**
 * Has a function read once for each call to it when it registers what a
 * caller passes on a router it reaches without being handed it, as
 * `s.router.Get(at, h)` in `Add(at, h)` does. Its entries move from the
 * router's list to one of the function's, and each call to it takes
 * their place, as a call that hands the router does. Gives the call that
 * built each router whose list changed.
 */
function indexPerCaller(
  walk: Walk,
  byValue: Map<string, Made[]>,
  found: OnParameters,
): ReadonlyMap<string, CallOps> {
  const builders = new Map<string, CallOps>();
  const flow = walk.sources.routerFlow;
  if (flow === undefined) {
    return builders;
  }
  const lists = routerLists(byValue, found, walk);
  const callers = callersToRead(lists, flow, walk);
  if (callers.size === 0) {
    return builders;
  }
  const order = inReadOrder(
    new Map(
      walk.sources.files.map(({ module }, at) => [module.path(), at] as const),
    ),
  );
  for (const list of lists) {
    const kept = splitByCaller(list, { callers, flow, found });
    if (kept === list.made) {
      continue;
    }
    const into = list.built === undefined ? found.byParameter : byValue;
    into.set(list.key, kept.sort(order));
    if (list.built !== undefined) {
      builders.set(list.key, list.built);
    }
  }
  return builders;
}

/** The entries made on one router, or on a parameter that is one. */
interface RouterList {
  readonly key: string;
  readonly made: Made[];
  /** The call that builds the router, unset for a parameter. */
  readonly built?: CallOps;
  /** The function each call to which has a router of its own here, or null for a router built outside every function. */
  readonly home: ValueOps | null;
}

/** Every list of entries whose router's home is known. A router whose builder isn't found keeps its entries as they are. */
function routerLists(
  byValue: ReadonlyMap<string, Made[]>,
  { byParameter, inFunction, functions }: OnParameters,
  walk: Walk,
): RouterList[] {
  const scopes = new Map(
    [...byValue.values(), ...byParameter.values()]
      .flat()
      .map((item) => [siteOf(callOfMade(item)), callOfMade(item)]),
  );
  const onValues = [...byValue].flatMap(([key, made]): RouterList[] => {
    const built =
      builderIn(made, key) ?? scopes.get(key) ?? handedIn(made, key, walk);
    return built === undefined
      ? []
      : [{ key, made, built, home: bodyRunIn(built) }];
  });
  const onParameters = [...byParameter].flatMap(([key, made]): RouterList[] => {
    const fn = functions.get(inFunction.get(key) ?? "");
    return fn === undefined
      ? []
      : [{ key, made, home: calledByName(fn) ? fn : bodyRunIn(fn) }];
  });
  return [...onValues, ...onParameters];
}

/** The call that built the router at a site, off a call in its list that hands it on. */
function handedIn(
  made: readonly Made[],
  router: string,
  walk: Walk,
): CallOps | undefined {
  for (const item of made) {
    const handed =
      item.form === "helper" ? item.helper.call.valueAt(item.helper.at) : null;
    const built = handed === null ? null : routerBuilt(handed, walk);
    if (built?.site?.() === router) {
      return built;
    }
  }
  return undefined;
}

/** The calls that reach each function to read once for each of them, by the function's site. */
type CallersToRead = ReadonlyMap<string, readonly CallOps[]>;

/**
 * The functions that register what a caller passes on a router from
 * outside them, and the functions that call one of those with what their
 * own caller passes. One that only a test calls is left as it is, since
 * reading it at the test's calls would drop the program's own routes.
 * So is one that `homesShared` gives.
 */
function callersToRead(
  lists: readonly RouterList[],
  flow: RouterFlow,
  walk: Walk,
): CallersToRead {
  const isPassedOn = (on: RouterWritten): boolean =>
    flow.isFromOutside(on) && flow.readsParameters(on);
  const pending = lists.flatMap(({ made }) =>
    made.flatMap((item) =>
      isPassedOn(routerReadBy(item)) ? (bodyRunIn(callOfMade(item)) ?? []) : [],
    ),
  );
  const toRead = new Map<string, readonly CallOps[]>();
  if (pending.length === 0) {
    return toRead;
  }
  const shared = homesShared(lists);
  const callers = callersOfProject(walk);
  const isTest = (path: string | null | undefined): boolean =>
    walk.sources.programStarts?.isTest(path ?? "") === true;
  for (let fn = pending.pop(); fn !== undefined; fn = pending.pop()) {
    const site = fn.site?.() ?? "";
    const calls = (callers.get(site) ?? []).filter(
      (call) => bodyRunIn(call)?.site?.() !== site,
    );
    const isInTest = isTest(spanOfKey(site)?.file);
    const isCalled = calls.some((call) => isInTest || !isTest(call.file?.()));
    if (toRead.has(site) || shared.has(site) || !isCalled) {
      continue;
    }
    toRead.set(site, calls);
    for (const call of calls) {
      const around = bodyRunIn(call);
      if (around !== null && isPassedOn({ on: call })) {
        pending.push(around);
      }
    }
  }
  return toRead;
}

/** The sites of the functions that build a router some function outside them registers on, as one that returns `s.router.Group(at)` does. Read per caller, each caller's routes would be under every caller's path. */
function homesShared(lists: readonly RouterList[]): ReadonlySet<string> {
  return new Set(
    lists.flatMap(({ made, home }) => {
      const isShared = made.some((item) => {
        const body = bodyRunIn(callOfMade(item));
        return home !== null && (body === null || !encloses(home, body));
      });
      return isShared ? (home?.site?.() ?? []) : [];
    }),
  );
}

/**
 * The calls that pass something to each project function, by its site. A
 * project's own `Get(at, h)` is spelled as the library's, so a call to
 * one of the roles' methods counts here.
 */
function callersOfProject(
  walk: Walk,
  isCounted: (call: CallOps) => boolean = (call) => call.argumentCount() > 0,
): ReadonlyMap<string, CallOps[]> {
  const callers = new Map<string, CallOps[]>();
  for (const { module } of walk.sources.files) {
    for (const call of module.calls("file")) {
      const reached = isCounted(call)
        ? call.functionCalled?.()?.site?.()
        : undefined;
      if (reached !== undefined) {
        pushTo(callers, reached, call);
      }
    }
  }
  return callers;
}

/** The router an item is on, as the function it is written in reads it. For a call that hands none, that is what the call is made on. */
function routerReadBy(item: Made): RouterWritten {
  return item.form === "helper" && item.helper.at === NOT_HANDED
    ? { on: item.helper.call }
    : routerWrittenIn(item);
}

interface Splitting {
  readonly callers: CallersToRead;
  readonly flow: RouterFlow;
  readonly found: OnParameters;
}

/** One router's list with each function to read per caller replaced by the calls to it, or the list itself when it has none. */
function splitByCaller(
  { key: router, made, home }: RouterList,
  { callers, flow, found }: Splitting,
): Made[] {
  const split = new Map<string, OnParameter>();
  const siteOfBody = (item: Made): string =>
    bodyRunIn(callOfMade(item))?.site?.() ?? "";
  let kept = made;
  const pending = [...made];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const body = bodyRunIn(callOfMade(item));
    const site = body?.site?.() ?? "";
    const calls = callers.get(site);
    // A function that builds the router makes another at each call, so its own entries stay with it.
    const isHome = home?.site?.() === body?.site?.();
    if (
      body === null ||
      calls === undefined ||
      split.has(site) ||
      isHome ||
      !flow.isFromOutside(routerReadBy(item))
    ) {
      continue;
    }
    const parameter = { key: `${site}=${router}`, fn: body };
    split.set(site, parameter);
    for (const one of kept.filter((one) => siteOfBody(one) === site)) {
      madeOnParameter(found, parameter, one);
    }
    kept = kept.filter((one) => siteOfBody(one) !== site);
    const reaches = routerWrittenIn(item);
    for (const call of calls) {
      const { key } = parameter;
      const at = NOT_HANDED;
      const helper: HelperCall = { call, callee: body, at, key, reaches };
      const caller: HelperItem = { form: "helper", helper };
      const inside = split.get(siteOfBody(caller));
      if (inside === undefined) {
        kept.push(caller);
        pending.push(caller);
      } else {
        madeOnParameter(found, inside, caller);
      }
    }
  }
  return kept;
}

/**
 * The routers a loop's variable is in turn, `for _, g := range
 * []*Group{a, b}`, when the list is written out. Only a table with a
 * `wraps` role asks, since what the loop registers covers later routes.
 */
function routersLooped(
  value: ValueOps | null,
  returned: RoutersReturned,
  walk: Walk,
): CallOps[] {
  const over = wrapsAsItGoes(walk.table) ? (value?.element?.() ?? null) : null;
  const listed = over?.listed?.()?.entries ?? [];
  const items =
    over === null
      ? []
      : (itemsLooped(over) ??
        listed.flatMap((one) => (one.form === "value" ? [one.value] : [])));
  const routers = items.flatMap((item) => {
    const built = routerBuilt(item, walk);
    const on = returned.entryAt(built?.site?.() ?? "");
    return on?.value ?? built ?? [];
  });
  return distinctCalls(routers);
}

/** Orders entries the way the files are read, then by where each is written. */
function inReadOrder(
  order: ReadonlyMap<string, number>,
): (a: Made, b: Made) => number {
  return (a, b) => {
    const left = callOfMade(a);
    const right = callOfMade(b);
    return (
      (order.get(left.file?.() ?? "") ?? 0) -
        (order.get(right.file?.() ?? "") ?? 0) ||
      bySourceOrder(siteOf(left), siteOf(right))
    );
  };
}

/** The methods a carrier is handed to a root or registered with. */
function carrierMethods(rule: CarrierRule | undefined): string[] {
  return [
    ...(rule?.handedBy === undefined ? [] : [rule.handedBy]),
    ...(rule?.registeredBy === undefined ? [] : [rule.registeredBy.method]),
  ];
}

/** Each call that hands a root its carrier, by the root its receiver comes to, and each that registers a carrier, by the carrier it registers. */
function indexCarrierCalls(
  calls: readonly CallOps[],
  walk: Walk,
  into: {
    readonly handed: Map<string, CallOps[]>;
    readonly registered: Map<string, CallOps[]>;
  },
): void {
  const rule = walk.table.roots.carrier;
  if (rule === undefined) {
    return;
  }
  const keep = (
    map: Map<string, CallOps[]>,
    about: CallOps | null | undefined,
    call: CallOps,
  ): void => {
    const site = about?.site?.();
    if (about && site !== undefined && !onlyTestsSay(call, about, walk)) {
      pushTo(map, site, call);
    }
  };
  for (const call of calls) {
    const method = call.method();
    if (method !== null && method === rule.handedBy) {
      keep(into.handed, call.receiver(), call);
      continue;
    }

    if (method !== null && method === rule.registeredBy?.method) {
      const carrier = pickedFrom(call, rule.registeredBy.at)?.asCall?.({
        follow: "namesAndFields",
      });
      keep(into.registered, carrier, call);
    }
  }
}

function pushTo<V>(map: Map<string, V[]>, key: string, value: V): void {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
}

/**
 * The roles whose entries made on a value are found by their decorators,
 * or by their calls. A scope is found by its calls, as gin's `Group` is,
 * in a table whose entries are made on values, and so is an entry that
 * registers wrappers, as gin's `Use` is.
 */
function rolesFoundBy(
  found: "decorator" | "call",
  table: RouteTableDeclaration,
): Set<string> {
  const scopes = readsReceivers(table) && found === "call";
  return new Set(
    Object.entries(table.roles)
      .filter(
        ([, role]) =>
          foundBy(role) === found || (scopes && FOUND_AS_SCOPES.has(role.role)),
      )
      .map(([name]) => name),
  );
}

const FOUND_AS_SCOPES: ReadonlySet<RouteRole["role"]> = new Set([
  "scopes",
  "wraps",
]);

function foundBy(role: RouteRole): "decorator" | "call" | null {
  if (role.role === "serves") {
    return "decorated" in role.handler ? "decorator" : "call";
  }
  return role.role === "mount" || role.role === "builds" ? "call" : null;
}

/** The decorators that call one of the roles' methods on a value, or call one the library exports, each with the definition under it. */
function decoratedEntries(
  module: ModuleOps,
  roles: ReadonlySet<string>,
  names: ReadonlyMap<string, string> | null,
  walk: Walk,
): ReceiverEntry[] {
  if (roles.size === 0) {
    return [];
  }
  module.readingReceivers?.(roles, "decorators");
  return module.decorated().flatMap(({ definition, decorators }) =>
    decorators.flatMap((decorator) => {
      if (decorator.form !== "call") {
        return [];
      }
      const entry = decoratedEntry(decorator.call, roles, names, walk);
      return entry === null ? [] : [{ ...entry, decorated: definition }];
    }),
  );
}

/**
 * The entry a decorator call is, without its definition. One written as
 * a name the file imports from the table's modules is the library's own
 * and is made on no value, ahead of reading it as a call made on one or
 * through a project wrapper, as a module that re-exports the library
 * gives its users the library's names.
 */
function decoratedEntry(
  call: CallOps,
  roles: ReadonlySet<string>,
  names: ReadonlyMap<string, string> | null,
  walk: Walk,
): Omit<ReceiverEntry, "decorated"> | null {
  const own =
    names === null || walk.table.from === undefined
      ? null
      : callNameIn(call, names, walk.table);
  if (own !== null && roles.has(own)) {
    return { name: own, call, made: call, value: null, shared: [], bare: true };
  }
  const made = madeOn(call, walk);
  const name = made?.method() ?? null;
  return made !== null && name !== null && roles.has(name)
    ? { name, call, made, ...receiverOf(made) }
    : null;
}

/** The call a decorator makes on a value: itself, or the library call a project wrapper it calls returns. */
function madeOn(call: CallOps, walk: Walk): CallOps | null {
  if (call.method() !== null) {
    return call;
  }
  return walk.table.throughWrappers === true
    ? (call.returnedCall?.() ?? null)
    : null;
}

/** The calls the file writes to one of the methods, with their receivers asked about in one round. */
function callsTo(module: ModuleOps, methods: ReadonlySet<string>): CallOps[] {
  // Listing a file's calls costs more than asking its text for a name.
  if (![...methods].some((name) => module.mentions(name))) {
    return [];
  }
  module.readingReceivers?.(methods, "calls");
  return module.calls("file").filter((call) => {
    const name = call.method();
    return name !== null && methods.has(name);
  });
}

/** The entries among the calls, each a call to one of the roles' methods, leaving out continuation links of a `builds` chain. */
function calledEntries(
  calls: readonly CallOps[],
  roles: ReadonlySet<string>,
  table: RouteTableDeclaration,
): ReceiverEntry[] {
  return calls.flatMap((call) => {
    const name = call.method();
    return name !== null &&
      roles.has(name) &&
      !isBuildsContinuation(call, name, table)
      ? [{ name, call, made: call, decorated: null, ...receiverOf(call) }]
      : [];
  });
}

/** The call a receiver comes to, or when it comes to none, each call it is written as. */
function receiverOf(made: CallOps): Pick<ReceiverEntry, "value" | "shared"> {
  const value = made.receiver();
  return {
    value,
    shared: value === null ? (made.receiverCalls?.() ?? []) : [],
  };
}

const ARGS_OF: {
  readonly [F in EntrySource["form"]]: (
    source: Extract<EntrySource, { form: F }>,
    keywords: readonly string[],
    defaults: Readonly<Record<string, ValueOps>>,
  ) => EntryArgs;
} = {
  call: (source, keywords, defaults) =>
    callArgs(source.call, keywords, defaults),
  element: (source, _keywords, defaults) => {
    const attributes = new Map(
      (source.value.attributes?.() ?? []).flatMap(({ key, value }) =>
        key === null ? [] : [[key, value] as const],
      ),
    );
    return keyedArgs(defaults, (key) => attributes.get(key));
  },
  object: (source, _keywords, defaults) =>
    keyedArgs(defaults, (key) => source.value.ownProperty?.(key) ?? undefined),
};

function argsOf(
  source: EntrySource,
  keywords: readonly string[],
  defaults: Readonly<Record<string, ValueOps>>,
): EntryArgs {
  const read = ARGS_OF[source.form] as (
    source: EntrySource,
    keywords: readonly string[],
    defaults: Readonly<Record<string, ValueOps>>,
  ) => EntryArgs;
  return read(source, keywords, defaults);
}

function keyedArgs(
  defaults: Readonly<Record<string, ValueOps>>,
  keyed: (key: string) => ValueOps | undefined,
): EntryArgs {
  return { positional: [], keyword: { ...defaults }, pair: null, keyed };
}

function callArgs(
  call: CallOps,
  keywords: readonly string[],
  defaults: Readonly<Record<string, ValueOps>>,
): EntryArgs {
  const pairs = call.pairArgs?.() ?? [];
  // A string key is a keyword to the adapter as well as a pair, and the
  // table reads it as a pair.
  const pairKeys = new Set(pairs.map((pair) => pair.key.text()));
  const keyword: Record<string, ValueOps> = { ...defaults };
  for (const name of keywords) {
    const value = pairKeys.has(name) ? null : (call.keywordAt?.(name) ?? null);
    if (value !== null) {
      keyword[name] = value;
    }
  }
  return {
    positional: positionalOf(call),
    keyword,
    pair: pairs[pairs.length - 1] ?? null,
    keyed: NO_KEYS,
  };
}

function picked(args: EntryArgs, pick: EntryPick): ValueOps | undefined {
  if ("at" in pick) {
    return args.positional[pick.at];
  }
  if ("keyword" in pick) {
    return args.keyword[pick.keyword];
  }
  if ("pair" in pick) {
    return args.pair?.[pick.pair];
  }
  if ("last" in pick) {
    return args.positional[args.positional.length - 1];
  }
  return args.keyed(pick.key);
}

/** The value the first pick that gives one reads. */
function firstPicked(
  args: EntryArgs,
  picks: readonly EntryPick[],
): ValueOps | undefined {
  for (const pick of picks) {
    const value = picked(args, pick);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

/**
 * The word a value comes to: the element a loop variable it names is
 * bound to, what a call to the function the walk is inside hands the
 * parameter it is, or else what it evaluates to with the loop variables
 * bound. A symbol reads as its name.
 */
function wordOf(value: ValueOps | undefined, scope: Scope): string | null {
  if (value === undefined) {
    return null;
  }
  const bound =
    value.form?.() === "name"
      ? scope.bindings.get(value.source?.() ?? "")
      : undefined;
  if (bound !== undefined) {
    return bound;
  }
  const read = scope.words.get(value.site?.() ?? "");
  if (read !== undefined) {
    return read;
  }
  const handed = handedFor(value, scope.frame);
  if (handed !== null) {
    return wordOf(handed.value, handed.scope);
  }
  const evaluated = value.evaluatedWith?.(scope.bindings) ?? null;
  return typeof evaluated === "string" ? evaluated : null;
}

/**
 * The value as the call the walk is inside hands it: what the call
 * passes, when the value is a parameter of the function it reaches, and
 * the value itself otherwise. A handler a project function is handed is
 * then the caller's, which the unit is made on.
 */
function valueAtCall(value: ValueOps, scope: Scope): ValueOps {
  const handed = handedFor(value, scope.frame);
  return handed === null || handed.value === undefined
    ? value
    : valueAtCall(handed.value, handed.scope);
}

/**
 * What a call hands the parameter a value is, of the function the walk is
 * inside or one around it, with the scope the call is written in. Null
 * when the value is no parameter of any.
 */
function handedFor(
  value: ValueOps,
  frame: Frame | null,
): { value: ValueOps | undefined; scope: Scope } | null {
  for (let at = frame; at !== null; at = at.outer.frame) {
    const position = value.parameterAt?.(at.callee) ?? null;
    if (position !== null) {
      return { value: at.call.valueAt(position) ?? undefined, scope: at.outer };
    }
  }
  return null;
}

function pickedWord(
  args: EntryArgs,
  pick: EntryPick | undefined,
  scope: Scope,
): string | null {
  return pick === undefined ? null : wordOf(picked(args, pick), scope);
}

/** The first pick that reads a word. */
function firstWord(
  args: EntryArgs,
  picks: readonly EntryPick[],
  scope: Scope,
): string | null {
  for (const pick of picks) {
    const word = pickedWord(args, pick, scope);
    if (word !== null) {
      return word;
    }
  }
  return null;
}

/**
 * Whether the entry writes a value at the picks and none of them reads as
 * a word, such as a path the deployment sets. The language's literal for
 * no value states no word.
 */
function wordUnread(
  args: EntryArgs,
  picks: readonly EntryPick[],
  scope: Scope,
): boolean {
  const value = firstPicked(args, picks);
  return (
    value !== undefined &&
    value.nothing?.() !== true &&
    firstWord(args, picks, scope) === null
  );
}

/**
 * Records an entry that may serve any path, since what it serves under
 * did not read. A pack lists it as covering every path.
 */
function pushUnread(entry: Entry, walk: Walk): void {
  walk.gaps.push({ kind: "unread", file: walk.file, name: entry.name });
}

/** Records a call that may serve anything under the path of the router it is made on. */
function pushUnreadUnder(
  name: string,
  scope: Scope,
  walk: Walk,
  through: readonly CallOps[] = [],
): void {
  walk.gaps.push({
    kind: "unread",
    file: walk.file,
    name,
    ...(pathKnown(scope) ? { at: scopePath(scope) } : {}),
    ...(through.length === 0 ? {} : { through }),
  });
}

/** Whether the source writes the value out as a list here. */
function writtenAsList(value: ValueOps): boolean {
  return value.shape?.()?.type === "array";
}

/**
 * The names a pick lists: each item of a list written out that reads a
 * word, or the one word a single value reads. Null when the pick reads
 * nothing.
 */
function namesOf(
  args: EntryArgs,
  pick: EntryPick | undefined,
  scope: Scope,
): string[] | null {
  const value = pick === undefined ? undefined : picked(args, pick);
  if (value === undefined) {
    return null;
  }
  if (writtenAsList(value)) {
    return value
      .items()
      .map((item) => wordOf(item, scope))
      .filter((name): name is string => name !== null);
  }
  const single = wordOf(value, scope);
  return single === null ? null : [single];
}

function joinKey(walk: Walk, prefix: string, segment: string): string {
  return prefix === ""
    ? segment
    : `${prefix}${walk.table.handler?.namespaceJoin ?? ""}${segment}`;
}

/**
 * Joins a segment onto a path with one slash between, whether the source
 * spelled the segment as `v1`, `/v1` or `v1/`. A segment that is nothing
 * leaves the prefix, and nothing at all is `/`.
 */
export function joinRoutePath(prefix: string, segment: string): string {
  const trimmed = segment.replace(/^\/+/, "").replace(/\/+$/, "");
  const base = prefix.replace(/\/+$/, "");
  if (trimmed === "") {
    return base === "" ? "/" : base;
  }
  return joinMountedPath(base, `/${trimmed}`);
}

/**
 * A nested segment under a path, for a table that reads a segment written
 * with a leading `/` as the whole path. Any other segment goes under the
 * prefix with its trailing slashes left off.
 */
function joinStandAlone(prefix: string, segment: string): string {
  if (segment.startsWith("/")) {
    return segment;
  }
  return `${prefix}/${segment.replace(/\/+$/, "")}`;
}

/** How a library that puts a prefix and a path together as strings serves the two. */
const STRING_JOINS: Readonly<
  Record<
    NonNullable<RouteTableDeclaration["joins"]>,
    (prefix: string, segment: string) => string
  >
> = {
  asWritten: (prefix, segment) => `${prefix}${segment}`,
  merged: (prefix, segment) => `${prefix}${segment}`.replace(/\/{2,}/g, "/"),
  cleaned: joinCleaned,
  nested: joinNested,
};

/** A path joined the way Go's `path.Join` does, except that an empty segment adds nothing and a slash at its end stays. */
function joinCleaned(prefix: string, segment: string): string {
  if (segment === "") {
    return prefix === "" ? "/" : prefix;
  }
  const kept: string[] = [];
  for (const part of `${prefix}/${segment}`.split("/")) {
    if (part === "..") {
      kept.pop();
    } else if (part !== "" && part !== ".") {
      kept.push(part);
    }
  }
  const ends = kept.length > 0 && segment.endsWith("/") ? "/" : "";
  return `/${kept.join("/")}${ends}`;
}

/** `/orders` and `/` make `/orders`, and `/orders/` and `/open` make `/orders/open`, as axum joins the two. */
function joinNested(prefix: string, segment: string): string {
  if (prefix.endsWith("/")) {
    return `${prefix}${segment.replace(/^\/+/, "")}`;
  }
  return prefix !== "" && segment === "/" ? prefix : `${prefix}${segment}`;
}

function joinTablePath(walk: Walk, prefix: string, segment: string): string {
  return joinedTablePath(walk.table, prefix, segment);
}

/**
 * A path after the prefix in front of it, the way the table joins the
 * two, for a reader that reads an entry's own path itself and serves it
 * under the outcome's `prefix`.
 */
export function joinedTablePath(
  table: RouteTableDeclaration,
  prefix: string,
  segment: string,
): string {
  if (table.joins !== undefined) {
    return STRING_JOINS[table.joins](prefix, segment);
  }
  return table.absolutePaths === "standAlone"
    ? joinStandAlone(prefix, segment)
    : joinRoutePath(prefix, segment);
}

function addRoute(
  walk: Walk,
  controllerKey: string,
  action: string,
  route: TableRoute,
): void {
  const byAction =
    walk.routes.get(controllerKey) ?? new Map<string, TableRoute[]>();
  walk.routes.set(controllerKey, byAction);
  const routes = byAction.get(action) ?? [];
  byAction.set(action, routes);
  if (
    !routes.some(
      (one) => one.method === route.method && one.path === route.path,
    )
  ) {
    routes.push(route);
    walk.routed.push({ controllerKey, action, route });
  }
}

function isNarrowed(
  narrows: true | EntryPick | undefined,
  args: EntryArgs,
): boolean {
  return (
    narrows !== undefined &&
    (narrows === true || picked(args, narrows) !== undefined)
  );
}

function aliased(
  table: RouteTableDeclaration,
  method: string,
): readonly string[] {
  return table.methodAliases?.[method] ?? [method];
}

/** The routes one row of an expansion gives from its two bases, one for each method its method is served under. */
export function rowRoutes(
  table: RouteTableDeclaration,
  row: ExpansionRow,
  bases: { readonly collection: string; readonly member: string },
): TableRoute[] {
  const path = row.suffix.startsWith(MEMBER)
    ? `${bases.member}${row.suffix.slice(MEMBER.length)}`
    : `${bases.collection}${row.suffix}`;
  return aliased(table, row.method).map((method) => ({ method, path }));
}

/** Where a row's suffix starts from the member base. */
const MEMBER = "{member}";

/**
 * Walks an entry's children, with the list they are the entries of open
 * while they are walked. Only a value's entries can be reached again
 * while open, since a list met inside itself gives none. Gives back the
 * scope after the last of them.
 */
function walkChildren(children: Children, scope: Scope, walk: Walk): Scope {
  if (children.list !== null && walk.opened.includes(children.list)) {
    walkCycle(children.list, children, scope, walk);
    return scope;
  }
  if (children.list !== null) {
    walk.opened.push(children.list);
  }
  const after = walkEntries(children.entries, scope, walk);
  if (children.list !== null) {
    walk.opened.pop();
  }
  return after;
}

/**
 * A value mounted inside itself, which no chain of paths reaches. Its
 * entries, and everything mounted under them, are walked once more with
 * no path claimed, and a value walked that way once stops the cycle.
 */
function walkCycle(
  value: string,
  children: Children,
  scope: Scope,
  walk: Walk,
): void {
  if (walk.cycled.has(value) || claimsNoPathForAnotherReason(scope)) {
    return;
  }
  walk.cycled.add(value);
  const router = scope.mounts[scope.mounts.length - 1]?.value;
  walkEntries(
    children.entries,
    withUnread(
      scope,
      { reason: "cycle", ...(router === undefined ? {} : { router }) },
      walk,
    ),
    walk,
  );
}

/** Whether a walk already claims no path for a reason other than a cycle, and so has said each entry on the cycle with it. */
function claimsNoPathForAnotherReason(scope: Scope): boolean {
  return scope.unread !== null && scope.unread.reason !== "cycle";
}

/**
 * The scope with no path claimed under it, for the first reason found on
 * the way down, or with its path in doubt when the table keeps it.
 */
function withUnread(scope: Scope, unread: ScopeUnread, walk: Walk): Scope {
  const known = keepsPath(unread.reason, walk) ? scope.doubt : scope.unread;
  return withOwnUnread(scope, known ?? unread, walk);
}

/** The same, for a reason that counts ahead of one already found above. */
function withOwnUnread(scope: Scope, unread: ScopeUnread, walk: Walk): Scope {
  return keepsPath(unread.reason, walk)
    ? { ...scope, doubt: { ...unread, after: scope.pathPrefix } }
    : { ...scope, unread };
}

/**
 * Walks the entries a root, a block or a file writes, which the ops list
 * through the branches of a conditional, so an entry under
 * `if Rails.env.development?` is declared in the same scope as one
 * written outside it.
 */
function walkEntries(
  every: readonly Walked[],
  scope: Scope,
  walk: Walk,
): Scope {
  const items = onConstruction(every, scope, walk);
  if (walk.sources.routerFlow !== undefined) {
    return walkInFlow(items, scope, walk.sources.routerFlow, walk);
  }
  const under = scopesUnderLaterLinks(items, scope, walk);
  let current = scope;
  for (const item of items) {
    if (item.form === "rebuilt") {
      readRebuilt(item, scope, walk);
      continue;
    }

    const covered = under.get(item);
    if (covered !== undefined) {
      readItem(item, covered, walk);
      continue;
    }
    current = readItem(item, current, walk);
  }
  return current;
}

/** The scope of each link that a later link of its chain runs around, as `layer` in axum does. */
function scopesUnderLaterLinks(
  items: readonly Walked[],
  scope: Scope,
  walk: Walk,
): ReadonlyMap<Walked, Scope> {
  const under = new Map<Walked, Scope>();
  let outside = scope;
  for (const item of [...items].reverse()) {
    if (item.form !== "link") {
      continue;
    }

    if (outside !== scope) {
      under.set(item, outside);
    }
    const { name, role } = roleOfLink(item, walk);
    if (role?.role !== "wraps" || role.covers !== "earlier" || name === null) {
      continue;
    }

    const written = linkScope(item, outside);
    const { wrappers, wrappersUnread } = withRegistered(
      written,
      linkEntry(item, name, written, walk),
      role.wrappers.from,
    );
    outside = { ...outside, wrappers, wrappersUnread };
  }
  return under;
}

/** What an entry put around the ones after it, and the item it is. */
interface Registered {
  readonly item: Doubtful;
  readonly wrappers: readonly ValueOps[];
  /** The registrations in it that are in doubt. `after` counts from the first of `wrappers` here. */
  readonly unread: readonly WrapperUnread[];
  /** The calls that registered the wrappers, to say when only some ways to a route run them. */
  readonly calls: readonly CallOps[];
  /** Set for one in a function that may be called where the table can't see, so it may run before anything. */
  readonly anyTime?: true;
}

/**
 * Walks entries with each wrapper around only the entries it covers. One
 * that some way to an entry doesn't run is unread around it, and one in
 * another arm of the same branch isn't around it at all.
 */
function walkInFlow(
  items: readonly Walked[],
  scope: Scope,
  flow: RouterFlow,
  walk: Walk,
): Scope {
  const quiet: Walk = { ...walk, outcomes: [], gaps: [] };
  const made = registeredUnseen(items, flow, walk);
  const registering = items.flatMap((item): Made[] =>
    (item.form === "receiver" || item.form === "helper") &&
    registeredBy(item, walk).length > 0
      ? [item]
      : [],
  );
  for (const item of items) {
    if (item.form === "rebuilt") {
      const again = item.made.filter((one) => one.again).map(itemPlaced);
      const once = item.made.filter((one) => !one.again).map(itemPlaced);
      const covering = walkEach(again, scope, [], flow, quiet);
      walkEach(once, scope, covering, flow, walk);
      continue;
    }

    const inside = registeredInside(item, registering, walk);
    const within =
      inside.length === 0
        ? scope
        : coveredScope(scope, inside, () => "sometimes");
    walkEach([item], within, made, flow, walk);
  }
  return coveredScope(scope, made, (one) =>
    one.anyTime === true ? "never" : coverageByReturn(one.item.at, flow),
  );
}

/** Reads each item under what covers it, and adds what it registers to `made`. */
function walkEach(
  items: readonly Exclude<Walked, RebuiltItem>[],
  scope: Scope,
  made: Registered[],
  flow: RouterFlow,
  walk: Walk,
): Registered[] {
  for (const item of items) {
    const placed: Doubtful =
      item.form === "receiver" || item.form === "helper" ? item : {};
    const here = coveredScope(scope, made, (one) =>
      coverageOver(one, placed, flow),
    );
    const [first = here, ...rest] = scopesByPath(item, here, flow, walk);
    const after = readItem(item, first, walk);
    for (const one of rest) {
      readItem(item, one, walk);
    }
    const wrappers = after.wrappers.slice(here.wrappers.length);
    const unread = after.wrappersUnread
      .slice(here.wrappersUnread.length)
      .map((one) =>
        one.after === undefined
          ? one
          : { ...one, after: one.after - here.wrappers.length },
      );
    if (wrappers.length > 0 || unread.length > 0) {
      const calls =
        item.form === "receiver" || item.form === "helper"
          ? registeredBy(item, walk)
          : [];
      made.push({ item: placed, wrappers, unread, calls });
    }
  }
  return made;
}

/** How many paths one entry is read at before its path is left unread. */
const MOST_PATHS = 64;

/**
 * The scopes an entry is read in, one for each path it registers. In a
 * loop over `v1` and `v2`, `Group("/" + v)` is read with `v` bound to
 * each. When the values can't be listed, the path is unread, and isn't
 * taken for a deployment's base, which is one value.
 */
function scopesByPath(
  item: Walked,
  scope: Scope,
  flow: RouterFlow,
  walk: Walk,
): readonly Scope[] {
  const unread = pathArguments(item, walk).flatMap(({ call, at }) => {
    const value = call.valueAt(at);
    const names = value === null ? [] : flow.namesAt(call, at);
    return value === null || names.length === 0 || wordOf(value, scope) !== null
      ? []
      : [{ value, call, at, names }];
  });
  if (unread.length === 0) {
    return [scope];
  }
  const written = unread.flatMap(({ names }) => names);
  let bound: ReadonlyMap<string, PathAt>[] = [scope.names];
  for (const one of written) {
    const paths = pathsOfName(one, scope, walk);
    if (paths === null) {
      return [{ ...scope, severalPaths: true }];
    }
    if (paths.length > 0 && !bound.some((made) => made.has(one.declared))) {
      bound = bound.flatMap((made) =>
        paths.map((path) => new Map([...made, [one.declared, path]])),
      );
    }
    if (bound.length > MOST_PATHS) {
      return [{ ...scope, severalPaths: true }];
    }
  }
  return bound.map((names) => {
    const words = new Map(scope.words);
    const bases = new Map(scope.bases);
    for (const { value, call, at } of unread) {
      const site = value.site?.() ?? "";
      const path = flow.pathAt(call, at, names);
      if (path === "several" || (path === null && bound.length > 1)) {
        bases.set(site, null);
      } else if (path?.base !== undefined) {
        bases.set(site, baseWithText(path.base, path.text));
      } else if (path !== null) {
        words.set(site, path.text);
      }
    }
    return { ...scope, names, words, bases };
  });
}

/** Each path a name in a path is, none for one value that doesn't read, and null for several that don't all read. */
function pathsOfName(
  { value, each }: NameInPath,
  scope: Scope,
  walk: Walk,
): readonly PathAt[] | null {
  const handed = handedFor(value, scope.frame);
  if (handed !== null) {
    const word = wordOf(handed.value, handed.scope);
    const base = baseRead(handed.value, word, handed.scope, walk);
    if (base !== null) {
      return [{ text: base.rest, base: base.hole }];
    }
    return word === null ? [] : [{ text: word }];
  }
  const words = each?.map((one) => wordOf(one, scope)) ?? [];
  const read = words.filter((word) => word !== null);
  if (words.length > 1 && read.length < words.length) {
    return null;
  }
  return words.length === 0 ? null : read.map((text) => ({ text }));
}

/** The arguments an entry's path may be written in: its own, or for a call that hands a router on, each it hands with it. */
function pathArguments(
  item: Walked,
  walk: Walk,
): readonly { call: CallOps; at: number }[] {
  if (item.form === "helper") {
    const { call, at: router } = item.helper;
    return Array.from({ length: call.argumentCount() }, (_, at) => ({
      call,
      at,
    })).filter(({ at }) => at !== router);
  }
  if (item.form !== "receiver") {
    return [];
  }
  const { name, call } = item.entry;
  const role = walk.table.roles[name];
  if (role?.role === "builds") {
    return buildsPathArguments(call, role, walk);
  }
  const own =
    role?.role === "scopes" || role?.role === "serves" ? role.path : undefined;
  const path = role?.role === "mount" ? role.at : own;
  const picks = path === undefined || "fixed" in path ? [] : path;
  const [first] = picks.flatMap((pick) =>
    "at" in pick && call.valueAt(pick.at) !== null
      ? [{ call, at: pick.at }]
      : [],
  );
  return first === undefined ? [] : [first];
}

/** The registrations in functions that may be called where the table can't see, each around everything made elsewhere. */
function registeredUnseen(
  items: readonly Walked[],
  flow: RouterFlow,
  walk: Walk,
): Registered[] {
  return items.flatMap((item): Registered[] => {
    const isMade = item.form === "receiver" || item.form === "helper";
    if (!isMade || item.at === undefined || !flow.mayRunUnseen(item.at.root)) {
      return [];
    }
    const calls = registeredBy(item, walk);
    return calls.length === 0
      ? []
      : [{ item, wrappers: [], unread: [], calls, anyTime: true }];
  });
}

/**
 * The registrations a helper makes on the router another way than through
 * its parameter, as on `s.r` with the router in it. Nothing says where
 * they come among what the helper does with the parameter.
 */
function registeredInside(
  item: Exclude<Walked, RebuiltItem>,
  registering: readonly Made[],
  walk: Walk,
): Registered[] {
  return item.form !== "helper"
    ? []
    : registering
        .filter((one) => runsInside(one.at, item.at))
        .map((one) => ({
          item,
          wrappers: [],
          unread: [],
          calls: registeredBy(one, walk),
        }));
}

/** How a registration stands to an item read after it. */
function coverageOver(
  registered: Registered,
  item: Doubtful,
  flow: RouterFlow,
): Coverage {
  if (registered.anyTime === true) {
    return registered.item.at?.root === item.at?.root ? "never" : "sometimes";
  }
  const coverage = coverageBetween(registered.item.at, item.at, flow);
  const { amongst } = registered.item;
  return coverage === "always" &&
    amongst !== undefined &&
    amongst !== item.amongst
    ? "sometimes"
    : coverage;
}

/** The scope with each registration that covers what is read in it, and each that may, as unread. */
function coveredScope(
  scope: Scope,
  made: readonly Registered[],
  coverageOf: (one: Registered) => Coverage,
): Scope {
  const wrappers = [...scope.wrappers];
  const unread = new Map(
    scope.wrappersUnread.map((one) => [keyOf(one.call), one]),
  );
  const add = (one: WrapperUnread, outside: number): void => {
    if (!unread.has(keyOf(one.call))) {
      const place = one.after === undefined ? {} : { after: outside };
      unread.set(keyOf(one.call), { ...one, ...place });
    }
  };
  for (const one of made) {
    const coverage = coverageOf(one);
    const outside = wrappers.length;
    if (coverage === "always") {
      wrappers.push(...one.wrappers);
      for (const doubt of one.unread) {
        add(doubt, outside + (doubt.after ?? 0));
      }
    }
    if (coverage === "sometimes") {
      for (const doubt of mayRegister(one)) {
        add(doubt, outside);
      }
    }
  }
  return { ...scope, wrappers, wrappersUnread: [...unread.values()] };
}

/** What an entry registers, for a route that only some ways run it on. The first of its calls has the wrappers of all of them. */
function mayRegister({ calls, wrappers, unread }: Registered): WrapperUnread[] {
  const known = new Set(unread.map(({ call }) => keyOf(call)));
  const read = calls.filter((call) => !known.has(keyOf(call)));
  const reason = "conditional";
  const [first] = read;
  const own =
    first === undefined || wrappers.length === 0
      ? read.map((call): WrapperUnread => ({ call, reason, after: 0 }))
      : [{ call: first, reason, after: 0, wrappers } satisfies WrapperUnread];
  return [...own, ...unread];
}

/** Reads what another program makes on its own copy of the value. An entry an earlier program makes too only adds what it registers. */
function readRebuilt(item: RebuiltItem, scope: Scope, walk: Walk): void {
  const quiet: Walk = { ...walk, outcomes: [], gaps: [] };
  let current = scope;
  for (const { item: made, again } of item.made) {
    const registers =
      made.form === "helper" ||
      walk.table.roles[made.entry.name]?.role === "wraps";
    if (registers || !again) {
      current = readItem(made, current, again ? quiet : walk);
    }
  }
}

/** Reads one item, and gives back the scope the items after it are read in. */
function readItem(
  item: Exclude<Walked, RebuiltItem>,
  scope: Scope,
  walk: Walk,
): Scope {
  if (item.form === "unread") {
    walk.outcomes.push(unreadOutcome(item));
    return scope;
  }

  if (item.form === "receiver") {
    return readReceiverEntry(item.entry, scope, walk);
  }

  if (item.form === "helper") {
    return readHelperCall(item.helper, scope, walk);
  }

  if (item.form === "link") {
    // A link read back from its router's end has the calls that led to it, and is on that router alone.
    if (item.into !== undefined || !isOnRouterAround(item.call, scope, walk)) {
      readLink(item, scope, walk);
    }
    return scope;
  }

  if (item.form === "call" && hasReceiver(item.call)) {
    readCallOnValue(item.call, scope, walk);
    return scope;
  }

  const name = entryName(item, walk);
  const role =
    name !== null && Object.hasOwn(walk.table.roles, name)
      ? walk.table.roles[name]
      : undefined;
  if (role !== undefined && name !== null) {
    const entry: Entry = {
      source: item,
      name,
      args: argsOf(item, walk.keywords, scope.defaults),
    };
    readAs(role, entry, scope, walk);
    return scopeAfter(role, entry, scope);
  }
  const unmatched = UNMATCHED[item.form] as (
    source: EntrySource,
    scope: Scope,
    walk: Walk,
  ) => void;
  unmatched(item, scope, walk);
  return scope;
}

/**
 * An entry made on a value, read by the role for its method, with the
 * arguments the entry writes. Gives back the scope the entries after it
 * are read in.
 */
function readReceiverEntry(
  found: ReceiverEntry,
  scope: Scope,
  walk: Walk,
): Scope {
  const role = walk.table.roles[found.name] as RouteRole;
  walk.read.add(found);
  const entry: Entry = {
    source: { form: "call", call: found.call },
    name: found.name,
    args: callArgs(found.call, walk.keywords, scope.defaults),
    decorated: found.decorated,
    on: found.value,
    ...madeBy(found),
  };
  readAs(role, entry, scope, walk);
  return scopeAfter(role, entry, scope);
}

/**
 * The entries a project function makes on the parameter a call hands the
 * router at, walked in the scope the call is written in. Inside, a value
 * that is one of the function's parameters reads as what the call hands
 * there, and the loop variables around the call do not reach. What the
 * function registers on the router covers the caller's entries after it.
 */
function readHelperCall(helper: HelperCall, scope: Scope, walk: Walk): Scope {
  const { key } = helper;
  const entries = receiversOf(walk).byParameter.get(key) ?? [];
  const { wrappers, wrappersUnread } = walkChildren(
    reachedFrom(helper.call, { entries, list: key }, walk),
    {
      ...scope,
      bindings: new Map(),
      names: new Map(),
      words: new Map(),
      bases: new Map(),
      through: [...scope.through, helper.call],
      frame: { callee: helper.callee, call: helper.call, outer: scope },
    },
    walk,
  );
  return { ...scope, wrappers, wrappersUnread };
}

/** The scope with the calls that lead to a value as the ones the walk is in, each written where the scope is. */
function reachedBy(into: CallInto | null, scope: Scope): Scope {
  return {
    ...scope,
    frame:
      into === null
        ? null
        : {
            callee: into.callee,
            call: into.call,
            outer: reachedBy(into.outer, scope),
          },
  };
}

/**
 * A link of a chain, read by the role its method has. A link its chain
 * passes, or one that serves the app, hands the value on. Any other is
 * unread, and is a gap at the path of the router it is made on, since it
 * may serve anything under it, as axum's `fallback` does.
 */
function readLink(item: LinkItem, around: Scope, walk: Walk): void {
  walk.linked.add(keyOf(item.call));
  const scope = linkScope(item, around);
  const { name, role } = roleOfLink(item, walk);
  if (role !== undefined && name !== null) {
    readAs(role, linkEntry(item, name, scope, walk), scope, walk);
    return;
  }
  if (name !== null && handsOn(name, item, walk)) {
    return;
  }
  sayLinkUnread(item.call, name ?? item.call.calleeText(), scope, walk);
}

function linkScope(item: LinkItem, around: Scope): Scope {
  return item.into === undefined ? around : reachedBy(item.into, around);
}

function roleOfLink(
  item: LinkItem,
  walk: Walk,
): { readonly name: string | null; readonly role: RouteRole | undefined } {
  const name = item.first ? builtName(item.call, walk) : item.call.method();
  return {
    name,
    role:
      name !== null && Object.hasOwn(walk.table.roles, name)
        ? walk.table.roles[name]
        : undefined,
  };
}

function linkEntry(
  { call }: LinkItem,
  name: string,
  scope: Scope,
  walk: Walk,
): Entry {
  return {
    source: { form: "call", call },
    name,
    args: callArgs(call, walk.keywords, scope.defaults),
  };
}

function sayLinkUnread(
  link: CallOps,
  name: string,
  scope: Scope,
  walk: Walk,
): void {
  pushUnreadUnder(name, scope, walk, scope.through);
  const unread: LinkUnread = {
    kind: "unread",
    reason: "chainLinkUnread",
    link,
  };
  walk.outcomes.push(unread);
}

function handsOn(name: string, item: LinkItem, walk: Walk): boolean {
  return (
    item.passes.includes(name) ||
    (walk.table.roots.servedBy?.methods ?? []).includes(name)
  );
}

/** The library call a project wrapper the entry calls returns, when that is what is made on the value rather than the entry itself. */
function madeBy(found: ReceiverEntry): { made?: CallOps } {
  return found.made === found.call ? {} : { made: found.made };
}

function readAs(role: RouteRole, entry: Entry, scope: Scope, walk: Walk): void {
  const read = ROLE_READERS[role.role] as RoleReader<RouteRole>;
  read(role, entry, scope, walk);
}

function unreadOutcome(item: UnreadItem): RouteOutcome {
  return {
    kind: "unread",
    reason: item.reason,
    value: item.value,
    at: item.at === undefined ? { value: item.value } : { call: item.at },
  };
}

/**
 * An entry no role reads. A call is a library's own wrapper when it has
 * entries inside, and unread otherwise. An element, such as `<Routes>`
 * or a guard around routes, is walked in place.
 */
const UNMATCHED: {
  readonly [F in EntrySource["form"]]: (
    source: Extract<EntrySource, { form: F }>,
    scope: Scope,
    walk: Walk,
  ) => void;
} = {
  call: (source, scope, walk) => {
    const name = nameOf(source.call);
    const wrapped = childrenOf(source, walk.table.roots.children, null, walk);
    if (wrapped !== null && wrapsEntries(wrapped, walk)) {
      walk.gaps.push({ kind: "walkedBlock", file: walk.file, name });
      walkChildren(wrapped, scope, walk);
      return;
    }
    if (loadsLibrary(source.call, walk)) {
      return;
    }

    const files = filesOpened(source.call, scope, walk);
    const isRead =
      files !== null && files !== "unread" && walkFilesRun(files, scope, walk);
    if (!isRead) {
      pushUnreadUnder(name, scope, walk);
    }
  },
  element: (source, scope, walk) => {
    const inside = childrenOf(source, { in: "elements" }, null, walk);
    if (inside !== null) {
      walkChildren(inside, scope, walk);
    }
  },
  object: () => undefined,
};

/**
 * A library's own wrapper, such as `devise_scope :user do ... end`, has
 * entries the table knows inside and leaves their path and handler
 * alone. One with no such entry, such as `direct`, stays unread.
 */
function wrapsEntries(children: Children, walk: Walk): boolean {
  return children.entries.some(
    (inner) =>
      inner.form === "call" &&
      !hasReceiver(inner.call) &&
      Object.hasOwn(walk.table.roles, nameOf(inner.call)),
  );
}

/** Whether the call runs a file or a text the table doesn't read. */
function runsOtherCode(call: CallOps, walk: Walk): boolean {
  return (
    !hasReceiver(call) &&
    Object.hasOwn(walk.table.outside?.runs ?? {}, nameOf(call)) &&
    call.argumentCount() > 0 &&
    !loadsLibrary(call, walk)
  );
}

/** Whether the call loads what its text says, which the table takes for a library. */
function loadsLibrary(call: CallOps, walk: Walk): boolean {
  return (
    walk.table.outside?.runs[nameOf(call)] === "unlessLiteral" &&
    (call.valueAt(0)?.text() ?? null) !== null
  );
}

type OpenedFile = RouteSources["files"][number];

/**
 * The files a call on another value runs on the router, as
 * `Dir["routes/*.rb"].each { |file| instance_eval(File.read(file)) }`
 * runs each file of the folder. Null when the call may add entries some
 * other way: suss can't read which files, or the call gets the router.
 */
function filesRunOnRouter(
  call: CallOps,
  scope: Scope,
  walk: Walk,
): readonly OpenedFile[] | null {
  const router = walk.table.outside?.router;
  if (positionalOf(call).some((value) => value.source?.() === router)) {
    return null;
  }

  const opened = filesOpened(call, scope, walk);
  if (opened !== null) {
    return opened === "unread" ? null : opened;
  }

  if (!hasReceiver(call)) {
    return loadsLibrary(call, walk) ? [] : null;
  }

  const rule = walk.table.roots.children;
  const inside = childrenOf({ form: "call", call }, rule, null, walk);
  const files = (inside?.entries ?? []).map((inner) =>
    inner.form === "call" ? filesRunOnRouter(inner.call, scope, walk) : [],
  );
  return files.includes(null) ? null : files.flatMap((one) => one ?? []);
}

/** The files whose code the call runs, or "unread" when suss can't say which or can't open one. Null for a call that runs none. */
function filesOpened(
  call: CallOps,
  scope: Scope,
  walk: Walk,
): readonly OpenedFile[] | "unread" | null {
  if (loadsLibrary(call, walk)) {
    return null;
  }

  const run = call.filesRun?.(scope.bindings) ?? null;
  if (run === null) {
    return runsOtherCode(call, walk) ? "unread" : null;
  }

  const files = run.files?.map((file) => walk.sources.open?.(file) ?? null);
  return files === undefined || files.includes(null)
    ? "unread"
    : files.flatMap((one) => one ?? []);
}

/** Reads the entries of files that run on this scope's router. False when one of them starts a table of its own, or runs itself. */
function walkFilesRun(
  files: readonly OpenedFile[],
  scope: Scope,
  walk: Walk,
): boolean {
  const canRead = files.every(
    (file) =>
      !walk.running.has(file.displayPath) && rootsIn(file, walk).length === 0,
  );
  if (!canRead) {
    return false;
  }

  for (const { module, displayPath } of files) {
    walk.running.add(displayPath);
    inFile(walk, displayPath, () => {
      walkChildren(callsAsChildren(module.bodyCalls()), scope, walk);
    });
    walk.running.delete(displayPath);
  }
  return true;
}

/**
 * A call on another value. `%w[users u].each do |root_path| ... end`
 * declares its children once per element, so they are walked once per
 * element with the variable bound. Any other call, and an element that
 * reads as no word, is unread when it may add entries.
 */
function readCallOnValue(call: CallOps, scope: Scope, walk: Walk): void {
  const outside = walk.table.outside !== undefined;
  const loop = call.loopsOver?.() ?? null;
  const children = childrenOf(
    { form: "call", call },
    walk.table.roots.children,
    null,
    walk,
  );
  if (
    loop === null ||
    children === null ||
    !walk.table.loops.includes(call.method() ?? "") ||
    !writtenAsList(loop.over)
  ) {
    const files = outside ? filesRunOnRouter(call, scope, walk) : [];
    if (files === null || !walkFilesRun(files, scope, walk)) {
      pushUnreadUnder(call.calleeText(), scope, walk);
    }
    return;
  }
  loop.over.items().forEach((item, position) => {
    const word = wordOf(item, scope);
    if (word === null) {
      if (outside) {
        pushUnreadUnder(call.calleeText(), scope, walk);
      }
      return;
    }
    const bindings = new Map(scope.bindings);
    bindings.set(loop.element, word);
    if (loop.position !== null) {
      bindings.set(loop.position, String(position));
    }
    walkChildren(children, { ...scope, bindings }, walk);
  });
}

type RoleReader<R extends RouteRole> = (
  role: R,
  entry: Entry,
  scope: Scope,
  walk: Walk,
) => void;

const ROLE_READERS: {
  readonly [K in RouteRole["role"]]: RoleReader<
    Extract<RouteRole, { role: K }>
  >;
} = {
  serves: readServes,
  builds: readBuilds,
  expands: readExpands,
  scopes: readScopes,
  wraps: readWraps,
  base: readBase,
  defaults: readDefaults,
  fragment: readFragment,
  replay: readReplay,
  include: readInclude,
  mount: readMount,
  handlers: readHandlers,
};

/**
 * The entries a `wraps` entry is written around, read under its wrappers.
 * The entries after it in its own list get them through `scopeAfter`, and
 * so do the ones made on the router it returns, which are in that list.
 */
function readWraps(
  role: WrapsRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const children =
    role.children === undefined || returnsItsRouter(role)
      ? null
      : childrenOf(entry.source, role.children, entry.args, walk);
  if (children !== null) {
    walkChildren(
      children,
      withRegistered(scope, entry, role.wrappers.from),
      walk,
    );
  }
}

/** The scope the entries after this one in its list are read in. */
function scopeAfter(role: RouteRole, entry: Entry, scope: Scope): Scope {
  return role.role === "wraps"
    ? withRegistered(scope, entry, role.wrappers.from)
    : scope;
}

function readDefaults(
  role: DefaultsRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const children = childrenOf(entry.source, role.children, entry.args, walk);
  if (children !== null) {
    walkChildren(children, { ...scope, defaults: entry.args.keyword }, walk);
  }
}

function readFragment(
  role: FragmentRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const name = pickedWord(entry.args, role.name, scope);
  const children = childrenOf(entry.source, role.children, entry.args, walk);
  if (name !== null && children !== null) {
    walk.fragments.set(name, children);
  }
}

function readReplay(
  role: ReplayRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const names = entry.args.positional
    .slice(role.names.from)
    .map((value) => wordOf(value, scope))
    .filter((name): name is string => name !== null);
  replayFragments(names, scope, walk);
}

/** Walks each named fragment's children in the scope the replay is written in. */
function replayFragments(
  names: readonly string[],
  scope: Scope,
  walk: Walk,
): void {
  for (const name of names) {
    const children = walk.fragments.get(name);
    if (children !== undefined) {
      walkChildren(children, scope, walk);
    }
  }
}

function readServes(
  role: ServesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  if ("decorated" in role.handler) {
    readServesDecorated(role, entry, scope, walk);
    return;
  }
  if ("value" in role.handler) {
    readServesValue(role, role.handler.value, entry, scope, walk);
    return;
  }
  if (
    scope.unread !== null ||
    (!("fixed" in role.path) && wordUnread(entry.args, role.path, scope)) ||
    servedAtBase(role, entry.args, scope)
  ) {
    pushUnread(entry, walk);
    return;
  }
  for (const method of methodsOf(role, entry.args, scope, walk)) {
    serveAt(role, role.handler, entry.args, scope, walk, method);
  }
}

/** Whether a route a named handler serves under a base has nothing below the base, so it claims no path. */
function servedAtBase(
  role: ServesRole,
  args: EntryArgs,
  scope: Scope,
): boolean {
  if (scope.base === null || scope.expansion !== undefined) {
    return false;
  }
  const word =
    "fixed" in role.path ? "" : (firstWord(args, role.path, scope) ?? "");
  return !addsPath(joinRoutePath(scope.pathPrefix, word));
}

/** One route a served entry gives: its method, the handler, and the class a method handler is written in. */
interface Served {
  readonly method: string;
  readonly handler: ValueOps;
  readonly owner?: ValueOps;
}

/**
 * A decorator entry serves the definition under it at the decorator's
 * path: a function under each of the role's methods, or each method of
 * a class that `members` lists, as the handler of a route of its own.
 */
function readServesDecorated(
  role: ServesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const definition = entry.decorated ?? null;
  const own = ownPathOf(role, entry.args, scope, walk);
  if (definition === null || own.kind === "none") {
    return;
  }
  const served = servedBy(role, definition, entry.args, scope, walk);
  const made = {
    ...(entry.made === undefined ? {} : { made: entry.made }),
    ...wrappersOf(scope),
  };
  const place = placeOf(scope, own, walk);
  const on = entry.on ?? null;
  if ("unread" in place) {
    const prefix =
      scope.unread === null
        ? { prefix: scopePath(scope), ...doubtOf(scope) }
        : {};
    for (const one of served) {
      walk.outcomes.push({
        ...unreadEntry(place.unread, one, entry.source, {
          mounts: scope.mounts,
          on,
        }),
        method: one.method,
        ...prefix,
        ...made,
      });
    }
    return;
  }
  for (const one of served) {
    walk.outcomes.push({
      kind: "route",
      method: one.method,
      path: place.path,
      handler: one.handler,
      entry: entry.source,
      ...(one.owner === undefined ? {} : { owner: one.owner }),
      mounts: scope.mounts,
      ...(on === null ? {} : { on }),
      prefix: scopePath(scope),
      ...doubtOf(scope),
      ...made,
    });
  }
}

function servedBy(
  role: ServesRole,
  definition: ValueOps,
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): Served[] {
  if (!("members" in role.methods)) {
    return methodsOf(role, args, scope, walk).map((method) => ({
      method,
      handler: definition,
    }));
  }
  const { members } = role.methods;
  const cls = definition.asClass?.();
  if (cls === null || cls === undefined) {
    return [];
  }
  const own = cls
    .members("instance")
    .filter((member) => members.includes(member.name));
  const seen = new Set(own.map((member) => member.name));
  const inherited: { name: string; value: ValueOps }[] = [];
  for (const name of members) {
    if (seen.has(name)) {
      continue;
    }
    const method = cls.method?.(name, "instance") ?? null;
    if (method !== null) {
      inherited.push({ name, value: method });
    }
  }
  return [...own, ...inherited].map((member) => ({
    method: member.name.toUpperCase(),
    handler: member.value,
    owner: definition,
  }));
}

/** The path an entry serves at, or why it claims none. */
type Place = { readonly path: string } | { readonly unread: UnreadWhy };

/**
 * Where an entry whose own path is stated serves: its own path under the
 * scope's, with the base in front, or why no path is claimed for it:
 * something above it, its own path, or nothing below its base, which
 * claims none for the reason the piece the base was read from gives.
 */
function placeOf(
  scope: Scope,
  own: Exclude<OwnPath, { kind: "none" }>,
  walk: Walk,
): Place {
  if (scope.unread !== null) {
    return { unread: scope.unread };
  }
  if (own.kind === "unread") {
    return { unread: { reason: "pathUnread" } };
  }
  if (own.kind === "segment" && own.base !== undefined) {
    const below = joinTablePath(walk, "", own.segment);
    return addsPath(below)
      ? { path: basedPath(own.base, below) }
      : { unread: { reason: "pathUnread" } };
  }
  const below =
    own.kind === "segment"
      ? joinTablePath(walk, scope.pathPrefix, own.segment)
      : scope.pathPrefix || "/";
  if (scope.base === null) {
    return { path: below };
  }
  return addsPath(below)
    ? { path: basedPath(scope.base.hole, below) }
    : { unread: scope.base.unread };
}

/** Where an entry found through a receiver is: the mounts the walk came down, and the value it is made on. */
interface ReceiverPlace {
  readonly mounts?: readonly MountHop[];
  readonly on: CallOps | null;
}

function unreadEntry(
  unread: UnreadWhy,
  served: Omit<Served, "method">,
  entry: EntrySource,
  place?: ReceiverPlace,
): Extract<RouteOutcome, { kind: "unread"; handler: ValueOps }> {
  return {
    kind: "unread",
    reason: unread.reason,
    handler: served.handler,
    entry,
    ...(served.owner === undefined ? {} : { owner: served.owner }),
    ...(unread.loops === undefined ? {} : { loops: unread.loops }),
    ...(place?.mounts === undefined ? {} : { mounts: place.mounts }),
    ...(place === undefined || place.on === null ? {} : { on: place.on }),
    ...(unread.router === undefined ? {} : { router: unread.router }),
    ...(unread.shared === undefined ? {} : { shared: unread.shared }),
    ...(unread.unreadLink === undefined
      ? {}
      : { unreadLink: unread.unreadLink }),
  };
}

/** What an entry whose handler is a value says about its own path. */
type OwnPath =
  | {
      readonly kind: "segment";
      readonly segment: string;
      /** For a path that opens with a deployment base, the base's hole, with `segment` the path after it. */
      readonly base?: string;
    }
  | { readonly kind: "unread" }
  | { readonly kind: "index" }
  | { readonly kind: "none" };

/**
 * An entry whose handler is a value, such as React Router's
 * `<Route path element>`, serves its handler at its path, or at the
 * scope's own path when its index flag reads true. The entries nested
 * under it walk under its path; one with neither path nor index serves
 * nothing and leaves the path to its children as it is. A path that does
 * not read leaves no path to claim for it or for anything under it.
 */
function readServesValue(
  role: ServesRole,
  handlerPicks: readonly EntryPick[],
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const run = handlerPicked(role, handlerPicks, entry);
  const own = ownPathOf(role, entry.args, scope, walk);
  if (run === "spread") {
    const around = withRegistered(scope, entry, firstUnpicked(role));
    serveSpread(role, entry, around, walk, own);
  } else if (run.handler !== undefined && own.kind !== "none") {
    serveValue(
      role,
      entry,
      withWrappers(scope, run.wrappers),
      walk,
      valueAtCall(run.handler, scope),
      own,
    );
  }
  const inside = scopeInside(scope, own, walk);
  for (const rule of role.children ?? []) {
    const children = childrenOf(entry.source, rule, entry.args, walk);
    if (children !== null) {
      walkChildren(children, inside, walk);
      return;
    }
  }
}

/**
 * The handler the first pick that gives one reads, with the arguments
 * before it that run around it when the pick is `last`. A `last` pick
 * reads only after every position the role's other picks read, so an
 * entry that passes nothing more has no handler.
 */
function handlerPicked(
  role: ServesRole,
  picks: readonly EntryPick[],
  entry: Entry,
): { handler?: ValueOps; wrappers: readonly ValueOps[] } | "spread" {
  const { args } = entry;
  for (const pick of picks) {
    const handler = picked(args, pick);
    if (!("last" in pick) && handler !== undefined) {
      return { handler, wrappers: [] };
    }

    // The last argument is somewhere in the list the entry spreads.
    if ("last" in pick && spreadsArguments(entry) !== null) {
      return "spread";
    }

    const first = firstUnpicked(role);
    const last = args.positional.length - 1;
    if ("last" in pick && handler !== undefined && last >= first) {
      return { handler, wrappers: args.positional.slice(first, last) };
    }
  }
  return { wrappers: [] };
}

/** A method word and the space or tab after it, at the front of a path, as Go's `ServeMux` writes `"GET /items/{id}"`. A path's first character is never a method's. */
const METHOD_IN_PATH = /^([^\s/]+)[ \t]+(.*)$/s;

/** The method written at the front of a path, or null for none, and the path after it. */
function methodWritten(word: string): { method: string | null; path: string } {
  const match = METHOD_IN_PATH.exec(word);
  return match === null
    ? { method: null, path: word }
    : { method: match[1] ?? null, path: match[2] ?? "" };
}

/** The path a serves role reads from a word: the word, or for a role whose methods are in the path, what comes after the method. */
function pathWritten(role: ServesRole, word: string): string {
  return "inPath" in role.methods ? methodWritten(word).path : word;
}

/** The first position after every one a serves role reads a path, its methods, or a flag at. */
function firstUnpicked(role: ServesRole): number {
  const picks: EntryPick[] = [
    ...("fixed" in role.path ? [] : role.path),
    ...("pick" in role.methods ? [role.methods.pick] : []),
    ...(role.index === undefined ? [] : [role.index]),
    ...(role.formatless === undefined ? [] : [role.formatless.pick]),
  ];
  return (
    Math.max(-1, ...picks.map((pick) => ("at" in pick ? pick.at : -1))) + 1
  );
}

function ownPathOf(
  role: ServesRole,
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): OwnPath {
  if ("fixed" in role.path) {
    return { kind: "index" };
  }
  const value = firstPicked(args, role.path);
  if (value !== undefined) {
    const word = wordOf(value, scope);
    const written = word === null ? null : pathWritten(role, word);
    const base = baseRead(value, written, scope, walk);
    if (base !== null) {
      return { kind: "segment", segment: base.rest, base: base.hole };
    }
    return written === null
      ? { kind: "unread" }
      : { kind: "segment", segment: written };
  }
  if (role.index !== undefined && picked(args, role.index)?.flag() === true) {
    return { kind: "index" };
  }
  return { kind: "none" };
}

function scopeInside(scope: Scope, own: OwnPath, walk: Walk): Scope {
  if (scope.unread !== null) {
    return scope;
  }
  if (own.kind === "unread") {
    return withUnread(scope, { reason: "prefixUnread" }, walk);
  }
  if (own.kind === "segment" && own.base !== undefined) {
    return withBase(
      scope,
      { hole: own.base, rest: own.segment },
      { reason: "prefixUnread" },
      walk,
    );
  }
  if (own.kind === "segment") {
    return {
      ...scope,
      pathPrefix: joinTablePath(walk, scope.pathPrefix, own.segment),
    };
  }
  return scope;
}

function serveValue(
  role: ServesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
  handler: ValueOps,
  own: Exclude<OwnPath, { kind: "none" }>,
): void {
  const place = placeOf(scope, own, walk);
  const around = aroundValue(scope);
  if ("unread" in place) {
    const untraced = belowUntraced(scope, own, walk);
    walk.outcomes.push({
      ...unreadEntry(place.unread, { handler }, entry.source),
      ...(untraced === null
        ? {}
        : { untraced, method: methodsOf(role, entry.args, scope, walk)[0] }),
      ...around,
    });
    return;
  }
  for (const method of methodsOf(role, entry.args, scope, walk)) {
    walk.outcomes.push({
      kind: "route",
      method,
      path: place.path,
      handler,
      entry: entry.source,
      ...doubtOf(scope),
      ...around,
    });
  }
}

/** Serves every handler of a list at each path one of them states, and says a handler whose decorator doesn't read is unread. */
function readHandlers(
  role: HandlersRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const handlers = handlersListed(role, entry.args.positional[role.list.at]);
  if (handlers === null) {
    if (entry.source.form === "call") {
      sayLinkUnread(entry.source.call, entry.name, scope, walk);
    } else {
      pushUnreadUnder(entry.name, scope, walk, scope.through);
    }
    return;
  }
  const listed = handlers.map((written) => {
    const handler = valueAtCall(written, scope);
    return { handler, ...statedByDecorator(role, handler, scope, walk) };
  });
  const paths = new Set(listed.flatMap(({ path }) => path ?? []));
  for (const { handler, methods, path } of listed) {
    const serves: ServesRole = {
      role: "serves",
      methods,
      path: { fixed: "scope" },
      handler: { value: [] },
    };
    const places: Exclude<OwnPath, { kind: "none" }>[] =
      path === null
        ? [{ kind: "unread" }]
        : [...paths].map((segment) => ({ kind: "segment", segment }));
    for (const own of places) {
      serveValue(serves, entry, scope, walk, handler, own);
    }
  }
}

/** The handlers a value lists, or null when it isn't the list the role reads. */
function handlersListed(
  { list }: HandlersRole,
  value: ValueOps | null | undefined,
): readonly ValueOps[] | null {
  const last = value?.asCall?.({ follow: "names" }) ?? null;
  const made = last === null ? null : chainStart(last);
  return made?.isFrom(list.madeBy) === true ? positionalOf(made) : null;
}

/** The methods and the path a handler's decorator states, with a null path when either doesn't read. */
function statedByDecorator(
  role: HandlersRole,
  handler: ValueOps,
  scope: Scope,
  walk: Walk,
): { methods: readonly string[]; path: string | null } {
  const [decorator = null] = (handler.decorators?.() ?? []).flatMap((one) =>
    one.form === "call" && one.call.isFrom(role.decorator) ? [one.call] : [],
  );
  if (decorator === null) {
    return { methods: [], path: null };
  }
  const args = callArgs(decorator, walk.keywords, {});
  const methods = args.positional
    .flatMap((written) => {
      const several = written.asCall?.() ?? null;
      return several !== null && several.calleeText() === role.several
        ? positionalOf(several)
        : [written];
    })
    .flatMap((written) => {
      const word = written.source?.() ?? "";
      return Object.hasOwn(role.methods, word)
        ? (role.methods[word] ?? [])
        : [];
    });
  const path = wordOf(firstPicked(args, role.path), scope);
  const inFront =
    role.prefix === undefined ? undefined : picked(args, role.prefix);
  const prefix = inFront === undefined ? "" : wordOf(inFront, scope);
  return {
    methods,
    path:
      methods.length === 0 || path === null || prefix === null
        ? null
        : `${prefix}${path}` || "/",
  };
}

/** The doubt an outcome under the scope states, left out when its path is certain. */
function doubtOf(scope: Scope): { doubt?: PathDoubt } {
  if (scope.doubt === null) {
    return {};
  }

  const { after, ...why } = scope.doubt;
  const above = after.replace(/\/+$/, "");
  const { pathPrefix } = scope;
  return {
    doubt: {
      ...why,
      // A join that rewrote the path above leaves nothing certain below it.
      ...(pathPrefix.startsWith(above)
        ? { below: pathPrefix.slice(above.length) }
        : {}),
    },
  };
}

/** The path an entry has under the router the table can't trace, or null when there is no such router above it. */
function belowUntraced(
  scope: Scope,
  own: Exclude<OwnPath, { kind: "none" }>,
  walk: Walk,
): { below: string | null; isOneOfSeveral?: true } | null {
  if (scope.unread?.untraced !== true) {
    return null;
  }
  const segments = {
    segment: (segment: string) =>
      joinTablePath(walk, scope.pathPrefix, segment),
    index: () => scope.pathPrefix || "/",
    unread: () => null,
  };
  return {
    below: segments[own.kind](own.kind === "segment" ? own.segment : ""),
    ...(scope.unread.isOneOfSeveral === true ? { isOneOfSeveral: true } : {}),
  };
}

/** An entry whose handler is in a list spread into its arguments. It serves the path it states, or an unread one when the list writes the path too. */
function serveSpread(
  role: ServesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
  own: OwnPath,
): void {
  const place = placeOf(
    scope,
    own.kind === "none" ? { kind: "unread" } : own,
    walk,
  );
  const at =
    "unread" in place
      ? { path: null, noPath: place.unread.reason }
      : { path: place.path };
  for (const method of methodsOf(role, entry.args, scope, walk)) {
    walk.outcomes.push({
      kind: "unread",
      reason: "handlerSpread",
      method,
      ...at,
      entry: entry.source,
      ...aroundValue(scope),
    });
  }
}

/** What is around an entry whose handler is a value: its wrappers, the calls the walk came through, and what a value is at the last of them. */
function aroundValue(scope: Scope): RouteAround {
  return {
    ...wrappersOf(scope),
    ...(scope.through.length === 0 ? {} : { through: scope.through }),
    ...(scope.frame === null
      ? {}
      : { handedAt: (value) => valueAtCall(value, scope) }),
  };
}

/** The wrappers an outcome under the scope states, left out when none run around it. */
function wrappersOf(
  scope: Scope,
): Pick<RouteAround, "wrappers" | "wrappersUnread"> {
  return {
    ...(scope.wrappers.length === 0 ? {} : { wrappers: scope.wrappers }),
    ...(scope.wrappersUnread.length === 0
      ? {}
      : { wrappersUnread: scope.wrappersUnread }),
  };
}

/** The methods an entry serves its one handler under. A role whose methods are a class's members gives none here. */
function methodsOf(
  role: ServesRole,
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): readonly string[] {
  if (Array.isArray(role.methods)) {
    return role.methods.flatMap((method) => aliased(walk.table, method));
  }
  const methods = role.methods as Exclude<
    ServesRole["methods"],
    readonly string[]
  >;
  if ("members" in methods) {
    return [];
  }
  if ("inPath" in methods) {
    const word =
      "fixed" in role.path ? null : wordOf(firstPicked(args, role.path), scope);
    const written = word === null ? null : methodWritten(word).method;
    return written === null
      ? methods.inPath.unstated
      : aliased(walk.table, written);
  }
  const { pick, all, unstated } = methods;
  if (unstated !== undefined && picked(args, pick) === undefined) {
    return unstated;
  }
  const names = namesOf(args, pick, scope) ?? [];
  if (all !== undefined && names.includes(all)) {
    return ["*"];
  }
  return names.map((name) => name.toUpperCase());
}

/** The controller key and action a handler's text gives, or null when it has no separator. */
function handlerNamed(
  text: string,
  walk: Walk,
): { controllerKey: string; action: string } | null {
  const separator = walk.table.handler?.separator;
  const index = separator === undefined ? -1 : text.indexOf(separator);
  if (separator === undefined || index === -1) {
    return null;
  }
  return {
    controllerKey: text.slice(0, index),
    action: text.slice(index + separator.length),
  };
}

/** The handler the first pick that reads as one gives. */
function handlerOf(
  picks: readonly EntryPick[],
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): { controllerKey: string; action: string } | null {
  for (const pick of picks) {
    const word = pickedWord(args, pick, scope);
    const handler = word === null ? null : handlerNamed(word, walk);
    if (handler !== null) {
      return handler;
    }
  }
  return null;
}

function serveAt(
  role: ServesRole,
  handlerPicks: readonly EntryPick[],
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
  method: string,
): void {
  const narrowed =
    scope.narrowedBy.length > 0 || isNarrowed(role.narrows, args);
  const handler = handlerOf(handlerPicks, args, scope, walk);
  if ("fixed" in role.path) {
    if (handler !== null) {
      addRoute(
        walk,
        joinKey(walk, scope.namespace, handler.controllerKey),
        handler.action,
        {
          method,
          path: withScopeBase(
            scope,
            scope.pathPrefix === "" ? "/" : scope.pathPrefix,
          ),
          ...(narrowed ? { narrowed: true } : {}),
        },
      );
    }
    return;
  }
  const on = pickedWord(args, role.bare?.on, scope);
  const base =
    scope.expansion === undefined
      ? scope.pathPrefix
      : baseForOn(scope.expansion, on);
  const served =
    handler === null
      ? bareRoute(role, handlerPicks, args, scope, walk)
      : stated(handler, role, args, scope, walk);
  if (served === null) {
    return;
  }
  const formatless =
    role.formatless !== undefined &&
    picked(args, role.formatless.pick)?.flag() === role.formatless.when;
  addRoute(walk, served.controllerKey, served.action, {
    method,
    path: withScopeBase(scope, joinRoutePath(base, served.path)),
    ...(formatless ? { formatless: true } : {}),
    ...(narrowed ? { narrowed: true } : {}),
  });
}

interface ServedAt {
  readonly controllerKey: string;
  readonly action: string;
  readonly path: string;
}

/** The handler the entry states, at the first path its picks read. */
function stated(
  handler: { controllerKey: string; action: string },
  role: ServesRole,
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): ServedAt | null {
  const word = "fixed" in role.path ? null : firstWord(args, role.path, scope);
  return word === null
    ? null
    : {
        controllerKey: joinKey(walk, scope.namespace, handler.controllerKey),
        action: handler.action,
        path: pathWritten(role, word),
      };
}

/** The base path an entry inside an expansion starts from, given its `on`. */
function baseForOn(expansion: Expansion, on: string | null): string {
  if (on === "collection") {
    return expansion.collectionBase;
  }
  if (on === "member") {
    return expansion.memberBase;
  }
  return expansion.ambientBase;
}

/** Where an entry that states no handler routes to, with its namespace joined. */
function bareRoute(
  role: ServesRole,
  handlerPicks: readonly EntryPick[],
  args: EntryArgs,
  scope: Scope,
  walk: Walk,
): ServedAt | null {
  const bare = role.bare;
  const path = pickedWord(args, bare?.path, scope);
  if (bare === undefined || path === null) {
    return null;
  }
  const statedAction = pickedWord(args, bare.action, scope);
  const inPath =
    bare.handlerInPath !== undefined &&
    [bare.action, ...handlerPicks].every(
      (pick) => picked(args, pick) === undefined,
    )
      ? handlerSpelledBy(path, bare.handlerInPath, bare.wordRule)
      : null;
  if (inPath !== null) {
    return {
      controllerKey: joinKey(walk, scope.namespace, inPath.controllerKey),
      action: inPath.action,
      path,
    };
  }
  const action = statedAction ?? actionFromPath(path, bare.wordRule);
  const controller = pickedWord(args, bare.controller, scope);
  const controllerKey =
    controller !== null
      ? joinKey(walk, scope.namespace, controller)
      : scope.expansion?.controllerKey;
  return controllerKey === undefined || action === null
    ? null
    : { controllerKey, action, path };
}

/**
 * The path as an action when it is one word, with the rule's character
 * replaced. A path with any other character in it, a slash or a
 * parameter's colon, gives no action.
 */
function actionFromPath(
  path: string,
  rule: { readonly replace: readonly [string, string] },
): string | null {
  const [from, to] = rule.replace;
  const word = new RegExp(`^[\\w${escapeForClass(from)}]+$`);
  return word.test(path) ? path.replaceAll(from, to) : null;
}

/**
 * The controller and action a path of two or more words joined by `/`
 * spells, `stories` and `recent` for `/stories/recent`, or null for a
 * path with anything else in it, such as a parameter's colon.
 */
function handlerSpelledBy(
  path: string,
  inPath: { readonly optionalSuffix: string },
  rule: { readonly replace: readonly [string, string] },
): { controllerKey: string; action: string } | null {
  const [from, to] = rule.replace;
  const written = path.endsWith(inPath.optionalSuffix)
    ? path.slice(0, -inPath.optionalSuffix.length)
    : path;
  const word = `[\\w${escapeForClass(from)}]+`;
  const trimmed = written.replace(/^\//, "");
  if (!new RegExp(`^${word}(/${word})+$`).test(trimmed)) {
    return null;
  }
  const last = trimmed.lastIndexOf("/");
  return {
    controllerKey: trimmed.slice(0, last).replaceAll(from, to),
    action: trimmed.slice(last + 1).replaceAll(from, to),
  };
}

function escapeForClass(text: string): string {
  return text.replace(/[\\\]^-]/g, "\\$&");
}

function readExpands(
  role: ExpandsRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const { args } = entry;
  if (
    scope.unread !== null ||
    wordUnread(args, [role.name], scope) ||
    wordUnread(args, role.path === undefined ? [] : [role.path], scope)
  ) {
    pushUnread(entry, walk);
    return;
  }
  const name = pickedWord(args, role.name, scope);
  if (name === null) {
    return;
  }
  const naming = walk.sources.naming;
  const controllerSegment =
    pickedWord(args, role.controller, scope) ??
    (role.controllerNaming === "plural" ? naming.plural(name) : name);
  const moduleName = pickedWord(args, role.module, scope);
  const namespace =
    moduleName === null
      ? scope.namespace
      : joinKey(walk, scope.namespace, moduleName);
  const controllerKey = joinKey(walk, namespace, controllerSegment);
  const segment = pickedWord(args, role.path, scope) ?? name;
  const base = joinRoutePath(
    scope.expansion?.nestedBase ?? scope.pathPrefix,
    segment,
  );
  // The collection routes would be served at the base itself.
  if (scope.base !== null && !addsPath(base)) {
    pushUnread(entry, walk);
    return;
  }
  const shallow = scope.shallow || pickedFlag(args, role.shallow) === true;
  const bases = expansionBases(role, {
    base,
    // A shallow expansion's member routes leave the expansions around it
    // and start from the shallow path.
    memberFrom:
      shallow && role.member === "id"
        ? joinRoutePath(scope.shallowPath, segment)
        : base,
    param: pickedWord(args, role.param, scope) ?? "id",
    singular: naming.singular(name),
  });

  const narrowed =
    scope.narrowedBy.length > 0 || isNarrowed(role.narrows, args);
  const only = namesOf(args, role.only, scope);
  const except = namesOf(args, role.except, scope);
  for (const [action, rows] of Object.entries(role.rows)) {
    if (only !== null && !only.includes(action)) {
      continue;
    }

    if (except?.includes(action)) {
      continue;
    }

    for (const route of rows.flatMap((row) =>
      rowRoutes(walk.table, row, {
        collection: base,
        member: bases.memberBase,
      }),
    )) {
      addRoute(walk, controllerKey, action, {
        ...route,
        path: withScopeBase(scope, route.path),
        ...(narrowed ? { narrowed: true } : {}),
      });
    }
  }

  const inside: Scope = {
    ...scope,
    namespace,
    shallow,
    ...(narrowed && scope.narrowedBy.length === 0
      ? { narrowedBy: [entry.name] }
      : {}),
    expansion: {
      controllerKey,
      collectionBase: base,
      memberBase: bases.memberBase,
      nestedBase: bases.nestedBase,
      ambientBase: bases.nestedBase,
    },
  };
  replayFragments(namesOf(args, role.concerns, scope) ?? [], inside, walk);
  const children = childrenOf(entry.source, role.children, args, walk);
  if (children !== null) {
    walkChildren(children, inside, walk);
  }
}

function pickedFlag(
  args: EntryArgs,
  pick: EntryPick | undefined,
): boolean | null {
  return pick === undefined ? null : (picked(args, pick)?.flag() ?? null);
}

/**
 * The member base and the base a nested expansion goes under. The
 * nesting parameter comes from the entry's own name and its `param`,
 * whatever `path:` said the URL reads.
 */
function expansionBases(
  role: ExpandsRole,
  at: {
    readonly base: string;
    readonly memberFrom: string;
    readonly param: string;
    readonly singular: string;
  },
): { memberBase: string; nestedBase: string } {
  return {
    memberBase:
      role.member === "id" ? `${at.memberFrom}/:${at.param}` : at.base,
    nestedBase:
      role.nested === "singularId"
        ? `${at.memberFrom}/:${at.singular}_${at.param}`
        : at.base,
  };
}

function readScopes(
  role: ScopesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const { source } = entry;
  const children =
    linksWritten(role.children, source, scope, walk) ??
    childrenOf(source, role.children, entry.args, walk);
  if (children === null) {
    if (role.children.in === "chain" && source.form === "call") {
      sayLinkUnread(source.call, entry.name, scope, walk);
    }
    return;
  }
  const within =
    source.form === "call"
      ? withDoubts(
          insideScope(source.call, scope, walk),
          { built: source.call },
          walk,
        )
      : scope;
  const withWrappers =
    role.wrappers === undefined
      ? within
      : withRegistered(within, entry, role.wrappers.from);
  const wrapped = isNarrowed(role.narrows, entry.args)
    ? { ...withWrappers, narrowedBy: [...withWrappers.narrowedBy, entry.name] }
    : withWrappers;
  if (role.noValue !== undefined) {
    walkChildren(children, prefixedScope(role, entry, wrapped, walk), walk);
    return;
  }
  if (
    role.both === undefined &&
    role.path === undefined &&
    role.namespace === undefined
  ) {
    walkChildren(children, wrapped, walk);
    return;
  }
  const segments = scopeSegments(role, entry.args, wrapped);
  if (segments === null) {
    walkChildren(
      children,
      withUnread(wrapped, { reason: "prefixUnread" }, walk),
      walk,
    );
    return;
  }
  const base = scopeBase(role, entry.args, segments.path, wrapped, walk);
  if (base !== null) {
    const named = enterScope(wrapped, { ...segments, path: null }, role, walk);
    walkChildren(
      children,
      withBase(named, base, { reason: "prefixUnread" }, walk),
      walk,
    );
    return;
  }
  const inside = enterScope(wrapped, segments, role, walk);
  walkChildren(
    children,
    wordUnread(entry.args, role.path ?? [], wrapped)
      ? withUnread(inside, { reason: "prefixUnread" }, walk)
      : inside,
    walk,
  );
}

/** The base a scope's own path is, for a scope whose path is not also its namespace, which a base cannot be. */
function scopeBase(
  role: ScopesRole,
  args: EntryArgs,
  word: string | null,
  scope: Scope,
  walk: Walk,
): BaseRead | null {
  const value = firstPicked(args, role.path ?? []);
  return role.both !== undefined || value?.nothing?.() === true
    ? null
    : baseRead(value, word, scope, walk);
}

/**
 * The scope with what an entry runs around the routes under it added
 * after the wrappers already there, each as the call the walk is inside
 * hands it.
 */
function withWrappers(scope: Scope, wrappers: readonly ValueOps[]): Scope {
  return wrappers.length === 0
    ? scope
    : {
        ...scope,
        wrappers: [
          ...scope.wrappers,
          ...wrappers.map((one) => valueAtCall(one, scope)),
        ],
      };
}

/**
 * The scope with the wrappers an entry registers from position `from` on
 * added. When a list is spread into the arguments, as Go's `Use(mws...)`
 * writes, the walk can't list what is in it, so the entry is kept as a
 * registration whose wrappers did not all read.
 */
function withRegistered(scope: Scope, entry: Entry, from: number): Scope {
  const wrapped = withWrappers(scope, entry.args.positional.slice(from));
  const call = spreadsArguments(entry);
  return call === null
    ? wrapped
    : {
        ...wrapped,
        wrappersUnread: [
          ...wrapped.wrappersUnread,
          { call, reason: "spread", after: wrapped.wrappers.length },
        ],
      };
}

/** The entry's call when it spreads a list into its arguments, or null. */
function spreadsArguments({ source }: Entry): CallOps | null {
  const from =
    source.form === "call" ? source.call.splats?.().positionalFrom : null;
  return source.form === "call" && typeof from === "number"
    ? source.call
    : null;
}

/**
 * The scope under a library's router, read the way the library reads its
 * prefix, or under the path its mount states in place of that prefix. The
 * reason one does not read counts ahead of what the mounts above say,
 * since the router is built with its own prefix.
 */
function prefixedScope(
  role: ScopesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): Scope {
  if (typeof entry.inPlace === "string") {
    return scopeUnder(scope, entry.inPlace, walk);
  }
  const own = builtPrefixScope(role, entry, scope, walk);
  // The path that didn't read goes in place of the router's own, so only what is below both is certain.
  return entry.inPlace === null && own.doubt !== null
    ? withOwnUnread(own, own.doubt, walk)
    : own;
}

/** The scope under the prefix a router is built with. */
function builtPrefixScope(
  role: ScopesRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): Scope {
  const router = entry.source.form === "call" ? entry.source.call : null;
  const about = router === null ? {} : { router };
  const prefix = ownPrefix(role, entry.args, scope);
  const base = prefixBase(
    firstPicked(entry.args, role.path ?? []),
    prefix,
    scope,
    walk,
  );
  if (base !== null) {
    return withBase(
      scope,
      { ...base, rest: trailingSlashOf(role, base.rest) },
      { reason: "prefixUnread", ...about },
      walk,
    );
  }
  if (prefix.kind === "unreadable") {
    return withOwnUnread(scope, { reason: prefix.reason, ...about }, walk);
  }
  return prefix.kind === "stated"
    ? scopeUnder(scope, trailingSlashOf(role, prefix.value), walk)
    : scope;
}

/** The scope with one more piece of path after its own. */
function scopeUnder(scope: Scope, path: string, walk: Walk): Scope {
  return {
    ...scope,
    pathPrefix: joinTablePath(walk, scope.pathPrefix, path),
  };
}

/** A scope's path with its trailing slashes left off when the library trims them. */
function trailingSlashOf(role: ScopesRole, path: string): string {
  return role.trailingSlash === "trimmed" ? path.replace(/\/+$/, "") : path;
}

/** A router's own prefix, with the reason it gives no path when it does not read. */
type OwnPrefix =
  | Exclude<PrefixRead, { kind: "unreadable" }>
  | {
      readonly kind: "unreadable";
      readonly reason: "prefixUnread" | "prefixUnstated";
    };

/** The prefix a router is built with: the one it states, or the one its library makes when it states none. */
function ownPrefix(role: ScopesRole, args: EntryArgs, scope: Scope): OwnPrefix {
  const stated = prefixRead(
    firstPicked(args, role.path ?? []),
    role.noValue ?? "unreadable",
    scope,
  );
  if (stated.kind === "unreadable") {
    return { kind: "unreadable", reason: "prefixUnread" };
  }
  if (stated.kind === "stated" || role.defaultPath === undefined) {
    return stated;
  }
  const word = wordOf(firstPicked(args, role.defaultPath.slashThen), scope);
  return word === null
    ? { kind: "unreadable", reason: "prefixUnstated" }
    : { kind: "stated", value: `/${word}` };
}

/** What a library prefix says where it is written: a path, none at all, or something that does not read as a string. */
type PrefixRead =
  | { readonly kind: "stated"; readonly value: string }
  | { readonly kind: "unstated" }
  | { readonly kind: "unreadable" };

/** Whether a library reads a value written for a prefix as none. */
const READS_AS_NONE: Readonly<Record<NoValue, (value: ValueOps) => boolean>> = {
  unstated: writesNoValue,
  nullUnstated: (value) => value.nothing?.() === true,
  unreadable: () => false,
};

function prefixRead(
  value: ValueOps | undefined,
  noValue: NoValue,
  scope: Scope,
): PrefixRead {
  if (value === undefined || READS_AS_NONE[noValue](value)) {
    return { kind: "unstated" };
  }
  const word = wordOf(value, scope);
  return word === null
    ? { kind: "unreadable" }
    : { kind: "stated", value: word };
}

/** A deployment base read from one piece of path, and the path text after its hole, empty or starting with `/`. */
interface BaseRead {
  readonly hole: string;
  readonly rest: string;
}

/** The base a library prefix is, as `baseRead` says, or null for one written as no value, which adds no path. */
function prefixBase(
  value: ValueOps | undefined,
  prefix: PrefixRead,
  scope: Scope,
  walk: Walk,
): BaseRead | null {
  return prefix.kind === "unstated"
    ? null
    : baseRead(
        value,
        prefix.kind === "stated" ? prefix.value : null,
        scope,
        walk,
      );
}

/**
 * The deployment base a piece of path is, for a table that reads one,
 * when nothing in front of the piece adds path text. The piece is read
 * as a URL when it does not read as a word, or reads as `""` or `/`,
 * which a default taken over an unread value can. The rules for what
 * reads as a base are on `RouteTableDeclaration.deploymentBase`.
 */
function baseRead(
  value: ValueOps | undefined,
  word: string | null,
  scope: Scope,
  walk: Walk,
): BaseRead | null {
  if (
    walk.table.deploymentBase !== true ||
    value === undefined ||
    (word !== null && addsPath(word)) ||
    !atFront(scope)
  ) {
    return null;
  }
  const known = baseOfNames(value, scope);
  if (known !== undefined || scope.severalPaths === true) {
    return known ?? null;
  }
  const url = valueAtCall(value, scope).url?.() ?? null;
  if (url === null || url.host !== undefined) {
    return null;
  }
  return namedBase(url) ?? templateBase(url.path);
}

/** The base an argument starts with once the names in it are read, looked for in the caller when it is a parameter. Undefined when the names don't settle it. */
function baseOfNames(
  value: ValueOps,
  scope: Scope,
): BaseRead | null | undefined {
  const handed = handedFor(value, scope.frame);
  return handed?.value === undefined
    ? scope.bases.get(value.site?.() ?? "")
    : baseOfNames(handed.value, handed.scope);
}

/** A URL that is one value that did not read, or a default of `""` or `/` taken over one, read as the base that value is. */
function namedBase(url: UrlTarget): BaseRead | null {
  if (url.unreadName === undefined || !onlyTheBase(url)) {
    return null;
  }
  return { hole: patternHole(url.unreadName), rest: "" };
}

function onlyTheBase(url: UrlTarget): boolean {
  if (url.tookDefault !== true) {
    return url.path === undefined;
  }
  return url.empty === true || (url.path !== undefined && !addsPath(url.path));
}

/** One hole, after one `/` at most, then text with no other hole. */
const BASE_TEMPLATE = /^\/?(\{[^{}]+\})([^{}]*)$/;

/** A URL path written as one hole and the text after it, which starts a new segment where it writes no `/`. */
function templateBase(path: string | undefined): BaseRead | null {
  const match = path === undefined ? null : BASE_TEMPLATE.exec(path);
  if (match === null) {
    return null;
  }
  const [, hole = "", after = ""] = match;
  return baseWithText(hole, after);
}

function baseWithText(hole: string, after: string): BaseRead {
  return {
    hole,
    rest: after === "" || after.startsWith("/") ? after : `/${after}`,
  };
}

/** Whether every path above the scope read. */
function pathKnown(scope: Scope): boolean {
  return scope.unread === null && scope.doubt === null;
}

/** Whether every path above the scope read, with no base and no path text in front of what it adds. */
function atFront(scope: Scope): boolean {
  return (
    scope.base === null &&
    pathKnown(scope) &&
    !addsPath(scope.expansion?.nestedBase ?? scope.pathPrefix)
  );
}

/** Whether a path has any text other than slashes. */
function addsPath(path: string): boolean {
  return !/^\/*$/.test(path);
}

/** The scope under a base read from one piece, with the text after the base as its path. */
function withBase(
  scope: Scope,
  read: BaseRead,
  unread: ScopeUnread,
  walk: Walk,
): Scope {
  return {
    ...scope,
    base: { hole: read.hole, unread },
    pathPrefix: belowBase(read, walk),
  };
}

/** The path a piece writes after its base, joined the way the table joins a path. */
function belowBase(read: BaseRead, walk: Walk): string {
  return read.rest === "" ? "" : joinTablePath(walk, "", read.rest);
}

/** A path under a base, written after the base's hole. */
function basedPath(hole: string, below: string): string {
  return below === "" || below.startsWith("/")
    ? `${hole}${below}`
    : `${hole}/${below}`;
}

/** The path a scope's routes go under, with its base in front when it has one. */
function scopePath(scope: Scope): string {
  return withScopeBase(scope, scope.pathPrefix);
}

/** A path finished under a scope, with the scope's base in front when it has one. */
function withScopeBase(scope: Scope, path: string): string {
  return scope.base === null ? path : basedPath(scope.base.hole, path);
}

/** What a library that tests its prefix for truth reads as none: `""`, `0`, `false`, or the language's literal for no value. */
function writesNoValue(value: ValueOps): boolean {
  const literal = value.literal?.() ?? null;
  return (
    literal === "" ||
    literal === 0 ||
    literal === false ||
    value.nothing?.() === true
  );
}

/** The path and namespace segments a scope adds, or null when its one word for both reads nothing. */
function scopeSegments(
  role: ScopesRole,
  args: EntryArgs,
  scope: Scope,
): { path: string | null; namespace: string | null } | null {
  if (role.both !== undefined) {
    const both = pickedWord(args, role.both, scope);
    return both === null ? null : { path: both, namespace: both };
  }
  return {
    path: firstWord(args, role.path ?? [], scope),
    namespace: firstWord(args, role.namespace ?? [], scope),
  };
}

/**
 * The scope a scopes entry's children walk under. Inside an expansion
 * the path continues from where a nested expansion would go, such as
 * `/users/:user_id`. The expansion itself is left, so an entry inside
 * that states no controller is not read.
 */
function enterScope(
  scope: Scope,
  segments: { path: string | null; namespace: string | null },
  role: ScopesRole,
  walk: Walk,
): Scope {
  const base = scope.expansion?.nestedBase ?? scope.pathPrefix;
  const { expansion: _left, ...kept } = scope;
  return {
    ...kept,
    pathPrefix:
      segments.path !== null ? joinRoutePath(base, segments.path) : base,
    namespace:
      segments.namespace !== null
        ? joinKey(walk, scope.namespace, segments.namespace)
        : scope.namespace,
    shallowPath:
      role.shallowPath === true && segments.path !== null
        ? joinRoutePath(scope.shallowPath, segments.path)
        : scope.shallowPath,
  };
}

function readBase(
  role: BaseRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const expansion = scope.expansion;
  const children = childrenOf(entry.source, role.children, entry.args, walk);
  if (expansion === undefined || children === null) {
    return;
  }
  const ambientBase =
    role.which === "member" ? expansion.memberBase : expansion.collectionBase;
  walkChildren(
    children,
    { ...scope, expansion: { ...expansion, ambientBase } },
    walk,
  );
}

function readInclude(
  role: IncludeRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const name = pickedWord(entry.args, role.name, scope);
  if (name === null || walk.included.has(name)) {
    return;
  }
  walk.included.add(name);
  const module = walk.sources.include(name);
  if (module === null) {
    walk.gaps.push({ kind: "missingInclude", file: walk.file, name });
    return;
  }
  walkChildren(callsAsChildren(module.bodyCalls()), scope, walk);
}

/** The first pick that gives a value, read as the source writes it. */
function firstSource(
  args: EntryArgs,
  picks: readonly EntryPick[],
): string | null {
  const value = firstPicked(args, picks);
  return value === undefined ? null : (value.source?.() ?? null);
}

/** The first pick that gives a value, read as a word. */
function firstValueWord(
  args: EntryArgs,
  picks: readonly EntryPick[],
  scope: Scope,
): string | null {
  const pick = picks.find((one) => picked(args, one) !== undefined);
  return pickedWord(args, pick, scope);
}

/**
 * Serves the mounted table's first root under the mount's path, keyed
 * under the table's namespace, whatever namespace the mount is written
 * in. A mount of anything that is not a mounted table, or of the table
 * being walked, is recorded as unread.
 */
function readMount(
  role: MountRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  if (role.prefix !== undefined) {
    for (const one of eachTimeMade(entry, walk)) {
      readValueMount(role, role.prefix, one, scope, walk);
    }
    return;
  }

  const written = firstSource(entry.args, role.table);
  const owner = written === null ? null : walk.sources.ownerOf(written);
  const mountPath = firstValueWord(entry.args, role.at, scope);
  if (
    scope.unread !== null ||
    owner === null ||
    owner.table !== "mounted" ||
    mountPath === null ||
    walk.mounting.has(owner.name)
  ) {
    walk.gaps.push({
      kind: "unread",
      file: walk.file,
      name: entry.name,
      ...(owner === null && mountPath !== null && scope.unread === null
        ? {
            at: withScopeBase(
              scope,
              joinRoutePath(scope.pathPrefix, mountPath),
            ),
          }
        : {}),
    });
    return;
  }
  const root = walk.mounted.get(owner.name);
  if (root === undefined) {
    return;
  }
  walk.mounting.add(owner.name);
  const prefix = joinRoutePath(scope.pathPrefix, mountPath);
  inFile(walk, root.displayPath, () => {
    walkChildren(
      root.children,
      {
        ...EMPTY_SCOPE,
        pathPrefix: prefix,
        base: scope.base,
        namespace: owner.namespace,
        shallowPath: prefix,
      },
      walk,
    );
  });
  walk.mounting.delete(owner.name);
}

/** The loop whose variable a mount's table can be: a `for` statement, which the facts state with `elementOf`. */
const FOR_LOOP = "for";

/** A value a mount puts under its path: the call that built it, and the links it came through when it is the end of a chain that reads. */
interface MountedValue {
  readonly call: CallOps;
  readonly chain: Chain | null;
}

/** What a mount's table comes to: the values it mounts, or a loop the table cannot list. */
type Mounted =
  | { readonly kind: "values"; readonly values: readonly MountedValue[] }
  | { readonly kind: "unlisted" };

const UNLISTED: Mounted = { kind: "unlisted" };

/** The mount a value is read from, and the calls the walk went into to come to it. */
interface MountedFrom {
  readonly mount: CallOps;
  readonly into: CallInto | null;
}

function unchained(calls: readonly CallOps[]): Mounted {
  return {
    kind: "values",
    values: calls.map((call) => ({ call, chain: null })),
  };
}

/**
 * The values a mount's table comes to: the call that built it, or for
 * the variable of a `for` loop, the call behind each item of the list
 * the loop goes over, written out in place or returned by a call the
 * rules settle. A loop over anything else, or over an item that comes to
 * no call, is one the table cannot list.
 */
function mountedOf(
  value: ValueOps | undefined,
  from: MountedFrom | null,
  walk: Walk,
): Mounted {
  const values = routersAt(value ?? null, from, walk);
  if (values.length > 0) {
    return { kind: "values", values };
  }
  if (!walk.table.loops.includes(FOR_LOOP)) {
    return unchained([]);
  }
  const over = value?.element?.() ?? null;
  if (over === null) {
    // A loop that takes each element apart says no more about which value
    // a part is than a loop over a list the table cannot read.
    return (value?.elementPart?.() ?? null) === null ? unchained([]) : UNLISTED;
  }
  const items = itemsLooped(over);
  if (items === null) {
    return UNLISTED;
  }
  const calls = items.map((item) => routersBuilt(item, walk));
  return calls.every((built) => built.length > 0)
    ? unchained(calls.flat())
    : UNLISTED;
}

/**
 * The call that built the router a value is: followed through names,
 * fields and the project functions that return it, and for a table that
 * reads chains, back to the first call of the chain it ends. A name
 * written as two values, or a function that returns two, counts when both
 * come to one chain, as a router a branch adds a mount to does.
 */
function routerBuilt(value: ValueOps, walk: Walk): CallOps | null {
  const built = eachRouterBuilt(value, walk);
  const [only] = built;
  return only !== undefined && built.length === 1 ? only : null;
}

/**
 * Each call that may have built the router, several where a branch or a
 * build chooses between them. A table that doesn't read chains only gets
 * a router the value always is, since `asCalls` also gives the values that
 * another write replaces before the mount.
 */
function eachRouterBuilt(value: ValueOps, walk: Walk): readonly CallOps[] {
  const built = value.asCall?.({ follow: "writtenAs" }) ?? null;
  const one = built === null ? [] : [built];
  if (!readsChains(walk.table)) {
    return one;
  }
  const each = value.asCalls?.() ?? [];
  return distinctCalls(
    (each.length > 0 ? each : one).flatMap((call) => chainStarts(call, walk)),
  );
}

/**
 * Each router a value may be. A branch or a build can choose between two
 * calls, and then a mount of the value may mount either. There are also
 * several when every write of a name makes the same call, as
 * `router = APIRouter()` does again in a branch. An entry made on such a
 * name is on the last one, so a mount of the name has it once, beside
 * what was added to the others before.
 */
function routersBuilt(value: ValueOps, walk: Walk): readonly CallOps[] {
  const built = eachRouterBuilt(value, walk);
  return built.length === 1
    ? distinctCalls([
        ...(value.earlierCalls?.() ?? []).map((one) => routerOf(one, walk)),
        ...built,
      ])
    : built;
}

/** The routers one value may be: the start of each chain it may end, or each call that may have built it when its chains don't read. */
function routersAt(
  value: ValueOps | null,
  from: MountedFrom | null,
  walk: Walk,
): readonly MountedValue[] {
  if (value === null) {
    return [];
  }
  const chains =
    from === null ? null : chainsTo(value, from.mount, from.into, walk);
  if (chains !== null) {
    return chains.map((chain) => ({ call: chain.start.call, chain }));
  }
  return routersBuilt(value, walk).map((call) => ({ call, chain: null }));
}

/**
 * The items of what a loop goes over: a list written out in place, or a
 * call the rules settle on one. A call that returns no item says no more
 * about what the loop mounts than one they do not settle.
 */
function itemsLooped(over: ValueOps): readonly ValueOps[] | null {
  if (writtenAsList(over)) {
    return over.items();
  }
  const returned = over.returnedItems?.() ?? null;
  return returned === null || returned.length === 0 ? null : returned;
}

/** What a mount of a value the source built comes to, or null for an entry that is no such mount. */
function valueMounted(entry: ReceiverEntry, walk: Walk): Mounted | null {
  const role = walk.table.roles[entry.name];
  if (role?.role !== "mount" || role.prefix === undefined) {
    return null;
  }
  const from = { mount: entry.call, into: null };
  const times = (entry.call.eachTime?.() ?? [entry.call]).map((call) => {
    const args = callArgs(call, walk.keywords, {});
    return mountedOf(firstPicked(args, role.table), from, walk);
  });
  return times.some((one) => one.kind === "unlisted")
    ? UNLISTED
    : {
        kind: "values",
        values: times.flatMap((one) =>
          one.kind === "values" ? one.values : [],
        ),
      };
}

/** An entry once for each file that a loop around it loads, with that file's values, or the entry alone. */
function eachTimeMade(entry: Entry, walk: Walk): readonly Entry[] {
  const { source } = entry;
  const times =
    source.form === "call" ? (source.call.eachTime?.() ?? null) : null;
  return (
    times?.map((call) => ({
      ...entry,
      args: callArgs(call, walk.keywords, {}),
    })) ?? [entry]
  );
}

/**
 * A mount of a value the source built, such as `include_router(router,
 * prefix=...)`: the call that built each value is walked as an entry,
 * under the mount's path. A mount of a value the table does not read,
 * such as a router a library builds, is recorded as unread at the path
 * it is mounted at, since that value may serve any path under it.
 */
function readValueMount(
  role: MountRole,
  prefix: "inFront" | "replaces",
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const { source } = entry;
  const from =
    source.form === "call"
      ? { mount: source.call, into: callsAround(scope.frame) }
      : null;
  const mounted = mountedOf(firstPicked(entry.args, role.table), from, walk);
  const atValue = firstPicked(entry.args, role.at);
  const read = prefixRead(atValue, role.noValue ?? "unreadable", scope);
  const at: MountAt = {
    read,
    base: prefix === "inFront" ? prefixBase(atValue, read, scope, walk) : null,
  };
  const all = mounted.kind === "unlisted" ? [] : mounted.values;
  const values =
    source.form === "call"
      ? all.filter(({ call }) => !onlyTestsSay(source.call, call, walk))
      : all;
  if (all.length > 0 && values.length === 0) {
    return;
  }
  const inPlace = prefix === "replaces" ? pathInPlace(read) : undefined;
  // `app = nest_under(app)` gives `app` the outer router as well, which can't nest itself.
  const outside = values.filter((value) => !isOpenAround(value, scope, walk));
  const walked = (outside.length > 0 ? outside : values).map((value) =>
    walkMountedValue(
      value,
      inPlace,
      mountedScope(
        at,
        { table: role.table, prefix },
        entry,
        value.call,
        scope,
        walk,
      ),
      walk,
    ),
  );
  if (walked.length > 0 && walked.every((done) => done)) {
    return;
  }
  const path = mountedPath(at, prefix, scope, walk);
  walk.gaps.push({
    kind: "unread",
    file: walk.file,
    name: entry.name,
    ...(path === null ? {} : { at: path }),
    ...(scope.through.length === 0 ? {} : { through: scope.through }),
    ...unreadMount(role, entry, scope, walk),
  });
}

/** Whether the walk is already inside a value it would mount, for a table that reads chains. A function called twice builds two routers with one call, so a chain is told by the calls that led to its start as well. */
function isOpenAround(
  { call, chain }: MountedValue,
  scope: Scope,
  walk: Walk,
): boolean {
  return chain === null
    ? readsChains(walk.table) && isAround(call, scope)
    : walk.opened.includes(keyOfLink(chain.start));
}

/** Whether the walk is already inside a router. */
function isAround(router: CallOps, scope: Scope): boolean {
  const key = keyOf(router);
  return scope.through.some((one) => keyOf(one) === key);
}

/** The path a mount puts in place of its router's own: null when that did not read, undefined when it states none. */
function pathInPlace(read: PrefixRead): string | null | undefined {
  if (read.kind === "stated") {
    return read.value;
  }
  return read.kind === "unreadable" ? null : undefined;
}

/** A mount as a reader that looks further into its value needs it, for an adapter that says where routers go. */
function unreadMount(
  role: MountRole,
  { source }: Entry,
  scope: Scope,
  walk: Walk,
): { mount?: UnreadMount } {
  const at = mountedAt(role);
  if (
    walk.sources.routerFlow === undefined ||
    source.form !== "call" ||
    at === null
  ) {
    return {};
  }
  return {
    mount: {
      call: source.call,
      at,
      ...(scope.unread?.untraced === true ? { untraced: true } : {}),
      ...aroundValue(scope),
    },
  };
}

/** The path a mount states, and the base it is, which only a mount that puts its path in front of the value's can be. */
interface MountAt {
  readonly read: PrefixRead;
  readonly base: BaseRead | null;
}

/** The path a mount puts its value under, or null when it did not read or the value's own path decides it. */
function mountedPath(
  at: MountAt,
  prefix: "inFront" | "replaces",
  scope: Scope,
  walk: Walk,
): string | null {
  if (!pathKnown(scope)) {
    return null;
  }
  if (at.base !== null) {
    return basedPath(at.base.hole, belowBase(at.base, walk));
  }
  if (at.read.kind === "unreadable") {
    return null;
  }
  if (at.read.kind === "stated") {
    return scopePath({
      ...scope,
      pathPrefix: joinTablePath(walk, scope.pathPrefix, at.read.value),
    });
  }
  return prefix === "inFront" ? scopePath(scope) : null;
}

/** The scope a mounted value is walked in: where its mount puts it, or with no path claimed when a loop may mount the value instead. */
function mountedScope(
  at: MountAt,
  { prefix, table }: Required<Pick<MountRole, "prefix" | "table">>,
  entry: Entry,
  value: CallOps,
  scope: Scope,
  walk: Walk,
): Scope {
  const mounted = firstPicked(entry.args, table);
  const mount = entry.source.form === "call" ? entry.source.call : null;
  if (mount === null) {
    return underMount(at, prefix, value, scope, walk);
  }
  const through: Scope = {
    ...scope,
    mounts: [...scope.mounts, { call: mount, value }],
    through: [...scope.through, mount, value],
    construction: constructionMounted(mounted, mount, value, scope, walk),
  };
  const placed = underMount(at, prefix, value, through, walk);
  const loops = rivalsOf(mount, value, walk);
  return loops.length === 0
    ? placed
    : withUnread(
        placed,
        { reason: "rivalledMount", loops, router: value },
        walk,
      );
}

/**
 * The scope under the path a mount puts in front of its value, with the
 * reason when that path does not read. A path that replaces the value's
 * own is read where that one would be.
 */
function underMount(
  at: MountAt,
  prefix: "inFront" | "replaces",
  value: CallOps,
  scope: Scope,
  walk: Walk,
): Scope {
  const unread: ScopeUnread = { reason: "mountUnread", router: value };
  if (at.base !== null) {
    return withBase(scope, at.base, unread, walk);
  }
  if (at.read.kind === "unreadable") {
    return withUnread(scope, unread, walk);
  }
  return at.read.kind === "stated" && prefix === "inFront"
    ? scopeUnder(scope, at.read.value, walk)
    : scope;
}

/**
 * A mounted value, read by the role for the call that built it, or as
 * the root it is, named the way that call's own file names it. False
 * when no role reads it and it is no root.
 */
function walkMountedValue(
  { call: value, chain }: MountedValue,
  inPlace: string | null | undefined,
  scope: Scope,
  walk: Walk,
): boolean {
  const name = builtName(value, walk);
  if (name === null) {
    return false;
  }
  if (Object.hasOwn(walk.table.roles, name)) {
    readAs(
      walk.table.roles[name] as RouteRole,
      {
        source: { form: "call", call: value },
        name,
        args: callArgs(value, walk.keywords, {}),
        ...(inPlace === undefined ? {} : { inPlace }),
      },
      scope,
      walk,
    );
    return true;
  }
  return (
    Object.hasOwn(walk.table.roots.kinds, name) &&
    walkMountedRoot(value, chain, scope, walk)
  );
}

/** A mounted root's entries, under the mount's path and then the root's own. False when the root has none where the rule says. */
function walkMountedRoot(
  root: CallOps,
  chain: Chain | null,
  scope: Scope,
  walk: Walk,
): boolean {
  const children =
    chain === null
      ? childrenOf(
          { form: "call", call: root },
          walk.table.roots.children,
          null,
          walk,
        )
      : rootLinks([chain], walk);
  if (children === null) {
    return false;
  }
  walk.entered.add(siteOf(root));
  walkChildren(
    rootListAt(children, root),
    withDoubts(
      underRoot(scope, rootScope(root, walk), walk),
      { built: root },
      walk,
    ),
    walk,
  );
  return true;
}

/**
 * The scope under a mount, with the path a root states and its carrier
 * puts in front, and the reason either does not read. A root whose path
 * opens with a base keeps it only when the mount adds no text and the
 * walk above has no base.
 */
function underRoot(scope: Scope, own: Scope, walk: Walk): Scope {
  if (own.base !== null && atFront(scope)) {
    return { ...scope, base: own.base, pathPrefix: own.pathPrefix };
  }
  const placed =
    own.pathPrefix === "" ? scope : scopeUnder(scope, own.pathPrefix, walk);
  const why = own.unread ?? own.base?.unread;
  if (why !== undefined) {
    return withUnread(placed, why, walk);
  }
  return own.doubt === null
    ? placed
    : {
        ...placed,
        doubt: {
          ...(scope.doubt ?? own.doubt),
          after: joinTablePath(walk, scope.pathPrefix, own.doubt.after),
        },
      };
}

/**
 * The loops the table cannot list that may mount the value in place of a
 * mount written in a function: each written somewhere else, in a
 * directory that contains the value's file. A mount at the top of a file
 * runs when the file is imported, so nothing rivals it.
 */
function rivalsOf(mount: CallOps, value: CallOps, walk: Walk): CallOps[] {
  const site = mount.callerSite?.() ?? null;
  if (site === null) {
    return [];
  }
  const file = value.file?.() ?? null;
  return loopsAbout(value, walk).filter(
    (loop) => (loop.callerSite?.() ?? null) !== site && mayMount(loop, file),
  );
}

/** The mounts in a loop the table cannot list that are made on a value the table reads, as a mount the walk would follow is, without a test's loop for a value production makes. */
function loopsAbout(value: CallOps, walk: Walk): CallOps[] {
  return receiversOf(walk)
    .unlisted.filter(
      (loop) =>
        !onlyTestsSay(loop.call, value, walk) && onTableValue(loop, walk),
    )
    .map((loop) => loop.call);
}

/** Whether a loop may mount a value written in the file. A loader reads what it mounts from near itself, the directory it is in. */
function mayMount(loop: CallOps, file: string | null): boolean {
  const loopFile = loop.file?.() ?? null;
  return (
    file === null ||
    loopFile === null ||
    file.startsWith(loopFile.slice(0, loopFile.lastIndexOf("/") + 1))
  );
}

/**
 * Each decorated entry no walk read, so a route on a router nobody
 * mounts still has its handler, said with the loops the table cannot
 * list that may mount its value.
 */
function sayUnreached(walk: Walk): void {
  if (!readsReceivers(walk.table)) {
    return;
  }
  const receivers = receiversOf(walk);
  for (const found of receivers.decorated) {
    if (walk.read.has(found)) {
      continue;
    }

    // The library's own decorator is made on no value, so nothing puts a
    // path in front of the entry's.
    if (found.bare === true) {
      readReceiverEntry(found, EMPTY_SCOPE, walk);
      continue;
    }

    if (!onTableValue(found, walk)) {
      continue;
    }

    // Whichever of the roots a name is assigned runs, the entry is served
    // under the path they all put in front of it.
    const roots = sharedRootScope(found, walk);
    if (roots !== null) {
      readReceiverEntry(found, roots, walk);
      continue;
    }

    const unread = whyUnreached(found, walk);
    const served = servedBy(
      walk.table.roles[found.name] as ServesRole,
      found.decorated as ValueOps,
      callArgs(found.call, walk.keywords, {}),
      EMPTY_SCOPE,
      walk,
    );
    for (const one of served) {
      walk.outcomes.push({
        ...unreadEntry(
          unread,
          one,
          { form: "call", call: found.call },
          { on: found.value },
        ),
        method: one.method,
        ...madeBy(found),
      });
    }
  }
}

/**
 * The scope an entry on a name assigned only roots walks under: the one
 * every such root's entries walk under, when they agree on it, or null
 * when the name is assigned anything else or the roots disagree. A doubt
 * about any of them is one about the entry.
 */
function sharedRootScope(found: ReceiverEntry, walk: Walk): Scope | null {
  if (
    found.shared.length === 0 ||
    !found.shared.every((one) => isRoot(one, walk))
  ) {
    return null;
  }
  const scopes = found.shared.map((one) => rootScope(one, walk));
  const [first] = scopes;
  return first !== undefined &&
    scopes.every(
      (one) => one.unread === null && scopePath(one) === scopePath(first),
    )
    ? (scopes.find((one) => one.doubt !== null) ?? first)
    : null;
}

/**
 * Why no walk reached an entry, in the order a library would stop
 * serving it: the value's own prefix, which it is built with wherever it
 * is mounted; then each mount of the value, by the prefix of the value it
 * mounts it onto, its own prefix, and a loop that may mount the value in
 * its place; then the value it is mounted onto, which no walk reached
 * either. A value nothing mounts gives the loops that may mount it. A
 * prefix the table would keep a path below is passed over, since the
 * missing mount is what leaves the entry without one.
 */
function whyUnreached(found: ReceiverEntry, walk: Walk): UnreadWhy {
  const { value } = found;
  if (value === null) {
    return found.shared.length > 0
      ? { reason: "unreached", shared: true }
      : { reason: "unreached" };
  }
  const own = scopeUnreadOf(value, walk);
  if (own !== null) {
    return own;
  }
  const mounts = (
    receiversOf(walk).mountedBy.get(value.site?.() ?? "") ?? []
  ).filter((mount) => mount.value !== null && onTableValue(mount, walk));
  for (const mount of mounts) {
    const unread = mountUnreadOf(mount, value, walk);
    if (unread !== null) {
      return unread;
    }
  }
  const onto = mounts[0]?.value ?? null;
  if (onto !== null) {
    return { reason: "unreached", router: onto };
  }
  const loops = loopsAbout(value, walk).filter((loop) =>
    mayMount(loop, found.call.file?.() ?? null),
  );
  return loops.length === 0
    ? { reason: "unreached" }
    : { reason: "unlistedLoop", loops };
}

/** Why one mount of a value would leave it with no path, read the way the walk reads a mount it reaches, or null when it would not. */
function mountUnreadOf(
  mount: ReceiverEntry,
  value: CallOps,
  walk: Walk,
): UnreadWhy | null {
  const onto = mount.value === null ? null : scopeUnreadOf(mount.value, walk);
  if (onto !== null) {
    return onto;
  }
  const role = walk.table.roles[mount.name] as MountRole;
  const at = prefixRead(
    firstPicked(callArgs(mount.call, walk.keywords, {}), role.at),
    role.noValue ?? "unreadable",
    EMPTY_SCOPE,
  );
  if (at.kind === "unreadable" && !keepsPath("mountUnread", walk)) {
    return { reason: "mountUnread", router: value };
  }
  const loops = rivalsOf(mount.call, value, walk);
  return loops.length === 0
    ? null
    : { reason: "rivalledMount", loops, router: value };
}

/** Why a value a scopes role is written as claims no path under it from its own prefix, or null when it is no such value, its prefix reads, or the table keeps the path. */
function scopeUnreadOf(value: CallOps, walk: Walk): ScopeUnread | null {
  const name = builtName(value, walk);
  const role =
    name !== null && Object.hasOwn(walk.table.roles, name)
      ? walk.table.roles[name]
      : undefined;
  if (role?.role !== "scopes" || role.noValue === undefined) {
    return null;
  }
  const args = callArgs(value, walk.keywords, {});
  const prefix = ownPrefix(role, args, EMPTY_SCOPE);
  return prefix.kind === "unreadable" && !keepsPath(prefix.reason, walk)
    ? { reason: prefix.reason, router: value }
    : null;
}

/** Whether some entry's children are the entries made on a value, which only such a table finds. */
function readsReceivers(table: RouteTableDeclaration): boolean {
  return everyChildrenRule(table).some((rule) => rule.in === "receiver");
}

/** Whether some entry's children can be made on a function's parameter: on a value handed to a project function, or on a callback's. */
function readsParameters(table: RouteTableDeclaration): boolean {
  return everyChildrenRule(table).some(
    (rule) => rule.in === "receiver" || rule.in === "callback",
  );
}

/** Where the roots' children are, and every role's. */
function everyChildrenRule(table: RouteTableDeclaration): ChildrenIn[] {
  return [
    table.roots.children,
    ...Object.values(table.roles).flatMap(childrenRulesOf),
  ];
}

function childrenRulesOf(role: RouteRole): readonly ChildrenIn[] {
  if (role.role === "builds") {
    return Object.values(role.links).some((link) => link.scopes === true)
      ? [{ in: "receiver" }]
      : [];
  }
  if (!("children" in role) || role.children === undefined) {
    return [];
  }
  return "in" in role.children ? [role.children] : role.children;
}

/**
 * Whether an entry is made on a value the table reads, and so belongs to
 * it: one a root or a role is written as, and not one its function
 * builds and drops, whether a root or a value a root would mount. A
 * receiver that comes to no one call counts when `receiverIsFrom` says
 * the table's modules built it.
 */
function onTableValue(found: ReceiverEntry, walk: Walk): boolean {
  const { value } = found;
  const { from } = walk.table;
  if (value === null && found.shared.length > 0) {
    return found.shared.every((one) => tableValue(one, walk));
  }
  if (value === null) {
    return (
      from !== undefined && found.made.receiverIsFrom(constructedFrom(...from))
    );
  }
  return tableValue(value, walk);
}

/** Whether a call builds a value the table reads: a root or a role, kept by its function. */
function tableValue(value: CallOps, walk: Walk): boolean {
  const method = value.method() ?? "";
  if (
    walk.buildsScopeMethods.has(method) &&
    !walk.dropped.has(value.site?.() ?? "")
  ) {
    return !droppedValue(value, walk);
  }
  const name = builtName(value, walk);
  if (name === null || walk.dropped.has(value.site?.() ?? "")) {
    return false;
  }
  if (Object.hasOwn(walk.table.roots.kinds, name)) {
    return true;
  }
  return Object.hasOwn(walk.table.roles, name) && !droppedValue(value, walk);
}

function isRoot(value: CallOps, walk: Walk): boolean {
  const name = builtName(value, walk);
  return name !== null && Object.hasOwn(walk.table.roots.kinds, name);
}

/** The name the call that built a value is matched by, read the way its own file names it. */
function builtName(value: CallOps, walk: Walk): string | null {
  const names = receiversOf(walk).names.get(value.file?.() ?? "");
  return names === undefined ? null : callNameIn(value, names, walk.table);
}

const NO_SCOPE_METHODS: ReadonlySet<string> = new Set();

/** The link names of any `builds` role that open a child router, such as `Subrouter`, found once per walk. */
function buildsScopeMethodsOf(
  table: RouteTableDeclaration,
): ReadonlySet<string> {
  let found: Set<string> | null = null;
  for (const role of Object.values(table.roles)) {
    if (role.role !== "builds") {
      continue;
    }
    for (const [method, link] of Object.entries(role.links)) {
      if (method !== "" && link.scopes === true) {
        found ??= new Set();
        found.add(method);
      }
    }
  }
  return found ?? NO_SCOPE_METHODS;
}

/** Whether `call` continues an earlier `builds` chain rather than starting a new entry on a router. */
function isBuildsContinuation(
  call: CallOps,
  name: string,
  table: RouteTableDeclaration,
): boolean {
  const role = table.roles[name];
  if (role?.role !== "builds") {
    return false;
  }
  const before = callsBefore(call);
  return (
    before.length > 0 && before.every((prev) => isBuildsRouteCall(prev, role))
  );
}

function isBuildsRouteCall(call: CallOps, role: BuildsRole): boolean {
  if ((call.functionCalled?.() ?? null) !== null) {
    return false;
  }
  const method = call.method();
  if (method === null || !Object.hasOwn(role.links, method)) {
    return false;
  }
  return role.links[method]?.scopes !== true;
}

function buildsAfterOf(walk: Walk): ReadonlyMap<string, readonly CallOps[]> {
  walk.buildsAfter ??= indexBuildsAfter(walk);
  return walk.buildsAfter;
}

/** Every call in the table's files indexed by the site of each call its receiver comes to, in source order. */
function indexBuildsAfter(walk: Walk): ReadonlyMap<string, readonly CallOps[]> {
  const after = new Map<string, CallOps[]>();
  for (const { module } of walk.sources.files) {
    if (namesImported(module, walk.table) === null) {
      continue;
    }
    for (const call of module.calls("file")) {
      for (const before of callsBefore(call)) {
        const key = before.site?.();
        if (key !== undefined) {
          pushTo(after, key, call);
        }
      }
    }
  }
  for (const calls of after.values()) {
    calls.sort((a, b) => bySourceOrder(siteOf(a), siteOf(b)));
  }
  return after;
}

interface BuiltLink {
  readonly call: CallOps;
  readonly chainedInPlace: boolean;
}

/** All links of a `builds` chain starting at `start`, stopping at any link that opens a child router. */
function buildsLinksOf(
  start: CallOps,
  role: BuildsRole,
  walk: Walk,
): readonly BuiltLink[] {
  const seen = new Set<string | CallOps>([keyOf(start)]);
  const found: BuiltLink[] = [{ call: start, chainedInPlace: true }];
  const visit = (at: CallOps, inPlace: boolean): void => {
    const method = at.method() ?? "";
    if (at !== start && Object.hasOwn(role.links, method)) {
      if (role.links[method]?.scopes === true) {
        return;
      }
    }
    const site = at.site?.();
    const kept =
      site === undefined ? [] : (buildsAfterOf(walk).get(site) ?? []);
    const chained = at.chainedOn?.() ?? null;
    const inModule =
      chained === null
        ? null
        : (kept.find((one) => keyOf(one) === keyOf(chained)) ?? chained);
    const nextCalls =
      inModule === null
        ? kept.map((call) => ({ call, inPlace: false }))
        : [
            { call: inModule, inPlace },
            ...kept
              .filter((one) => keyOf(one) !== keyOf(inModule))
              .map((call) => ({ call, inPlace: false })),
          ];
    for (const next of nextCalls) {
      if (seen.has(keyOf(next.call))) {
        continue;
      }
      seen.add(keyOf(next.call));
      found.push({ call: next.call, chainedInPlace: next.inPlace });
      visit(next.call, next.inPlace);
    }
  };
  visit(start, true);
  return found;
}

/** The path or prefix arguments written anywhere along a `builds` chain, for loop-variable expansion. */
function buildsPathArguments(
  start: CallOps,
  role: BuildsRole,
  walk: Walk,
): readonly { call: CallOps; at: number }[] {
  return buildsLinksOf(start, role, walk).flatMap(({ call }) => {
    const method = call.method() ?? "";
    const rule = Object.hasOwn(role.links, method)
      ? role.links[method]
      : undefined;
    const pick = rule?.path ?? rule?.prefix;
    return pick !== undefined && "at" in pick && call.valueAt(pick.at) !== null
      ? [{ call, at: pick.at }]
      : [];
  });
}

/** Whether a non-chained statement link on a variable may not run alongside `start`. */
function linkRunsConditionally(
  start: CallOps,
  { call, chainedInPlace }: BuiltLink,
  walk: Walk,
): boolean {
  if (chainedInPlace || call === start) {
    return false;
  }
  if (call.receiver() === null && (call.receiverCalls?.().length ?? 0) !== 1) {
    return true;
  }
  const flow = walk.sources.routerFlow;
  if (flow === undefined) {
    return false;
  }
  const [s0, s1] = [siteOf(start), siteOf(call)];
  if (
    call.file?.() !== start.file?.() ||
    (call.enclosingBody?.()?.site?.() ?? null) !==
      (start.enclosingBody?.()?.site?.() ?? null) ||
    flow.isDeferred(s1) ||
    flow.loopAround(s1) !== flow.loopAround(s0)
  ) {
    return true;
  }
  if (flow.covers(s0, s1) !== "always" || flow.covers(s1, s0) !== "always") {
    return true;
  }
  return (
    flow.runsByReturn(s0) === "always" && flow.runsByReturn(s1) !== "always"
  );
}

interface BuiltOwnPath {
  readonly kind: "path" | "prefix";
  readonly value: ValueOps | undefined;
}

interface BuiltChain {
  readonly ownPaths: BuiltOwnPath[];
  handler: ValueOps | "spread" | undefined;
  methods: string[] | "unread" | undefined;
  readonly narrows: string[];
  subrouter: CallOps | null;
  serves: boolean;
  unknownLink: { readonly name: string; readonly call: CallOps } | null;
  conditional: boolean;
}

function collectBuiltChain(
  start: CallOps,
  role: BuildsRole,
  scope: Scope,
  walk: Walk,
): BuiltChain {
  const state: BuiltChain = {
    ownPaths: [],
    handler: undefined,
    methods: undefined,
    narrows: [],
    subrouter: null,
    serves: true,
    unknownLink: null,
    conditional: false,
  };
  for (const item of buildsLinksOf(start, role, walk)) {
    if (linkRunsConditionally(start, item, walk)) {
      state.conditional = true;
    }
    applyBuiltLink(item.call, role, scope, walk, state);
  }
  return state;
}

function applyBuiltLink(
  call: CallOps,
  role: BuildsRole,
  scope: Scope,
  walk: Walk,
  state: BuiltChain,
): void {
  const name = call.method() ?? call.calleeText();
  if (!Object.hasOwn(role.links, name)) {
    state.unknownLink ??= { name, call };
    return;
  }
  const rule = role.links[name] as BuildsLink;
  const args = callArgs(call, walk.keywords, scope.defaults);
  if (rule.serves === false) {
    state.serves = false;
  }
  if (rule.narrows === true && !state.narrows.includes(name)) {
    state.narrows.push(name);
  }
  if (rule.path !== undefined) {
    state.ownPaths.push({ kind: "path", value: picked(args, rule.path) });
  }
  if (rule.prefix !== undefined) {
    state.ownPaths.push({ kind: "prefix", value: picked(args, rule.prefix) });
  }
  if (rule.handler !== undefined) {
    state.handler = pickBuiltHandler(call, args, rule.handler);
  }
  if (rule.methods !== undefined) {
    state.methods = pickBuiltMethods(
      call,
      args,
      rule.methods,
      scope,
      state.methods,
    );
  }
  if (rule.scopes === true) {
    state.subrouter = call;
  }
}

function pickBuiltHandler(
  call: CallOps,
  args: EntryArgs,
  pick: EntryPick,
): ValueOps | "spread" | undefined {
  const splat = call.splats?.().positionalFrom;
  if (
    typeof splat === "number" &&
    ("last" in pick || ("at" in pick && splat <= pick.at))
  ) {
    return "spread";
  }
  return picked(args, pick);
}

function pickBuiltMethods(
  call: CallOps,
  args: EntryArgs,
  spec: NonNullable<BuildsLink["methods"]>,
  scope: Scope,
  prior: string[] | "unread" | undefined,
): string[] | "unread" {
  if (prior === "unread") {
    return "unread";
  }
  if (prior !== undefined && prior.length === 0) {
    return [];
  }
  if (Array.isArray(spec)) {
    const own = distinctStrings(spec.map((m) => m.toUpperCase()));
    return [...(mergeScopeMethods(prior, own) as readonly string[])];
  }
  const { from } = spec as { readonly from: number };
  const splat = call.splats?.().positionalFrom;
  if (typeof splat === "number") {
    return "unread";
  }
  const slice = args.positional.slice(from);
  if (slice.length === 0) {
    return [];
  }
  const words: string[] = [];
  for (const item of slice) {
    const word = wordOf(item, scope);
    if (word === null || word === "") {
      return "unread";
    }
    words.push(word.toUpperCase());
  }
  const own = distinctStrings(words);
  return [...(mergeScopeMethods(prior, own) as readonly string[])];
}

function distinctStrings(items: readonly string[]): string[] {
  return [...new Set(items)];
}

function mergeScopeMethods(
  outer: readonly string[] | "unread" | undefined,
  own: readonly string[] | "unread" | undefined,
): readonly string[] | "unread" | undefined {
  if (outer === "unread" || own === "unread") {
    return "unread";
  }
  if (outer !== undefined && own !== undefined) {
    return outer.filter((method) => own.includes(method));
  }
  return own ?? outer;
}

function wildcardSubtree(prefix: string): string {
  const trimmed = prefix.replace(/\/+$/, "");
  const rooted = /^($|[/{])/.test(trimmed) ? trimmed : `/${trimmed}`;
  return `${rooted}/*`;
}

function appendBuiltPath(prev: string, next: string): string {
  const base = prev.replace(/\/+$/, "");
  if (next === "") {
    return base;
  }
  return next.startsWith("/") ? `${base}${next}` : `${base}/${next}`;
}

type BuiltPathRead =
  | { readonly kind: "unstated" }
  | { readonly kind: "unread" }
  | { readonly kind: "empty" }
  | {
      readonly kind: "stated";
      readonly match: "path" | "prefix";
      readonly segment: string;
      readonly base?: string;
    };

function foldBuiltPaths(
  ownPaths: readonly BuiltOwnPath[],
  scope: Scope,
  walk: Walk,
): BuiltPathRead {
  const [first, ...rest] = ownPaths;
  if (first === undefined) {
    return { kind: "unstated" };
  }
  if (first.value === undefined) {
    return { kind: "unread" };
  }
  const firstWord = wordOf(first.value, scope);
  const firstBase = baseRead(first.value, firstWord, scope, walk);
  if (firstBase === null && firstWord === null) {
    return { kind: "unread" };
  }
  const base = firstBase?.hole;
  let segment = firstBase !== null ? firstBase.rest : (firstWord as string);
  let match = first.kind;
  for (const next of rest) {
    const word = next.value === undefined ? null : wordOf(next.value, scope);
    if (word === null) {
      return { kind: "unread" };
    }
    const combined = appendBuiltPath(segment, word);
    if (match === "path" && combined !== segment) {
      return { kind: "empty" };
    }
    segment = combined;
    if (match === "prefix") {
      match = next.kind;
    }
  }
  return {
    kind: "stated",
    match,
    segment,
    ...(base === undefined ? {} : { base }),
  };
}

type BuiltOwnOutcome =
  | Exclude<OwnPath, { kind: "none" }>
  | { readonly kind: "empty" };

function ownPathOfBuilt(
  ownPaths: readonly BuiltOwnPath[],
  scope: Scope,
  walk: Walk,
): BuiltOwnOutcome {
  const read = foldBuiltPaths(ownPaths, scope, walk);
  if (read.kind === "empty") {
    return { kind: "empty" };
  }
  if (read.kind === "unstated") {
    return { kind: "segment", segment: "/*" };
  }
  if (read.kind === "unread") {
    return { kind: "unread" };
  }
  const segment =
    read.match === "prefix" ? wildcardSubtree(read.segment) : read.segment;
  return read.base === undefined
    ? { kind: "segment", segment }
    : { kind: "segment", segment, base: read.base };
}

function readBuilds(
  role: BuildsRole,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  if (entry.source.form !== "call") {
    return;
  }
  const built = collectBuiltChain(entry.source.call, role, scope, walk);
  if (!built.serves) {
    return;
  }
  if (built.unknownLink !== null) {
    recordUnknownBuiltLink(built, entry, scope, walk);
    return;
  }
  if (built.subrouter !== null) {
    walkBuiltSubrouter(built.subrouter, built, scope, walk);
    return;
  }
  if (built.handler === undefined) {
    return;
  }
  serveBuiltRoute(role, built, entry, scope, walk);
}

function recordUnknownBuiltLink(
  built: BuiltChain,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const unknown = built.unknownLink as NonNullable<BuiltChain["unknownLink"]>;
  if (built.subrouter !== null) {
    const children = childrenOf(
      { form: "call", call: built.subrouter },
      { in: "receiver" },
      null,
      walk,
    );
    if (children !== null) {
      walkChildren(
        children,
        withUnread(
          scope,
          {
            reason: "routeLinkUnread",
            unreadLink: unknown.name,
            router: built.subrouter,
          },
          walk,
        ),
        walk,
      );
    }
    return;
  }
  if (built.handler !== undefined && built.handler !== "spread") {
    walk.outcomes.push({
      ...unreadEntry(
        { reason: "routeLinkUnread", unreadLink: unknown.name },
        { handler: valueAtCall(built.handler, scope) },
        entry.source,
      ),
      ...aroundValue(scope),
    });
    return;
  }
  walk.gaps.push({
    kind: "unread",
    file: walk.file,
    name: unknown.name,
    ...(scope.unread === null ? { at: scopePath(scope) } : {}),
    ...(scope.through.length === 0 ? {} : { through: scope.through }),
  });
  walk.outcomes.push({
    kind: "unread",
    reason: "chainLinkUnread",
    link: unknown.call,
  });
}

function walkBuiltSubrouter(
  subrouter: CallOps,
  built: BuiltChain,
  scope: Scope,
  walk: Walk,
): void {
  const children = childrenOf(
    { form: "call", call: subrouter },
    { in: "receiver" },
    null,
    walk,
  );
  if (children === null) {
    return;
  }
  const within = withDoubts(
    insideScope(subrouter, scope, walk),
    { built: subrouter },
    walk,
  );
  const scopeMethods = mergeScopeMethods(within.scopeMethods, built.methods);
  const narrowed: Scope = {
    ...within,
    narrowedBy: distinctStrings([...within.narrowedBy, ...built.narrows]),
    ...(scopeMethods === undefined ? {} : { scopeMethods }),
  };
  if (built.conditional) {
    walkChildren(
      children,
      withUnread(
        narrowed,
        { reason: "conditionalRoute", router: subrouter },
        walk,
      ),
      walk,
    );
    return;
  }
  const read = foldBuiltPaths(built.ownPaths, narrowed, walk);
  if (read.kind === "empty") {
    return;
  }
  if (read.kind === "unstated") {
    walkChildren(children, narrowed, walk);
    return;
  }
  const subScope = builtPrefixedScope(read, subrouter, narrowed, walk);
  walkChildren(children, subScope, walk);
}

function builtPrefixedScope(
  read: Exclude<BuiltPathRead, { kind: "unstated" | "empty" }>,
  router: CallOps,
  scope: Scope,
  walk: Walk,
): Scope {
  if (read.kind === "unread") {
    return withUnread(scope, { reason: "prefixUnread", router }, walk);
  }
  if (read.base !== undefined) {
    return withBase(
      scope,
      { hole: read.base, rest: read.segment },
      { reason: "prefixUnread", router },
      walk,
    );
  }
  return {
    ...scope,
    pathPrefix: joinTablePath(walk, scope.pathPrefix, read.segment),
  };
}

function serveBuiltRoute(
  role: BuildsRole,
  built: BuiltChain,
  entry: Entry,
  scope: Scope,
  walk: Walk,
): void {
  const own = ownPathOfBuilt(built.ownPaths, scope, walk);
  if (own.kind === "empty") {
    return;
  }
  const methods =
    mergeScopeMethods(scope.scopeMethods, built.methods) ??
    role.unstatedMethods;
  if (methods !== "unread" && methods.length === 0) {
    return;
  }
  if (built.handler === "spread") {
    serveBuiltSpread(methods, built.conditional, entry, scope, walk, own);
    return;
  }
  const handler = valueAtCall(built.handler as ValueOps, scope);
  const around = aroundValue(scope);
  if (built.conditional) {
    walk.outcomes.push({
      ...unreadEntry({ reason: "conditionalRoute" }, { handler }, entry.source),
      ...around,
    });
    return;
  }
  if (methods === "unread") {
    walk.outcomes.push({
      ...unreadEntry({ reason: "methodUnread" }, { handler }, entry.source),
      ...around,
    });
    return;
  }
  const place = placeOf(scope, own, walk);
  if ("unread" in place) {
    const untraced = belowUntraced(scope, own, walk);
    walk.outcomes.push({
      ...unreadEntry(place.unread, { handler }, entry.source),
      ...(untraced === null ? {} : { untraced, method: methods[0] }),
      ...around,
    });
    return;
  }
  if (place.path === "") {
    return;
  }
  const narrowedBy = distinctStrings([...scope.narrowedBy, ...built.narrows]);
  for (const method of methods) {
    walk.outcomes.push({
      kind: "route",
      method,
      path: place.path,
      handler,
      entry: entry.source,
      ...(narrowedBy.length === 0 ? {} : { narrowedBy }),
      ...around,
    });
  }
}

function serveBuiltSpread(
  methods: readonly string[] | "unread",
  conditional: boolean,
  entry: Entry,
  scope: Scope,
  walk: Walk,
  own: Exclude<OwnPath, { kind: "none" }>,
): void {
  const place = placeOf(scope, own, walk);
  if (
    !conditional &&
    methods !== "unread" &&
    !("unread" in place) &&
    place.path === ""
  ) {
    return;
  }
  const at = conditional
    ? { path: null, noPath: "conditionalRoute" as const }
    : methods === "unread"
      ? { path: null, noPath: "methodUnread" as const }
      : "unread" in place
        ? { path: null, noPath: place.unread.reason }
        : { path: place.path };
  for (const method of methods === "unread" ? ["*"] : methods) {
    walk.outcomes.push({
      kind: "unread",
      reason: "handlerSpread",
      method,
      ...at,
      entry: entry.source,
      ...aroundValue(scope),
    });
  }
}
