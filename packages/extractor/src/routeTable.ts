/**
 * The words a pack declares a route table with, and what the composer in
 * `@suss/recognize` gives back. They are here, beside the other discovery
 * patterns, so a discovery pattern can contain a table and a pack depends
 * on this package alone. `@suss/recognize` composes the routes and
 * re-exports every name.
 *
 * A table's entries are calls, as Rails writes `get "/x"`, JSX elements,
 * as React Router writes `<Route path element>`, or objects in a list,
 * as `createBrowserRouter([{ path, element }])` writes them.
 */

import type {
  CallOps,
  Imported,
  ModuleOps,
  ReceiverOrigin,
  ValueOps,
} from "./ops.js";

/** What a route table's entries are called and what each one does, as one library writes them. */
export interface RouteTableDeclaration {
  /** Where a table starts in a file. */
  readonly roots: RootRule;
  /** What each entry does, by the name the entry is written with. */
  readonly roles: Readonly<Record<string, RouteRole>>;
  /**
   * How a handler splits into a controller key and an action, and how a
   * namespace joins onto a key. Unset for a table whose handlers are
   * values, which no role reads as a name.
   */
  readonly handler?: {
    readonly separator: string;
    readonly namespaceJoin: string;
  };
  /** The loop methods whose block runs once per element of a literal list, replayed with the element bound. */
  readonly loops: readonly string[];
  /** How code the table doesn't read can add entries. Unset looks for none beyond the calls no role reads. */
  readonly outside?: OutsideCode;
  /** A method in an expansion's row that the table serves under several, such as `update` under PATCH and PUT. */
  readonly methodAliases?: Readonly<Record<string, readonly string[]>>;
  /** The role an object written as an item of a list is read as. Unset reads only calls there. */
  readonly objects?: string;
  /**
   * The modules a root call's name and an element's tag are imported from.
   * Each is read as the name the module exports it under, and a file that
   * imports none of the table's names has no table. Unset matches names as
   * the source writes them.
   */
  readonly from?: readonly string[];
  /**
   * How a nested path written with a leading `/` reads: joined under the
   * scope, as Rails reads `scope "/api" do get "/x"`, or on its own, as
   * React Router requires a nested absolute path to repeat its parent's.
   */
  readonly absolutePaths?: "join" | "standAlone";
  /**
   * Calls that turn elements into entries, such as React Router's
   * `createRoutesFromElements`. A list pick that reads one reads nothing,
   * since those elements are read where they are written.
   */
  readonly elementLists?: readonly string[];
  /**
   * How a path goes after the prefix in front of it, for a library that
   * puts the two together as strings: `asWritten` writes one after the
   * other, as FastAPI does, and `merged` then merges repeated slashes, as
   * Werkzeug serves a flask-restx path. `cleaned` puts one slash between
   * them, resolves `.` and `..`, and keeps a slash the path ends in, as
   * gin does. `nested` serves the path `/` at the prefix itself, as axum's
   * `nest` does. Unset joins with one slash, or as `absolutePaths` says.
   */
  readonly joins?: "asWritten" | "merged" | "cleaned" | "nested";
  /**
   * Whether a decorator written as a call to a project function counts as
   * the library call that function returns, `@api_route("/x")` where
   * `api_route(path)` returns `ns.route(path)`, read with the decorator's
   * own arguments. It counts only when the function hands the library its
   * parameters in order, as `CallOps.returnedCall` says.
   */
  readonly throughWrappers?: boolean;
  /**
   * Whether the first piece of a route's path that adds any text, when it
   * does not read, is the base path the deployment serves the app under.
   * It is read as a URL, through `ValueOps.url`, and goes into the path
   * as its hole with no slash in front, `{RootPath}/api/repos`, which
   * pairing reads as the origin. It is one hole, after one `/` at most and
   * before text with no other hole, or a default of `""` or `"/"` taken
   * over a value that did not read, named after that value. A route with
   * nothing below its base, and an unread piece anywhere else, claim no
   * path. Unset reads every piece that does not read that way.
   */
  readonly deploymentBase?: true;
  /**
   * What a route gets when a prefix in front of it does not read.
   * `keepsPath` gives it the rest of its path, with a `doubt` that says
   * why the path may be wrong. Unset gives it no path. A route in several
   * places the table does not follow, or in none, has no path either way.
   * Only the Python adapter reads the doubt, so a `routeTable` pattern
   * leaves this unset.
   */
  readonly unreadPrefix?: "keepsPath";
}

export interface OutsideCode {
  /**
   * The calls that run another file or a text, such as Ruby's `load file`.
   * `unlessLiteral` is for one that loads a library when the source
   * writes out what to load, as `require "sidekiq/web"` does.
   */
  readonly runs: Readonly<Record<string, "always" | "unlessLiteral">>;
  /** How a block writes the router its entries are made on, `self` in Ruby, when it hands that to a function. */
  readonly router: string;
}

/** The calls a table starts from, such as `<owner>.routes.draw do`, and the order each kind runs in. */
export interface RootRule {
  /** The method the root call is made on, `routes`, whose receiver is the owner. Unset for a root called bare. */
  readonly calledOn?: string;
  /** Each root method and its run order: `{ prepend: 0, draw: 1, append: 2 }`. */
  readonly kinds: Readonly<Record<string, number>>;
  /**
   * Where the root's entries are. An entry with no role, such as a loop
   * or a library's own wrapper, has its children in the same place.
   */
  readonly children: ChildrenIn;
  /**
   * Where root calls are read: the calls the module body runs, the
   * default, or every call the file writes, inside functions too.
   */
  readonly in?: "moduleBody" | "file";
  /** Whether every element of the file that no element written with children encloses is a root too, walked in place. */
  readonly elements?: boolean;
  /**
   * Leave out a root built in a function that drops it, as
   * `CallOps.dropped` says, since nothing registered on it can serve a
   * request. The methods it may be called with are the roles' and
   * `owned`, the library's own registrations that are no role.
   */
  readonly unlessDropped?: { readonly owned: readonly string[] };
  /**
   * Where a root states a path in front of every route under it, as
   * flask-restx's `Api(prefix=)` does, read the way `noValue` says. A
   * path that does not read leaves every route under the root unread.
   */
  readonly path?: readonly EntryPick[];
  /** What a path written as no value means at the root. Unset reads it as `unreadable`. */
  readonly noValue?: NoValue;
  /** The value a root is built within, whose path goes in front of the root's own. */
  readonly carrier?: CarrierRule;
  /**
   * The calls that serve a root as the app. A root that a mount reaches
   * is walked only through that mount, since a library such as axum or
   * chi builds an app and a router it mounts with the same call. It is
   * walked as an app as well only when one of these serves it.
   */
  readonly servedBy?: ServedBy;
}

/** The calls that serve a router as the app, for a router that a mount reaches too. */
export interface ServedBy {
  /** The methods called on the router, or on a link of its chain, that serve it, such as axum's `into_make_service`. */
  readonly methods?: readonly string[];
  /** The functions the router is handed to that serve it, such as `axum::serve(listener, app)`, each with the position it is handed at. */
  readonly handedTo?: readonly {
    readonly call: Imported;
    readonly at: number;
  }[];
}

/**
 * What a path means when it is written as a value a library may read as
 * none. `unstated` reads `""`, `0`, `false` and the language's literal
 * for no value as no path. `nullUnstated` reads only that literal so, as
 * Flask reads `url_prefix=None`, and `""` as an empty path. `unreadable`
 * evaluates it like any other value, so only a string gives a path.
 */
export type NoValue = "unstated" | "nullUnstated" | "unreadable";

/**
 * The value a root is built within, such as the Flask blueprint that
 * flask-restx's `Api(bp)` is built from, whose path goes in front of the
 * root's. The root is handed it where it is built, or later through a
 * method called on it, as `api.init_app(bp)` does. A carrier registered
 * on another carrier, or registered twice, leaves every route under the
 * root unread.
 */
export interface CarrierRule {
  /** Where the root's construction, and a hand-off, states the carrier, tried in order. */
  readonly at: readonly EntryPick[];
  /** The method called on a root that hands it a carrier after it is built. */
  readonly handedBy?: string;
  /** The modules a carrier's construction is imported from. A carrier built by anything else is one the table cannot follow. */
  readonly from: readonly string[];
  /**
   * Where each construction with a path of its own states it, by the
   * name its module exports it under. Any other construction from those
   * modules, such as the app itself, puts no path in front.
   */
  readonly paths: Readonly<Record<string, readonly EntryPick[]>>;
  /** What a path written as no value means. Unset reads it as `unreadable`. */
  readonly noValue?: NoValue;
  /** The method that registers a carrier, where it states the carrier, and where it states a path that takes the place of the carrier's own. */
  readonly registeredBy?: {
    readonly method: string;
    readonly at: readonly EntryPick[];
    readonly path: readonly EntryPick[];
    readonly noValue?: NoValue;
  };
}

/**
 * Where an entry's children are written: in its block, in the body of the
 * function it is handed at a position, bare or made on its first
 * parameter, as the entries of a list it is handed, the elements written
 * inside it, or the links of a chain.
 *
 * `receiver` is for an entry that builds a value, such as `APIRouter()`:
 * its children are the calls made on that value anywhere in the files
 * read whose method a role has, and the calls that hand the value to a
 * project function. A decorated serves role takes only decorators, so a
 * dictionary's `.get(...)` is never an entry.
 */
export type ChildrenIn =
  | { readonly in: "block" }
  | { readonly in: "callback"; readonly at: number }
  | { readonly in: "list"; readonly pick: EntryPick }
  | { readonly in: "elements" }
  | ChainChildren
  | { readonly in: "receiver" };

/**
 * The links of a builder written as a chain of calls, as axum writes
 * `Router::new().route(..).nest(..)`, each read as an entry. Without
 * `at`, they are the calls made on what the entry returns, and on what
 * each link returns in turn, chained on in place or made on a name the
 * value is kept in. With `at`, they are the chain written in that
 * argument, such as `get(list).post(create)`, from its first call.
 */
export interface ChainChildren {
  readonly in: "chain";
  readonly at?: number;
  /** The links that hand the value on and serve nothing, such as `layer`. Any other link no role reads is unread. */
  readonly passes?: readonly string[];
}

/**
 * One value an entry states: by position, by keyword, as the key or the
 * value of a pair argument, under a key, which is an element's attribute
 * or an object's own property, or as the last positional argument.
 *
 * A serves role's handler picked `last` is read only when it comes after
 * every position the role's other picks read, and the arguments between
 * those and the handler are the route's wrappers, as gin writes
 * `GET("/x", auth, h)`. An entry with nothing there, gin's
 * `OPTIONS("/*any")`, has no handler.
 */
export type EntryPick =
  | { readonly at: number }
  | { readonly keyword: string }
  | { readonly pair: "key" | "value" }
  | { readonly key: string }
  | { readonly last: true };

export type RouteRole =
  | ServesRole
  | BuildsRole
  | ExpandsRole
  | ScopesRole
  | WrapsRole
  | BaseRole
  | DefaultsRole
  | FragmentRole
  | ReplayRole
  | IncludeRole
  | MountRole
  | HandlersRole;

/**
 * One link of a route builder chain, such as gorilla/mux's `HandleFunc`,
 * `PathPrefix`, `Methods`, `Subrouter`, `Queries`, `Name` or `BuildOnly`.
 */
export interface BuildsLink {
  /** Where this link states the route's exact path. */
  readonly path?: EntryPick;
  /**
   * Where this link states a path prefix: the scope prefix when the chain
   * reaches a `scopes` link such as `Subrouter()`, or a wildcard subtree
   * path (`.../prefix/*`) when the chain serves a handler instead.
   */
  readonly prefix?: EntryPick;
  /**
   * The methods this link states: fixed strings, or every positional
   * argument from `from` on, upper-cased.
   */
  readonly methods?: readonly string[] | { readonly from: number };
  /** Where this link states the route's handler value. */
  readonly handler?: EntryPick;
  /** Set when this link turns the built route into a child router whose entries are made on its return value. */
  readonly scopes?: true;
  /** Set when this link narrows matching beyond method and path, such as `Queries`, `Host`, `Schemes` or `Headers`. */
  readonly narrows?: true;
  /** Set to `false` when this link marks the route as never serving requests, such as `BuildOnly()`. */
  readonly serves?: false;
}

/**
 * An entry that builds a route or a scoped router across one or more
 * chained or statement calls, such as `r.HandleFunc("/x", h).Methods("GET")`
 * or `api := r.PathPrefix("/api").Subrouter()`.
 */
export interface BuildsRole {
  readonly role: "builds";
  readonly links: Readonly<Record<string, BuildsLink>>;
  /** The methods a route serves when no link in its chain states `methods`. */
  readonly unstatedMethods: readonly string[];
}

/** An entry that serves one or more methods at a path. */
export interface ServesRole {
  readonly role: "serves";
  /**
   * The methods, fixed by the entry's name or read from a pick. A picked
   * list is upper-cased, and when it has the word `all` gives, the entry
   * serves every method, which the table writes as `*`. An entry that
   * passes nothing at the pick serves the `unstated` methods, as
   * FastAPI's `api_route` serves GET. Under `members`, a decorated class
   * serves one route for each method it writes whose name the list has,
   * upper-cased, with that method as the handler.
   */
  readonly methods:
    | readonly string[]
    | {
        readonly pick: EntryPick;
        readonly all?: string;
        readonly unstated?: readonly string[];
      }
    | { readonly members: readonly string[] }
    | MethodInPath;
  /** Where the path is, tried in order, or the scope's own path for an entry such as `root`. */
  readonly path: readonly EntryPick[] | { readonly fixed: "scope" };
  /**
   * Where the handler is, tried in order: a name written
   * `controller#action` with the table's separator, or, under `value`,
   * the value itself, handed back with the route, for a table whose
   * handler is a component rather than a name. Under `decorated`, the
   * handler is the function or class the entry is written over as a
   * decorator, and the entries are found as `ChildrenIn` `receiver` says.
   */
  readonly handler:
    | readonly EntryPick[]
    | { readonly value: readonly EntryPick[] }
    | { readonly decorated: true };
  /** A flag that, read true, has the entry serve the scope's own path when it states none. */
  readonly index?: EntryPick;
  /**
   * Where entries nested under this one are, tried in order, the first
   * that reads. They walk under this entry's path, and under the scope's
   * own when this entry states none.
   */
  readonly children?: readonly ChildrenIn[];
  /**
   * Set when the entry gives back the router it is made on, so in gin's
   * `r.GET("/a", a).POST("/b", b)` both routes are on `r`.
   */
  readonly returnsRouter?: true;
  /**
   * What an entry means when it states no handler: the path is `path`,
   * and the action is `action`, or else the path when it is one word, on
   * `controller` or the expansion's own controller. `on` says which of
   * the expansion's bases the path starts from, whether or not the entry
   * states a handler. A word is letters, digits, `_` and the character
   * `wordRule` replaces.
   */
  readonly bare?: {
    readonly path: EntryPick;
    readonly action: EntryPick;
    readonly controller: EntryPick;
    readonly on: EntryPick;
    readonly wordRule: { readonly replace: readonly [string, string] };
    /**
     * When the entry states no handler and no action, a path of two or
     * more words joined by `/`, and nothing else, says the handler
     * itself: the words before the last are the controller and the last
     * is the action, each with `wordRule` applied. The controller goes
     * under the scope's namespace. A path that ends with
     * `optionalSuffix` is read without it.
     */
    readonly handlerInPath?: { readonly optionalSuffix: string };
  };
  /** A flag that turns the format suffix off, when the pick reads `when`. */
  readonly formatless?: { readonly pick: EntryPick; readonly when: boolean };
  /** Set when the entry, or the argument picked here, narrows matching beyond method and path. */
  readonly narrows?: true | EntryPick;
}

/**
 * Methods written at the front of the path, as Go's `ServeMux` reads
 * `"GET /items/{id}"`: a word and a space before the path are its method,
 * and a path written without one serves the `unstated` methods.
 */
export interface MethodInPath {
  readonly inPath: { readonly unstated: readonly string[] };
}

/**
 * One route an expansion's row gives: its method, and its path, which is
 * the collection base and the suffix, or the member base where the
 * suffix starts with `{member}`.
 */
export interface ExpansionRow {
  readonly method: string;
  readonly suffix: string;
}

/** An entry read as a fixed list of rows under a base, such as `resources` and `resource`. */
export interface ExpandsRole {
  readonly role: "expands";
  readonly name: EntryPick;
  /** Each action and the routes it gives, in the order the table serves them. */
  readonly rows: Readonly<Record<string, readonly ExpansionRow[]>>;
  readonly only?: EntryPick;
  readonly except?: EntryPick;
  readonly controller?: EntryPick;
  readonly path?: EntryPick;
  readonly module?: EntryPick;
  /** Fragments replayed inside the expansion before its children. */
  readonly concerns?: EntryPick;
  /** How the controller is named from the entry's name: as written, or pluralized. */
  readonly controllerNaming: "asWritten" | "plural";
  /** Where an expansion nested inside goes: under `:{singular}_id` after the base, or under the base itself. */
  readonly nested: "singularId" | "self";
  /** The member base: the base and `:id`, or the base itself. */
  readonly member: "id" | "self";
  /** The name the member segment and the nesting parameter take in place of `id`, such as `param: :username`. */
  readonly param?: EntryPick;
  /**
   * A flag that serves the member routes of an expansion with an id, and
   * of every one inside it, under the shallow path rather than under the
   * expansions around it. What is nested inside goes under the shallow
   * path too, and the collection routes stay where they are.
   */
  readonly shallow?: EntryPick;
  /** Set when the entry, or the argument picked here, narrows matching beyond method and path. */
  readonly narrows?: true | EntryPick;
  readonly children: ChildrenIn;
}

/**
 * A block that adds a path segment, a namespace segment, both, or
 * neither. One that adds neither leaves the scope as it is, inside an
 * expansion too; any other leaves the expansion and continues from where
 * a nested one would go.
 */
export interface ScopesRole {
  readonly role: "scopes";
  readonly path?: readonly EntryPick[];
  readonly namespace?: readonly EntryPick[];
  /** One word for both, as `namespace :admin` writes it. Every route under one that does not read is unread. */
  readonly both?: EntryPick;
  /** Whether the path segment also starts the shallow path, as `namespace` does and `scope` does not. */
  readonly shallowPath?: boolean;
  /**
   * What a path written as no value means. Setting this reads the path
   * the way a library reads a router's prefix, and one that does not read
   * leaves every route under the scope unread.
   */
  readonly noValue?: NoValue;
  /** Whether the library trims trailing slashes off the scope's own path, as flask-restx trims a namespace's. Unset keeps them. */
  readonly trailingSlash?: "kept" | "trimmed";
  /**
   * The path of a scope that states none: a slash and this value, as
   * flask-restx serves `Namespace("orders")` under `/orders`. Unset gives
   * such a scope no path of its own.
   */
  readonly defaultPath?: { readonly slashThen: readonly EntryPick[] };
  /**
   * The positional arguments, from this one on, that run around every
   * route under the scope, as gin's `Group("/v1", auth)` and chi's
   * `With(auth)` write them. They go in front of each route's own.
   */
  readonly wrappers?: { readonly from: number };
  /** Set when the scope, or the argument picked here, narrows matching beyond method and path. */
  readonly narrows?: true | EntryPick;
  readonly children: ChildrenIn;
}

/**
 * An entry that registers what runs around the routes made after it on
 * the same value, as gin's and chi's `Use` do. The positional arguments
 * from `from` on go after the wrappers the scope already has, for every
 * entry the walk reads after this one in the same list, scopes made
 * there included. Routes made before it don't get them. With
 * `children`, entries made on what it returns, as in
 * `r.Use(auth).GET(..)`, are read under the wrappers too.
 *
 * With `covers: "earlier"`, for the links of a chain, it runs around the
 * links before it in place of the ones after, as axum's `layer` does. A
 * later one runs outside an earlier one.
 */
export interface WrapsRole {
  readonly role: "wraps";
  readonly wrappers: { readonly from: number };
  readonly children?: ChildrenIn;
  readonly covers?: "earlier";
}

/** A block such as `member do` that chooses the base an entry inside an expansion starts from. */
export interface BaseRole {
  readonly role: "base";
  readonly which: "member" | "collection";
  readonly children: ChildrenIn;
}

/** A block such as `with_options k: v do` whose keywords every entry inside takes when it leaves them out. */
export interface DefaultsRole {
  readonly role: "defaults";
  readonly children: ChildrenIn;
}

/** A named fragment, such as `concern :name do`, that a replay writes again in its own scope. */
export interface FragmentRole {
  readonly role: "fragment";
  readonly name: EntryPick;
  readonly children: ChildrenIn;
}

/** An entry that replays the fragments its positional arguments name, from position `from` on. */
export interface ReplayRole {
  readonly role: "replay";
  readonly names: { readonly from: number };
}

/** An entry such as `draw(:name)` that reads another file's entries in place. */
export interface IncludeRole {
  readonly role: "include";
  readonly name: EntryPick;
}

/**
 * An entry such as `mount X, at:` that serves another table under a
 * prefix, keyed under that table's namespace. With `prefix` set, the
 * table is a value the source built, such as `include_router(router)`,
 * and the call that built it is walked as an entry, through names,
 * fields and the project functions that return it. A value built by a
 * chain is read from the chain's first call, and a root mounted this way
 * is walked through its mounts alone, as `RootRule.servedBy` says. A
 * `for` loop's variable is read as each item of its list.
 */
export interface MountRole {
  readonly role: "mount";
  /** Where the table is written, tried in order, read as the source writes it. */
  readonly table: readonly EntryPick[];
  readonly at: readonly EntryPick[];
  /**
   * How a path the mount states goes with the mounted value's own: in
   * front of it, as FastAPI's `include_router(prefix=)` does, or in its
   * place, as flask-restx's `add_namespace(path=)` does.
   */
  readonly prefix?: "inFront" | "replaces";
  /** What a path written as no value means at the mount. Unset reads it as `unreadable`. */
  readonly noValue?: NoValue;
}

/**
 * An entry that is handed a list of handlers, each with its methods and
 * its path in a decorator of its own. utoipa-axum writes
 * `.routes(routes!(list, create))` over functions that have
 * `#[utoipa::path(get, path = "/orders")]`. Each path in the list serves
 * every handler in it, and an empty path is `/`. A handler whose methods
 * or path don't read is unread.
 */
export interface HandlersRole {
  readonly role: "handlers";
  /** The argument with the list, and the call whose own arguments are the handlers. More calls can be chained on that one. */
  readonly list: { readonly at: number; readonly madeBy: ReceiverOrigin };
  readonly decorator: ReceiverOrigin;
  /** The method each word means as an argument of the decorator, GET for `get`. */
  readonly methods: Readonly<Record<string, string>>;
  /** The call that several of those words are written in, as `method(get, head)` is. */
  readonly several?: string;
  readonly path: readonly EntryPick[];
  /** What the decorator writes in front of its path. */
  readonly prefix?: EntryPick;
}

/** Which table a root or a mount refers to. */
export type TableOwner =
  | { readonly table: "app" }
  | {
      readonly table: "mounted";
      readonly name: string;
      readonly namespace: string;
    };

export interface RouteSources {
  /** The files that may write roots, in the order their roots run, each with the path a gap message prints for it. */
  readonly files: readonly {
    readonly module: ModuleOps;
    readonly displayPath: string;
    /** Whether the file is only there for routes, so that a call in the table's `outside.runs` beside its roots may add some. */
    readonly onlyRoutes?: boolean;
  }[];
  /** The table an owner refers to, as a root's receiver or a mount writes it, or null for neither. */
  readonly ownerOf: (owner: string) => TableOwner | null;
  /** The file an include reads by name, or null when there is none. */
  readonly include: (name: string) => ModuleOps | null;
  /** A file that a call in the table's `outside.runs` runs, by its path, or null when there is none. Unset leaves those calls unread. */
  readonly open?: (file: string) => RouteSources["files"][number] | null;
  /** How the library inflects an expansion's name, for its controller and its nesting parameter. */
  readonly naming: {
    readonly singular: (word: string) => string;
    readonly plural: (word: string) => string;
  };
  /**
   * Whether only tests run a call. A test that mounts a router production
   * makes, or registers what one is built on, says nothing about where
   * production serves it, so the table leaves those calls out. Unset
   * counts every call as production's.
   */
  readonly inTestCode?: (call: CallOps) => boolean;
  /**
   * Called with one file's calls before the table asks `callsInCallee` of
   * each. An adapter that asks a separate question for each callee can ask
   * about the file's callees at once here. A replay cache then charges each
   * of them with every file any of them reaches, so an adapter with one
   * leaves this out. Leaving it out changes only how fast a run is.
   */
  readonly readingCallees?: (calls: readonly CallOps[]) => void;
  /**
   * What the language runs without a call to it, for a table with a
   * `wraps` role, whose entries are read in the order they run. Unset
   * knows only that the top of a file runs first.
   */
  readonly programStarts?: ProgramStarts;
  /**
   * Where a router goes that the table can't follow, for a table with a
   * `wraps` role. With it, a step the table can't follow leaves doubt: an
   * entry on a router it can't trace is listed with no path, and a
   * wrapper that may not run, or may be on another router, is unread.
   * Unset drops such an entry and takes every wrapper before a route as
   * running, whatever branch it is in.
   */
  readonly routerFlow?: RouterFlow;
  /**
   * Set to read a router once for each object it is built for. After `a,
   * b := New(), New()`, what is registered on `a.router` is then served
   * where `a.router` is mounted and not where `b.router` is. Unset serves
   * it at both.
   */
  readonly constructions?: {
    /** The site of the innermost loop a call is written in, inside its own function, or null. */
    readonly loopAround: (site: string) => string | null;
  };
}

/** Whether something written before a route has run by the time the route is registered. */
export type Coverage = "always" | "sometimes" | "never";

/** A router as the source writes it: the one a call builds, the one a call is made on, or the one it passes at a position. */
export type RouterWritten =
  | { readonly built: CallOps }
  | { readonly on: CallOps }
  | { readonly passedTo: CallOps; readonly at: number };

/** What an adapter knows about routers and calls that the table can't follow. */
export interface RouterFlow {
  /** Whether a router that comes to no one call is one of the table's, going by its type. */
  readonly isOnRouter: (router: RouterWritten) => boolean;
  /** Whether two routers may be the same one, where at least one of them went somewhere the table can't follow. */
  readonly mayBeSame: (one: RouterWritten, other: RouterWritten) => boolean;
  /** Whether a mount whose router the table couldn't read, by its call and the position of what it mounts, may mount the router a call builds. */
  readonly mayMount: (mount: CallOps, at: number, built: CallOps) => boolean;
  /** Whether the function at a site may be called in a way that comes to no call the ops list, as one kept in a list is. */
  readonly mayRunUnseen: (fn: string) => boolean;
  /** Whether a router was there before the function it is used in was called, as one in a package's variable or in a field of a method's receiver was. */
  readonly isFromOutside: (router: RouterWritten) => boolean;
  /** Whether the call a router is used in passes something, besides the router, that comes from a parameter of the function around it. A method's receiver isn't one. */
  readonly readsParameters: (router: RouterWritten) => boolean;
  /** Whether a call runs when its function returns rather than where it is written, as one under Go's `defer` does. */
  readonly isDeferred: (site: string) => boolean;
  /** The site of the innermost loop a call is written in, inside its own function, or null. */
  readonly loopAround: (site: string) => string | null;
  /** Whether the first of two calls in one function has run by the time the second does. */
  readonly covers: (before: string, after: string) => Coverage;
  /** Whether a call has run by the time the function it is in returns. */
  readonly runsByReturn: (site: string) => Coverage;
  /** The local names a call's argument is written from, for a path that comes to no one string. */
  readonly namesAt: (call: CallOps, at: number) => readonly NameInPath[];
  /** The path a call's argument is with those names bound, or null when it doesn't read. `several` is one that differs by caller, so it isn't a base. */
  readonly pathAt: (
    call: CallOps,
    at: number,
    bindings: ReadonlyMap<string, PathAt>,
  ) => PathAt | "several" | null;
}

/** A path a value comes to. */
export interface PathAt {
  readonly text: string;
  /** The hole for the one value that didn't read at the front of the path, which `text` comes after. */
  readonly base?: string;
}

/** A local name a path is written from. */
export interface NameInPath {
  /** A key for where the name is declared, which another name spelled the same doesn't share. */
  readonly declared: string;
  readonly value: ValueOps;
  /** Each value it has in turn, as a loop's variable has each item of its list, or null when it may have several the adapter can't list. */
  readonly each: readonly ValueOps[] | null;
}

/** Which functions a language runs by itself, and which files are test code. */
export interface ProgramStarts {
  /**
   * When the function at this site runs with nothing calling it: in
   * `setup` before the program starts, as Go's `init` does, or as the
   * `program` itself, as each `main` is. Null for any other function.
   */
  readonly startOf: (site: string) => "setup" | "program" | null;
  /** Whether a file is test code. What a test registers never covers what the program does. */
  readonly isTest: (path: string) => boolean;
}

export interface TableRoute {
  readonly method: string;
  readonly path: string;
  /** Set for a route whose format suffix is turned off. */
  readonly formatless?: true;
  /** Set for a route whose matching is narrowed beyond method and path, such as a Rails `constraints` block or keyword. */
  readonly narrowed?: true;
}

/** A mount whose router the table couldn't read, for a reader that can look further into the value. */
export interface UnreadMount extends RouteAround {
  readonly call: CallOps;
  /** The position of the argument the mounted value is written at. */
  readonly at: number;
  /** Set when the router it is made on is one the table can't trace. */
  readonly untraced?: true;
}

export type RouteGap =
  | {
      readonly kind: "unread";
      readonly file: string;
      readonly name: string;
      /** The path it adds something under, when that reads: where a mount puts an app, or the path of the router a call no role reads is made on. */
      readonly at?: string;
      /** For a mount of a value or a link of a chain, the calls a route's `through` lists: the root's first. */
      readonly through?: readonly CallOps[];
      /** For a mount of a value the table came to no router for, how it is written and what is around it there. */
      readonly mount?: UnreadMount;
    }
  | {
      readonly kind: "walkedBlock";
      readonly file: string;
      readonly name: string;
    }
  | {
      readonly kind: "missingInclude";
      readonly file: string;
      readonly name: string;
    };

/** An entry as the source writes it: a call, an element, or an object in a list. */
export type EntrySource =
  | { readonly form: "call"; readonly call: CallOps }
  | { readonly form: "element"; readonly value: ValueOps }
  | { readonly form: "object"; readonly value: ValueOps };

/**
 * Why an entry of a table whose handlers are values gave no route:
 *
 * - `pathUnread`: its own path does not read.
 * - `prefixUnread`: the path of an entry it is nested under does not read.
 * - `spread`: an item of a list spreads another collection into it.
 * - `notAnEntry`: an item of a list is written as something other than an object.
 * - `rootListUnread`: a root call's list is no list within reach.
 * - `listUnread`: an entry's children are no list within reach.
 */
export type RouteUnread =
  | "pathUnread"
  | "prefixUnread"
  | "spread"
  | "notAnEntry"
  | "rootListUnread"
  | "listUnread";

/** Why a link of a chain gave no route: no role reads it, and the chain does not list it as one that hands the value on. */
export type ChainUnread = "chainLinkUnread";

/** Why an entry found through a receiver, or a route under a mount of a value, gave no route. */
export type ReceiverUnread =
  /** No root's walk reaches the value the entry is made on: nothing mounts it, or it comes to no one value. */
  | "unreached"
  /** The same, while a loop the table cannot list mounts values that may include it. */
  | "unlistedLoop"
  /** A mount above it is in a function, and a loop elsewhere the table cannot list may mount it instead. */
  | "rivalledMount"
  /** A mount above it states a path that does not read. */
  | "mountUnread"
  /** A scope above it states no path, and the value its library makes one from does not read. */
  | "prefixUnstated"
  /** A mount above it leads back into a value the walk is already inside. */
  | "cycle"
  /** The path the root states does not read. */
  | "rootPrefixUnread"
  /** The root is handed more than one carrier. */
  | "carrierSeveral"
  /** The root's carrier comes to no construction from the carrier's modules. */
  | "carrierUnfollowed"
  /** The root's carrier is written as a name assigned more than one value. */
  | "carrierShared"
  /** The path the root's carrier states does not read. */
  | "carrierPrefixUnread"
  /** The path the registration of the root's carrier states does not read. */
  | "carrierRegistrationUnread"
  /** The root's carrier is registered on another carrier, which the table does not follow. */
  | "carrierNested"
  /** The root's carrier is registered more than once. */
  | "carrierRegisteredTwice"
  /** A link states the route's HTTP methods with an argument that does not settle to a string. */
  | "methodUnread"
  /** A link on the route builder chain is not in the role's `links` table. */
  | "routeLinkUnread"
  /** A link on a route builder kept in a variable runs in a branch or loop that may not run with the start of the route. */
  | "conditionalRoute";

/** One mount a walk went through on its way down from a root: the mount call, and the call that built the value it mounts. */
export interface MountHop {
  readonly call: CallOps;
  readonly value: CallOps;
}

/** Why a route's path may be missing a prefix or have the wrong one, and the value that says so, as an unread outcome's `reason` and `router` do. */
export interface PathDoubt {
  readonly reason: "prefixUnread" | ReceiverUnread;
  readonly router?: CallOps;
  /** What the outcome's `prefix` has after the last piece that did not read, so the route's path surely ends in this and the entry's own. Absent when that isn't known. */
  readonly below?: string;
}

/**
 * A registration whose wrappers the table can't put around a route or
 * leave off it: one that spreads a list into its arguments, one only some
 * ways to the route run, or one on a router the table can't trace, which
 * may be the route's own.
 */
export interface WrapperUnread {
  readonly call: CallOps;
  readonly reason: "spread" | "conditional" | "untraced";
  /** How many of the route's own `wrappers` are outside what it registers. Absent for a router the table can't trace, where nothing says so. */
  readonly after?: number;
  /** For one that only some ways run, what it puts around the route when it runs, outermost first. Absent when that isn't known. */
  readonly wrappers?: readonly ValueOps[];
}

/** What is around a route: what runs before its handler, and the way the walk came to its entry. */
export interface RouteAround {
  /** What runs around the handler, outermost first: each scope's wrappers, then the entry's own. */
  readonly wrappers?: readonly ValueOps[];
  /** The registrations that may put something around the handler the table can't say. */
  readonly wrappersUnread?: readonly WrapperUnread[];
  /** For a handler that is a value, the call that built the root, then each mount with the call that built what it mounts, and each call to a project function the router was handed through, outermost first. */
  readonly through?: readonly CallOps[];
  /**
   * For an entry in a project function, what a value written there is at
   * the call the walk came through: a parameter is what that call passes.
   * A reader that looks inside the handler, as at the `h` in `logged(h)`,
   * reads each value it finds this way.
   */
  readonly handedAt?: (value: ValueOps) => ValueOps;
}

/** What one entry of a table whose handlers are values came to, in the order the walk met it. */
export type RouteOutcome =
  | ({
      readonly kind: "route";
      readonly method: string;
      readonly path: string;
      readonly handler: ValueOps;
      readonly entry: EntrySource;
      /** For a route a decorated class's method serves, the class. */
      readonly owner?: ValueOps;
      /** For an entry found through a receiver, the mounts from the root down to the value it is made on, outermost first. */
      readonly mounts?: readonly MountHop[];
      /** For a decorated entry found through a receiver, the call that built the value it is made on. */
      readonly on?: CallOps;
      /** For a decorated entry, the path in front of its own, so a reader that reads the entry's path its own way can serve it. */
      readonly prefix?: string;
      /** For a table that keeps a path below a prefix that did not read, why the path may be wrong. */
      readonly doubt?: PathDoubt;
      /** For a decorator written as a call to a project wrapper, the library call the wrapper returns. */
      readonly made?: CallOps;
      /**
       * The link names that narrow which requests reach this route in ways
       * suss doesn't compare, such as `Queries` or `Host`, on the route
       * itself or on a `Subrouter` above it.
       */
      readonly narrowedBy?: readonly string[];
    } & RouteAround)
  | ({
      readonly kind: "unread";
      readonly reason: "pathUnread" | "prefixUnread" | ReceiverUnread;
      readonly handler: ValueOps;
      readonly entry: EntrySource;
      /** For `routeLinkUnread`, the name of the link the role's `links` table does not list. */
      readonly unreadLink?: string;
      /** For a decorated entry, the method it would serve, one outcome for each. */
      readonly method?: string;
      /** For a route a decorated class's method serves, the class. */
      readonly owner?: ValueOps;
      /**
       * For `unreached`, set when the entry is under a router the table
       * can't trace, with the path it has under that router, or null when
       * that did not read either. Only a table with a `routerFlow` says so.
       */
      readonly untraced?: {
        readonly below: string | null;
        /** Set when one call builds that router and others, and the table can't tell which one the entry is on. */
        readonly isOneOfSeveral?: true;
      };
      /** For `unlistedLoop` and `rivalledMount`, each mount written in a loop the table cannot list that may mount it. */
      readonly loops?: readonly CallOps[];
      /** For an entry found through a receiver, the mounts from the root down to the value it is made on, outermost first. */
      readonly mounts?: readonly MountHop[];
      /** For a decorated entry whose own path is what did not read, the path in front of it. */
      readonly prefix?: string;
      /** Why that prefix may be wrong, as a route's `doubt` says. */
      readonly doubt?: PathDoubt;
      /** For a decorator written as a call to a project wrapper, the library call the wrapper returns. */
      readonly made?: CallOps;
      /** For an entry found through a receiver, the call that built the value it is made on, when its receiver comes to one. */
      readonly on?: CallOps;
      /** For `unreached`, set when the receiver is written as more than one value, so no one of them is the one the entry is made on. */
      readonly shared?: true;
      /**
       * The value the reason is about, for a reader that says which one:
       * the scope whose path did not read, the value a mount that did not
       * read or that a loop rivals mounts, the value a cycle leads back
       * into, the root for a reason about the root or its carrier, and
       * for `unreached`, the value a mount no walk reached mounts it onto. An entry no walk reached has no mounts, so a
       * reason about a value other than `on` is about the value it is
       * mounted onto.
       */
      readonly router?: CallOps;
    } & RouteAround)
  | ({
      /** A route whose handler is somewhere in a list spread into its arguments, as `r.GET("/x", hs...)` writes one. Its own call is under `wrappersUnread`, since the list may start with middleware. */
      readonly kind: "unread";
      readonly reason: "handlerSpread";
      readonly method: string;
      /** The path it serves, or null when that did not read either, with `noPath` saying why. */
      readonly path: string | null;
      readonly noPath?: "pathUnread" | "prefixUnread" | ReceiverUnread;
      readonly entry: EntrySource;
    } & RouteAround)
  | {
      readonly kind: "unread";
      readonly reason: Exclude<RouteUnread, "pathUnread" | "prefixUnread">;
      /** The value that did not read: the spread's collection, the item, or the list. */
      readonly value: ValueOps;
      /** Where to say so: the root call whose list did not read, or the value itself. */
      readonly at: { readonly call: CallOps } | { readonly value: ValueOps };
    }
  | {
      readonly kind: "unread";
      readonly reason: ChainUnread;
      /** The link that did not read, which may serve any path under the router it is made on. */
      readonly link: CallOps;
    };

export interface RouteSet {
  /** Every distinct route that reaches the action, in the order the table declares them. */
  routesFor(controllerKey: string, action: string): readonly TableRoute[];
  /** Every route the table read, with the controller and action it reaches. */
  readonly routed: readonly RoutedAction[];
  /** The entries left unread, in the order the walk met them. */
  readonly gaps: readonly RouteGap[];
  /** Each route an entry whose handler is a value serves, and each such entry or list item left unread, in walk order. */
  readonly outcomes: readonly RouteOutcome[];
  /** Where the entries of each root a walk read are, by the root's construction. */
  readonly roots: ReadonlyMap<string, RootPath>;
}

/** What a root and its carrier put in front of every entry under them. */
export interface RootPath {
  /** Null when a part of it did not read. */
  readonly path: string | null;
  /** What surely comes after the part that did not read, when that is known. */
  readonly below?: string;
}

export interface RoutedAction {
  readonly controllerKey: string;
  readonly action: string;
  readonly route: TableRoute;
}
