import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { middlewareSaid } from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";
import { PLACE_LIMIT } from "./routerPlaces.js";

import type { ServesRole } from "@suss/extractor";
import type { GoRoutePack, GoRouteUnits } from "./discovery.js";

afterAll(removePackProjects);

const HANDLE: ServesRole = {
  role: "serves",
  methods: { inPath: { unstated: ["*"] } },
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

const MUX: GoRoutePack = {
  name: "made-up-mux",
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
        loops: [],
        roles: { Handle: HANDLE, HandleFunc: HANDLE },
      },
      pathSyntax: "serveMux",
      handlerPasses: { importedFrom: ["net/http"], named: ["HandlerFunc"] },
      stripsPrefix: {
        importedFrom: ["net/http"],
        named: ["StripPrefix"],
        prefix: { at: 0 },
        handler: { at: 1 },
      },
      servedThrough: "ServeHTTP",
      wrapperForm: "takesNext",
    },
  ],
};

const COMMON = `package main

import "net/http"

func list(w http.ResponseWriter, r *http.Request) {}

func show(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

func logged(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

type cors struct{}

func (c *cors) wrap(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}
`;

const IMPORTS = `package main

import (
	"os"

	"example.com/gzip"
	"net/http"
)

var _ = os.Getenv
var _ = gzip.Handler
`;

async function served(
  source: string,
  files: Record<string, string> = {},
): Promise<GoRouteUnits> {
  const at = await packProject({
    "common.go": COMMON,
    "main.go": `${IMPORTS}\n${source}`,
    ...files,
  });
  return goRouteUnits(at.files(), [MUX], at.db);
}

/** Each route as `METHOD path handler [wrappers]`, marked when it is test code. */
function said({ routes }: GoRouteUnits): string[] {
  return routes.map(({ structure, fn, inTests }) => {
    const semantics = structure.boundaryBinding?.semantics;
    const at =
      semantics?.name === "rest"
        ? `${semantics.method} ${semantics.path ?? "nowhere"}`
        : "?";
    const around = (structure.wrappers ?? []).map(middlewareSaid).join(" ");
    return [
      at,
      fn === null ? "?" : structure.identity.name,
      ...(around === "" ? [] : [`[${around}]`]),
      ...(inTests ? ["test"] : []),
    ].join(" ");
  });
}

describe("middleware around the outermost router", () => {
  it.each([
    ["is passed to ListenAndServe", 'http.ListenAndServe(":80", auth(mux))'],
    [
      "is passed to ListenAndServeTLS",
      'http.ListenAndServeTLS(":443", "c", "k", auth(mux))',
    ],
    ["is passed to Serve", "http.Serve(nil, auth(mux))"],
    ["is written in a server", "_ = &http.Server{Handler: auth(mux)}"],
    [
      "is assigned to a server's handler",
      "srv := &http.Server{}\n\tsrv.Handler = auth(mux)",
    ],
    [
      "is assigned to a declared server's handler",
      "var srv http.Server\n\tsrv.Handler = auth(mux)",
    ],
    ["has a name", 'h := auth(mux)\n\thttp.ListenAndServe(":80", h)'],
    [
      "is around a conversion of the router's own method",
      'http.ListenAndServe(":80", auth(http.HandlerFunc(mux.ServeHTTP)))',
    ],
  ])("runs in front of every route when it %s", async (_how, serve) => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	mux.Handle("GET /items/{id}", logged(http.HandlerFunc(show)))
	${serve}
}
`);

    expect(said(units)).toEqual([
      "GET /items list [auth]",
      "GET /items/{id} show [auth logged]",
    ]);
    expect(units.wrappers.map((one) => one.structure.identity.name)).toEqual([
      "auth",
      "logged",
    ]);
  });

  it("is each call a name is set to in turn, outermost last", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	var h http.Handler = mux
	h = auth(h)
	h = gzip.Handler(h, 5)
	h = logged(h)
	http.ListenAndServe(":80", h)
}
`);

    expect(said(units)).toEqual(["GET /items list [logged gzip.Handler auth]"]);
  });

  it.each([
    [
      "through a function's parameter",
      'func run(h http.Handler) { http.ListenAndServe(":80", h) }',
      "run(auth(mux))",
    ],
    [
      "through two functions' parameters",
      `func run(h http.Handler) { serve(h) }

func serve(next http.Handler) { http.ListenAndServe(":80", next) }`,
      "run(auth(mux))",
    ],
    [
      "through a function that builds the server",
      "func newServer(h http.Handler) *http.Server { return &http.Server{Handler: h} }",
      "newServer(auth(mux)).ListenAndServe()",
    ],
    [
      "through a struct's field",
      `type app struct{ h http.Handler }

func (a *app) run() { http.ListenAndServe(":80", a.h) }`,
      "a := &app{h: auth(mux)}\n\ta.run()",
    ],
    [
      "to a struct that embeds the server",
      "type server struct{ *http.Server }",
      "s := &server{}\n\ts.Handler = auth(mux)",
    ],
    [
      "to a server the package declares",
      "var srv http.Server",
      "srv.Handler = auth(mux)",
    ],
  ])("is followed when it is handed %s", async (_how, declared, serve) => {
    const units = await served(
      `${declared}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	${serve}
}
`,
      {
        "main_test.go": `package main

import "net/http"

func fake() {
	mux := http.NewServeMux()
	http.ListenAndServe(":80", logged(mux))
}
`,
      },
    );

    expect(said(units)).toEqual(["GET /items list [auth]"]);
  });

  it("is found through seven functions that each hand the handler on twelve times", async () => {
    const levels = Array.from({ length: 7 }, (_, at) => {
      const handOn = `	run${at + 1}(h)\n`.repeat(12);
      return `func run${at}(h http.Handler) {\n${handOn}}\n`;
    });
    const units = await served(`${levels.join("\n")}
func run7(h http.Handler) { http.ListenAndServe(":80", h) }

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	run0(mux)
}
`);

    expect(said(units)).toEqual(["GET /items list"]);
  });

  it.each([
    [
      "functions that each hand it on twelve times with more around it",
      (at: number) =>
        `func run${at}(h http.Handler) {\n${`	run${at + 1}(auth(h))\n`.repeat(12)}}\n`,
      'func run7(h http.Handler) { http.ListenAndServe(":80", h) }',
      "run0(mux)",
      "http.ListenAndServe",
    ],
    [
      "factories that each return one of twelve others",
      (at: number) =>
        `func run${at}(h http.Handler) http.Handler {\n${`	if os.Getenv("A") != "" {\n		return run${at + 1}(nil)\n	}\n`.repeat(12)}	return h\n}\n`,
      "func run7(h http.Handler) http.Handler { return h }",
      'http.ListenAndServe(":80", run0(mux))',
      "run0(...)",
    ],
  ])(
    "is read in bounded time, and listed as unread, through %s",
    async (_how, level, end, serve, unread) => {
      const levels = Array.from({ length: 7 }, (_, at) => level(at));
      const units = await served(`${levels.join("\n")}
${end}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	${serve}
}
`);

      expect(said(units)).toEqual([`GET /items list [${unread}]`]);
    },
  );

  it("is each router's own when two of them go through one function", async () => {
    const units =
      await served(`func run(h http.Handler) { http.ListenAndServe(":80", h) }

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	admin := http.NewServeMux()
	admin.HandleFunc("GET /admin", show)
	go run(auth(mux))
	run(logged(admin))
}
`);

    expect(said(units)).toEqual([
      "GET /items list [auth]",
      "GET /admin show [logged]",
    ]);
  });

  it("is what a server's handler was set to by the time the server is written", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	var h http.Handler = mux
	h = auth(h)
	h = logged(h)
	srv := http.Server{Handler: h}
	h = gzip.Handler(h, 5)
	srv.ListenAndServe()
}
`);

    expect(said(units)).toEqual(["GET /items list [logged auth]"]);
  });

  it("is listed as unread at the server when suss can't follow the server's handler, unless a library makes that handler", async () => {
    const source = (
      handler: string,
    ): string => `type app interface{ Routes() http.Handler }

func run(a app) { http.ListenAndServe(":80", ${handler}) }

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	build(mux)
}
`;
    const units = await served(source("a.Routes()"));

    expect(said(units)).toEqual(["GET /items list [http.ListenAndServe]"]);
    expect(units.routes[0]?.structure.wrappers).toEqual([
      { name: "http.ListenAndServe", file: "main.go", line: 15 },
    ]);
    expect(said(await served(source("gzip.Files()")))).toEqual([
      "GET /items list",
    ]);
    expect(said(await served(source("nil")))).toEqual(["GET /items list"]);
  });

  it("is unread when a loop may add it any number of times, and reading it ends", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	var h http.Handler = mux
	for i := 0; i < 3; i++ {
		h = auth(h)
	}
	http.ListenAndServe(":80", h)
}
`);

    expect(said(units)).toEqual([
      "GET /items list [http.ListenAndServe maybe auth]",
    ]);
  });

  it("is what the function that builds the router returns around it, whoever calls it", async () => {
    const units = await served(`func NewHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	c := &cors{}
	return c.wrap(auth(mux))
}
`);

    expect(said(units)).toEqual(["GET /items list [cors.wrap auth]"]);
  });

  it("is counted once when a caller serves what that function returns, with the caller's own around it", async () => {
    const units = await served(`func NewHandler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	return auth(mux)
}

func main() {
	http.ListenAndServe(":80", logged(NewHandler()))
}
`);

    expect(said(units)).toEqual(["GET /items list [logged auth]"]);
  });

  it("is what every server runs when the router is served twice, and what only one of them runs may not run", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	go http.ListenAndServe(":80", auth(logged(mux)))
	http.ListenAndServe(":81", logged(mux))
}
`);

    expect(said(units)).toEqual(["GET /items list [maybe auth logged]"]);
  });

  it("keeps the order each server runs it in, whichever server is read first", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	go http.ListenAndServe(":80", logged(mux))
	http.ListenAndServe(":81", auth(logged(mux)))
}
`);

    expect(said(units)).toEqual(["GET /items list [maybe auth logged]"]);
  });

  it("has what an if puts around it as the outermost, which may not run", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /items", list)
	var app http.Handler = logged(mux)
	if len(os.Args) > 1 {
		app = auth(app)
	}
	http.ListenAndServe(":80", app)
}
`);

    expect(said(units)).toEqual(["GET /items list [maybe auth logged]"]);
  });
});

describe("a router mounted on another", () => {
  it("has its routes served at their own paths, behind both routers' middleware, and the mount has no unit", async () => {
    const units = await served(`func api() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/items", list)
	return auth(mux)
}

func main() {
	mux := http.NewServeMux()
	mux.Handle("/v1/", api())
	mux.HandleFunc("GET /health", show)
	http.ListenAndServe(":80", logged(mux))
}
`);

    expect(said(units)).toEqual([
      "GET /v1/items list [logged auth]",
      "GET /health show [logged]",
    ]);
  });

  it("has the prefix a StripPrefix takes off in front of its routes, through middleware on either side and at any depth", async () => {
    const units = await served(`func main() {
	inner := http.NewServeMux()
	inner.HandleFunc("GET /{id}", show)
	inner.HandleFunc("GET /{$}", list)
	api := http.NewServeMux()
	api.Handle("/items/", http.StripPrefix("/items", auth(inner)))
	root := http.NewServeMux()
	root.Handle("/api/", logged(http.StripPrefix("/api/", api)))
	http.ListenAndServe(":80", root)
}
`);

    expect(said(units)).toEqual([
      "GET /api/items/{id} show [logged auth]",
      "GET /api/items/ list [logged auth]",
    ]);
  });

  it("serves both paths when it is mounted with the prefix and without it", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	root := http.NewServeMux()
	root.Handle("/api/", http.StripPrefix("/api", api))
	root.Handle("/", api)
}
`);

    expect(said(units).sort()).toEqual([
      "GET /api/items list",
      "GET /items list",
    ]);
  });

  it("serves the path it has when another mount's prefix doesn't read, and lists that mount as serving any path", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	root := http.NewServeMux()
	base := os.Getenv("BASE")
	root.Handle(base+"/", http.StripPrefix(base, api))
	root.Handle("/", api)
}
`);

    expect(said(units)).toEqual(["GET /items list"]);
    expect(units.servedBeside.get("made-up-mux")).toEqual([
      { by: "unread", file: "main.go", line: 18, written: "root.Handle" },
    ]);
  });

  it("has no path when the only prefix in front of it doesn't read", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", http.StripPrefix(os.Getenv("BASE"), api))
}
`);

    expect(said(units)).toEqual(["GET nowhere list"]);
    expect(units.routes[0]?.structure.unreadBinding).toContain(
      "registered under has a path that is not a string",
    );
  });

  it("serves only the routes the mount's path and method include, and says why the rest have no path", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("/login", show)
	api.HandleFunc("GET /items", list)
	root := http.NewServeMux()
	root.HandleFunc("POST /login", api.ServeHTTP)
}
`);

    expect(said(units)).toEqual(["POST /login show", "GET nowhere list"]);
    expect(units.routes[1]?.structure.unreadBinding).toContain(
      "mounted at a path that doesn't include",
    );
  });

  it("says the mount's method leaves a route out when its path doesn't", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /api/items", list)
	api.HandleFunc("POST /api/items", show)
	root := http.NewServeMux()
	root.Handle("GET /api/", api)
}
`);

    expect(said(units)).toEqual(["GET /api/items list", "POST nowhere show"]);
    expect(units.routes[1]?.structure.unreadBinding).toContain(
      "mounted for a method that isn't the route's own",
    );
  });

  it("serves a catch-all only under the mount's path when nothing takes the prefix off", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("/", list)
	root := http.NewServeMux()
	root.Handle("/api/", api)
}
`);

    expect(said(units)).toEqual(["* /api/* list"]);
  });

  it("is reached through each other's mounts once when two mount one another, and nowhere when nothing serves either", async () => {
    const rings = (serve: string): string => `func main() {
	x := http.NewServeMux()
	y := http.NewServeMux()
	x.HandleFunc("GET /x", list)
	y.HandleFunc("GET /y", show)
	x.Handle("/to-y/", http.StripPrefix("/to-y", y))
	y.Handle("/to-x/", http.StripPrefix("/to-x", x))
	${serve}
}
`;
    const units = await served(rings('http.ListenAndServe(":80", auth(x))'));

    expect(said(units)).toEqual([
      "GET /x list [auth]",
      "GET /to-y/y show [auth]",
      "* /to-y/to-x/* ? [auth]",
    ]);

    const closed = await served(rings(""));

    expect(said(closed).slice(0, 2)).toEqual([
      "GET nowhere list",
      "GET nowhere show",
    ]);
    expect(closed.routes[0]?.structure.unreadBinding).toContain(
      "mount one another in a loop",
    );
  });

  it("has no path when it is mounted on net/http's default mux, except where that serves every path", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	http.Handle("/api/", http.StripPrefix("/api", auth(api)))
	admin := http.NewServeMux()
	admin.HandleFunc("GET /admin", show)
	http.DefaultServeMux.Handle("/", logged(admin))
	http.ListenAndServe(":80", nil)
}
`);

    expect(said(units)).toEqual([
      "GET nowhere list [auth]",
      "GET /admin show [logged]",
    ]);
    expect(units.routes[0]?.structure.unreadBinding).toContain(
      "mounted on net/http's default ServeMux",
    );
  });

  it("lists the default mux's registration as serving any path when the router is served on its own too", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	http.Handle("/api/", http.StripPrefix("/api", api))
	http.ListenAndServe(":80", auth(api))
}
`);

    expect(said(units)).toEqual(["GET /items list [auth]"]);
    expect(units.servedBeside.get("made-up-mux")).toEqual([
      { by: "unread", file: "main.go", line: 16, written: "http.Handle" },
    ]);
  });

  it("is listed at a limited number of places, with the mounts left out listed as serving any path", async () => {
    const levels = Array.from({ length: 12 }, (_, at) => {
      const [outer, inner] = [`m${at + 1}`, `m${at}`];
      return `	${outer} := http.NewServeMux()
	${outer}.Handle("/a${at}/", http.StripPrefix("/a${at}", ${inner}))
	${outer}.Handle("/b${at}/", http.StripPrefix("/b${at}", ${inner}))
`;
    });
    const units = await served(`func main() {
	m0 := http.NewServeMux()
	m0.HandleFunc("GET /items", list)
${levels.join("")}	http.ListenAndServe(":80", m12)
}
`);

    expect(units.routes).toHaveLength(PLACE_LIMIT);
    expect(new Set(said(units)).size).toBe(PLACE_LIMIT);
    expect(units.servedBeside.get("made-up-mux")).toContainEqual({
      by: "unread",
      file: "main.go",
      line: 18,
      written: "m1.Handle",
    });
  });

  it("is found in bounded time when nine routers each mount every other", async () => {
    const all = Array.from({ length: 9 }, (_, at) => at);
    const mounts = all.flatMap((on) =>
      all
        .filter((other) => other !== on)
        .map(
          (other) =>
            `	r${on}.Handle("/${other}/", http.StripPrefix("/${other}", r${other}))\n`,
        ),
    );
    const units = await served(`func main() {
${all.map((at) => `	r${at} := http.NewServeMux()\n	r${at}.HandleFunc("GET /p${at}", list)\n`).join("")}${mounts.join("")}	http.ListenAndServe(":80", r0)
}
`);

    expect(said(units)).toContain("GET /p0 list");
    expect(units.servedBeside.get("made-up-mux")).not.toEqual([]);
  });

  it("keeps the middleware a helper sets its parameter to, for each caller's handler", async () => {
    const units =
      await served(`func handle(mux *http.ServeMux, h http.Handler) {
	h = auth(h)
	h = logged(h)
	mux.Handle("GET /x", h)
}

func main() {
	a := http.NewServeMux()
	b := http.NewServeMux()
	handle(a, http.HandlerFunc(list))
	handle(b, http.HandlerFunc(show))
}
`);

    expect(said(units)).toEqual([
      "GET /x list [logged auth]",
      "GET /x show [logged auth]",
    ]);
  });

  it("keeps the mount's own unit when it may run a handler of its own instead", async () => {
    const units = await served(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	var h http.Handler = api
	if os.Getenv("DOWN") != "" {
		h = http.HandlerFunc(show)
	}
	h = auth(h)
	root := http.NewServeMux()
	root.Handle("/", h)
}
`);

    expect(said(units)).toEqual(["GET /items list [auth]", "* /* ? [auth]"]);
  });

  it("is served once when it is mounted on itself, and by the program when only a test mounts it", async () => {
    const units = await served(
      `func NewAPI() *http.ServeMux {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	api.Handle("/again/", api)
	return api
}
`,
      {
        "main_test.go": `package main

import (
	"net/http"
	"testing"
)

func TestAPI(t *testing.T) {
	mux := http.NewServeMux()
	mux.Handle("/fake/", http.StripPrefix("/fake", NewAPI()))
}
`,
      },
    );

    expect(said(units).filter((line) => line.includes("/items"))).toEqual([
      "GET /items list",
      "GET /fake/items list test",
    ]);
  });
});

describe("a ServeMux pattern that starts with a host", () => {
  it("has the path after the host, with no host on the binding", async () => {
    const units = await served(`func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET api.example.com/items/{id}", show)
	mux.HandleFunc("example.com/", list)
}
`);

    expect(said(units)).toEqual(["GET /items/{id} show", "* /* list"]);
    const semantics = units.routes[0]?.structure.boundaryBinding?.semantics;
    expect(semantics).not.toHaveProperty("host");
  });
});
