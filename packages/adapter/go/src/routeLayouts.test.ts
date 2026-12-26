/**
 * Whole programs, each the smallest one that shows how some way of
 * laying out a Go service is read.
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

describe("a router suss can't trace", () => {
  reads([
    [
      "lists the routes a method makes on a field, with no path and with the middleware in doubt",
      "gin",
      `type Server struct{ router *web.Engine }

func (s *Server) routes() {
	s.router.Use(auth)
	s.router.GET("/a", list)
	g := s.router.Group("/api")
	g.GET("/b", show)
}

func main() {
	s := &Server{router: web.New()}
	s.routes()
	http.ListenAndServe(":80", s.router)
}`,
      ["GET /a list [auth]", "GET /api/b show [auth]"],
    ],
    [
      "reads the middleware a method adds to a router through a field",
      "gin",
      `type Server struct{ router *web.Engine }

func (s *Server) middleware() { s.router.Use(auth) }

func main() {
	r := web.New()
	s := &Server{router: r}
	s.middleware()
	r.GET("/a", list)
	r.Group("/api").GET("/b", show)
	r.Run(":80")
}`,
      ["GET /a list [auth]", "GET /api/b show [auth]"],
    ],
    [
      "leaves alone a router that isn't the one put in the field",
      "chi",
      `type Server struct{ router chi.Router }

func (s *Server) middleware() { s.router.Use(auth) }

func main() {
	r := chi.NewRouter()
	s := &Server{router: r}
	s.middleware()
	r.Get("/a", list)
	http.ListenAndServe(":80", r)
	other := chi.NewRouter()
	other.Get("/b", show)
	http.ListenAndServe(":81", other)
}`,
      ["GET /a list [auth]", "GET /b show []"],
    ],
    [
      "doubts the middleware of a router a struct embeds",
      "gin",
      `type App struct{ *web.Engine }

func main() {
	r := web.New()
	app := &App{Engine: r}
	app.Use(auth)
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [app.Use(...)?]"],
    ],
    [
      "lists the routes a struct's method makes on the router it embeds",
      "chi",
      `type App struct{ chi.Router }

func (a *App) routes() { a.Get("/a", list) }

func main() {
	app := &App{Router: chi.NewRouter()}
	app.routes()
	http.ListenAndServe(":80", app)
}`,
      ["GET unread list []"],
    ],
    [
      "lists the routes a method makes on a ServeMux in a field",
      "mux",
      `type Server struct{ mux *http.ServeMux }

func (s *Server) routes() { s.mux.HandleFunc("GET /a", list) }

func main() {
	s := &Server{mux: http.NewServeMux()}
	s.routes()
	http.ListenAndServe(":80", s.mux)
}`,
      ["GET /a list []"],
    ],
    [
      "puts a router a method mounts through a field at its path",
      "chi",
      `type Server struct{ router chi.Router }

func (s *Server) mount(sub chi.Router) { s.router.Mount("/v1", sub) }

func main() {
	api := chi.NewRouter()
	api.Get("/a", list)
	s := &Server{router: chi.NewRouter()}
	s.mount(api)
	http.ListenAndServe(":80", s.router)
}`,
      ["GET /v1/a list []"],
    ],
    [
      "gives no path when two struct literals each set the field",
      "chi",
      `type Server struct{ router chi.Router }

func (s *Server) routes() { s.router.Use(auth); s.router.Get("/a", list) }

func main() {
	a := &Server{router: chi.NewRouter()}
	b := &Server{router: chi.NewRouter()}
	a.routes()
	b.router.Get("/b", show)
	root := chi.NewRouter()
	root.Mount("/x", a.router)
	root.Mount("/y", b.router)
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /y/b show [s.router.Use(...)?]",
        "GET unread list [s.router.Use(...)?]",
      ],
    ],
    [
      "lists the routes of a function only a loop over functions calls",
      "gin",
      `func users(r *web.Engine) { r.GET("/users", list) }

func main() {
	r := web.New()
	modules := map[string]func(*web.Engine){"users": users}
	for _, add := range modules {
		add(r)
	}
	r.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "reads the routes a closure makes on the router its function is passed",
      "gin",
      `func reg(r *web.RouterGroup) {
	secure := func() { r.Use(auth) }
	secure()
	r.GET("/a", list)
}

func main() {
	r := web.New()
	reg(r.Group("/v1"))
	reg(r.Group("/v2"))
	r.Run(":80")
}`,
      ["GET /v1/a list [auth]", "GET /v2/a list [auth]"],
    ],
    [
      "reads each route of a chain of calls",
      "gin",
      `func main() {
	r := web.New()
	r.GET("/a", list).GET("/b", show)
	r.Run(":80")
}`,
      ["GET /a list []", "GET /b show []"],
    ],
    [
      "gives a route the paths of both groups its name may be, with the middleware of one in doubt",
      "gin",
      `func main() {
	r := web.New()
	g := r.Group("/open")
	if len(os.Args) > 1 {
		g = r.Group("/private", auth)
	}
	g.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /open/a list []", "GET /private/a list [auth]"],
    ],
  ]);
});

describe("chi's Mount of something other than one router", () => {
  reads([
    [
      "reads the routes of a wrapped router, behind the mount's middleware and then the wrapper",
      "chi",
      `func main() {
	r := chi.NewRouter()
	r.Use(logged)
	admin := chi.NewRouter()
	admin.Get("/users", list)
	r.Mount("/admin", auth(admin))
	http.ListenAndServe(":80", r)
}`,
      ["GET /admin/users list [logged auth]"],
    ],
    [
      "reads a wrapped router that a function returns, under a mounted router",
      "chi",
      `func adminRouter() http.Handler {
	r := chi.NewRouter()
	r.Get("/users", list)
	return auth(r)
}

func main() {
	r := chi.NewRouter()
	in := chi.NewRouter()
	in.Mount("/in", adminRouter())
	r.Mount("/admin", in)
	http.ListenAndServe(":80", r)
}`,
      ["GET /admin/in/users list [auth]"],
    ],
    [
      "reads a router mounted twice, wrapped at one of them",
      "chi",
      `func main() {
	r := chi.NewRouter()
	api := chi.NewRouter()
	api.Get("/users", list)
	r.Mount("/open", api)
	r.Mount("/private", auth(api))
	http.ListenAndServe(":80", r)
}`,
      ["GET /open/users list []", "GET /private/users list [auth]"],
    ],
    [
      "reads what is around the server when its router has only the mount",
      "chi",
      `func main() {
	r := chi.NewRouter()
	admin := chi.NewRouter()
	admin.Get("/users", list)
	r.Mount("/admin", auth(admin))
	http.ListenAndServe(":80", logged(r))
}`,
      ["GET /admin/users list [logged auth]"],
    ],
    [
      "reads both mounts of a router that has only a mount of its own",
      "chi",
      `func main() {
	r := chi.NewRouter()
	api := chi.NewRouter()
	admin := chi.NewRouter()
	admin.Get("/users", list)
	api.Mount("/admin", auth(admin))
	r.Mount("/v1", api)
	r.Mount("/v2", logged(api))
	http.ListenAndServe(":80", r)
}`,
      [
        "GET /v1/admin/users list [auth]",
        "GET /v2/admin/users list [logged auth]",
      ],
    ],
    [
      "mounts both routers a name may be",
      "chi",
      `func main() {
	r := chi.NewRouter()
	one := chi.NewRouter()
	one.Get("/a", list)
	two := chi.NewRouter()
	two.Get("/b", show)
	var h http.Handler = one
	if len(os.Args) > 1 {
		h = two
	}
	r.Mount("/x", h)
	http.ListenAndServe(":80", r)
}`,
      ["GET /x/a list []", "GET /x/b show []"],
    ],
    [
      "gives no path to a router that may be the one mounted",
      "chi",
      `type Server struct{ handlers map[string]http.Handler }

func main() {
	r := chi.NewRouter()
	api := chi.NewRouter()
	api.Get("/a", list)
	other := chi.NewRouter()
	other.Get("/b", show)
	s := &Server{handlers: map[string]http.Handler{"api": api}}
	r.Mount("/x", s.handlers["api"])
	http.ListenAndServe(":80", r)
	http.ListenAndServe(":81", other)
}`,
      ["GET /b show []", "GET unread list [r.Mount(...)?]"],
    ],
    [
      "serves a ServeMux at the paths it matches itself",
      "chi",
      `func main() {
	m := http.NewServeMux()
	m.HandleFunc("GET /a", list)
	r := chi.NewRouter()
	r.Use(auth)
	r.Mount("/x", http.StripPrefix("/x", m))
	http.ListenAndServe(":80", r)
}`,
      ["GET /x/a list [auth]"],
    ],
  ]);
});

describe("a router handed down through helpers", () => {
  reads([
    [
      "reads both routers a helper is handed, when one goes on to another helper first",
      "gin",
      `func versioned(r *web.RouterGroup) *web.RouterGroup {
	g := r.Group("/v1")
	return g
}

func both(open, private *web.RouterGroup) {
	open.GET("/a", list)
	g := versioned(private)
	g.GET("/b", show)
}

func main() {
	r := web.New()
	both(r.Group("/open"), r.Group("/private"))
	r.Run(":80")
}`,
      ["GET /open/a list []", "GET /private/v1/b show []"],
    ],
    [
      "has middleware that may not run around a route the helper makes on the same router through a field",
      "gin",
      `type server struct{ r *web.Engine }

func routes(r *web.Engine) {
	s := &server{r: r}
	s.r.GET("/a", list)
	secure := func() { r.Use(auth) }
	secure()
}

func main() {
	r := web.New()
	routes(r)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "lists a helper's route once more when something suss can't see calls it too",
      "gin",
      `func add(r *web.Engine) { r.GET("/a", list) }

func routes(r *web.Engine) { add(r) }

func admin() {
	r := web.New()
	routes(r)
	r.Run(":81")
}

func main() {
	r := web.New()
	for _, one := range []func(*web.Engine){routes} {
		one(r)
	}
	go admin()
	r.Run(":80")
}`,
      ["GET /a list []", "GET unread list []"],
    ],
    [
      "runs what an inner helper registers before the outer one's routes",
      "gin",
      `func secure(r *web.Engine) { r.Use(auth) }

func routes(r *web.Engine) {
	secure(r)
	r.GET("/a", list)
}

func main() {
	r := web.New()
	r.GET("/open", show)
	routes(r)
	r.Run(":80")
}`,
      ["GET /a list [auth]", "GET /open show []"],
    ],
    [
      "runs a closure where the helper calls it",
      "gin",
      `func routes(r *web.Engine) {
	secure := func() { r.Use(auth) }
	r.GET("/open", show)
	secure()
	r.GET("/a", list)
}

func main() {
	r := web.New()
	routes(r)
	r.Run(":80")
}`,
      ["GET /a list [auth]", "GET /open show []"],
    ],
  ]);
});

describe("a path with a part that takes several values", () => {
  reads([
    [
      "is one route for each version a helper is called with",
      "chi",
      `func version(r chi.Router, v string) {
	r.Route("/"+v, func(r chi.Router) {
		r.Get("/users", list)
	})
}

func main() {
	r := chi.NewRouter()
	version(r, "v1")
	version(r, "v2")
	http.ListenAndServe(":80", r)
}`,
      ["GET /v1/users list []", "GET /v2/users list []"],
    ],
    [
      "is one route for each item of a list a loop runs over",
      "gin",
      `func main() {
	r := web.New()
	for _, v := range []string{"v1", "v2"} {
		prefix := "/" + v
		g := r.Group(prefix)
		g.GET("/users", list)
	}
	r.Run(":80")
}`,
      ["GET /v1/users list []", "GET /v2/users list []"],
    ],
    [
      "is one route for each item when the loop hands it to a helper",
      "gin",
      `func version(r *web.Engine, v string) {
	r.GET("/api/"+v+"/users", list)
}

func main() {
	r := web.New()
	for _, v := range []string{"v1", "v2"} {
		version(r, v)
	}
	r.Run(":80")
}`,
      ["GET /api/v1/users list []", "GET /api/v2/users list []"],
    ],
    [
      "is unread, and no deployment's base, when the list doesn't read",
      "chi",
      `func main() {
	r := chi.NewRouter()
	for _, v := range versions() {
		r.Route("/"+v, func(r chi.Router) {
			r.Get("/users", list)
		})
	}
	http.ListenAndServe(":80", r)
}`,
      ["? unread list []"],
    ],
  ]);
});

describe("a name in a path that is spelled like a loop's variable outside", () => {
  reads([
    [
      "has its own value in a function the loop hands its group to",
      "chi",
      `func users(r chi.Router) {
	path := "/all"
	r.Get(path, list)
}

func main() {
	r := chi.NewRouter()
	for _, path := range []string{"/v1", "/v2"} {
		r.Route(path, users)
	}
	http.ListenAndServe(":80", r)
}`,
      ["GET /v1/all list []", "GET /v2/all list []"],
    ],
    [
      "has its own values in a loop inside",
      "gin",
      `func main() {
	r := web.New()
	for _, p := range []string{"v1", "v2"} {
		g := r.Group("/" + p)
		for _, p := range []string{"a", "b"} {
			g.GET("/"+p, list)
		}
	}
	r.Run(":80")
}`,
      [
        "GET /v1/a list []",
        "GET /v1/b list []",
        "GET /v2/a list []",
        "GET /v2/b list []",
      ],
    ],
  ]);
});

describe("a path in a parameter that is set again", () => {
  const twice = (body: string): string => `func add(r chi.Router, p string) {
	${body}
}

func main() {
	r := chi.NewRouter()
	add(r, "/song")
	add(r, "/album")
	http.ListenAndServe(":80", r)
}`;

  reads([
    [
      "is what was written last, for each caller",
      "chi",
      twice(`p = "/v1" + p
	r.Get(p, list)`),
      ["GET /v1/album list []", "GET /v1/song list []"],
    ],
    [
      "is followed through another name and another helper",
      "chi",
      `func get(r chi.Router, p string) { r.Get(p, list) }

${twice(`p = "/v1" + p
	q := p + "/x"
	get(r, q)`)}`,
      ["GET /v1/album/x list []", "GET /v1/song/x list []"],
    ],
    [
      "does not read when a branch may have set it",
      "chi",
      twice(`if p == "/song" {
		p = "/root"
	}
	r.Get(p, list)`),
      ["? unread list []", "? unread list []"],
    ],
    [
      "does not read after a loop, a pointer or `+=` changed it",
      "chi",
      `func fix(p *string) { *p = "/z" }

func looped(r chi.Router, p string) {
	for i := 0; i < 2; i++ {
		p = "/v" + p
	}
	r.Get(p, list)
}

func pointed(r chi.Router, p string) {
	fix(&p)
	r.Get(p, show)
}

${twice(`looped(r, p)
	pointed(r, p)
	p += "/x"
	r.Post(p, list)`)}`,
      Array.from({ length: 6 }, (_, at) =>
        at % 3 === 2 ? "? unread show []" : "? unread list []",
      ).sort(),
    ],
    [
      "reads in a nested function written after it is set",
      "chi",
      twice(`p = "/v1" + p
	r.Group(func(r chi.Router) {
		q := p + "/x"
		r.Get(q, list)
		r.Post(p, show)
	})`),
      [
        "GET /v1/album/x list []",
        "GET /v1/song/x list []",
        "POST /v1/album show []",
        "POST /v1/song show []",
      ],
    ],
    [
      "does not read in a nested function that may run after a later write",
      "chi",
      twice(`r.Route(p, func(r chi.Router) {
		p = "/z"
		r.Get(p, list)
	})
	r.Group(func(r chi.Router) { r.Post(p, show) })
	p = "/late"`),
      [
        "? unread list []",
        "? unread list []",
        "? unread show []",
        "? unread show []",
      ],
    ],
    [
      "is not taken for what the caller passed under another name",
      "mux",
      `func api() http.Handler {
	r := http.NewServeMux()
	r.HandleFunc("GET /x", list)
	return r
}

func mount(r *http.ServeMux, p string, h http.Handler) {
	p = "/v1" + p
	at := p
	r.Handle(at+"/", http.StripPrefix(at, h))
}

func main() {
	r := http.NewServeMux()
	mount(r, "/song", api())
	http.ListenAndServe(":80", r)
}`,
      ["GET /v1/song/x list []"],
    ],
  ]);
});

describe("a helper that puts the deployment's base in front of a path", () => {
  const calls = (
    helper: string,
    first = `"/song"`,
    second = `"/album"`,
  ): string => `type config struct{ BasePath string }

func load() *config { return &config{BasePath: os.Getenv("BASE")} }

${helper}

func main() {
	cfg := load()
	r := chi.NewRouter()
	add(r, cfg, ${first})
	add(r, cfg, ${second})
	http.ListenAndServe(":80", r)
}`;
  const add = (body: string): string =>
    calls(`func add(r chi.Router, cfg *config, p string) {
	${body}
}`);
  const unread = ["? unread list []", "? unread list []"];

  reads([
    [
      "reads for each caller through `+`, path.Join and another name",
      "chi",
      add(`full := path.Join(cfg.BasePath, p)
	r.Get(full, list)
	r.Post(cfg.BasePath+p+"/x", show)`),
      [
        "GET {BASE}/album list []",
        "GET {BASE}/song list []",
        "POST {BASE}/album/x show []",
        "POST {BASE}/song/x show []",
      ],
    ],
    [
      "reads when the caller writes the base",
      "chi",
      calls(
        `func add(r chi.Router, _ *config, p string) {
	r.Get(p+"/x", list)
}`,
        `cfg.BasePath+"/song"`,
        `os.Getenv("BASE")`,
      ),
      ["GET {BASE}/song/x list []", "GET {BASE}/x list []"],
    ],
    [
      "reads a mount for each caller",
      "chi",
      `func mount(r chi.Router, p string, h http.Handler) {
	p = path.Join("/", os.Getenv("BASE"), p)
	r.Mount(p, h)
}

func api() http.Handler {
	r := chi.NewRouter()
	r.Get("/song", list)
	return r
}

func web() http.Handler {
	r := chi.NewRouter()
	r.Get("/page", show)
	return r
}

func main() {
	r := chi.NewRouter()
	mount(r, "/api", api())
	mount(r, "/web", web())
	http.ListenAndServe(":80", r)
}`,
      ["GET {BASE}/api/song list []", "GET {BASE}/web/page show []"],
    ],
    [
      "does not read with two bases or one after the path",
      "chi",
      add(`r.Get(path.Join(cfg.BasePath, os.Getenv("B"), p), list)
	r.Get(p+cfg.BasePath, list)`),
      [...unread, ...unread],
    ],
    [
      "does not read when one part of it has no one value",
      "chi",
      add(`q := "/x"
	if p == "/song" {
		q = "/y"
	}
	r.Get(cfg.BasePath+q+p, list)
	r.Get(path.Join(cfg.BasePath, strings.ToLower(p)), list)`),
      [...unread, ...unread],
    ],
    [
      "does not read when path.Join may take the base back out",
      "chi",
      add(`r.Get(path.Join(cfg.BasePath, "..", p), list)
	r.Get(path.Join("/v1", p), show)`),
      [...unread, "GET /v1/album show []", "GET /v1/song show []"],
    ],
    [
      "does not take a string the source writes for a base",
      "chi",
      `type options struct{ Prefix string }

func add(r chi.Router, o options, p string) {
	r.Get(o.Prefix+"/x", list)
	r.Get(strings.ToLower(p)+"/x", list)
}

func main() {
	r := chi.NewRouter()
	add(r, options{Prefix: "/a"}, "/Song")
	add(r, options{Prefix: "/b"}, "/Album")
	http.ListenAndServe(":80", r)
}`,
      [...unread, ...unread],
    ],
    [
      "has no path under another one",
      "chi",
      `func pass(h http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { h.ServeHTTP(w, r) })
}

func api() http.Handler {
	r := chi.NewRouter()
	r.Get(os.Getenv("BASE")+"/song", list)
	return pass(r)
}

func main() {
	r := chi.NewRouter()
	r.Mount("/v1", api())
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [pass]"],
    ],
  ]);
});

describe("gin's own way of joining a group's path to a route's", () => {
  reads([
    [
      "puts one slash between the two, and keeps one the route ends in",
      "gin",
      `func main() {
	r := web.New()
	v1 := r.Group("v1")
	v1.GET("users", list)
	v1.GET("/teams/", show)
	v1.POST("", show)
	r.GET("ping", list)
	r.Run(":80")
}`,
      [
        "GET /ping list []",
        "GET /v1/teams/ show []",
        "GET /v1/users list []",
        "POST /v1 show []",
      ],
    ],
  ]);
});

describe("a mount in a function that a test also calls", () => {
  it("is listed where the program serves it, and not on the test's own router", async () => {
    const { routes } = await unitsOver(
      "chi",
      `type api struct{ next http.Handler }

func (a *api) ServeHTTP(w http.ResponseWriter, r *http.Request) { a.next.ServeHTTP(w, r) }

func newAPI() http.Handler {
	r := chi.NewRouter()
	r.Get("/song", list)
	return &api{next: r}
}

func register(r chi.Router) { r.Mount("/api", newAPI()) }

func main() {
	r := chi.NewRouter()
	r.Route("/v1", register)
	http.ListenAndServe(":80", r)
}`,
      `func TestAPI(t *testing.T) {
	r := chi.NewRouter()
	r.Use(auth)
	register(r)
}`,
    );

    expect(
      routes.map(({ structure, inTests }) => [
        structure.boundaryBinding?.semantics,
        inTests,
      ]),
    ).toMatchObject([[{ path: "/v1/api/song" }, false]]);
  });
});

describe("a mount of a handler that is no router", () => {
  it("is listed at the line that mounts it, beside the routes", async () => {
    const { routes, servedBeside } = await unitsOver(
      "chi",
      `func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	r.Mount("/metrics", metrics.Handler())
	http.ListenAndServe(":80", r)
}`,
    );
    const route = routes[0]?.registered.line ?? 0;

    expect([...servedBeside.values()].flat()).toMatchObject([
      { written: "Mount", line: route + 1 },
    ]);
  });
});

describe("a struct that serves requests with a method of its own", () => {
  reads([
    [
      "leaves the middleware unread around the routes it may hand on to",
      "chi",
      `type Server struct{ router chi.Router }

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("X-Server", "a")
	s.router.ServeHTTP(w, r)
}

func NewServer() *Server {
	r := chi.NewRouter()
	r.Get("/a", list)
	return &Server{router: r}
}

func main() {
	http.ListenAndServe(":80", auth(NewServer()))
}`,
      ["GET /a list [http.ListenAndServe?]"],
    ],
  ]);
});

describe("a handler handed to a helper", () => {
  reads([
    [
      "is unread when a branch may have set it to another",
      "chi",
      `func add(r chi.Router, path string, h http.HandlerFunc) {
	r.Get(path, h)
}

func main() {
	r := chi.NewRouter()
	h := http.HandlerFunc(list)
	if os.Getenv("NEW") != "" {
		h = show
	}
	add(r, "/a", h)
	http.ListenAndServe(":80", r)
}`,
      ["GET /a ? []"],
    ],
    [
      "is unread the same way in a slice spread into the call",
      "gin",
      `func main() {
	r := web.New()
	h := list
	if os.Getenv("NEW") != "" {
		h = show
	}
	handlers := []web.HandlerFunc{h}
	r.GET("/a", handlers...)
	r.Run(":80")
}`,
      ["GET /a ? []"],
    ],
    [
      "is unread the same way when the helper wraps it first",
      "chi",
      `func add(r chi.Router, path string, h http.HandlerFunc) {
	h = auth(h)
	r.Handle(path, h)
}

func main() {
	r := chi.NewRouter()
	h := http.HandlerFunc(list)
	if os.Getenv("NEW") != "" {
		h = show
	}
	add(r, "/a", h)
	http.ListenAndServe(":80", r)
}`,
      ["* /a ? [auth]"],
    ],
  ]);
});

describe("middleware that only some ways to a route add", () => {
  reads([
    [
      "is in doubt after a branch, and isn't on the routes of the other arm",
      "gin",
      `func main() {
	r := web.New()
	if len(os.Args) > 1 {
		r.Use(auth)
		r.GET("/a", list)
	} else {
		r.GET("/b", list)
	}
	r.GET("/c", show)
	r.Run(":80")
}`,
      ["GET /a list [auth]", "GET /b list []", "GET /c show [maybe auth]"],
    ],
    [
      "isn't on the routes after a branch that returns",
      "gin",
      `func setup(r *web.Engine) {
	if len(os.Args) > 1 {
		r.Use(auth)
		r.GET("/a", list)
		return
	}
	r.GET("/b", show)
}

func main() {
	r := web.New()
	setup(r)
	r.Run(":80")
}`,
      ["GET /a list [auth]", "GET /b show []"],
    ],
    [
      "is in doubt when the function that adds it may return first",
      "gin",
      `func secure(r *web.Engine) {
	if len(os.Args) > 1 {
		return
	}
	r.Use(auth)
}

func main() {
	r := web.New()
	secure(r)
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "is in doubt when a loop over a list from elsewhere adds it",
      "gin",
      `func main() {
	r := web.New()
	for range os.Args {
		r.Use(auth)
	}
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "isn't on the routes before a deferred call adds it",
      "gin",
      `func secure(r *web.Engine) { r.Use(auth) }

func setup(r *web.Engine) {
	defer secure(r)
	r.GET("/a", list)
}

func main() {
	r := web.New()
	setup(r)
	r.GET("/b", show)
	r.Run(":80")
}`,
      ["GET /a list []", "GET /b show [auth]"],
    ],
  ]);
});

describe("a function that builds a router at each call", () => {
  const BUILD = "func build() chi.Router { return chi.NewRouter() }";
  const WITH_ITEMS =
    'func build() chi.Router { r := chi.NewRouter(); r.Get("/items", list); return r }';

  /** A program that mounts `a` at `/a` and `b` at `/b`. */
  const mounting = (declared: string, body: string): string => `${declared}

func main() {
	${body}
	root := chi.NewRouter()
	root.Mount("/a", a)
	root.Mount("/b", b)
	http.ListenAndServe(":80", root)
}`;

  reads([
    [
      "gives a route on one of the two routers that router's path",
      "chi",
      mounting(BUILD, 'a, b := build(), build()\n\ta.Get("/items", list)'),
      ["GET /a/items list []"],
    ],
    [
      "keeps the routes the function makes itself on both",
      "chi",
      mounting(WITH_ITEMS, 'a, b := build(), build()\n\tb.Get("/more", show)'),
      ["GET /a/items list []", "GET /b/items list []", "GET /b/more show []"],
    ],
    [
      "keeps the path when the function is called once",
      "chi",
      mounting(
        BUILD,
        'a, b := build(), chi.NewRouter()\n\ta.Get("/items", list)',
      ),
      ["GET /a/items list []"],
    ],
    [
      "tells the two apart when another function calls it and is called twice",
      "chi",
      mounting(
        "func newRouter() chi.Router { return chi.NewRouter() }\n\nfunc build() chi.Router { return newRouter() }",
        'a, b := build(), build()\n\ta.Get("/items", list)\n\tb.Get("/more", show)',
      ),
      ["GET /a/items list []", "GET /b/more show []"],
    ],
    [
      "tells the two apart when a method builds them",
      "chi",
      mounting(
        "type app struct{}\n\nfunc (x *app) build() chi.Router { return chi.NewRouter() }",
        'x := &app{}\n\ta, b := x.build(), x.build()\n\ta.Get("/items", list)',
      ),
      ["GET /a/items list []"],
    ],
    [
      "tells the two apart when a function literal in a variable builds them",
      "chi",
      mounting(
        "",
        'build := func() chi.Router { return chi.NewRouter() }\n\ta, b := build(), build()\n\ta.Get("/items", list)',
      ),
      ["GET /a/items list []"],
    ],
    [
      "puts the middleware around one ServeMux on its routes alone",
      "mux",
      `func build() *http.ServeMux { m := http.NewServeMux(); m.HandleFunc("GET /items", list); return m }

func main() {
	a, b := build(), build()
	b.HandleFunc("GET /more", show)
	root := http.NewServeMux()
	root.Handle("/a/", http.StripPrefix("/a", auth(a)))
	root.Handle("/b/", http.StripPrefix("/b", b))
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /a/items list [auth]",
        "GET /b/items list []",
        "GET unread show []",
      ],
    ],
    [
      "puts a Use on one of them on that router's copy of a route both get",
      "chi",
      mounting(
        `${BUILD}

func items(r chi.Router) { r.Get("/items", list) }`,
        "a, b := build(), build()\n\ta.Use(auth)\n\titems(a)\n\titems(b)",
      ),
      ["GET /a/items list [auth]", "GET /b/items list []"],
    ],
    [
      "gives no path to a route after the loop that calls it, and one for each path to a route inside",
      "chi",
      `${BUILD}

func main() {
	root := chi.NewRouter()
	var last chi.Router
	for _, at := range []string{"/a", "/b"} {
		r := build()
		r.Get("/items", list)
		root.Mount(at, r)
		last = r
	}
	last.Get("/more", show)
	http.ListenAndServe(":80", root)
}`,
      ["GET /a/items list []", "GET /b/items list []", "GET unread show []"],
    ],
  ]);

  it("reads a route on one of two groups that a function in another package builds", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"example.com/app/api"
	"example.com/web"
)

func main() {
	e := web.New()
	api.Register(e.Group("/v1"))
	e.Run(":80")
}
`,
      "api/api.go": `package api

import "example.com/web"

func list(c *web.Context) {}

func build(r web.IRouter) *web.RouterGroup { return r.Group("/x") }

func Register(r *web.RouterGroup) {
	g := r.Group("/g")
	a := build(r)
	b := build(g)
	_ = a
	b.GET("/items", list)
}
`,
    });
    const units = goRouteUnits(at.files(), ROUTE_PACKS.gin, at.db);
    expect(routesSaid(units)).toEqual(["GET /v1/g/x/items list []"]);
  });

  it("follows a router that comes from two functions deep into a method", async () => {
    const units = await unitsOver(
      "chi",
      `func newRouter() chi.Router { return chi.NewRouter() }

func build() chi.Router { return newRouter() }

type api struct{}

func (t *api) RegisterRoutes(r chi.Router) { r.Get("/items", list) }

func main() {
	root := chi.NewRouter()
	b := build()
	(&api{}).RegisterRoutes(b)
	root.Mount("/b", b)
	http.ListenAndServe(":80", root)
}`,
    );
    expect(routesSaid(units)).toEqual(["GET /b/items list []"]);
  });

  it("says where the router was lost, and that there are more of them", async () => {
    const units = await unitsOver(
      "chi",
      `${BUILD}

func main() {
	root := chi.NewRouter()
	var last chi.Router
	for _, at := range []string{"/a", "/b"} {
		r := build()
		root.Mount(at, r)
		last = r
	}
	last.Get("/items", list)
	http.ListenAndServe(":80", root)
}`,
    );
    expect(routesSaid(units)).toEqual(["GET unread list []"]);
    const reason = units.routes[0]?.structure.unreadBinding;
    expect(reason).toContain("what `build` returns at main.go:");
    expect(reason).toContain("and that code builds more than one router");
  });
});

/** Two types that build a router behind one interface, so suss can't say which one a call runs. */
const LOST = `type maker interface{ make() http.Handler }

type one struct{}

func (one) make() http.Handler {
	r := chi.NewRouter()
	r.Get("/link", list)
	return r
}

type two struct{}

func (two) make() http.Handler { return chi.NewRouter() }

func pick(x bool) maker {
	if x {
		return one{}
	}
	return two{}
}

func page() http.Handler {
	r := chi.NewRouter()
	r.Get("/page", show)
	return r
}
`;

describe("a mount of a router suss loses, where it follows another", () => {
  reads([
    [
      "gives no path to the lost one when a helper mounts both",
      "chi",
      `${LOST}
func mount(root chi.Router, at string, h http.Handler) { root.Mount(at, h) }

func main() {
	root := chi.NewRouter()
	mount(root, "/web", page())
	mount(root, "/api", pick(true).make())
	http.ListenAndServe(":80", root)
}`,
      ["GET /web/page show []", "GET unread list [root.Mount(...)?]"],
    ],
    [
      "gives no path to the lost one when a name is set to either",
      "chi",
      `${LOST}
func main() {
	root := chi.NewRouter()
	h := page()
	if os.Getenv("API") != "" {
		h = pick(true).make()
	}
	root.Mount("/api", h)
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/page show []", "GET unread list [root.Mount(...)?]"],
    ],
    [
      "gives no path to the lost one when a package's variable is set to either",
      "chi",
      `${LOST}
var h = page()

func main() {
	root := chi.NewRouter()
	if os.Getenv("API") != "" {
		h = pick(true).make()
	}
	root.Mount("/api", h)
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/page show []", "GET unread list [root.Mount(...)?]"],
    ],
    [
      "follows a router through a library call that also takes a number from a setting",
      "chi",
      `type options struct{ values map[string]int64 }

func (o *options) most() int64 { return o.values["most"] * 1024 }

var opts = &options{}

func main() {
	api := chi.NewRouter()
	api.Get("/page", show)
	var h http.Handler = api
	h = http.MaxBytesHandler(h, opts.most())
	root := chi.NewRouter()
	root.Mount("/api", h)
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/page show [http.MaxBytesHandler?]"],
    ],
    [
      "gives a path to neither when a struct's field is one or the other",
      "chi",
      `${LOST}
type part struct {
	at string
	h  http.Handler
}

func (p *part) on(root chi.Router) { root.Mount(p.at, p.h) }

func main() {
	root := chi.NewRouter()
	a := &part{at: "/web", h: page()}
	b := &part{at: "/api", h: pick(true).make()}
	a.on(root)
	b.on(root)
	http.ListenAndServe(":80", root)
}`,
      [
        "GET unread list [root.Mount(...)?]",
        "GET unread show [root.Mount(...)?]",
      ],
    ],
  ]);

  it("says which mount lost it, ahead of a route whose handler may be the router", async () => {
    const units = await unitsOver(
      "chi",
      `${LOST}
func main() {
	root := chi.NewRouter()
	root.Handle("/a", pick(true).make())
	root.Mount("/api", pick(true).make())
	http.ListenAndServe(":80", root)
}`,
    );
    const reasons = units.routes.flatMap(({ structure }) =>
      structure.identity.name === "list" ? [structure.unreadBinding ?? ""] : [],
    );

    expect(reasons).toEqual([
      expect.stringMatching(/`root\.Mount` at main\.go:\d+, one of 2 places/),
    ]);
  });
});

describe("the reason a route has no path", () => {
  const reasonsIn = async (program: string): Promise<(string | undefined)[]> =>
    (await unitsOver("chi", program)).routes.map(
      ({ structure }) => structure.unreadBinding,
    );

  it("points at a mount of what an interface's method returns, where the one suss can read returns nil", async () => {
    expect(
      await reasonsIn(`type maker interface{ Handler() http.Handler }

type none struct{}

func (none) Handler() http.Handler { return nil }

type some struct{}

func (s *some) Handler() http.Handler {
	r := chi.NewRouter()
	r.Get("/", list)
	return r
}

var kept = map[string]maker{"a": &some{}}

func pick() maker {
	if os.Getenv("OFF") != "" {
		return none{}
	}
	return kept["a"]
}

func main() {
	root := chi.NewRouter()
	var assets = map[string]http.Handler{}
	root.Handle("/*", assets["web"])
	p := pick()
	root.Mount("/metrics", p.Handler())
	http.ListenAndServe(":80", root)
}`),
    ).toContainEqual(
      expect.stringMatching(/`root\.Mount` at main\.go:\d+, one of 2 places/),
    );
  });

  it("points at the function a router is given back through", async () => {
    const reasons =
      await reasonsIn(`type maker interface{ Handler() http.Handler }

type api struct{}

func (a *api) Handler() http.Handler {
	r := chi.NewRouter()
	r.Get("/x", list)
	return lower(r)
}

func lower(in chi.Router) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = strings.ToLower(r.URL.Path)
		in.ServeHTTP(w, r)
	})
}

var kept = map[string]maker{"a": &api{}}

func main() {
	root := chi.NewRouter()
	root.Mount("/a", kept["a"].Handler())
	root.Mount("/b", kept["b"].Handler())
	http.ListenAndServe(":80", root)
}`);

    expect(reasons).toContainEqual(
      expect.stringMatching(/\(what `lower` returns at main\.go:\d+\)/),
    );
  });

  it("points at the loop that sets a path, through the function it is passed to", async () => {
    const [reason] = await reasonsIn(`func gone(r chi.Router, paths ...string) {
	for _, path := range paths {
		add(r, path)
	}
}

func add(r chi.Router, path string) { r.Get("/"+path, list) }

func main() {
	r := chi.NewRouter()
	gone(r, "a", os.Getenv("B"))
	http.ListenAndServe(":80", r)
}`);

    expect(reason).toMatch(/\(`path`, set by a loop over a list at main\.go:/);
  });
});

describe("a function that takes a handler and serves a router of its own", () => {
  reads([
    [
      "has its own routes where it is mounted, and the handler's below them",
      "chi",
      `type API struct {
	http.Handler
	admin http.Handler
}

func NewAPI(admin http.Handler) *API {
	a := &API{admin: admin}
	a.Handler = a.routes()
	return a
}

func (a *API) routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/link", list)
	r.Mount("/admin", a.admin)
	return r
}

func main() {
	admin := chi.NewRouter()
	admin.Get("/users", show)
	root := chi.NewRouter()
	root.Mount("/api", auth(NewAPI(admin)))
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/admin/users show [auth]", "GET /api/link list [auth]"],
    ],
    [
      "reads one that returns a ServeMux",
      "mux",
      `func withHealth(next http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.Handle("/", next)
	mux.HandleFunc("GET /health", show)
	return mux
}

func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /users", list)
	http.ListenAndServe(":80", withHealth(api))
}`,
      ["GET /health show []", "GET /users list []"],
    ],
    [
      "keeps the handler where it is when some call returns it as it came",
      "chi",
      `func own(next http.Handler) http.Handler {
	if os.Getenv("OFF") != "" {
		return next
	}
	r := chi.NewRouter()
	r.Get("/own", show)
	return r
}

func main() {
	api := chi.NewRouter()
	api.Get("/users", list)
	root := chi.NewRouter()
	root.Mount("/api", own(api))
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/own show []", "GET /api/users list []"],
    ],
    [
      "gives no path to the handlers of two calls, since each is on only one of the routers",
      "chi",
      `func build(admin http.Handler) http.Handler {
	r := chi.NewRouter()
	r.Get("/link", list)
	r.Mount("/admin", admin)
	return r
}

func main() {
	a := chi.NewRouter()
	a.Get("/users", show)
	b := chi.NewRouter()
	b.Get("/items", show)
	root := chi.NewRouter()
	root.Mount("/x", build(a))
	root.Mount("/y", build(b))
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /x/link list []",
        "GET /y/link list []",
        "GET unread show []",
        "GET unread show []",
      ],
    ],
    [
      "keeps the paths when each call chooses between the same two handlers",
      "chi",
      `func build(store *http.Client) http.Handler {
	api := chi.NewRouter()
	api.Get("/users", list)
	var h http.Handler = api
	if os.Getenv("DOWN") != "" {
		h = http.HandlerFunc(show)
	}
	r := chi.NewRouter()
	r.Mount("/v1", h)
	return r
}

func main() {
	http.ListenAndServe(":80", build(nil))
	http.ListenAndServe(":81", build(nil))
}`,
      ["GET /v1/users list []"],
    ],
  ]);
});

/** Two routers with a route each, and one to mount them on. */
const TWO = `	a := chi.NewRouter()
	a.Get("/users", list)
	b := chi.NewRouter()
	b.Get("/items", show)
	root := chi.NewRouter()`;

/** Neither route has a path, since either router may be at either mount. */
const NEITHER = ["GET unread list []", "GET unread show []"];

describe("a function that gives back what it is handed, called for two routers", () => {
  reads([
    [
      "gives each call the router it passed, when the parameter is a chi.Router",
      "chi",
      `func same(in chi.Router) http.Handler { return in }

func main() {
${TWO}
	root.Mount("/x", same(a))
	root.Mount("/y", same(b))
	http.ListenAndServe(":80", root)
}`,
      ["GET /x/users list []", "GET /y/items show []"],
    ],
    [
      "gives each call its own when the function is a literal in a name",
      "chi",
      `func main() {
${TWO}
	same := func(in chi.Router) http.Handler { return in }
	x := same(a)
	root.Mount("/x", x)
	root.Mount("/y", same(b))
	http.ListenAndServe(":80", root)
}`,
      ["GET /x/users list []", "GET /y/items show []"],
    ],
    [
      "gives each call its own when it comes in a field of a struct",
      "chi",
      `type deps struct{ h http.Handler }

func from(in deps) http.Handler { return in.h }

func main() {
${TWO}
	root.Mount("/x", from(deps{h: a}))
	root.Mount("/y", from(deps{h: b}))
	http.ListenAndServe(":80", root)
}`,
      ["GET /x/users list []", "GET /y/items show []"],
    ],
    [
      "gives each call its own when it comes out in a field of a struct",
      "chi",
      `type out struct{ h http.Handler }

func keep(in http.Handler) *out { return &out{h: in} }

func main() {
${TWO}
	root.Mount("/x", keep(a).h)
	root.Mount("/y", keep(b).h)
	http.ListenAndServe(":80", root)
}`,
      ["GET /x/users list []", "GET /y/items show []"],
    ],
    [
      "gives no path when a statement sets the field that each comes out in",
      "mux",
      `type out struct{ h http.Handler }

func keep(in *http.ServeMux) *out {
	o := &out{}
	o.h = in
	return o
}

func main() {
	a := http.NewServeMux()
	a.HandleFunc("GET /users", list)
	b := http.NewServeMux()
	b.HandleFunc("GET /items", show)
	root := http.NewServeMux()
	root.Handle("/x/", http.StripPrefix("/x", keep(a).h))
	root.Handle("/y/", http.StripPrefix("/y", keep(b).h))
	http.ListenAndServe(":80", root)
}`,
      ["* /x/* ? []", "* /y/* ? []", ...NEITHER],
    ],
    [
      "gives no path when a literal's own router mounts each",
      "chi",
      `func main() {
${TWO}
	wrap := func(in chi.Router) http.Handler {
		own := chi.NewRouter()
		own.Mount("/in", in)
		return own
	}
	root.Mount("/x", wrap(a))
	root.Mount("/y", wrap(b))
	http.ListenAndServe(":80", root)
}`,
      NEITHER,
    ],
    [
      "gives no path when a struct that serves requests itself is made for each",
      "chi",
      `type kept struct{ h http.Handler }

func (k *kept) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("a", "b")
	k.h.ServeHTTP(w, r)
}

func main() {
${TWO}
	root.Mount("/x", &kept{h: a})
	root.Mount("/y", &kept{h: b})
	http.ListenAndServe(":80", root)
}`,
      NEITHER,
    ],
    [
      "keeps the paths when one call gives the struct its field",
      "chi",
      `type deps struct{ h http.Handler }

func from(in deps) http.Handler { return in.h }

func main() {
	a := chi.NewRouter()
	a.Get("/users", list)
	root := chi.NewRouter()
	root.Mount("/x", from(deps{h: a}))
	http.ListenAndServe(":80", root)
}`,
      ["GET /x/users list []"],
    ],
  ]);
});

describe("a function with a named result and a bare return", () => {
  const EITHER = `func either(kind string) (h http.Handler) {
	h = page()
	if kind == "link" {
		h = pick(true).make()
	}
	return
}
`;

  reads([
    [
      "gives back the router the result was set to",
      "chi",
      `${LOST}
func routes() (h http.Handler) {
	h = page()
	return
}

func main() {
	root := chi.NewRouter()
	root.Mount("/api", routes())
	http.ListenAndServe(":80", root)
}`,
      ["GET /api/page show []", "GET /link list []"],
    ],
    [
      "gives no path to the router suss loses in a branch",
      "chi",
      `${LOST}
${EITHER}
func mount(root chi.Router, at string, h http.Handler) { root.Mount(at, h) }

func main() {
	root := chi.NewRouter()
	mount(root, "/api", either("link"))
	mount(root, "/web", page())
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /api/page show []",
        "GET /web/page show []",
        "GET unread list [root.Mount(...)?]",
      ],
    ],
    [
      "gives no path to the router suss loses on a ServeMux",
      "mux",
      `type maker interface{ make() http.Handler }

type one struct{}

func (one) make() http.Handler {
	r := http.NewServeMux()
	r.HandleFunc("GET /link", list)
	return r
}

type two struct{}

func (two) make() http.Handler { return http.NewServeMux() }

func pick(x bool) maker {
	if x {
		return one{}
	}
	return two{}
}

func page() http.Handler {
	r := http.NewServeMux()
	r.HandleFunc("GET /page", show)
	return r
}

${EITHER}
func main() {
	root := http.NewServeMux()
	root.Handle("/api/", http.StripPrefix("/api", either("link")))
	http.ListenAndServe(":80", root)
}`,
      [
        "* /api/* ? []",
        "GET /api/page show []",
        "GET unread list [root.Handle(...)?]",
      ],
    ],
    [
      "gives no path when a loop sets the result",
      "chi",
      `${LOST}
func routes(all []http.Handler) (h http.Handler) {
	for _, one := range all {
		if h != nil {
			return
		}
		h = page()
	}
	return
}

func main() {
	root := chi.NewRouter()
	root.Mount("/api", routes(nil))
	http.ListenAndServe(":80", root)
}`,
      ["GET /link list []", "GET unread show [root.Mount(...)?]"],
    ],
  ]);
});

describe("a route registered on a field of what a function gives back", () => {
  it("is on the group its own call passed", async () => {
    const units = await unitsOver(
      "gin",
      `type out struct{ r web.IRouter }

func keep(in web.IRouter) *out {
	o := &out{}
	o.r = in
	return o
}

func main() {
	r := web.New()
	a := r.Group("/a")
	b := r.Group("/b")
	x := keep(b).r
	x.GET("/items", list)
	y := keep(a).r
	y.GET("/orders", show)
	r.Run(":80")
}`,
    );

    expect(routesSaid(units)).toEqual([
      "GET /a/orders show []",
      "GET /b/items list []",
    ]);
  });
});

describe("a ServeMux a loop mounts in a name set before it", () => {
  reads([
    [
      "has no path for its routes when suss can't tell which router the name is",
      "mux",
      `func build() *http.ServeMux { m := http.NewServeMux(); m.HandleFunc("GET /items", list); return m }

func main() {
	root := http.NewServeMux()
	var b *http.ServeMux
	for _, at := range []string{"/a", "/b"} {
		b = build()
		root.Handle(at+"/", http.StripPrefix(at, b))
	}
	http.ListenAndServe(":80", root)
}`,
      ["* /a/* ? []", "* /b/* ? []", "GET unread list [root.Handle(...)?]"],
    ],
  ]);
});

describe("a router or a group in a name that is set again", () => {
  reads([
    [
      "reads a group made on the group its name had before",
      "gin",
      `func main() {
	r := web.New()
	g := r.Group("/api", auth)
	g = g.Group("/v1")
	g.GET("/users", list)
	r.Run(":80")
}`,
      ["GET /api/v1/users list [auth]"],
    ],
    [
      "reads each With that a name is set to in turn",
      "chi",
      `func main() {
	r := chi.NewRouter()
	g := r.With(auth)
	g = g.With(logged)
	g.Get("/users", list)
	http.ListenAndServe(":80", r)
}`,
      ["GET /users list [auth logged]"],
    ],
    [
      "gives each group the routes made on the name while it was that group",
      "gin",
      `func main() {
	r := web.New()
	g := r.Group("/users")
	g.GET("/a", list)
	g = r.Group("/orders", auth)
	g.GET("/b", show)
	r.Run(":80")
}`,
      ["GET /orders/b show [auth]", "GET /users/a list []"],
    ],
    [
      "follows a router and a group declared before they are set",
      "gin",
      `func main() {
	var r *web.Engine
	r = web.New()
	var g *web.RouterGroup
	g = r.Group("/api")
	g.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /api/a list []"],
    ],
    [
      "follows a package's router from the function that sets it to the ones that use it",
      "gin",
      `var router *web.Engine

func setup() {
	router = web.New()
	router.Use(auth)
}

func routes() {
	router.GET("/a", list)
}

func main() {
	setup()
	routes()
	router.Run(":80")
}`,
      ["GET /a list [auth]"],
    ],
    [
      "follows a package's ServeMux to the server it is passed to",
      "mux",
      `var mux *http.ServeMux

func setup() {
	mux = http.NewServeMux()
	mux.HandleFunc("GET /a", list)
}

func main() {
	setup()
	http.ListenAndServe(":80", auth(mux))
}`,
      ["GET /a list [auth]"],
    ],
  ]);
});
