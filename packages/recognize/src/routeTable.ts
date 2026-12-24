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
import { bySourceOrder, joinMountedPath } from "@suss/resolution";

import { constructedFrom } from "./ops.js";

import type {
  BaseRole,
  CallOps,
  CarrierRule,
  ChildrenIn,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
  Imported,
  IncludeRole,
  ModuleOps,
  MountHop,
  MountRole,
  NoValue,
  PairArg,
  PathDoubt,
  ReceiverUnread,
  ReplayRole,
  RootPath,
  RouteGap,
  RouteOutcome,
  RouteRole,
  RouteSet,
  RouteSources,
  RouteTableDeclaration,
  ScopesRole,
  ServesRole,
  TableOwner,
  TableRoute,
  UrlTarget,
  ValueOps,
} from "@suss/extractor";

export type {
  BaseRole,
  CarrierRule,
  ChildrenIn,
  DefaultsRole,
  EntryPick,
  EntrySource,
  ExpandsRole,
  ExpansionRow,
  FragmentRole,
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

interface ReceiverItem {
  readonly form: "receiver";
  readonly entry: ReceiverEntry;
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
}

interface HelperItem {
  readonly form: "helper";
  readonly helper: HelperCall;
}

/** An entry made on a value or on a parameter: a call a role reads, or a call that hands it to a project function. */
type Made = ReceiverItem | HelperItem;

/** A link of a chain, read by the role its name has. */
interface LinkItem {
  readonly form: "link";
  readonly call: CallOps;
  /** Set for the first call of a chain written in an argument, which is made on nothing and is named the way a root is. */
  readonly first: boolean;
  /** The links its chain says hand the value on and serve nothing. */
  readonly passes: readonly string[];
}

type Walked = EntrySource | UnreadItem | Made | LinkItem;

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

/** The entries made on each value in the files read, found the first time a table asks for them. */
interface Receivers {
  /** By the site of the call that built the value, in the order the files are read and then the source order. */
  readonly byValue: ReadonlyMap<string, readonly Made[]>;
  /**
   * The entries made on a function's parameter, where the receiver comes
   * to no one call, by `parameterKey`, in the same order. A callback's are
   * read where it is handed, and a project function's at each call to it.
   */
  readonly byParameter: ReadonlyMap<string, readonly Made[]>;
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
}

/**
 * Why no path under a scope is claimed: something above it, or for a
 * root only mounts reach, that no walk reached it. Never the entry itself.
 */
interface ScopeUnread extends UnreadWhy {
  readonly reason: Exclude<UnreadWhy["reason"], "pathUnread" | "unlistedLoop">;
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
  /** The call to a project function the walk is inside, whose arguments its parameters read as. */
  readonly frame: Frame | null;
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
  readonly gaps: RouteGap[];
  readonly outcomes: RouteOutcome[];
  readonly fragments: Map<string, Children>;
  /** Names an include has read, so a file that includes itself stops. */
  readonly included: Set<string>;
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
  /** The sites of the roots a program serves as the app, once a root a mount reaches asks. */
  served: ReadonlySet<string> | null;
  /** The sites of the roots a walk went into, as the app or through a mount. */
  readonly entered: Set<string>;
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
  shallow: false,
  shallowPath: "",
  unread: null,
  doubt: null,
  mounts: [],
  wrappers: [],
  frame: null,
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
  inTestCode?: RouteSources["inTestCode"],
): RouteSet {
  return composeRoutes(table, {
    files,
    ownerOf: () => ({ table: "app" }),
    include: () => null,
    naming: { singular: (word) => word, plural: (word) => word },
    ...(inTestCode === undefined ? {} : { inTestCode }),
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
    gaps: [],
    outcomes: [],
    fragments: new Map(),
    included: new Set(),
    mounted: new Map(),
    mounting: new Set(),
    opened: [],
    file: "",
    names: new Map(),
    receivers: null,
    read: new Set(),
    cycled: new Set(),
    dropped: new Set(),
    kept: new Map(),
    rootScopes: new Map(),
    chains: null,
    served: null,
    entered: new Set(),
  };
  const appRoots: Root[] = [];
  for (const { module, displayPath } of sources.files) {
    const names = namesImported(module, table);
    if (names === null) {
      continue;
    }
    walk.names = names;
    for (const { owner, root } of rootsIn(module, displayPath, walk)) {
      collectRoot(walk, appRoots, sources.ownerOf(owner), root);
    }
    if (table.roots.elements === true) {
      appRoots.push(elementRoot(module, displayPath, names));
    }
  }
  const mounted = rootsMounted(walk);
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
    inFile(walk, root.displayPath, () => {
      walkChildren(
        root.children,
        root.call === null ? EMPTY_SCOPE : rootScope(root.call, walk),
        walk,
      );
    });
  }
  walkUnreachedRoots(appRoots, mounted, walk);
  sayUnreached(walk);
  return {
    routesFor: (controllerKey, action) =>
      walk.routes.get(controllerKey)?.get(action) ?? [],
    routed: [...walk.routes].flatMap(([controllerKey, byAction]) =>
      [...byAction].flatMap(([action, routes]) =>
        routes.map((route) => ({ controllerKey, action, route })),
      ),
    ),
    gaps: walk.gaps,
    outcomes: walk.outcomes,
    roots: new Map(
      [...walk.rootScopes].map(([site, scope]) => [site, rootPathOf(scope)]),
    ),
  };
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
  const names = new Map(module.importedNames(table.from));
  for (const alias of module.importedWhole?.(table.from) ?? []) {
    for (const name of namesUnderModule(table)) {
      names.set(`${alias}.${name}`, name);
    }
  }
  const read = new Set([
    ...Object.keys(table.roles),
    ...Object.keys(table.roots.kinds),
  ]);
  return [...names.values()].some((name) => read.has(name)) ? names : null;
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
  return servedRoots(walk).has(siteOf(root.call));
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

function servedRoots(walk: Walk): ReadonlySet<string> {
  walk.served ??= indexServed(walk);
  return walk.served;
}

/**
 * The sites of the roots the program serves as the app, as `servedBy`
 * says: each a method that serves is called on, or that a function that
 * serves is handed.
 */
function indexServed(walk: Walk): ReadonlySet<string> {
  const rule = walk.table.roots.servedBy;
  const served = new Set<string>();
  if (rule === undefined) {
    return served;
  }
  const methods = new Set(rule.methods ?? []);
  for (const { module } of walk.sources.files) {
    for (const call of callsTo(module, methods)) {
      for (const before of callsBefore(call)) {
        const router = routerOf(before, walk);
        if (!onlyTestsSay(call, router, walk)) {
          served.add(siteOf(router));
        }
      }
    }
    for (const { call: origin, at } of rule.handedTo ?? []) {
      for (const call of callsFrom(module, origin)) {
        const handed = call.valueAt(at);
        const router = handed === null ? null : routerBuilt(handed, walk);
        if (router !== null && !onlyTestsSay(call, router, walk)) {
          served.add(siteOf(router));
        }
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
  return module.calls("file").filter((call) => call.isFrom(origin));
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
 * there is nothing more to look inside.
 */
function rootsIn(
  module: ModuleOps,
  displayPath: string,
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
  const scope = scopeOfRoot(root, walk);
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
    const value = source.form === "call" ? source.call.site?.() : undefined;
    if (value === undefined) {
      return null;
    }
    return {
      entries: receiversOf(walk).byValue.get(value) ?? [],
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
  return {
    entries: entries.sort((a, b) =>
      bySourceOrder(siteOf(callOfItem(a)), siteOf(callOfItem(b))),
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
    return {
      entries: linksOf(chainAfter(call, walk), rule, false),
      list: siteOf(call),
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
    callsBefore(call)
      .filter((before) => !here.has(keyOf(before)))
      .map((before) => chainStart(before, here)),
  );
  const [only] = starts;
  return only !== undefined && starts.length === 1 ? only : call;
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
    for (const before of callsBefore(call)) {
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
    functions: new Map(),
    madeIn: new Map(),
  };
  const decorated: ReceiverEntry[] = [];
  const unlisted: ReceiverEntry[] = [];
  const mountedBy = new Map<string, ReceiverEntry[]>();
  const mounts: Receivers["mounts"][number][] = [];
  const names = new Map<string, ReadonlyMap<string, string>>();
  const handed = new Map<string, CallOps[]>();
  const registered = new Map<string, CallOps[]>();
  const modules = new Map<string, ModuleOps>();
  for (const { module } of walk.sources.files) {
    modules.set(module.path(), module);
    const imported = namesImported(module, walk.table);
    if (imported !== null) {
      names.set(module.path(), imported);
    }
    const decoratedInFile = decoratedEntries(
      module,
      decoratedRoles,
      imported,
      walk,
    );
    const called = callsTo(module, new Set([...calledRoles, ...carrier]));
    const inFile = [
      ...decoratedInFile,
      ...calledEntries(called, calledRoles),
    ].sort((a, b) =>
      bySourceOrder(a.call.site?.() ?? "", b.call.site?.() ?? ""),
    );
    indexCarrierCalls(called, walk, { handed, registered });
    for (const entry of inFile) {
      const parameter = onParameter ? parameterOf(entry) : null;
      const value = entry.value?.site?.();
      if (parameter !== null) {
        madeOnParameter(onParameters, parameter, {
          form: "receiver",
          entry,
        });
      }
      if (parameter === null && value !== undefined) {
        pushTo(byValue, value, { form: "receiver", entry });
      }
      if (entry.decorated !== null) {
        decorated.push(entry);
      }
      const mounted = valueMounted(entry, walk);
      if (mounted?.kind === "unlisted") {
        unlisted.push(entry);
      }
      if (mounted?.kind === "values") {
        const values = mounted.calls.filter(
          (one) => !onlyTestsSay(entry.call, one, walk),
        );
        mounts.push({ entry, values });
        for (const one of values) {
          pushTo(mountedBy, siteOf(one), entry);
        }
      }
    }
  }
  indexHelperCalls(walk, calledRoles, byValue, onParameters);
  return {
    byValue,
    byParameter: onParameters.byParameter,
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

/** The entries made on functions' parameters, and the functions themselves, as the index of receivers builds them. */
interface OnParameters {
  /** By `parameterKey`. */
  readonly byParameter: Map<string, Made[]>;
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

/** The parameter an entry's receiver is, when the receiver comes to no one call. An entry made through a project wrapper is read where the decorator is. */
function parameterOf(entry: ReceiverEntry): OnParameter | null {
  if (entry.value !== null || entry.made !== entry.call) {
    return null;
  }
  return parameterWritten(entry.call.receiverValue?.() ?? null, entry.call);
}

/** The parameter of the function a call is written in that a value the call writes is. */
function parameterWritten(
  value: ValueOps | null,
  call: CallOps,
): OnParameter | null {
  const fn = call.enclosingBody?.() ?? null;
  const at =
    value === null || fn === null ? null : (value.parameterAt?.(fn) ?? null);
  const key = at === null || fn === null ? null : parameterKey(fn, at);
  return key === null || fn === null ? null : { key, fn };
}

function madeOnParameter(
  into: OnParameters,
  parameter: OnParameter,
  item: Made,
): void {
  pushTo(into.byParameter, parameter.key, item);
  const site = parameter.fn.site?.() ?? "";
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
  roles: ReadonlySet<string>,
  byValue: Map<string, Made[]>,
  found: OnParameters,
): void {
  if (![...found.functions.values()].some(calledByName)) {
    return;
  }
  // A call into no project function can never hand one a router, so
  // each call's callee is asked about once.
  const pending = new Map(
    walk.sources.files.flatMap(({ module }) =>
      module
        .calls("file")
        .filter(
          (call) => call.argumentCount() > 0 && !roles.has(call.method() ?? ""),
        )
        .map((call) => [call, call.callsInCallee?.() ?? []] as const)
        .filter(([, inner]) => inner.length > 0),
    ),
  );
  const touched = new Set<Made[]>();
  let added = true;
  while (added) {
    added = false;
    for (const [call, inner] of pending) {
      const callee = calleeWithEntries(inner, found);
      const positions =
        callee === null ? [] : positionsHanded(call, callee, found);
      if (callee === null || positions.length === 0) {
        continue;
      }

      pending.delete(call);
      added = true;
      for (const { at, key } of positions) {
        const list = placeHelper(
          { call, callee, at, key },
          walk,
          byValue,
          found,
        );
        if (list !== null) {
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

/** Whether a function is called by a name rather than handed in place, as a callback is. */
function calledByName(fn: ValueOps): boolean {
  return (fn.passedTo?.() ?? null) === null;
}

/**
 * The function a call reaches, when entries are made on one of its
 * parameters: the outermost of the functions those entries are written
 * in among the calls the callee writes. A callback is left out, since it
 * is read where it is handed.
 */
function calleeWithEntries(
  inCallee: readonly CallOps[],
  found: OnParameters,
): ValueOps | null {
  const sites = new Set(
    inCallee.flatMap((inner) => found.madeIn.get(keyOf(inner)) ?? []),
  );
  const fns = [...sites]
    .flatMap((site) => found.functions.get(site) ?? [])
    .filter(calledByName);
  return fns.find((fn) => fns.every((other) => encloses(fn, other))) ?? null;
}

/** Whether a function is the other one or is written around it. */
function encloses(fn: ValueOps, other: ValueOps): boolean {
  const site = fn.site?.();
  for (
    let at: ValueOps | null = other;
    at !== null;
    at = at.enclosingBody?.() ?? null
  ) {
    if (at.site?.() === site) {
      return true;
    }
  }
  return false;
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
 * comes to. Gives the list it went into, or null when it hands neither.
 */
function placeHelper(
  helper: HelperCall,
  walk: Walk,
  byValue: Map<string, Made[]>,
  found: OnParameters,
): Made[] | null {
  const item: HelperItem = { form: "helper", helper };
  const handed = helper.call.valueAt(helper.at);
  const parameter =
    handed === null ? null : parameterWritten(handed, helper.call);
  if (parameter !== null) {
    madeOnParameter(found, parameter, item);
    return found.byParameter.get(parameter.key) ?? null;
  }
  const value = handed === null ? null : routerBuilt(handed, walk);
  const site = value?.site?.();
  if (site === undefined) {
    return null;
  }
  pushTo(byValue, site, item);
  return byValue.get(site) ?? null;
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
 * in a table whose entries are made on values.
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
          foundBy(role) === found || (scopes && role.role === "scopes"),
      )
      .map(([name]) => name),
  );
}

function foundBy(role: RouteRole): "decorator" | "call" | null {
  if (role.role === "serves") {
    return "decorated" in role.handler ? "decorator" : "call";
  }
  return role.role === "mount" ? "call" : null;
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

/** The entries among the calls, each a call to one of the roles' methods. */
function calledEntries(
  calls: readonly CallOps[],
  roles: ReadonlySet<string>,
): ReceiverEntry[] {
  return calls.flatMap((call) => {
    const name = call.method();
    return name !== null && roles.has(name)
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
};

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
  }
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
 * while open, since a list met inside itself gives none.
 */
function walkChildren(children: Children, scope: Scope, walk: Walk): void {
  if (children.list !== null && walk.opened.includes(children.list)) {
    walkCycle(children.list, children, scope, walk);
    return;
  }
  if (children.list !== null) {
    walk.opened.push(children.list);
  }
  walkEntries(children.entries, scope, walk);
  if (children.list !== null) {
    walk.opened.pop();
  }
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
function walkEntries(items: readonly Walked[], scope: Scope, walk: Walk): void {
  for (const item of items) {
    if (item.form === "unread") {
      walk.outcomes.push(unreadOutcome(item));
      continue;
    }

    if (item.form === "receiver") {
      readReceiverEntry(item.entry, scope, walk);
      continue;
    }

    if (item.form === "helper") {
      readHelperCall(item.helper, scope, walk);
      continue;
    }

    if (item.form === "link") {
      readLink(item, scope, walk);
      continue;
    }

    if (item.form === "call" && hasReceiver(item.call)) {
      replayLiteralLoop(item.call, scope, walk);
      continue;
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
      continue;
    }
    const unmatched = UNMATCHED[item.form] as (
      source: EntrySource,
      scope: Scope,
      walk: Walk,
    ) => void;
    unmatched(item, scope, walk);
  }
}

/** An entry made on a value, read by the role for its method, with the arguments the entry writes. */
function readReceiverEntry(
  found: ReceiverEntry,
  scope: Scope,
  walk: Walk,
): void {
  const role = walk.table.roles[found.name] as RouteRole;
  walk.read.add(found);
  readAs(
    role,
    {
      source: { form: "call", call: found.call },
      name: found.name,
      args: callArgs(found.call, walk.keywords, scope.defaults),
      decorated: found.decorated,
      on: found.value,
      ...madeBy(found),
    },
    scope,
    walk,
  );
}

/**
 * The entries a project function makes on the parameter a call hands the
 * router at, walked in the scope the call is written in. Inside, a value
 * that is one of the function's parameters reads as what the call hands
 * there, and the loop variables around the call do not reach.
 */
function readHelperCall(helper: HelperCall, scope: Scope, walk: Walk): void {
  const { key } = helper;
  const entries = receiversOf(walk).byParameter.get(key) ?? [];
  walkChildren(
    reachedFrom(helper.call, { entries, list: key }, walk),
    {
      ...scope,
      bindings: new Map(),
      frame: { callee: helper.callee, call: helper.call, outer: scope },
    },
    walk,
  );
}

/**
 * A link of a chain, read by the role its method has. A link its chain
 * passes, or one that serves the app, hands the value on. Any other is
 * unread, and is a gap at the path of the router it is made on, since it
 * may serve anything under it, as axum's `fallback` does.
 */
function readLink(item: LinkItem, scope: Scope, walk: Walk): void {
  const name = item.first ? builtName(item.call, walk) : item.call.method();
  const role =
    name !== null && Object.hasOwn(walk.table.roles, name)
      ? walk.table.roles[name]
      : undefined;
  if (role !== undefined && name !== null) {
    readAs(
      role,
      {
        source: { form: "call", call: item.call },
        name,
        args: callArgs(item.call, walk.keywords, scope.defaults),
      },
      scope,
      walk,
    );
    return;
  }
  if (name !== null && handsOn(name, item, walk)) {
    return;
  }
  walk.gaps.push({
    kind: "unread",
    file: walk.file,
    name: name ?? item.call.calleeText(),
    ...(pathKnown(scope) ? { at: scopePath(scope) } : {}),
  });
  const unread: LinkUnread = {
    kind: "unread",
    reason: "chainLinkUnread",
    link: item.call,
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
    walk.gaps.push({ kind: "unread", file: walk.file, name });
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

/**
 * `%w[users u].each do |root_path| ... end` declares its children once
 * per element, so they are walked once per element with the variable
 * bound. A loop over anything but a list written out in place is
 * skipped, because its elements are unknown here.
 */
function replayLiteralLoop(call: CallOps, scope: Scope, walk: Walk): void {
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
    return;
  }
  loop.over.items().forEach((item, position) => {
    const word = wordOf(item, scope);
    if (word === null) {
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
  expands: readExpands,
  scopes: readScopes,
  base: readBase,
  defaults: readDefaults,
  fragment: readFragment,
  replay: readReplay,
  include: readInclude,
  mount: readMount,
};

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
  return (definition.asClass?.()?.members("instance") ?? [])
    .filter((member) => members.includes(member.name))
    .map((member) => ({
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
  const { handler, wrappers } = handlerPicked(role, handlerPicks, entry.args);
  const own = ownPathOf(role, entry.args, scope, walk);
  if (handler !== undefined && own.kind !== "none") {
    serveValue(
      role,
      entry,
      withWrappers(scope, wrappers),
      walk,
      valueAtCall(handler, scope),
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
  args: EntryArgs,
): { handler?: ValueOps; wrappers: readonly ValueOps[] } {
  for (const pick of picks) {
    const handler = picked(args, pick);
    if (!("last" in pick) && handler !== undefined) {
      return { handler, wrappers: [] };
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
  const wrappers = wrappersOf(scope);
  if ("unread" in place) {
    walk.outcomes.push({
      ...unreadEntry(place.unread, { handler }, entry.source),
      ...wrappers,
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
      ...wrappers,
    });
  }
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

/** The wrappers an outcome under the scope states, left out when none run around it. */
function wrappersOf(scope: Scope): { wrappers?: readonly ValueOps[] } {
  return scope.wrappers.length === 0 ? {} : { wrappers: scope.wrappers };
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
      });
    }
  }

  const inside: Scope = {
    ...scope,
    namespace,
    shallow,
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
  const children = childrenOf(entry.source, role.children, entry.args, walk);
  if (children === null) {
    return;
  }
  const wrapped = withWrappers(
    scope,
    role.wrappers === undefined
      ? []
      : entry.args.positional.slice(role.wrappers.from),
  );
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
  const url = valueAtCall(value, scope).url?.() ?? null;
  if (url === null || url.host !== undefined) {
    return null;
  }
  return namedBase(url) ?? templateBase(url.path);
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
    readValueMount(role, role.prefix, entry, scope, walk);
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

/** What a mount's table comes to: the calls that built the values it mounts, or a loop the table cannot list. */
type Mounted =
  | { readonly kind: "values"; readonly calls: readonly CallOps[] }
  | { readonly kind: "unlisted" };

const UNLISTED: Mounted = { kind: "unlisted" };

/**
 * The values a mount's table comes to: the call that built it, or for
 * the variable of a `for` loop, the call behind each item of the list
 * the loop goes over, written out in place or returned by a call the
 * rules settle. A loop over anything else, or over an item that comes to
 * no call, is one the table cannot list.
 */
function mountedOf(value: ValueOps | undefined, walk: Walk): Mounted {
  const built = value === undefined ? null : routerBuilt(value, walk);
  if (built !== null) {
    return { kind: "values", calls: [built] };
  }
  if (!walk.table.loops.includes(FOR_LOOP)) {
    return { kind: "values", calls: [] };
  }
  const over = value?.element?.() ?? null;
  if (over === null) {
    // A loop that takes each element apart says no more about which value
    // a part is than a loop over a list the table cannot read.
    return (value?.elementPart?.() ?? null) === null
      ? { kind: "values", calls: [] }
      : UNLISTED;
  }
  const items = itemsLooped(over);
  if (items === null) {
    return UNLISTED;
  }
  const calls = items.flatMap((item) => routerBuilt(item, walk) ?? []);
  return calls.length === items.length ? { kind: "values", calls } : UNLISTED;
}

/**
 * The call that built the router a value is: followed through names,
 * fields and the project functions that return it, and for a table that
 * reads chains, back to the first call of the chain it ends. A name
 * written as two values counts when both come to one chain, as a router
 * a branch adds a mount to does.
 */
function routerBuilt(value: ValueOps, walk: Walk): CallOps | null {
  const built = value.asCall?.({ follow: "writtenAs" }) ?? null;
  if (!readsChains(walk.table)) {
    return built;
  }
  if (built !== null) {
    return chainStart(built);
  }
  const starts = distinctCalls(
    (value.asCalls?.() ?? []).map((one) => chainStart(one)),
  );
  const [only] = starts;
  return only !== undefined && starts.length === 1 ? only : null;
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
  const args = callArgs(entry.call, walk.keywords, {});
  return mountedOf(firstPicked(args, role.table), walk);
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
  const mounted = mountedOf(firstPicked(entry.args, role.table), walk);
  const atValue = firstPicked(entry.args, role.at);
  const read = prefixRead(atValue, role.noValue ?? "unreadable", scope);
  const at: MountAt = {
    read,
    base: prefix === "inFront" ? prefixBase(atValue, read, scope, walk) : null,
  };
  const { source } = entry;
  const all = mounted.kind === "unlisted" ? [] : mounted.calls;
  const calls =
    source.form === "call"
      ? all.filter((value) => !onlyTestsSay(source.call, value, walk))
      : all;
  if (all.length > 0 && calls.length === 0) {
    return;
  }
  const inPlace = prefix === "replaces" ? pathInPlace(read) : undefined;
  const walked = calls.map((value) =>
    walkMountedValue(
      value,
      inPlace,
      mountedScope(at, prefix, entry, value, scope, walk),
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
  });
}

/** The path a mount puts in place of its router's own: null when that did not read, undefined when it states none. */
function pathInPlace(read: PrefixRead): string | null | undefined {
  if (read.kind === "stated") {
    return read.value;
  }
  return read.kind === "unreadable" ? null : undefined;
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
  prefix: "inFront" | "replaces",
  entry: Entry,
  value: CallOps,
  scope: Scope,
  walk: Walk,
): Scope {
  const mount = entry.source.form === "call" ? entry.source.call : null;
  if (mount === null) {
    return underMount(at, prefix, value, scope, walk);
  }
  const through = {
    ...scope,
    mounts: [...scope.mounts, { call: mount, value }],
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
  value: CallOps,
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
    walkMountedRoot(value, scope, walk)
  );
}

/** A mounted root's entries, under the mount's path and then the root's own. False when the root has none where the rule says. */
function walkMountedRoot(root: CallOps, scope: Scope, walk: Walk): boolean {
  const children = childrenOf(
    { form: "call", call: root },
    walk.table.roots.children,
    null,
    walk,
  );
  if (children === null) {
    return false;
  }
  walk.entered.add(siteOf(root));
  walkChildren(
    rootListAt(children, root),
    underRoot(scope, rootScope(root, walk), walk),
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
