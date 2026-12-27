/**
 * Routes whose path, router, handler or middleware is written in one
 * place and may have changed by the time it is used. A route keeps what
 * suss read only when nothing later can have changed it, and otherwise
 * says that it doesn't know.
 */

import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { reads } from "./__fixtures__/routeCases.js";
import {
  ROUTE_PACKS,
  routesSaid,
  unitsOver,
} from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";

afterAll(removePackProjects);

const chiMain = (...lines: string[]): string => `func main() {
	r := chi.NewRouter()
${lines.map((line) => `\t${line}\n`).join("")}	http.ListenAndServe(":80", r)
}`;

/** A route added at a config's base, which `chiMain` gives each config to. */
const CONFIG = `type config struct{ Base string }

func add(r chi.Router, cfg *config, p string) { r.Get(cfg.Base+p, list) }
`;

/** A struct that serves its field, and two functions that each make a router. */
const API = `type API struct{ h http.Handler }

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) { a.h.ServeHTTP(w, r) }

func users() http.Handler {
	r := chi.NewRouter()
	r.Get("/users", list)
	return r
}

func orders() http.Handler {
	r := chi.NewRouter()
	r.Get("/orders", show)
	return r
}
`;

/** A server whose method puts a router from a map in its field, which suss can't read. */
const SWAPPED = `type server struct{ router chi.Router }

var registry = map[string]chi.Router{}

func (s *server) swap() { s.router = registry["main"] }
`;

describe("a config field a path starts with", () => {
  reads([
    [
      "gives no path when two constructors set it to different values",
      "chi",
      `${CONFIG}
func load() *config { return &config{Base: os.Getenv("BASE")} }

func admin() *config { return &config{Base: "/admin"} }

${chiMain('add(r, load(), "/a")', 'add(r, admin(), "/b")')}`,
      ["? unread list []", "? unread list []"],
    ],
    [
      "gives no path when it is set again between two calls",
      "chi",
      `${CONFIG}
${chiMain('cfg := &config{Base: os.Getenv("BASE")}', 'add(r, cfg, "/x")', 'cfg.Base = "/b"', 'add(r, cfg, "/y")')}`,
      ["? unread list []", "? unread list []"],
    ],
    [
      "is one base when a branch only sets what it is with nothing configured",
      "chi",
      `${CONFIG}
${chiMain("cfg := &config{}", 'cfg.Base = os.Getenv("BASE")', 'if cfg.Base == "" {', '\tcfg.Base = "/api"', "}", 'add(r, cfg, "/x")')}`,
      ["GET {BASE}/x list []"],
    ],
    [
      "gives no path when a string parameter is handed one that was set again",
      "chi",
      `type config struct{ Base string }

func load(c *config) { c.Base = "/b" }

func mount(r chi.Router, base string) { r.Get(base+"/x", list) }

${chiMain('cfg := &config{Base: "/a"}', "load(cfg)", "mount(r, cfg.Base)")}`,
      ["? unread list []"],
    ],
    [
      "gives no path in either of two functions that hand the changed one to each other",
      "chi",
      `type config struct{ Base string }

func load(c *config) { c.Base = "/b" }

func evens(r chi.Router, base string, n int) {
	r.Get(base+"/even", list)
	if n > 0 {
		odds(r, base, n-1)
	}
}

func odds(r chi.Router, base string, n int) {
	r.Get(base+"/odd", show)
	if n > 0 {
		evens(r, base, n-1)
	}
}

${chiMain('cfg := &config{Base: "/a"}', "load(cfg)", "evens(r, cfg.Base, 1)")}`,
      [
        "? unread list []",
        "? unread list []",
        "? unread show []",
        "? unread show []",
      ],
    ],
    [
      "keeps the path of a caller that passes one nothing sets again",
      "chi",
      `type config struct{ Base string }

func load(c *config) { c.Base = "/b" }

func mount(r chi.Router, base string) { r.Get(base+"/x", list) }

${chiMain('cfg := &config{Base: "/a"}', "load(cfg)", "mount(r, cfg.Base)", 'mount(r, "/c")')}`,
      ["? unread list []", "GET /c/x list []"],
    ],
    [
      "gives no path when a caller builds a struct from one that was set again",
      "chi",
      `type config struct{ Base string }

type options struct{ Path string }

func load(c *config) { c.Base = "/b" }

func mount(r chi.Router, o options) { r.Get(o.Path+"/x", list) }

${chiMain('cfg := &config{Base: "/a"}', "load(cfg)", "mount(r, options{Path: cfg.Base})")}`,
      ["? unread list []"],
    ],
    [
      "gives no path when it is read through a dereference and set again",
      "chi",
      `${CONFIG}
func load(c *config) { c.Base = "/b" }

${chiMain('cfg := &config{Base: "/a"}', "load(cfg)", 'r.Get((*cfg).Base+"/x", list)')}`,
      ["? unread list []"],
    ],
    [
      "gives no path when it is read off an element of a list and set again",
      "chi",
      `${CONFIG}
${chiMain('first := &config{Base: "/a"}', "all := []*config{first}", 'first.Base = "/b"', 'r.Get(all[0].Base+"/x", list)')}`,
      ["? unread list []"],
    ],
    [
      "gives no path when it is read off what a function returns and set again",
      "chi",
      `type config struct{ Base string }

var current = &config{Base: "/a"}

func conf() *config { return current }

func init() { current.Base = "/b" }

${chiMain('r.Get(conf().Base+"/x", list)')}`,
      ["? unread list []"],
    ],
    [
      "is the same base when it is trimmed to one slash in front",
      "chi",
      `${CONFIG}
${chiMain('cfg := &config{Base: os.Getenv("BASE_PATH")}', 'cfg.Base = "/" + strings.Trim(cfg.Base, "/")', 'add(r, cfg, "/x")')}`,
      ["GET {BASE_PATH}/x list []"],
    ],
    [
      "is the same written base when it is trimmed to one slash in front",
      "chi",
      `type config struct{ Base string }

func add(r chi.Router, cfg *config) { r.Get(cfg.Base+"/x", list) }

${chiMain('cfg := &config{Base: "/api/"}', 'cfg.Base = "/" + strings.Trim(cfg.Base, "/")', "add(r, cfg)")}`,
      ["GET /api/x list []"],
    ],
    [
      "gives no path when a literal without field names sets it, beside a comment",
      "chi",
      `${CONFIG}
func load() *config {
	return &config{
		// where the app is served
		"/a",
	}
}

func fix(cfg *config) { cfg.Base = "/b" }

${chiMain("cfg := load()", "fix(cfg)", 'add(r, cfg, "/x")')}`,
      ["? unread list []"],
    ],
    [
      "isn't changed by a field of the same name on a library's struct",
      "chi",
      `${CONFIG}
type page struct{ Path string }

func trim(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = "/"
		next.ServeHTTP(w, r)
	})
}

${chiMain("r.Use(trim)", 'home := &page{Path: "/home"}', "r.Get(home.Path, list)")}`,
      ["GET /home list [trim]"],
    ],
    [
      "isn't changed by a copy a library makes of its struct either",
      "chi",
      `type page struct{ Path string }

func trim(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.Clone(r.Context()).URL.Path = "/"
		copied := r.Clone(r.Context())
		copied.URL.Path = "/"
		next.ServeHTTP(w, copied)
	})
}

${chiMain("r.Use(trim)", 'home := &page{Path: "/home"}', "r.Get(home.Path, list)")}`,
      ["GET /home list [trim]"],
    ],
    [
      "gives no path when it is on an embedded struct and set again",
      "chi",
      `type common struct{ Base string }

type config struct{ common }

func add(r chi.Router, cfg *config, p string) { r.Get(cfg.Base+p, list) }

${chiMain('cfg := &config{common{Base: "/a"}}', 'cfg.Base = "/b"', 'add(r, cfg, "/x")')}`,
      ["? unread list []"],
    ],
  ]);
});

describe("a struct field a router is kept in", () => {
  reads([
    [
      "gives no path under the mount when it is set again",
      "chi",
      `${API}
${chiMain("api := &API{h: users()}", "api.h = orders()", 'r.Mount("/b", api)')}`,
      ["GET unread list [r.Mount(...)?]", "GET unread show [r.Mount(...)?]"],
    ],
    [
      "gives no path once a method puts its routes in another group",
      "gin",
      `type server struct{ g *web.RouterGroup }

func (s *server) v1() { s.g = s.g.Group("/v1") }

func main() {
	e := web.New()
	s := &server{g: e.Group("/api")}
	s.v1()
	s.g.GET("/x", list)
	e.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "gives no path when each of two constructors sets it",
      "chi",
      `${API}
func newUsers() *API { return &API{h: users()} }

func newOrders() *API {
	a := &API{}
	a.h = orders()
	return a
}

${chiMain('r.Mount("/a", newUsers())', 'r.Mount("/b", newOrders())')}`,
      ["GET unread list []", "GET unread show []"],
    ],
    [
      "gives no path on a variable set to the field, once a method takes another router from a map",
      "chi",
      `${SWAPPED}
func main() {
	s := &server{router: chi.NewRouter()}
	s.swap()
	r := s.router
	r.Get("/items", list)
	http.ListenAndServe(":80", s.router)
}`,
      ["GET unread list []"],
    ],
    [
      "gives no path in a function that variable is passed to either",
      "chi",
      `${SWAPPED}
func add(r chi.Router) { r.Get("/items", list) }

func main() {
	s := &server{router: chi.NewRouter()}
	s.swap()
	r := s.router
	add(r)
	http.ListenAndServe(":80", s.router)
}`,
      ["GET unread list []"],
    ],
    [
      "gives no path on a variable that was another router before it was set to the field",
      "chi",
      `${SWAPPED}
func main() {
	s := &server{router: chi.NewRouter()}
	s.swap()
	r := chi.NewRouter()
	r = s.router
	r.Get("/items", list)
	http.ListenAndServe(":80", s.router)
}`,
      ["GET unread list []"],
    ],
    [
      "gives no path in a function that second variable is passed to either",
      "chi",
      `${SWAPPED}
func add(r chi.Router) { r.Get("/items", list) }

func main() {
	s := &server{router: chi.NewRouter()}
	s.swap()
	r := chi.NewRouter()
	r = s.router
	add(r)
	http.ListenAndServe(":80", s.router)
}`,
      ["GET unread list []"],
    ],
  ]);
});

describe("a package's variable a router is kept in", () => {
  reads([
    [
      "gives no path once it is set to a group of itself",
      "gin",
      `var api *web.RouterGroup

func main() {
	e := web.New()
	api = e.Group("/api")
	api = api.Group("/v1")
	api.GET("/x", list)
	e.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "gives its routes a path when it is set once",
      "gin",
      `var api *web.RouterGroup

func main() {
	e := web.New()
	api = e.Group("/api")
	api.GET("/x", list)
	e.Run(":80")
}`,
      ["GET /api/x list []"],
    ],
  ]);
});

describe("a struct field a handler or middleware is kept in", () => {
  reads([
    [
      "leaves the handler unread once a method sets another",
      "chi",
      `type api struct{ h http.HandlerFunc }

func (a *api) use(h http.HandlerFunc) { a.h = h }

${chiMain("a := &api{h: list}", "a.use(show)", 'r.Get("/x", a.h)')}`,
      ["GET /x ? []"],
    ],
    [
      "lists middleware suss can't name once an option function sets another",
      "chi",
      `type config struct{ m func(http.Handler) http.Handler }

type option func(*config)

func withAuth(m func(http.Handler) http.Handler) option {
	return func(c *config) { c.m = m }
}

func build(opts ...option) http.Handler {
	c := &config{m: auth}
	for _, o := range opts {
		o(c)
	}
	r := chi.NewRouter()
	r.Use(c.m)
	r.Get("/x", list)
	return r
}

func main() { http.ListenAndServe(":80", build(withAuth(logged))) }`,
      ["GET /x list [c.m?]"],
    ],
    [
      "keeps the handler of one nothing sets again",
      "chi",
      `type api struct{ h http.HandlerFunc }

${chiMain("a := &api{h: list}", 'r.Get("/x", a.h)')}`,
      ["GET /x list []"],
    ],
  ]);
});

describe("a base read from the environment", () => {
  const at = (...lines: string[]): string => chiMain(...lines);
  const written = ["GET {BASE_PATH}/x list []"];

  reads([
    [
      "is labelled with its variable where it is read",
      "chi",
      at('r.Get(os.Getenv("BASE_PATH")+"/x", list)'),
      written,
    ],
    [
      "is labelled with its variable through a name",
      "chi",
      at('base := os.Getenv("BASE_PATH")', 'r.Get(base+"/x", list)'),
      written,
    ],
    [
      "is labelled with its variable through a helper that has a default",
      "chi",
      `func env(name, other string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return other
}

${at('r.Get(env("BASE_PATH", "")+"/x", list)')}`,
      written,
    ],
    [
      "is labelled with its variable when a path is formatted from it",
      "chi",
      at('r.Get(fmt.Sprintf("%s/x", os.Getenv("BASE_PATH")), list)'),
      written,
    ],
    [
      "is labelled with its variable when a group has it",
      "gin",
      `func main() {
	r := web.New()
	r.Group(os.Getenv("BASE_PATH")).GET("/x", list)
	r.Run(":80")
}`,
      written,
    ],
    [
      "gets neither name when a branch reads another variable",
      "chi",
      `func base() string {
	if os.Getenv("A") != "" {
		return os.Getenv("ONE")
	}
	return os.Getenv("TWO")
}

${at('r.Get(base()+"/x", list)')}`,
      ["GET {value}/x list []"],
    ],
  ]);
});

describe("another package's variable", () => {
  const served = async (
    settings: string,
    base = "settings.Current.Base",
  ): Promise<string[]> => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/app/settings"
	"example.com/chi"
)

func list(w http.ResponseWriter, r *http.Request) {}

${chiMain(`r.Get(${base}+"/x", list)`)}`,
      "settings/settings.go": `package settings

import "os"

var Base = os.Getenv("BASE_PATH")

type Config struct{ Base string }

var Current = &Config{Base: "/a"}
${settings}`,
    });
    return routesSaid(goRouteUnits(at.files(), ROUTE_PACKS.chi, at.db));
  };

  it("gives no path once its own package sets a field of it", async () => {
    expect(await served('\nfunc init() { Current.Base = "/b" }\n')).toEqual([
      "? unread list []",
    ]);
  });

  it("gives the path when nothing sets the field again", async () => {
    expect(await served("")).toEqual(["GET /a/x list []"]);
  });

  it("is labelled with the environment variable it is read from", async () => {
    expect(await served("", "settings.Base")).toEqual([
      "GET {BASE_PATH}/x list []",
    ]);
  });
});

describe("a parameter set again before it is used", () => {
  reads([
    [
      "leaves a router's routes with no path when a branch puts them in another group",
      "gin",
      `func add(g *web.RouterGroup) {
	if os.Getenv("A") != "" {
		g = g.Group("/v2")
	}
	g.GET("/a", list)
}

func main() {
	r := web.New()
	add(r.Group("/api"))
	r.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "leaves the handler unread when a branch replaces it",
      "chi",
      `func add(r chi.Router, h http.HandlerFunc) {
	if os.Getenv("A") != "" {
		h = show
	}
	r.Get("/a", h)
}

${chiMain("add(r, list)")}`,
      ["GET /a ? []"],
    ],
    [
      "serves both routers when a branch replaces the one mounted",
      "chi",
      `${API}
func mount(r chi.Router, h http.Handler) {
	if os.Getenv("A") != "" {
		h = orders()
	}
	r.Mount("/song", h)
}

${chiMain("mount(r, users())")}`,
      ["GET /song/orders show []", "GET /song/users list []"],
    ],
    [
      "lists middleware that may not run when a branch wraps the router",
      "chi",
      `func mount(r chi.Router, h http.Handler) {
	if os.Getenv("A") != "" {
		h = auth(h)
	}
	r.Mount("/song", h)
}

${chiMain("users := chi.NewRouter()", 'users.Get("/users", list)', "mount(r, users)")}`,
      ["GET /song/users list [maybe auth]"],
    ],
    [
      "lists middleware suss can't name when a branch replaces it",
      "chi",
      `func add(r chi.Router, mw func(http.Handler) http.Handler) {
	if os.Getenv("A") != "" {
		mw = logged
	}
	r.Use(mw)
	r.Get("/a", list)
}

${chiMain("add(r, auth)")}`,
      ["GET /a list [mw?]"],
    ],
    [
      "gives the path each branch comes to when one of them returns",
      "chi",
      `func add(r chi.Router, p string) {
	if os.Getenv("A") != "" {
		p = "/v2" + p
		r.Get(p, list)
		return
	}
	r.Get(p, show)
}

${chiMain('add(r, "/a")')}`,
      ["GET /a show []", "GET /v2/a list []"],
    ],
  ]);
});

describe("a name set again after the closure that reads it", () => {
  reads([
    [
      "gives a path no text",
      "chi",
      chiMain(
        'p := "/a"',
        "add := func() { r.Get(p, list) }",
        'p = "/b"',
        "add()",
      ),
      ["? unread list []"],
    ],
    [
      "gives a group's routes no path",
      "gin",
      `func main() {
	r := web.New()
	g := r.Group("/a")
	add := func() { g.GET("/x", list) }
	g = g.Group("/b")
	add()
	r.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "gives both routers no path when either may be the one mounted",
      "chi",
      `${API}
func mount(r chi.Router, h http.Handler) {
	add := func() { r.Mount("/song", h) }
	h = orders()
	add()
}

${chiMain("mount(r, users())")}`,
      ["GET unread list [r.Mount(...)?]", "GET unread show [r.Mount(...)?]"],
    ],
    [
      "gives a router no path when a handler's body may serve another",
      "chi",
      `${API}
func main() {
	h := users()
	serve := func(w http.ResponseWriter, r *http.Request) { h.ServeHTTP(w, r) }
	h = orders()
	r := chi.NewRouter()
	r.Mount("/song", http.HandlerFunc(serve))
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]", "GET unread show [r.Mount(...)?]"],
    ],
    [
      "lists middleware suss can't name",
      "gin",
      `func add(r *web.Engine, mw web.HandlerFunc) {
	run := func() { r.GET("/a", mw, list) }
	mw = logged
	run()
}

func main() {
	r := web.New()
	add(r, auth)
	r.Run(":80")
}`,
      ["GET /a list [mw?]"],
    ],
  ]);
});

describe("a list of paths a loop registers", () => {
  reads([
    [
      "has the paths appended to it, in a branch or not",
      "chi",
      chiMain(
        'paths := []string{"/song"}',
        'paths = append(paths, "/album")',
        'if os.Getenv("A") != "" {',
        '\tpaths = append(paths, "/page")',
        "}",
        "for _, p := range paths {",
        "\tr.Get(p, list)",
        "}",
      ),
      ["GET /album list []", "GET /page list []", "GET /song list []"],
    ],
    [
      "gives no path once an element of it is set",
      "chi",
      chiMain(
        'paths := []string{"/song", "/album"}',
        'paths[0] = "/page"',
        "for _, p := range paths {",
        "\tr.Get(p, list)",
        "}",
      ),
      ["? unread list []"],
    ],
    [
      "has the paths appended to one that starts empty",
      "chi",
      chiMain(
        "var paths []string",
        'paths = append(paths, "/song")',
        "for _, p := range paths {",
        "\tr.Get(p, list)",
        "}",
      ),
      ["GET /song list []"],
    ],
    [
      "gives no path when a loop adds to it",
      "chi",
      chiMain(
        "paths := []string{}",
        'for _, one := range []string{"a", "b"} {',
        '\tpaths = append(paths, "/"+one)',
        "}",
        "for _, p := range paths {",
        "\tr.Get(p, list)",
        "}",
      ),
      ["? unread list []"],
    ],
    [
      "gives no path when two callers pass different lists that change",
      "chi",
      `func add(r chi.Router, paths []string) {
	paths = append(paths, "/page")
	for _, p := range paths {
		r.Get(p, list)
	}
}

${chiMain('add(r, []string{"/song"})', 'add(r, []string{"/album"})')}`,
      ["? unread list []", "? unread list []"],
    ],
    [
      "gives no path once an element is set in a function it is passed to",
      "chi",
      `func fix(paths []string) { paths[0] = "/page" }

${chiMain('paths := []string{"/song"}', "fix(paths)", "for _, p := range paths {", "\tr.Get(p, list)", "}")}`,
      ["? unread list []"],
    ],
    [
      "gives no path when it is a package's and init sets an element",
      "chi",
      `var paths = []string{"/song"}

func init() { paths[0] = "/page" }

${chiMain("for _, p := range paths {", "\tr.Get(p, list)", "}")}`,
      ["? unread list []"],
    ],
    [
      "keeps its paths when it is passed to one function twice",
      "gin",
      `func add(g *web.RouterGroup, paths []string) {
	for _, p := range paths {
		g.GET(p, list)
	}
}

func main() {
	r := web.New()
	paths := []string{"/song"}
	add(r.Group("/a"), paths)
	add(r.Group("/b"), paths)
	r.Run(":80")
}`,
      ["GET /a/song list []", "GET /b/song list []"],
    ],
    [
      "gives no path once an element is set under another name",
      "chi",
      chiMain(
        'paths := []string{"/song"}',
        "same := paths",
        'same[0] = "/page"',
        "for _, p := range paths {",
        "\tr.Get(p, list)",
        "}",
      ),
      ["? unread list []"],
    ],
    [
      "keeps its paths when it is passed to a function that only reads it",
      "chi",
      `func add(r chi.Router, paths []string) {
	for _, p := range paths {
		r.Get(p, list)
	}
}

${chiMain('paths := []string{"/song"}', "add(r, paths)")}`,
      ["GET /song list []"],
    ],
    [
      "is read from a parameter that was set again first",
      "chi",
      `func add(r chi.Router, p string) {
	p = "/v1" + p
	for _, one := range []string{p, p + "/x"} {
		r.Get(one, list)
	}
}

${chiMain('add(r, "/song")')}`,
      ["GET /v1/song list []", "GET /v1/song/x list []"],
    ],
  ]);
});

describe("the reason a route has no path", () => {
  const reasons = async (
    library: "gin" | "chi",
    body: string,
  ): Promise<(string | undefined)[]> =>
    (await unitsOver(library, body)).routes.map(
      ({ structure }) => structure.unreadBinding,
    );

  it.each([
    [
      "a package's variable",
      `var app = build()

func build() *web.Engine { return pick(web.New(), web.New()) }

func main() {
	app.GET("/a", list)
	app.Run(":80")
}

func pick(all ...*web.Engine) *web.Engine { return all[len(os.Args)] }`,
      "the package variable `app`",
    ],
    [
      "a loop's variable",
      `func main() {
	all := map[string]*web.Engine{}
	all[os.Args[0]] = web.New()
	for _, one := range all {
		one.GET("/a", list)
	}
}`,
      "`one`, set by a loop over a list",
    ],
    [
      "an element of a list",
      `func main() {
	all := map[string]*web.Engine{}
	all[os.Args[0]] = web.New()
	all[os.Args[1]].GET("/a", list)
}`,
      "the element `all[os.Args[1]]`",
    ],
  ])("says when suss lost the router at %s", async (_at, body, what) => {
    const [reason] = await reasons("gin", body);
    expect(reason).toContain(`(${what} at main.go:`);
  });

  it("says which name was set again, and where", async () => {
    const [reason] = await reasons(
      "gin",
      `func main() {
	r := web.New()
	add(r.Group("/api"))
	r.Run(":80")
}

func add(g *web.RouterGroup) {
	if os.Getenv("A") != "" {
		g = g.Group("/v2")
	}
	g.GET("/a", list)
}`,
    );
    expect(reason).toMatch(
      /could not follow \(`g`, which is set more than once at main\.go:\d+\)/,
    );
  });

  it("says which mount suss lost the router at, and how many places it may be served", async () => {
    const [reason] = await reasons(
      "chi",
      `${API}
func newUsers() *API { return &API{h: users()} }

${chiMain('r.Mount("/a", newUsers())', 'r.Mount("/b", &API{h: orders()})')}`,
    );
    expect(reason).toMatch(
      /could not follow \(`r\.Mount` at main\.go:\d+, one of \d+ places\)/,
    );
  });

  it("says which registration has the path", async () => {
    const [reason] = await reasons(
      "chi",
      chiMain(
        'p := "/a"',
        "add := func() { r.Get(p, list) }",
        'p = "/b"',
        "add()",
      ),
    );
    expect(reason).toMatch(/to one string \(`r\.Get` at main\.go:\d+\)/);
  });
});
