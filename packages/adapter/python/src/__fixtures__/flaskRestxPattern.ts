/**
 * The route discovery the flask-restx pack supplies, for a test that reads
 * a project with resources decorated on a namespace or an API, and the
 * wrappers it reads around them. The adapter cannot depend on the pack,
 * so both are written out again here.
 */

import { anyOf, constructedFrom, returnedBy } from "@suss/recognize";

import type { RouteTableDeclaration, ScopesRole } from "@suss/extractor";
import type {
  DeclaredRoutes,
  DecoratedClassRoute,
  PyStatusHandlers,
  PyWrapperForm,
  RouterUnreadWords,
} from "../pack.js";

const STATUS_HANDLERS: PyStatusHandlers = {
  errorsOf: "werkzeug.exceptions.HTTPException",
  forClasses: { 500: [] },
};

const NAMESPACE: ScopesRole = {
  role: "scopes",
  path: [{ keyword: "path" }, { at: 2 }],
  defaultPath: { slashThen: [{ at: 0 }, { keyword: "name" }] },
  children: { in: "receiver" },
  noValue: "unstated",
  trailingSlash: "trimmed",
};

/** The route table for an API built by `Api()`, whose resources serve these methods. */
export function flaskRestxTestTable(
  modules: readonly string[] = ["flask_restx"],
  verbs: readonly string[] = ["get", "post"],
): RouteTableDeclaration {
  return {
    roots: {
      kinds: { Api: 0 },
      children: { in: "receiver" },
      in: "file",
      path: [{ keyword: "prefix" }],
      noValue: "unstated",
      carrier: {
        at: [{ at: 0 }, { keyword: "app" }],
        handedBy: "init_app",
        from: ["flask"],
        paths: { Blueprint: [{ keyword: "url_prefix" }, { at: 5 }] },
        noValue: "unstated",
        registeredBy: {
          method: "register_blueprint",
          at: [{ at: 0 }, { keyword: "blueprint" }],
          path: [{ keyword: "url_prefix" }],
          noValue: "nullUnstated",
        },
      },
    },
    from: modules,
    joins: "merged",
    unreadPrefix: "keepsPath",
    loops: ["for"],
    throughWrappers: true,
    roles: {
      route: {
        role: "serves",
        methods: { members: verbs },
        path: [{ at: 0 }],
        handler: { decorated: true },
      },
      add_namespace: {
        role: "mount",
        table: [{ at: 0 }, { keyword: "ns" }],
        at: [{ keyword: "path" }, { at: 1 }],
        prefix: "replaces",
        noValue: "unstated",
      },
      Namespace: NAMESPACE,
      namespace: NAMESPACE,
    },
  };
}

export const FLASK_RESTX_TEST_UNREAD: RouterUnreadWords = {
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
  prefixUnstated:
    "states no path, and its name, which flask-restx makes one from, is not a string literal",
  root: {
    mountedOn: "is mounted on an object that {reason}",
    rootPrefixUnread: "states a prefix of its own that is not a string literal",
    carrierSeveral: "is built from more than one candidate",
    carrierUnfollowed: "is built from something this reading cannot follow",
    carrierShared:
      "is built from one whose variable name holds a second construction",
    carrierPrefixUnread:
      "is built from one whose prefix is not a string literal",
    carrierRegistrationUnread:
      "is built from one registered under a prefix that is not a string literal",
    carrierNested:
      "is built from one registered inside another, one hop past what this reading follows",
    carrierRegisteredTwice: "is built from one registered more than once",
  },
};

/** flask-restx's routes with these modules and methods, as a pattern's `routes` field. */
export function flaskRestxTestRoutes(
  modules?: readonly string[],
  verbs?: readonly string[],
): DeclaredRoutes {
  return {
    table: flaskRestxTestTable(modules, verbs),
    unread: FLASK_RESTX_TEST_UNREAD,
  };
}

/** Why the Flask app's own error handler may not run for a resource. */
export const APP_HANDLER_DOUBT =
  "flask-restx hands an error to the Flask app only with PROPAGATE_EXCEPTIONS, TESTING or DEBUG on";

/** What Flask and flask-restx run around a resource, as the pack declares it. */
export function flaskRestxTestWrappers(
  modules: readonly string[] = ["flask_restx"],
): PyWrapperForm[] {
  const app = constructedFrom({ from: ["flask"], named: ["Flask"] });
  const api = constructedFrom({ from: modules, named: ["Api"] });
  return [
    {
      type: "decoratedWrapper",
      attribute: "before_request",
      registrars: [{ made: app, covers: "everyRoute" }],
      returnedValueResponds: true,
    },
    {
      type: "decoratedWrapper",
      attribute: "errorhandler",
      registrars: [
        {
          made: app,
          covers: "everyRoute",
          picksNearestClass: true,
          mayNotRun: APP_HANDLER_DOUBT,
        },
        { made: api, covers: "rootRoutes" },
        {
          made: anyOf(
            constructedFrom({ from: modules, named: ["Namespace"] }),
            returnedBy("namespace", api),
          ),
          covers: "mountedRootRoutes",
          needsClass: true,
        },
      ],
      throwParam: 0,
      catchesArgument: 0,
      statusHandlers: STATUS_HANDLERS,
      registeringCalls: {
        register_error_handler: {
          function: [{ at: 1 }, { keyword: "f" }],
          catches: [{ at: 0 }, { keyword: "code_or_exception" }],
        },
      },
    },
    {
      type: "decoratedWrapper",
      attribute: "app_errorhandler",
      registrars: [
        {
          made: constructedFrom({ from: ["flask"], named: ["Blueprint"] }),
          covers: "everyRoute",
          picksNearestClass: true,
          mayNotRun: APP_HANDLER_DOUBT,
        },
      ],
      throwParam: 0,
      catchesArgument: 0,
      statusHandlers: STATUS_HANDLERS,
    },
  ];
}

/** A resource pattern over these modules and methods, with Flask's path syntax and nothing else. */
export function flaskRestxTestPattern(
  modules: readonly string[] = ["flask_restx"],
  verbs?: readonly string[],
): DecoratedClassRoute {
  return {
    type: "decoratedClassRoute",
    importModule: [...modules],
    routes: flaskRestxTestRoutes(modules, verbs),
    pathParamSyntax: "flaskConverters",
  };
}
