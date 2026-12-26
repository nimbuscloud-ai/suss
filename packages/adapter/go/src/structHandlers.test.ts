/**
 * Routers served through a type the project declares: a struct that
 * embeds a handler, one with a `ServeHTTP` of its own, and middleware
 * around a router that is kept somewhere before it is mounted. The
 * router's routes are served under the mount's prefix in all of them.
 */

import { describe } from "vitest";

import { reads } from "./__fixtures__/routeCases.js";

const EMBEDS = `type API struct{ http.Handler }

func NewAPI() *API {
	a := &API{}
	a.Handler = a.routes()
	return a
}

func (a *API) routes() http.Handler {
	r := chi.NewRouter()
	r.Get("/ping", list)
	return r
}
`;

const mounted = (handler: string): string => `func main() {
	r := chi.NewRouter()
	r.Mount("/api", ${handler})
	http.ListenAndServe(":80", r)
}`;

describe("a struct that embeds a handler", () => {
  reads([
    [
      "serves the router its one assignment gives it, under the mount's path",
      "chi",
      `${EMBEDS}
${mounted("NewAPI()")}`,
      ["GET /api/ping list []"],
    ],
    [
      "serves the middleware around that router as well",
      "chi",
      `type API struct{ http.Handler }

func NewAPI() API {
	r := chi.NewRouter()
	r.Get("/ping", list)
	return API{auth(r)}
}

${mounted("NewAPI()")}`,
      ["GET /api/ping list [auth]"],
    ],
    [
      "is read through new and through a struct that embeds it",
      "mux",
      `type Base struct{ http.Handler }

type API struct{ *Base }

func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /ping", list)
	b := new(Base)
	b.Handler = api
	m := http.NewServeMux()
	m.Handle("/api/", http.StripPrefix("/api", &API{Base: b}))
	http.ListenAndServe(":80", m)
}`,
      ["GET /api/ping list []"],
    ],
    [
      "is read through a field set on the struct that embeds its own",
      "mux",
      `type Base struct{ http.Handler }

type API struct{ *Base }

func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /ping", list)
	a := &API{Base: &Base{}}
	a.Handler = api
	m := http.NewServeMux()
	m.Handle("/api/", http.StripPrefix("/api", a))
	http.ListenAndServe(":80", m)
}`,
      ["GET /api/ping list []"],
    ],
    [
      "gives no path when two statements set the field",
      "chi",
      `type API struct{ http.Handler }

func router(path string) http.Handler {
	r := chi.NewRouter()
	r.Get("/ping", list)
	return r
}

func other() http.Handler {
	r := chi.NewRouter()
	r.Get("/pong", show)
	return r
}

func main() {
	a := &API{Handler: router("/a")}
	b := &API{}
	b.Handler = other()
	r := chi.NewRouter()
	r.Mount("/a", a)
	r.Mount("/b", b)
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list []", "GET unread show []"],
    ],
    [
      "gives each router its own path when a constructor is handed two",
      "chi",
      `type API struct{ http.Handler }

func NewAPI(h http.Handler) *API { return &API{h} }

func main() {
	a := chi.NewRouter()
	a.Get("/a", list)
	b := chi.NewRouter()
	b.Get("/b", show)
	r := chi.NewRouter()
	r.Mount("/x", NewAPI(a))
	r.Mount("/y", NewAPI(b))
	http.ListenAndServe(":80", r)
}`,
      ["GET /x/a list [NewAPI(...)?]", "GET /y/b show [NewAPI(...)?]"],
    ],
    [
      "gives no path when a constructor called twice sets the field after building",
      "chi",
      `type API struct{ http.Handler }

func NewAPI(first bool) *API {
	a := chi.NewRouter()
	a.Get("/a", list)
	b := chi.NewRouter()
	b.Get("/b", show)
	api := &API{}
	h := a
	if first {
		h = b
	}
	api.Handler = h
	return api
}

func main() {
	r := chi.NewRouter()
	r.Mount("/x", NewAPI(true))
	r.Mount("/y", NewAPI(false))
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list []", "GET unread show []"],
    ],
    [
      "gives no path when the address of the field is taken",
      "chi",
      `type API struct{ http.Handler }

func set(at *http.Handler, h http.Handler) { *at = h }

func main() {
	api := chi.NewRouter()
	api.Get("/ping", list)
	a := &API{Handler: api}
	set(&a.Handler, api)
	r := chi.NewRouter()
	r.Mount("/api", a)
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
  ]);
});

describe("a struct with a ServeHTTP of its own", () => {
  const api = (body: string): string => `type API struct{ router chi.Router }

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	${body}
}

func NewAPI() *API {
	r := chi.NewRouter()
	r.Get("/ping", list)
	return &API{router: r}
}

${mounted("NewAPI()")}`;

  reads([
    [
      "is read through when it only hands the request on",
      "chi",
      api("a.router.ServeHTTP(w, r)"),
      ["GET /api/ping list []"],
    ],
    [
      "gives the routes no path when it does something first",
      "chi",
      api(`r.URL.Path = "/v2" + r.URL.Path
	a.router.ServeHTTP(w, r)`),
      ["GET unread list [API.ServeHTTP?]"],
    ],
    [
      "gives the routes no path when a method it calls hands the request on",
      "chi",
      `${api(`a.serve(w, r)
	w.WriteHeader(200)`)}

func (a *API) serve(w http.ResponseWriter, r *http.Request) {
	a.router.ServeHTTP(w, r)
}`,
      ["GET unread list [API.ServeHTTP?]"],
    ],
    [
      "gives the routes no path when the router is in a struct it embeds",
      "chi",
      `type base struct{ router chi.Router }

type API struct{ base }

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.router.ServeHTTP(w, r)
}

func main() {
	sub := chi.NewRouter()
	sub.Get("/ping", list)
	r := chi.NewRouter()
	r.Mount("/api", &API{base: base{router: sub}})
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
    [
      "gives the routes no path when a function it calls twice hands the request on",
      "chi",
      `${api(`serve(w, r, a.router)
	serve(w, r, a.router)`)}

func serve(w http.ResponseWriter, r *http.Request, h http.Handler) {
	h.ServeHTTP(w, r)
}`,
      ["GET unread list [API.ServeHTTP?]"],
    ],
  ]);
});

describe("a router that may be the one a mount serves", () => {
  const routes = `	sub := chi.NewRouter()
	sub.Get("/ping", list)
	r := chi.NewRouter()`;

  reads([
    [
      "has middleware that may not run when a loop wraps it",
      "chi",
      `func main() {
${routes}
	var h http.Handler = sub
	for i := 0; i < 2; i++ {
		h = auth(h)
	}
	r.Mount("/api", h)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/ping list [maybe auth]"],
    ],
    [
      "has middleware suss can't list when a loop picks what wraps it",
      "chi",
      `var around []func(http.Handler) http.Handler

func main() {
${routes}
	var h http.Handler = sub
	for _, add := range around {
		h = add(h)
	}
	r.Mount("/api", h)
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/ping list [r.Mount(...)? maybe add?]"],
    ],
    [
      "has no path when a function assigns it to a server it was handed",
      "chi",
      `func serve(srv *http.Server, h http.Handler) {
	srv.Handler = h
	srv.ListenAndServe()
}

var kept = map[string]http.Handler{}

func main() {
${routes}
	serve(&http.Server{}, sub)
	r.Mount("/api", kept["x"])
	http.ListenAndServe(":81", r)
}`,
      ["GET /ping list []"],
    ],
    [
      "has no path in a map its struct picks from",
      "chi",
      `type API struct{ routers map[string]http.Handler }

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	a.routers[r.Host].ServeHTTP(w, r)
}

func main() {
${routes}
	a := &API{routers: map[string]http.Handler{}}
	a.routers["x"] = sub
	r.Mount("/api", a)
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
    [
      "has no path when it is in a struct kept in a map",
      "chi",
      `type API struct{ router chi.Router }

func (a *API) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("a", "b")
	a.router.ServeHTTP(w, r)
}

var apis = map[string]*API{}

func add(name string, router chi.Router) { apis[name] = &API{router: router} }

func main() {
${routes}
	add("x", sub)
	r.Mount("/api", apis["x"])
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [API.ServeHTTP?]"],
    ],
    [
      "has no path in a struct whose embedded struct serves it",
      "chi",
      `type base struct{ router chi.Router }

func (b *base) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("a", "b")
	b.router.ServeHTTP(w, r)
}

type API struct{ *base }

var apis = map[string]*API{}

func main() {
${routes}
	apis["x"] = &API{&base{sub}}
	r.Mount("/api", apis["x"])
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
    [
      "has no path in a field typed as an interface that embeds a handler",
      "chi",
      `type Service interface {
	http.Handler
	Get(key string) string
}

type service struct{ *chi.Mux }

func (s service) Get(key string) string { return key }

type server struct{ services []Service }

func (s *server) add(one Service) { s.services = append(s.services, one) }

func main() {
${routes}
	s := &server{}
	s.add(service{sub})
	for _, one := range s.services {
		r.Mount("/api", one)
	}
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
    [
      "is read through a type the function itself declares",
      "chi",
      `func main() {
	type API struct{ http.Handler }
${routes}
	r.Mount("/api", &API{Handler: sub})
	http.ListenAndServe(":80", r)
}`,
      ["GET /api/ping list []"],
    ],
  ]);
});

describe("a router that goes through something else before it is mounted", () => {
  const kept = (program: string): string => `func api() http.Handler {
	r := chi.NewRouter()
	r.Get("/ping", list)
	return ${program}
}
`;

  reads([
    [
      "has no path when it is in middleware kept in a map",
      "chi",
      `${kept("auth(r)")}
func main() {
	all := map[string]http.Handler{"/api": api()}
	r := chi.NewRouter()
	for path, h := range all {
		r.Mount(path, h)
	}
	http.ListenAndServe(":80", r)
}`,
      ["GET unread list [r.Mount(...)?]"],
    ],
    [
      "has no path when a function literal hands requests to it",
      "mux",
      `func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /ping", list)
	m := http.NewServeMux()
	m.Handle("/api/", http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		r.URL.Path = "/ping"
		api.ServeHTTP(w, r)
	}))
	http.ListenAndServe(":80", m)
}`,
      ["* /api/* Handle []", "GET unread list [main?]"],
    ],
  ]);
});
