/**
 * Where a router goes after a call builds it, read off which routes have
 * middleware in doubt. Each program calls `Use` on a router suss can't
 * trace, and that middleware is unread on the routes of every router
 * that may be there.
 */

import { afterAll, describe } from "vitest";

import { removePackProjects } from "./__fixtures__/packProject.js";
import { reads } from "./__fixtures__/routeCases.js";

afterAll(removePackProjects);

const SERVER = `type server struct{ router *web.Engine }

func (s *server) secure() { s.router.Use(auth) }
`;

const API = `type server struct{ api chi.Router }

func (s *server) secure() { s.api.Use(auth) }
`;

const REGISTRY = "var registry = map[string]*web.Engine{}\n";

describe("a router put where suss loses it", () => {
  reads([
    [
      "is in doubt once it is set in a map",
      "gin",
      `${REGISTRY}
func main() {
	r := web.New()
	registry["main"] = r
	registry["main"].Use(auth)
	r.GET("/a", list)
	r.Run(":80")
}`,
      [`GET /a list [registry["main"].Use(...)?]`],
    ],
    [
      "is in doubt once it is sent on a channel",
      "gin",
      `func main() {
	r := web.New()
	ready := make(chan *web.Engine, 1)
	ready <- r
	secure(ready)
	r.GET("/a", list)
	r.Run(":80")
}

func secure(ready chan *web.Engine) {
	var app *web.Engine = <-ready
	app.Use(auth)
}`,
      ["GET /a list [app.Use(...)?]"],
    ],
    [
      "is in doubt once a field is set to it",
      "gin",
      `${SERVER}
func main() {
	r := web.New()
	s := &server{}
	s.router = r
	s.secure()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [s.router.Use(...)?]"],
    ],
    [
      "is in doubt in the field of a struct another one embeds",
      "gin",
      `type base struct{ router *web.Engine }

type server struct{ base }

func (s *server) secure() { s.router.Use(auth) }

func main() {
	r := web.New()
	s := &server{}
	s.router = r
	s.secure()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [s.router.Use(...)?]"],
    ],
    [
      "is in doubt as one of the routers a variadic parameter takes",
      "gin",
      `func secure(all ...*web.Engine) {
	for _, one := range all {
		one.Use(auth)
	}
	all[0].Use(logged)
}

func main() {
	r := web.New()
	secure(r)
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [one.Use(...)? all[0].Use(...)?]"],
    ],
    [
      "is in doubt when a function literal returns it",
      "gin",
      `${REGISTRY}
func main() {
	build := func() *web.Engine {
		r := web.New()
		r.GET("/a", list)
		return r
	}
	registry["main"] = build()
	registry["main"].Use(auth)
	registry["main"].Run(":80")
}`,
      [`GET /a list [registry["main"].Use(...)?]`],
    ],
    [
      "is in doubt after a function returns it with an error",
      "gin",
      `${SERVER}
func build() (*web.Engine, error) {
	r := web.New()
	return r, nil
}

func main() {
	r, err := build()
	if err != nil {
		return
	}
	s := &server{}
	s.router = r
	s.secure()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [s.router.Use(...)?]"],
    ],
    [
      "is in doubt when a function asserts it is one",
      "gin",
      `func secure(h http.Handler) { h.(*web.Engine).Use(auth) }

func main() {
	r := web.New()
	secure(r)
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [h.(*web.Engine).Use(...)?]"],
    ],
    [
      "puts the groups made on it in doubt, and not the ones beside it",
      "gin",
      `type server struct{ api *web.RouterGroup }

func (s *server) secure() { s.api.Use(auth) }

func main() {
	r := web.New()
	api := r.Group("/api")
	open := r.Group("/open")
	s := &server{}
	s.api = api
	s.secure()
	v1 := api.Group("/v1")
	v1.GET("/a", list)
	open.GET("/b", show)
	r.Run(":80")
}`,
      ["GET /api/v1/a list [s.api.Use(...)?]", "GET /open/b show []"],
    ],
    [
      "is in doubt when a callback keeps the router it is passed",
      "chi",
      `${API}
func main() {
	s := &server{}
	r := chi.NewRouter()
	r.Route("/api", func(api chi.Router) {
		s.api = api
		s.secure()
		api.Get("/a", list)
	})
	r.Get("/b", show)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/a list [s.api.Use(...)?]", "GET /b show []"],
    ],
    [
      "is in doubt when a named callback keeps the router it is passed",
      "chi",
      `${API}
var s = &server{}

func routes(api chi.Router) {
	s.api = api
	s.secure()
	api.Get("/a", list)
}

func main() {
	r := chi.NewRouter()
	r.Route("/api", routes)
	r.Get("/b", show)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/a list [s.api.Use(...)?]", "GET /b show []"],
    ],
  ]);
});

describe("which router a lost one may be", () => {
  reads([
    [
      "is the one put in the field, out of two that one call builds",
      "gin",
      `type server struct{ public, private *web.Engine }

func (s *server) secure() { s.private.Use(auth) }

func build() (public, private *web.Engine) { return web.New(), web.New() }

func main() {
	public, private := build()
	s := &server{}
	s.public, s.private = public, private
	s.secure()
	public.GET("/a", list)
	private.GET("/b", show)
	go public.Run(":80")
	private.Run(":81")
}`,
      ["GET /a list []", "GET /b show [s.private.Use(...)?]"],
    ],
    [
      "is the one a statement with two names puts in the struct",
      "gin",
      `${SERVER}
func main() {
	r, port := web.New(), ":80"
	var s, address = &server{router: r}, port
	s.secure()
	r.GET("/a", list)
	r.Run(address)
}`,
      ["GET /a list [auth]"],
    ],
    [
      "is around each group made under it",
      "gin",
      `${SERVER}
func main() {
	r := web.New()
	s := &server{}
	s.router = r
	s.secure()
	users := r.Group("/api").Group("/users")
	users.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /api/users/a list [s.router.Use(...)?]"],
    ],
    [
      "is one that is mounted as well",
      "chi",
      `${API}
func main() {
	r := chi.NewRouter()
	api := chi.NewRouter()
	s := &server{}
	s.api = api
	s.secure()
	api.Get("/a", list)
	r.Mount("/api", api)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/a list [s.api.Use(...)?]"],
    ],
    [
      "is one behind an interface of the project's that takes the library's handlers",
      "gin",
      `type router interface{ Use(...web.HandlerFunc) web.IRoutes }

type server struct{ r router }

func (s *server) secure() { s.r.Use(auth) }

func main() {
	r := web.New()
	s := &server{}
	s.r = r
	s.secure()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [s.r.Use(...)?]"],
    ],
    [
      "is one behind an interface that takes a function, inside another interface",
      "chi",
      `type user interface {
	Use(...func(http.Handler) http.Handler)
}

type getter interface {
	Get(string, func(http.ResponseWriter, *http.Request))
}

type router interface {
	user
	getter
}

type server struct{ r router }

func (s *server) routes() { s.r.Get("/a", list) }

func main() {
	r := chi.NewRouter()
	s := &server{}
	s.r = r
	s.routes()
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list []"],
    ],
    [
      "is one read back off http.Server",
      "gin",
      `func secure(s *http.Server) { s.Handler.(*web.Engine).Use(auth) }

func main() {
	r := web.New()
	s := &http.Server{Addr: ":80", Handler: r}
	secure(s)
	r.GET("/a", list)
	s.ListenAndServe()
}`,
      ["GET /a list [s.Handler.(*web.Engine).Use(...)?]"],
    ],
    [
      "is one whose method is passed on as a value",
      "gin",
      `${REGISTRY}
func apply(run func(...string) error) { registry["main"].Use(auth) }

func main() {
	r := web.New()
	apply(r.Run)
	r.GET("/a", list)
	r.Run(":80")
}`,
      [`GET /a list [registry["main"].Use(...)?]`],
    ],
    [
      "is one a package's variable takes into a struct",
      "gin",
      `var app *web.Engine

${SERVER}
func setup() *server { return &server{router: app} }

func main() {
	r := web.New()
	app = r
	setup().secure()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [s.router.Use(...)?]"],
    ],
    [
      "is around either group a name may be",
      "gin",
      `${SERVER}
func main() {
	r := web.New()
	s := &server{}
	s.router = r
	s.secure()
	g := r.Group("/v1")
	if len(os.Args) > 1 {
		g = r.Group("/v2")
	}
	users := g.Group("/users")
	users.GET("/a", list)
	r.Run(":80")
}`,
      [
        "GET /v1/users/a list [s.router.Use(...)?]",
        "GET /v2/users/a list [s.router.Use(...)?]",
      ],
    ],
    [
      "may be the one with middleware suss did trace",
      "gin",
      `type server struct{ api *web.RouterGroup }

func (s *server) routes() {
	users := s.api.Group("/users")
	users.GET("/a", list)
}

func main() {
	r := web.New()
	api := r.Group("/api")
	api.Use(auth)
	s := &server{}
	s.api = api
	s.routes()
	r.Run(":80")
}`,
      ["GET unread list [api.Use(...)?]"],
    ],
    [
      "isn't mixed up by a method with the name of the library's own",
      "gin",
      `type server struct{ port string }

func (s *server) Run(r *web.Engine) {
	r.Use(auth)
	r.GET("/a", list)
	r.Run(s.port)
}

func main() {
	s := &server{port: ":80"}
	s.Run(web.New())
}`,
      ["GET /a list [auth]"],
    ],
    [
      "is either one a package's variable is set to",
      "gin",
      `var app *web.Engine

func secure() { app.Use(auth) }

func main() {
	first := web.New()
	second := web.New()
	app = first
	if len(os.Args) > 1 {
		app = second
	}
	secure()
	first.GET("/a", list)
	second.GET("/b", show)
	app.Run(":80")
}`,
      ["GET /a list [maybe auth]", "GET /b show [maybe auth]"],
    ],
    [
      "comes before what is registered after it, also when it may not run",
      "gin",
      `func main() {
	r := web.New()
	if len(os.Args) > 1 {
		r.Use(auth)
	}
	r.Use(logged)
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth logged]"],
    ],
  ]);
});

describe("a call that may be on a router", () => {
  reads([
    [
      "is listed with no path on what chi's Route gives back",
      "chi",
      `func main() {
	r := chi.NewRouter()
	api := r.Route("/api", func(r chi.Router) { r.Get("/a", list) })
	api.Get("/b", show)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/a list []", "GET unread show []"],
    ],
    [
      "is listed with no path in a method an interface may run",
      "gin",
      `type Service interface{ Register(g *web.RouterGroup) }

type service struct{}

type noop struct{}

func (n noop) Register(g *web.RouterGroup) {}

func (s *service) Register(g *web.RouterGroup) { g.GET("/all", list) }

var made = map[string]Service{"x": &service{}}

func New() Service {
	if os.Getenv("OFF") != "" {
		return noop{}
	}
	return made["x"]
}

func main() {
	r := web.New()
	New().Register(r.Group("/users"))
	r.Run(":80")
}`,
      ["GET unread list []"],
    ],
    [
      "isn't one on an interface whose Get takes no handler",
      "chi",
      `type Cache interface{ Get(key string, into any) error }

type store struct{ all map[string]Cache }

func read(c Cache, key string) error { return c.Get(key, nil) }

func (s *store) user() error { return read(s.all["user"], "id") }

func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	http.ListenAndServe(":80", r)
}`,
      ["GET /a list []"],
    ],
    [
      "doesn't doubt every router for a handler a loop wraps",
      "chi",
      `var around []func(http.Handler) http.Handler

func wrapped(w http.ResponseWriter, r *http.Request) {
	h := http.Handler(http.HandlerFunc(show))
	for _, add := range around {
		h = add(h)
	}
	h.ServeHTTP(w, r)
}

type server struct{ router chi.Router }

func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	r.Get("/b", wrapped)
	s := &server{router: r}
	http.ListenAndServe(":80", s.router)
}`,
      ["GET /a list []", "GET /b wrapped []"],
    ],
  ]);
});

describe("a router suss can follow the whole way", () => {
  reads([
    [
      "isn't in doubt from another router's server when each has one of its own",
      "gin",
      `var start = []func(){serve}

func serve() {
	r := web.New()
	r.Use(logged)
	r.GET("/a", list)
	api := &http.Server{Addr: ":80", Handler: r}
	go api.ListenAndServe()
	if len(os.Args) > 1 {
		s3 := web.New()
		s3.Use(auth)
		s3.GET("/b", show)
		files := &http.Server{Addr: ":81"}
		files.Handler = s3
		go files.ListenAndServe()
	}
}

func main() {
	for _, run := range start {
		run()
	}
}`,
      ["GET /a list [logged]", "GET /b show [auth]"],
    ],
    [
      "is listed once when a variable or a field has the name of the function that takes it",
      "gin",
      `type config struct{ Register bool }

func Register(r *web.Engine) { r.GET("/a", list) }

func admin(g *web.RouterGroup) { g.GET("/b", show) }

func current() (string, error) { return "admin", nil }

func load() config {
	admin, err := current()
	return config{Register: err == nil && admin != ""}
}

func main() {
	r := web.New()
	load()
	Register(r)
	admin(r.Group("/admin"))
	r.Run(":80")
}`,
      ["GET /a list []", "GET /admin/b show []"],
    ],
    [
      "is all suss lists when a function takes something else with a method of the same name",
      "chi",
      `type store struct{}

func (s *store) Get(key string, into any) {}

func migrate(db *store) { db.Get("version", list) }

func read(h http.Header) { h.Get("version") }

type cache interface{ Get(key string, into any) }

func warm(c cache) { c.Get("version", list) }

var steps = []any{migrate, read, warm}

func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	http.ListenAndServe(":80", r)
}`,
      ["GET /a list []"],
    ],
    [
      "isn't in doubt when functions only return it to a name",
      "gin",
      `${REGISTRY}
func build() *web.Engine {
	r := web.New()
	r.GET("/a", list)
	return r
}

func main() {
	registry["other"].Use(auth)
	app := build()
	app.Run(":80")
}`,
      ["GET /a list []"],
    ],
    [
      "isn't in doubt over a type of the project's with the same methods",
      "gin",
      `type cache struct{}

func (c *cache) Use(h web.HandlerFunc)              {}
func (c *cache) GET(key string, h web.HandlerFunc) {}

type server struct{ store *cache }

func (s *server) warm() {
	s.store.Use(auth)
	s.store.GET("/no", show)
}

func main() {
	r := web.New()
	s := &server{store: &cache{}}
	s.warm()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list []"],
    ],
  ]);
});

describe("a Use that may not run", () => {
  reads([
    [
      "is in doubt on the right of &&",
      "gin",
      `func secure(r *web.Engine) bool {
	r.Use(auth)
	return true
}

func main() {
	r := web.New()
	secured := len(os.Args) > 1 && secure(r)
	_ = secured
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "isn't on the routes when its branch ends the program",
      "gin",
      `func main() {
	r := web.New()
	if len(os.Args) > 1 {
		r.Use(auth)
		panic("no arguments")
	}
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list []"],
    ],
    [
      "isn't on a route in another case of the switch, and is in doubt after it",
      "gin",
      `func main() {
	r := web.New()
	switch len(os.Args) {
	case 1:
		r.Use(auth)
	case 2:
		r.GET("/b", show)
	}
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]", "GET /b show []"],
    ],
    [
      "is in doubt when the other arm is empty",
      "gin",
      `func main() {
	r := web.New()
	if len(os.Args) > 1 {
		r.Use(auth)
	} else {
	}
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "is in doubt when one turn of a loop adds it and a later one makes the route",
      "gin",
      `func main() {
	r := web.New()
	for i := 0; i < 2; i++ {
		if i == 0 {
			r.Use(auth)
		} else {
			r.GET("/a", list)
		}
	}
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
    [
      "runs in a loop with no condition",
      "gin",
      `func main() {
	r := web.New()
	for {
		r.Use(auth)
		break
	}
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [auth]"],
    ],
    [
      "is in doubt in a literal called in place that may return first",
      "gin",
      `func main() {
	r := web.New()
	func() {
		if len(os.Args) > 1 {
			return
		}
		r.Use(auth)
	}()
	r.GET("/a", list)
	r.Run(":80")
}`,
      ["GET /a list [maybe auth]"],
    ],
  ]);
});
