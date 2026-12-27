/**
 * Which program serves a route on net/http's default ServeMux, and at
 * what path: a program whose servers all have handlers of their own, one
 * that puts another ServeMux in the variable, and several programs in
 * one module.
 */

import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { middlewareSaid, ROUTE_PACKS } from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";
import { programsIn } from "./programs.js";

import type { RouteLibrary } from "./__fixtures__/routePacks.js";

afterAll(removePackProjects);

const IMPORTS: Readonly<Record<string, string>> = {
  chi: "example.com/chi",
  graceful: "example.com/graceful",
  http: "net/http",
  os: "os",
  prom: "example.com/prom",
  serve: "example.com/app/serve",
  web: "example.com/web",
};

const HANDLERS = `
func list(w http.ResponseWriter, r *http.Request) {}

func show(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}
`;

/** A file with the imports its body uses, and the handlers when it is a program's. */
function goFile(body: string, name = "main"): string {
  const [, blank = "", rest = ""] =
    /^((?:import _ .*\n)*)([\s\S]*)$/.exec(body) ?? [];
  const text = name === "main" ? `${rest}\n${HANDLERS}` : rest;
  const used = Object.entries(IMPORTS)
    .filter(([alias]) => new RegExp(`\\b${alias}\\.[A-Z]`).test(text))
    .map(([, path]) => `import "${path}"\n`);
  return `package ${name}\n\n${blank}${used.join("")}\n${text}`;
}

/** Each route as `path handler [middleware]`, or `reason handler (what the reason points at)` for one with no path, and what is served beside them. */
async function served(
  files: Readonly<Record<string, string>>,
  library: RouteLibrary = "mux",
): Promise<{ routes: string[]; beside: string[] }> {
  const at = await packProject(files);
  const { routes, servedBeside } = goRouteUnits(
    at.files(),
    ROUTE_PACKS[library],
    at.db,
  );
  return {
    routes: routes
      .map(({ structure }) => {
        const {
          boundaryBinding,
          unreadBinding = "",
          wrappers = [],
        } = structure;
        const semantics = boundaryBinding?.semantics;
        const path = semantics?.name === "rest" ? semantics.path : null;
        const around = wrappers
          .map((one) => ` [${middlewareSaid(one)}]`)
          .join("");
        const [, lostAt = ""] = /(\(`.*` at [^)]*\))/.exec(unreadBinding) ?? [];
        const why = REASONS.find(([, text]) => unreadBinding.includes(text));
        return path === null || path === undefined
          ? `${why?.[0] ?? "unread"} ${structure.identity.name} ${lostAt}`.trim()
          : `${path} ${structure.identity.name}${around}`;
      })
      .sort(),
    beside: [...servedBeside.values()]
      .flat()
      .map((entry) => entry.path ?? "anything"),
  };
}

const REASONS: readonly (readonly [string, string])[] = [
  ["not served", "every server its program starts serves something else"],
  ["not built", "which only this project can import"],
  ["not imported", "no program in this project uses the package"],
  ["replaced", "puts another one in its place later"],
  ["either", "can't tell which of the two it is on"],
];

const routesOf = async (
  main: string,
  library?: RouteLibrary,
): Promise<string[]> =>
  (await served({ "main.go": goFile(main) }, library)).routes;

const OWN = 'm := http.NewServeMux()\n\tm.HandleFunc("/x", show)';

describe("a program whose servers all have a handler of their own", () => {
  it.each<[string, string, string]>([
    ["passes it", 'http.ListenAndServe(":80", m)', "http.ListenAndServe"],
    [
      "writes it in a server",
      "s := &http.Server{Handler: m}\n\ts.ListenAndServe()",
      "http.Server",
    ],
    [
      "sets it after building the server",
      "s := &http.Server{}\n\ts.Handler = m\n\ts.ListenAndServe()",
      "http.Server",
    ],
    [
      "sets it on what a function returns",
      "s := newServer()\n\ts.Handler = m\n\ts.ListenAndServe()",
      "http.Server",
    ],
    [
      "sets it in a method",
      "a := &app{srv: &http.Server{}}\n\ta.setup(m)\n\ta.srv.ListenAndServe()",
      "http.Server",
    ],
    [
      "gives a variable one in every run",
      'var h http.Handler\n\th = m\n\thttp.ListenAndServe(":80", h)',
      "http.ListenAndServe",
    ],
  ])(
    "doesn't serve the default ServeMux when it %s",
    async (_how, serve, by) => {
      const routes = await routesOf(`type app struct{ srv *http.Server }

func (a *app) setup(h http.Handler) { a.srv.Handler = h }

${serve.includes("newServer") ? "func newServer() *http.Server { return &http.Server{} }" : ""}

func main() {
	http.HandleFunc("/health", list)
	${OWN}
	${serve}
}`);
      expect(routes).toEqual([
        "/x show",
        expect.stringMatching(
          new RegExp(`^not served list \\(\`${by}\` at main\\.go:\\d+\\)$`),
        ),
      ]);
    },
  );

  it.each<[string, string]>([
    ["a library's client gives the handler", "prom.New().Handler()"],
    ["a function returns a library's handler", "metrics()"],
    ["a function returns a router or an error", "h"],
  ])("doesn't serve it when %s", async (_how, handler) => {
    const routes = await routesOf(`func metrics() http.Handler {
	given := prom.Handler()
	return given
}

func build() (http.Handler, error) {
	if os.Getenv("A") == "" {
		return nil, http.ErrAbortHandler
	}
	return http.NewServeMux(), nil
}

func main() {
	http.HandleFunc("/health", list)
	h, err := build()
	if err != nil {
		return
	}
	http.ListenAndServe(":80", ${handler})
}`);
    expect(routes).toEqual([expect.stringMatching(/^not served list/)]);
  });

  it("doesn't serve it when the library's own router starts the server", async () => {
    const routes = await routesOf(
      `func ping(c *web.Context) {}

func start(r *web.Engine) { r.Run(":80") }

func main() {
	http.HandleFunc("/health", list)
	r := web.New()
	r.GET("/x", ping)
	r.Run(":80")
}`,
      "gin",
    );
    expect(routes).toEqual([
      "/x ping",
      expect.stringMatching(/^not served list \(`r\.Run` at main\.go:\d+\)$/),
    ]);
  });

  it("has no path for a router that only the default ServeMux mounts", async () => {
    const mounted = `api := http.NewServeMux()
	api.HandleFunc("/items", list)
	http.Handle("/api/", http.StripPrefix("/api", api))
	${OWN}`;
    expect(
      await routesOf(
        `func main() {\n\t${mounted}\n\thttp.ListenAndServe(":80", m)\n}`,
      ),
    ).toEqual(["/x show", expect.stringMatching(/^not served list/)]);
    expect(
      await routesOf(`func main() {
	${mounted}
	m.Handle("/v1/", http.StripPrefix("/v1", api))
	http.ListenAndServe(":80", m)
}`),
    ).toEqual(["/v1/items list", "/x show"]);
  });

  it("doesn't take a mount of the ServeMux on itself for a way in", async () => {
    const mounted = `http.HandleFunc("/health", list)
	old := http.DefaultServeMux
	http.Handle("/old/", http.StripPrefix("/old", old))`;
    expect(
      await routesOf(
        `func main() {\n\t${mounted}\n\t${OWN}\n\thttp.ListenAndServe(":80", m)\n}`,
      ),
    ).toContainEqual(expect.stringMatching(/^not served list/));
    expect(
      await routesOf(
        `func main() {\n\t${mounted}\n\thttp.ListenAndServe(":80", nil)\n}`,
      ),
    ).toContain("/health list");
  });

  it("says so when the ServeMux goes to a helper that only registers on it", async () => {
    expect(
      await routesOf(`func register(m *http.ServeMux) { m.HandleFunc("/health", list) }

func main() {
	dm := http.DefaultServeMux
	register(dm)
	${OWN}
	http.ListenAndServe(":80", m)
}`),
    ).toEqual(["/x show", expect.stringMatching(/^not served list/)]);
  });

  it.each<[string, string, string]>([
    [
      "a branch may leave a handler nil",
      'var h http.Handler\n\tif os.Getenv("A") != "" {\n\t\th = m\n\t}\n\thttp.ListenAndServe(":80", h)',
      "/health list",
    ],
    [
      "a server suss doesn't know is passed the ServeMux",
      'go http.ListenAndServe(":81", prom.Handler())\n\tgraceful.ListenAndServe(":80", http.DefaultServeMux)',
      "/health list",
    ],
    [
      "a server suss doesn't know is passed nil",
      'go http.ListenAndServe(":81", m)\n\tgraceful.ListenAndServe(":80", nil)',
      "/health list",
    ],
    [
      "it goes in a package's variable something else reads",
      'kept = http.DefaultServeMux\n\tgo http.ListenAndServe(":81", m)\n\tgraceful.Run(kept)',
      "/health list",
    ],
    ["no server is in sight", "_ = m", "/health list"],
    [
      "an interface's method gives a server its handler",
      'http.ListenAndServe(":80", from.Handler())',
      "/health list [http.ListenAndServe]",
    ],
    [
      "a function returns what an interface's method gives",
      'http.ListenAndServe(":80", given())',
      "/health list [http.ListenAndServe]",
    ],
    [
      "a function may return nil",
      'http.ListenAndServe(":80", ownOrNil())',
      "/health list",
    ],
  ])("keeps the path when %s", async (_why, serve, route) => {
    const routes = await routesOf(`var kept http.Handler

type source interface{ Handler() http.Handler }

var from source

func given() http.Handler { return from.Handler() }

func ownOrNil() http.Handler {
	if os.Getenv("A") != "" {
		return http.NewServeMux()
	}
	return nil
}

func main() {
	http.HandleFunc("/health", list)
	${OWN}
	${serve}
}`);
    expect(routes).toContain(route);
  });
});

describe("a server that may serve the default ServeMux beside one that does under a prefix", () => {
  it("is listed as something suss couldn't read", async () => {
    const { routes, beside } = await served({
      "main.go": goFile(`func main() {
	http.HandleFunc("/health", list)
	root := http.NewServeMux()
	root.Handle("/ops/", http.StripPrefix("/ops", http.DefaultServeMux))
	go http.ListenAndServe(":81", root)
	var h http.Handler
	if os.Getenv("A") != "" {
		h = http.NewServeMux()
	}
	http.ListenAndServe(":80", h)
}`),
    });
    expect(routes).toEqual(["/ops/health list"]);
    expect(beside).toEqual(["anything"]);
  });
});

describe("a program that puts another ServeMux in http.DefaultServeMux", () => {
  const REPLACE = "http.DefaultServeMux = http.NewServeMux()";
  const SERVE = 'http.ListenAndServe(":80", nil)';
  const inMain = (...lines: string[]): Promise<string[]> =>
    routesOf(`func main() {\n${lines.map((line) => `\t${line}\n`).join("")}}`);

  it("serves the routes registered after it does, and not the ones from before", async () => {
    expect(
      await inMain(
        'http.HandleFunc("/old", list)',
        REPLACE,
        'http.HandleFunc("/x", show)',
        SERVE,
      ),
    ).toEqual([
      "/x show",
      expect.stringMatching(
        /^replaced list \(`http\.DefaultServeMux = .*` at main\.go:\d+\)$/,
      ),
    ]);
  });

  it("serves the first one where the program keeps it", async () => {
    expect(
      await inMain(
        'http.HandleFunc("/old", list)',
        "old := http.DefaultServeMux",
        REPLACE,
        'http.HandleFunc("/x", show)',
        'http.Handle("/debug/", http.StripPrefix("/debug", old))',
        SERVE,
      ),
    ).toEqual(["/debug/old list", "/x show"]);
  });

  it("knows that init runs after a package's variables and before main", async () => {
    expect(
      await routesOf(`var first = http.DefaultServeMux

func init() { ${REPLACE} }

func main() {
	first.HandleFunc("/old", list)
	http.HandleFunc("/x", show)
	go http.ListenAndServe(":81", auth(first))
	${SERVE}
}`),
    ).toEqual(["/old list [auth]", "/x show"]);
  });

  it("serves the program's own router wherever it serves the variable", async () => {
    expect(
      await inMain(
        "m := http.NewServeMux()",
        'm.HandleFunc("/x", list)',
        "http.DefaultServeMux = m",
        'http.HandleFunc("/y", show)',
        "root := http.NewServeMux()",
        'root.Handle("/api/", http.StripPrefix("/api", http.DefaultServeMux))',
        'http.ListenAndServe(":80", root)',
      ),
    ).toEqual(["/api/x list", "/api/y show"]);
  });

  it.each<[string, string[], string[]]>([
    [
      "in a branch",
      [
        'http.HandleFunc("/old", list)',
        `if os.Getenv("A") != "" { ${REPLACE} }`,
        'http.HandleFunc("/x", show)',
      ],
      ["/x show", "either list"],
    ],
    [
      "in a loop",
      [
        `for i := 0; i < 2; i++ {\n\t\thttp.HandleFunc("/x", show)\n\t\t${REPLACE}\n\t}`,
      ],
      ["either show"],
    ],
    [
      "and then puts the first one back",
      [
        "old := http.DefaultServeMux",
        REPLACE,
        'http.HandleFunc("/x", show)',
        "http.DefaultServeMux = old",
      ],
      ["either show"],
    ],
    [
      "twice",
      [
        REPLACE,
        'http.HandleFunc("/between", list)',
        REPLACE,
        'http.HandleFunc("/x", show)',
      ],
      ["/x show", "either list"],
    ],
    [
      "before a function that registers",
      [REPLACE, 'add := func() { http.HandleFunc("/x", show) }', "add()"],
      ["either show"],
    ],
  ])(
    "gives no path it can't tell when it does so %s",
    async (_how, lines, expected) => {
      const routes = await inMain(...lines, SERVE);
      expect(routes.map((route) => route.replace(/ \(.*/, ""))).toEqual(
        expected,
      );
    },
  );

  it("gives no path to a route when the ServeMux is handed on both before and after", async () => {
    const routes = await inMain(
      "root := http.NewServeMux()",
      'root.Handle("/a/", http.StripPrefix("/a", http.DefaultServeMux))',
      'http.HandleFunc("/old", list)',
      REPLACE,
      'http.HandleFunc("/x", show)',
      'root.Handle("/b/", http.StripPrefix("/b", http.DefaultServeMux))',
      'http.ListenAndServe(":80", root)',
    );
    expect(routes.map((route) => route.replace(/ \(.*/, ""))).toEqual([
      "either list",
      "either show",
    ]);
  });

  it("gives no path when the first one is wrapped and another server only may be bare", async () => {
    const routes = await routesOf(`type app struct{ srv *http.Server }

func (a *app) setup(h http.Handler) { a.srv.Handler = h }

func main() {
	go http.ListenAndServe(":81", auth(http.DefaultServeMux))
	if os.Getenv("A") != "" {
		${REPLACE}
	}
	http.HandleFunc("/health", list)
	${OWN}
	a := &app{srv: &http.Server{}}
	a.setup(m)
	a.srv.ListenAndServe()
}`);
    expect(routes.map((route) => route.replace(/ \(.*/, ""))).toEqual([
      "/x show",
      "either list",
    ]);
  });

  it("doubts the middleware when the first one is wrapped and another server is bare", async () => {
    expect(
      await inMain(
        'go http.ListenAndServe(":81", auth(http.DefaultServeMux))',
        `if os.Getenv("A") != "" { ${REPLACE} }`,
        'http.HandleFunc("/health", list)',
        SERVE,
      ),
    ).toEqual(["/health list [maybe auth]"]);
  });

  it("no longer serves what an import registered", async () => {
    const PPROF = 'import _ "net/http/pprof"\n';
    const beside = async (body: string): Promise<string[]> =>
      (await served({ "main.go": goFile(`${PPROF}func main() {\n${body}\n}`) }))
        .beside;
    const route = '\thttp.HandleFunc("/x", show)\n';

    expect(await beside(`\t${REPLACE}\n${route}\t${SERVE}`)).toEqual([]);
    expect(
      await beside(
        `\told := http.DefaultServeMux\n\t${REPLACE}\n${route}\tgo http.ListenAndServe(":81", old)\n\t${SERVE}`,
      ),
    ).toEqual(["/debug/pprof/*"]);
    expect(
      await beside(
        `\tif os.Getenv("A") != "" {\n\t\t${REPLACE}\n\t}\n${route}\t${SERVE}`,
      ),
    ).toEqual(["/debug/pprof/*"]);
  });
});

describe("two programs in one module", () => {
  const under = (prefix: string): string => `m := http.NewServeMux()
	m.Handle("${prefix}/", http.StripPrefix("${prefix}", http.DefaultServeMux))
	http.ListenAndServe(":80", m)`;
  const program = (...lines: string[]): string =>
    goFile(`func main() {\n${lines.map((line) => `\t${line}\n`).join("")}}`);
  const ADMIN = `package admin

import "net/http"

func edit(w http.ResponseWriter, r *http.Request) {}

func init() { http.HandleFunc("/admin", edit) }
`;
  const IMPORTS_ADMIN = 'import _ "example.com/app/admin"\n';

  it("each serve the routes of their own ServeMux", async () => {
    const { routes } = await served({
      "cmd/api/main.go": program(
        'http.HandleFunc("/x", list)',
        under("/debug"),
      ),
      "cmd/ops/main.go": program(
        'http.HandleFunc("/ops", show)',
        'http.ListenAndServe(":81", http.NewServeMux())',
      ),
    });
    expect(routes).toEqual([
      "/debug/x list",
      expect.stringMatching(
        /^not served show \(.* at cmd\/ops\/main\.go:\d+\)/,
      ),
    ]);
  });

  it("have a path for each when both serve theirs under a prefix", async () => {
    const { routes } = await served({
      "cmd/api/main.go": program(
        'http.HandleFunc("/x", list)',
        under("/debug"),
      ),
      "cmd/ops/main.go": program(
        'http.HandleFunc("/y", show)',
        under("/debug"),
      ),
    });
    expect(routes).toEqual(["/debug/x list", "/debug/y show"]);
  });

  it("each serve a package both are built with, where they serve the ServeMux", async () => {
    const { routes } = await served({
      "admin/admin.go": ADMIN,
      "cmd/api/main.go": goFile(
        `${IMPORTS_ADMIN}func main() {\n\t${under("/debug")}\n}`,
      ),
      "cmd/ops/main.go": goFile(
        `${IMPORTS_ADMIN}func main() { http.ListenAndServe(":81", nil) }`,
      ),
    });
    expect(routes).toEqual(["/admin edit", "/debug/admin edit"]);
  });

  it("leave open what serves a package neither uses, unless only this project can import it", async () => {
    const OPS = {
      "cmd/ops/main.go": program('http.ListenAndServe(":81", nil)'),
    };
    const importable = await served({ ...OPS, "admin/admin.go": ADMIN });
    expect(importable.routes).toEqual(["not imported edit"]);

    const internal = { ...OPS, "internal/admin/admin.go": ADMIN };
    expect((await served(internal)).routes).toEqual(["not built edit"]);

    const through = await served({
      ...internal,
      "client/client.go":
        'package client\n\nimport _ "example.com/app/internal/admin"\n',
    });
    expect(through.routes).toEqual(["not imported edit"]);
  });

  it("each hand a shared helper what it serves", async () => {
    const { routes } = await served({
      "serve/serve.go": goFile(
        'func Run(h http.Handler) { http.ListenAndServe(":80", h) }',
        "serve",
      ),
      "cmd/api/main.go": program(
        'http.HandleFunc("/x", list)',
        "serve.Run(nil)",
      ),
      "cmd/ops/main.go": program(
        'http.HandleFunc("/ops", show)',
        "serve.Run(http.NewServeMux())",
      ),
    });
    expect(routes).toEqual([
      "/x list",
      expect.stringMatching(/^not served show/),
    ]);
  });

  it("have an entry for each path an import's routes are served under", async () => {
    const PPROF = 'import _ "net/http/pprof"\n';
    const { beside } = await served({
      "cmd/api/main.go": goFile(
        `${PPROF}func main() {\n\thttp.HandleFunc("/x", list)\n\t${under("/internal")}\n}`,
      ),
      "cmd/ops/main.go": goFile(
        `${PPROF}func main() { http.ListenAndServe(":81", nil) }`,
      ),
      "cmd/jobs/main.go": goFile(
        `${PPROF}func main() { http.ListenAndServe(":82", nil) }`,
      ),
    });
    expect(beside).toEqual(["/internal/debug/pprof/*", "/debug/pprof/*"]);
  });

  it("keep an import's own path in its entry when the prefix doesn't read", async () => {
    const { beside } = await served({
      "main.go": goFile(`import _ "net/http/pprof"
func prefix() string

func main() {
	http.HandleFunc("/x", list)
	m := http.NewServeMux()
	m.Handle(prefix()+"/debug/", http.StripPrefix(prefix(), http.DefaultServeMux))
	http.ListenAndServe(":80", m)
}`),
    });
    expect(beside).toContain("/debug/pprof/*");
  });
});

describe("the programs a file is built into", () => {
  it("are the main packages whose imports lead to it, and a file run by its own name", async () => {
    const at = await packProject({
      "go.work": "go 1.22\n\nuse (\n\t.\n\t./tools\n)\n",
      "tools/go.mod": "module example.com/tools\n\ngo 1.22\n",
      "tools/log/log.go": "package log\n",
      "deep/deep.go": 'package deep\n\nimport _ "example.com/tools/log"\n',
      "shared/shared.go": 'package shared\n\nimport _ "example.com/app/deep"\n',
      "shared/gen.go":
        '//go:build ignore\n\npackage main\n\nimport _ "example.com/app/alone"\n\nfunc main() {}\n',
      "shared/shared_test.go": "package shared\n",
      "alone/alone.go": "package alone\n",
      "cmd/api/main.go":
        'package main\n\nimport _ "example.com/app/shared"\n\nfunc main() {}\n',
      "cmd/ops/main.go": 'package main\n\nimport "fmt"\n\nfunc main() {}\n',
    });
    const programs = programsIn(at.files().map(({ parsed }) => parsed));
    const of = (file: string): string[] =>
      [...programs.of(at.path(file))].map((one) =>
        one.slice(at.root.length + 1),
      );

    expect(programs.all).toHaveLength(3);
    expect(of("tools/log/log.go")).toEqual(["cmd/api"]);
    expect(of("shared/shared.go")).toEqual(["cmd/api"]);
    expect(of("alone/alone.go")).toEqual(["shared/gen.go"]);
    expect(of("shared/gen.go")).toEqual(["shared/gen.go"]);
    expect(of("cmd/ops/main.go")).toEqual(["cmd/ops"]);
    expect(of("shared/shared_test.go")).toEqual([]);
  });
});
