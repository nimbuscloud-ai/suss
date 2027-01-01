/**
 * The `PatternPack` interface a framework pack hands to a language adapter.
 * The pack describes what to look for (an import, a call, a decorator), and
 * the adapter finds it in its own language's syntax tree.
 *
 * Most of a pack is data, so one pack description works with any adapter
 * that reads these patterns. When a pack needs to compute something, the
 * usual fix is another declarative field here. The function hooks
 * (`subUnits` and the recognizers) cover what data cannot.
 *
 * Sections follow the order an adapter uses them. The pack patterns
 * reference at https://suss.sh/packs/patterns shows each variant with the
 * code it matches.
 */

import type {
  BehavioralSummary,
  CodeUnitKind,
  DeployableUnit,
  Effect,
  MessageBusMetadata,
  MessageBusSemantics,
  RequestRouteReads,
  RequestSpellingMetadata,
  RpcMetadata,
  RpcTransport,
  StatusBounds,
} from "@suss/behavioral-ir";
import type { LibraryEnvVars } from "./libraryEnvReads.js";
import type { LibraryRefusal, LibraryWrapper } from "./libraryWrappers.js";
import type {
  CallScope,
  Global,
  Imported,
  Inherits,
  ModuleMemberName,
  ReceiverOrigin,
  SubUnitOpsCarrier,
  Typed,
  UrlTarget,
  ValueOps,
} from "./ops.js";
import type { ProjectHelpers } from "./projectHelpers.js";
import type {
  ReceiverUnread,
  RouteTableDeclaration,
  RouteUnread,
} from "./routeTable.js";

// =============================================================================
// Discovery
// =============================================================================

export type DiscoveryMatch =
  | NamedExportMatch
  | {
      type: "registrationCall";
      importModule: string; // e.g. "@ts-rest/express"
      /** The export that makes the routable: `initServer`, or `default` for the module's default export under any local name. */
      importName: string;
      registrationChain: string[]; // e.g. [".router"]
    }
  | RegisteredFunctionMatch
  | DecoratedMatch
  | ManifestMatch
  | SubclassOfMatch
  | MarkedMatch
  | RouteTableMatch
  | {
      type: "fileConvention";
      filePattern: string; // glob
      exportNames: string[];
      /**
       * What every unit is read with beyond its function and name, when
       * the pack's own terminals and input mapping do not fit it: a
       * Next.js app-router handler returns a response where a pages
       * handler writes to the response object it is handed.
       */
      unit?: Pick<UnitSpec, "terminals" | "inputMapping">;
      /** Set when the file's function runs in front of routes and serves none itself. */
      runsInFrontOf?: FileMiddleware;
    }
  | {
      /**
       * A method call on a client built from a contract, as ts-rest's
       * `initClient(contract)` builds one. Each such call makes the
       * function it is written in a `client` unit. The call's method and
       * path are the ones the contract lists for the method being
       * called, which the TypeScript adapter reads through the pack's
       * `contractReading` when the binding says `fromClientMethod`. A
       * library whose calls state their own method and URL declares
       * them with `httpRequests` from `@suss/recognize` instead.
       */
      type: "clientCall";
      /** The module the client's builder comes from: `@ts-rest/core`. */
      importModule: string;
      /** The builder's export: `initClient`. A call on the export itself counts too. */
      importName: string;
    }
  | {
      /**
       * A constructor or factory call whose config object contains a
       * two-level resolver map, the usual way to write a code-first GraphQL
       * server. Outer keys are type names and inner keys are field names:
       *
       * ```ts
       * new ApolloServer({ typeDefs, resolvers: { Query: { users: async () => {...} } } });
       * ```
       *
       * Each inner function becomes one unit bound as
       * `graphql-resolver(typeName, fieldName)`. Both `new Ctor(cfg)` and
       * `ctor(cfg)` match, since Apollo's standalone server uses `new` and
       * yoga uses a bare call.
       */
      type: "resolverMap";
      importModule: string;
      importName: string;
      /**
       * The config property that contains the resolver map. The key belongs
       * to the library, so the adapter has no default. Apollo, yoga and
       * graphql-tools all use `"resolvers"`.
       */
      mapProperty: string;
      /**
       * Types whose fields are not discovered as resolvers, such as
       * `Subscription`. Leave it unset to discover every type.
       */
      excludeTypes?: string[];
    }
  | {
      /**
       * A consumer-side GraphQL hook call, the way Apollo Client and urql
       * are normally used. Each call to a listed hook becomes a `client`
       * unit bound as `graphql-operation(operationType, operationName?)`.
       *
       * The document can be an inline `gql` template, a const in this
       * module or an imported one, a `.graphql` or `.gql` file import, or a
       * `TypedDocumentNode` from graphql-codegen. When the body cannot be
       * read, the operation header comes from the `TypedDocumentNode` type
       * arguments. A document that still cannot be resolved is kept on the
       * summary as `metadata.graphql.unresolvedDocument`, so the boundary
       * stays.
       */
      type: "graphqlHookCall";
      importModule: string;
      /**
       * Hooks on that import, each with the operation type it performs
       * (`useQuery` performs a query). The type is used when the document's
       * header cannot be read. A matched call is a `client` unit unless the
       * enclosing `DiscoveryPattern.kind` says otherwise.
       */
      hooks: Array<{
        hookName: string;
        operationType: "query" | "mutation" | "subscription";
      }>;
      /** Where a call passes a client of its own instead of the app's: the options argument and the option. */
      clientOption?: { argument: number; property: string };
    }
  | {
      /**
       * An imperative Apollo Client call: `client.query({ query })`,
       * `client.mutate({ mutation })` or `client.subscribe({ query })`. The
       * document is on a config property instead of the first argument,
       * which is why this is separate from `graphqlHookCall`.
       *
       * Discovery fires only when the named constructor (usually
       * `ApolloClient`) is imported, since otherwise any object with a
       * `query` method would match. Each `methods` entry gives the method,
       * the config property with the document on it, and the operation type
       * to use when the document's header is anonymous. A named header takes
       * precedence.
       */
      type: "graphqlImperativeCall";
      importModule: string;
      importName: string;
      methods: Array<{
        methodName: string;
        documentKey: string;
        operationType: "query" | "mutation" | "subscription";
      }>;
    }
  | {
      /**
       * A TypeScript package's public exports, as the provider side of an
       * in-process `function-call` boundary. The adapter reads
       * `package.json`, resolves each entry point (the root `.` and any
       * sub-path in `exports`), follows barrel re-exports, and emits one
       * unit per exported function.
       *
       * Each binding is keyed by package and export path, so
       * `@suss/behavioral-ir/schemas::BehavioralSummarySchema` has
       * `exportPath = ["schemas", "BehavioralSummarySchema"]`. The `types`,
       * `default` and `import` conditions are resolved, with `types`, `main`
       * and `module` as the fallback when there is no `exports` field.
       * Pattern exports (`./utils/*`) and `development` conditions are not.
       */
      type: "packageExports";
      /**
       * Absolute path to the package's `package.json`. Left out when
       * `workspaces` is set, since the workspace manifest lists the packages.
       */
      packageJsonPath?: string;
      /**
       * Apply the pattern to every package the workspace declares. Those
       * packages belong to the project, so the pack cannot list them; the
       * adapter reads the workspace manifest and applies the pattern to each.
       */
      workspaces?: true;
      /**
       * Restrict to these `exports` keys (without the leading `./`). The
       * root export is keyed `"."`. Leave it unset for every sub-path that
       * resolves.
       */
      subPaths?: string[];
      /**
       * Export names to skip, usually `["default"]` when a pack wants to
       * treat default exports separately or ignore them.
       */
      excludeNames?: string[];
    }
  | {
      /**
       * The public exports of one module the project lists in `suss.json`,
       * read the way `packageExports` reads a package's entry points: one
       * unit per exported function, class methods surfaced, barrels
       * followed. Each binding is keyed `fn:<module>::<exportName>`. The
       * adapter writes these patterns from the module list, so no pack
       * declares one.
       */
      type: "moduleSurface";
      /** The module's name, as `suss.json` gives it. */
      module: string;
      /** Absolute paths of the files whose exports are the surface. */
      publicFiles: string[];
    }
  | {
      /**
       * Methods with one of `methodDecorators` on a class with one of
       * `classDecorators`, the way NestJS declares resolvers. At least one
       * method decorator has to be imported from `importModule`, so a
       * project decorator that only shares a name does not match.
       *
       * The binding comes out as `graphql-resolver(typeName, fieldName)`.
       * `typeName` comes from `methodDecoratorTypeMap` when the method
       * decorator is in it, and otherwise from the class decorator's first
       * argument (`@Resolver(() => User)` gives `"User"`). `fieldName` comes
       * from the method decorator's string or `{ name }` option, or the
       * method name.
       */
      type: "decoratedMethod";
      /**
       * The modules a decorator may be imported from. A project that wraps
       * a framework decorator and re-exports it needs its own module listed
       * too. Any one module in the list matching is enough.
       */
      importModule: string | string[];
      /**
       * Class decorators to match. The first one found on a class supplies
       * `typeName`, and the rest are fallbacks for projects with several
       * wrapper styles. A pack lists only its own framework's decorators and
       * takes a project's wrappers through its options.
       */
      classDecorators: string[];
      methodDecorators: string[];
      /**
       * Maps a method decorator to the type its field belongs to. NestJS
       * puts `@Query` on the root `Query` type whatever the class says, so an
       * entry here takes precedence over the class decorator's argument.
       *
       * When neither the map nor the class decorator gives a type, the
       * binding goes out with no type and pairs with nothing. That is safer
       * than claiming a field the schema does not have.
       */
      methodDecoratorTypeMap: Record<string, string>;
      /**
       * The decorators that make a class a type of the schema, such as
       * NestJS's `@ObjectType("Recipe")`. A string as the first argument
       * is the type's name, and without one the class's own name is.
       */
      typeDecorators?: string[];
    }
  | {
      /**
       * A NestJS-style REST controller: a class decorated with
       * `@Controller(prefix?)` and methods decorated with `@Get(subpath?)`,
       * `@Post` and so on. The method decorator's name gives the HTTP method
       * through `methodDecoratorRouteMap`. The path is the class decorator's
       * first argument joined to the method decorator's, and both are
       * optional. The binding comes out as `rest(method, path)`.
       *
       * At least one route decorator on a method has to be imported from
       * `importModule`. Class decorators match by name alone, so a project's
       * own wrapper matches once the project lists it in the pack's options.
       */
      type: "decoratedRoute";
      importModule: string | string[];
      classDecorators: string[];
      /**
       * Decorator name to HTTP method, one entry per verb decorator. The
       * value becomes the REST binding's `method`; use `"*"` for a
       * catch-all decorator such as NestJS's `@All`.
       */
      methodDecoratorRouteMap: Record<string, string>;
      /**
       * The status the framework sends when a handler returns without
       * stating one, keyed by method decorator, for the decorators whose
       * status differs from the response terminals' `defaultStatusCode`.
       * NestJS sends 201 for `@Post`.
       */
      defaultStatusCodes?: Record<string, number>;
      /**
       * A method decorator, imported from `importModule`, whose first
       * argument sets the status of every response the handler returns
       * without stating its own, NestJS's `@HttpCode(204)`. It wins over
       * `defaultStatusCodes`.
       */
      statusCodeDecorator?: string;
      /**
       * The number each of a library's own status constants is, by the
       * path of the export (`HttpStatus.NO_CONTENT`), for when the
       * library is not installed and its declaration cannot give them.
       * `importModule` says which module exports them.
       */
      statusCodeConstants?: Record<string, number>;
      /**
       * The call that puts one path in front of every route the
       * application serves, NestJS's `app.setGlobalPrefix("api")`.
       */
      globalPrefix?: GlobalPrefixCall;
      /**
       * How a route states an API version and how the application serves
       * one, NestJS's `@Controller({ version })` with
       * `app.enableVersioning()`.
       */
      versioning?: RouteVersioning;
      /**
       * Decorators, on the route's method or its class, that list a
       * status the route can respond with, such as `@nestjs/swagger`'s
       * `@ApiNotFoundResponse()`. A generated spec declares these
       * statuses because of the decorators, so a check does not expect a
       * path to produce them.
       */
      declaredStatuses?: DeclaredStatusDecorators;
      /** A decorator that makes a route redirect, NestJS's `@Redirect`. */
      redirect?: RouteRedirect;
      /**
       * A decorator, imported from `importModule`, whose first two arguments
       * set a response header name and value, NestJS's `@Header(name, value)`.
       */
      headerDecorator?: string;
      /** What the framework runs around a route, NestJS's guards and the like. */
      wrappers?: RouteWrapperForms;
    }
  | {
      /**
       * A `for-of` loop over a literal array of route specs, read as one
       * inline registration per element:
       *
       * ```ts
       * const routes = [{ method: "get", path: "/users", handler: getUsers }];
       * for (const r of routes) app[r.method](r.path, r.handler);
       * ```
       *
       * `elementShape` says which keys give the method, path and handler.
       * The loop body has to contain a call that uses the loop variable,
       * which filters out unrelated loops. The array can be inline or a
       * `const` one hop away. An array from another file is not expanded.
       */
      type: "registrationLoop";
      elementShape: {
        methodKey: string;
        pathKey: string;
        handlerKey: string;
      };
      /**
       * The routable the loop registers on. When set, the loop's body
       * must call a method on a variable constructed from one of these
       * imports, the same resolution a registration call's subject
       * gets. Without it, any loop over objects with the three keys
       * above matches, and a file that imports the library can contain
       * an unrelated one.
       */
      receiver?: {
        importModule: string;
        importNames: string[];
      };
    }
  | {
      /**
       * A helper call read as several inline registrations, with the call's
       * arguments substituted into a template for each. It covers helpers
       * like `registerCrud(app, "users", userHandlers)`, which
       * `registrationCall` cannot see.
       *
       * Each `registrations` entry is one route the helper produces.
       * `pathTemplate` and `handlerArg` use `{N}` for the call's Nth
       * argument: its value when it is a string literal, and otherwise its
       * source text with the slot marked opaque. `{N}.prop` reads `prop` from
       * the argument's resolved object. `importModule` narrows matches to a
       * helper imported from that module, for when two packages export the
       * same name.
       */
      type: "registrationTemplate";
      helperName: string;
      importModule?: string;
      /**
       * Which argument is the routable. A route the helper registers then
       * belongs to the same app as a route written beside the call, and the
       * middleware registered on that app applies to it too.
       */
      subject?: {
        argument: number;
        importModule: string;
        importNames: string[];
      };
      registrations: Array<{
        method: string;
        pathTemplate: string;
        handlerArg: string;
      }>;
    }
  | {
      /**
       * The consumer side of the package-export boundary. The adapter finds
       * imports of the listed packages, records every call site, and emits
       * one `caller` unit per enclosing function, bound as
       * `function-call { package, exportPath }` to pair with the providers
       * `packageExports` finds.
       *
       * `packages` takes exact package names, with a sub-path where needed,
       * such as `"@suss/behavioral-ir/schemas"`. Named and default imports
       * are tracked. Namespace imports (`import * as X`) are not yet. When a
       * file in the consumer's repo re-exports the package and another file
       * imports it from there, the unit binds to that intermediate file.
       */
      type: "packageImport";
      /** Left out when `workspaces` is set. */
      packages?: string[];
      /**
       * Track imports of every package the workspace declares. A file
       * inside one workspace package importing another is the consumer
       * side of the package-export boundary, whichever two they are.
       */
      workspaces?: true;
    }
  | CallbackArgumentMatch
  | TestCasesMatch;

/**
 * Exports of the file by name. With `names` alone, the TypeScript adapter
 * reads the pattern itself, as it always has. Any other field makes it a
 * declared pattern every adapter reads through the module ops.
 */
export interface NamedExportMatch {
  type: "namedExport";
  /** The export names to take, `["loader", "action"]` for React Router. */
  names?: string[];
  /** A regular expression the export name has to match, when `names` is not given: `^[A-Z]`. */
  pattern?: string;
  /** File globs whose exports are not units, such as story and test files. */
  skipFiles?: string[];
  /** Only a function one of whose returned values is written in this form: `element` for JSX. */
  bodyEndsIn?: "element";
  /** The members of the exported object that are units, each with the unit it is. */
  members?: MemberPick;
}

/**
 * A function a call hands to a library, when that call is the function's
 * only mention: `createRoot(el).render(<App />)` or
 * `addEventListener("fetch", handle)`. Every adapter reads it through the
 * module ops, over the calls the module body runs outside every function,
 * or over every call the file writes when `in` says `file`.
 */
export interface RegisteredFunctionMatch {
  type: "registeredFunction";
  /** What makes the call: the callee itself when `method` is unset, else the receiver `method` is called on. */
  start: ReceiverOrigin;
  method?: string;
  /** The argument that states the function. `through: "element"` follows a JSX element to the component its tag renders. */
  handler: { at: number; through?: "element" };
  /** The argument that states the unit's name as a literal, with the names it can state and the unit each one is. */
  nameAt?: { at: number } & MemberPick;
  /** Which calls are read: the module body's, which is the default, or every call in the file, since an app often boots inside a function. */
  in?: CallScope;
}

/**
 * A function written under a decorator a library gives as a method of
 * something it made: `@app.middleware("http")` on a FastAPI app, or
 * `@app.before_request` on a Flask one. Every adapter reads it through
 * the module ops' `decorated()`, so a function written inside another
 * function or a class counts. The unit is the function, under the name
 * it is declared with, once for each decorator the pattern takes. A class
 * under the decorator gives none, since a unit is read off a function.
 */
export interface DecoratedMatch {
  type: "decorated";
  /**
   * What made the value the decorator's method is called on, asked of
   * the call that value was written as: `FastAPI()` for `app` after `app
   * = FastAPI()`.
   */
  on: ReceiverOrigin;
  /** The decorator's method names, each with the unit the function under it is. */
  named: Readonly<Record<string, DecoratedUnitSpec>>;
}

/** A unit a `decorated` pattern builds, which takes the name of the function it is on. */
export type DecoratedUnitSpec = Omit<UnitSpec, "name">;

/**
 * The functions a deploy manifest beside the project says the platform
 * calls in a file. The pack reads the manifest, since reading a file is
 * the pack's business, and the adapter finds each function by the path
 * of names the manifest spells.
 */
export interface ManifestMatch {
  type: "manifest";
  entries: (filePath: string) => ManifestEntry[];
  /** Every function the manifests over these files say the platform calls in this language, so a run can report the ones it has no summary for. */
  functions?: (files: readonly string[]) => ManifestFunction[];
}

/** One function a manifest says the platform calls, whether or not the code has it. */
export interface ManifestFunction {
  /** The manifest, absolute, and the line that declares the function. */
  manifest: string;
  line?: number;
  /** As the manifest writes it, `src/orders.handler`. */
  written: string;
  /** Each file it could be in, absolute and with no extension. */
  modules: readonly string[];
  /** The units its entry builds. */
  units: UnitSpec[];
}

export interface ManifestEntry {
  /** The export, then each member inside it: `["handler"]`, or `["Reports", "Nightly"]` for a Ruby class in a module. */
  path: readonly string[];
  /** A method of the value at `path`, when the manifest gives one: `run`, singleton for a Ruby class method. */
  member?: ModuleMemberName;
  /** The units to build on the function. One function can be several deployed units. */
  units: UnitSpec[];
}

/**
 * A class the file exports whose ancestry reaches one of the library
 * bases, or a Ruby class written inside a module, as `module Billing;
 * class Nightly` writes one. Its methods of one kind are the units, each
 * named `Class.method`, with a Ruby class under its full name. A call in
 * the class body that `calls` lists declares a unit too, named by the
 * class and the call's argument, as graphql-ruby's `field :user_name`
 * declares the field `userName` on its type.
 */
export interface SubclassOfMatch {
  type: "subclassOf";
  inherits: readonly Inherits[];
  /** Which members are units: instance methods or class methods, all of them, the listed names, or the names a pattern matches. */
  members: {
    kind: "instance" | "singleton";
    names?: string[];
    pattern?: string;
  };
  /** Calls in the class body that each declare a unit by naming it, by the name the call is written under. */
  calls?: Readonly<Record<string, NamingCall>>;
  /** The class's part of a unit's name: what a class-body call gives it, else its own name with a suffix taken off. */
  className?: { readonly call?: string; readonly suffixRemoved?: string };
  /** Classes that are bases, not units: `Types::BaseObject`. */
  skipClasses?: readonly string[];
}

/** A call in a class body that declares a unit by naming it. */
export interface NamingCall {
  readonly name: { readonly at: number };
  /** How the library turns a name into the unit's: snake case to camel case unless a keyword says otherwise. */
  readonly naming?: {
    readonly camel: { readonly keyword: string; readonly default: boolean };
  };
  /** What the unit runs, the first pick the call writes winning. */
  readonly runs: readonly RunsPick[];
}

export type RunsPick =
  /** The class's method of the unit's name, or of the name a keyword gives, found through its project ancestry. */
  | { readonly method: "named" | { readonly keyword: string } }
  /** Another class's method: the class a keyword refers to, as `mutation: Mutations::Approve` runs its `resolve`. */
  | { readonly classAt: { readonly keyword: string }; readonly method: string };

/**
 * A directive at module scope makes every exported function a unit; at
 * function scope it makes that function one, exported or not. Only
 * TypeScript writes a directive, so the pattern finds nothing elsewhere.
 * Each unit is bound as a call of its module under the unit's name,
 * since the framework exposes a marked function by that name.
 */
export interface MarkedMatch {
  type: "marked";
  /** The directive, `use server`. */
  word: string;
  scopes: readonly ("module" | "function")[];
  /**
   * How a marked function is named, the first rule that gives a name
   * winning: the variable or property it is assigned to, or a count of
   * the functions so named in the file, written `countedAs#0`.
   */
  name: readonly ("assignedName" | "countInFile")[];
  countedAs: string;
  /**
   * What every unit is read with beyond its function and name, when the
   * pack's own terminals and input mapping do not fit it: a server action
   * returns a value where a route handler sends a response.
   */
  unit?: Pick<UnitSpec, "terminals" | "inputMapping">;
}

/**
 * A function in a file of its own that the framework runs in front of
 * the routes in a directory beside that file, as Next.js runs
 * `middleware.ts` in front of everything under `app` and `pages`. No code
 * registers it. The adapter puts it on each file route its matcher
 * covers, and a response it sends becomes one of the route's own.
 */
export interface FileMiddleware {
  /** The names `filePattern` matches, in the order the framework looks for them. */
  files: readonly string[];
  /** The directories the routes are in. The file counts only beside one of them. */
  directories: readonly string[];
  /**
   * Where the file states the paths it runs for, as path-to-regexp
   * patterns: the export, and its property. A file that states none runs
   * in front of every route.
   */
  matcher: { export: string; property: string };
  /**
   * What the function reads the request's path from, as properties of its
   * first parameter: `nextUrl.pathname` and `url` for Next.js. A test of
   * one decides whether an outcome happens on a given route.
   */
  requestPath: readonly string[];
  /** The versions of the framework that run the function and send what it returns. */
  versions: LibraryVersions;
}

/**
 * The versions of a library that a rule was checked against. Only
 * `libraryWrappers` compares them with the version a project uses.
 */
export interface LibraryVersions {
  library: string;
  /** As a version range, `>=4.0.0 <6.0.0`. */
  versions: string;
}

/**
 * A module whose entry export says which unit the module is about, and
 * whose other exports each give that unit one set of inputs: a Storybook
 * file's default export says which component its stories render, and
 * each named export is a story. Only an export that comes to an object
 * counts. Every adapter reads it through the module ops. A member has
 * no function of its own, so the match never builds a unit, and a pack
 * cannot list it in `discovery`.
 */
export interface EntryObjectMatch {
  type: "entryObject";
  /** The entry's export name, `default`. */
  entry: string;
  /** The entry's property that says which unit, `component`. A module whose entry lacks it gives nothing. */
  target: string;
  /** The property the entry and each member write inputs under, `args`. A member's own input replaces the entry's under the same key. */
  inputs: string;
}

/** What an entry object match finds in one module. */
export interface EntryObject {
  readonly entry: ValueOps;
  readonly target: ValueOps;
  /** Every other export that comes to an object, in the order the module exports them. */
  readonly members: readonly EntryMember[];
}

export interface EntryMember {
  readonly name: string;
  readonly line: number | null;
  readonly value: ValueOps;
  /** The entry's inputs, then the member's own: each key once, at its first place, with the last value. A key nothing settles is left out. */
  readonly inputs: readonly {
    readonly key: string;
    readonly value: ValueOps;
  }[];
}

/** The members a pattern takes from a value, by name, each with the unit it is. */
export interface MemberPick {
  named: Readonly<Record<string, UnitSpec>>;
}

/** A unit a declared pattern builds on a function it finds: everything but the function. */
export type UnitSpec = Omit<DiscoveredCustomUnit, "func">;

/**
 * A pattern every adapter reads through the module ops, as a Python or
 * Ruby pack lists it beside its own route patterns. A TypeScript pack
 * lists the same match in `discovery`.
 */
export interface DeclaredDiscoveryPattern {
  /** The unit kind for a unit the match builds without a spec of its own. */
  kind: string;
  match: DeclaredDiscoveryMatch;
}

/**
 * The routes a table in one file declares, as `@suss/recognize` composes
 * them: one unit per route on the function its handler settles to, and
 * one per entry that could not be read, saying why. Only a table whose
 * handlers are values, such as React Router's, builds units this way;
 * Rails reads its table from the controllers' side.
 */
export interface RouteTableMatch {
  type: "routeTable";
  table: RouteTableDeclaration;
  /** Read each handler as a JSX element and take the component its tag is. Unset takes the handler itself. */
  through?: "element";
  /**
   * The sentence a unit that claims no route says it with, by why its
   * entry could not be read. A table whose entries are found through
   * receivers says the receiver reasons too.
   */
  unread: Readonly<Record<RouteUnread, string>> &
    Readonly<Partial<Record<ReceiverUnread, string>>>;
}

/** The discovery members every adapter reads through the module ops. */
export type DeclaredDiscoveryMatch =
  | NamedExportMatch
  | RegisteredFunctionMatch
  | DecoratedMatch
  | ManifestMatch
  | SubclassOfMatch
  | MarkedMatch
  | RouteTableMatch;

const DECLARED_TYPES: ReadonlySet<DiscoveryMatch["type"]> = new Set([
  "registeredFunction",
  "decorated",
  "manifest",
  "subclassOf",
  "marked",
  "routeTable",
]);

/**
 * The match, when every adapter reads it through the module ops, or
 * null. A `namedExport` with only `names` stays with the TypeScript
 * adapter's own handler.
 */
export function declaredMatchOf(
  match: DiscoveryMatch,
): DeclaredDiscoveryMatch | null {
  if (match.type === "namedExport") {
    const declared =
      match.names === undefined ||
      match.pattern !== undefined ||
      match.skipFiles !== undefined ||
      match.bodyEndsIn !== undefined ||
      match.members !== undefined;
    return declared ? match : null;
  }
  return DECLARED_TYPES.has(match.type)
    ? (match as DeclaredDiscoveryMatch)
    : null;
}

/**
 * A function handed to a call or construction of a library export, which
 * the library then calls with work of its own. BullMQ's
 * `new Worker("emails", async (job) => {...})` is the case it was written
 * for: the processor becomes a unit, and a binding the pattern declares
 * can read its channel off the same call with `callArgument`.
 *
 * `new X(...)` and `x(...)` both match. The function is followed the way
 * any value is, so a processor written in another module and passed by
 * name is found too. A function the run cannot settle to one body, such
 * as a parameter or a file path the library loads itself, gives no unit.
 */
export interface CallbackArgumentMatch {
  type: "callbackArgument";
  importModule: string;
  importName: string;
  /** Which argument is the function. */
  callbackPosition: number;
}

/** The files a runner collects. */
export interface FileSelection {
  /** Globs the file's name has to match, `*` being any run of characters: `test_*.py`, `*_test.rb`. */
  readonly matching: readonly string[];
  /** The files `suss extract --intent` hands the pack from the PRDs, matched on whole path segments from the end. */
  readonly listed?: readonly string[];
}

/**
 * Test cases as a runner collects them, which `@suss/recognize` reads
 * through the module ops. Each case becomes a `test` unit named by its
 * titles: the classes or groups around it, outermost first, then its own.
 */
export interface TestCasesMatch {
  type: "testCases";
  files: FileSelection;
  /** Cases written as functions of the module: pytest's `def test_x`. */
  functions?: { readonly pattern: string };
  /** Cases written as methods of a class: Minitest's, pytest's `Test` classes and unittest's. */
  classes?: ClassCases;
  /** Cases and the groups around them written as calls: vitest's `describe` and `it`. */
  calls?: CallCases;
  /** What the runner calls before a case. Their calls count as the case's own. */
  before?: BeforeCase;
  skips?: SkipRules;
  /** Calls a case makes to the runner itself, which call no project code. */
  runner?: RunnerCalls;
  /** How a case replaces something before it runs, the first rule a call meets saying what it replaces. */
  mocks?: readonly MockRule[];
}

/**
 * A call that replaces something for the length of a case. A rule
 * applies when the call is one of its patchers and writes the argument
 * the rule reads as a string.
 */
export type MockRule =
  /** The object at the dotted path the call passes: `patch("orders.service.cancel")`. */
  | {
      readonly replacesModule: {
        readonly by: Patchers;
        readonly path: { readonly at: number };
      };
    }
  /**
   * The member the call names on a value it passes,
   * `patch.object(OrderService, "cancel")`, or on what it is made on,
   * `Order.stub(:cancel, 1)`, where the value is the first one the
   * receiver chain starts at, so `Order.any_instance.stubs(:cancel)`
   * replaces `cancel` on `Order`.
   */
  | {
      readonly replacesMember: {
        readonly by: Patchers;
        readonly member: { readonly at: number };
        readonly of: { readonly at: number } | "receiver";
      };
    }
  /**
   * A message expectation, RSpec's `allow(Order).to receive(:cancel)`: a
   * call of `by` made on a call of one of `targets`, passed a chain that
   * starts with a call of one of `messages`. Each symbol and keyword the
   * message is given is a member replaced on the argument at `of.at` of
   * the target call, so `receive_messages(cancel: 1, refund: 2)` replaces
   * two.
   */
  | {
      readonly replacesMessages: {
        readonly by: Patchers;
        readonly targets: readonly string[];
        readonly messages: readonly string[];
        readonly of: { readonly at: number };
      };
    }
  /** A constant the call replaces by the name it is given: `stub_const("Order", fake)`. */
  | {
      readonly replacesConstant: {
        readonly by: Patchers;
        readonly name: { readonly at: number };
      };
    }
  /**
   * A stand-in the test builds, as `instance_double(Order)` builds one.
   * It replaces the constant at `of.at` when `becomes` is called on what
   * the call gives back, as `.as_stubbed_const` makes it the constant,
   * and otherwise replaces nothing the test would reach. The call counts
   * as a mock either way.
   */
  | {
      readonly standsIn: {
        readonly by: Patchers;
        readonly of: { readonly at: number };
        readonly becomes: string;
      };
    };

/**
 * Groups and cases written as calls of the runner's functions:
 * `describe("orders", () => { it("cancels", () => ...) })`, or RSpec's
 * `describe Order do it "cancels" do ... end end`. A case is in every
 * group whose call it is written inside, through the functions passed to
 * other calls and the blocks written with them, so
 * `rows.forEach((row) => it(row, ...))` in a group is in that group. A
 * case written inside another case is none. Its title is its first
 * argument, and it runs its body. A title that is no string keeps its
 * source text and is recorded as unresolved.
 */
export interface CallCases {
  /**
   * Where the runner's functions come from: the module they are imported
   * from, under the names it exports them as, or a global whose methods
   * they are, as RSpec's `RSpec.describe`. A runner function of a global
   * written on self counts too, as a bare `describe` does.
   */
  readonly from: Imported | Global;
  /**
   * Files where the runner's functions are globals that need no import,
   * as vitest's `globals: true` makes them in `*.test.*`. A runner name
   * such a file does not bind at its top level is the runner's.
   */
  readonly globalsIn?: { readonly matching: readonly string[] };
  /**
   * Where a group's or a case's body is: the block its call is written
   * with, as Ruby writes it, or the first function passed after the
   * title. A call written with no block is then none of the runner's.
   */
  readonly body: "block" | "function";
  /** The functions that open a group, and those that open one the runner skips, such as RSpec's `xdescribe`. */
  readonly groups: CallNames;
  readonly cases: CallNames;
  /**
   * Whether a case written outside every group is one. RSpec's `it` is a
   * method of the group it is written in, so there it is not. Left out,
   * it is.
   */
  readonly topLevelCases?: boolean;
  /**
   * Groups other groups include by title, and the calls that include
   * them: RSpec's `shared_examples "x"` and `it_behaves_like "x"`. An
   * include reads the shared group's cases in its place, so each group
   * that includes it gets its own. One with a `nestedTitle` runs them in a
   * group of its own, titled that and then the include's own title.
   */
  readonly shared?: {
    readonly names: readonly string[];
    readonly includes: readonly SharedInclude[];
  };
  /** What can be written after a group's or a case's name. */
  readonly modifiers?: {
    /** `it.skip`, `describe.todo`: the case, or every case in the group, does not run. */
    readonly skip: readonly string[];
    /** `it.skipIf(c)`: called with arguments of its own, it gives back the function to call. */
    readonly takingArguments: readonly string[];
    /**
     * `it.each(rows)`: called with a table, it declares one case per row.
     * The runner fills the title in per row, so the case is read once,
     * under its title as written, which is recorded as unresolved.
     */
    readonly perRow: readonly string[];
  };
}

/** A runner's functions of one kind, and those of that kind the runner skips. */
export interface CallNames {
  readonly names: readonly string[];
  readonly skipped?: readonly string[];
}

/** A call that includes a shared group by its title, and the title it runs its cases under, if any. */
export interface SharedInclude {
  readonly method: string;
  /** `it_behaves_like "x"` runs them in a group titled `behaves like x`. */
  readonly nestedTitle?: string;
}

/** Which calls patch: calls from one of the origins, or a method called on a parameter a fixture hands the function. */
export interface Patchers {
  readonly from?: readonly ReceiverOrigin[];
  /** `mocker.patch` on a function that takes `mocker`. */
  readonly handed?: readonly {
    readonly parameter: string;
    readonly methods: readonly string[];
  }[];
  /** A call of one of these methods, whatever it is made on: Minitest's `stub`, mocha's `stubs`. */
  readonly methods?: readonly string[];
}

/** What marks a case as one the runner does not run, or runs expecting it to fail. */
export interface SkipRules {
  /**
   * A decorator from one of the origins on the case or a class around it,
   * or among the markers `variable` lists in the module or such a class:
   * `@pytest.mark.skip`, `pytestmark = [pytest.mark.skip]`.
   */
  readonly decorators?: {
    readonly origins: readonly ReceiverOrigin[];
    readonly variable?: string;
  };
  /**
   * Calls on self that stop a case where they run: Minitest's `skip`. One
   * counts when the case writes it as one of its own statements, with no
   * block, and not inside another statement such as an `if`. For a case
   * written as a call, one in the block of a `before.calls` call of a
   * group around it counts too.
   */
  readonly statements?: readonly string[];
  /**
   * Metadata a group or a case is given that marks it as not run: a
   * symbol argument, `it "x", :skip`, or a keyword whose value is written
   * as anything but false or nil, `skip: "not yet"`.
   */
  readonly metadata?: readonly string[];
}

export interface ClassCases {
  /** A class collected by its ancestry, when it reaches any one of these. */
  readonly inherits?: readonly Inherits[];
  /** A class collected by its name, whatever it extends: `^Test`. */
  readonly named?: string;
  /**
   * Whether a class written inside a collected class is read too, its
   * name another title. The module's own classes are then the ones it
   * declares at its top level.
   */
  readonly nested?: boolean;
  readonly methods: { readonly pattern: string };
}

/** What a runner calls before each case, in the order it calls them. */
export interface BeforeCase {
  /**
   * Calls written on self in the body of the case's class whose block
   * runs before every case of the class: Minitest's `setup do`. For a
   * case written as a call, those written as statements of each group
   * around it, from the outermost in: RSpec's `before do` and `let!`.
   */
  readonly calls?: readonly string[];
  /**
   * Methods the runner calls before a case. A list names methods the
   * case's own class writes, which run with the `calls` blocks in the
   * order the class writes them all, as Minitest runs `setup`. Otherwise
   * they are methods of each class around the case, from the outermost
   * in: a class collected by its ancestry runs the `byAncestry` ones, and
   * any other the `byName` ones, and a method the class does not write is
   * looked for on the project classes it extends.
   */
  readonly methods?:
    | readonly string[]
    | {
        readonly byName: readonly string[];
        readonly byAncestry: readonly string[];
      };
  /** Functions of the case's module: before every case, and before a case written as a function. */
  readonly module?: {
    readonly always: readonly string[];
    readonly forFunctions: readonly string[];
  };
}

/** Calls on self that go to the runner: assertions, and the runner's own `skip`. */
export interface RunnerCalls {
  /** What the method's name starts with: `assert`, `refute`. */
  readonly prefixes?: readonly string[];
  /** Whole method names: `skip`. */
  readonly names?: readonly string[];
  /**
   * Whether a call made on what one of these gives back is the runner's
   * too, however long the chain, as `to` is in `expect(x).to eq(y)`. The
   * chain is read as the source writes it, so one that starts from a name
   * counts by the name's own spelling.
   */
  readonly chains?: boolean;
}

export type BindingExtraction = {
  method:
    | {
        type: "fromRegistration";
        position: "methodName" | number;
        /**
         * Registrations whose recorded method is something other than their
         * own name uppercased, the way `.all` registers every method and is
         * recorded as `"*"`. Anything missing from the map is recorded as
         * its own name uppercased.
         */
        nameMap?: Record<string, string>;
      }
    | { type: "fromExportName" }
    | { type: "fromContract" }
    | { type: "fromClientMethod" }
    | {
        type: "fromArgumentProperty";
        position: number;
        property: string;
        default?: string;
      }
    | { type: "literal"; value: string };
  path: /**
   * The path is the argument at this position, so `app.get(USERS, h)`
   * gives the string `USERS` was written as.
   */
    | { type: "fromArgument"; position: number }
    | {
        // The path is on a property of the argument at `position`, the way a
        // route object built by createRoute stores its path.
        type: "fromArgumentProperty";
        position: number;
        property: string;
      }
    | {
        /**
         * The route path comes from where the file is on disk, the way
         * Next.js and React Router describe routes. The pack gives the
         * framework's filename convention, and the adapter applies it.
         *
         * `app/api/orders/[id]/route.ts` under `{ root: "app",
         * dropBasenames: ["route"], dynamic: "brackets" }` comes out as
         * `/api/orders/{id}`, which pairs with an Express provider
         * writing `/api/orders/:id`.
         */
        type: "fromFilename";
        /**
         * Where a route path starts. The directories below it become the
         * path, and everything above it belongs to the project's own layout
         * and gets dropped.
         */
        root: string;
        /**
         * Filenames that say what kind of file it is rather than adding a
         * path segment: `route`, `page`, `index`, `_index`.
         */
        dropBasenames?: string[];
        /**
         * How the framework writes a parameter in a filename. Next.js
         * uses `[id]`, React Router uses `$id`.
         */
        dynamic?: "brackets" | "dollarPrefix";
        /**
         * Whether a directory in parentheses organises files without
         * appearing in the URL, as `app/(marketing)/about` does.
         */
        dropParenthesized?: boolean;
        /**
         * Whether one filename contains the whole path with dots between the
         * segments, the way `routes/orders.$id.tsx` does.
         */
        flat?: boolean;
      }
    | { type: "fromContract" }
    | { type: "fromClientMethod" };
};

/**
 * Where a declared channel's spelling comes from.
 *
 * `decoratorArgument` reads the argument off the same decorator the
 * match selected the handler by, so `@EventPattern("order.placed")`
 * gives "order.placed". `callArgument` reads an argument of the call a
 * `callbackArgument` match found the function in, so
 * `new Worker("emails", fn)` gives "emails". `literal` is for a wire
 * whose channel the library fixes. `unstated` means the wire is known
 * and the channel is not, and it pairs the same as a null channel.
 */
export type ChannelSource =
  | { from: "decoratorArgument"; position: number }
  | { from: "callArgument"; position: number }
  | { from: "literal"; value: string }
  | { from: "unstated" };

/**
 * A binding the pattern states outright, for a boundary the match
 * cannot read from the source. `bindingExtraction` only covers REST, so
 * a declarative pack for a queue or a topic states its binding here
 * instead of writing a callback. The fields are the ones a
 * `DiscoveredCustomUnit` returns. Only the message bus is supported.
 */
export type DeclaredBinding = {
  semantics: "message-bus";
  messageBus: MessageBusSemantics["messageBus"];
  channel: ChannelSource;
  /**
   * How the broker reads a wildcard in a handler's channel, for a broker
   * that has them. A summary gets it only when its channel has one.
   */
  wildcards?: NonNullable<MessageBusMetadata["wildcards"]>;
};

/**
 * How a framework takes a function that runs around a handler rather
 * than as one. Middleware and an error handler are registered through
 * a method on the routable, `app.use(fn)` or `app.onError(fn)`. A
 * validation hook is handed to the routable's constructor instead,
 * `new OpenAPIHono({ defaultHook })`, and runs for every route on it.
 */
export type WrapperRegistration =
  | WrapperMethodRegistration
  | WrapperOptionRegistration;

/** What every wrapper registration says about the function it registers. */
export interface WrapperFunctionShape {
  /**
   * Parameter position of the continuation inside the wrapper, the one
   * it calls to hand control on. Absent when the wrapper never
   * continues, which is how an error handler that always responds is
   * written.
   */
  continuationParam?: number;
  /**
   * Parameter position that receives what the wrapped unit threw. A
   * wrapper that declares one runs only when the wrapped unit's path
   * ended by throwing, which is a fact about how the framework invokes
   * it rather than anything its body says. Absent means the wrapper
   * runs on the ordinary path.
   */
  throwParam?: number;
  /**
   * The method of the error that gives the response the framework sends
   * for it, `getResponse` in Hono. A path of an error handler that
   * returns its result changes nothing about what's sent.
   */
  ownResponseMethod?: string;
  /**
   * Parameter position that receives a value the framework worked out
   * before calling the wrapper, the outcome of validating the request
   * for a hook. The pack's terminals read one parameter further along
   * from there, as they do past `throwParam`, and nothing else changes:
   * the wrapper still runs on the ordinary path.
   */
  resultParam?: number;
  /** Set when what the wrapper returns decides whether the request goes on. */
  returnDecides?: ReturnDecides;
}

/**
 * A wrapper whose returned value decides whether the request goes on, as
 * a NestJS guard's `canActivate` does. It goes on for a value that counts
 * as true, or for a promise of one.
 */
export interface ReturnDecides {
  /** What the framework sends for any other value. */
  refusal: WrapperRefusal;
  /** Library functions that hand the framework their last argument as the value, rxjs's `of`. */
  valueGivenBy: { module: string; name: string }[];
}

/** What a framework sends in place of a handler when a wrapper turns the request away. */
export type WrapperRefusal = Pick<
  LibraryRefusal,
  "status" | "raises" | "statusFields"
>;

/** A wrapper registered through a method on the routable. */
export interface WrapperMethodRegistration extends WrapperFunctionShape {
  /** Method name that registers a wrapper, e.g. "use" or "onError". */
  method: string;
  /** Argument position of the wrapper function. */
  targetPosition: number;
  /**
   * Argument position of a path pattern narrowing which routes the
   * wrapper runs for, when the method takes one. Absent means the
   * wrapper runs for every route on the subject.
   */
  scopePosition?: number;
  /**
   * Only match a registered function declared with exactly this many
   * parameters. Express tells its error handlers apart from its
   * middleware by arity alone, both being `app.use(fn)`.
   */
  arity?: number;
  /**
   * The call takes an optional path and then any number of functions,
   * as `use(path?, ...handlers)` does in Express and Hono. Every function
   * among the arguments is registered, in order. A router among them is a
   * mount, which `DiscoveryPattern.mount` reads.
   *
   * A path written first narrows them. In Express it covers everything
   * under it too. In Hono it covers the routes it matches, and `/orders/*`
   * covers the ones under `/orders`. `true`, which packs before 0.42.5
   * have, means `everythingBelow`.
   */
  variadic?: true | { pathCovers: "everythingBelow" | "whatItMatches" };
  /**
   * Whether the line a wrapper is registered on decides which routes it
   * runs for. With `inOrder`, as in Express, one that runs on the
   * ordinary path runs for a route registered after it, and an error
   * handler for a route registered before it, on the route's own routable
   * or, past the call that mounts it, on a parent. With
   * `whereverWritten`, it runs for every route on the routable. Check it
   * against the running framework, with a route before the wrapper and one
   * after it. Without it, suss takes the wrapper to be `whereverWritten`.
   */
  runs?: "inOrder" | "whereverWritten";
  /** What packs before 0.42.5 have for `runs: "inOrder"`. */
  inStackOrder?: true;
  /**
   * Set when the call says which event the function runs on. The event
   * decides how the function is read, and the function runs for every
   * route on the routable and on what it mounts, wherever it's written.
   */
  events?: HookEvents;
}

/**
 * The events a call such as Fastify's `addHook("preHandler", fn)` takes.
 * When suss can't read the event or follow the function, and it may
 * change the response, each route it runs for gets a gap and the run
 * lists the call among what it didn't read.
 */
export interface HookEvents {
  /** Argument position of the event's name. */
  eventPosition: number;
  /**
   * How to read the function for each event, in the order the events
   * happen, with the event's name as `option`. A call for any other
   * event has nothing to do with a route, so it is left out.
   */
  hooks: readonly RouteHook[];
}

/**
 * A call on the application object that puts one path in front of
 * every route, with the path as its first argument. The adapter reads
 * it in whichever file makes it, and applies the prefix to every route
 * the pattern finds when all such calls in the run agree on it.
 */
export interface GlobalPrefixCall {
  /** The method on the application object, NestJS's `setGlobalPrefix`. */
  method: string;
  /**
   * How the application object is made: `NestFactory.create(...)`, where
   * `NestFactory` is imported from `@nestjs/core`. A call on anything
   * else is not read, including a parameter some caller passes anything
   * else to.
   */
  application: { importModule: string; importName: string; factory: string };
  /**
   * The routes the prefix leaves out, listed under `option` on the
   * object the call takes second. An entry is a path, or an object with
   * the path under `pathKey` and the method under `methodKey`, written
   * as a member of the library's method enum. `methods` maps each
   * member's number to its verb, with `*` for every verb.
   */
  exclude?: {
    option: string;
    pathKey: string;
    methodKey: string;
    methods: Record<number, string>;
  };
}

/** Decorators that list a status a route can respond with. */
export interface DeclaredStatusDecorators {
  /** The modules the decorators are imported from. */
  importModule: string | string[];
  /**
   * The status each decorator declares, or null for one that reads the
   * status from `statusKey` in its options object, `@ApiResponse({ status })`.
   */
  decorators: Readonly<Record<string, number | null>>;
  statusKey: string;
}

/**
 * Where an application puts the version a route serves. `path` puts it
 * in the URL as a segment. `outsidePath` reads it from somewhere else
 * in the request, such as a header, so every version of a route shares
 * one path.
 */
export type VersionPlacement = "path" | "outsidePath";

/**
 * API versions on decorated routes. A route serves the versions its own
 * method decorator states, or else the ones its class decorator's
 * options state, or else the application's default. The application
 * ignores every version until a call on it turns versioning on.
 */
export interface RouteVersioning {
  /** The key in the class decorator's options object, NestJS's `version`. */
  option: string;
  /** A method decorator imported from `importModule` that sets one route's version, NestJS's `Version`. */
  decorator: string;
  /** The export from `importModule` that means every version, NestJS's `VERSION_NEUTRAL`. */
  neutral: string;
  /** The call on the application that turns versioning on, NestJS's `enableVersioning`. */
  call: Pick<GlobalPrefixCall, "method" | "application">;
  /** The key in the call's options that says the placement. */
  typeKey: string;
  /**
   * The placement each of the library's constants means, by the path of
   * the export (`VersioningType.URI`), and by the number the constant is
   * equal to when the library is installed.
   */
  types: Readonly<Record<string, VersionPlacement>>;
  typeNumbers: Readonly<Record<number, VersionPlacement>>;
  /** The placement when the call takes no options at all. */
  defaultType: VersionPlacement;
  /**
   * The key for the text put before a version in the path, and the text
   * when the options leave it out. `false` there means no text at all.
   */
  pathPrefix: { key: string; default: string };
  /** The key for the versions a route that states none serves. */
  defaultVersionKey: string;
}

/**
 * What a framework runs around a decorated route besides its handler:
 * NestJS's middleware, guards, interceptors, pipes and exception
 * filters. Any of them may respond in the handler's place, and nothing in
 * the handler's body says so.
 */
export interface RouteWrapperForms {
  /** In the order they run. The middleware runs before all of them. */
  forms: RouteWrapperForm[];
  /** How the application is made, as for a global prefix, and the method that looks up something it built. */
  application: GlobalPrefixCall["application"] & { lookup: string };
  /** How a module registers one for every route, `{ provide: APP_GUARD, useClass: RolesGuard }`. */
  provider: {
    /** The module that exports the tokens. */
    importModule: string;
    tokenKey: string;
    /** The keys whose value is what gets registered. */
    valueKeys: string[];
  };
  middleware: RouteMiddlewareForm;
}

/** One kind of thing a framework runs around a route. */
export interface RouteWrapperForm {
  /** What a reader calls one, "guard". */
  what: string;
  /**
   * When it runs. `before` may respond and stop the request there,
   * `around` may also change what the handler sends, and `onThrow` runs
   * only after something threw, as an exception filter does.
   */
  runs: "before" | "around" | "onThrow";
  /** The decorator that lists them on a method or a class, NestJS's `UseGuards`. */
  decorator: string;
  /** The method on the application that registers them for every route, NestJS's `useGlobalGuards`. */
  applicationMethod: string;
  /** The provider token that registers one for every route, NestJS's `APP_GUARD`. */
  token: string;
  /** The decorator on its class that lists the errors it takes, NestJS's `Catch`. Without one it takes any. */
  catchesDecorator?: string;
  /**
   * Set for one that runs on the handler's parameters, as a pipe does. A
   * parameter's own decorator lists them too, `@Param("id", ParseIntPipe)`.
   */
  onParameters?: {
    /** The library's parameter decorators whose value goes through it. So does the value of any other package's or a project's own. */
    on: string[];
    /** Its others, `Req` for one. */
    notOn: string[];
    /**
     * The role of the parameter each decorator in `on` fills, `pathParams`
     * for NestJS's `Param`. With it, what the wrapper sends says which
     * parts of the request it was sent for.
     */
    roles?: Readonly<Record<string, string>>;
    checksClass?: ClassCheck;
  };
  /**
   * The method the framework calls on one, `canActivate` for a guard, and
   * how it works. suss reads that method where the project wrote it. A
   * form without this leaves a gap on the route for each of the project's.
   */
  method?: WrapperMethodShape;
}

/** A method the framework calls on a wrapper, and what suss doesn't read of one that asks for more than the request. */
export interface WrapperMethodShape extends WrapperFunctionShape {
  name: string;
  /**
   * The method that gives it the response object, `getResponse`. suss
   * doesn't read what is sent through that, so the route keeps its gap.
   */
  responseFrom: string;
  /**
   * The methods that give it the route it runs for. It may let some
   * routes through because of their decorators, which suss doesn't read,
   * so what it sends is in doubt.
   */
  routeFrom: string[];
}

/**
 * The library's own that checks a value against the rules on a class, the
 * one the parameter's type says: NestJS's `ValidationPipe`. It lets any
 * other value through.
 */
export interface ClassCheck {
  /** Its export, from the module the framework's decorators come from. */
  name: string;
  /** The parameter decorators whose value it checks. */
  on: string[];
  /** The packages whose decorators put a rule on a field, class-validator's `IsString`. */
  rulesFrom: string[];
  /**
   * Decorators that put none on it: every one a package has, or the ones
   * in `names`. A decorator from anywhere else may be a rule, so what the
   * check sends for a class with only that one is low confidence.
   */
  noRulesFrom: { module: string; names?: string[] }[];
  /** Functions that make a class with the rules of the classes they take, `PartialType(CreateCatDto)`. */
  copyRules: { modules: string[]; names: string[] };
  /**
   * The options that turn some values away for a class without rules too.
   * Each entry is options that do so together, such as `whitelist` and
   * `forbidNonWhitelisted`.
   */
  evenWithoutRules: ArgumentPlace[][];
  /** The options that make it check other values as well. suss doesn't read what it does with one of these. */
  checksMoreWith: ArgumentPlace[];
}

/** How a module puts middleware in front of routes, `consumer.apply(log).exclude("health").forRoutes(CatsController)`. */
export interface RouteMiddlewareForm {
  /** What a reader calls one, "middleware". */
  what: string;
  /** The method that lists the middleware, NestJS's `apply`. */
  registers: string;
  /**
   * The method that lists what it covers: a controller, a path that also
   * covers everything under it, or an object with one path and its method.
   */
  covers: string;
  /** The method that lists the routes to leave out. */
  leavesOut: string;
  pathKey: string;
  methodKey: string;
  /** Where an object gives its version. One without a version covers the unversioned routes and the ones at the default version. */
  versionKey: string;
  /** The verb each member of the library's method enum means, by its number, with `*` for every verb. */
  methods: Record<number, string>;
  onApplication: ApplicationMiddlewareForm;
}

/**
 * How the application itself takes middleware, NestJS's
 * `app.use(path?, ...middleware)`. It runs before what a module puts in
 * front of routes. A path covers what is under it, and it is the whole
 * path of a request, with the global prefix.
 */
export interface ApplicationMiddlewareForm {
  method: string;
  /**
   * The methods that give back the application or the server under it,
   * which takes middleware the same way, `app.getHttpAdapter().use(log)`.
   */
  passedOnBy: string[];
  /** The types code declares for an application it didn't make itself, NestJS's `INestApplication`. */
  types: Pick<Typed, "importedFrom" | "named">;
  /** The number of parameters that makes a function an error handler in place of middleware. None of these gets what a route throws, since the framework responds to that. */
  errorHandlerParameters: number;
}

/**
 * A decorator that makes a route redirect whatever its handler returns,
 * NestJS's `@Redirect("/docs", 301)`. A handler that returns an object
 * with `statusKey` in it sends that status instead.
 */
export interface RouteRedirect {
  decorator: string;
  /** Which of the decorator's arguments is the status, from 0. */
  statusPosition: number;
  /** The status when neither gives one. */
  defaultStatus: number;
  statusKey: string;
}

/** A wrapper handed to the routable's constructor as an option. */
export interface WrapperOptionRegistration extends WrapperFunctionShape {
  /** The option the wrapper is under, e.g. "defaultHook". */
  constructorOption: string;
  /** Argument position of the options object in the constructor call. */
  targetPosition: number;
}

/**
 * An object among a registration call's arguments that sets what the
 * route does, as Fastify's `app.route({ method, url, handler })` and
 * `app.get(url, { preHandler }, handler)` do.
 *
 * `method` and `path` are for a call whose object states the whole route.
 * A call that leaves them out states its route through the pattern's
 * `bindingExtraction`, and its object only adds to it.
 */
export interface RouteOptions {
  /** Argument position of the object. */
  position: number;
  /**
   * The keys that lead to the handler when it isn't the call's last
   * argument: `["handler"]`, or `["options", "handler"]` for one inside
   * another object.
   */
  handler: readonly string[];
  /** The key for the method, or for a list of them. */
  method?: string;
  /** The keys the path can be under, in the order the library looks for them. */
  path?: readonly string[];
  /** The functions that run around the handler, in the order they run. */
  hooks: readonly RouteHook[];
}

/** One option that takes a function, or a list of them, to run around a route's handler. */
export interface RouteHook {
  /** The key it is under, e.g. "preHandler". */
  option: string;
  /** Parameter position of the callback it hands control on with. */
  continuationParam: number;
  /**
   * How to read the hook's body, in place of the pack's own terminals.
   * What a hook returns is not a response, so a pack leaves that out.
   */
  terminals: TerminalPattern[];
  /**
   * The parameters a plugin can add methods to, each with the methods
   * the framework defines on it. A hook that calls any other method on
   * one, or passes it to a function suss can't follow, may end the
   * request there, so each route it runs for gets a gap.
   */
  values?: readonly HookValue[];
}

export interface HookValue {
  /** Parameter position in the hook. */
  parameter: number;
  methods: readonly string[];
}

export interface DiscoveryPattern {
  /** The kind of code unit this discovers: "handler", "loader", "action", "component", etc. */
  kind: string;
  match: DiscoveryMatch;
  bindingExtraction?: BindingExtraction;
  /** A binding the pattern states outright. See `DeclaredBinding`. */
  binding?: DeclaredBinding;
  /**
   * How the routable this pattern discovers (Express's `Router()`, Hono's
   * `new Hono()`) is mounted on another under a path prefix, as in
   * `app.use(prefix, router)` or `app.route(prefix, sub)`. It only applies
   * when `match.type` is `"registrationCall"`, since mount discovery uses
   * that match's `importModule` and `importName` to find the routables.
   *
   * The adapter adds the prefix to every route on the mounted value, and
   * gives a value mounted several times one route per mount. A route
   * under a prefix that doesn't come to one string gets no path.
   */
  mount?: {
    /** Method name that registers a sub-router at a prefix, e.g. "use" or "route". */
    method: string;
    /** Argument position of the prefix string. */
    prefixPosition: number;
    /** Argument position of the mounted router/sub-app value. */
    targetPosition: number;
    /**
     * The imports whose value serves nothing until it is mounted, as
     * Express's `Router()` does and `express()` does not. When no mount
     * of one is found and some mount's router couldn't be followed, that
     * may be its mount, so its routes get no path.
     */
    servesOnlyMounted?: readonly string[];
    /**
     * Which paths the framework puts a slash in front of when they're
     * written without one: all of them, as Hono does, or only the ones
     * that start with a wildcard, the only ones that match below an
     * Express mount. When this is left out, a prefix and a path are
     * joined as they're written.
     */
    slashBefore?: "everyPath" | "wildcard";
  };
  /**
   * How this framework registers a function that runs around a
   * handler rather than as one: middleware, an error handler, a
   * validation hook. Like `mount`, this only means anything when
   * `match.type` is `"registrationCall"`, because wrapper discovery
   * reuses that match's `importModule` and `importName` to work out
   * which variables in a file are the routable being registered on.
   *
   * When set, the registered function becomes a unit of its own and is
   * summarized like any other, and every unit registered on the same
   * routable records a reference to it. One suss can't follow leaves a
   * gap on each of them, unless `libraryWrappers` has it.
   */
  wraps?: WrapperRegistration;
  /**
   * Where the registration call takes an object that sets the route's
   * handler and hooks. It only applies when `match.type` is
   * `"registrationCall"`.
   */
  routeOptions?: RouteOptions;
  /**
   * Run this pattern only on files that import one of these module
   * specifiers or a sub-path of one, so `"@nestjs/graphql"` also matches
   * `"@nestjs/graphql/dist/foo"`. An empty array runs it on every file, the
   * same as leaving it unset. Write `[]` out when that is deliberate, as
   * the fetch runtime does for global `fetch(...)` calls.
   *
   * The gate only saves time. The closure walk and the passes after
   * discovery can still reach every loaded file through symbol resolution.
   */
  requiresImport?: string[];
}

// =============================================================================
// Terminals
// =============================================================================

export type TerminalMatch =
  | {
      type: "returnShape";
      requiredProperties?: string[]; // e.g. ["status", "body"] for ts-rest
    }
  | {
      type: "returnStatement";
      /**
       * Skip a return whose value is a call or `new` expression. Set it when
       * a `parameterMethodCall` terminal already matches the inner call, so
       * `return reply.send(...)` produces one terminal instead of two.
       * Returns like `return user` and `return await fn()` still match.
       */
      excludeCallReturns?: boolean;
    }
  | ({
      type: "parameterMethodCall";
      methodChain: string[]; // e.g. ["status", "json"]
      /**
       * Methods that return the response itself and change nothing the
       * terminal reads, so they may appear anywhere in the chain.
       * `res.set(h).status(201).json(b)` matches `["status", "json"]`
       * when `set` is listed here.
       */
      passThroughMethods?: string[];
      /**
       * The parameter the framework hands an error handler the thrown
       * error in, so a status read off it, `res.status(err.status)`, is
       * the error's own. Packs leave it out; the adapter sets it on the
       * terminals of an error handler.
       */
      errorParameterPosition?: number;
      /** The handler's `ownResponseMethod`, which the adapter sets along with the position. */
      errorResponseMethod?: string;
    } & ParameterAddress)
  | ({
      /**
       * An assignment to a property of the response object that sends the
       * value assigned, as Koa's `ctx.body = order` does. Read the value
       * with `body: { from: "assigned" }`, and the status set before it
       * with `statusFrom`.
       */
      type: "parameterPropertyWrite";
      property: string;
    } & ParameterAddress)
  | ({
      /**
       * A call that passes the response object to a library function, which
       * sends through it, as `pipeline(file, res)` and `file.pipe(res)` do.
       * The response is the status written before the call, or the pack's
       * default, with a body suss didn't read. A call to project code is
       * read as a helper instead, so this matches only a callee suss can't
       * follow.
       */
      type: "parameterArgumentCall";
      /**
       * The function or method being called. `requiresImport` works as on
       * `functionCall`: `pipeline` is also a name a project gives its own
       * function. A function written as a method of what it was imported
       * with, `stream.pipeline(...)`, counts as the function.
       */
      callee:
        | { functionName: string; requiresImport: string[] }
        | { methodName: string };
    } & ParameterAddress)
  | {
      type: "throwExpression";
      constructorPattern?: string; // e.g. "HttpError"
    }
  | {
      type: "functionCall";
      functionName: string; // e.g. "json", "redirect". Matches calls to a function with this name
      /**
       * Only match when the name was imported from one of these modules,
       * by prefix, the same as `DiscoveryPattern.requiresImport`.
       *
       * Set it whenever the function belongs to a library. A bare name also
       * matches the project's own functions, and `json` is a common name
       * for a project's response helper. Reading a library's argument order
       * into one of those gives a confident wrong answer. To cover a project
       * helper, declare the envelope with a `returnShape` terminal instead:
       * the adapter follows a returned call into the project and reads the
       * helper's parameters, whatever the helper is called.
       */
      requiresImport?: string[];
    }
  | {
      /**
       * A library call that throws instead of returning, such as Next.js's
       * `notFound()`. A path ends there the way it ends at a `throw`: a
       * `catch` around the call catches it, and a function that makes the
       * call throws to its own callers. The pattern's `kind` is `throw`.
       */
      type: "throwingCall";
      functionName: string;
      /** The modules the function is imported from, by prefix. An import under another name counts. */
      importedFrom: string[];
      /** Which of JavaScript's own error classes it throws an instance of. A `catch` that tests for another class lets the error past. */
      errorClass?: string;
      /**
       * Why the framework may send another status for this call, such as a
       * setting the pack doesn't read. The response is low confidence with
       * this reason.
       */
      otherStatusDoubt?: string;
    }
  | {
      /**
       * A return statement whose value is a JSX element or fragment. The
       * root element or component name is recorded in
       * `RawTerminal.component`. React, and any other JSX-based framework
       * pack, uses this to classify component output as a `render` terminal.
       */
      type: "jsxReturn";
    }
  | {
      /**
       * The implicit fall-through at the end of a function body. It fires
       * when the last statement is neither a return nor a throw, which is
       * how most event handlers and effect bodies end. Without it, such a
       * summary comes out with no transitions. Packs for callback bodies
       * (React handlers, `useEffect`, Node `.on(...)`) include it, and HTTP
       * handler packs that expect explicit returns leave it out.
       */
      type: "functionFallthrough";
    }
  | {
      /**
       * A call to the parameter at this position, `next()` inside a
       * middleware. Packs do not declare it; the adapter builds it from
       * `DiscoveryPattern.wraps.continuationParam`. A wrapper path that
       * hands control on then ends in a `delegate` output, and composition
       * uses that to tell it from a path that responds first.
       */
      type: "parameterCall";
      parameterPosition: number;
      /**
       * The parameter belongs to the function this unit is written
       * inside, the way a wrapper factory's closure calls the handler
       * the factory was given.
       */
      ofEnclosingFunction?: boolean;
    }
  | ({
      /**
       * What a wrapper returns when the value decides whether the request
       * goes on. Packs do not declare it; the adapter builds it from
       * `WrapperFunctionShape.returnDecides`. A return that may be either
       * gives two terminals, a `delegate` for a value that counts as true
       * and the refusal for any other.
       */
      type: "returnedDecision";
      /** Why the refusal may not be what is sent, for a wrapper that can respond itself. */
      doubt?: string;
    } & ReturnDecides);

/** The number each of a library's status constants is, by export path (`HttpStatus.NO_CONTENT`), and the modules that export them. */
export interface LibraryStatusConstants {
  modules: string[];
  values: Readonly<Record<string, number>>;
}

export interface TerminalExtraction {
  statusCode?:
    | { from: "property"; name: string } // { status: 200 } → name: "status"
    | { from: "argument"; position: number; minArgs?: number } // res.status(200) → position: 0
    | {
        // throw new NotFound() → 404 via { NotFound: 404 }
        from: "constructor";
        codes: Record<string, number>;
        /**
         * The classes given their status when they are made, by which
         * argument it is: `new HttpException(body, 403)` is
         * `{ HttpException: 1 }`.
         */
        statusArgument?: Record<string, number>;
        /**
         * The library's own constants a status can be written with, such as
         * `HttpStatus.FORBIDDEN`, for when the library isn't installed.
         */
        statusConstants?: LibraryStatusConstants[];
      }
    | {
        // NextResponse.json(body, { status: 404 }): the status is on a
        // property of the argument at `position`, rather than being the
        // argument itself.
        from: "argumentProperty";
        position: number;
        name: string;
      }
    | {
        // throw wrap(new NotFound(...)): a project helper wraps the error, so
        // the status comes from the class of the argument at `position`,
        // matched against `codes`, instead of from what is thrown.
        from: "argumentConstructor";
        position: number;
        codes: Record<string, number>;
      };
  body?: // { body: data } gives name: "body". `unwrapJsonStringify` reads
  // `JSON.stringify(x)` as the type of `x`, for Lambda proxy handlers whose
  // body is the serialized payload. Off by default.
    | { from: "property"; name: string; unwrapJsonStringify?: boolean }
    | { from: "argument"; position: number; minArgs?: number } // res.json(data) → position: 0
    | { from: "assigned" }; // ctx.body = data, on a `parameterPropertyWrite`
  /** Fallback status code when none is extracted. e.g. Express res.json() defaults to 200. */
  defaultStatusCode?: number;
  /**
   * When the terminal writes no status of its own, it sends the last one
   * the pack's `statusWrites` set on its path, and `defaultStatusCode`
   * only when none did. Express's `res.json(body)` sets this, and
   * `res.redirect(url)` leaves it out, since it writes 302 over whatever
   * was set.
   */
  sendsWrittenStatus?: boolean;
  /**
   * What the source writes for the default status, when a decorator on
   * the route sets one that doesn't settle to a number, as
   * `@HttpCode(config.created)` does. The adapter sets this, and a pack
   * leaves it out.
   */
  unreadStatus?: string;
  /**
   * The field of a returned object that is sent as the status in place of
   * the default, as `{ url, statusCode: 301 }` is from a NestJS handler
   * with `@Redirect()`. The adapter sets this on the routes it applies
   * to, and a pack leaves it out.
   */
  statusInReturned?: string;
  /**
   * The response is sent by code suss didn't read, such as a helper the
   * handler handed its response object to. It comes out with `statusText`
   * as an unresolved status and with no body. The adapter sets this on a
   * `whenFrameworkResponds` terminal of a handler that takes the response
   * object, and a pack leaves it out.
   */
  unreadSend?: { statusText: string };
}

/**
 * A statement that sets the status of the response a handler sends
 * later, without sending anything itself.
 */
export type StatusWritePattern =
  | ({
      /** `res.status(404)` or `res.writeHead(404, headers)` on a line of its own. */
      type: "parameterMethodCall";
      method: string;
      /** Which argument is the status. */
      statusArgument: number;
      /** Calls that return the response itself, as in `TerminalMatch`, so `res.set(h).status(404)` counts. */
      passThroughMethods?: string[];
    } & ParameterAddress)
  | ({
      /** `res.statusCode = 404`. */
      type: "parameterPropertyWrite";
      property: string;
    } & ParameterAddress);

/**
 * A call on the response parameter that sets its `Content-Type` header, so
 * a handler sending pre-serialized JSON text (`string`) with a JSON content
 * type is not read as sending a plain string body.
 */
export type ContentTypeWritePattern = {
  /** `res.type("json")`, `res.set("Content-Type", ...)`, `res.set({ ... })`, or `res.writeHead(200, { ... })`. */
  type: "parameterMethodCall";
  method: string;
  mimeArgument?: number;
  shorthands?: string[];
  nameArgument?: number;
  valueArgument?: number;
  headersArgument?: number;
  passThroughMethods?: string[];
} & ParameterAddress;

/**
 * Where a terminal that writes no status of its own takes its status:
 * from a write earlier on its path, as net/http's `w.WriteHeader(201)`
 * before `w.Write(body)` and Koa's `ctx.status = 404` before
 * `ctx.body = x`, or `otherwise` on a path that wrote none. A write whose
 * status doesn't settle gives the terminal no status. When the path hands
 * the value to a function suss can't read before the terminal, the status
 * comes out at low confidence, since that function may set another one.
 * The extractor's DESIGN.md describes the reading.
 */
export interface StatusFrom {
  earlier: EarlierStatusWrite;
  otherwise: number;
}

export type EarlierStatusWrite = (
  | {
      /** `w.WriteHeader(201)`, with the status at argument `at`. */
      method: string;
      at: number;
      property?: undefined;
    }
  | {
      /** `ctx.status = 404`. */
      property: string;
      method?: undefined;
      at?: undefined;
    }
) & {
  /** The role of the parameter the status is set on, from the pack's input mapping. */
  on: string;
  /**
   * Which write the library sends when a path writes the status more than
   * once. net/http keeps the first `WriteHeader` and ignores the calls
   * after it. Express and Koa send the last status set.
   */
  keeps: "first" | "last";
};

/**
 * A statement that says the response goes out through code the pack
 * doesn't describe, without sending it:
 *
 *   return reply;   await reply;   reply.hijack();   reply.sent = true;
 *
 * A path through one that sent nothing suss read gets a response suss
 * didn't read, with the statement's text as its status. On a path that
 * sent already it adds nothing. A return this matches is never also a
 * `returnStatement` terminal.
 */
export interface UnreadSendPattern {
  match: UnreadSendMatch;
}

export type UnreadSendMatch =
  | ({
      /** `return reply` or `return await reply`. */
      type: "parameterReturn";
    } & ParameterAddress)
  | ({
      /** `await reply;` on a line of its own. */
      type: "parameterAwait";
    } & ParameterAddress)
  | ({
      /** `reply.hijack()`. */
      type: "parameterMethodCall";
      method: string;
    } & ParameterAddress)
  | ({
      /** `reply.sent = true`. */
      type: "parameterPropertyWrite";
      property: string;
    } & ParameterAddress);

/**
 * Which parameter is the response object a pattern reads. Express always
 * passes it second, so its pack gives the position. A Nest handler takes
 * it wherever its `@Res()` decorator is, so that pack gives the role its
 * input mapping assigns. A pattern whose role no parameter of the unit
 * has does not apply to that unit.
 */
export type ParameterAddress = (
  | { parameterPosition: number; parameterRole?: undefined }
  | { parameterRole: string; parameterPosition?: undefined }
) & {
  /**
   * The response is this property of the parameter. Fastify's reply has
   * Node's own response as `reply.raw`, so Node's patterns read it at
   * `{ parameterPosition: 1, parameterProperty: "raw" }`.
   */
  parameterProperty?: string;
};

/** What a handler sends through one library a framework can run on. */
export interface PlatformPatterns {
  /** The package a project's manifest lists to run on this library. */
  dependency: string;
  terminals: TerminalPattern[];
  statusWrites?: StatusWritePattern[];
  contentTypeWrites?: ContentTypeWritePattern[];
  /**
   * Why the adapter reads this library without knowing that the project
   * runs on it: the manifest lists none of the pack's platforms, or more
   * than one. Packs leave it out. The adapter keeps only the platform it
   * reads, and a unit that takes that library's response object is read
   * at low confidence with this reason.
   */
  unsettled?: string;
}

export interface TerminalPattern {
  /**
   * What kind of output this terminal produces. An `exit` terminal ends
   * the process, so a path that reaches one goes no further, and the
   * status code it extracts is the exit code.
   */
  kind: "response" | "throw" | "return" | "render" | "delegate" | "exit";
  match: TerminalMatch;
  extraction: TerminalExtraction;
  /**
   * Read in every unit, whichever pack discovered it, the way an
   * invocation recognizer is. A runtime's own way of ending the process,
   * `process.exit(n)`, ends a route handler and a helper alike, and the
   * pack that declares it discovers no units of its own.
   */
  inEveryUnit?: boolean;
  /**
   * On a throw terminal: the framework turns the thrown status into
   * the wire response, so a resolved status makes the output a
   * response. HTTP packs state this; a pack reading a non-HTTP code
   * space off throws leaves it off and the throw stays a throw (#149).
   */
  producesResponse?: boolean;
  /**
   * On a throw terminal: the fields of the thrown value the framework's
   * own error handler sends as the status when no handler of the app
   * catches it, in the order it tries them. Express tries `status`, then
   * `statusCode`.
   */
  thrownStatusFields?: string[];
  /**
   * On a throw terminal: the status the framework's own error handler
   * sends when the thrown value sets none of `thrownStatusFields`, as
   * Express sends 500.
   */
  thrownStatusFallback?: number;
  /**
   * The framework sends this response for the handler, so the terminal
   * applies only to a handler that leaves the response to it. Nest sends
   * what a handler returns unless the handler takes the response object
   * itself, which the input mapping's `takesResponse` says. In a handler
   * that takes it, a path that ends here still ends, and its response is
   * one suss didn't read (`unreadSend`).
   */
  whenFrameworkResponds?: boolean;
  /**
   * On a call to a method of a parameter: the call makes the response, and
   * the framework sends the one the handler returns, as with Hono's
   * `return c.json(body)`. A `finally` that returns something else then
   * replaces it. Left out, the call sends the response as it runs, as
   * Express's `res.json(body)` does.
   */
  sentOnceReturned?: true;
  /**
   * The terminal sends the status written earlier on its path, or a
   * default. It takes the place of `defaultStatusCode` and
   * `sendsWrittenStatus`, so leave those out beside it.
   */
  statusFrom?: StatusFrom;
  /**
   * The versions of the library where the terminal is right, when others
   * send another status for the same call or don't have the call.
   */
  versions?: LibraryVersions;
}

// =============================================================================
// Contract reading
// =============================================================================

export interface ContractPattern {
  /** How to find the contract object. A contract is a data structure rather
   *  than a code unit, so this needs less than a DiscoveryPattern does. */
  discovery: {
    importModule: string; // e.g. "@ts-rest/core"
    importName: string; // e.g. "initContract"
    registrationChain: string[]; // e.g. [".router"]
  };
  responseExtraction: {
    /** The property on the contract object with the responses map on it */
    property: string;
  };
  /**
   * The properties an endpoint states its HTTP method and path under.
   * The names belong to the library, so the pack supplies them. ts-rest
   * and zod-openapi both use `method` and `path`.
   */
  methodProperty: string;
  pathProperty: string;
  paramsExtraction?: {
    property: string;
  };
  /**
   * Where the reader finds one endpoint's contract object. Left out,
   * the ts-rest shape applies: one contract object contains every
   * endpoint keyed by handler name, and the reader walks up from the
   * handler to the enclosing router call. With `registrationArgument`,
   * the zod-openapi shape applies instead: `app.openapi(route, handler)`
   * passes the endpoint's own contract as the handler's sibling
   * argument.
   */
  endpoint?: { from: "registrationArgument"; position: number };
}

// =============================================================================
// Input mapping
// =============================================================================

export type InputMappingPattern =
  | {
      /** Positional parameters, e.g. Express (req, res, next) */
      type: "positionalParams";
      params: Array<{ position: number; role: string }>;
    }
  | {
      /**
       * One object parameter whose properties are the inputs, the way
       * ts-rest passes `{ params, body, query }` and React Router passes
       * `{ params, request }`. A handler that destructures it gets one
       * input per name it binds; a handler that takes it whole gets a
       * single input, since the source does not say which properties it
       * reads.
       */
      type: "objectParam";
      /** Defaults to the first parameter. */
      paramPosition?: number;
      /** Property name mapped to the role it takes, e.g. `{ params: "pathParams" }`. A property not here is its own role, whatever name the handler binds it to. */
      knownProperties: Record<string, string>;
      /** The role for a parameter taken whole. Defaults to "request". */
      wholeParamRole?: string;
    }
  | {
      /**
       * Component props, React / Vue / Svelte-style: one parameter that
       * the caller destructures at will, with prop names only visible at
       * the call site. When the parameter is destructured, each bound
       * name becomes its own Input with the prop it takes as its role.
       * When it is not destructured (`function X(props) {...}`), a single
       * Input comes out with `wholeParamRole`, which defaults to `"props"`.
       *
       * This differs from `objectParam` in two ways. The pack declares no
       * prop names up front, since they are whatever the component author
       * wrote, and each input records the type text of the prop, which a
       * component's shape comparison reads.
       */
      type: "componentProps";
      paramPosition: number;
      /** Role for the single Input when the param is not destructured. Defaults to "props". */
      wholeParamRole?: string;
    }
  | {
      /**
       * One input per declared parameter, in source order, with the
       * parameter's name as its role unless `defaultRole` is set. The
       * reachable-closure pass uses it for internal library functions,
       * where no framework assigns roles. Destructured parameters work as
       * in `objectParam`, so `(ctx, { userId })` gives `ctx` and `userId`.
       */
      type: "allPositional";
      defaultRole?: string;
    }
  | {
      /**
       * NestJS-style parameter decorators. The adapter looks up each
       * parameter's first decorator in `decoratorRoleMap`. A match gives the
       * role, and a parameter that matches nothing gets `defaultRole` or is
       * skipped. For `@nestjs/graphql` resolvers the map is
       * `{ Args: "args", Parent: "parent", Context: "context", Info: "info" }`.
       * Decorators match by name alone, so every framework's `@Args` maps
       * the same way.
       */
      type: "decoratedParams";
      decoratorRoleMap: Record<string, string>;
      defaultRole?: string;
      /**
       * The roles whose parameter takes the response over from the
       * framework, as Nest's `@Res()` and `@Next()` do. A handler with one
       * sends its own response, so no terminal marked
       * `whenFrameworkResponds` applies to it. When a decorator of one of
       * these parameters passes `{ [unlessOption]: true }`, the framework
       * sends the response after all, as with `@Res({ passthrough: true })`.
       */
      takesResponse?: { roles: string[]; unlessOption?: string };
    };

// =============================================================================
// Response property semantics
// =============================================================================

/**
 * What a property on the API response object means. The pack declares this so
 * the adapter can work out a derived property at extraction time, the way
 * `.ok` means a status somewhere in 200 to 299.
 */
export type ResponsePropertyMeaning =
  | { type: "statusCode" }
  /**
   * A member that is set when the status is in the range, as fetch's
   * `ok` is, or with `outside` when it is not, as openapi-fetch's `error`.
   */
  | { type: "statusRange"; min: number; max: number; outside?: true }
  | { type: "body" }
  | { type: "headers" };

/** Whether a refused request comes back as a response or as an exception. */
export type FailureDelivery = "response" | "exception" | "either";

/** Whether the client follows a redirect itself or hands the 3xx to the caller. */
export type RedirectDelivery = "followed" | "response";

/**
 * Where a call's reply reaches the caller, for a library whose reply is
 * not an HTTP response read through its members. A gRPC stub hands the
 * reply message over as the call's value, through a callback the call
 * is given, or as each element of a stream. Python's `with_call` hands
 * over a tuple whose first element is the reply.
 */
export type ResponseDelivery =
  /** The call's value is the reply: `const cart = await client.addItem(req)`. */
  | { readonly type: "value" }
  /** A callback the call is given receives the reply: `client.addItem(req, (err, cart) => ...)`. */
  | {
      readonly type: "callbackParameter";
      /** Which argument is the callback. grpc-js takes metadata and options before it, so it is the last. */
      readonly argument: number | "last";
      /** Which of the callback's parameters is the reply. */
      readonly parameter: number;
    }
  /** The call's value is a stream, and each element is a reply: `for await (const item of client.listItems(req))`. */
  | { readonly type: "elements" }
  /** The call's value is a tuple, and the reply is one element of it: `cart, call = stub.AddItem.with_call(req)`. */
  | { readonly type: "tupleElement"; readonly at: number };

/**
 * The request option that decides, for one call, whether the client
 * follows a redirect: `redirect` for fetch, `maxRedirects` for axios,
 * `allow_redirects` for requests. A call that sets it to one of
 * `handsBack` gets the 3xx, and any other value it settles on follows.
 */
export interface RedirectOption {
  name: string;
  handsBack: ReadonlyArray<string | number | boolean>;
}

/**
 * The request option that decides, for one call, whether a refused
 * request comes back or is thrown: `throwOnError` for hey-api, or
 * `validateStatus` for axios.
 *
 * With `throwsOn`, a call or a client that sets the option to one of
 * those values throws, and any other value it settles on hands the
 * failure back.
 *
 * With `handsBackWhenSet`, setting the option to `null`, `false`, or a
 * function that always returns `true` hands every failure back as a
 * response; setting it to any other value suss cannot read as always
 * handing back means a failure can arrive either way (`"either"`).
 */
export type FailureOption =
  | {
      name: string;
      throwsOn: ReadonlyArray<string | number | boolean>;
    }
  | {
      name: string;
      handsBackWhenSet: true;
    };

export interface ResponsePropertyMapping {
  /** Property or method name on the response (e.g. "ok", "status", "json") */
  name: string;
  /** How this member is accessed: property read or method call */
  access: "property" | "method";
  /** What the value means */
  semantics: ResponsePropertyMeaning;
}

// =============================================================================
// PatternPack
// =============================================================================

/**
 * A library wrapper that returns the function it was handed. For a factory
 * declared inside the project, the adapter works this out on its own by
 * reading the body. A library's body is not there to read, so the pack has to
 * say so.
 */
export interface TransparentWrapper {
  /**
   * The module that exports the wrapper, e.g. "@sentry/aws-serverless".
   * A call matches whatever the project calls the import, and a local
   * function spelled the same way does not match.
   */
  module: string;
  /** The name the module exports the wrapper under, e.g. "wrapHandler". */
  name: string;
  /** Which argument the wrapped function is passed as. */
  argument: number;
  /**
   * Set when `name` returns the function that does the wrapping, as
   * `withPlugin(options)(config)` does. `argument` is then a position in
   * the second call, which may be made through a name for what the first
   * returned.
   */
  curried?: true;
}

/**
 * Express 4 drops a promise a handler returns, so a throw in an async
 * route never reaches an error handler, and Express 5 passes the
 * rejection on as it does a throw. Projects on Express 4 often patch
 * that, with a side-effect import or a wrapper around each handler.
 */
export interface AsyncRejections {
  /** The package whose declared version decides it, e.g. "express". */
  package: string;
  /** The first major version that hands a rejection to the error handlers. */
  handledFrom: number;
  /** Modules whose side-effect import patches the framework to hand rejections on, e.g. "express-async-errors". */
  patchedBy?: string[];
  /** Library wrappers that hand a rejection from the function they wrap to the error handlers. */
  handedOnBy?: { module: string; name: string }[];
  /**
   * The parameter of a handler the framework passes its continuation
   * in. A wrapper the project writes hands rejections on when it calls
   * that parameter with what the wrapped function rejects with.
   */
  continuationParam: number;
}

/**
 * A library decorator that fills the parameter it decorates. The library
 * builds the value, so nothing in the project describes it, and the
 * decorator call is the only thing that says what the parameter is.
 */
export interface ParameterSupplier {
  /** The module that exports the decorator, e.g. "@nestjs/typeorm". */
  module: string;
  /** The name the module exports the decorator under. */
  name: string;
}

/**
 * What a library's own calls give back, as the shared rules read it.
 * Python and Ruby declare no return types, so without these a method
 * called on what `session.get(User, id)` returns reaches nothing. The
 * resolution package's words of the same names say how each one joins
 * the rules. A pack also says which of its library's calls leave their
 * arguments alone, since suss reads none of the library's code.
 */
export interface PackWords {
  /** `method`, called on a class whose ancestry reaches `base`, gives back one of that class. */
  readonly givesBackOne?: readonly {
    readonly base: string;
    readonly method: string;
  }[];
  /** The same, for a method handed the class at position `argument`, as `session.get(User, id)` is. */
  readonly givesBackOneOfArgument?: readonly {
    readonly base: string;
    readonly method: string;
    readonly argument: number;
  }[];
  /** The same again, for the function `module` exports under `name`, as `select(User)` is. */
  readonly givesBackOneOfImport?: readonly {
    readonly module: string;
    readonly name: string;
    readonly argument: number;
  }[];
  /**
   * Calling one of the class `module` exports under `name` makes one of
   * `makes`, as calling what `sessionmaker(...)` returned makes a `Session`.
   */
  readonly makesWhenCalled?: readonly {
    readonly module: string;
    readonly name: string;
    readonly makes: { readonly module: string; readonly name: string };
  }[];
  /**
   * Methods that return the object they are called on, whatever it is, as
   * Fastify's `app.withTypeProvider()` does. List only a name no other
   * library is likely to use, since suss matches on the name alone.
   */
  readonly returnsReceiver?: readonly string[];
  /**
   * Calling the function `module` exports under `name` reads what it is
   * given and changes none of it. With `returnedAt`, the function is the
   * element at that position of what the export returns, as the setter
   * `useState` returns is. A global is under `GLOBAL_MODULE`.
   */
  readonly leavesArgumentsAlone?: readonly CallLeavingArgumentsAlone[];
}

/**
 * How an app registers a plugin, as Fastify's
 * `app.register(orders, { prefix: "/v1" })` does. The framework calls
 * `orders` with an app of its own, whose routes are served under the
 * prefix. A call to `method` whose plugin can't be followed is listed
 * among what the run didn't read when `registersUnread` lists it too.
 */
export interface PluginRegistration {
  readonly method: string;
  /** Argument position of the plugin. A promise of a module gives its default export. */
  readonly targetPosition: number;
  /** Which of the plugin's parameters gets the app. */
  readonly appParameter: number;
  /** Argument position of the options, and the key in them that sets the prefix. */
  readonly optionsPosition: number;
  readonly prefix: string;
  /** The module whose function, called on a plugin, makes it register on the outer app with no prefix. */
  readonly sharedBy?: string;
  /** The key that turns that off when it's true, in the options that function takes second. */
  readonly encapsulate?: string;
}

/** One function a pack says leaves its arguments alone, as `PackWords` lists it. */
export interface CallLeavingArgumentsAlone {
  readonly module: string;
  readonly name: string;
  readonly returnedAt?: number;
}

/** Every pack's own words, pooled in the order the packs are listed. */
export function pooledWords(
  packs: readonly { readonly words?: PackWords }[],
): Required<PackWords> {
  return {
    givesBackOne: packs.flatMap((pack) => pack.words?.givesBackOne ?? []),
    givesBackOneOfArgument: packs.flatMap(
      (pack) => pack.words?.givesBackOneOfArgument ?? [],
    ),
    givesBackOneOfImport: packs.flatMap(
      (pack) => pack.words?.givesBackOneOfImport ?? [],
    ),
    makesWhenCalled: packs.flatMap((pack) => pack.words?.makesWhenCalled ?? []),
    returnsReceiver: packs.flatMap((pack) => pack.words?.returnsReceiver ?? []),
    leavesArgumentsAlone: packs.flatMap(
      (pack) => pack.words?.leavesArgumentsAlone ?? [],
    ),
  };
}

/** The packs' request recognizers that can say a call leaves its arguments alone, which a value engine asks. */
export function argumentsLeftAloneBy(
  packs: readonly {
    readonly requestRecognizers?: readonly RequestRecognizer[];
  }[],
): RequestRecognizer[] {
  return packs.flatMap((pack) =>
    (pack.requestRecognizers ?? []).filter(
      (hook) => hook.leavesArgumentsAlone !== undefined,
    ),
  );
}

/** What a library reads out of a class body: calls written there outside every method, and fields assigned from a call. */
export interface ClassBodyDeclaration {
  /**
   * Read only classes whose ancestry reaches one of these bases, and every
   * body that writes no base class: a Ruby module, or a class reopened bare.
   */
  readonly in?: readonly Inherits[];
  /** What each call does, by the name it is written under with no receiver. */
  readonly calls: Readonly<Record<string, ClassBodyMeaning>>;
  readonly fields: ClassBodyFields;
}

/** One argument a class body call passes, by its position or by its keyword. */
export type ClassBodyArgument =
  | { readonly at: number }
  | { readonly keyword: string };

/** Every positional argument a class body call passes from one position on. */
export interface ClassBodyArguments {
  readonly from: number;
}

export type ClassBodyMeaning =
  | AssociationMeaning
  | CallbackMeaning
  | DefinesMethodMeaning;

/** The call declares that instances reach another model under `name`. */
export interface AssociationMeaning {
  readonly declares: "association";
  readonly name: ClassBodyArgument;
  /** Where the call writes the target's class name, when it does. Without one written, the name is inflected. */
  readonly target?: ClassBodyArgument;
  /** The name is written in the plural, so the inflection singularises it. */
  readonly plural?: boolean;
}

/** The call registers the class's own methods to run on the library's events. */
export interface CallbackMeaning {
  readonly declares: "callback";
  readonly methods: ClassBodyArguments;
  readonly events: readonly string[];
  /** The argument that narrows the events to the ones it lists, as `on: :create` or `on: %i(create update)`. */
  readonly narrowedBy?: ClassBodyArgument;
  /**
   * When the library runs these, counted from the first step of an event.
   * Callbacks of one step run in the order they're registered.
   */
  readonly step?: number;
  /** The argument that puts these in front of the ones registered before them when it's true, as `prepend: true`. */
  readonly inFrontWhen?: ClassBodyArgument;
}

/** The call defines a method on the class from a function it is handed, as `scope :recent, -> { ... }`. */
export interface DefinesMethodMeaning {
  readonly declares: "method";
  readonly name: ClassBodyArgument;
  /** Where the method's body is: an argument, as `scope :recent, -> { ... }` passes it, or the call's block. */
  readonly body: ClassBodyArgument | { readonly block: true };
  /** Which methods it defines: the class's own, as `scope` does (the default), or its instances', as ActiveSupport's `test` does. */
  readonly kind?: "singleton" | "instance";
  /**
   * How the library turns what the call writes into the method's name:
   * `prefix` in front and each run of spaces as `spacesAs`, as
   * `test "cancels twice"` defines `test_cancels_twice`. The name is then
   * the string the argument settles to, and without `naming` it is the
   * name written there.
   */
  readonly naming?: { readonly prefix: string; readonly spacesAs: string };
  /**
   * Calling the defined method on a class or an instance of it gives back
   * one of that class, as an ActiveRecord `scope` returns a relation of
   * the model it is called on.
   */
  readonly givesBackOne?: boolean;
}

/** What a field assigned from a call declares, by what made the call. */
export interface ClassBodyFields {
  /** A field assigned from a call of this origin declares an association under the field's name. */
  readonly association?: FieldMeaning;
}

export interface FieldMeaning {
  readonly madeBy: ReceiverOrigin;
}

/**
 * A command-line parser a runtime or library provides, and where its
 * settings say which flags a command takes. `parseArgs({ args, options })`
 * from `node:util` is one: its options object lists every flag, and
 * nothing else in the command's body ever spells them.
 */
export interface ArgumentParser {
  /** The module that exports the parser, e.g. `"node:util"`. */
  module: string;
  /** The name the module exports it under, e.g. `"parseArgs"`. */
  name: string;
  /** Which argument the settings object is passed as. */
  argument: number;
  /** The settings key the command-line arguments are passed under, e.g. `"args"`. */
  argsKey: string;
  /** The settings key whose object has one key per flag, e.g. `"options"`. */
  optionsKey: string;
}

/**
 * A copy of a library's module that the library's code generator writes
 * into the project, which counts as the library. A project can point the
 * generator at a directory of its own, and then every consumer imports
 * the module by relative path or through the tsconfig's `baseUrl`, so no
 * specifier spells the package.
 */
export interface GeneratedModuleSpec {
  /** The package the generated module is a copy of, e.g. `"@prisma/client"`. */
  of: string;
  /**
   * Files the generator writes beside the module, e.g. `["schema.prisma"]`.
   * A directory a relative import points into counts when it contains one.
   */
  markers?: string[];
  /**
   * The directories the generator writes to, as the project's own
   * configuration says, for a generator that leaves no marker or has not
   * run yet. Given the directory of an importing file, it returns the
   * output directories the configuration governing that file gives.
   */
  dirs?: (fromDir: string) => readonly string[];
  /**
   * Files the generator writes among the project's own, told apart by
   * the end of their name and the header the generator writes at the
   * top, such as gRPC's `_pb2_grpc.py`. A file that matches counts as
   * the library its entry says, and no units are built from it. Its
   * facts are still stated, so a pack can read a service's full name.
   */
  files?: readonly GeneratedFileSpec[];
}

/** One kind of file a generator writes, and the library it counts as. */
export interface GeneratedFileSpec {
  /** The end of the file's name, `"_pb2_grpc.py"`. */
  suffix: string;
  /** The text the generator starts one of the file's first lines with. */
  header: string;
  /** The library the file counts as when it is not the spec's `of`, such as protobuf's for the messages beside a gRPC stub. */
  of?: string;
}

/** How far down a generator writes its header, after an encoding comment or a frozen-string one. */
const GENERATED_HEADER_LINES = 10;

/**
 * The library a file counts as when the spec's generator wrote it, or
 * null for any other file. Every adapter asks this, so a file counts as
 * generated in one language exactly when it would in another.
 */
export function generatedFileLibrary(
  spec: GeneratedModuleSpec,
  filePath: string,
  text: string,
): string | null {
  const entry = spec.files?.find(
    (file) => filePath.endsWith(file.suffix) && headedBy(text, file.header),
  );
  return entry === undefined ? null : (entry.of ?? spec.of);
}

/** Whether one of the text's first lines starts with the header. */
function headedBy(text: string, header: string): boolean {
  return text
    .replace(/^﻿/, "")
    .split("\n", GENERATED_HEADER_LINES)
    .some((line) => line.startsWith(header));
}

/**
 * Where a framework pack reads what serves requests beside its routes.
 * Each part is optional, and a pack states only the ones its framework
 * has. Paths in `config` and `middleware` are written in the syntax
 * `patternSyntax` gives.
 */
export interface ServedBesideDeclaration {
  /** Files the framework serves a page from, each at the path its place gives, as a route file's is. */
  pages?: readonly ServedPages[];
  /** Directories under the project whose files the framework serves at their path below the directory. */
  staticDirectories?: readonly string[];
  /** The framework's config file, and what in the object it exports sends requests elsewhere. */
  config?: ServedConfig;
  /** Files whose exported matcher picks the requests a function runs in front of every route for. */
  middleware?: ServedMiddleware;
  /** Class decorators whose metadata lists modules or controllers imported from packages. */
  modules?: ServedModules;
  /**
   * Library functions whose result serves requests when the pack's mount
   * method is handed it, such as a static file server or a proxy. A
   * mount of anything else the pack does not read covers its prefix too.
   */
  servingCalls?: readonly ServingCall[];
  /**
   * What each package adds to an app that is handed something from it.
   * suss doesn't know about a package that isn't here, so a finding that
   * nothing serves a path has low confidence beside it.
   */
  packages?: Readonly<Record<string, PackageAdds>>;
  /** How `config` and `middleware` write a path. Defaults to `"routePath"`, the pack's own route syntax. */
  patternSyntax?: "routePath" | "pathToRegexp";
  /**
   * The methods and attributes of an app or a router the pack builds
   * that cannot serve a request, such as Express's `listen` or `locals`.
   * Any other method the pack does not register with may serve any path,
   * and so may any other attribute that has a method called on it or is
   * passed on.
   */
  inert?: readonly string[];
  /**
   * Library calls that are handed an app and serve it as it is, adding no
   * route, such as `http.createServer(app)`. An app handed to any other
   * library call may serve any path.
   */
  runners?: readonly ReceiverOrigin[];
  /** The methods that get a response at a route's path though the route doesn't list them. */
  otherMethods?: OtherMethods;
}

/**
 * What a package adds to an app: `nothing` for one that serves no path of
 * its own, such as a body parser, and `routes` for one that serves some
 * the pack doesn't read. The object is for one that serves a single path
 * and everything below it, such as a page with the API's documentation.
 */
export type PackageAdds = "nothing" | "routes" | PackagePath;

export interface PackagePath {
  /** The path when `option` isn't set. Left out for a package that serves nothing then. */
  under?: string;
  /** The option of the plugin that sets the path. */
  option?: string;
}

/**
 * Where a decorator-wired framework such as NestJS lists the modules and
 * controllers an application brings in from packages, as in
 * `@Module({ imports: [ExternalModule.forRoot()], controllers: [...] })`.
 */
export interface ServedModules {
  /** The module that exports `decorator`, such as `"@nestjs/common"`. */
  importModule: string | readonly string[];
  /** The class decorator declaring a module, such as `"Module"`. */
  decorator: string;
  /** The keys of the module metadata object whose lists may bring in routes from a package. */
  keys: readonly string[];
  /** Wrappers from `importModule` whose arrow callback returns the referenced module, such as `"forwardRef"`. */
  forwardWrappers?: readonly string[];
}

/**
 * The methods that get a response at the path of a route that declares
 * another one. Each is set to the versions of the library where it's true.
 */
export interface OtherMethods {
  /** A route for GET also serves HEAD, through the same handler. */
  headOnGet?: LibraryVersions;
  /** The framework itself responds to OPTIONS at the path of any route. */
  optionsOnRoutes?: LibraryVersions;
}

export interface ServedPages {
  filePattern: string;
  path: Extract<BindingExtraction["path"], { type: "fromFilename" }>;
  /** Whether the framework serves it with text after its last segment, as `/sitemap.xml` for `app/sitemap.ts`. */
  suffixed?: boolean;
}

export interface ServedConfig {
  /** File names at the project's root, in the order the framework looks for them. */
  files: readonly string[];
  /** Keys whose function returns a list of rules, each taking requests from the path in its `source`. */
  rules: readonly { key: string; by: "rewrite" | "redirect" }[];
  /** Keys that move or reshape every route and that the pack does not read, so any one of them makes every path uncertain. */
  unread: readonly string[];
  /**
   * Library functions the config may be passed through on its way out of
   * the file, as `export default withPlugin(config)` does. The pack lists
   * them in `transparentWrappers` too, so a call of one is followed to
   * the config. A function that isn't here may add anything, so a finding
   * that depends on it has low confidence.
   */
  wrappers?: readonly ConfigWrapper[];
}

/** A library function that takes the framework's config and returns it with something added. */
export interface ConfigWrapper extends TransparentWrapper {
  /** The versions of the library whose code says what the function adds. */
  versions: LibraryVersions;
  /** What it adds a rewrite for, one entry for each path. */
  serves?: readonly ConfigWrapperPath[];
  /** Which argument lists other wrappers for it to pass the config through. */
  plugins?: number;
}

/** A path in the framework's own pattern syntax, in pieces: text, and the options the function takes from its caller. */
export type ConfigWrapperPath = readonly (string | ConfigWrapperOption)[];

/** One option of a config wrapper that ends up in a path it serves. */
export interface ConfigWrapperOption {
  /** Which argument has the option, of the first call when the wrapper is curried. */
  argument: number;
  option: string;
  /** What the function puts there when the caller leaves the option out. Without it, that caller gets no path. */
  whenUnset?: string;
  /** Text the function writes in front of the option's value. */
  before?: string;
}

export interface ServedMiddleware {
  /** File names at the project's root, or under `src`, in the order the framework looks for them. */
  files: readonly string[];
  /** The export that states the matcher, and its property, `config` and `matcher` for Next.js. */
  export: string;
  property: string;
  /**
   * The calls the function hands a request on under another path with,
   * `NextResponse.rewrite` for Next.js, spelled as the pack's `delegate`
   * terminals match them.
   */
  rewriteCalls?: readonly string[];
}

export interface ServingCall {
  module: string;
  /** The names the module exports the function under, `default` for its default export. */
  names: readonly string[];
  by: "static" | "proxy" | "middleware";
  /** The methods it responds to itself. Left out, that is GET and HEAD for `static`, and any for the others. */
  methods?: readonly string[];
}

export interface PatternPack {
  name: string;
  /**
   * The pack's version, part of the cache key. Change it whenever a change
   * affects discovered units or summaries; any string works.
   *
   * It is optional because the CLI hashes the pack file it loaded and the
   * config it passed into the key, so an edit invalidates the cache
   * whether or not the version moved. A host that loads packs another way
   * has to do that itself. A pack with nothing to stamp is keyed as
   * `"unset"`, and a warm cache then serves stale results after an edit.
   */
  version?: string;
  /**
   * Files under the project this pack reads that are not source files,
   * given the files the run is about to walk. Their content feeds the
   * same cache key the pack's own config does, so a run made after
   * somebody edits one reads the project again instead of handing back
   * the previous answer.
   *
   * The aws-lambda pack is the case this exists for: a SAM template
   * decides which handlers there are and what invokes them, and no
   * source file changes when that template does. A pack that reads only
   * the code it is handed leaves this out.
   */
  discoveryInputs?: (files: readonly string[]) => string[];
  languages: string[];
  discovery: DiscoveryPattern[];
  terminals: TerminalPattern[];
  /**
   * The statements that set the status of a response sent later, which
   * a terminal with `sendsWrittenStatus` sends. A pack whose handlers
   * return their response, and never set a status ahead of it, leaves
   * this out.
   */
  statusWrites?: StatusWritePattern[];
  /**
   * Statements or chained calls on the response parameter that set its
   * `Content-Type` header. Only the TypeScript adapter reads them.
   */
  contentTypeWrites?: ContentTypeWritePattern[];
  /**
   * The statements that say the response goes out somewhere this pack
   * doesn't describe, such as Fastify's `return reply`. Only the
   * TypeScript adapter reads them.
   */
  unreadSends?: UnreadSendPattern[];
  /**
   * The libraries the framework can run on, for one such as Nest whose
   * handler can take that library's own response object. The first is
   * the framework's default. The adapter reads the one the project's
   * package.json lists, as though its patterns were the pack's own.
   */
  platforms?: PlatformPatterns[];
  contractReading?: ContractPattern;
  inputMapping: InputMappingPattern;
  /**
   * For a REST pack, where in the handler each part of the request is
   * read, in the same words `inputMapping` gives the parameters: an
   * Express handler reads a header at `request.headers`, a Lambda
   * handler at `event.headers`. The adapter stamps this on every route
   * the pack recognizes, and the intent pass rewrites the route's reads
   * from it into the sections an author writes under `receives`.
   *
   * Leave it out on a pack whose handlers do not take a request, and
   * leave a section out when the framework has no path for it.
   */
  requestSpelling?: RequestSpellingMetadata;
  /**
   * For a REST pack, where a handler reads which method the request used,
   * in the same words: `[["request", "method"]]` for Express. A handler
   * can serve every method and test it, and `check` then compares a client
   * with the responses for the method it sends.
   */
  requestMethod?: string[][];
  /**
   * The same for the route, on a pack where several routes can share one
   * handler, as Lambda's `event.routeKey` is for a function with several
   * events.
   */
  requestRoute?: RequestRouteReads;
  /**
   * For a REST framework, what else serves a request that no route in
   * the table matches, and where the pack reads each one. A check reports
   * a call to a path no route serves only in a service whose packs all
   * state this, since otherwise "no route matches" could mean "suss did
   * not read what does". The adapter writes what it read on every route
   * the pack recognized, an empty list included.
   */
  servedBeside?: ServedBesideDeclaration;
  /**
   * The methods of an app that add routes or handlers to it in a way the
   * pack doesn't read, such as Fastify's `register`. The run lists each
   * call to one, with its file and line, among what it didn't read.
   */
  registersUnread?: readonly string[];
  /** How an app registers a plugin, a function the framework calls with an app to register on. */
  plugins?: PluginRegistration;
  /**
   * The transport written into `BoundaryBinding.transport` on discovered
   * units, such as `"http"` or `"in-process"`. It is required so a pack
   * for React, queues or Lambda invocation never inherits an HTTP default
   * that does not fit it. The pack's `name` fills in
   * `BoundaryBinding.recognition`, and the adapter derives `semantics`
   * from the discovery pattern's binding extraction.
   */
  protocol: string;
  /**
   * What the properties on the API response object mean, consumer side.
   * This tells the adapter how to turn a derived property like `.ok` or
   * `.json()` into a structured IR construct instead of leaving it opaque.
   */
  responseSemantics?: ResponsePropertyMapping[];
  /**
   * How this client hands back a response the server refused. `fetch`
   * returns one and the caller reads the status off it. axios and ky
   * reject instead, so every non-2xx reaches the caller through a
   * `catch` and there is no status for a guard to read. Defaults to
   * `"response"`.
   */
  failureDelivery?: FailureDelivery;
  /**
   * What this client does with a redirect by default. `fetch` and axios
   * follow it, so the caller only ever sees the response at the end of
   * the chain. httpx and Faraday hand the 3xx back. Defaults to
   * `"response"`.
   */
  redirectDelivery?: RedirectDelivery;
  /**
   * Build extra code units from a parent unit's body, for callbacks the
   * runtime schedules that are not top-level declarations: React event
   * handlers on JSX elements, `useEffect` bodies, Node `emitter.on(...)`
   * handlers. Each returned unit goes through the same extraction as a
   * discovered one and gets its own summary. Set `terminals` or
   * `inputMapping` on a sub-unit when it differs from the pack's defaults.
   *
   * `ctx` lists the calls the parent runs as ops, in every language, and
   * in TypeScript the JSX elements it renders.
   */
  subUnits?: (
    parent: DiscoveredSubUnitParent,
    ctx: SubUnitOpsCarrier,
  ) => DiscoveredSubUnit[];
  /**
   * Per-call recognizers that emit typed `Effect`s beside the generic
   * `invocation` effect. The adapter calls each one on every call in the
   * function body, whichever pack discovered the function, and in its
   * callbacks, but not in nested declarations or sub-units. Calls the invocation
   * walk skips, such as `const x = await fn(...)` initializers, are included.
   *
   * Returned effects are added to the enclosing default transition, and
   * the `invocation` effect stays. Return `null` or `[]` for no match.
   * Nothing dedupes across calls, so a recognizer that should fire once
   * per identifier tracks that itself. One that throws is logged with its
   * file and line and skipped for that call. `call` and `ctx` are the
   * adapter's own types, which a recognizer casts to as `subUnits` does.
   */
  invocationRecognizers?: InvocationRecognizer[];
  /**
   * A pack-level import gate: the pack applies only to files that import
   * one of these modules, matched by prefix. A pack with only recognizers
   * uses it the way a discovery pattern uses its own `requiresImport`;
   * `@suss/framework-prisma` declares `["@prisma/client"]`. Without a gate
   * the pack walks every file, which gives the same result and is slow in
   * a large monorepo. Leave it empty for recognizers that apply
   * everywhere, such as `process.env` reads, which need no import.
   */
  requiresImport?: string[];
  /**
   * Words that admit a file to the pack-level gate when the file's text
   * contains every one of them, beside the imports `requiresImport` lists.
   * A handler that writes its event's type in place imports nothing from
   * the library, and what its code spells is the only sign the pack has
   * something to read there. The TypeScript adapter reads it.
   */
  requiresText?: readonly string[];
  /**
   * Where this library's code generator writes a copy of its module into
   * the project. An import into one counts as an import of `of`, for the
   * import gate and in the facts, and a declaration in one counts as
   * declared by `of`, so `requiresImport` and a chain's origins match a
   * generated module the way they match the installed package.
   */
  generatedModules?: GeneratedModuleSpec;
  /**
   * Functions the project itself wrote in front of this library, read
   * once across the whole project before any file is walked. What the
   * pack makes of them joins its own patterns and recognizers for the
   * rest of the run.
   */
  projectHelpers?: ProjectHelpers;
  /**
   * Environment variables the library reads from inside node_modules,
   * where no walk looks. Without them the checker would report a variable
   * in a template as unused when the library reads it on every invocation.
   * The adapter emits one marker summary per entry whose `module` some
   * project file imports, and runtime-config pairing checks the markers
   * before reporting. `module` matches as a prefix, so one entry covers a
   * family like `@aws-lambda-powertools/`.
   */
  libraryEnvVars?: LibraryEnvVars[];
  /**
   * Environment variables the language or execution runtime itself reads on
   * startup, such as `NODE_OPTIONS` or `AWS_LAMBDA_EXEC_WRAPPER`.
   */
  runtimeEnvVars?: readonly string[];
  /**
   * Library wrappers that return the function they were handed. A call to
   * the `name` that `module` exports resolves to its `argument`-th
   * argument. See `TransparentWrapper`.
   */
  transparentWrappers?: TransparentWrapper[];
  /**
   * Guards, pipes and middleware from a library, with the statuses they
   * send: 401 for Hono's `basicAuth`, and none for `cors`, which lets
   * every request through. A route gets a gap for one that isn't here.
   * See `LibraryWrapper`.
   */
  libraryWrappers?: readonly LibraryWrapper[];
  /**
   * Where the framework hands a handler's rejected promise to the error
   * handlers only from some version on. A throw in an async route leaves
   * it as a rejection, so on an older version it reaches no handler.
   */
  asyncRejections?: AsyncRejections;
  /**
   * Parameter decorators whose call is the value a container passes
   * in. A constructor parameter written `@InjectRepository(User) repo`
   * then reads as that call, and a pack can match `this.repo.find()` by
   * the decorator it came from.
   */
  parameterSuppliers?: ParameterSupplier[];
  /**
   * What the library reads out of a class body, such as an ORM's
   * association calls. The adapter states the facts each one gives.
   */
  classBodies?: ClassBodyDeclaration[];
  /** What the library's own calls give back, which the shared rules read in a language that declares no return types. */
  words?: PackWords;
  /**
   * Objects whose properties are the process environment, written as
   * the dotted path the code spells, e.g. `"process.env"`. The adapter
   * states a fact for a read off one of these whose index is not a
   * literal, which is how a helper that takes the variable's name as a
   * parameter gets its reads reported at the calls that named them.
   */
  environmentObjects?: string[];
  /**
   * The process's output streams, written the same way, e.g.
   * `"process.stdout"`. The adapter follows each one into the helpers
   * it is passed to, so a write through a stream parameter can say
   * which stream it goes to.
   */
  streamObjects?: string[];
  /**
   * Dotted paths a program assigns its exit code to without ending
   * there, e.g. `"process.exitCode"`. The value assigned, and the
   * argument of a call an `exit` terminal matches, are where the adapter
   * starts when it works out which functions' returns become the code.
   */
  exitCodeWrites?: string[];
  /**
   * Command-line parsers, read in every unit whichever pack found it.
   * Each flag a call to one declares becomes an input read of `--flag`
   * off the parameter the call hands its arguments from, so a command's
   * intent can list its flags under `receives`.
   */
  argumentParsers?: ArgumentParser[];
  /**
   * How this library's client object is constructed, so an operation
   * summary can say which endpoint its calls go to. Each entry is a
   * constructor or factory imported from `importModule`, with
   * `uriProperty` the option key whose value is the endpoint. The
   * adapter reads every construction in the project and stamps the
   * client on each operation summary when exactly one distinct client
   * exists; two or more abstain, unless a call passes its own client.
   */
  graphqlClients?: Array<{
    importModule: string;
    importName: string;
    uriProperty: string;
    /** On a client a call can pass, the option its transport goes in. */
    linkProperty?: string;
    /**
     * How this constructor's cache option installs a fragment
     * registry, for the library whose client can supply fragment
     * definitions at run time. `cacheProperty` is the construction
     * option the cache is passed in, `cacheConstructor` the cache
     * class, and `registryProperty` the cache option that installs
     * the registry. The adapter reads every construction and records
     * whether a registry is configured, absent, or unreadable; a
     * construction it cannot read counts as unreadable, never as
     * absent.
     */
    fragmentRegistry?: {
      cacheProperty: string;
      cacheConstructor: { importModule: string; importName: string };
      registryProperty: string;
    };
  }>;
  /**
   * Which service a client talks to, keyed by the endpoint the
   * construction was read with: the uri literal, or the written
   * expression when the value is computed. The value is the provider
   * workspace name, or the schema file the provider was read from.
   * This is deployment knowledge, so it comes from the pack's own
   * per-project config rather than from the library.
   */
  graphqlClientBindings?: Record<string, string>;
  /**
   * Which service the operations in a set of files talk to, for a
   * project whose one frontend uses two clients. A hook call does not
   * say which client it goes through, so when the sole-client rule
   * cannot decide, these globs do: an operation whose file matches
   * gets the entry's workspace. First matching entry wins.
   */
  graphqlOperationScopes?: Array<{ files: string[]; workspace: string }>;
  /**
   * What happens to an operation whose client no binding or scope ties
   * to a service, in a project with clients for more than one endpoint.
   * `unchecked`, the default, lists it as not checked. `pairWithAll`
   * pairs it with every resolver that serves its fields, and warns that
   * the match is ambiguous.
   */
  graphqlUnboundClients?: "unchecked" | "pairWithAll";
  /**
   * Per-access recognizers, the counterpart to `invocationRecognizers` for
   * values read without a call, such as `process.env.X`. A recognizer is
   * handed a property access, a call or a tagged template, and checks the
   * node itself. The tagged template covers libraries that take a whole
   * template as one argument, like `prisma.$queryRaw` and `gql`. Scope,
   * emission and argument types follow the `invocationRecognizers` rules.
   */
  accessRecognizers?: AccessRecognizer[];
  /** The HTTP requests the library's calls send, which an adapter's client walk reads. */
  requestRecognizers?: RequestRecognizer[];
  /** The rpcs the library's calls send, which an adapter's client walk reads. */
  rpcRecognizers?: RpcRecognizer[];
  /**
   * What the pack wrote as data, for the pack health report. A pack
   * written as a hand-rolled walk leaves it out, and the report says so.
   */
  declarations?: PackDeclarations;
}

/**
 * How much of what a pack matches is declared as data and how much is
 * code, counted for the pack health report. A link given as data can be
 * inspected, serialized and run by any adapter. A link given as a
 * function only runs in its own language. Both are allowed, and the
 * report counts each kind.
 */
export interface PackDeclarations {
  declarations: DeclaredMatch[];
}

/** One thing a pack declared it matches. */
export interface DeclaredMatch {
  /** What it matches, in the pack's own words. */
  name: string;
  /** Links whose answer is data. */
  dataLinks: number;
  /** Links answered with a function, by the question each one asks. */
  functionLinks: string[];
  /**
   * Links whose function reaches the adapter's own syntax tree, by the
   * question each one asks. Reaching the tree needs a separate import,
   * so a pack cannot arrive here without saying so.
   */
  astLinks: string[];
  /** A line of code the pack says this matches, or null when it says none. */
  example: string | null;
}

/**
 * Per-call recognizer hook. `PatternPack.invocationRecognizers` says when
 * it is called and what it returns. A hook that reads a chain of calls
 * once, at the call that ends it, says `claimsChainStart`: the call it
 * claims is the one that starts the chain, the call into the library,
 * so an adapter does not report that call as one it lost.
 */
export type InvocationRecognizer<TCtx = unknown> = ((
  call: unknown,
  ctx: TCtx,
) => Effect[] | null) & {
  readonly claimsChainStart?: true;
  /** How the hook's class container names its class. Unset when that's the class's own name. */
  readonly containerNaming?: readonly ClassNaming[];
};

/**
 * A name for a class as a container: its own name, the string its body
 * assigns to an attribute, `__tablename__ = "recipes"`, or its name in
 * lower case when it inherits one of the bases, as SQLModel's models do.
 */
export type ClassNaming =
  | "className"
  | { readonly attribute: string }
  | { readonly lowerCaseNameOf: readonly Inherits[] };

/** The first of the namings that gives this class a name. */
export function nameForClass(
  namings: readonly ClassNaming[],
  cls: {
    name: () => string | null;
    attribute: (attribute: string) => string | null;
    inherits: (bases: readonly Inherits[]) => boolean;
  },
): string | null {
  for (const naming of namings) {
    const name = namedAs(naming, cls);
    if (name !== null) {
      return name;
    }
  }
  return null;
}

function namedAs(
  naming: ClassNaming,
  cls: Parameters<typeof nameForClass>[1],
): string | null {
  if (naming === "className") {
    return cls.name();
  }

  if ("attribute" in naming) {
    return cls.attribute(naming.attribute);
  }

  return cls.inherits(naming.lowerCaseNameOf)
    ? (cls.name()?.toLowerCase() ?? null)
    : null;
}

/**
 * One HTTP request a call makes, under one construction of the class the
 * call is written in when the URL differs between them.
 */
export interface RequestClaim {
  /** Null when the method is a parameter of the function the call is in, and nothing settles it. */
  readonly method: string | null;
  /** Null when the URL reads as no path, or as only holes and slashes under a host suss did not read. */
  readonly path: string | null;
  readonly host: string | undefined;
  /** What the call does with a redirect, when it says so itself. */
  readonly redirectDelivery?: RedirectDelivery;
  /** How a refused request reaches the caller, when the call, its client or its chain says. */
  readonly failureDelivery?: FailureDelivery;
  /**
   * True when part of the URL comes from a value that did not read and
   * the path does not show it: a fallback's default taken over such a
   * value, as in `${process.env.API_URL ?? ""}/orders`, or a base URL
   * left out of the path. The deployment may send the call elsewhere.
   */
  readonly urlPartUnread?: true;
  /** The holes in the path that are environment variables, whose values may have slashes in them. */
  readonly unreadPathParts?: readonly string[];
  /**
   * True when something written after the method that suss couldn't
   * read may replace it, as `...options` may in `{ method: "DELETE",
   * ...options }`. The method is still the likeliest one.
   */
  readonly methodMayBeReplaced?: true;
  /** The construction of the call's class this request was read under, when the URL differs between them. */
  readonly site?: string;
  /**
   * Set when the call makes a different request under each arm of a
   * branch before it: the arms this request was read under, one entry
   * per condition, with a fork that tests it and the arm of that fork.
   * Empty when the arms that give this request share none. An adapter
   * turns each into the condition its arm runs under.
   */
  readonly arms?: readonly ForkArm[];
  /** Where the call states the request, for an adapter that reads the call again under other values. */
  readonly read: RequestRead;
}

/** One arm of one fork, the fork as the adapter's source keys it. */
export interface ForkArm {
  readonly at: string;
  readonly arm: number;
}

/**
 * Where a call states the parts of one request, and the base its client's
 * construction puts in front. TypeScript reads a wrapper's library call
 * again under each caller's arguments, so it needs to know which argument
 * says what, and the base apart from the call's own URL.
 */
export interface RequestRead {
  /** The methods table entry the call matched, or null for a call of the client itself that no entry shares. */
  readonly entry: string | null;
  /** Where the call states its URL. */
  readonly url: ArgumentPlace;
  /** The method the table writes, or where the call states it and what it sends when it states none. */
  readonly method:
    | string
    | { readonly at: ArgumentPlace; readonly default?: string };
  /** Where the call passes its options object, when the table says. */
  readonly options?: ArgumentPlace;
  /**
   * The base the client's construction states, when it states one, and
   * how the library puts a path under it. A base appended to that has a
   * hole has no path.
   */
  readonly base?: UrlTarget & {
    readonly joins: "appended" | "resolved" | "asWritten";
  };
  /**
   * Set when the construction states a base suss did not read in full
   * and the path leaves it out, so a call read again under a caller's
   * values leaves it out too.
   */
  readonly baseUnread?: true;
  /** The values the call states its method and host as, for an adapter that asks where they came from. */
  readonly stated?: StatedRequest;
  /**
   * Set when the call the claim is made at sends a request another call
   * built, as `client.Do(req)` sends what `http.NewRequest(...)` built.
   * `url`, `method` and `options` are places on that other call, or the
   * argument the request is passed in when suss read no call that built
   * it. An adapter that reads the claim's call again under a caller's
   * values finds nothing of the request there.
   */
  readonly sentLater?: true;
  /** The parts of the request other than its method and URL, where the declaration says to read them. */
  readonly parts?: readonly RequestPartRead[];
}

/** One part of a request other than its method and URL, and what the program states for it. */
export interface RequestPartRead {
  readonly part: "body" | "query" | "headers" | "auth";
  /**
   * The method of the call made on the request that sets the part, `json`
   * in `.json(&order)`, or null for an argument of the call that builds
   * the request, as the body is in `http.NewRequest(method, url, body)`.
   */
  readonly setBy: string | null;
  /**
   * What the program passes for the part: the first argument of the call
   * that sets it, or the argument itself. For a body the program encoded
   * before passing it, the value that went into the encoder. Null for a
   * call that sets the part and passes nothing.
   */
  readonly value: ValueOps | null;
  /** How the program encoded the body before passing it, `json` for `JSON.stringify(order)`. */
  readonly encoding?: string;
}

/**
 * The values a request states. The host is read out of a URL, or given
 * on its own, as `Net::HTTP.new(host, port)` gives it.
 */
export interface StatedRequest {
  readonly method?: ValueOps;
  readonly host?: { readonly value: ValueOps; readonly within: "url" | "host" };
}

/** One argument of a call, by position or by keyword, and the properties read inside it. */
export interface ArgumentPlace {
  readonly at: number;
  readonly keyword?: string;
  readonly property?: readonly string[];
}

/** A method on the response that raises when the request failed, `r.raise_for_status()`. */
export interface RaisesOnFailure {
  readonly method: string;
  /** The statuses it returns for. It raises for any other. */
  readonly passes: StatusBounds;
  /** The class it raises, by its path in the pack's `libraryExceptions`. */
  readonly raises: string;
}

/** What the library's response object gives a caller, by what each member means. */
export interface ClientResponse {
  /** Members whose value is the status code: `status_code`. */
  readonly statusCode?: readonly string[];
  /** Members that say the request succeeded, a status in 200 to 299: `ok`. */
  readonly success?: readonly string[];
  /** Members that say the status is in a range, both ends included: httpx's `is_error`, 400 to 599. */
  readonly statusRanges?: Readonly<Record<string, StatusBounds>>;
  /** The method that raises unless the status is one it passes: `raise_for_status` in requests. */
  readonly raisesOnFailure?: RaisesOnFailure;
  /** Members that give the body: `json`, `text`. An empty list says the call resolves to the body itself. */
  readonly body?: readonly string[];
  /** Members that give the headers. */
  readonly headers?: readonly string[];
  /** Whether a refused request comes back as a response, raises where it was made, or can do either. */
  readonly failureDelivery?: FailureDelivery;
  /** Whether the client follows a redirect itself or hands the 3xx back. */
  readonly redirectDelivery?: RedirectDelivery;
  /** The option one call passes to change `redirectDelivery` for itself. */
  readonly redirectOption?: RedirectOption;
  /** The option a call or its client passes to change `failureDelivery`. */
  readonly failureOption?: FailureOption;
  /**
   * Set when a call resolves to a plain object, as openapi-fetch's
   * `{ data, error, response }` is. A copy written with a spread of it,
   * `{ ...result, data }`, then keeps every member it does not write
   * over. A fetch `Response` keeps none, since `ok` and `status` are
   * getters on its class.
   */
  readonly plainObject?: true;
  /**
   * Where the reply reaches the caller. Absent means off the value the
   * call returns, through the members above, which is how an HTTP
   * client's response is read.
   */
  readonly delivery?: ResponseDelivery;
}

/**
 * Per-call hook for a library that sends HTTP requests. The adapter calls
 * it on every call its client walk visits, with the ops on the context
 * as an invocation recognizer gets them, and builds a client unit around
 * each claim from the function the call is written in. Null, or none, is
 * no request.
 */
export type RequestRecognizer<TCtx = unknown> = ((
  call: unknown,
  ctx: TCtx,
) => readonly RequestClaim[] | null) & {
  /** What a caller can read off the response, which every claim's unit says. */
  readonly response: ClientResponse;
  /**
   * The method names whose calls the hook reads: the methods table's
   * entries in the order the pack wrote them, which a claim's
   * `read.entry` is one of, then the methods of the calls that send a
   * request another call built, as `Do` sends what `NewRequest` built.
   */
  readonly entries: readonly string[];
  /**
   * The path of properties on the client where the library keeps a base
   * URL for every client built without one, `["defaults", "baseURL"]`
   * for axios. An adapter notes the program's writes to it, which
   * `CallOps.propertyWrites` gives back.
   */
  readonly defaultBase?: readonly string[];
  /**
   * A path on the client the program sets the base through after the
   * client is built, by assigning to it or by calling it, as
   * `client.setConfig({ baseUrl })` does for hey-api. An adapter notes
   * both, and `CallOps.propertyWrites` gives them back.
   */
  readonly baseReset?: readonly string[];
  /**
   * Whether the call is one of this chain's whose declaration leaves its
   * arguments alone. It matches the call the way the recognizer does and
   * reads none of its arguments, so the value engine can ask it while it
   * reads another call. Left out when no declaration in the chain says so.
   */
  readonly leavesArgumentsAlone?: (call: unknown, ctx: TCtx) => boolean;
};

/**
 * One rpc a call sends: the method it calls on a stub, and the service
 * the stub was built for. The adapter builds a client unit around each
 * claim, with an `rpc` binding made from these parts.
 */
export interface RpcClaim {
  /** The wire the library speaks. */
  readonly transport: RpcTransport;
  /** Null when the code never says the proto package. */
  readonly package: string | null;
  /** Null when the code does not say which service the stub is for, as with a stub a container injects. */
  readonly service: string | null;
  /** The method as the call spells it, `addItem` in grpc-js for the `AddItem` a `.proto` declares. */
  readonly method: string | null;
  /** How this call's reply reaches the caller, when it differs from the recognizer's `response.delivery`. A server stream gives `elements`. */
  readonly delivery?: ResponseDelivery;
  /** The sentence saying why the claim has no service or no method, for the list of calls nothing pairs. */
  readonly unread?: string;
  /** What the claim's unit says under `metadata.rpc`, such as the streaming kind and how its library spells a field. */
  readonly metadata?: RpcMetadata;
}

/**
 * Per-call hook for a library that sends rpcs. The adapter calls it on
 * every call its client walk visits, as it calls a `RequestRecognizer`,
 * and builds a client unit around each claim from the function the call
 * is written in. Null, or none, is no rpc.
 */
export type RpcRecognizer<TCtx = unknown> = ((
  call: unknown,
  ctx: TCtx,
) => readonly RpcClaim[] | null) & {
  /** What a caller reads off the reply, which every claim's unit says. */
  readonly response: ClientResponse;
};

/**
 * Per-access recognizer hook. `PatternPack.accessRecognizers` says when
 * it is called and what it returns.
 */
export type AccessRecognizer<TCtx = unknown> = (
  access: unknown,
  ctx: TCtx,
) => Effect[] | null;

/**
 * The parent unit a `subUnits` hook works inside. `func` is opaque because
 * each adapter has its own function-root type.
 */
export interface DiscoveredSubUnitParent {
  /** Handle to the parent's function body. Opaque at extractor level. */
  func: unknown;
  /** Discovered name of the parent (e.g. "Counter"). */
  name: string;
  /** Kind of the parent (usually "component", "handler", etc.). */
  kind: string;
}

/**
 * One top-level unit a declared discovery pattern found. The adapter
 * widens it into its own internal unit type and runs it through the
 * normal extraction pipeline. `func` is whatever the adapter's primitive
 * returned, and the adapter narrows it to its function-root type
 * (`FunctionRoot` in `@suss/adapter-typescript`).
 */
export interface DiscoveredCustomUnit {
  /** Function body handle, opaque here. */
  func: unknown;
  /** IR code-unit kind (e.g. "component", "handler"). */
  kind: string;
  /** Discovered name (e.g. "UserCard"). */
  name: string;
  /**
   * The module the unit is exported from and its export name, when the
   * pack states them. Server actions use this so intent and keyed pairing
   * can refer to them. The adapter puts both on the function-call binding.
   */
  functionCallInfo?: { module: string; exportName: string };
  /**
   * Terminal patterns to extract from this unit's body. Defaults to
   * the pack-level `terminals` when unset.
   */
  terminals?: TerminalPattern[];
  /**
   * Input mapping for this unit. Defaults to the pack-level
   * `inputMapping` when unset.
   */
  inputMapping?: InputMappingPattern;
  /**
   * The REST route for a unit found through an external manifest, such as
   * a SAM template's `Events` block, instead of an in-code registration.
   * The adapter builds a `rest` binding from it, the same one a NestJS
   * controller gets. Leave either half null when the source does not
   * state it; a binding missing one pairs with nothing.
   *
   * A function bound to several routes returns one unit per route. The
   * per-file claim dedup keys on function, kind, method and path, so all
   * of them are kept.
   */
  routeInfo?: { method: string | null; path: string | null };
  /**
   * GraphQL field identity for units a callback discovers against an
   * external manifest rather than an in-code resolver map. AppSync
   * routes a field to a Lambda in the deploy template, so the field is
   * the boundary that code serves. When set, the adapter builds a
   * `graphql-resolver` binding from `(typeName, fieldName)`, which
   * pairs with the operations a client sends.
   */
  resolverInfo?: {
    typeName: string;
    fieldName: string;
    /** The binding's transport, when the units spell it apart from the pack's protocol. */
    transport?: string;
  };
  /**
   * Message-bus channel identity for consumer units a callback discovers
   * against a subject the code itself gives (a handler factory whose
   * config states the subject it expects). When set, the
   * adapter builds a `message-bus` binding from `(messageBus, channel)`,
   * which pairs with producers sending on the same channel.
   */
  channelInfo?: {
    messageBus: MessageBusSemantics["messageBus"];
    /** Null when the pack knows the wire but not the channel on it. */
    channel: string | null;
  };
  /**
   * The rpc method a handler serves, for a unit a pack found registered
   * for a service. The adapter builds an `rpc` binding from it. A part
   * the source does not state is null, and a binding with no service or
   * no method pairs with nothing.
   */
  rpcInfo?: {
    transport: RpcTransport;
    package: string | null;
    service: string | null;
    method: string | null;
  };
  /**
   * The deployed unit this one is, for a unit nothing else routes to.
   * A Lambda with no event source in its template is reached by being
   * invoked by name, so its own platform and name are the boundary, and
   * the adapter builds a `unit-invocation` binding from them. Set it
   * where a unit would otherwise fall back to a keyless function-call.
   */
  invocationInfo?: DeployableUnit;
  /** The thing that gets deployed and runs this unit, when known. */
  deployableUnit?: DeployableUnit;
  /**
   * The parameters the platform fills with an object of its own when it
   * calls the unit, such as the `env` a Worker's `fetch(request, env)` is
   * handed. The adapter states `handedIn` on each before it reads the
   * unit's body, so a read chain off `handedIn(name)` finds the reads.
   */
  handedIn?: readonly HandedInParameter[];
  /**
   * Metadata merged onto the resulting summary's `metadata` field.
   */
  metadata?: Record<string, unknown>;
  /**
   * Where a unit with no function is written, as the adapter's own node:
   * a route whose handler settles to no function, or an entry that could
   * not be read. The unit is a boundary announced there.
   */
  announcedAt?: unknown;
  /** `label` when the name was made up for a reader, such as a route's path, rather than bound in the program. */
  nameKind?: "binding" | "label";
  /** The sentence saying why the unit claims no boundary. */
  unreadBinding?: string;
}

/** A parameter the platform fills, by its position and the name a read chain asks for it under. */
export interface HandedInParameter {
  readonly at: number;
  readonly name: string;
}

/**
 * One child unit a pack's `subUnits` hook built. The adapter extracts and
 * assembles it the same way as a top-level unit.
 */
export interface DiscoveredSubUnit {
  /** Function body handle, opaque here. */
  func: unknown;
  /** IR code-unit kind (e.g. "handler"). */
  kind: CodeUnitKind;
  /** Qualified name (e.g. "Counter.button.onClick"). */
  name: string;
  /**
   * Terminal patterns to extract from this sub-unit's body. When unset it
   * defaults to `return` and `throw`, which suits handlers and effects.
   */
  terminals?: TerminalPattern[];
  /**
   * Input mapping for this sub-unit. When unset it defaults to an empty
   * positional mapping, so an event handler with one argument should pass
   * `{ type: "positionalParams", params: [{ position: 0, role: "event" }] }`.
   */
  inputMapping?: InputMappingPattern;
  /**
   * Metadata merged onto the resulting summary's `metadata` field.
   * Packs use this to stamp provenance (`metadata.react = { kind: "handler", ... }`).
   */
  metadata?: Record<string, unknown>;
}

/** Merges the metadata a pack stamped on a claim onto the claim's summary, the same way in every adapter. */
export function stampClaimMetadata(
  summary: BehavioralSummary,
  subUnit: DiscoveredSubUnit,
): void {
  if (
    subUnit.metadata !== undefined &&
    Object.keys(subUnit.metadata).length > 0
  ) {
    summary.metadata = { ...(summary.metadata ?? {}), ...subUnit.metadata };
  }
}
