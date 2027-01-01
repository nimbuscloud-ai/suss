/**
 * FastAPI routes for the Python adapter. The app and the router are local
 * variables, so the routes are found by the call that built them
 * (`app = FastAPI()`, `router = APIRouter()`), from an import of
 * `fastapi`.
 *
 * The route table puts each router's prefix and each `include_router`
 * prefix in front of a route's path, through however many routers are
 * mounted on one another. The README lists the cases where a route keeps
 * its name and gets no path.
 */

import { z } from "zod";

import { callbacks, constructedFrom, imported } from "@suss/recognize";

import { STATUS_CONSTANTS } from "./statusConstants.js";

import type {
  DecoratedFunctionRoute,
  ParameterSource,
  PyKnownMiddleware,
  PyLibraryException,
  PyServedBeside,
  PyServingCall,
  PyStatusCall,
  PythonPack,
  PyWrapperForm,
  RequestChecks,
  RouterUnreadWords,
} from "@suss/adapter-python";
import type { RouteTableDeclaration, ServesRole } from "@suss/extractor";
import type { PackDeclaration } from "@suss/ir-core";
import type { CallbackMethod } from "@suss/recognize";

/**
 * What the extraction cache keys this pack's results on. Bump it on any
 * change to the units it finds or what it reads into them.
 */
const VERSION = "14";

/**
 * The CLI checks a `-f fastapi=config.json` file against this schema. A
 * config file may not set a key that only a dependency stub fills.
 */
export const optionsSchema = z
  .object({
    /**
     * Modules that re-export FastAPI's constructors, on top of `fastapi`
     * itself. A dependency stub fills this in; a project's config file
     * may not set it.
     */
    wrapperModules: z.array(z.string()).optional(),
  })
  .strict();

export type FastapiPackOptions = z.infer<typeof optionsSchema>;

const VERB_ATTRIBUTE_NAMES: Record<string, string> = {
  get: "GET",
  post: "POST",
  put: "PUT",
  patch: "PATCH",
  delete: "DELETE",
  head: "HEAD",
  options: "OPTIONS",
};

/** The decorators FastAPI registers a wrapper with on the app, which leave an app its function builds where it is. */
const WRAPPER_DECORATORS = ["middleware", "exception_handler"];

const SERVES = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { decorated: true },
});

/**
 * FastAPI's app and routers as a route table. A route is a decorator
 * called on either, and `include_router` mounts a router onto the app or
 * onto another router. Starlette serves a route at the mount's prefix,
 * then the router's own, then the route's path, joined as written.
 */
export function fastapiRoutes(
  modules: readonly string[],
): RouteTableDeclaration {
  return {
    roots: {
      kinds: { FastAPI: 0 },
      children: { in: "receiver" },
      in: "file",
      unlessDropped: { owned: WRAPPER_DECORATORS },
    },
    from: modules,
    joins: "asWritten",
    loops: ["for"],
    throughWrappers: true,
    roles: {
      ...Object.fromEntries(
        Object.entries(VERB_ATTRIBUTE_NAMES).map(([name, method]) => [
          name,
          SERVES(method),
        ]),
      ),
      // FastAPI serves GET when `methods` is not passed.
      api_route: {
        ...SERVES("GET"),
        methods: { pick: { keyword: "methods" }, unstated: ["GET"] },
      },
      include_router: {
        role: "mount",
        table: [{ at: 0 }, { keyword: "router" }],
        at: [{ keyword: "prefix" }],
        prefix: "inFront",
      },
      APIRouter: {
        role: "scopes",
        path: [{ keyword: "prefix" }],
        children: { in: "receiver" },
        noValue: "unreadable",
        trailingSlash: "kept",
      },
    },
  };
}

/** FastAPI takes what a dependency runs as `Depends`' and `Security`'s first argument or `dependency` keyword. */
const HANDED_FIRST: CallbackMethod = {
  callback: { written: "argument", at: 0, keyword: "dependency" },
};

/**
 * What FastAPI runs around a route: a dependency handed to `Depends` or
 * `Security` in a `dependencies` list on the app, a router, a mount or
 * the route, or as a parameter's default, and a function decorated with
 * the app's `middleware` or `exception_handler`.
 */
export function fastapiWrappers(modules: readonly string[]): PyWrapperForm[] {
  const app = constructedFrom({ from: modules, named: ["FastAPI"] });
  const router = constructedFrom({ from: modules, named: ["APIRouter"] });
  return [
    {
      type: "dependency",
      handedTo: callbacks({
        client: imported({
          from: modules,
          named: ["*", "Depends", "Security"],
        }),
      })
        .methods({ Depends: HANDED_FIRST, Security: HANDED_FIRST })
        .example("Depends(get_current_user)").declared,
      keyword: "dependencies",
      registrars: [
        { made: app, covers: "everyRoute" },
        { made: router, covers: "ownRoutes" },
      ],
    },
    {
      type: "decoratedWrapper",
      attribute: "middleware",
      registrars: [{ made: app, covers: "everyRoute" }],
      // `async def m(request, call_next)`.
      continuationParam: 1,
      // Starlette calls the handler for `Exception` around the middleware,
      // and every other handler inside it.
      outsideErrorHandlers: { exceptFor: ["Exception"] },
    },
    {
      type: "decoratedWrapper",
      attribute: "exception_handler",
      // Starlette looks the handler up along the exception's MRO.
      registrars: [
        { made: app, covers: "rootRoutes", picksNearestClass: true },
      ],
      // `async def h(request, exc)`.
      throwParam: 1,
      // `@app.exception_handler(NotFound)`, or a status in its place.
      catchesArgument: 0,
      statusHandlers: {
        errorsOf: HTTP_EXCEPTION,
        forClasses: { 500: ["Exception"] },
      },
      registeringCalls: {
        add_exception_handler: {
          function: [{ at: 1 }, { keyword: "handler" }],
          catches: [{ at: 0 }, { keyword: "exc_class_or_status_code" }],
        },
      },
      registeringKeyword: "exception_handlers",
    },
  ];
}

const PAGE_METHODS = ["GET", "HEAD"];

/**
 * A route added as Starlette's `Route`. One that lists no methods serves
 * those its endpoint class defines, or GET for a function. Unlike
 * FastAPI's own routes, one for GET also serves HEAD.
 */
const STARLETTE_ROUTE: PyServingCall = {
  serves: "route",
  path: [{ at: 0 }, { keyword: "path" }],
  methods: { pick: { keyword: "methods" } },
  headOnGet: { library: "starlette", versions: ">=0.13.6 <2.0.0" },
};

/** A websocket route, which a client opens with a GET. */
const WEBSOCKET_ROUTE: PyServingCall = {
  serves: "route",
  path: [{ at: 0 }, { keyword: "path" }],
  methods: ["GET"],
};

/** The routes an app or a router adds that the route table does not read. */
const ROUTE_CALLS: Record<string, PyServingCall> = {
  add_api_route: {
    serves: "route",
    path: [{ at: 0 }, { keyword: "path" }],
    methods: { pick: { keyword: "methods" }, unstated: ["GET"] },
  },
  add_route: STARLETTE_ROUTE,
  route: STARLETTE_ROUTE,
  websocket: WEBSOCKET_ROUTE,
  api_websocket_route: WEBSOCKET_ROUTE,
  add_api_websocket_route: WEBSOCKET_ROUTE,
  websocket_route: WEBSOCKET_ROUTE,
  add_websocket_route: WEBSOCKET_ROUTE,
};

/** What an app and a router have that cannot serve a request: lifecycle hooks, lookups, and settings. */
const INERT = [
  "on_event",
  "add_event_handler",
  "url_path_for",
  "openapi",
  "openapi_schema",
  "dependency_overrides",
  "state",
];

/** Library calls handed an app or its members that add no route: a server, a client that calls the app in place, and the OpenAPI builder. */
const RUNNERS = [
  imported({ from: ["uvicorn"], named: ["run"] }),
  imported({ from: ["hypercorn.asyncio", "hypercorn.trio"], named: ["serve"] }),
  imported({
    from: ["fastapi.testclient", "starlette.testclient"],
    named: ["TestClient"],
  }),
  imported({ from: ["httpx"], named: ["ASGITransport", "AsyncClient"] }),
  // Reads the app's title and routes into an OpenAPI document.
  imported({ from: ["fastapi.openapi.utils"], named: ["get_openapi"] }),
];

/** Each module that exports one of Starlette's middleware classes: Starlette's own, and FastAPI's re-export. */
function shippedMiddleware(
  name: string,
  className: string,
  respondsTo: readonly string[],
): PyKnownMiddleware[] {
  return [`starlette.middleware.${name}`, `fastapi.middleware.${name}`].map(
    (module) => ({ module, names: [className], respondsTo }),
  );
}

/**
 * What FastAPI serves beside the routes the table reads. The app serves
 * its OpenAPI document and its docs pages, and whatever `mount` puts
 * under a path. A route added by a call, middleware the library does not
 * ship, and an error handler for the not-found error may serve any path.
 * Starlette's CORS middleware responds to a preflight `OPTIONS` itself.
 * `otherMethods` is left out because a FastAPI route sends a 405 for HEAD
 * and OPTIONS unless it lists them.
 * So may any other method, and any library call the app is handed to
 * other than a server or a test client.
 */
export function fastapiServedBeside(
  modules: readonly string[],
): PyServedBeside {
  return {
    runners: RUNNERS,
    servers: [
      {
        made: constructedFrom({ from: modules, named: ["FastAPI"] }),
        paths: "asWritten",
        builtIn: [
          { keyword: "openapi_url", path: "/openapi.json" },
          { keyword: "docs_url", path: "/docs" },
          { keyword: "redoc_url", path: "/redoc" },
          {
            keyword: "swagger_ui_oauth2_redirect_url",
            path: "/docs/oauth2-redirect",
          },
        ].map((page) => ({
          ...page,
          methods: PAGE_METHODS,
          under: "app" as const,
        })),
        unreadKeywords: ["routes", "middleware", "exception_handlers"],
        inert: INERT,
        calls: {
          ...ROUTE_CALLS,
          mount: {
            serves: "mount",
            at: [{ at: 0 }, { keyword: "path" }],
            app: [{ at: 1 }, { keyword: "app" }],
            staticServers: ["starlette.staticfiles", "fastapi.staticfiles"].map(
              (module) => ({
                module,
                names: ["StaticFiles"],
                by: "static" as const,
              }),
            ),
          },
          add_middleware: {
            serves: "middleware",
            middleware: [{ at: 0 }, { keyword: "middleware_class" }],
            known: [
              ...shippedMiddleware("cors", "CORSMiddleware", ["OPTIONS"]),
              ...shippedMiddleware("gzip", "GZipMiddleware", []),
              ...shippedMiddleware("trustedhost", "TrustedHostMiddleware", []),
              ...shippedMiddleware(
                "httpsredirect",
                "HTTPSRedirectMiddleware",
                [],
              ),
              ...shippedMiddleware("sessions", "SessionMiddleware", []),
            ],
          },
          add_exception_handler: {
            serves: "errorHandler",
            handles: [{ at: 0 }, { keyword: "exc_class_or_status_code" }],
            notFound: {
              status: 404,
              modules: [
                "starlette.exceptions",
                "fastapi",
                "fastapi.exceptions",
              ],
              // Starlette hands its not-found error to the handler for
              // its own class first, so these are here only to be safe.
              ancestors: ["Exception", "BaseException"],
            },
          },
        },
      },
      {
        made: constructedFrom({ from: modules, named: ["APIRouter"] }),
        paths: "underPrefix",
        inert: INERT,
        calls: ROUTE_CALLS,
      },
    ],
  };
}

/** Why a route the table found has no path, said of the router it is declared on. */
export const ROUTER_UNREAD: RouterUnreadWords = {
  unreached:
    "is never mounted through a single variable binding in the files read",
  shared: "shares its variable name with a second router construction",
  unlistedLoop:
    "is not mounted by name in the files read, and {loops} routers read out of a call this reading does not follow",
  rivalledMount:
    "is mounted inside a function, while {loops} routers this reading cannot name, and which of them the app runs is not written down",
  mountUnread: "is mounted with a prefix that is not a string literal",
  prefixUnread: "declares a prefix that is not a string literal",
  ontoPrefixUnread:
    "is mounted onto a router that declares a prefix that is not a string literal",
  chain: "is mounted through a chain of routers this reading cannot compose",
};

/**
 * The part of the request each of FastAPI's parameter functions reads.
 * A header parameter's `_` is a `-` on the wire, since FastAPI converts
 * the name unless the call gives one of its own.
 */
const PARAMETER_SOURCES: Record<string, ParameterSource> = {
  Header: { role: "headers", underscoresAs: "-" },
  Query: { role: "queryParams" },
  Path: { role: "pathParams" },
  Body: { role: "requestBody" },
  Form: { role: "requestBody" },
  Cookie: { role: "cookies" },
  File: { role: "requestBody" },
};

/** Pydantic's types a client can send text for that the type refuses. */
const NARROW_PYDANTIC_TYPES = [
  "AnyHttpUrl",
  "AnyUrl",
  "EmailStr",
  "HttpUrl",
  "NonNegativeFloat",
  "NonNegativeInt",
  "PositiveFloat",
  "PositiveInt",
  "UUID4",
].map((name) => `pydantic.${name}`);

const PYDANTIC_1_ONLY =
  "FastAPI enforces it with Pydantic 1, and with Pydantic 2 only copies it into the OpenAPI document";

/** When FastAPI sends a 422, beyond what a parameter's own type says. */
const REQUEST_CHECKS: RequestChecks = {
  // `strict` isn't one. It refuses to convert a value, and what a request
  // sends for a `str` is text already. An `int` can fail without it.
  constraintKeywords: [
    "min_length",
    "max_length",
    "pattern",
    "regex",
    "gt",
    "ge",
    "lt",
    "le",
    "multiple_of",
    "max_digits",
    "decimal_places",
  ],
  versionedConstraints: {
    min_items: PYDANTIC_1_ONLY,
    max_items: PYDANTIC_1_ONLY,
  },
  defaultKeywords: ["default", "default_factory"],
  narrowTypes: [
    ...NARROW_PYDANTIC_TYPES,
    "fastapi.UploadFile",
    "starlette.datastructures.UploadFile",
  ],
  // Starlette's converters. `str` and `path` hand over text.
  pathConverters: {
    int: ["integer", "number"],
    float: ["number"],
    uuid: ["uuid.UUID"],
  },
  dependencyKeyword: "dependency",
  checkedDependencies: Object.fromEntries(
    ["OAuth2PasswordRequestForm", "OAuth2PasswordRequestFormStrict"].flatMap(
      (name) => [
        [`fastapi.security.${name}`, "requestBody"],
        [`fastapi.security.oauth2.${name}`, "requestBody"],
      ],
    ),
  ),
  // These send a 401 or a 403 of their own.
  uncheckedDependencyModules: [
    "fastapi.security",
    "fastapi.security.api_key",
    "fastapi.security.http",
    "fastapi.security.oauth2",
    "fastapi.security.open_id_connect_url",
  ],
};

/**
 * Which part of the request each parameter role is read from. A cookie
 * has no section of its own, so a read of one is not compared.
 */
const REQUEST_SPELLING = {
  headers: { path: ["headers"], saysWhichField: true },
  query: { path: ["queryParams"], saysWhichField: true },
  params: { path: ["pathParams"], saysWhichField: true },
  body: { path: ["requestBody"], saysWhichField: true },
};

const REQUEST_PARAMETER_TYPES = [
  "fastapi.Request",
  "fastapi.requests.Request",
  "starlette.requests.Request",
];

// The classes FastAPI supplies a parameter for when the parameter is
// annotated with one, under every module that exports them.
const INJECTED_PARAMETER_TYPES = [
  ...REQUEST_PARAMETER_TYPES,
  "fastapi.Response",
  "fastapi.BackgroundTasks",
  "fastapi.WebSocket",
  "fastapi.requests.HTTPConnection",
  "fastapi.responses.Response",
  "fastapi.background.BackgroundTasks",
  "fastapi.websockets.WebSocket",
  "fastapi.security.SecurityScopes",
  "starlette.requests.HTTPConnection",
  "starlette.responses.Response",
  "starlette.background.BackgroundTasks",
  "starlette.websockets.WebSocket",
];

type ModelLibrary = NonNullable<DecoratedFunctionRoute["models"]>;
type ResponseModelOptions = NonNullable<
  DecoratedFunctionRoute["responseModelOptions"]
>;

/** A name under each module that exports it. */
const exported = (modules: readonly string[], name: string): string[] =>
  modules.map((module) => `${module}.${name}`);

// `pydantic.v1` is the copy of version 1 that version 2 ships.
const PYDANTIC_MAIN = ["pydantic", "pydantic.main", "pydantic.v1"];
const PYDANTIC_FIELDS = ["pydantic", "pydantic.fields", "pydantic.v1"];
const PYDANTIC_ALIASES = ["pydantic", "pydantic.aliases"];
const PYDANTIC_SERIALIZERS = ["pydantic", "pydantic.functional_serializers"];

/**
 * How pydantic decides a model's keys. FastAPI validates a request body
 * and serializes a response with it, and a SQLModel class is one of its
 * models. Each part says the keyword, setting or class pydantic reads,
 * under the spelling of version 1 as well as version 2.
 */
export const PYDANTIC_MODELS: ModelLibrary = {
  bases: [
    ...exported(PYDANTIC_MAIN, "BaseModel"),
    ...exported(["pydantic", "pydantic.root_model"], "RootModel"),
    ...exported(["pydantic.generics", "pydantic.v1.generics"], "GenericModel"),
    ...exported(["sqlmodel", "sqlmodel.main"], "SQLModel"),
  ],
  roots: [
    { base: "pydantic.RootModel", field: "root" },
    { base: "pydantic.root_model.RootModel", field: "root" },
    { field: "__root__" },
  ],
  config: {
    attribute: "model_config",
    innerClass: "Config",
    callees: [
      ...exported(["pydantic", "pydantic.config"], "ConfigDict"),
      "pydantic_settings.SettingsConfigDict",
      "sqlmodel._compat.SQLModelConfig",
      "builtins.dict",
    ],
    keys: {
      aliasGenerator: ["alias_generator"],
      acceptsName: [
        "populate_by_name",
        "validate_by_name",
        "allow_population_by_field_name",
      ],
      acceptsAlias: ["validate_by_alias"],
      sendsAlias: ["serialize_by_alias"],
      fields: ["fields"],
    },
  },
  fields: {
    callees: [
      ...exported(PYDANTIC_FIELDS, "Field"),
      ...exported(["sqlmodel", "sqlmodel.main"], "Field"),
    ],
    default: { argument: 0, keyword: "default" },
    defaultFactory: "default_factory",
    alias: "alias",
    validationAlias: "validation_alias",
    serializationAlias: "serialization_alias",
    aliasPriority: "alias_priority",
    exclude: "exclude",
    excludeIf: "exclude_if",
    aliasChoices: exported(PYDANTIC_ALIASES, "AliasChoices"),
    privatePrefix: "_",
  },
  computedFields: {
    decorators: exported(["pydantic", "pydantic.fields"], "computed_field"),
    alias: "alias",
    aliasPriority: "alias_priority",
    returnType: "return_type",
  },
  serializers: {
    model: exported(PYDANTIC_SERIALIZERS, "model_serializer"),
    field: exported(PYDANTIC_SERIALIZERS, "field_serializer"),
    everyField: "*",
    annotated: [
      ...exported(PYDANTIC_SERIALIZERS, "PlainSerializer"),
      ...exported(PYDANTIC_SERIALIZERS, "WrapSerializer"),
    ],
    returnType: "return_type",
    when: { keyword: "when_used", always: "always" },
  },
  aliasGenerators: [
    {
      callee: "pydantic.alias_generators.to_camel",
      rule: "camelFromWords",
    },
    {
      callee: "pydantic.alias_generators.to_pascal",
      rule: "pascalFromWords",
    },
    {
      callee: "pydantic.alias_generators.to_snake",
      rule: "snakeFromWords",
    },
    // pyhumps exports each one from the package and from its one module.
    ...["humps", "humps.main"].flatMap((module) => [
      { callee: `${module}.camelize`, rule: "camelAtSeparators" as const },
      { callee: `${module}.pascalize`, rule: "pascalAtSeparators" as const },
      { callee: `${module}.decamelize`, rule: "snakeAtCapitals" as const },
      { callee: `${module}.depascalize`, rule: "snakeAtCapitals" as const },
      { callee: `${module}.kebabize`, rule: "kebabAtCapitals" as const },
      {
        callee: `${module}.dekebabize`,
        rule: "underscoresForHyphens" as const,
      },
    ]),
  ],
  generatorsByDirection: {
    callees: exported(PYDANTIC_ALIASES, "AliasGenerator"),
    alias: { argument: 0, keyword: "alias" },
    validationAlias: { argument: 1, keyword: "validation_alias" },
    serializationAlias: { argument: 2, keyword: "serialization_alias" },
  },
};

/** What one of Starlette's response classes sends when it's built with no status, and whether its content goes out as JSON. */
interface ResponseClass {
  defaultStatusCode: number;
  sendsJson: boolean;
}

const PLAIN: ResponseClass = { defaultStatusCode: 200, sendsJson: false };
const JSON_BODY: ResponseClass = { defaultStatusCode: 200, sendsJson: true };

const RESPONSE_CLASSES: Record<string, ResponseClass> = {
  Response: PLAIN,
  HTMLResponse: PLAIN,
  PlainTextResponse: PLAIN,
  JSONResponse: JSON_BODY,
  ORJSONResponse: JSON_BODY,
  UJSONResponse: JSON_BODY,
  RedirectResponse: { defaultStatusCode: 307, sendsJson: false },
  StreamingResponse: PLAIN,
  FileResponse: PLAIN,
};

const RESPONSE_MODULES = [
  "fastapi",
  "starlette.responses",
  "fastapi.responses",
];

/** Every one of these classes takes its content first and its status second. */
function responseConstructor(
  callee: string,
  { defaultStatusCode, sendsJson }: ResponseClass,
): PyStatusCall {
  return {
    callee,
    statusKeyword: "status_code",
    statusArgument: 1,
    defaultStatusCode,
    ...(sendsJson ? { bodyKeyword: "content", bodyArgument: 0 } : {}),
  };
}

/** The responses a route may build and return, which FastAPI sends with their own status and not the decorator's. */
export const RESPONSE_CONSTRUCTORS: PyStatusCall[] = [
  ...RESPONSE_MODULES.flatMap((module) =>
    Object.entries(RESPONSE_CLASSES).map(([name, sent]) =>
      responseConstructor(`${module}.${name}`, sent),
    ),
  ),
  ...["sse_starlette", "sse_starlette.sse"].map((module) =>
    responseConstructor(`${module}.EventSourceResponse`, PLAIN),
  ),
  // `TemplateResponse("page.html", context, 404)` works before Starlette
  // 1.0, and `TemplateResponse(request, "page.html", context, 404)` from
  // 0.29 on. A version that doesn't take the order raises.
  {
    callee: "TemplateResponse",
    on: constructedFrom({
      from: ["fastapi.templating", "starlette.templating"],
      named: ["Jinja2Templates"],
    }),
    statusKeyword: "status_code",
    statusOrders: [
      { text: 0, status: 2 },
      { text: 1, status: 3 },
    ],
    statusOrderDoubt:
      "Starlette changed the order of `TemplateResponse`'s arguments in 0.29 and in 1.0, and suss doesn't know which version runs",
    defaultStatusCode: 200,
  },
];

/** How a route's decorator says FastAPI sends its response model, under its alias unless the route says otherwise. */
export const RESPONSE_MODEL_OPTIONS: ResponseModelOptions = {
  byAlias: { keyword: "response_model_by_alias", unstated: true },
  excludeNone: "response_model_exclude_none",
  excludeUnset: "response_model_exclude_unset",
  excludeDefaults: "response_model_exclude_defaults",
  include: "response_model_include",
  exclude: "response_model_exclude",
  everyItem: "__all__",
  sentAsWritten: RESPONSE_CONSTRUCTORS.map(({ callee }) => callee),
};

const HTTP_EXCEPTION = "starlette.exceptions.HTTPException";

/** What FastAPI raises for a request input that doesn't validate. */
const VALIDATION_ERROR = "fastapi.exceptions.RequestValidationError";

/** FastAPI's exception, Starlette's, which it inherits from, and the one for a request that doesn't validate. */
const LIBRARY_EXCEPTIONS: Record<string, PyLibraryException> = {
  [HTTP_EXCEPTION]: {
    alsoAt: ["fastapi.exceptions.StarletteHTTPException"],
    statusAttribute: "status_code",
  },
  "fastapi.HTTPException": {
    extends: HTTP_EXCEPTION,
    alsoAt: ["fastapi.exceptions.HTTPException"],
  },
  [VALIDATION_ERROR]: {},
};

export function fastapiFramework(options: FastapiPackOptions = {}): PythonPack {
  const modules = ["fastapi", ...(options.wrapperModules ?? [])];
  return {
    name: "fastapi",
    version: VERSION,
    protocol: "http",
    routesInOrder: true,
    requestSpelling: REQUEST_SPELLING,
    requestMethod: [["request", "method"]],
    servedBeside: fastapiServedBeside(modules),
    ...(options.wrapperModules !== undefined
      ? { projectModules: options.wrapperModules }
      : {}),
    discovery: [
      {
        type: "decoratedFunctionRoute",
        importModule: modules,
        routes: { table: fastapiRoutes(modules), unread: ROUTER_UNREAD },
        pathParamSyntax: "braces",
        annotatedClassIsRequestBody: true,
        // FastAPI resolves both of these itself and calls the handler with
        // the result, so a parameter defaulted to one is never sent.
        injectedParameterCallees: ["Depends", "Security"],
        // FastAPI also hands a route these objects by the annotation alone.
        injectedParameterTypes: INJECTED_PARAMETER_TYPES,
        requestParameters: { types: REQUEST_PARAMETER_TYPES, role: "request" },
        parameterSources: PARAMETER_SOURCES,
        parameterAliasKeyword: "alias",
        // FastAPI returns 200 for a route that declares no status.
        defaultStatusCode: 200,
        // FastAPI checks every declared request input before the handler
        // runs, and responds to a bad one itself.
        validationFailureStatus: 422,
        validationFailureRaises: VALIDATION_ERROR,
        requestChecks: REQUEST_CHECKS,
        statusCodeConstants: STATUS_CONSTANTS,
        responseModelKeyword: "response_model",
        responseModelOptions: RESPONSE_MODEL_OPTIONS,
        models: PYDANTIC_MODELS,
        statusCodeKeyword: "status_code",
        responseClassKeyword: "response_class",
        responsesKeyword: "responses",
        // FastAPI re-exports Starlette's class, and a project may import
        // it from either module.
        responseStatusCalls: [
          {
            callee: "fastapi.HTTPException",
            statusKeyword: "status_code",
            statusArgument: 0,
          },
          {
            callee: "starlette.exceptions.HTTPException",
            statusKeyword: "status_code",
            statusArgument: 0,
          },
        ],
        libraryExceptions: LIBRARY_EXCEPTIONS,
        // FastAPI registers a handler for each of these, so one of the
        // app's for `Exception` never gets them.
        handledByLibrary: {
          classes: [HTTP_EXCEPTION, VALIDATION_ERROR],
          turn: "nearestClass",
        },
        responseConstructors: RESPONSE_CONSTRUCTORS,
        // `response.status_code = 202` on the `Response` FastAPI hands a
        // route is the status of whatever the route returns, ahead of the
        // decorator's.
        statusWrites: {
          attributes: ["status_code"],
          injectedTypes: [
            "fastapi.Response",
            "fastapi.responses.Response",
            "starlette.responses.Response",
          ],
        },
        wrappers: fastapiWrappers(modules),
      },
    ],
  };
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-fastapi",
  dependencies: [{ ecosystem: "pypi", name: "fastapi" }],
  reads: `FastAPI routes (Python). The verb comes from the decorator's attribute name, or from the \`methods\` an \`api_route\` decorator lists. \`APIRouter\` prefixes are composed through every \`include_router\` mount on the way from the app, and \`response_model\` and \`status_code\` are taken as the declared contract.`,
};

export default fastapiFramework;
