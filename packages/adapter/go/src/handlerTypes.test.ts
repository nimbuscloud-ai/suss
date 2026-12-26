import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { nextNameOf } from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";

import type { RouteRole, ServesRole } from "@suss/extractor";
import type { GoRoutePack, GoRouteUnits } from "./discovery.js";

afterAll(removePackProjects);

const GET: ServesRole = {
  role: "serves",
  methods: ["GET"],
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

const ROOTS = {
  kinds: { New: 0 },
  children: { in: "receiver" },
  in: "file",
} as const;

/** Handlers and middleware written as net/http's. */
const NET: GoRoutePack = {
  name: "made-up-net",
  protocol: "http",
  routes: [
    {
      table: {
        roots: ROOTS,
        from: ["example.com/mux"],
        joins: "asWritten",
        loops: [],
        roles: { Get: GET, Use: { role: "wraps", wrappers: { from: 0 } } },
      },
      pathSyntax: "braces",
      handlerPasses: { importedFrom: ["net/http"], named: ["HandlerFunc"] },
      servedThrough: "ServeHTTP",
      wrapperForm: "takesNext",
    },
  ],
};

/** Handlers of the library's own type, which middleware is too. */
const WEB: GoRoutePack = {
  name: "made-up-web",
  protocol: "http",
  routes: [
    {
      table: {
        roots: ROOTS,
        from: ["example.com/web"],
        joins: "merged",
        loops: [],
        roles: {
          GET: { ...GET, handler: { value: [{ last: true }] } },
          Use: { role: "wraps", wrappers: { from: 0 } },
          Group: {
            role: "scopes",
            path: [{ at: 0 }],
            noValue: "unreadable",
            wrappers: { from: 1 },
            children: { in: "receiver" },
          },
        } satisfies Record<string, RouteRole>,
      },
      pathSyntax: "colons",
      wrapperForm: "handler",
      handlerType: {
        importedFrom: ["example.com/web"],
        named: ["HandlerFunc"],
        takes: ["Context"],
      },
    },
  ],
};

/** Each route as `path handler [wrappers]`, with `?` for a handler that did not read. */
function said({ routes }: GoRouteUnits): string[] {
  return routes.map(({ structure, fn }) => {
    const semantics = structure.boundaryBinding?.semantics;
    const path = semantics?.name === "rest" ? semantics.path : "?";
    const around = (structure.wrappers ?? []).map((one) => one.name).join(" ");
    const handler = fn === null ? "?" : structure.identity.name;
    return `${path} ${handler}${around === "" ? "" : ` [${around}]`}`;
  });
}

function middlewareSaid({ wrappers }: GoRouteUnits): string[] {
  return wrappers.map(
    (unit) => `${unit.structure.identity.name} next=${nextNameOf(unit)}`,
  );
}

const NET_HANDLERS = `package main

import (
	"net/http"
	web "net/http"
)

type User struct{}

type Finder func(id string) (User, error)

type Page func(w http.ResponseWriter, r *http.Request) error

type Serves interface{ http.Handler }

type Kept struct{ h http.Handler }

type Hub struct{}

func (h *Hub) ServeHTTP(w http.ResponseWriter, r *http.Request) {}

func NewHub() *Hub { return &Hub{} }

func openHub() (*Hub, error) { return &Hub{}, nil }

func load(id string) (User, error) { return User{}, nil }

func allowed(r *http.Request) bool { return true }

func show(w http.ResponseWriter, r *http.Request) {}

func page(w http.ResponseWriter, r *http.Request) error { return nil }

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func logged(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { next(w, r) }
}

func requireRole(role string, next web.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func serves(next Serves) http.Handler { return auth(logged(next.ServeHTTP)) }

func showUser(find Finder) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { find("x") }
}

func guarded(check func(*http.Request) bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { check(r) })
}

func stream(hub *Hub) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {}
}

func render(p Page) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { p(w, r) }
}

func either(a, b http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { a.ServeHTTP(w, r) })
}

func whichever(on bool) http.HandlerFunc {
	if on {
		return show
	}
	return logged(show)
}

func authWith(check func(*http.Request) bool) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
	}
}
`;

async function netRoutes(registrations: string): Promise<GoRouteUnits> {
  const at = await packProject({
    "handlers.go": NET_HANDLERS,
    "main.go": `package main

import (
	"net/http"

	"example.com/gzip"
	"example.com/mux"
	"example.com/prom"
)

func main() {
	r := mux.New()
${registrations}
}
`,
  });
  return goRouteUnits(at.files(), [NET], at.db);
}

describe("a call a route is registered with, told by the types its parameters have", () => {
  it("makes a handler of its own when it is handed a function or a value of any other type", async () => {
    const units = await netRoutes(`	r.Get("/user", showUser(load))
	r.Get("/guarded", guarded(allowed))
	r.Get("/stream", stream(NewHub()))
	r.Get("/either", either(http.HandlerFunc(show), NewHub()))`);

    expect(said(units)).toEqual([
      "/user showUser",
      "/guarded guarded",
      "/stream stream",
      "/either either",
    ]);
  });

  it("wraps the handler it is handed, at any position and by any type a handler has", async () => {
    const units =
      await netRoutes(`	r.Get("/role", requireRole("admin", http.HandlerFunc(show)))
	r.Get("/func", logged(show))
	r.Get("/own", render(page))
	r.Get("/embedded", serves(NewHub()))
	r.Get("/library", gzip.Handler(http.HandlerFunc(show)))`);

    expect(said(units)).toEqual([
      "/role show [requireRole]",
      "/func show [logged]",
      "/own page [render]",
      "/embedded Hub.ServeHTTP [auth logged]",
      "/library show [gzip.Handler]",
    ]);
    expect(middlewareSaid(units)).toEqual([
      "requireRole next=next",
      "logged next=next",
      "render next=p",
      "auth next=next",
    ]);
  });

  it("wraps the handler it is handed through an alias of a handler type, of a function type, or of an alias in another package", async () => {
    const at = await packProject({
      "handlers.go": NET_HANDLERS,
      "mid/mid.go": `package mid

import "net/http"

type Next = http.Handler

type Writer = http.ResponseWriter
`,
      "main.go": `package main

import (
	"net/http"

	"example.com/app/mid"
	"example.com/mux"
)

type Far = mid.Next

type Run = func(w mid.Writer, r *http.Request)

type Loop = Loop

func byAlias(next Far) http.Handler { return auth(next) }

func byFunc(next Run) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { next(w, r) }
}

func looped(next Loop) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {}
}

func main() {
	r := mux.New()
	r.Get("/alias", byAlias(http.HandlerFunc(show)))
	r.Get("/func", byFunc(show))
	r.Get("/looped", looped(show))
}
`,
    });

    expect(said(goRouteUnits(at.files(), [NET], at.db))).toEqual([
      "/alias show [auth]",
      "/func show [byFunc]",
      "/looped looped",
    ]);
  });

  it("is middleware around a handler suss can't read when what it is handed did not read", async () => {
    const units = await netRoutes(`	r.Get("/metrics", auth(prom.Handler()))
	r.Get("/two", auth(logged(prom.HandlerFunc())))
	h := auth(prom.Handler())
	r.Get("/named", h)
	again := auth(http.HandlerFunc(show))
	again = logged(again.ServeHTTP)
	r.Get("/again", again)
	kept := &Kept{h: auth(http.HandlerFunc(show))}
	r.Get("/field", kept.h)
	r.Get("/bare", prom.Handler())`);

    expect(said(units)).toEqual([
      "/metrics ? [auth]",
      "/two ? [auth logged]",
      "/named ? [auth]",
      "/again show [logged auth]",
      "/field show [auth]",
      "/bare ?",
    ]);
    expect(units.routes[0]?.structure.identity.name).toBe(
      "auth(prom.Handler())",
    );
  });

  it("is followed to what it returns: a converted literal, a wrapped handler, or a value whose type serves requests", async () => {
    const units = await netRoutes(`	r.Get("/hub", NewHub())
	hub := NewHub()
	r.Get("/kept", hub)
	opened, _ := openHub()
	r.Get("/opened", opened)
	r.Get("/which", whichever(true))`);

    expect(said(units)).toEqual([
      "/hub Hub.ServeHTTP",
      "/kept Hub.ServeHTTP",
      "/opened Hub.ServeHTTP",
      "/which show [logged]",
    ]);
  });

  it("is middleware of its own when a factory handed a check returns it", async () => {
    const units = await netRoutes(`	r.Use(authWith(allowed))
	r.Get("/a", http.HandlerFunc(show))`);

    expect(said(units)).toEqual(["/a show [authWith]"]);
    expect(middlewareSaid(units)).toEqual(["authWith next=next"]);
  });
});

const WEB_HANDLERS = `package main

import "example.com/web"

type Finder func(id string) error

func load(id string) error { return nil }

func signedIn(c *web.Context) bool { return true }

func a(c *web.Context) {}

func b(c *web.Context) {}

func logged(next web.HandlerFunc) web.HandlerFunc {
	return func(c *web.Context) { next(c) }
}

func showUser(find Finder) web.HandlerFunc {
	return func(c *web.Context) { find("x") }
}

func authWith(check func(*web.Context) bool) web.HandlerFunc {
	return func(c *web.Context) { check(c) }
}

func add(g *web.Group, path string, h web.HandlerFunc) {
	g.GET(path, logged(h))
}

func addTwice(g *web.Group, h web.HandlerFunc) {
	add(g, "/twice", logged(h))
}
`;

async function webRoutes(registrations: string): Promise<GoRouteUnits> {
  const at = await packProject({
    "handlers.go": WEB_HANDLERS,
    "main.go": `package main

import "example.com/web"

func main() {
	r := web.New()
${registrations}
}
`,
  });
  return goRouteUnits(at.files(), [WEB], at.db);
}

describe("handlers of a library's own type", () => {
  it("are told from a factory's other arguments by the type the pack declares", async () => {
    const units = await webRoutes(`	r.Use(authWith(signedIn))
	r.GET("/user", showUser(load))
	r.GET("/wrapped", logged(a))`);

    expect(said(units)).toEqual([
      "/user showUser [authWith]",
      "/wrapped a [authWith logged]",
    ]);
  });

  it("are the ones each caller hands a function that wraps them, to any depth", async () => {
    const units = await webRoutes(`	v1 := r.Group("/v1")
	v2 := r.Group("/v2")
	add(v1, "/x", a)
	add(v2, "/x", b)
	addTwice(v1, a)
	addTwice(v2, b)`);

    expect(said(units).sort()).toEqual([
      "/v1/twice a [logged logged]",
      "/v1/x a [logged]",
      "/v2/twice b [logged logged]",
      "/v2/x b [logged]",
    ]);
  });

  it("have a unit of their own when two are written on one line, and one unit when two routes share them", async () => {
    const units =
      await webRoutes(`	r.Use(func(c *web.Context) {}, func(c *web.Context) {}, a)
	r.GET("/b", b)
	r.GET("/c", b)`);

    expect(said(units)).toEqual([
      "/b b [main.func1 main.func2 a]",
      "/c b [main.func1 main.func2 a]",
    ]);
    expect(middlewareSaid(units)).toEqual([
      "main.func1 next=null",
      "main.func2 next=null",
      "a next=null",
    ]);
  });
});
