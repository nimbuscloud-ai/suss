/**
 * A small web framework with decorated routes, for the tests of what suss
 * reads around such a route. The packs that ship depend on this package,
 * so a test here declares its own.
 *
 * A gate may turn a request away, and so may a guard, by what its
 * `admits` returns. A recorder wraps the handler, a check runs on the
 * handler's parameters, and a rescue takes what a route throws.
 */

import { createTestProject } from "@suss/test-project";

import { discoverDecoratedRoutes } from "../discovery/decoratedRoute.js";
import { buildMountPrefixIndex } from "../discovery/mountPrefix.js";
import { ResolutionStore } from "../facts/store.js";

import type {
  ClassCheck,
  DiscoveryPattern,
  LibraryRefusal,
  LibraryWrapper,
  PatternPack,
  RouteWrapperForms,
} from "@suss/extractor";
import type { CompilerOptions } from "ts-morph";
import type { DiscoveredUnit } from "../discovery/shared.js";

const APPLICATION = {
  importModule: "@acme/web",
  importName: "AppFactory",
  factory: "create",
};

const METHODS = { 0: "GET", 1: "POST", 5: "*" };

export const ACME_SHAPES: ClassCheck = {
  name: "ShapeCheck",
  on: ["Body"],
  rulesFrom: ["@acme/rules"],
  noRulesFrom: [
    { module: "@acme/rules", names: ["Optional"] },
    { module: "@acme/convert" },
  ],
  copyRules: { modules: ["@acme/web"], names: ["PartOf"] },
  evenWithoutRules: [
    [
      { at: 0, property: ["known"] },
      { at: 0, property: ["refuseUnknown"] },
    ],
    [{ at: 0, property: ["refuseAll"] }],
  ],
  checksMoreWith: [{ at: 0, property: ["shape"] }],
};

export const ACME_FORMS: RouteWrapperForms = {
  forms: [
    {
      what: "gate",
      runs: "before",
      decorator: "Gates",
      applicationMethod: "gateAll",
      token: "GATE",
    },
    {
      what: "guard",
      runs: "before",
      decorator: "Guards",
      applicationMethod: "guardAll",
      token: "GUARD",
      method: {
        name: "admits",
        returnDecides: {
          refusal: { status: 403 },
          valueGivenBy: [{ module: "@acme/streams", name: "of" }],
        },
        responseFrom: "getResponse",
        routeFrom: ["getHandler"],
      },
    },
    {
      what: "recorder",
      runs: "around",
      decorator: "Recorders",
      applicationMethod: "recordAll",
      token: "RECORDER",
    },
    {
      what: "check",
      runs: "before",
      decorator: "Checks",
      applicationMethod: "checkAll",
      token: "CHECK",
      onParameters: {
        on: ["Body", "Param"],
        notOn: ["Req"],
        roles: { Body: "requestBody", Param: "pathParams" },
        checksClass: ACME_SHAPES,
      },
    },
    {
      what: "rescue",
      runs: "onThrow",
      decorator: "Rescues",
      applicationMethod: "rescueAll",
      token: "RESCUE",
      catchesDecorator: "Takes",
    },
  ],
  application: { ...APPLICATION, lookup: "get" },
  provider: {
    importModule: "@acme/web",
    tokenKey: "provide",
    valueKeys: ["useClass", "useFactory"],
  },
  middleware: {
    what: "middleware",
    registers: "apply",
    covers: "forRoutes",
    leavesOut: "exclude",
    pathKey: "path",
    methodKey: "method",
    versionKey: "version",
    methods: METHODS,
    onApplication: {
      method: "use",
      passedOnBy: ["use", "server"],
      types: { importedFrom: ["@acme/web"], named: ["App"] },
      errorHandlerParameters: 4,
    },
  },
};

const ACME_ROUTES: Extract<
  DiscoveryPattern["match"],
  { type: "decoratedRoute" }
> = {
  type: "decoratedRoute",
  importModule: "@acme/web",
  classDecorators: ["Controller"],
  methodDecoratorRouteMap: { Get: "GET", Post: "POST", Head: "HEAD" },
  defaultStatusCodes: { Post: 201 },
  statusCodeDecorator: "Sends",
  statusCodeConstants: { "Status.GONE": 410 },
  redirect: {
    decorator: "Redirects",
    statusPosition: 1,
    defaultStatus: 302,
    statusKey: "status",
  },
  globalPrefix: {
    method: "setGlobalPrefix",
    application: APPLICATION,
    exclude: {
      option: "exclude",
      pathKey: "path",
      methodKey: "method",
      methods: METHODS,
    },
  },
  versioning: {
    option: "version",
    decorator: "Version",
    neutral: "EVERY_VERSION",
    call: { method: "useVersions", application: APPLICATION },
    typeKey: "type",
    types: { "Placement.URL": "path" },
    typeNumbers: { 0: "path" },
    defaultType: "path",
    pathPrefix: { key: "prefix", default: "v" },
    defaultVersionKey: "defaultVersion",
  },
  wrappers: ACME_FORMS,
};

/** What the package exports. */
export const ACME_DECLARATIONS = `
  export declare const GATE: string;
  export declare const GUARD: string;
  export declare const RECORDER: string;
  export declare const CHECK: string;
  export declare const RESCUE: string;
  export declare const EVERY_VERSION: unique symbol;
  export declare enum Verb { GET = 0, POST = 1, ALL = 5 }
  export interface App {
    use(...given: unknown[]): this;
    server(): this;
    get<T>(token: T): T;
    gateAll(...gates: unknown[]): void;
    guardAll(...guards: unknown[]): void;
    recordAll(...recorders: unknown[]): void;
    checkAll(...checks: unknown[]): void;
    rescueAll(...rescues: unknown[]): void;
    setGlobalPrefix(prefix: string): void;
    useVersions(options?: unknown): void;
    connectWorker(options: unknown): App;
  }
  export declare class AppFactory {
    static create(module: unknown): Promise<App>;
    static createWorker(module: unknown): Promise<App>;
  }
  type On = ClassDecorator & MethodDecorator;
  export declare function both(...decorators: unknown[]): On;
  export declare function Controller(path?: unknown): ClassDecorator;
  export declare function Get(path?: unknown): MethodDecorator;
  export declare function Post(path?: unknown): MethodDecorator;
  export declare function Head(path?: unknown): MethodDecorator;
  export declare function Version(version: unknown): MethodDecorator;
  export declare function Sends(status: number): MethodDecorator;
  export declare function Redirects(to?: string, status?: number): MethodDecorator;
  export declare function Gates(...gates: unknown[]): On;
  export declare function Guards(...guards: unknown[]): On;
  export declare function Unlimited(): On;
  export declare function Recorders(...recorders: unknown[]): On;
  export declare function Checks(...checks: unknown[]): On;
  export declare function Rescues(...rescues: unknown[]): On;
  export declare function Takes(...errors: unknown[]): ClassDecorator;
  export declare function Body(...given: unknown[]): ParameterDecorator;
  export declare function Param(...given: unknown[]): ParameterDecorator;
  export declare function Req(): ParameterDecorator;
  export declare function parameterDecorator(read: unknown): (...given: unknown[]) => ParameterDecorator;
  export declare function PartOf(cls: unknown, fields?: unknown): new () => any;
  export declare class WholeNumber { constructor(options?: object); }
  export declare class Fallback { constructor(value: unknown); }
  export declare class ShapeCheck { constructor(options?: object); }
  export declare class KeyGate {}
  export declare class Limiter {}
  export declare const Status: { GONE: number };
  export declare class Missing extends Error {}
  export declare class Refused extends Error { constructor(body: unknown, status?: number); }
`;

const STATUS_OPTION = { at: 0, property: ["status"] };

function wrapper(name: string, ...refuses: LibraryRefusal[]): LibraryWrapper {
  return {
    module: "@acme/web",
    name,
    versions: { library: "@acme/web", versions: ">=2.0.0 <3.0.0" },
    refuses,
  };
}

/** The package's own that the pack lists. `Fallback` never responds. */
const ACME_WRAPPERS: readonly LibraryWrapper[] = [
  wrapper("WholeNumber", {
    when: "a value isn't a whole number",
    status: 400,
    statusFrom: STATUS_OPTION,
  }),
  wrapper("Fallback"),
  wrapper("ShapeCheck", {
    when: "a value fails its class's rules",
    status: 422,
    statusFrom: STATUS_OPTION,
  }),
  {
    ...wrapper("KeyGate"),
    mayAlso: { because: "a key store can send another status" },
  },
  {
    ...wrapper("Limiter", { when: "too many requests came in", status: 429 }),
    turnedOffBy: ["Unlimited"],
  },
];

/** A returned value is sent, and a thrown `Missing` or `Refused` responds. */
const ACME_TERMINALS: PatternPack["terminals"] = [
  {
    kind: "response",
    match: { type: "returnStatement", excludeCallReturns: false },
    extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
  },
  {
    kind: "throw",
    match: { type: "throwExpression" },
    extraction: {
      statusCode: {
        from: "constructor",
        codes: { Missing: 404, Refused: 500 },
        statusArgument: { Refused: 1 },
        statusConstants: [
          { modules: ["@acme/web"], values: { "Status.GONE": 410 } },
        ],
      },
    },
    producesResponse: true,
  },
  {
    kind: "response",
    match: { type: "functionFallthrough" },
    extraction: { defaultStatusCode: 200, sendsWrittenStatus: true },
  },
];

export const ACME_PACK: PatternPack = {
  name: "acme",
  protocol: "http",
  languages: ["typescript"],
  discovery: [{ kind: "handler", match: ACME_ROUTES }],
  terminals: ACME_TERMINALS,
  inputMapping: {
    type: "decoratedParams",
    decoratorRoleMap: { Body: "requestBody", Param: "pathParams" },
  },
  libraryWrappers: ACME_WRAPPERS,
};

export interface AcmeApp {
  /** Files beside the controller's, by path. */
  files?: Record<string, string>;
  /** The version of the package that the project asks for. */
  version?: string;
  compilerOptions?: CompilerOptions;
}

export const ACME_CONTROLLER = "/app/cats.ts";

/** An in-memory project with the package and these files. */
export function acmeProject(controller: string, app: AcmeApp = {}) {
  const { files = {}, version = "^2.1.0", compilerOptions = {} } = app;
  const project = createTestProject();
  project.compilerOptions.set(compilerOptions);
  project
    .getFileSystem()
    .writeFileSync(
      "/app/package.json",
      JSON.stringify({ dependencies: { "@acme/web": version } }),
    );
  project.createSourceFile(
    "/node_modules/@acme/web/index.d.ts",
    ACME_DECLARATIONS,
  );
  const sourceFiles = Object.entries({
    [ACME_CONTROLLER]: controller,
    ...files,
  }).map(([path, text]) => project.createSourceFile(path, text));
  return { project, sourceFiles };
}

/** The routes of every controller in the app, with what runs around each. */
export function acmeRoutes(
  controller: string,
  app: AcmeApp = {},
): DiscoveredUnit[] {
  const { sourceFiles } = acmeProject(controller, app);
  const resolution = new ResolutionStore();
  const index = buildMountPrefixIndex(
    new Map(sourceFiles.map((file) => [file, [ACME_PACK]])),
    resolution,
  );
  return sourceFiles
    .flatMap((file) =>
      discoverDecoratedRoutes(
        file,
        ACME_ROUTES,
        "handler",
        resolution,
        undefined,
        index,
        ACME_WRAPPERS,
      ),
    )
    .filter(({ kind }) => kind === "handler");
}
