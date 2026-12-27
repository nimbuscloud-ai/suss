/**
 * Packs for two made-up routers and Go's ServeMux, for tests of whole
 * programs. `example.com/web` registers routes the way gin does, and
 * `example.com/chi` the way chi does.
 */

import { goRouteUnits } from "../discovery.js";
import { parametersWritten } from "../handlerTypes.js";
import { packProject } from "./packProject.js";

import type { WrapperReference } from "@suss/behavioral-ir";
import type { InputMappingPattern, RouteRole } from "@suss/extractor";
import type { GoRoutePack, GoRouteUnits, GoWrapperUnit } from "../discovery.js";

export type RouteLibrary = "gin" | "chi" | "mux";

/** A route whose handler is its last argument, after its own middleware, and which gives its router back. */
const lastHandler = (method: string): RouteRole => ({
  role: "serves",
  returnsRouter: true,
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

const secondHandler = (method: string): RouteRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
});

const RESPONSE_AND_REQUEST: InputMappingPattern = {
  type: "positionalParams",
  params: [
    { position: 0, role: "response" },
    { position: 1, role: "request" },
  ],
};

const NET_HTTP = {
  handlerPasses: { importedFrom: ["net/http"], named: ["HandlerFunc"] },
  stripsPrefix: {
    importedFrom: ["net/http"],
    named: ["StripPrefix"],
    prefix: { at: 0 },
    handler: { at: 1 },
  },
  servedThrough: "ServeHTTP",
  wrapperForm: "takesNext",
} as const;

export const GIN: GoRoutePack = {
  name: "gin",
  protocol: "http",
  routes: [
    {
      table: {
        roots: { kinds: { New: 0 }, children: { in: "receiver" }, in: "file" },
        from: ["example.com/web"],
        joins: "cleaned",
        loops: ["for"],
        deploymentBase: true,
        roles: {
          Group: {
            role: "scopes",
            path: [{ at: 0 }],
            noValue: "unreadable",
            wrappers: { from: 1 },
            children: { in: "receiver" },
          },
          Use: {
            role: "wraps",
            wrappers: { from: 0 },
            children: { in: "receiver" },
          },
          GET: lastHandler("GET"),
          POST: lastHandler("POST"),
          PUT: lastHandler("PUT"),
          PATCH: lastHandler("PATCH"),
          DELETE: lastHandler("DELETE"),
        },
      },
      startsServer: ["Run", "RunTLS"],
      pathSyntax: "colons",
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "context" }],
      },
      wrapperForm: "handler",
      handlerType: {
        importedFrom: ["example.com/web"],
        named: ["HandlerFunc"],
        takes: ["Context"],
      },
    },
  ],
  servedBeside: { fallbacks: ["NoRoute"], statics: { Static: { at: 0 } } },
};

const CHI: GoRoutePack = {
  name: "chi",
  protocol: "http",
  routes: [
    {
      table: {
        roots: {
          kinds: { NewRouter: 0 },
          children: { in: "receiver" },
          in: "file",
        },
        from: ["example.com/chi"],
        joins: "merged",
        loops: ["for"],
        deploymentBase: true,
        roles: {
          Use: { role: "wraps", wrappers: { from: 0 } },
          With: {
            role: "scopes",
            wrappers: { from: 0 },
            children: { in: "receiver" },
          },
          Group: { role: "scopes", children: { in: "callback", at: 0 } },
          Route: {
            role: "scopes",
            path: [{ at: 0 }],
            noValue: "unreadable",
            children: { in: "callback", at: 1 },
          },
          Mount: {
            role: "mount",
            table: [{ at: 1 }],
            at: [{ at: 0 }],
            prefix: "inFront",
          },
          Get: secondHandler("GET"),
          Post: secondHandler("POST"),
          Put: secondHandler("PUT"),
          Patch: secondHandler("PATCH"),
          Delete: secondHandler("DELETE"),
          Handle: secondHandler("*"),
          HandleFunc: secondHandler("*"),
        },
      },
      pathSyntax: "braces",
      inputMapping: RESPONSE_AND_REQUEST,
      ...NET_HTTP,
    },
  ],
  servedBeside: { fallbacks: ["NotFound"] },
};

const MUX_ROLE: RouteRole = {
  role: "serves",
  methods: { inPath: { unstated: ["*"] } },
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

export const MUX: GoRoutePack = {
  name: "mux",
  protocol: "http",
  routes: [
    {
      table: {
        roots: {
          kinds: { NewServeMux: 0, ServeMux: 0 },
          children: { in: "receiver" },
          in: "file",
        },
        from: ["net/http"],
        joins: "asWritten",
        loops: ["for"],
        roles: { Handle: MUX_ROLE, HandleFunc: MUX_ROLE },
      },
      sharedRouter: {
        named: "DefaultServeMux",
        builtBy: "NewServeMux",
        registeredBy: {
          "net/http/pprof": ["/debug/pprof/"],
          expvar: ["/debug/vars"],
        },
      },
      pathSyntax: "serveMux",
      inputMapping: RESPONSE_AND_REQUEST,
      ...NET_HTTP,
    },
  ],
};

/** The packs a run over an app on each library has. An app on gin or chi may build a ServeMux as well. */
export const ROUTE_PACKS: Readonly<
  Record<RouteLibrary, readonly GoRoutePack[]>
> = { gin: [GIN, MUX], chi: [CHI, MUX], mux: [MUX] };

const IMPORT_PATHS: Readonly<Record<string, string>> = {
  chi: "example.com/chi",
  fmt: "fmt",
  http: "net/http",
  os: "os",
  path: "path",
  strings: "strings",
  web: "example.com/web",
};

/** The middleware and handlers the programs use, by library. */
const COMMON: Readonly<Record<"gin" | "net/http", string>> = {
  gin: `
func auth(c *web.Context) {}

func logged(c *web.Context) {}

func list(c *web.Context) {}

func show(c *web.Context) {}
`,
  "net/http": `
func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func logged(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func list(w http.ResponseWriter, r *http.Request) {}

func show(w http.ResponseWriter, r *http.Request) {}
`,
};

/** A file of `package main` with the imports its body uses written in. */
function withImports(body: string): string {
  const imports = Object.entries(IMPORT_PATHS)
    .filter(([name]) => new RegExp(`\\b${name}\\.[A-Z]`).test(body))
    .map(([, path]) => `\t"${path}"\n`);
  return `package main\n\nimport (\n${imports.join("")})\n\n${body}`;
}

/** What discovery reads over a program written as the body of `main.go`, which can use `auth`, `logged`, `list` and `show`. */
export async function unitsOver(
  library: RouteLibrary,
  body: string,
  testBody?: string,
): Promise<GoRouteUnits> {
  const at = await packProject({
    "common.go": withImports(COMMON[library === "gin" ? "gin" : "net/http"]),
    "main.go": withImports(body),
    ...(testBody === undefined
      ? {}
      : { "main_test.go": withImports(testBody) }),
  });
  return goRouteUnits(at.files(), ROUTE_PACKS[library], at.db);
}

/** The name of the parameter that middleware is handed the next handler in, or null for middleware that isn't handed one. */
export function nextNameOf({ next }: GoWrapperUnit): string | null {
  return next === null
    ? null
    : (parametersWritten(next.fn)[next.position]?.name ?? null);
}

/** A route's middleware by its name, or `maybe auth` when it may not run. */
export function middlewareSaid({ name, mayNotRun }: WrapperReference): string {
  return mayNotRun === undefined ? name : `maybe ${name}`;
}

/**
 * Each route as `METHOD path handler [middleware]`, sorted. A path that
 * did not read is `unread`, middleware suss has no function for ends in a
 * question mark, and middleware that may not run is `maybe auth`.
 */
export function routesSaid({ routes, wrappers }: GoRouteUnits): string[] {
  const read = new Set(
    wrappers.map(({ structure: { identity } }) =>
      [identity.file, identity.range.start, identity.name].join(":"),
    ),
  );
  return routes
    .map(({ structure, fn }) => {
      const semantics = structure.boundaryBinding?.semantics;
      const at =
        semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path ?? "unread"}`
          : "? unread";
      const around = (structure.wrappers ?? []).map((one) => {
        const isRead = read.has([one.file, one.line, one.name].join(":"));
        return `${middlewareSaid(one)}${isRead ? "" : "?"}`;
      });
      const handler = fn === null ? "?" : structure.identity.name;
      return `${at} ${handler} [${around.join(" ")}]`;
    })
    .sort();
}
