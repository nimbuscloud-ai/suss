import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { nextNameOf } from "./__fixtures__/routePacks.js";
import { goRouteUnits, goUnitSummary, routePathOf } from "./discovery.js";

import type { RouteRole, ServesRole } from "@suss/extractor";
import type { GoRoutePack, GoUnit } from "./discovery.js";

afterAll(removePackProjects);

const last = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

/** A made-up library shaped like gin: groups, handlers last, middleware that is a handler. */
const WEB: GoRoutePack = {
  name: "made-up-web",
  protocol: "http",
  routes: [
    {
      table: {
        roots: { kinds: { New: 0 }, children: { in: "receiver" }, in: "file" },
        from: ["example.com/web"],
        joins: "merged",
        loops: [],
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
          GET: last("GET"),
          POST: last("POST"),
        } satisfies Record<string, RouteRole>,
      },
      pathSyntax: "colons",
      inputMapping: {
        type: "positionalParams",
        params: [{ position: 0, role: "context" }],
      },
      wrapperForm: "handler",
    },
  ],
};

/** A made-up library shaped like Go's ServeMux, with the method in the path. */
const MUX: GoRoutePack = {
  name: "made-up-mux",
  protocol: "http",
  routes: [
    {
      table: {
        roots: {
          kinds: { NewServeMux: 0 },
          children: { in: "receiver" },
          in: "file",
        },
        from: ["net/http"],
        joins: "asWritten",
        loops: [],
        roles: {
          Handle: {
            role: "serves",
            methods: { inPath: { unstated: ["*"] } },
            path: [{ at: 0 }],
            handler: { value: [{ at: 1 }] },
          },
          HandleFunc: {
            role: "serves",
            methods: { inPath: { unstated: ["*"] } },
            path: [{ at: 0 }],
            handler: { value: [{ at: 1 }] },
          },
        },
      },
      pathSyntax: "serveMux",
      inputMapping: {
        type: "positionalParams",
        params: [
          { position: 0, role: "response" },
          { position: 1, role: "request" },
        ],
      },
      wrapperForm: "takesNext",
      handlerPasses: { importedFrom: ["net/http"], named: ["HandlerFunc"] },
      servedThrough: "ServeHTTP",
    },
  ],
};

/** Each route as `METHOD path name`, with the wrappers it runs and the reason it has no path. */
function said(units: readonly GoUnit[]): string[] {
  return units.map(({ structure }) => {
    const semantics = structure.boundaryBinding?.semantics;
    const rest =
      semantics?.name === "rest"
        ? `${semantics.method ?? "?"} ${semantics.path ?? "?"}`
        : "?";
    const wrappers = (structure.wrappers ?? []).map((one) => one.name);
    const around = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
    const unread =
      structure.unreadBinding === undefined
        ? ""
        : ` (${structure.unreadBinding})`;
    return `${rest} ${structure.identity.name}${around}${unread}`;
  });
}

describe("a route that spreads a slice of handlers", () => {
  it("is announced at its path with no function when the slice did not read, so a client still pairs with it", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func auth(c *web.Context) {}

func show(c *web.Context) {}

func main() {
	r := web.New()
	hs := []web.HandlerFunc{auth, show}
	r.GET("/read/:id", hs...)
	r.GET("/made/:id", auth, made()...)
	r.GET(parts()...)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(routes)).toEqual([
      "GET /read/{id} show [auth]",
      "GET /made/{id} GET [auth r.GET(...)]",
      "GET ? GET [r.GET(...)] (suss could not settle the route's path to one string (`r.GET` at main.go:14), so the binding has no path and doesn't pair with anything)",
    ]);
    expect(routes.map((route) => route.structure.bodyContent)).toEqual([
      "statements",
      "elsewhere",
      "elsewhere",
    ]);
  });
});

describe("route units from a library whose handlers come last", () => {
  it("builds a unit on the function each route runs, with its path's parameters as holes", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

type Server struct{}

func (s *Server) health(c *web.Context) {}

func showUser(c *web.Context) {}

func files(c *web.Context) {}

func main() {
	s := &Server{}
	r := web.New()
	r.GET("/users/:id", showUser)
	r.GET("/health", s.health)
	r.POST("/items", func(c *web.Context) {})
	r.GET("/files/*path", files)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(routes)).toEqual([
      "GET /users/{id} showUser",
      "GET /health Server.health",
      "POST /items POST",
      "GET /files/{path*} files",
    ]);
    expect(routes.map(({ structure }) => structure.identity.nameKind)).toEqual([
      undefined,
      undefined,
      "label",
      undefined,
    ]);
    expect(routes[1]?.structure.identity.exportPath).toEqual([
      "Server",
      "health",
    ]);
    expect(routes[0]?.structure.parameters).toEqual([
      { name: "c", position: 0, role: "context", typeText: "*web.Context" },
    ]);
    expect(routes.every((unit) => unit.fn !== null)).toBe(true);
    expect(routes.map((unit) => unit.registered.line)).toEqual([
      16, 17, 18, 19,
    ]);
  });

  it("builds the routes a project function registers on the router it is handed, under the group it is handed at each call", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func list(c *web.Context) {}

func show(c *web.Context) {}

func resources(g *web.Group) {
	g.GET("", list)
	g.GET("/:id", show)
}

func main() {
	r := web.New()
	resources(r.Group("/users"))
	resources(r.Group("/teams"))
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(routes)).toEqual([
      "GET /users list",
      "GET /users/{id} show",
      "GET /teams list",
      "GET /teams/{id} show",
    ]);
  });

  it("builds the routes a function in another package registers on the router it is handed, with the handler it is handed", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"example.com/app/users"
	"example.com/web"
)

func show(c *web.Context) {}

func main() {
	r := web.New()
	users.Register(r.Group("/users"), show)
}
`,
      "users/routes.go": `package users

import "example.com/web"

func list(c *web.Context) {}

func Register(g *web.Group, one web.HandlerFunc) {
	g.GET("", list)
	g.GET("/:id", one)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(routes)).toEqual(["GET /users list", "GET /users/{id} show"]);
  });

  it("puts the middleware a router, a group and a route register in front of the handler, and lists what it can't read", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func logged(c *web.Context) {}

func requireAdmin() web.HandlerFunc {
	return func(c *web.Context) {}
}

func stats(c *web.Context) {}

func main() {
	r := web.New()
	r.Use(logged, web.Recovery())
	admin := r.Group("/admin", requireAdmin())
	admin.GET("/stats", audited, stats)
}

func audited(c *web.Context) {}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [WEB], at.db);

    expect(said(routes)).toEqual([
      "GET /admin/stats stats [logged web.Recovery() requireAdmin audited]",
    ]);
    expect(
      wrappers.map(
        ({ structure }) =>
          `${structure.identity.kind} ${structure.identity.name}:${structure.identity.range.start}`,
      ),
    ).toEqual([
      "middleware logged:5",
      "middleware requireAdmin:8",
      "middleware audited:20",
    ]);
    const unread = routes[0]?.structure.wrappers?.[1];
    expect(unread?.file.endsWith("main.go")).toBe(true);
    expect(unread?.line).toBe(15);
  });

  it("gives a route whose path does not read a unit with no path that says why, in the pack's words when it has its own", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"os"

	"example.com/web"
)

func show(c *web.Context) {}

func main() {
	r := web.New()
	r.GET(os.Getenv("SHOW_PATH"), show)
	r.Group(os.Getenv("BASE")).GET("/show", show)
}
`,
    });
    const own: GoRoutePack = {
      ...WEB,
      routes: (WEB.routes ?? []).map((pattern) => ({
        ...pattern,
        unread: { pathUnread: "web reads this path at start-up" },
      })),
    };
    const ending = "so the binding has no path and doesn't pair with anything";
    const inGroup = `? ? show (A group or router the route is registered under has a path that is not a string suss could read (\`r.Group\` at main.go:14), ${ending})`;

    expect(said(goRouteUnits(at.files(), [WEB], at.db).routes)).toEqual([
      `? ? show (suss could not settle the route's path to one string (\`r.GET\` at main.go:13), ${ending})`,
      inGroup,
    ]);
    expect(said(goRouteUnits(at.files(), [own], at.db).routes)).toEqual([
      `? ? show (web reads this path at start-up (\`r.GET\` at main.go:13), ${ending})`,
      inGroup,
    ]);
  });

  it("marks a route registered in a fixtures package nothing in production imports as test code", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/web"

func ping(c *web.Context) {}

func main() {
	r := web.New()
	r.GET("/ping", ping)
}
`,
      "hooks/fixtures/server.go": `package fixtures

import "example.com/web"

func sample(c *web.Context) {}

func Serve() {
	r := web.New()
	r.POST("/sample", sample)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);
    const byName = new Map(
      routes.map((unit) => [unit.structure.identity.name, unit]),
    );

    expect(byName.get("ping")?.inTests).toBe(false);
    expect(byName.get("sample")?.inTests).toBe(true);
    const summary = goUnitSummary(byName.get("sample") as GoUnit);
    expect(summary.location.inTests).toBe(true);
    expect(goUnitSummary(byName.get("ping") as GoUnit).location.inTests).toBe(
      undefined,
    );
  });
});

describe("routes a test registers", () => {
  const ROUTES = `package main

import "example.com/web"

func logged(c *web.Context) {}

func list(c *web.Context) {}

func register(g *web.Group) {
	g.GET("/list", logged, list)
}
`;
  const testedAs = (units: readonly GoUnit[]): string[] =>
    said(units).map(
      (line, at) => `${line}${units[at]?.inTests ? " test" : ""}`,
    );

  it("are test code, without those a production function adds to the test's router", async () => {
    const at = await packProject({
      "routes.go": ROUTES,
      "routes_test.go": `package main

import (
	"testing"

	"example.com/web"
)

func stub(c *web.Context) {}

func TestList(t *testing.T) {
	r := web.New()
	register(r.Group("/under-test"))
	r.GET("/stub", logged, stub)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);

    expect(testedAs(routes)).toEqual(["GET /stub stub [logged] test"]);
  });

  it("leave the route the program serves, and the middleware both run, as production code", async () => {
    const at = await packProject({
      "routes.go": ROUTES,
      "main.go": `package main

import "example.com/web"

func main() {
	r := web.New()
	register(r.Group("/v1"))
	register(r.Group("/v2"))
}
`,
      "routes_test.go": `package main

import (
	"testing"

	"example.com/web"
)

func TestList(t *testing.T) {
	r := web.New()
	register(r.Group("/v1"))
}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [WEB], at.db);

    expect(testedAs(routes)).toEqual([
      "GET /v1/list list [logged]",
      "GET /v2/list list [logged]",
    ]);
    expect(testedAs(wrappers)).toEqual(["? logged"]);
  });
});

describe("middleware a Use registers", () => {
  const HANDLERS = `package main

import "example.com/web"

func auth(c *web.Context) {}

func audit(c *web.Context) {}

func show(c *web.Context) {}
`;
  const read = async (
    source: string,
    files: Record<string, string> = {},
  ): Promise<string[]> => {
    const at = await packProject({
      "handlers.go": HANDLERS,
      "main.go": `package main\n\nimport "example.com/web"\n\n${source}`,
      ...files,
    });
    const { routes } = goRouteUnits(at.files(), [WEB], at.db);
    return said(routes)
      .map((line, position) =>
        routes[position]?.inTests ? `${line} test` : line,
      )
      .sort();
  };

  it("covers what main serves when init registers it, and only the tests when a test does", async () => {
    const routes = await read(
      `var router = web.New()

func main() {
	setup()
	router.GET("/main", show)
}

func setup() {
	router.GET("/setup", show)
}

func init() {
	router.Use(auth)
}
`,
      {
        "main_test.go": `package main

import "testing"

func TestRoutes(t *testing.T) {
	router.Use(audit)
	router.GET("/one", show)
	router.GET("/two", show)
	router.GET("/three", show)
	setup()
}
`,
      },
    );

    expect(routes).toEqual([
      "GET /main show [auth]",
      "GET /one show [auth audit] test",
      "GET /setup show [auth]",
      "GET /three show [auth audit] test",
      "GET /two show [auth audit] test",
    ]);
  });

  it("doesn't cover what main serves when nothing calls the function that registers it", async () => {
    const routes = await read(`var router = web.New()

func Admin() {
	router.Use(auth)
	router.GET("/x", show)
	router.GET("/y", show)
}

func main() {
	router.GET("/public", show)
}
`);

    expect(routes).toEqual([
      "GET /public show",
      "GET /x show [auth]",
      "GET /y show [auth]",
    ]);
  });

  it("covers the routes after the call of a closure that a helper returned", async () => {
    const routes = await read(`func protect(r *web.Engine) func() {
	return func() { r.Use(auth) }
}

func main() {
	r := web.New()
	apply := protect(r)
	r.GET("/open", show)
	apply()
	r.GET("/me", show)
}
`);

    expect(routes).toEqual(["GET /me show [auth]", "GET /open show"]);
  });

  it("covers each group that a loop hands to a helper in turn", async () => {
    const routes = await read(`func protect(g *web.Group) { g.Use(auth) }

func main() {
	r := web.New()
	a := r.Group("/a")
	b := r.Group("/b")
	groups := []*web.Group{a, b}
	for _, one := range groups {
		protect(one)
		one.Use(audit)
	}
	a.GET("/x", show)
	b.GET("/x", show)
}
`);

    expect(routes).toEqual([
      "GET /a/x show [auth audit]",
      "GET /b/x show [auth audit]",
    ]);
  });

  it("is read to an end when a field is set to a chain of calls on itself", async () => {
    const routes = await read(`type server struct{ r web.Routes }

func main() {
	s := &server{}
	s.r = web.New()
	s.r = s.r.Use(auth).Use(audit)
	s.r.GET("/late", show)
	other := web.New()
	other.GET("/other", show)
}
`);

    expect(routes).toContain("GET /other show");
  });
});

describe("the file a route unit is shown in", () => {
  it("is the path in the project, on the unit, its wrappers, its registration and what is served beside it", async () => {
    const at = await packProject({
      "api/handlers.go": `package api

import "example.com/web"

func Logged(c *web.Context) {}

func List(c *web.Context) {}
`,
      "main.go": `package main

import (
	"example.com/app/api"
	"example.com/web"
)

func main() {
	r := web.New()
	r.Use(web.Recovery())
	r.GET("/list", api.Logged, api.List)
	r.NoRoute(api.List)
}
`,
    });
    const pack: GoRoutePack = {
      ...WEB,
      servedBeside: { fallbacks: ["NoRoute"] },
    };
    const { routes, wrappers, servedBeside } = goRouteUnits(
      at.files(),
      [pack],
      at.db,
    );
    const [route] = routes;

    expect(route?.structure.identity.file).toBe("api/handlers.go");
    expect(route?.structure.wrappers?.map((one) => one.file)).toEqual([
      "main.go",
      "api/handlers.go",
    ]);
    expect(route?.registered.file).toBe("main.go");
    expect(wrappers.map((one) => one.structure.identity.file)).toEqual([
      "api/handlers.go",
    ]);
    expect(servedBeside.get("made-up-web")?.map((one) => one.file)).toEqual([
      "main.go",
    ]);
  });
});

describe("route units from a library whose handlers are values of a type or wrapped in calls", () => {
  it("reads a handler through a conversion, through its type's ServeHTTP, and under middleware handed the next handler", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/lib"
)

type orders struct{}

func (o *orders) ServeHTTP(w http.ResponseWriter, r *http.Request) {}

func show(w http.ResponseWriter, r *http.Request) {}

func files(w http.ResponseWriter, r *http.Request) {}

func home(w http.ResponseWriter, r *http.Request) {}

func admin(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items/{id}", show)
	mux.Handle("/static/", http.HandlerFunc(files))
	mux.Handle("POST /orders", &orders{})
	mux.Handle("GET /admin/{rest...}", auth(http.HandlerFunc(admin)))
	mux.HandleFunc("GET /{$}", home)
	mux.Handle("GET /lib", lib.Handler())
}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [MUX], at.db);

    expect(said(routes)).toEqual([
      "GET /items/{id} show",
      "* /static/* files",
      "POST /orders orders.ServeHTTP",
      "GET /admin/{rest*} admin [auth]",
      "GET / home",
      "GET /lib lib.Handler()",
    ]);
    expect(routes[5]?.fn).toBe(null);
    expect(routes[5]?.structure.bodyContent).toBe("elsewhere");
    expect(routes[0]?.structure.parameters.map((one) => one.role)).toEqual([
      "response",
      "request",
    ]);
    expect(
      wrappers.map(
        (unit) =>
          `${unit.structure.identity.name}:${unit.structure.identity.range.start} next=${nextNameOf(unit)}`,
      ),
    ).toEqual(["auth:22 next=next"]);
    expect(routes[3]?.structure.wrappers).toEqual([
      { file: wrappers[0]?.structure.identity.file, name: "auth", line: 22 },
    ]);
  });
});

describe("a route's path", () => {
  it("keeps the base the deployment serves the app under as written, and reads parameters after it", () => {
    expect(routePathOf("{RootPath}/repos/{owner:[a-z]{2,}}/x", "braces")).toBe(
      "{RootPath}/repos/{owner}/x",
    );
    expect(routePathOf("{RootPath}/repos/:id", "colons")).toBe(
      "{RootPath}/repos/{id}",
    );
    expect(routePathOf("/files/*", "braces")).toBe("/files/*");
    expect(routePathOf("/a/{b}/", "serveMux")).toBe("/a/{b}/*");
    expect(routePathOf("/a/{$}", "serveMux")).toBe("/a/");
    expect(routePathOf("/as/:written", undefined)).toBe("/as/:written");
  });

  it("reads a parameter written with a colon up to the next slash, whatever characters are in it", () => {
    expect(routePathOf("/users/:user-id/posts/:post.id", "colons")).toBe(
      "/users/{user-id}/posts/{post.id}",
    );
  });

  it("leaves a brace that never closes as written", () => {
    expect(routePathOf("{RootPath/repos/{id", "braces")).toBe(
      "{RootPath/repos/{id",
    );
  });
});

const BUILDS_ROLE: RouteRole = {
  role: "builds",
  links: {
    HandleFunc: { path: { at: 0 }, handler: { at: 1 } },
    Path: { path: { at: 0 } },
    PathPrefix: { prefix: { at: 0 } },
    Methods: { methods: { from: 0 } },
    HandlerFunc: { handler: { at: 0 } },
    Subrouter: { scopes: true },
    Queries: { narrows: true },
    Host: { narrows: true },
  },
  unstatedMethods: ["*"],
};

const BUILDER_PACK: GoRoutePack = {
  name: "made-up-builder",
  protocol: "http",
  routes: [
    {
      table: {
        roots: {
          kinds: { NewRouter: 0 },
          children: { in: "receiver" },
          in: "file",
        },
        from: ["example.com/mux"],
        joins: "merged",
        loops: [],
        roles: {
          Use: { role: "wraps", wrappers: { from: 0 } },
          HandleFunc: BUILDS_ROLE,
          Path: BUILDS_ROLE,
          PathPrefix: BUILDS_ROLE,
        },
      },
      pathSyntax: "braces",
      inputMapping: {
        type: "positionalParams",
        params: [
          { position: 0, role: "response" },
          { position: 1, role: "request" },
        ],
      },
      wrapperForm: "takesNext",
      servedThrough: "ServeHTTP",
    },
  ],
};

describe("routes built across chains with narrowing matchers", () => {
  it("folds two narrowed registrations on the same function into one low-confidence summary and keeps distinct functions separate", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/mux"
)

func listOrders(w http.ResponseWriter, r *http.Request) {}
func v1Item(w http.ResponseWriter, r *http.Request) {}
func v2Item(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/orders", listOrders).Methods(http.MethodGet).Queries("page", "{page}")
	r.HandleFunc("/orders", listOrders).Methods("GET").Host("api.example.com")
	r.HandleFunc("/items", v1Item).Methods("GET").Queries("v", "1")
	r.HandleFunc("/items", v2Item).Methods("GET").Queries("v", "2")
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [BUILDER_PACK], at.db);
    const summaries = routes.map((unit) =>
      goUnitSummary({
        ...unit,
        structure: { ...unit.structure, bodyContent: "empty" },
      }),
    );

    expect(said(routes)).toEqual([
      "GET /orders listOrders",
      "GET /items v1Item",
      "GET /items v2Item",
    ]);
    expect(summaries.map((s) => [s.identity.name, s.confidence])).toEqual([
      [
        "listOrders",
        {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Queries` and `Host`, which suss doesn't compare",
        },
      ],
      [
        "v1Item",
        {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Queries`, which suss doesn't compare",
        },
      ],
      [
        "v2Item",
        {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Queries`, which suss doesn't compare",
        },
      ],
    ]);
  });

  it("stamps routeOrder on non-narrowed routes when routesInOrder is true", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/mux"
)

func first(w http.ResponseWriter, r *http.Request) {}
func second(w http.ResponseWriter, r *http.Request) {}
func filtered(w http.ResponseWriter, r *http.Request) {}
func solo(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/items/{id}", first).Methods("GET")
	r.HandleFunc("/items/special", second).Methods("GET")
	r.HandleFunc("/items/q", filtered).Methods("GET").Queries("q", "{q}")

	other := mux.NewRouter()
	other.HandleFunc("/only", solo).Methods("GET")
}
`,
    });
    const orderedPack: GoRoutePack = { ...BUILDER_PACK, routesInOrder: true };
    const { routes } = goRouteUnits(at.files(), [orderedPack], at.db);
    const byName = new Map(
      routes.map((u) => [u.structure.identity.name, u.structure.routeOrder]),
    );
    expect(byName.get("first")?.at).toBe(0);
    expect(byName.get("second")?.at).toBe(1);
    expect(byName.get("first")?.router).toBe(byName.get("second")?.router);
    expect(byName.get("filtered")).toBeUndefined();
    expect(byName.get("solo")).toBeUndefined();
  });
});
