/**
 * Routes on a router a struct keeps in a field, `s.router.Get("/items",
 * list)`, in a method other than the one that sets the field.
 */

import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { ROUTE_PACKS } from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";

afterAll(removePackProjects);

/** How a program registers its route, and its other files. */
interface Layout {
  readonly registers?: string;
  readonly files?: Readonly<Record<string, string>>;
}

/** Each route on chi as `path handler [middleware]`, with `nowhere` for no path and `unexplained` for one with no reason either. */
async function routesOf(
  program: string,
  { registers = 's.router.Get("/items", list)', files = {} }: Layout = {},
): Promise<string[]> {
  const at = await packProject({
    ...files,
    "main.go": `package main

import (
	"example.com/chi"
	"net/http"
)

type Server struct {
	root   chi.Router
	router chi.Router
}

func (s *Server) routes() { ${registers} }

func list(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { next.ServeHTTP(w, r) })
}

${program}
`,
  });
  return goRouteUnits(at.files(), ROUTE_PACKS.chi, at.db)
    .routes.map(({ structure }) => {
      const semantics = structure.boundaryBinding?.semantics;
      const path = semantics?.name === "rest" ? semantics.path : null;
      const around = (structure.wrappers ?? []).map((one) => ` [${one.name}]`);
      const isExplained = /could not follow/.test(
        structure.unreadBinding ?? "",
      );
      const lost = isExplained ? "nowhere" : "unexplained";
      return `${path ?? lost} ${structure.identity.name}${around.join("")}`;
    })
    .sort();
}

describe("a router another method puts in a field", () => {
  it("has its routes, behind the middleware that method adds", async () => {
    expect(
      await routesOf(`func (s *Server) init() {
	r := chi.NewRouter()
	r.Use(auth)
	s.router = r
}

func main() {
	s := &Server{}
	s.init()
	s.routes()
	http.ListenAndServe(":80", s.router)
}`),
    ).toEqual(["/items list [auth]"]);
  });

  it("gives its routes no path when two methods each put one there", async () => {
    expect(
      await routesOf(`func (s *Server) init() { s.router = chi.NewRouter() }

func (s *Server) reset() { s.router = chi.NewRouter() }

func main() {
	s := &Server{}
	s.init()
	s.reset()
	s.routes()
	http.ListenAndServe(":80", s.router)
}`),
    ).toEqual(["nowhere list"]);
  });
});

describe("a field set to the router a callback is given", () => {
  const MAIN = `func main() {
	s := &Server{}
	s.init()
	s.routes()
	http.ListenAndServe(":80", s.root)
}`;

  it("has its routes under the callback's path and middleware", async () => {
    expect(
      await routesOf(
        `func (s *Server) init() {
	r := chi.NewRouter()
	r.Route("/api", func(r chi.Router) {
		r.Use(auth)
		s.router = r
	})
	s.root = r
}

${MAIN}`,
      ),
    ).toEqual(["/api/items list [auth]"]);
  });

  it("gives its routes no path when another callback may have set it", async () => {
    expect(
      await routesOf(
        `func (s *Server) init() {
	r := chi.NewRouter()
	r.Route("/a", func(r chi.Router) { s.router = r })
	r.Route("/b", func(r chi.Router) { s.router = r })
	s.root = r
}

${MAIN}`,
      ),
    ).toEqual(["nowhere list"]);
  });
});

describe("a route whose path is in a field", () => {
  const withPaths = (
    methods: string,
  ): string => `type Paths struct { items string }

func (p *Paths) init() { p.items = "/items" }

func (p *Paths) register(r chi.Router) { r.Get(p.items, list) }

${methods}

func main() {
	r := chi.NewRouter()
	p := &Paths{}
	p.init()
	p.register(r)
	http.ListenAndServe(":80", r)
}`;

  it("has the path that the only write gives the field", async () => {
    expect(await routesOf(withPaths(""), { registers: "" })).toEqual([
      "/items list",
    ]);
  });

  it("has no path when another method may set the field to what it's passed", async () => {
    const move = "func (p *Paths) move(at string) { p.items = at }";
    expect(await routesOf(withPaths(move), { registers: "" })).toEqual([
      "unexplained list",
    ]);
  });
});

const SHOW = "func show(w http.ResponseWriter, r *http.Request) {}";

const ADD =
  "func (s *Server) Add(at string, h http.HandlerFunc) { s.router.Get(at, h) }";

const MOUNT_ROUTER =
  "func (s *Server) MountRouter(at string, sub http.Handler) { s.router.Mount(at, sub) }";

const SUB_ROUTERS = `func api() http.Handler { r := chi.NewRouter(); r.Get("/items", list); return r }

func ops() http.Handler { r := chi.NewRouter(); r.Get("/health", show); return r }`;

const INIT = "func (s *Server) init() { s.router = chi.NewRouter() }";

/** A program whose `main` sets a server up with `init` and then runs the statements. */
const running = (statements: string, ...declared: string[]): string =>
  `${[SHOW, INIT, ...declared].join("\n\n")}

func main() {
	s := &Server{}
	s.init()
	${statements}
	http.ListenAndServe(":80", s.router)
}`;

describe("a method that registers what its caller passes on the field's router", () => {
  const read = (program: string) => routesOf(program, { registers: "" });

  it("gives each call to it a route", async () => {
    expect(
      await read(running('s.Add("/a", list); s.Add("/b", show)', ADD)),
    ).toEqual(["/a list", "/b show"]);
  });

  it("gives each call a route when a constructor sets the server up", async () => {
    expect(
      await read(`${SHOW}

${INIT}

${ADD}

func New() *Server { s := &Server{}; s.init(); return s }

func main() {
	s := New()
	s.Add("/a", list)
	s.Add("/b", show)
	http.ListenAndServe(":80", s.router)
}`),
    ).toEqual(["/a list", "/b show"]);
  });

  it("gives each path of a loop around the call a route", async () => {
    expect(
      await read(
        running(
          'for _, at := range []string{"/a", "/b"} { s.Add(at, list) }',
          ADD,
        ),
      ),
    ).toEqual(["/a list", "/b list"]);
  });

  it("keeps one call's prefix apart from another's", async () => {
    expect(
      await read(
        running(
          's.Under("/a", "/x", list); s.Under("/b", "/y", show)',
          `func (s *Server) Under(prefix, at string, h http.HandlerFunc) {
	s.router.Route(prefix, func(r chi.Router) { r.Get(at, h) })
}`,
        ),
      ),
    ).toEqual(["/a/x list", "/b/y show"]);
  });

  it("follows the path through a method that calls it with its own caller's", async () => {
    expect(
      await read(
        running(
          's.AddV1("/a", list); s.AddV1("/b", show); s.Add("/c", list)',
          ADD,
          'func (s *Server) AddV1(at string, h http.HandlerFunc) { s.Add("/v1"+at, h) }',
        ),
      ),
    ).toEqual(["/c list", "/v1/a list", "/v1/b show"]);
  });

  it("follows the path through a function the method passes the field to", async () => {
    expect(
      await read(
        running(
          's.Register("/a"); s.Register("/b")',
          "func register(r chi.Router, at string) { r.Get(at, list) }",
          "func (s *Server) Register(at string) { register(s.router, at) }",
        ),
      ),
    ).toEqual(["/a list", "/b list"]);
  });

  it("puts the middleware one call adds around the routes registered after it", async () => {
    expect(
      await read(
        running(
          's.Add("/a", list); s.Secure(auth, "/b", show); s.Add("/c", list)',
          ADD,
          `func (s *Server) Secure(mw func(http.Handler) http.Handler, at string, h http.HandlerFunc) {
	s.router.Use(mw)
	s.router.Get(at, h)
}`,
        ),
      ),
    ).toEqual(["/a list", "/b show [auth]", "/c list [auth]"]);
  });

  it("reads one spelled like the router's own method", async () => {
    expect(
      await read(
        running(
          's.Get("/a", list); s.Get("/b", show)',
          "func (s *Server) Get(at string, h http.HandlerFunc) { s.router.Get(at, h) }",
        ),
      ),
    ).toEqual(["/a list", "/b show"]);
  });

  it("reads one called after a callback set the field", async () => {
    expect(
      await read(`${SHOW}

${ADD}

func (s *Server) init() {
	r := chi.NewRouter()
	r.Route("/api", func(r chi.Router) { s.router = r })
	s.root = r
}

func main() {
	s := &Server{}
	s.init()
	s.Add("/a", list)
	s.Add("/b", show)
	http.ListenAndServe(":80", s.root)
}`),
    ).toEqual(["/api/a list", "/api/b show"]);
  });

  it("mounts what each call passes, at that call's path", async () => {
    expect(
      await read(
        running(
          's.MountRouter("/api", api()); s.MountRouter("/ops", ops())',
          MOUNT_ROUTER,
          SUB_ROUTERS,
        ),
      ),
    ).toEqual(["/api/items list", "/ops/health show"]);
  });

  it("mounts what its only call passes, on a router the struct was written with", async () => {
    expect(
      await read(`${MOUNT_ROUTER}

func api() http.Handler { r := chi.NewRouter(); r.Get("/items", list); return r }

func main() {
	s := &Server{router: chi.NewRouter()}
	s.MountRouter("/api", api())
	http.ListenAndServe(":80", s.router)
}`),
    ).toEqual(["/api/items list"]);
  });

  it("mounts a struct that embeds its handler", async () => {
    expect(
      await read(
        running(
          's.MountRouter("/api", NewAPI())',
          MOUNT_ROUTER,
          `type API struct{ http.Handler }

func NewAPI() *API { a := &API{}; a.Handler = a.build(); return a }

func (a *API) build() http.Handler { r := chi.NewRouter(); r.Get("/items", list); return r }`,
        ),
      ),
    ).toEqual(["/api/items list"]);
  });

  it("gives each call to a function a route on the router in a package's variable", async () => {
    expect(
      await read(`${SHOW}

var root = chi.NewRouter()

func Add(at string, h http.HandlerFunc) { root.Get(at, h) }

func main() {
	Add("/a", list)
	Add("/b", show)
	http.ListenAndServe(":80", root)
}`),
    ).toEqual(["/a list", "/b show"]);
  });
});

const FIRST_SET = {
  "a method": "func (s *Server) init() { s.router = s.root }",
  "a callback": `func (s *Server) init() {
	s.root.Route("/api", func(r chi.Router) { s.router = r })
}`,
} as const;

const SECOND_SET = {
  "what a function finds in a map": "s.router = pick()",
  "an entry of a map": 's.router = registry["main"]',
} as const;

const REGISTERS = {
  "on the field": 's.router.Get("/items", list)',
  "on a variable set to the field": 'r := s.router; r.Get("/items", list)',
  "in a function the field is passed to": "add(s.router)",
  "in a function the variable is passed to": "r := s.router; add(r)",
} as const;

const EVERY_LAYOUT = Object.keys(FIRST_SET).flatMap((first) =>
  Object.keys(SECOND_SET).flatMap((second) =>
    Object.keys(REGISTERS).flatMap((registers) =>
      ["main.go", "swap.go"].map((file) => ({
        first: first as keyof typeof FIRST_SET,
        second: second as keyof typeof SECOND_SET,
        registers: registers as keyof typeof REGISTERS,
        file,
      })),
    ),
  ),
);

describe("a field that is set a second time to something suss can't read", () => {
  it.each(EVERY_LAYOUT)(
    "gives no path to a route registered $registers, after $first set it and then $second in $file",
    async ({ first, second, registers, file }) => {
      const swap = `func (s *Server) swap() { ${SECOND_SET[second]} }`;
      const program = `var registry = map[string]chi.Router{}

func pick() chi.Router { return registry["main"] }

func add(r chi.Router) { r.Get("/items", list) }

${FIRST_SET[first]}

${file === "main.go" ? swap : ""}

func main() {
	s := &Server{root: chi.NewRouter()}
	registry["main"] = chi.NewRouter()
	s.init()
	s.swap()
	s.routes()
	http.ListenAndServe(":80", s.root)
}`;

      expect(
        await routesOf(program, {
          registers: REGISTERS[registers],
          files:
            file === "main.go" ? {} : { [file]: `package main\n\n${swap}\n` },
        }),
      ).toEqual(["nowhere list"]);
    },
  );
});

describe("two servers that each set a router of their own", () => {
  it("give a route only to the one that registers it", async () => {
    expect(
      await routesOf(`func (s *Server) init() { s.router = chi.NewRouter() }

func main() {
	a := &Server{}
	b := &Server{}
	a.init()
	b.init()
	a.routes()
	root := chi.NewRouter()
	root.Mount("/a", a.router)
	root.Mount("/b", b.router)
	http.ListenAndServe(":80", root)
}`),
    ).toEqual(["/a/items list"]);
  });
});
