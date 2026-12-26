/**
 * Servers that each keep a router of their own, built by one piece of
 * code that runs for each of them. A route is served where its own
 * server is mounted. Where the source doesn't say which server a call is
 * on, the route has no path.
 */

import { describe } from "vitest";

import { reads } from "./__fixtures__/routeCases.js";

const SERVER = "type Server struct{ router chi.Router }";

const NEW = `${SERVER}

func New() *Server { return &Server{router: chi.NewRouter()} }`;

const INIT = `${SERVER}

func (s *Server) init() { s.router = chi.NewRouter() }`;

const ROUTES = `func (s *Server) routes() { s.router.Get("/items", list) }`;

const MORE = `func (s *Server) more() { s.router.Get("/more", show) }`;

/** A program that mounts the servers `a` and `b` at `/a` and `/b`. */
const mounting = (declared: readonly string[], body: string): string =>
  `${declared.join("\n\n")}

func main() {
	${body.split("; ").join("\n\t")}
	root := chi.NewRouter()
	root.Mount("/a", a.router)
	root.Mount("/b", b.router)
	http.ListenAndServe(":80", root)
}`;

describe("a constructor called for two servers", () => {
  reads([
    [
      "gives a route only to the server it is registered on",
      "chi",
      mounting([NEW, ROUTES], "a := New(); b := New(); a.routes()"),
      ["GET /a/items list []"],
    ],
    [
      "gives both the routes it registers itself",
      "chi",
      mounting(
        [
          SERVER,
          `func New() *Server {
	s := &Server{router: chi.NewRouter()}
	s.routes()
	return s
}`,
          ROUTES,
        ],
        "a := New(); b := New()",
      ),
      ["GET /a/items list []", "GET /b/items list []"],
    ],
    [
      "keeps apart two methods that each register on one of them",
      "chi",
      mounting(
        [NEW, ROUTES, MORE],
        "a := New(); b := New(); a.routes(); b.more()",
      ),
      ["GET /a/items list []", "GET /b/more show []"],
    ],
    [
      "puts middleware only on the server a method adds it to",
      "chi",
      mounting(
        [NEW, ROUTES, "func (s *Server) secure() { s.router.Use(auth) }"],
        "a := New(); b := New(); a.secure(); a.routes(); b.routes()",
      ),
      ["GET /a/items list [auth]", "GET /b/items list []"],
    ],
    [
      "keeps apart what a method registers for its caller, straight and through another method",
      "chi",
      mounting(
        [
          NEW,
          "func (s *Server) Add(at string, h http.HandlerFunc) { s.router.Get(at, h) }",
          'func (s *Server) AddV1(at string, h http.HandlerFunc) { s.Add("/v1"+at, h) }',
        ],
        'a := New(); b := New(); b.router.Use(auth); a.Add("/items", list); b.AddV1("/more", show)',
      ),
      ["GET /a/items list []", "GET /b/v1/more show [auth]"],
    ],
    [
      "tells servers apart when two functions call it",
      "chi",
      `${NEW}

${ROUTES}

${MORE}

func with() *Server { s := New(); s.routes(); return s }

func bare() *Server { s := New(); return s }

func main() {
	a := with()
	b := bare()
	c := with()
	b.more()
	c.more()
	root := chi.NewRouter()
	root.Mount("/a", a.router)
	root.Mount("/b", b.router)
	root.Mount("/c", c.router)
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /a/items list []",
        "GET /b/more show []",
        "GET /c/items list []",
        "GET /c/more show []",
      ],
    ],
    [
      "mounts each server where the function handed it says",
      "chi",
      `${NEW}

${ROUTES}

${MORE}

func place(root chi.Router, at string, s *Server) { root.Mount(at, s.router) }

func main() {
	a := New()
	b := New()
	a.routes()
	b.more()
	root := chi.NewRouter()
	place(root, "/a", a)
	place(root, "/b", b)
	http.ListenAndServe(":80", root)
}`,
      ["GET /a/items list []", "GET /b/more show []"],
    ],
    [
      "gives no path when a name is given the second one later",
      "chi",
      `${NEW}

${ROUTES}

func main() {
	root := chi.NewRouter()
	a := New()
	a.routes()
	root.Mount("/a", a.router)
	a = New()
	root.Mount("/b", a.router)
	http.ListenAndServe(":80", root)
}`,
      ["GET unread list []"],
    ],
    [
      "gives no path when the two names are swapped",
      "chi",
      mounting([NEW, ROUTES], "a, b := New(), New(); a, b = b, a; a.routes()"),
      ["GET unread list []"],
    ],
    [
      "gives no path when each is given the same router",
      "chi",
      mounting(
        [
          SERVER,
          "func New(r chi.Router) *Server { return &Server{router: r} }",
          ROUTES,
        ],
        "r := chi.NewRouter(); a := New(r); b := New(r); a.routes()",
      ),
      ["GET unread list []"],
    ],
  ]);
});

describe("a method that sets the router of two servers", () => {
  const TWO = "a := &Server{}; b := &Server{}; a.init(); b.init()";

  reads([
    [
      "gives each its own routes",
      "chi",
      mounting([INIT, ROUTES, MORE], `${TWO}; a.routes(); b.more()`),
      ["GET /a/items list []", "GET /b/more show []"],
    ],
    [
      "gives no path when it runs again on one of them",
      "chi",
      mounting([INIT, ROUTES], `${TWO}; a.routes(); a.init()`),
      ["GET unread list []"],
    ],
    [
      "gives no path when one is given the other's router",
      "chi",
      mounting([INIT, ROUTES], `${TWO}; a.routes(); b.router = a.router`),
      ["GET unread list []"],
    ],
  ]);
});

describe("two structs whose literals give a function a router", () => {
  reads([
    [
      "give no path when suss follows only one of the two values",
      "chi",
      `${SERVER}

type deps struct{ r chi.Router }

func pass(in deps) chi.Router { return in.r.With() }

func (s *Server) routes() {
	g := chi.NewRouter()
	s.router.Mount("/g", g)
	a := pass(deps{r: s.router})
	a.Get("/a", list)
	b := pass(deps{r: g})
	b.Get("/b", show)
}

func main() {
	r := chi.NewRouter()
	s := &Server{router: r}
	s.routes()
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list []", "GET unread show []"],
    ],
  ]);
});

describe("a group made at the path its function is passed", () => {
  const UNDER = `func under(e *web.Engine, v string) *web.RouterGroup { return e.Group("/" + v) }`;
  const main = (body: string): string => `${UNDER}

func main() {
	e := web.New()
	${body}
	e.Run(":80")
}`;

  reads([
    [
      "has the routes registered on what each call gives back",
      "gin",
      main(
        `a := under(e, "v1"); b := under(e, "v2"); a.GET("/a", list); b.GET("/b", show)`,
      ),
      ["GET /v1/a list []", "GET /v2/b show []"],
    ],
    [
      "has both routes under one path when each call passes that path",
      "gin",
      main(
        `a := under(e, "v1"); b := under(e, "v1"); a.GET("/a", list); b.GET("/b", show)`,
      ),
      ["GET /v1/a list []", "GET /v1/b show []"],
    ],
    [
      "gives no path to a route on a call's result that no variable keeps",
      "gin",
      main(`under(e, "v1").GET("/a", list); under(e, "v2").GET("/b", show)`),
      ["GET unread list []", "GET unread show []"],
    ],
    [
      "gives no path to the routes on two groups of a struct's field, under a group that another function made",
      "gin",
      `type deps struct{ h web.IRouter }

func build(r web.IRouter) *web.RouterGroup { return r.Group("/v") }

func pass(in deps) web.IRouter { own := in.h.Group("/g"); return own }

func main() {
	e := web.New()
	v := build(e)
	x := v.Group("/x")
	y := v.Group("/y")
	a := pass(deps{h: x})
	b := pass(deps{h: y})
	a.GET("/a", list)
	b.GET("/b", show)
	e.Run(":80")
}`,
      ["GET unread list []", "GET unread show []"],
    ],
    [
      "puts middleware on the group it is added to, when both are at one path",
      "gin",
      `func under(e *web.Engine) *web.RouterGroup { return e.Group("/v") }

func add(g *web.RouterGroup, at string, h web.HandlerFunc) { g.GET(at, h) }

func main() {
	e := web.New()
	a := under(e)
	b := under(e)
	a.Use(auth)
	add(a, "/a", list)
	add(b, "/b", show)
	e.Run(":80")
}`,
      ["GET /v/a list [auth]", "GET /v/b show []"],
    ],
  ]);
});
