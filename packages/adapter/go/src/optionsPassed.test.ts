/**
 * A function that takes its router and its base path in an options
 * struct, and builds a router when it isn't given one. Code generated
 * from an OpenAPI spec registers its routes this way, with three helpers
 * that each fill the struct for it. A program usually calls one of them,
 * and what the other two pass is never served.
 */

import { describe } from "vitest";

import { reads } from "./__fixtures__/routeCases.js";

const WITH_OPTIONS = `func HandlerWithOptions(options ChiServerOptions) http.Handler {
	r := options.BaseRouter
	if r == nil {
		r = chi.NewRouter()
	}
	r.Group(func(r chi.Router) {
		r.Get(options.BaseURL+"/items", list)
	})
	r.Group(func(r chi.Router) {
		r.Post(options.BaseURL+"/items", show)
	})
	return r
}`;

const OPTIONS = `type ChiServerOptions struct {
	BaseURL    string
	BaseRouter chi.Router
}`;

const GENERATED = `${OPTIONS}

func Handler() http.Handler {
	return HandlerWithOptions(ChiServerOptions{})
}

func HandlerFromMux(r chi.Router) http.Handler {
	return HandlerWithOptions(ChiServerOptions{BaseRouter: r})
}

func HandlerFromMuxWithBaseURL(r chi.Router, baseURL string) http.Handler {
	return HandlerWithOptions(ChiServerOptions{BaseURL: baseURL, BaseRouter: r})
}

${WITH_OPTIONS}`;

const program = (declared: string, body: string): string => `${declared}

func main() {
	root := chi.NewRouter()
	${body.split("; ").join("\n\t")}
	http.ListenAndServe(":80", root)
}`;

const both = (at: string): string[] => [
  `GET ${at}/items list []`,
  `POST ${at}/items show []`,
];

describe("the server oapi-codegen generates", () => {
  reads([
    [
      "lists each route once when it is given a router and a base",
      "chi",
      program(
        GENERATED,
        'HandlerWithOptions(ChiServerOptions{BaseRouter: root, BaseURL: "/v1"})',
      ),
      both("/v1"),
    ],
    [
      "doesn't take http.Handler for a call to the generated Handler",
      "chi",
      program(
        GENERATED,
        'up := http.Handler(http.HandlerFunc(show)); log.Println(up); HandlerWithOptions(ChiServerOptions{BaseRouter: root, BaseURL: "/v1"})',
      ),
      both("/v1"),
    ],
    [
      "serves its routes at the front when no base is given",
      "chi",
      program(
        GENERATED,
        "HandlerWithOptions(ChiServerOptions{BaseRouter: root})",
      ),
      both(""),
    ],
    [
      "puts the routes under the mount when it builds the router itself",
      "chi",
      program(GENERATED, 'root.Mount("/api", Handler())'),
      both("/api"),
    ],
    [
      "builds the router when it is given nil",
      "chi",
      program(
        GENERATED,
        'root.Mount("/api", HandlerWithOptions(ChiServerOptions{BaseRouter: nil}))',
      ),
      both("/api"),
    ],
    [
      "follows the router through the helper that takes one",
      "chi",
      program(
        GENERATED,
        'api := chi.NewRouter(); HandlerFromMux(api); root.Mount("/api", api)',
      ),
      both("/api"),
    ],
    [
      "follows the router and the base through the helper that takes both",
      "chi",
      program(GENERATED, 'HandlerFromMuxWithBaseURL(root, "/v3")'),
      both("/v3"),
    ],
    [
      "reads the options out of a variable, given or left empty",
      "chi",
      program(
        GENERATED,
        'var o ChiServerOptions; root.Mount("/api", HandlerWithOptions(o))',
      ),
      both("/api"),
    ],
    [
      "gives the routes to each router one helper builds",
      "chi",
      `${OPTIONS}

${WITH_OPTIONS}

func build(root chi.Router, at string) {
	api := chi.NewRouter()
	HandlerWithOptions(ChiServerOptions{BaseRouter: api})
	root.Mount(at, api)
}

func main() {
	root := chi.NewRouter()
	build(root, "/a")
	build(root, "/b")
	http.ListenAndServe(":80", root)
}`,
      [
        "GET /a/items list []",
        "GET /b/items list []",
        "POST /a/items show []",
        "POST /b/items show []",
      ],
    ],
    [
      "reads the one for net/http the same way",
      "mux",
      `type StdHTTPServerOptions struct {
	BaseURL    string
	BaseRouter *http.ServeMux
}

func HandlerFromMux(m *http.ServeMux) http.Handler {
	return HandlerWithOptions(StdHTTPServerOptions{BaseRouter: m})
}

func HandlerWithOptions(options StdHTTPServerOptions) http.Handler {
	m := options.BaseRouter
	if m == nil {
		m = http.NewServeMux()
	}
	m.HandleFunc("GET "+options.BaseURL+"/items", list)
	return m
}

func main() {
	root := http.NewServeMux()
	HandlerWithOptions(StdHTTPServerOptions{BaseRouter: root, BaseURL: "/v1"})
	http.ListenAndServe(":80", root)
}`,
      ["GET /v1/items list []"],
    ],
  ]);
});

const BASE_ONLY = `type Options struct {
	Base   string
	Router chi.Router
}

func With(o Options) { o.Router.Get(o.Base+"/items", list) }`;

/** A function that checks its router for nil in the way given. */
const checking = (
  check: string,
): string => `type Options struct{ Router chi.Router }

func With(o Options) http.Handler {
	r := o.Router
	${check}
	r.Get("/items", list)
	return r
}`;

describe("other ways to check the router for nil", () => {
  reads([
    [
      "reads nil written first",
      "chi",
      program(
        checking("if nil == r { r = chi.NewRouter() }"),
        'With(Options{Router: root}); root.Mount("/api", With(Options{}))',
      ),
      ["GET /api/items list []", "GET /items list []"],
    ],
    [
      "reads the else for a call that passes a router",
      "chi",
      program(
        checking(
          "if r == nil { r = chi.NewRouter() } else { r = r.With(auth) }",
        ),
        "With(Options{Router: root})",
      ),
      ["GET /items list [auth]"],
    ],
    [
      "reads the else of a check for a router that isn't nil",
      "chi",
      program(
        checking(
          "if r != nil { r = r.With(auth) } else { r = chi.NewRouter() }",
        ),
        'root.Mount("/api", With(Options{}))',
      ),
      ["GET /api/items list []"],
    ],
    [
      "gives each call its middleware when both branches set the router",
      "chi",
      program(
        checking(
          "if r != nil { r = r.With(auth) } else { r = chi.NewRouter() }",
        ),
        'With(Options{Router: root}); root.Mount("/api", With(Options{}))',
      ),
      ["GET /api/items list []", "GET /items list [auth]"],
    ],
  ]);
});

describe("a mount of a router that may be the one it is on", () => {
  const returned = `${checking("if r == nil { r = chi.NewRouter() }").replace("http.Handler", "chi.Router")}

func sub() chi.Router {
	r := chi.NewRouter()
	With(Options{Router: r})
	r.Mount("/m", With(Options{}))
	return r
}`;

  reads([
    [
      "leaves out the router the mount is on, in the function that builds it",
      "chi",
      program(returned, 'root.Mount("/s", sub())'),
      ["GET /s/items list []", "GET /s/m/items list []"],
    ],
    [
      "reads a router that is only mounted on itself as mounted nowhere",
      "chi",
      program("", 'root.Get("/items", list); root.Mount("/m", root)').replace(
        "http.ListenAndServe",
        "log.Println",
      ),
      ["? unread list []"],
    ],
  ]);
});

describe("a name that every branch sets", () => {
  const setIn = (branches: string): string =>
    program(
      "",
      `api := chi.NewRouter(); root.Mount("/api", api); on := root; ${branches}; on.Get("/items", list)`,
    );
  const many = (n: number): string => `if len(os.Args) > ${n}`;

  reads([
    [
      "has nothing left from before the if when it ends in an else",
      "chi",
      setIn(
        `${many(2)} { on = api } else ${many(1)} { on = api } else { on = api }`,
      ),
      ["GET /api/items list []"],
    ],
    [
      "may still be what it was when an else if has no else",
      "chi",
      setIn(`${many(2)} { on = api } else ${many(1)} { on = api }`),
      ["GET /api/items list []", "GET /items list []"],
    ],
    [
      "may still be what it was when the if is in a branch",
      "chi",
      setIn(`${many(1)} { ${many(2)} { on = api } else { on = api } }`),
      ["GET /api/items list []", "GET /items list []"],
    ],
    [
      "may still be what it was when one branch leaves it",
      "chi",
      setIn(`${many(1)} { on = api } else { log.Println(on) }`),
      ["GET /api/items list []", "GET /items list []"],
    ],
  ]);
});

describe("a name read in an else", () => {
  const startsAtRoot = (branches: string): string =>
    program(
      "",
      `api := chi.NewRouter(); root.Mount("/api", api); var on chi.Router = root;${branches}; on.Get("/items", list)`,
    );
  const either = ["GET /api/items list []", "GET /items list [auth]"];

  reads([
    [
      "isn't what the other branch sets it to",
      "chi",
      startsAtRoot(
        "if len(os.Args) > 1 { on = api } else { on = on.With(auth) }",
      ),
      either,
    ],
    [
      "isn't what a branch before an else if sets it to",
      "chi",
      startsAtRoot(
        "if len(os.Args) > 2 { on = api } else if len(os.Args) > 1 { on = on.With(auth) } else { on = api }",
      ),
      either,
    ],
    [
      "is what an if before it set it to",
      "chi",
      startsAtRoot(
        "if len(os.Args) > 2 { on = api } else { log.Println() }; if len(os.Args) > 1 { log.Println() } else { on = on.With(auth) }",
      ),
      [
        "GET /api/items list []",
        "GET /api/items list [auth]",
        "GET /items list []",
        "GET /items list [auth]",
      ],
    ],
    [
      "gives a mounted router none of the middleware of the one it is on",
      "chi",
      program(
        checking(
          "if r == nil { r = chi.NewRouter() } else { r = r.With(auth) }",
        ),
        'root.Mount("/api", With(Options{})); With(Options{Router: root})',
      ),
      either,
    ],
  ]);
});

describe("options that calls fill in different ways", () => {
  reads([
    [
      "gives no path when a variable calls the function too",
      "chi",
      program(
        BASE_ONLY,
        'add := With; add(Options{Router: root, Base: "/v2"}); With(Options{Router: root, Base: "/v3"})',
      ),
      ["? unread list []", "? unread list []", "GET unread list []"],
    ],
    [
      "serves the route when only a variable calls the function",
      "chi",
      program(BASE_ONLY, "add := With; add(Options{Router: root})"),
      ["GET /items list []"],
    ],
    [
      "gives no path when the variable goes to a call suss can't follow",
      "chi",
      program(
        BASE_ONLY,
        "add := With; add(Options{Router: root}); log.Println(add)",
      ),
      ["? unread list []", "GET unread list []"],
    ],
    [
      "gives no path when a variable's call has its base set later",
      "chi",
      program(
        BASE_ONLY,
        'With(Options{Router: root}); add := With; o := Options{Router: root}; o.Base = "/v9"; add(o)',
      ),
      ["? unread list []", "? unread list []", "GET unread list []"],
    ],
    [
      "lists the route in the options beside the ones on the same group",
      "gin",
      `type Options struct {
	Base   string
	Router web.IRouter
}

func With(o Options) { o.Router.GET(o.Base+"/items", list) }

func under(r web.IRouter, at string) *web.RouterGroup {
	own := r.Group("/" + at)
	return own
}

func register(r *web.RouterGroup) {
	With(Options{Router: r})
	r.GET("/own", show)
}

func main() {
	root := web.New()
	register(under(root, "a"))
	register(under(root, "b"))
	root.Run(":80")
}`,
      [
        "GET /a/own show []",
        "GET /b/own show []",
        "GET unread list []",
        "GET unread list []",
      ],
    ],
    [
      "gives no path when a variable calls the method too",
      "chi",
      program(
        `${BASE_ONLY.replace("func With", "type API struct{}\n\nfunc (a *API) With")}`,
        'a := &API{}; add := a.With; add(Options{Router: root, Base: "/v2"}); a.With(Options{Router: root, Base: "/v3"})',
      ),
      ["GET unread list []"],
    ],
    [
      "gives no path for options read out of a list",
      "chi",
      program(
        BASE_ONLY,
        'for _, o := range []Options{{Router: root, Base: "/a"}, {Router: root, Base: "/b"}} { With(o) }',
      ),
      ["GET unread list []"],
    ],
    [
      "leaves out what an exported function passes when nothing calls it",
      "chi",
      program(
        `${BASE_ONLY}\n\nfunc Setup(r chi.Router) { With(Options{Router: r, Base: "/v1"}) }`,
        'With(Options{Router: root, Base: "/v2"})',
      ),
      ["GET /v2/items list []"],
    ],
    [
      "gives both routers their route when a helper that nothing calls passes another",
      "chi",
      `${checking("if r == nil { r = chi.NewRouter() }")}

func unused(r chi.Router) { With(Options{Router: r}) }

func build(root chi.Router, at string) {
	api := chi.NewRouter()
	With(Options{Router: api})
	root.Mount(at, api)
}

func main() {
	root := chi.NewRouter()
	build(root, "/a")
	build(root, "/b")
	http.ListenAndServe(":80", root)
}`,
      ["GET /a/items list []", "GET /b/items list []"],
    ],
    [
      "lists a route once when a helper that nothing calls registers it too",
      "chi",
      program(
        `${BASE_ONLY}

func unused(r chi.Router) { With(Options{Router: r}) }

func routes() func(chi.Router) { return func(r chi.Router) { With(Options{Router: r, Base: "/v"}) } }

func later() func(chi.Router) { return func(r chi.Router) { r.Use(auth) } }`,
        "routes()(root); add := later(); add(root)",
      ),
      ["GET /v/items list []"],
    ],
    [
      "gives no path when one call sets the base and another leaves it out",
      "chi",
      program(
        BASE_ONLY,
        'api := chi.NewRouter(); With(Options{Router: root, Base: "/v1"}); With(Options{Router: api}); root.Mount("/api", api)',
      ),
      ["? unread list []", "? unread list []"],
    ],
    [
      "gives each router its route when they agree on the base",
      "chi",
      program(
        `${OPTIONS}

func With(o ChiServerOptions) http.Handler {
	r := o.BaseRouter
	if r == nil {
		r = chi.NewRouter()
	}
	r.Get("/items", list)
	return r
}`,
        'With(ChiServerOptions{BaseRouter: root}); root.Mount("/api", With(ChiServerOptions{}))',
      ),
      ["GET /api/items list []", "GET /items list []"],
    ],
    [
      "reads a base that a statement sets after the struct is written",
      "chi",
      program(
        BASE_ONLY.replace("o Options", "o *Options"),
        'o := &Options{Router: root}; o.Base = "/late"; With(o)',
      ),
      ["GET /late/items list []"],
    ],
    [
      "gives no path when a branch may set the base",
      "chi",
      program(
        BASE_ONLY,
        'o := Options{Router: root}; if len(os.Args) > 1 { o.Base = "/v2" }; With(o); With(Options{Router: root, Base: "/v3"})',
      ),
      ["? unread list []", "? unread list []"],
    ],
    [
      "gives no path to either call when one of them is in a loop",
      "chi",
      program(
        BASE_ONLY,
        'for _, at := range []string{"/a", "/b"} { With(Options{Router: root, Base: at}) }; With(Options{Router: root, Base: "/c"})',
      ),
      ["? unread list []", "? unread list []", "? unread list []"],
    ],
    [
      "gives no path when a loop passes another base each time",
      "chi",
      `${BASE_ONLY}

func main() {
	root := chi.NewRouter()
	for _, at := range []string{"/a", "/b"} {
		With(Options{Router: root, Base: at})
	}
	http.ListenAndServe(":80", root)
}`,
      ["? unread list []"],
    ],
    [
      "gives no path when the function falls back to a base of its own",
      "chi",
      program(
        `type Options struct {
	Base   string
	Router chi.Router
}

func With(o Options) {
	base := o.Base
	if base == "" {
		base = "/default"
	}
	o.Router.Get(base+"/items", list)
}`,
        "With(Options{Router: root})",
      ),
      ["? unread list []"],
    ],
  ]);
});
