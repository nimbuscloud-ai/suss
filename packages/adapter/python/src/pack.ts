/**
 * The contract a Python pack is written against.
 *
 * It is separate from the TypeScript adapter's `PatternPack` on purpose. That
 * type dispatches its discovery variants through handlers built on ts-morph,
 * and Python's two kinds of route have no exact match in its union. Each
 * language keeps its own match patterns until a second implementation shows
 * which parts the two have in common.
 *
 * A pack is plain data under the same rule the TypeScript packs follow: it
 * describes what a library defines, and nothing a project chose.
 */

import type {
  MessageBusTechnology,
  RequestSpellingMetadata,
} from "@suss/behavioral-ir";
import type {
  ClassBodyDeclaration,
  DeclaredDiscoveryPattern,
  EntryPick,
  FrameworkCatches,
  InvocationRecognizer,
  LibraryEnvVars,
  LibraryVersions,
  OtherMethods,
  PackWords,
  PatternPack,
  ReceiverOrigin,
  RequestRecognizer,
  RouteTableDeclaration,
  ServingCall,
  TestCasesMatch,
} from "@suss/extractor";
import type { CallbackMethod, Chain } from "@suss/recognize";
import type { UnwrapsByName } from "@suss/resolution";

export interface PythonPack {
  name: string;
  /**
   * Part of the cache key. Bump it on any change that affects the units a
   * pack discovers or the summaries it produces. The CLI also adds a hash
   * of the loaded pack file and its config to the key, so a pack run
   * through the CLI invalidates the cache on an edit whether or not it
   * declares a version.
   */
  version?: string;
  /**
   * Given the `.py` files a run is about to walk, returns the other files
   * in the project this pack reads. Their content goes into the cache key
   * along with the pack's config, so editing one of them re-extracts
   * instead of returning the cached summaries.
   */
  discoveryInputs?: (files: readonly string[]) => string[];
  /** Wire protocol for the produced boundary bindings, e.g. "http". */
  protocol: string;
  /** True when the framework matches routes in registration order rather than by path specificity. */
  routesInOrder?: boolean;
  discovery: PythonDiscoveryPattern[];
  /** Patterns every adapter reads the same way, through the module ops over this adapter's facts. */
  declaredDiscovery?: DeclaredDiscoveryPattern[];
  /** Environment variables the library reads from its own installed code, where no walk over the project goes. */
  libraryEnvVars?: LibraryEnvVars[];
  /**
   * Wrapper modules around the library that a person lists when
   * configuring the pack. The library's own module does not go here. The adapter
   * reports each of these that no file in the run imports, since
   * otherwise it would match no decorator and nothing would say why (#188).
   */
  projectModules?: string[];
  /** What `RouteConventions` calls the same, for a library with no routes, such as an HTTP client. */
  statusCodeConstants?: Record<string, number>;
  /** The library's exception classes, for a library with no routes. */
  libraryExceptions?: Record<string, PyLibraryException>;
  /** The requests the library sends, as a pack declared with `@suss/recognize` compiles them. */
  requestRecognizers?: readonly RequestRecognizer[];
  /**
   * What the library reads out of a model's class body: a field assigned
   * from the library's own relationship callable reaches another model.
   */
  classBodies?: ClassBodyDeclaration[];
  /** What the library's own calls give back, `session.get(User, id)` one `User`, as a `pack()` pack states it. */
  words?: PackWords;
  /** Which of the library's classes return themselves from `__enter__`, so a `with` block gets the object itself. */
  contextManagers?: PyContextManager[];
  /**
   * The hooks a pack declared with `@suss/recognize` compiles to. Each one
   * is run over every call in a body, with the ops over the facts on its
   * context, as the TypeScript adapter runs them.
   */
  invocationRecognizers?: readonly InvocationRecognizer[];
  /**
   * The same pack's hooks for a statement written as SQL, which TypeScript
   * also runs over a tagged template. Python has none, so these run over
   * every call too.
   */
  accessRecognizers?: readonly InvocationRecognizer[];
  /**
   * The hook a pack declared with `@suss/recognize` has for a callback a
   * call writes in place. It is run over each function whose body the
   * run reads, and each lambda it claims gets a summary of its own.
   */
  subUnits?: PatternPack["subUnits"];
  /** Functions the library exports that hand back the argument at `argument`, such as a decorator that returns the function it was given. */
  transparentWrappers?: UnwrapsByName[];
  /**
   * The objects the library puts the request on for a route to read,
   * such as Flask's module-level `request`. A route is handed no
   * parameter for them, so without this a value read off one is not
   * known to come from the request.
   */
  requestObjects?: RequestObject[];
  /** Where a route reads each part of the request, recorded on every route the pack finds. */
  requestSpelling?: RequestSpellingMetadata;
  /** Where a route reads which method the request used, in the same words, for a route that serves several and tests it. */
  requestMethod?: string[][];
  /** How the library's test runner collects tests, so a PRD scenario can say which test covers it. */
  tests?: PyTestCases[];
  /** How the library runs a project function as a background job, and the calls that enqueue one. DESIGN.md says how each is read. */
  jobQueues?: PyJobQueue[];
  /**
   * For a REST framework, what else serves a request that no route in
   * the table matches, and where the adapter reads each part. A check
   * reports a call to a path no route serves only in a service whose
   * packs all state this.
   */
  servedBeside?: PyServedBeside;
}

/**
 * What a Python framework serves beside the routes its pack reads. The
 * DESIGN.md section "What serves requests beside the routes" says what
 * the adapter adds to it and how each part is read.
 */
export interface PyServedBeside {
  /** The objects the framework serves requests through, such as the app, a router and a blueprint. */
  servers: readonly PyServer[];
  /**
   * Library calls handed a server or its members that add no route, such
   * as `uvicorn.run(app)` or a test client. A server handed to any other
   * library call may serve any path.
   */
  runners?: readonly ReceiverOrigin[];
  /** The methods that get a response at a route's path though the route doesn't list them. */
  otherMethods?: OtherMethods;
}

export interface PyServer {
  /** The calls that return one. */
  made: ReceiverOrigin;
  /**
   * Where a path a call on it states is served: at that path, on the
   * app, or under a prefix this reading does not put together, on a
   * router or a blueprint, so such a call may serve any path.
   */
  paths: "asWritten" | "underPrefix";
  /** Whether a path a call on it states is served under each path the app registers it at, as a Flask blueprint's is, when the reading finds every registration. */
  servedWhereRegistered?: true;
  /** Paths the framework serves of its own accord, each moved or turned off by a keyword of the construction. */
  builtIn?: readonly PyBuiltInPath[];
  /** The folder of static files the construction states, which the framework serves at a path of its own. */
  staticFolder?: PyStaticFolder;
  /** Keywords that hand the construction routes, middleware or handlers the pack does not read. */
  unreadKeywords?: readonly string[];
  /** The methods called on it that serve requests beside the routes the pack reads, by method name. */
  calls: Readonly<Record<string, PyServingCall>>;
  /**
   * Its methods and attributes that cannot serve a request, such as
   * FastAPI's `on_event` or Flask's `config`. Any other method the pack
   * does not read may serve any path, and so may any other attribute
   * that has a method called on it or is passed on.
   */
  inert?: readonly string[];
}

export interface PyBuiltInPath {
  /** The keyword that moves it, or turns it off when it is `None` or `False`. Unset for a path no keyword changes. */
  keyword?: string;
  /** The path when the keyword is left out. */
  path: string;
  methods: readonly string[];
  /**
   * `app` serves it at the path as written. `routes` serves it under the
   * prefix the app gives the pack's routes, which this reading does not
   * put together, so it is listed under every prefix of every route.
   */
  under: "app" | "routes";
}

export interface PyStaticFolder {
  /** The keyword that states the folder, and the folder when it is left out, or null for none. */
  folder: { keyword: string; default: string | null };
  /** The keyword that states the path the folder is served at. Left out, it is `/` and the folder's last name. */
  urlPath: string;
  /** How many arguments come before these two, so a call that passes more by position may state either. */
  positionalBefore: number;
  methods: readonly string[];
}

/** What a call on a server registers. */
export type PyServingCall =
  | PyRouteCall
  | PyMountCall
  | PyMiddlewareCall
  | PyErrorHandlerCall;

/** A route the pack's table does not read, such as `add_api_route` on FastAPI or `route` on a Flask app. */
export interface PyRouteCall {
  serves: "route";
  path: readonly EntryPick[];
  /** The methods it serves: fixed, or read from a list the call passes, with those it serves when the call passes none. Unset `unstated` means any. */
  methods:
    | readonly string[]
    | { pick: EntryPick; unstated?: readonly string[] };
  /** Set where a route this call adds for GET also serves HEAD, though the framework's own routes don't. */
  headOnGet?: LibraryVersions;
}

/** Another app, a blueprint or a static file server mounted at a path. */
export interface PyMountCall {
  serves: "mount";
  at: readonly EntryPick[];
  app: readonly EntryPick[];
  /** Where the mounted value's construction states a path of its own, which the framework uses when the mount states none. */
  ownPath?: readonly EntryPick[];
  /** Calls whose result serves static files, such as `StaticFiles(...)`. */
  staticServers?: readonly ServingCall[];
  /** Leave out a value the pack's route table reads as the carrier of a root, such as the blueprint a flask-restx `Api` is built on. */
  exceptCarriers?: true;
}

/** Middleware added by a call, which may respond to any request itself unless it is one of `known`. */
export interface PyMiddlewareCall {
  serves: "middleware";
  middleware: readonly EntryPick[];
  /** The middleware the library ships, and the methods each responds to on its own, none for most. */
  known: readonly PyKnownMiddleware[];
}

export interface PyKnownMiddleware {
  module: string;
  names: readonly string[];
  /** The methods it responds to on any path, as CORS middleware responds to a preflight `OPTIONS`. */
  respondsTo: readonly string[];
}

/** An error handler added by a call, which may serve a path no route serves when it handles the library's not-found error. */
export interface PyErrorHandlerCall {
  serves: "errorHandler";
  handles: readonly EntryPick[];
  notFound: PyNotFound;
}

/** The error a library raises for a path no route serves, and the ways a handler can be registered for it. */
export interface PyNotFound {
  status: number;
  /** The modules whose exception classes may be it, or one it descends from. */
  modules: readonly string[];
  /** The language's classes it descends from, so that a handler registered for one catches it too. */
  ancestors: readonly string[];
}

/**
 * A library that runs a project's functions off a queue, such as Celery.
 * A function under one of `taskDecorators` becomes a consumer unit, and a
 * call that enqueues it becomes a `message-send` on the same channel.
 * Every name here is one the library defines.
 */
export interface PyJobQueue {
  /** The bus the bindings say, `celery`. */
  messageBus: MessageBusTechnology;
  /** The module the library's decorators and app class come from, `celery`. */
  module: string;
  /** Decorators that make a function a task: `shared_task`, and `task` on the app. */
  taskDecorators: string[];
  /** The keyword a task decorator takes the task's name under: `name`. */
  nameKeyword: string;
  /** The keyword a task decorator takes its queue under: `queue`. */
  queueKeyword: string;
  /** What the library calls a task whose decorator gives no name. */
  defaultName: PyDefaultTaskName;
  /** Methods on a task that enqueue it, and where each takes the task's arguments. */
  enqueueMethods: PyEnqueueMethod[];
  /** Methods on the app that enqueue a task by its name, `send_task`. */
  sendByName?: PySendByName[];
  /** The app's class, and the objects the module exports that stand for the app: `Celery`, `current_app`. */
  apps: string[];
}

/**
 * `modulePath` is Celery's: the dotted path of the module the function
 * is written in, a dot, and the function's name.
 */
export type PyDefaultTaskName = "modulePath";

/** Where a method takes one of its inputs: a position, a keyword, or both. */
export interface PyCallArgument {
  argument?: number;
  keyword?: string;
}

/**
 * How an enqueue call passes the task's arguments. `spread` passes them
 * as the call's own, `delay(a, b, c=1)`. `packed` passes the positional
 * ones as one sequence and the keyword ones as one mapping,
 * `apply_async((a, b), {"c": 1})`.
 */
export type PyTaskArguments =
  | { type: "spread" }
  | { type: "packed"; args: PyCallArgument; kwargs: PyCallArgument };

export interface PyEnqueueMethod {
  /** The method's name, `delay`. */
  method: string;
  arguments: PyTaskArguments;
}

export interface PySendByName {
  /** The method's name, `send_task`. */
  method: string;
  /** Where it takes the task's name. */
  name: PyCallArgument;
  /** Where it takes the task's arguments. */
  arguments: PyTaskArguments;
}

/**
 * How a test runner finds tests and what it runs around each one. Every
 * name here is one the runner itself defines or documents; a project's
 * own conventions come through the files the cases list. DESIGN.md says
 * how the adapter reads each field.
 */
export interface PyTestCases {
  /** The cases the runner collects and what it calls before each, which `@suss/recognize` reads. */
  cases: TestCasesMatch;
  /** Markers whose string arguments are the fixtures every test under them runs through, as dotted names: `pytest.mark.usefixtures`. */
  usesFixtureMarkers: string[];
  /** Decorators that declare a fixture, as dotted names: `pytest.fixture`. */
  fixtureDecorators: string[];
  /** The keyword on a fixture decorator that renames the fixture: `name`. */
  fixtureNameKeyword: string;
  /** The keyword on a fixture decorator that runs it before every test in its scope: `autouse`. */
  autouseKeyword: string;
  /** Files whose fixtures apply to every test under their directory: `conftest.py`. */
  sharedFixtureFiles: string[];
  /** Parameters the runner fills with something other than a fixture, which are never looked up: `self`, `request`. */
  reservedParameters: string[];
}

export type PythonDiscoveryPattern =
  | DecoratedClassRoute
  | DecoratedFunctionRoute;

/**
 * Classes whose `__enter__` returns the object it was called on, so
 * `with X() as y` binds `y` to the `X()` the block opened. Python lets
 * `__enter__` return anything, so only the library that wrote the class
 * knows this, and a pack declares it only for its own library's classes.
 */
export interface PyContextManager {
  /** The module the classes come from, `httpx`. */
  module: string;
  /** The class names the library documents as returning self. */
  returnsSelf: string[];
}

/** An object a module exports that a route reads the request off. */
export interface RequestObject {
  module: string;
  name: string;
}

/** Conventions both kinds of route share. Each one describes what the library does, never a project's choice. */
export interface RouteConventions {
  /** How the library writes a path parameter. DESIGN.md lists the syntaxes the adapter reads. */
  pathParamSyntax?: string;
  /** Set it only when the library itself binds an annotated local class to the request body. */
  annotatedClassIsRequestBody?: boolean;
  /**
   * Callables the library uses to inject a parameter instead of reading it
   * off the request, such as FastAPI's `Depends` and `Security`. The server
   * supplies the value and the client sends nothing, so a parameter
   * defaulted to one of them is not part of the request, whatever its
   * annotation says.
   */
  injectedParameterCallees?: string[];
  /**
   * Classes the library supplies a parameter for when the parameter is
   * annotated with one, by dotted path, such as FastAPI's
   * `fastapi.Request` and `fastapi.BackgroundTasks`. The client sends
   * nothing for such a parameter either.
   */
  injectedParameterTypes?: string[];
  /** Which of those classes are the request itself, and the role a parameter annotated with one gets. */
  requestParameters?: { types: string[]; role: string };
  /** The status the library returns for a declared response when the route does not set one. */
  defaultStatusCode?: number;
  /**
   * Set it only when the library reads a status out of the tuple a handler
   * returns, as Flask does with `return body, 201`. Without it, every return
   * is reported at the library's default status, including a route that
   * sets its own.
   */
  statusFromReturnedTuple?: boolean;
  /**
   * The library's own callables that end the request with a status, such
   * as FastAPI's `HTTPException` and Flask's `abort`. A `raise` of one in a
   * route body becomes the response the library sends. A raise of anything
   * the list does not cover becomes a throw with no status.
   */
  responseStatusCalls?: PyStatusCall[];
  /**
   * The classes those callables raise, by the path each is defined at, as
   * in `starlette.exceptions.HTTPException`. An `except` around a call
   * that raises one catches it when it lists the class or one above it.
   */
  libraryExceptions?: Record<string, PyLibraryException>;
  /** The exceptions the library sends a response for by itself, ahead of some of the project's error handlers. */
  handledByLibrary?: PyHandledByLibrary;
  /**
   * The library's own classes that are sent as the response when a body
   * returns an instance, and where each takes the status, as in Starlette's
   * `JSONResponse(status_code=...)`. Returning one gives that status, and
   * returning anything else keeps the declared one.
   */
  responseConstructors?: PyStatusCall[];
  /**
   * How a route sets the status of a response before the library sends
   * it, `response.status_code = 202`. A return sends the last status set
   * on its path.
   */
  statusWrites?: PyStatusWrites;
  /**
   * The callables that say which part of the request a parameter is read
   * from, by the callee's name, written as the default or inside
   * `Annotated[...]`: FastAPI's `x_tenant_id: str = Header()` is a header.
   */
  parameterSources?: Record<string, ParameterSource>;
  /** The keyword those callables take a field's name under when it differs from the parameter's, FastAPI's `alias`. */
  parameterAliasKeyword?: string;
  /** The ways the library runs a project's own function around a route. DESIGN.md lists what each one covers. */
  wrappers?: PyWrapperForm[];
  /**
   * The status the library itself responds with, before the handler runs,
   * when a request input the route declares does not validate. FastAPI
   * sends 422. Unset means the library checks nothing on its own.
   */
  validationFailureStatus?: number;
  /** The exception it raises to send that, by its path in `libraryExceptions`, so an error handler registered for it sends its own response. */
  validationFailureRaises?: string;
  /** What the library checks a declared input against, so a route whose inputs all take any text isn't given that status. */
  requestChecks?: RequestChecks;
  /** The decorators that have the library check a request before it calls the function under them. */
  checkingDecorators?: readonly PyCheckingDecorator[];
  /**
   * The number each of the library's status constants is, keyed by the
   * module and name it is imported as (`fastapi.status.HTTP_404_NOT_FOUND`),
   * for a project read without the library installed.
   */
  statusCodeConstants?: Record<string, number>;
}

/**
 * The exceptions a library sends a response for by itself. FastAPI
 * registers a handler for `HTTPException`, so a project's handler for
 * `Exception` never gets one.
 */
export interface PyHandledByLibrary {
  /** The classes, by their paths in `libraryExceptions`. */
  classes: readonly string[];
  /**
   * When the library's turn comes. `nearestClass` hands an exception to
   * the handler for the class nearest it, the library's and the project's
   * alike. `beforeDefault` comes after the project's handlers for a
   * class, and before the one registered for none.
   */
  turn: FrameworkCatches["turn"];
}

/** The part of the request a parameter declared with one callable is read from. */
export interface ParameterSource {
  /** The role the parameter gets, `headers` for FastAPI's `Header`. */
  role: string;
  /** What the library writes in place of `_` in the field's name, `-` for a FastAPI header. */
  underscoresAs?: string;
}

/** What narrows an input the library validates, beyond the type the parameter is annotated with. */
export interface RequestChecks {
  /**
   * The keywords that set a constraint, on a call that says where a
   * parameter comes from or inside its annotation: `max_length` in
   * `Query(max_length=3)` and in `constr(max_length=3)`.
   */
  constraintKeywords: readonly string[];
  /**
   * The keywords that set a constraint only under some versions, on the
   * call that says where a parameter comes from, and which versions those
   * are, as a sentence without its period.
   */
  versionedConstraints?: Readonly<Record<string, string>>;
  /** The keywords a parameter source takes a default under. Its first argument is one too. */
  defaultKeywords: readonly string[];
  /** Library types that refuse some text, by dotted path, `pydantic.EmailStr`. */
  narrowTypes: readonly string[];
  /**
   * What each path converter hands over, as the types that take all of
   * it: `integer`, `number`, or a dotted path. The router refuses other
   * text itself, so `{id:int}` with `id: int` never fails validation.
   */
  pathConverters: Readonly<Record<string, readonly string[]>>;
  /** The keyword an injector takes its function under. Its first argument is one too. */
  dependencyKeyword: string;
  /** The library's own dependencies whose inputs it validates, by dotted path, each with the part of the request it reads, `requestBody`. */
  checkedDependencies: Readonly<Record<string, string>>;
  /** Modules whose classes make dependencies that validate nothing, such as `fastapi.security`. */
  uncheckedDependencyModules: readonly string[];
}

/**
 * A decorator that has the library check a request, and refuse one that
 * fails, before it calls the function under it. flask-restx's `expect`:
 *
 *   @api.expect(order, validate=True)
 */
export interface PyCheckingDecorator {
  /** The method the decorator calls, `expect`. */
  method: string;
  /** The objects with that method. */
  on: ReceiverOrigin;
  /** The keyword that turns the check on. */
  keyword: string;
  /** The calls that make an argument it checks a request against, passed as it is or alone in a list. */
  checks: ReceiverOrigin;
  /** The calls that make an argument it only documents, such as a request parser. */
  documents: ReceiverOrigin;
  /** The status it refuses a request with. */
  status: number;
  /** The exception it raises to send that, by its path in `libraryExceptions`. */
  raises: string;
}

export type PyWrapperForm = PyDependencyForm | PyDecoratedWrapperForm;

/** Where a wrapper is registered, and which routes the registration reaches. */
export interface PyWrapperRegistrar {
  /** The calls that return what the registration is written on: `constructedFrom({ from: ["fastapi"], named: ["APIRouter"] })`. */
  made: ReceiverOrigin;
  /**
   * `everyRoute` for the app, whose registration reaches every route of
   * the pack in the run. `ownRoutes` for a router or a blueprint, whose
   * registration reaches the routes decorated on that same object.
   * `rootRoutes` for a root of the route table, whose registration
   * reaches the routes served from it and not another root's.
   * `mountedRootRoutes` for a router whose registration reaches every
   * route of each root it is mounted on, as an error handler on a
   * flask-restx `Namespace` does.
   */
  covers: "everyRoute" | "ownRoutes" | "rootRoutes" | "mountedRootRoutes";
  /** For an exception handler, when it only runs under a setting of the app: why it may not run, as a sentence without its period. */
  mayNotRun?: string;
  /** For an exception handler, true when one registered here for no class never runs. */
  needsClass?: true;
  /**
   * For an exception handler, true when this object hands an exception to
   * the handler for the class nearest it in its ancestry, as Starlette and
   * Flask do. One without it tries its handlers in the order they were
   * registered, as flask-restx's `Api` does.
   */
  picksNearestClass?: true;
}

/**
 * A project function the library calls before the handler, handed to one
 * of the library's callables, as in FastAPI's `Depends(get_user)`. It can
 * be written as a parameter default, inside `Annotated[...]` on the route,
 * or in a list under `keyword` on the route decorator, a mount call or a
 * registrar. It ends a request only by raising, so every return passes
 * control on to the route.
 */
export interface PyDependencyForm {
  type: "dependency";
  /** The callables that take the function, and where each takes it, as a callbacks chain declares them: `callbacks(...).methods({ Depends: ... }).declared`. */
  handedTo: Chain<CallbackMethod>;
  /** The keyword a list of them is written under: `dependencies`. */
  keyword: string;
  registrars: PyWrapperRegistrar[];
}

/**
 * A project function decorated with a method on the app or a router, such
 * as `@app.middleware("http")` or `@app.before_request`, which the
 * `decorated` discovery member in `@suss/recognize` finds. Which of the
 * three optional fields below is set decides what the function's returns
 * mean. With none set, every return passes the request on.
 */
export interface PyDecoratedWrapperForm {
  type: "decoratedWrapper";
  /** The decorator's method on the registrar: `middleware`. */
  attribute: string;
  registrars: PyWrapperRegistrar[];
  /**
   * The position of the parameter the wrapper calls to run what it
   * wraps, `call_next` at 1 for Starlette middleware. A return before
   * that call ends the request with what is returned.
   */
  continuationParam?: number;
  /**
   * Set when returning a value ends the request and only a bare return
   * passes it on. Flask's `before_request` works this way.
   */
  returnedValueResponds?: boolean;
  /**
   * Set when the library runs the wrapper outside its error handling, so
   * only the handlers for these classes get what it raises, and an
   * `HTTPException` isn't sent with its own status. Starlette runs
   * middleware this way, and there only a handler for `Exception` gets it.
   */
  outsideErrorHandlers?: { exceptFor: readonly string[] };
  /** The parameter position the raised exception is passed at. Set on an exception handler, which runs only when the route raised. */
  throwParam?: number;
  /**
   * The decorator argument that lists the classes an exception handler
   * catches, 0 for `@app.exception_handler(NotFound)`.
   */
  catchesArgument?: number;
  /** What a handler gets when a status is written where its classes go. Unset, suss can't tell what such a handler gets. */
  statusHandlers?: PyStatusHandlers;
  /**
   * The methods on a registrar that register a function of this form
   * without the decorator, by method name, as in
   * `app.add_exception_handler(NotFound, handler)`.
   */
  registeringCalls?: Record<string, PyRegisteringCall>;
  /**
   * The keyword on a registrar's construction whose dictionary maps what
   * each function catches to the function, `exception_handlers` in
   * `FastAPI(exception_handlers={NotFound: handler})`.
   */
  registeringKeyword?: string;
}

/** What an error handler registered for a status gets, as in `@app.exception_handler(404)`. */
export interface PyStatusHandlers {
  /** The class whose errors it gets when they have the status, by its path in `libraryExceptions`. */
  errorsOf: string;
  /**
   * The statuses that mean classes instead, as 500 means `Exception` in
   * Starlette. An empty list is for what no other handler takes.
   */
  forClasses?: Record<number, readonly string[]>;
}

/** Where a registering call takes the function, and what it says the function catches, read the way `catchesArgument` is. */
export interface PyRegisteringCall {
  function: readonly EntryPick[];
  catches?: readonly EntryPick[];
}

/** One order of a call's positional arguments, by index: the one that is always text, and the one giving the status. */
export interface PyStatusOrder {
  text: number;
  status: number;
}

/**
 * One callable that ends the request, and where it takes the status. A
 * call can pass the status by keyword or by position, so a pattern can
 * declare both. When a call writes both, the keyword is used.
 */
export interface PyStatusCall {
  /**
   * The callee as the file imports it, module and name together,
   * `fastapi.HTTPException`, or the name of a method of `on`.
   */
  callee: string;
  /** What the method is called on, as `ns.abort(404)` is on what `Namespace(...)` built. */
  on?: ReceiverOrigin;
  /** The keyword whose value gives the status, FastAPI's `status_code`. */
  statusKeyword?: string;
  /** The index of the positional argument giving the status, 0 for `abort(404)`. */
  statusArgument?: number;
  /**
   * The orders the call takes its positional arguments in, for a callee
   * that takes more than one, in place of `statusArgument`. The library
   * picks the first order whose `text` argument is a string.
   */
  statusOrders?: readonly PyStatusOrder[];
  /**
   * Why a status read by its place in `statusOrders` may be wrong, for a
   * library that changed the order between versions. The response comes
   * out at low confidence with this reason. One that gives its status by
   * keyword, or gives none, doesn't.
   */
  statusOrderDoubt?: string;
  /** What the library sends when the call states no status of its own. */
  defaultStatusCode?: number;
  /** The keyword whose value a returned response sends as a JSON body, FastAPI's `content`. */
  bodyKeyword?: string;
  /** The index of the positional argument giving that body, 0 for `JSONResponse(content)`. */
  bodyArgument?: number;
  /**
   * Set when the call itself raises, as Flask's `abort(404)` does, so it
   * ends the request wherever in an expression it runs. Left out for an
   * exception class, which only ends the request when something raises it.
   */
  raises?: true;
  /** The class in `libraryExceptions` the call raises, or one below it that has the call's status. Left out when the callee is the class. */
  raisedClass?: string;
  /**
   * Set when the call raises no class but `raisedClass`, the classes
   * `libraryExceptions` lists below it, and the classes in `besides`, as
   * Werkzeug's `abort` raises the class it has for the status. Each class
   * in `besides` is a path in `libraryExceptions` or the name of one of
   * Python's own. When suss can't tell the status, a handler may catch
   * the raise only if it catches one of those classes.
   */
  raisesOnlyListed?: { besides?: string[] };
}

/**
 * Where a route sets a status on a response object. A return of a
 * response one of `responseConstructors` built sends the status set on
 * that object. A return of anything else sends the status set on a
 * parameter of one of `injectedTypes`.
 */
export interface PyStatusWrites {
  /** The attributes that set the status, `status_code`. */
  attributes: string[];
  /** The classes the library hands a route as a parameter to set the status on, by dotted path, FastAPI's `fastapi.Response`. */
  injectedTypes?: string[];
}

/** One of a library's exception classes. */
export interface PyLibraryException {
  /** The class it inherits from, by its path in `libraryExceptions`. `Exception` when left out. */
  extends?: string;
  /** The other paths a file can import it by. */
  alsoAt?: string[];
  /** The status a call that ends the request raises this class for. */
  status?: number;
  /**
   * The attribute an instance keeps its status in, `status_code` on
   * Starlette's `HTTPException`, so an exception handler that sends
   * `exc.status_code` sends the status of what was raised. A class
   * below it keeps the status there too.
   */
  statusAttribute?: string;
}

/**
 * A route written as a class decorated with `@ns.route(path)` on a
 * namespace or an API, which the route table in `routes` finds. Each
 * method of the class the table serves becomes its own unit, under the
 * prefixes of what the namespace is mounted on. The decorator's first
 * argument is the route's own path.
 */
export interface DecoratedClassRoute extends RouteConventions {
  type: "decoratedClassRoute";
  /** The library's own module, plus any wrapper module the person configuring the pack lists alongside it. */
  importModule: string[];
  routes: DeclaredRoutes;
}

/**
 * A route written as a function decorated with `@app.get(path)` on an app
 * or a router, which the route table in `routes` finds and serves under
 * the prefixes of the routers it is mounted through. The decorator's
 * first argument is the route's own path.
 */
export interface DecoratedFunctionRoute extends RouteConventions {
  type: "decoratedFunctionRoute";
  /** The library's own module, plus any wrapper module the pack lists alongside it, for the wrappers registered around a route. */
  importModule: string[];
  routes: DeclaredRoutes;
  /** Unset leaves the return annotation as the only source for the response shape. */
  responseModelKeyword?: string;
  /** The decorator's keywords that decide which keys of the response model are sent, and under which names. */
  responseModelOptions?: PyResponseModelOptions;
  /** How the library that validates the route's request and serializes its response decides a model's keys. Unset reads every class as its annotated attributes. */
  models?: PyModelLibrary;
  statusCodeKeyword?: string;
  /**
   * The keyword that says which class in `responseConstructors` a value
   * the handler returns is sent as, FastAPI's `response_class`. That
   * class's default status applies when the route states none.
   */
  responseClassKeyword?: string;
  /**
   * The keyword whose dictionary lists statuses a route may respond
   * with, FastAPI's `responses`, on the route decorator, its router, a
   * mount call above it or the app. Its keys become the route's declared
   * statuses.
   */
  responsesKeyword?: string;
}

/** A route decorator's keywords that decide how its response model is sent. */
export interface PyResponseModelOptions {
  /** Sends each key under its alias. `unstated` is what the library does when the route leaves the keyword out; unset, the model's config decides. */
  byAlias?: { keyword: string; unstated?: boolean };
  /** Leaves out a key whose value is None. */
  excludeNone?: string;
  /** Leaves out a key whose value was never set. A default isn't set. */
  excludeUnset?: string;
  /** Leaves out a key whose value is its default. */
  excludeDefaults?: string;
  /** The attributes to keep. */
  include?: string;
  /** The attributes to leave out. */
  exclude?: string;
  /** The key under which `include` and `exclude` list attributes of every item of a list or a dictionary. */
  everyItem?: string;
  /** The classes whose instance the library sends as it is, past the response model, when a handler returns one. */
  sentAsWritten: readonly string[];
}

/**
 * A library whose models a route validates its request against and
 * serializes its response with, and how it decides each key in the two
 * directions. Everything here is the library's own. A callee or a class
 * is written as a file imports it, module and name together. A project
 * class that happens to be called `BaseModel` isn't one.
 */
export interface PyModelLibrary {
  /** The classes a model descends from, `pydantic.BaseModel`. */
  bases: readonly string[];
  /** The models that are sent as the value of one field, in place of a record. */
  roots: readonly PyRootModel[];
  config: PyModelConfig;
  fields: PyModelFields;
  computedFields: PyComputedFields;
  serializers: PyModelSerializers;
  /** The alias generators the library and others ship, with the rule each applies to an attribute's name. */
  aliasGenerators: readonly PyAliasGenerator[];
  /** The class that takes a generator for each direction, pydantic's `AliasGenerator`. */
  generatorsByDirection: PyDirectedGenerators;
}

/** A model whose one field is the whole body. */
export interface PyRootModel {
  /** Only models that descend from this class, whose type argument says the field's type when the class body doesn't: `pydantic.RootModel`. Unset means any model. */
  base?: string;
  field: string;
}

/** Each setting of a model that decides a key, under every spelling the library's versions have for it. */
export interface PyModelConfigKeys {
  aliasGenerator: readonly string[];
  /** A request may use the attribute's name, whether or not it may use the alias. */
  acceptsName: readonly string[];
  /** A request may use the alias, which it may when this is unset. */
  acceptsAlias: readonly string[];
  /** A response uses the alias, when the route doesn't say. */
  sendsAlias: readonly string[];
  /** A dictionary from an attribute to its alias, or to a dictionary of field settings. */
  fields: readonly string[];
}

/** Where a model's settings are written. A keyword of the class statement can be one too. */
export interface PyModelConfig {
  /** The class attribute the settings are assigned to, `model_config`. */
  attribute: string;
  /** The class an older version reads them from, written inside the model: `Config`. */
  innerClass: string;
  /** The callables whose keywords are the settings. A dictionary of them says the same. */
  callees: readonly string[];
  keys: PyModelConfigKeys;
}

/** How one field says what its key is, in the call it is assigned or inside its `Annotated[...]`. */
export interface PyModelFields {
  callees: readonly string[];
  /** Where the call takes the field's default, and the keyword for a factory of one. */
  default: PyCallArgument;
  defaultFactory: string;
  alias: string;
  validationAlias: string;
  serializationAlias: string;
  aliasPriority: string;
  /** Leaves the field out of a response, or the attributes listed out of its value. */
  exclude: string;
  /** Leaves the field out of a response when a function the call is passed says so. */
  excludeIf: string;
  /** The class that lists several keys, any of which a request may use: `AliasChoices`. */
  aliasChoices: readonly string[];
  /** A name that starts with this is an attribute of the instance and not a field. */
  privatePrefix: string;
}

/** A property the library adds to a response and not to a request. */
export interface PyComputedFields {
  decorators: readonly string[];
  alias: string;
  aliasPriority: string;
  /** The keyword that gives the type, when the property's annotation doesn't. */
  returnType: string;
}

/** What lets a function of the project's decide what is sent. */
export interface PyModelSerializers {
  /** Decorators on a method that sends the whole model. */
  model: readonly string[];
  /** Decorators on a method that sends the fields it lists. */
  field: readonly string[];
  /** What a field decorator lists to send every field, `*`. */
  everyField: string;
  /** Calls inside `Annotated[...]` that send one value. */
  annotated: readonly string[];
  /** The keyword that gives the type of what a field's serializer sends. */
  returnType: string;
  /** The keyword that limits when a field's serializer runs, and the value under which it always runs. Under any other value, its type doesn't cover every value. */
  when: { keyword: string; always: string };
}

export interface PyAliasGenerator {
  callee: string;
  rule: PyKeyRule;
}

export interface PyDirectedGenerators {
  callees: readonly string[];
  /** Each generator by position, and by the keyword at the same place. */
  alias: PyCallArgument;
  validationAlias: PyCallArgument;
  serializationAlias: PyCallArgument;
}

/**
 * How a generator turns an attribute's name into a key. The rules differ
 * on names with digits, capitals or a leading underscore, and the adapter
 * writes each one out.
 */
export type PyKeyRule =
  | "camelFromWords"
  | "pascalFromWords"
  | "snakeFromWords"
  | "camelAtSeparators"
  | "pascalAtSeparators"
  | "snakeAtCapitals"
  | "kebabAtCapitals"
  | "underscoresForHyphens";

/**
 * A library's routes as a route table, composed over every file of the
 * run: the decorators called on an app or a router, and the calls that
 * mount one router onto another, wherever each is written.
 */
export interface DeclaredRoutes {
  table: RouteTableDeclaration;
  unread: RouterUnreadWords;
}

/**
 * Why a route the table found has no path, said of the router it is
 * declared on, each worded to follow "The router this route is declared
 * on". A reason about a router higher up than the one it is mounted onto
 * is said with `chain`. `{loops}` is where the loops that may mount the
 * router go, as "a loop at main.py:4 mounts" or "loops at a.py:2, b.py:9
 * mount".
 */
export interface RouterUnreadWords {
  /** Nothing mounts the router. */
  unreached: string;
  /** The name the route is declared on is assigned more than one router, so it is on none of them in particular. */
  shared: string;
  /** Nothing mounts it by name, and loops the table cannot list may. */
  unlistedLoop: string;
  /** Its mount is in a function, and loops the table cannot list may mount it in that mount's place. */
  rivalledMount: string;
  /** The prefix its mount states does not read. */
  mountUnread: string;
  /** Its own prefix does not read. */
  prefixUnread: string;
  /** The prefix of the router it is mounted onto does not read. */
  ontoPrefixUnread: string;
  /** The router it is mounted onto, or one above that, gives it no path. */
  chain: string;
  /** It states no prefix, and the value its library makes one from does not read. Unset says it with `chain`. */
  prefixUnstated?: string;
  /** Why the root the route is served from gives it no path. Unset says it with `chain`, for a library whose roots state no path. */
  root?: RootUnreadWords;
}

/**
 * Why the root a route is served from gives it no path, from its own
 * prefix or from the value it is built within, each worded to follow
 * "The router this route is declared on" for a route declared on the
 * root. For a route on a router mounted onto the root, each is said
 * through `mountedOn`, with the reason in place of `{reason}`.
 */
export interface RootUnreadWords {
  mountedOn: string;
  /** The root's own prefix does not read. */
  rootPrefixUnread: string;
  /** The root is built within one value and handed another, or handed two. */
  carrierSeveral: string;
  /** The value it is built within comes to no construction the table reads. */
  carrierUnfollowed: string;
  /** That value is written as a name assigned more than one construction. */
  carrierShared: string;
  /** That value's prefix does not read. */
  carrierPrefixUnread: string;
  /** The prefix that value is registered with does not read. */
  carrierRegistrationUnread: string;
  /** That value is registered on another of its kind. */
  carrierNested: string;
  /** That value is registered more than once. */
  carrierRegisteredTwice: string;
}
