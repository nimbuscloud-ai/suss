/**
 * Reads Rails controller actions and the routes `config/routes.rb` gives
 * them. Every public instance method a controller defines is an action,
 * and the routes file sets the method and path that reach it. The routes
 * module reads that file with a fixed grammar.
 *
 * An action the routes file does not reach is still discovered and its
 * calls followed, with no boundary. The README covers the rest.
 */

import path from "node:path";

import { z } from "zod";

import { underscoreConstantPath } from "@suss/adapter-ruby";

import { configuredBeside } from "./appConfig.js";
import {
  appDirectoryOf,
  applicationFile,
  readAutoloadRoots,
} from "./autoloadPaths.js";
import {
  engineSourceFiles,
  expandPathPattern,
  readEngines,
} from "./engines.js";
import { filesIn } from "./folders.js";
import { inflectionFiles, readInflections } from "./inflections.js";
import { loadedRoutesIn } from "./loadedRoutes.js";
import {
  drawDirectoryOf,
  filesRequiredBy,
  readRoutes,
  restfulRoutes,
} from "./routes.js";
import { LIBRARY_EXCEPTIONS, RACK_STATUS_CODE_NAMES } from "./statusCodes.js";

import type {
  ControllerActions,
  RbInflections,
  RubyPack,
} from "@suss/adapter-ruby";
import type { PackDeclaration } from "@suss/ir-core";
import type { Route, RoutesInput } from "./routes.js";

/**
 * The CLI checks a `-f rails=config.json` file against this schema. A
 * config file may not set a key that only a dependency stub fills.
 */
export const optionsSchema = z
  .object({
    /**
     * The directory a bare controller name is looked up under, `app` in a
     * scaffolded Rails app. Pointing it at the application's own folder,
     * with `app` and `config` in it, reads the same as pointing it at `app`.
     */
    root: z.string().optional(),
    /**
     * The CLI fills this in with the config file's directory, or with the
     * directory the run reads when there is no file. A relative `root` or
     * `routesFile` resolves against it. A config file does not set it.
     */
    configDirectory: z.string().optional(),
    /**
     * Base classes beyond `ApplicationController` whose subclasses are
     * controllers. A config file may not set this; a dependency stub
     * fills it.
     */
    baseClassNames: z.array(z.string()).optional(),
    /**
     * Controller methods a gem such as Devise adds, beyond the ones Rails
     * defines. They are left off an action's effects the same way Rails'
     * own are.
     */
    inheritedMethodNames: z.array(z.string()).optional(),
    /**
     * The routes file, `config/routes.rb` in a scaffolded app. A relative
     * path resolves against `configDirectory` when there is one.
     */
    routesFile: z.string().optional(),
    /**
     * Directories that each contain an engine, with its `Rails::Engine`
     * class under `lib/` and its routes in `config/routes.rb`. A `*` in a
     * segment matches any one directory, so `plugins/*` covers every
     * plugin. Relative paths resolve against `configDirectory`.
     */
    engineRoots: z.array(z.string()).optional(),
    /**
     * Other files that add routes through a `Rails.application.routes.draw`,
     * `.append` or `.prepend` block, most often a plugin's `plugin.rb`.
     * They take `*` the same way `engineRoots` does, and relative paths
     * resolve against `configDirectory`.
     */
    routesFiles: z.array(z.string()).optional(),
  })
  .strict();

export type RailsPackOptions = z.infer<typeof optionsSchema>;

/**
 * The classes Rails' generated `ApplicationController` extends. The
 * ancestry walk stops at these, so a stub statement for one adds nothing,
 * and `suss infer stub` skips them.
 */
export const RAILS_ROOT_CLASS_NAMES: readonly string[] = [
  "ActionController::Base",
  "ActionController::API",
];

/** What the methods of `ActionController::HttpAuthentication` send when the credentials are missing or wrong. */
const UNAUTHORIZED = 401;

/**
 * `authenticate_or_request_with_http_token { |token| ... }` sends 401
 * when its block turns the request down, and goes on otherwise.
 * `request_http_token_authentication` always sends it.
 */
const HTTP_AUTH_CALLS = [
  ...[
    "http_basic_authenticate_or_request_with",
    "authenticate_or_request_with_http_basic",
    "authenticate_or_request_with_http_digest",
    "authenticate_or_request_with_http_token",
  ].map((name) => ({
    name,
    defaultStatusCode: UNAUTHORIZED,
    checksTheRequest: true,
  })),
  ...[
    "request_http_basic_authentication",
    "request_http_digest_authentication",
    "request_http_token_authentication",
  ].map((name) => ({ name, defaultStatusCode: UNAUTHORIZED })),
];

/**
 * A redirect with no status sends 302, where `render` and `head` send 200.
 * `to_json` and `as_json` on a hash leave it as `render json:` sends it.
 */
const RESPONSE_STATUS_CALLS = [
  {
    name: "render",
    statusKeyword: "status",
    bodyKeyword: "json",
    bodySerializers: ["to_json", "as_json"],
  },
  { name: "head", statusArgument: 0, statusKeyword: "status" },
  { name: "redirect_to", statusKeyword: "status", defaultStatusCode: 302 },
  { name: "redirect_back", statusKeyword: "status", defaultStatusCode: 302 },
  ...HTTP_AUTH_CALLS,
];

/**
 * `response.status = 404` before a `render` that passes no status, or
 * before the implicit render, is the status Rails sends. A controller
 * hands `self.status =` to its response.
 */
const STATUS_WRITES = [
  { receiver: "response", attribute: "status" },
  { receiver: "self", attribute: "status" },
];

/** What Rack's request responds to for each method. Each is true for that method alone, so `get?` is false for a HEAD. */
const ASKS_FOR_METHOD = [
  { path: ["request", "get?"], method: "GET" },
  { path: ["request", "head?"], method: "HEAD" },
  { path: ["request", "post?"], method: "POST" },
  { path: ["request", "put?"], method: "PUT" },
  { path: ["request", "patch?"], method: "PATCH" },
  { path: ["request", "delete?"], method: "DELETE" },
  { path: ["request", "options?"], method: "OPTIONS" },
];

const ACTION_KEYWORDS = { include: "only", exclude: "except" };
const CONDITION_KEYWORDS = { holds: "if", fails: "unless" };

/**
 * A `before_action` runs before the action and ends the request when its
 * method responds. `only:` and `except:` limit it to some actions, and
 * `if:` and `unless:` to some requests. `skip_before_action` takes the
 * same four, and removes the filter for what they pick out.
 * `http_basic_authenticate_with` passes them on to a `before_action` that
 * checks the name and password. A `rescue_from` handler runs only after
 * the action raised, and takes none of them.
 */
const CONTROLLER_FILTERS = [
  {
    name: "before_action",
    methodFrom: "argument" as const,
    skippedBy: "skip_before_action",
    actionKeywords: ACTION_KEYWORDS,
    conditionKeywords: CONDITION_KEYWORDS,
  },
  {
    name: "http_basic_authenticate_with",
    methodFrom: "library" as const,
    rejectsWith: UNAUTHORIZED,
    actionKeywords: ACTION_KEYWORDS,
    conditionKeywords: CONDITION_KEYWORDS,
  },
  {
    name: "rescue_from",
    methodFrom: "withKeyword" as const,
    onThrow: true,
  },
];

/**
 * Instance methods `ActionController::Base` and `ActionController::API`
 * give every controller. A call to one reaches nothing in the project, so
 * it is left off the action's effects. A helper a gem adds, such as
 * Devise's `current_user`, comes in through `inheritedMethodNames`.
 */
const RAILS_CONTROLLER_METHODS = [
  "params",
  "request",
  "response",
  "session",
  "cookies",
  "flash",
  "headers",
  "render",
  "head",
  "redirect_to",
  "redirect_back",
  "respond_to",
  "performed?",
  "render_to_string",
  "url_for",
  "helpers",
  "logger",
  "action_name",
  "controller_name",
  "controller_path",
];

/**
 * ActiveSupport calls whose block runs as part of the class or module
 * body it is written in. `included`, `prepended` and `class_methods`
 * exist only on a concern, and a `def` inside `class_methods` is a class
 * method. The README explains what each call does with its block.
 */
const BODY_BLOCKS = [
  { name: "included", moduleOnly: true },
  { name: "prepended", moduleOnly: true },
  { name: "class_methods", moduleOnly: true, definesClassMethods: true },
  { name: "concerning", moduleBody: true },
  { name: "with_options", passesItsOptions: true },
];

const EMPTY_INFLECTIONS: Required<RbInflections> = {
  acronyms: [],
  irregular: [],
  uncountable: [],
  singular: [],
};

/** The routing key for a controller class: `Admin::OrdersController` becomes `admin/orders`. */
function controllerKeyFromQualified(
  qualifiedName: string,
  acronyms: readonly string[],
): string {
  const withoutSuffix = qualifiedName.endsWith("Controller")
    ? qualifiedName.slice(0, -"Controller".length)
    : qualifiedName;
  return underscoreConstantPath(withoutSuffix, acronyms);
}

/**
 * The naming-convention fallback, used only when the project has no
 * routes file: the routes `resources` would give one of the seven
 * conventional actions, under the controller's own name.
 */
function conventionalRoutes(
  controllerKey: string,
  actionName: string,
): Route[] {
  const resource = controllerKey.split("/").pop() ?? controllerKey;
  return restfulRoutes(actionName, `/${resource}`);
}

function resolveAgainst(
  configDirectory: string | undefined,
  value: string,
): string {
  if (configDirectory === undefined || path.isAbsolute(value)) {
    return value;
  }
  return path.resolve(configDirectory, value);
}

export function railsFramework(options: RailsPackOptions = {}): RubyPack {
  const root = appDirectoryOf(
    resolveAgainst(options.configDirectory, options.root ?? "app"),
  );
  const routesFile = resolveAgainst(
    options.configDirectory,
    options.routesFile ?? "config/routes.rb",
  );

  // Printed from the folder app/ is in, since a pack config can sit anywhere.
  const railsRoot = path.dirname(root);
  const displayPathOf = (file: string) =>
    path.isAbsolute(file) ? path.relative(railsRoot, file) : file;
  const engineRoots = () =>
    expandPatterns(options.configDirectory, options.engineRoots);
  const extraRoutesFiles = () => [
    ...filesRequiredBy(routesFile),
    ...expandPatterns(options.configDirectory, options.routesFiles),
  ];

  // Rails reads its initializers and application.rb from the app's own
  // root, which a config file kept outside the project is not in.
  const appRoot = options.configDirectory === undefined ? undefined : railsRoot;

  // The acronyms change how every constant maps to a file and a routing
  // key, so they are read once, before anything is resolved.
  const inflections =
    appRoot === undefined ? EMPTY_INFLECTIONS : readInflections(appRoot);
  const acronyms = inflections.acronyms;
  const loaded = loadedRoutesIn(railsRoot, routesFile);

  const routesInput = (): RoutesInput => ({
    routesFile: {
      file: routesFile,
      displayPath: displayPathOf(routesFile),
    },
    engines: readEngines(engineRoots(), acronyms).map((engine) => ({
      ...engine,
      displayPath:
        engine.routesFile === null
          ? engine.qualifiedName
          : displayPathOf(engine.routesFile),
    })),
    routesFiles: extraRoutesFiles().map((file) => ({
      file,
      displayPath: displayPathOf(file),
    })),
    addedFiles: loaded.added().files.map((file) => ({
      file,
      displayPath: displayPathOf(file),
    })),
    loaded,
    displayPathOf,
    inflections,
  });

  // Read lazily, because the WASM grammar loads once the adapter's file
  // loop has started, and this pack is built before that.
  let table: ReturnType<typeof readRoutes> | undefined;
  const routeTable = () => {
    table ??= readRoutes(routesInput());
    return table;
  };

  const pattern: ControllerActions = {
    type: "controllerActions",
    baseClassNames: [
      "ApplicationController",
      ...(options.baseClassNames ?? []),
    ],
    root,
    autoloadRoots: appRoot === undefined ? [] : readAutoloadRoots(appRoot),
    pathConvention: "railsUnderscore",
    acronyms,
    ancestryRootClassNames: [...RAILS_ROOT_CLASS_NAMES],
    defaultStatusCode: 200,
    responseStatusCalls: RESPONSE_STATUS_CALLS,
    statusWrites: STATUS_WRITES,
    statusCodeNames: RACK_STATUS_CODE_NAMES,
    formatSwitch: { name: "respond_to", matchesEvery: ["any", "all"] },
    respondedQuery: "performed?",
    libraryExceptions: LIBRARY_EXCEPTIONS,
    inheritedMethodNames: [
      ...RAILS_CONTROLLER_METHODS,
      ...(options.inheritedMethodNames ?? []),
    ],
    routesFile,
    filters: CONTROLLER_FILTERS,
    ownActionName: {
      method: "action_name",
      entry: { of: "params", key: "action" },
    },
    classMethodsModule: "ClassMethods",
    routesFor: (controllerQualifiedName, actionName) => {
      const key = controllerKeyFromQualified(controllerQualifiedName, acronyms);
      const found = routeTable();
      // When the routes file exists, an action it does not reach stays
      // unbound, even when its name is a conventional one.
      return found.fileFound
        ? found.routesFor(key, actionName)
        : conventionalRoutes(key, actionName);
    },
    routingGaps: () => routeTable().gaps,
    routedElsewhere: () => [
      ...routeTable().elsewhere,
      ...configuredBeside(railsRoot, displayPathOf, loaded),
    ],
    routingReads: loaded.reads,
    declaredRoutes: () => routeTable().declared,
    optionalFormat: true,
  };

  return {
    name: "rails",
    version: "10",
    protocol: "http",
    routesInOrder: true,
    discovery: [pattern],
    servedBeside: {
      // Rails serves the files under `public` ahead of its routes.
      staticDirectories: [path.join(railsRoot, "public")],
      // Rails looks a HEAD request up among the GET routes. It has no
      // response of its own for OPTIONS, so that is a 404.
      otherMethods: {
        headOnGet: { library: "actionpack", versions: ">=5.0.0 <9.0.0" },
      },
    },
    bodyBlocks: BODY_BLOCKS,
    inflections,
    // An action reads the request through these, and is handed nothing.
    requestAccessors: ["params", "request"],
    blankToNil: ["presence"],
    presenceMethods: { "present?": true, "blank?": false },
    // Rails merges the path, the query string and the body into `params`,
    // so an action's read of one cannot be told from the others and all
    // of them are spelled `params`.
    requestSpelling: {
      headers: { path: ["request", "headers"], saysWhichField: true },
      params: { path: ["params"], saysWhichField: true },
    },
    requestMethod: [
      ["request", "request_method"],
      ["request", "method"],
    ],
    requestMethodTests: ASKS_FOR_METHOD,
    bootTemplates: () => configTemplates(railsRoot),
    // These files change an action's binding without being walked, so the
    // cache key has to list them. This runs before the grammar loads, so
    // nothing here parses Ruby.
    discoveryInputs: () => [
      routesFile,
      ...drawableRoutesFiles(routesFile),
      ...engineRoots().flatMap(engineSourceFiles),
      ...extraRoutesFiles(),
      ...(appRoot === undefined
        ? []
        : [...inflectionFiles(appRoot), ...applicationFile(appRoot)]),
    ],
  };
}

/** Every existing path the patterns match, resolved against the config directory. */
function expandPatterns(
  configDirectory: string | undefined,
  patterns: readonly string[] | undefined,
): string[] {
  return (patterns ?? []).flatMap((pattern) =>
    expandPathPattern(resolveAgainst(configDirectory, pattern)),
  );
}

/**
 * The YAML files directly under `config/`. Rails renders each one through
 * ERB as it boots, before parsing it: `database.yml`, `cable.yml`,
 * `storage.yml` and any file `config_for` loads. Solid Queue's
 * `queue.yml` and Sidekiq's `sidekiq.yml` are rendered the same way.
 * Locale files are in a subdirectory and are not rendered.
 */
function configTemplates(railsRoot: string): string[] {
  return filesIn(path.join(railsRoot, "config"), ".yml");
}

/** Every `.rb` file in the directory `draw(:name)` reads from. */
function drawableRoutesFiles(routesFile: string): string[] {
  return filesIn(drawDirectoryOf(routesFile), ".rb");
}

export const declares: PackDeclaration = {
  kind: "framework",
  package: "@suss/framework-rails",
  // An app that depends on the Rails gems one at a time has railties in
  // its Gemfile and no rails.
  dependencies: [
    { ecosystem: "rubygems", name: "rails" },
    { ecosystem: "rubygems", name: "railties" },
  ],
  servesWhen:
    /\broutes\.draw\b|\bActionController::(?:API|Base)\b|<\s*(?:::)?(?:\w+::)*\w*Controller\b/,
  reads:
    "Rails controller actions (Ruby), bound to the method and path \`config/routes.rb\` gives each one. An action the routes file does not reach is still discovered, without a boundary. The YAML files under \`config/\` that Rails renders through ERB at boot are read as code that runs when the app loads.",
  configuration: {
    file: "suss.rails.json",
    example: {
      root: "app",
      routesFile: "config/routes.rb",
      engineRoots: ["engines/*"],
      routesFiles: ["plugins/*/plugin.rb"],
    },
    required: false,
    why: "the app directory a controller is defined under and the routes file suss reads each action's method and path from; rails new scaffolds both at these paths. engineRoots lists where the project keeps engines it mounts, and routesFiles any other file that adds routes, when it has either.",
    defaults: { root: "app", routesFile: "config/routes.rb" },
    paths: ["root", "routesFile", "engineRoots", "routesFiles"],
  },
};

export default railsFramework;
