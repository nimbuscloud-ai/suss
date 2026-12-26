/**
 * Routes a function registers for some of its callers and not for
 * others, going by what each one passes it.
 */

import { describe, expect, it } from "vitest";

import { reads } from "./__fixtures__/routeCases.js";
import { routesSaid, unitsOver } from "./__fixtures__/routePacks.js";

import type { RouteCase } from "./__fixtures__/routeCases.js";

const DECLARED = `const (
	Reads  = 1
	Writes = 2
)

var debug = false

var verbose bool

func init() {
	settle(&debug)
	settle(&verbose)
}

type Options struct{ Writable bool }

func (o *Options) settle() { o.Writable = os.Getenv("OPEN") != "" }

func settle(writable *bool) { *writable = os.Getenv("OPEN") != "" }`;

/** A program that calls `resource` in turn with each list of arguments after the router. */
const calling = (declared: string, ...passed: readonly string[]): string =>
  `${DECLARED}

${declared}

func main() {
	r := chi.NewRouter()
${passed.map((one) => `\tresource(r, ${one})`).join("\n")}
	http.ListenAndServe(":80", r)
}`;

/** `resource` with one more parameter and this body, called for `/a` with the first value and for `/b` with the second. */
const twice = (
  parameter: string,
  body: string,
  [first, second]: readonly [string, string],
): string =>
  calling(
    `func resource(r chi.Router, at string, ${parameter}) {
	${body}
}`,
    `"/a", ${first}`,
    `"/b", ${second}`,
  );

const GET_A = "GET /a list []";
const GET_B = "GET /b list []";
const POST_A = "POST /a show []";
const POST_B = "POST /b show []";

const LIST = "r.Get(at, list)";
const CREATE = "r.Post(at, show)";

/** A body that lists both routes for `/b` and leaves `POST /a` out. */
const onlyForB = (
  layout: string,
  parameter: string,
  body: string,
  passed: readonly [string, string],
): RouteCase => [
  layout,
  "chi",
  twice(parameter, body, passed),
  [GET_A, GET_B, POST_B],
];

/** A body suss can't settle, so both callers keep both routes. */
const forBoth = (
  layout: string,
  parameter: string,
  body: string,
  passed: readonly [string, string],
): RouteCase => [
  layout,
  "chi",
  twice(parameter, body, passed),
  [GET_A, GET_B, POST_A, POST_B],
];

describe("a route under a condition on what the caller passes", () => {
  reads([
    onlyForB(
      "leaves out the one under an if",
      "writable bool",
      `${LIST}; if writable { ${CREATE} }`,
      ["false", "true"],
    ),
    onlyForB(
      "reads a negated condition",
      "readOnly bool",
      `${LIST}; if !readOnly { ${CREATE} }`,
      ["true", "false"],
    ),
    onlyForB(
      "reads an else",
      "readOnly bool",
      `${LIST}; if readOnly { _ = at } else { ${CREATE} }`,
      ["true", "false"],
    ),
    onlyForB(
      "reads an else if",
      "mode string",
      `${LIST}; if mode == "none" { _ = at } else if mode == "write" { ${CREATE} }`,
      ['"read"', '"write"'],
    ),
    onlyForB(
      "reads a string the caller passes",
      "mode string",
      `${LIST}; if mode != "" { ${CREATE} }`,
      ['""', '"write"'],
    ),
    onlyForB(
      "reads a handler that is nil",
      "create http.HandlerFunc",
      `${LIST}; if create != nil { r.Post(at, create) }`,
      ["nil", "show"],
    ),
    onlyForB(
      "reads a number with a comparison and an or",
      "level int",
      `${LIST}; if level > 2 || level == 1 { ${CREATE} }`,
      ["0", "3"],
    ),
    onlyForB(
      "reads an and whose other side doesn't settle",
      "writable bool",
      `${LIST}; if os.Getenv("OPEN") != "" && writable { ${CREATE} }`,
      ["false", "true"],
    ),
    onlyForB(
      "reads a return before the route",
      "writable bool",
      `${LIST}; if !writable { return }; ${CREATE}`,
      ["false", "true"],
    ),
    onlyForB(
      "reads a case of a switch",
      "mode string",
      `${LIST}; switch mode { case "write", "all": ${CREATE}; case "read": _ = at }`,
      ['"read"', '"all"'],
    ),
    onlyForB(
      "reads the default of a switch",
      "mode string",
      `${LIST}; switch mode { case "read": _ = at; default: ${CREATE} }`,
      ['"read"', '"write"'],
    ),
    onlyForB(
      "reads a switch without a value",
      "level int",
      `${LIST}; switch { case level < 1: _ = at; case level < 5: ${CREATE} }`,
      ["0", "2"],
    ),
    onlyForB(
      "reads a switch that returns before the route",
      "mode string",
      `${LIST}; switch mode { case "read": return; case "write": _ = at }; ${CREATE}`,
      ['"read"', '"write"'],
    ),
    onlyForB(
      "reads a return under two conditions",
      "level int",
      `${LIST}; if level < 2 { if level > -1 { return } }; ${CREATE}`,
      ["1", "2"],
    ),
    onlyForB(
      "reads a return in an else if",
      "level int",
      `${LIST}; if level > 1 { _ = at } else if level > 0 { return }; ${CREATE}`,
      ["1", "2"],
    ),
    onlyForB(
      "reads the length of a list",
      "extra []http.HandlerFunc",
      `${LIST}; if len(extra) > 0 { ${CREATE} }`,
      ["[]http.HandlerFunc{}", "[]http.HandlerFunc{show}"],
    ),
    onlyForB(
      "reads a local name set from the parameter",
      "readOnly bool",
      `${LIST}; writable := !readOnly; if writable { ${CREATE} }`,
      ["true", "false"],
    ),
    onlyForB(
      "reads a field of a struct",
      "options Options",
      `${LIST}; if options.Writable { ${CREATE} }`,
      ["Options{Writable: false}", "Options{Writable: true}"],
    ),
    onlyForB(
      "reads a field the caller leaves out",
      "options *Options",
      `${LIST}; if options.Writable { ${CREATE} }`,
      ["&Options{}", "&Options{Writable: true}"],
    ),
    onlyForB(
      "reads a constant",
      "mode int",
      `${LIST}; if mode == Writes { ${CREATE} }`,
      ["Reads", "Writes"],
    ),
  ]);
});

describe("a function that hands the value on", () => {
  const RESOURCE = `func resource(r chi.Router, at string, writable bool) {
	r.Get(at, list)
	if writable {
		r.Post(at, show)
	}
}`;
  const INNER = `func inner(r chi.Router, at string, readOnly bool) {
	r.Get(at, list)
	if !readOnly {
		r.Post(at, show)
	}
}`;

  reads([
    [
      "reads the value through a second function",
      "chi",
      calling(
        `${INNER}

func resource(r chi.Router, at string, writable bool) { inner(r, at, !writable) }`,
        '"/a", false',
        '"/b", true',
      ),
      [GET_A, GET_B, POST_B],
    ],
    [
      "leaves out a call to the second function",
      "chi",
      calling(
        `func more(r chi.Router, at string) { r.Post(at, show) }

func resource(r chi.Router, at string, writable bool) {
	r.Get(at, list)
	if writable {
		more(r, at)
	}
}`,
        '"/a", false',
        '"/b", true',
      ),
      [GET_A, GET_B, POST_B],
    ],
    [
      "reads a condition inside the function a scope is given",
      "chi",
      calling(
        `func resource(r chi.Router, at string, writable bool) {
	r.Route(at, func(r chi.Router) {
		r.Get("/", list)
		if writable {
			r.Post("/", show)
		}
	})
}`,
        '"/a", false',
        '"/b", true',
      ),
      ["GET /a/ list []", "GET /b/ list []", "POST /b/ show []"],
    ],
    [
      "leaves out a scope and a mounted router with everything under it",
      "chi",
      calling(
        `func resource(r chi.Router, at string, writable bool) {
	r.Get(at, list)
	if writable {
		r.Route(at+"/admin", func(r chi.Router) { r.Post("/", show) })
		sub := chi.NewRouter()
		sub.Put("/", show)
		r.Mount(at+"/sub", sub)
	}
}`,
        '"/a", false',
        '"/b", true',
      ),
      [GET_A, GET_B, "POST /b/admin/ show []", "PUT /b/sub/ show []"],
    ],
    [
      "reads a field of the value a method is called on",
      "chi",
      `type API struct{ writable bool }

func (a *API) register(r chi.Router, at string) {
	r.Get(at, list)
	if a.writable {
		r.Post(at, show)
	}
}

func main() {
	r := chi.NewRouter()
	(&API{writable: false}).register(r, "/a")
	open := &API{writable: true}
	open.register(r, "/b")
	http.ListenAndServe(":80", r)
}`,
      [GET_A, GET_B, POST_B],
    ],
    [
      "keeps every route of a function that calls itself",
      "chi",
      calling(
        `func resource(r chi.Router, at string, writable bool) {
	if !writable {
		r.Get(at, list)
		return
	}
	r.Post(at, show)
	resource(r, at, false)
}`,
        '"/a", false',
        '"/b", true',
      ),
      ["? unread list []", "? unread show []", GET_A, GET_B, POST_A, POST_B],
    ],
    [
      "keeps every route of two functions that call each other",
      "chi",
      `func evens(r chi.Router, at string, n int) {
	if n == 0 {
		r.Get(at, list)
		return
	}
	odds(r, at, n-1)
}

func odds(r chi.Router, at string, n int) {
	if n == 1 {
		r.Post(at, show)
	}
	evens(r, at, n-1)
}

func main() {
	r := chi.NewRouter()
	evens(r, "/a", 6)
	http.ListenAndServe(":80", r)
}`,
      ["? unread list []", "? unread show []", GET_A, POST_A],
    ],
    [
      "keeps both routes when a loop passes a different value each time",
      "chi",
      `${RESOURCE}

func main() {
	r := chi.NewRouter()
	for _, writable := range []bool{false, true} {
		resource(r, "/a", writable)
	}
	http.ListenAndServe(":80", r)
}`,
      [GET_A, POST_A],
    ],
  ]);
});

describe("a function that calls itself by another name", () => {
  it("keeps the route that only the second turn registers", async () => {
    const units = await unitsOver(
      "chi",
      `func resource(r chi.Router, at string, writable bool) {
	if writable {
		r.Post(at, show)
		return
	}
	again := resource
	again(r, at, true)
}

func main() {
	r := chi.NewRouter()
	resource(r, "/a", false)
	http.ListenAndServe(":80", r)
}`,
    );
    expect(routesSaid(units)).toContain(POST_A);
  });
});

describe("a call that passes every parameter with another call", () => {
  it("keeps the route, since suss doesn't read which value is which", async () => {
    const units = await unitsOver(
      "chi",
      `func resource(at string, writable bool) http.Handler {
	r := chi.NewRouter()
	if writable {
		r.Post(at, show)
	}
	return r
}

func closed() (string, bool) { return "/a", false }

func main() {
	r := chi.NewRouter()
	r.Mount("/b", resource(closed()))
	http.ListenAndServe(":80", r)
}`,
    );
    expect(units.routes).toHaveLength(1);
  });
});

describe("a router built for each caller", () => {
  reads([
    [
      "leaves the route out where the caller that passed false mounts it",
      "chi",
      `func resource(writable bool) http.Handler {
	r := chi.NewRouter()
	r.Get("/", list)
	if writable {
		r.Post("/", show)
	}
	return r
}

func main() {
	r := chi.NewRouter()
	open := resource(true)
	r.Mount("/a", resource(false))
	r.Mount("/b", open)
	http.ListenAndServe(":80", r)
}`,
      ["GET /a/ list []", "GET /b/ list []", "POST /b/ show []"],
    ],
    [
      "lists nothing for a mounted router that gets no route",
      "chi",
      `func writes(writable bool) http.Handler {
	r := chi.NewRouter()
	if writable {
		r.Post("/", show)
	}
	return r
}

func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	r.Mount("/b", writes(false))
	http.ListenAndServe(":80", r)
}`,
      [GET_A],
    ],
    [
      "tells the callers apart on a ServeMux",
      "mux",
      `func resource(writable bool) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /", list)
	if writable {
		mux.HandleFunc("POST /", show)
	}
	return mux
}

func main() {
	mux := http.NewServeMux()
	mux.Handle("/a/", http.StripPrefix("/a", resource(false)))
	mux.Handle("/b/", http.StripPrefix("/b", resource(true)))
	http.ListenAndServe(":80", mux)
}`,
      ["GET /a/* list []", "GET /b/* list []", "POST /b/* show []"],
    ],
  ]);
});

describe("middleware under a condition on what the caller passes", () => {
  reads([
    [
      "isn't around the routes of the caller that turns it off",
      "chi",
      twice(
        "private bool",
        `r.Route(at, func(r chi.Router) { if private { r.Use(auth) }; r.Get("/", list) })`,
        ["false", "true"],
      ),
      ["GET /a/ list []", "GET /b/ list [r.Use(...)?]"],
    ],
  ]);
});

describe("a condition on a constant", () => {
  const under = (constants: string): string => `${constants}

func main() {
	r := chi.NewRouter()
	r.Get("/a", list)
	if tracing {
		r.Post("/a", show)
	}
	http.ListenAndServe(":80", r)
}`;

  reads([
    [
      "leaves out the route when it's false",
      "chi",
      under("const tracing = false"),
      [GET_A],
    ],
    [
      "keeps the route when two builds set it differently",
      "chi",
      under("const tracing = false\n\nconst tracing = true"),
      [GET_A, POST_A],
    ],
  ]);
});

describe("a condition that may go both ways", () => {
  reads([
    forBoth(
      "keeps a route when the return before it may not run",
      "writable bool",
      `${LIST}; if !writable { if os.Getenv("OPEN") == "" { return } }; ${CREATE}`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route when the caller passes a default",
      "mode string",
      `${LIST}; if mode == "write" { ${CREATE} }`,
      ['cmp.Or(os.Getenv("MODE"), "read")', '"write"'],
    ),
    forBoth(
      "keeps a route when the caller passes something unread",
      "writable bool",
      `${LIST}; if writable { ${CREATE} }`,
      ['os.Getenv("A") != ""', 'os.Getenv("B") != ""'],
    ),
    forBoth(
      "keeps a route when the function sets the parameter first",
      "writable bool",
      `${LIST}; if os.Getenv("OPEN") != "" { writable = true }; if writable { ${CREATE} }`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route when the function hands on the parameter's address",
      "writable bool",
      `${LIST}; settle(&writable); if writable { ${CREATE} }`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route when the function sets a field first",
      "options Options",
      `${LIST}; options.Writable = os.Getenv("OPEN") != ""; if options.Writable { ${CREATE} }`,
      ["Options{}", "Options{Writable: true}"],
    ),
    forBoth(
      "keeps a route when a method may set a field first",
      "options *Options",
      `${LIST}; options.settle(); if options.Writable { ${CREATE} }`,
      ["&Options{}", "&Options{Writable: true}"],
    ),
    forBoth(
      "keeps a route when a flag that isn't passed may turn it on",
      "writable bool",
      `${LIST}; if writable || debug { ${CREATE} }`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route when a flag declared without a value may turn it on",
      "writable bool",
      `${LIST}; if writable || verbose { ${CREATE} }`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route when the caller passes a flag another function may set",
      "writable bool",
      `${LIST}; if writable { ${CREATE} }`,
      ["debug", "verbose"],
    ),
    forBoth(
      "keeps a route after a clause that only leaves its switch",
      "mode string",
      `${LIST}; switch mode { case "read": if at != "" { break }; return }; ${CREATE}`,
      ['"read"', '"write"'],
    ),
    forBoth(
      "keeps a route a loop registers for one of its items",
      "writable bool",
      `${LIST}; for _, one := range []string{"x", "y"} { if one == "y" && !writable { continue }; ${CREATE} }`,
      ["false", "true"],
    ),
    forBoth(
      "keeps a route a clause may fall through to",
      "mode string",
      `${LIST}; switch mode { case "read": fallthrough; case "write": ${CREATE} }`,
      ['"read"', '"write"'],
    ),
  ]);
});
