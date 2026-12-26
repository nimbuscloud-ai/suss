import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import {
  MUX,
  middlewareSaid,
  ROUTE_PACKS,
  routesSaid,
  unitsOver,
} from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";

afterAll(removePackProjects);

const COMMON = `package main

import "net/http"

func list(w http.ResponseWriter, r *http.Request) {}

func show(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}
`;

/** Each route as `METHOD path handler [wrappers]`, marked when it is test code. */
async function said(
  source: string,
  files: Record<string, string> = {},
): Promise<string[]> {
  const at = await packProject({
    "common.go": COMMON,
    "main.go": `package main\n\nimport "net/http"\n\n${source}`,
    ...files,
  });
  const { routes } = goRouteUnits(at.files(), [MUX], at.db);
  return routes
    .map(({ structure, inTests }) => {
      const semantics = structure.boundaryBinding?.semantics;
      const route =
        semantics?.name === "rest"
          ? `${semantics.method} ${semantics.path ?? "nowhere"}`
          : "?";
      const around = (structure.wrappers ?? []).map(middlewareSaid);
      return [
        route,
        structure.identity.name,
        ...(around.length === 0 ? [] : [`[${around.join(" ")}]`]),
        ...(inTests ? ["test"] : []),
      ].join(" ");
    })
    .sort();
}

describe("a ServeMux no call builds", () => {
  it.each([
    ["a literal", "mux := &http.ServeMux{}", "mux"],
    ["new", "mux := new(http.ServeMux)", "mux"],
    ["a variable with no value", "var mux http.ServeMux", "&mux"],
  ])("has its routes when it is %s", async (_how, built, handler) => {
    expect(
      await said(`func main() {
	${built}
	mux.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", auth(${handler}))
}
`),
    ).toEqual(["GET /items list [auth]"]);
  });

  it.each([
    ["a literal", "mux := &http.ServeMux{}", "mux"],
    ["a variable with no value", "var mux http.ServeMux", "&mux"],
  ])(
    "gives a route on one of the two a function builds no path when each is %s",
    async (_how, built, returned) => {
      expect(
        await said(`func build() *http.ServeMux {
	${built}
	mux.HandleFunc("GET /both", list)
	return ${returned}
}

func main() {
	root := http.NewServeMux()
	a := build()
	a.HandleFunc("GET /one", show)
	root.Handle("/a/", http.StripPrefix("/a", a))
	root.Handle("/b/", http.StripPrefix("/b", build()))
	http.ListenAndServe(":80", root)
}
`),
      ).toEqual(["GET /a/both list", "GET /b/both list", "GET nowhere show"]);
    },
  );

  it("is a router for each name one declaration gives, in the scope it is in", async () => {
    expect(
      await said(`var outer http.ServeMux

func main() {
	var a, b http.ServeMux
	a.HandleFunc("GET /a", list)
	b.HandleFunc("GET /b", show)
	a.Handle("/sub/", http.StripPrefix("/sub", &b))
	{
		var a http.ServeMux
		a.HandleFunc("GET /inner", show)
		go http.ListenAndServe(":81", auth(&a))
	}
	outer.HandleFunc("GET /outer", list)
	go http.ListenAndServe(":82", &outer)
	http.ListenAndServe(":80", &a)
}
`),
    ).toEqual([
      "GET /a list",
      "GET /inner show [auth]",
      "GET /outer list",
      "GET /sub/b show",
    ]);
  });
});

describe("net/http's default ServeMux", () => {
  it.each([
    ["a nil handler", 'http.ListenAndServe(":80", nil)', ""],
    ["its name", 'http.ListenAndServe(":80", http.DefaultServeMux)', ""],
    ["a server with no handler", "_ = &http.Server{}", ""],
    [
      "middleware around its name",
      'http.ListenAndServe(":80", auth(http.DefaultServeMux))',
      " [auth]",
    ],
  ])("has its routes when it is served by %s", async (_how, serve, around) => {
    expect(
      await said(`func main() {
	http.HandleFunc("GET /items", list)
	http.Handle("GET /items/{id}", http.HandlerFunc(show))
	http.DefaultServeMux.HandleFunc("GET /named", list)
	mux := http.DefaultServeMux
	mux.HandleFunc("GET /variable", show)
	${serve}
}
`),
    ).toEqual(
      [
        "GET /items list",
        "GET /items/{id} show",
        "GET /named list",
        "GET /variable show",
      ].map((route) => `${route}${around}`),
    );
  });

  it("is one router for every package, under any import name", async () => {
    expect(
      await said(
        `func main() {
	http.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", auth(http.DefaultServeMux))
}
`,
        {
          "admin.go": 'package main\n\nimport _ "example.com/app/admin"\n',
          "admin/admin.go": `package admin

import web "net/http"

func show(w web.ResponseWriter, r *web.Request) {}

func init() { web.HandleFunc("GET /admin", show) }
`,
        },
      ),
    ).toEqual(["GET /admin show [auth]", "GET /items list [auth]"]);
  });

  it("has a route for each path in a list a loop goes over", async () => {
    expect(
      await said(`func main() {
	for _, path := range []string{"/a", "/b"} {
		http.HandleFunc(path, list)
	}
	http.ListenAndServe(":80", nil)
}
`),
    ).toEqual(["* /a list", "* /b list"]);
  });

  it("serves a router mounted on it", async () => {
    expect(
      await said(`func main() {
	api := http.NewServeMux()
	api.HandleFunc("GET /items", list)
	http.Handle("/api/", http.StripPrefix("/api", auth(api)))
	http.ListenAndServe(":80", nil)
}
`),
    ).toEqual(["GET /api/items list [auth]"]);
  });

  const WRAPPED = 'http.ListenAndServe(":80", auth(http.DefaultServeMux))';

  const besideServer = (server: string): Promise<string[]> =>
    said(`func on() bool { return false }

func none() http.Handler { return nil }

func main() {
	http.HandleFunc("GET /items", list)
	${server}
}
`);

  it.each([
    ["is passed nil", 'go http.ListenAndServe(":81", nil)'],
    [
      "is passed nil by a helper",
      'serve := func(h http.Handler) { http.ListenAndServe(":81", h) }\n\tgo serve(nil)',
    ],
    [
      "is passed what a function returns as nil",
      'go http.ListenAndServe(":81", none())',
    ],
    [
      "is passed a variable with no value",
      'var h http.Handler\n\tgo http.ListenAndServe(":81", h)',
    ],
    ["is a literal with no handler", "s := &http.Server{}\n\tgo s.Serve(nil)"],
    ["has nil written", "s := &http.Server{Handler: nil}\n\tgo s.Serve(nil)"],
    ["is new", "s := new(http.Server)\n\tgo s.Serve(nil)"],
    ["is a variable", "var s http.Server\n\tgo s.Serve(nil)"],
    [
      "is given a handler in one branch",
      "s := &http.Server{}\n\tif on() { s.Handler = http.NewServeMux() }\n\tgo s.Serve(nil)",
    ],
  ])(
    "has middleware suss isn't sure of when another server %s",
    async (_how, server) => {
      expect(await besideServer(`${server}\n\t${WRAPPED}`)).toEqual([
        "GET /items list [maybe auth]",
      ]);
    },
  );

  it.each([
    [
      "is passed another router",
      'go http.ListenAndServe(":81", http.NewServeMux())',
    ],
    [
      "is passed a handler",
      'go http.ListenAndServe(":81", http.HandlerFunc(show))',
    ],
    [
      "is given a handler after it is built",
      "s := &http.Server{}\n\ts.Handler = http.NewServeMux()\n\tgo s.Serve(nil)",
    ],
    [
      "is a variable given a handler",
      "var s http.Server\n\ts.Handler = http.NewServeMux()\n\tgo s.Serve(nil)",
    ],
  ])("keeps its middleware when another server %s", async (_how, server) => {
    expect(await besideServer(`${server}\n\t${WRAPPED}`)).toEqual([
      "GET /items list [auth]",
    ]);
  });

  it.each([
    ["an alias", "type site = http.Server"],
    ["a struct that embeds one", "type site struct { http.Server }"],
    [
      "a struct that embeds an alias",
      "type web = http.Server\n\ntype site struct { *web }",
    ],
  ])("sees a bare server whose type is %s", async (_how, declared) => {
    expect(
      await said(
        `func main() {
	http.HandleFunc("GET /items", list)
	s := &site{}
	go s.Serve(nil)
	${WRAPPED}
}
`,
        { "site.go": `package main\n\nimport "net/http"\n\n${declared}\n` },
      ),
    ).toEqual(["GET /items list [maybe auth]"]);
  });

  it("has a path for the mount and one of its own when it is mounted and served bare", async () => {
    const mounted = `m := http.NewServeMux()
	m.Handle("/api/", http.StripPrefix("/api", http.DefaultServeMux))
	go http.ListenAndServe(":80", m)`;

    expect(await besideServer(mounted)).toEqual(["GET /api/items list"]);
    expect(
      await besideServer(`${mounted}\n\thttp.ListenAndServe(":81", nil)`),
    ).toEqual(["GET /api/items list", "GET /items list"]);
  });

  it("marks a route only a test registers as test code", async () => {
    expect(
      await said(
        `func main() {
	http.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", nil)
}
`,
        {
          "main_test.go": `package main

import (
	"net/http"
	"testing"
)

func TestIt(t *testing.T) { http.HandleFunc("GET /fake", show) }
`,
        },
      ),
    ).toEqual(["GET /fake show test", "GET /items list"]);
  });

  it("isn't what a local value called http registers on", async () => {
    expect(
      await said(`type fake struct{}

func (fake) HandleFunc(path string, h http.HandlerFunc) {}

func main() {
	http := fake{}
	http.HandleFunc("GET /items", list)
}
`),
    ).toEqual([]);
  });

  it("is left out when only a dot import or a blank one brings the library in", async () => {
    const at = await packProject({
      "main.go": 'package main\n\nimport _ "net/http"\n\nfunc main() {}\n',
    });

    expect(goRouteUnits(at.files(), [MUX], at.db).routes).toEqual([]);
  });
});

describe("what an import registers on net/http's default ServeMux", () => {
  const PPROF = 'import _ "net/http/pprof"\n';

  /** The routes and what each pack serves beside them, for a program that imports pprof. */
  async function withPprof(library: "gin" | "chi" | "mux", body: string) {
    const at = await packProject({
      "main.go": `package main\n\n${PPROF}import (\n\t"net/http"\n\t"example.com/web"\n\t"example.com/chi"\n)\n\n${body}`,
    });
    const units = goRouteUnits(at.files(), ROUTE_PACKS[library], at.db);
    return {
      routes: routesSaid(units),
      beside: [...units.servedBeside].flatMap(([pack, entries]) =>
        entries.map((entry) => `${pack} ${entry.path ?? "anything"}`),
      ),
    };
  }

  it("is served beside the routes when a server has no handler", async () => {
    expect(
      await withPprof(
        "mux",
        `func list(w http.ResponseWriter, r *http.Request) {}

func main() {
	http.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", nil)
}`,
      ),
    ).toEqual({
      routes: ["GET /items list []"],
      beside: ["mux /debug/pprof/*"],
    });
  });

  it("keeps the gin route that serves it", async () => {
    const { routes } = await withPprof(
      "gin",
      `func main() {
	http.HandleFunc("/debug/pprof/own", show)
	r := web.New()
	r.GET("/debug/pprof/*name", web.WrapH(http.DefaultServeMux))
	r.Run(":80")
}

func show(w http.ResponseWriter, r *http.Request) {}`,
    );
    expect(routes).toEqual([
      "GET /debug/pprof/own show [web.WrapH?]",
      "GET /debug/pprof/{name*} ? [web.WrapH?]",
    ]);
  });

  it("lists the chi mount that serves it", async () => {
    const { beside } = await withPprof(
      "chi",
      `func main() {
	r := chi.NewRouter()
	r.Mount("/debug", http.DefaultServeMux)
	http.ListenAndServe(":80", r)
}`,
    );
    expect(beside).toContain("chi /debug/*");
  });

  it("is nothing without the import", async () => {
    const { servedBeside } = await unitsOver(
      "mux",
      `func main() {
	http.HandleFunc("GET /items", list)
	http.ListenAndServe(":80", nil)
}`,
    );
    expect([...servedBeside.values()].flat()).toEqual([]);
  });
});

describe("the default ServeMux of two programs in one module", () => {
  const program = (body: string): string => `package main

import "net/http"

func list(w http.ResponseWriter, r *http.Request) {}

func main() {
	${body}
}
`;
  const OPS =
    'http.HandleFunc("GET /ops", list)\n\thttp.ListenAndServe(":81", nil)';

  async function bothSaid(api: string) {
    const at = await packProject({
      "cmd/api/main.go": program(api),
      "cmd/ops/main.go": program(OPS),
    });
    return goRouteUnits(at.files(), [MUX], at.db);
  }

  it("has a path for the routes of both when both serve it the same way", async () => {
    const units = await bothSaid(
      'http.HandleFunc("GET /items", list)\n\thttp.ListenAndServe(":80", nil)',
    );
    expect(routesSaid(units)).toEqual([
      "GET /items list []",
      "GET /ops list []",
    ]);
  });

  it("has the prefix one program serves it under in that program's routes alone", async () => {
    const units = await bothSaid(`http.HandleFunc("GET /items", list)
	m := http.NewServeMux()
	m.Handle("/debug/", http.StripPrefix("/debug", http.DefaultServeMux))
	http.ListenAndServe(":80", m)`);
    expect(routesSaid(units)).toEqual([
      "GET /debug/items list []",
      "GET /ops list []",
    ]);
  });
});
