import { afterAll, describe, expect, it } from "vitest";

import { packProject, removePackProjects } from "./__fixtures__/packProject.js";
import { nextNameOf } from "./__fixtures__/routePacks.js";
import { goRouteUnits } from "./discovery.js";
import { functionAt, handlerOf } from "./handlerReads.js";
import { goHandlerTypes } from "./handlerTypes.js";

import type { GoRoutePack, GoUnit } from "./discovery.js";
import type {
  GoHandlerWords,
  HandlerRead,
  HandlerReading,
} from "./handlerReads.js";

afterAll(removePackProjects);

const NET_HTTP_WORDS: GoHandlerWords = {
  handlerPasses: { importedFrom: ["net/http"], named: ["HandlerFunc"] },
  servedThrough: "ServeHTTP",
  wrapperForm: "takesNext",
};

/** A made-up library shaped like chi: `Use` and `With` take middleware handed the next handler. */
const ROUTER: GoRoutePack = {
  name: "made-up-router",
  protocol: "http",
  routes: [
    {
      table: {
        roots: {
          kinds: { NewRouter: 0 },
          children: { in: "receiver" },
          in: "file",
        },
        from: ["example.com/router"],
        joins: "asWritten",
        loops: [],
        roles: {
          Use: { role: "wraps", wrappers: { from: 0 } },
          With: {
            role: "scopes",
            wrappers: { from: 0 },
            children: { in: "receiver" },
          },
          Get: {
            role: "serves",
            methods: ["GET"],
            path: [{ at: 0 }],
            handler: { value: [{ at: 1 }] },
          },
        },
      },
      pathSyntax: "braces",
      ...NET_HTTP_WORDS,
    },
  ],
};

function wrappersSaid(units: readonly GoUnit[]): string[] {
  return units.map(
    ({ structure }) =>
      `${structure.identity.name} [${(structure.wrappers ?? []).map((one) => one.name).join(" ")}]`,
  );
}

describe("the function a route value runs", () => {
  it("reads a factory's returned function and peels middleware calls outermost first", async () => {
    const at = await packProject({
      "main.go": `package main

import "net/http"

func listRepos(store string) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {}
}

func show(w http.ResponseWriter, r *http.Request) {}

func auth(next http.Handler) http.Handler { return next }

func logged(next http.Handler) http.Handler { return next }

func main() {
	register(listRepos("db"))
	register(auth(logged(http.HandlerFunc(show))))
}
`,
    });
    const [factory, wrapped] = at
      .calls("main.go", "register")
      .map((call) => call.valueAt(0));
    const reading: HandlerReading = {
      words: NET_HTTP_WORDS,
      db: at.db,
      types: goHandlerTypes(at.files(), at.db, undefined),
    };
    const fromFactory = factory ? handlerOf(factory, reading) : null;
    const fromWrapped = wrapped ? handlerOf(wrapped, reading) : null;
    const nameOf = (read: HandlerRead | null) =>
      read?.fn ? functionAt(read.fn, at.db)?.name : null;

    expect(nameOf(fromFactory)).toBe("listRepos");
    expect(fromFactory?.around).toEqual([]);
    expect(nameOf(fromWrapped)).toBe("show");
    expect(fromWrapped?.around.map((one) => one.written)).toEqual([
      "auth",
      "logged",
    ]);
  });
});

describe("middleware handed the next handler", () => {
  it("runs what Use and With register around the routes after them, on the handler each returns, and keeps one it can't read", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/router"
)

func cors(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func admin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func open(w http.ResponseWriter, r *http.Request) {}

func stats(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := router.NewRouter()
	r.Get("/open", open)
	r.Use(cors, router.Logger)
	r.With(admin).Get("/stats", stats)
}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [ROUTER], at.db);

    expect(wrappersSaid(routes)).toEqual([
      "open []",
      "stats [cors router.Logger admin]",
    ]);
    expect(
      wrappers.map(
        (unit) =>
          `${unit.structure.identity.name}:${unit.structure.identity.range.start} ${unit.structure.identity.nameKind} next=${nextNameOf(unit)}`,
      ),
    ).toEqual(["cors:10 label next=next", "admin:16 label next=next"]);
  });

  it("keeps middleware that returns one of two handlers as middleware it can't read", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/router"
)

var closed bool

func pick(next http.Handler) http.Handler {
	if closed {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(503)
		})
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func stats(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := router.NewRouter()
	r.Use(pick)
	r.Get("/stats", stats)
	r.Get("/wrapped", pick(http.HandlerFunc(stats)).ServeHTTP)
}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [ROUTER], at.db);

    expect(wrappersSaid(routes)).toEqual([
      "stats [pick(...)]",
      "stats [pick(...) pick(...)]",
    ]);
    expect(routes[0]?.structure.wrappers).toEqual([
      { name: "pick(...)", file: "main.go", line: 27 },
    ]);
    expect(wrappers).toEqual([]);
  });

  it("lists middleware by its name alone when it hands the next handler back on every way out", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"
	"os"

	"example.com/router"
	"example.com/tracing"
)

func logged(next http.Handler) http.Handler {
	if os.Getenv("QUIET") != "" {
		return next
	}
	return next
}

func traced(next http.Handler) http.Handler {
	if os.Getenv("QUIET") != "" {
		return next
	}
	return tracing.Wrap(next)
}

func audited(next http.Handler) http.Handler {
	next = tracing.Wrap(next)
	return next
}

func guarded(next http.Handler) http.Handler {
	if os.Getenv("CLOSED") != "" {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(503)
		})
	}
	next = tracing.Wrap(next)
	return next
}

func stats(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := router.NewRouter()
	r.Use(logged, traced, audited, guarded)
	r.Get("/stats", stats)
}
`,
    });
    const { routes } = goRouteUnits(at.files(), [ROUTER], at.db);

    expect(wrappersSaid(routes)).toEqual([
      "stats [logged traced(...) audited(...) guarded(...)]",
    ]);
  });

  it("keeps a registration that spreads a list into its arguments as middleware it can't read", async () => {
    const at = await packProject({
      "main.go": `package main

import (
	"net/http"

	"example.com/router"
)

func stats(w http.ResponseWriter, r *http.Request) {}

func main() {
	var more []func(http.Handler) http.Handler
	r := router.NewRouter()
	r.Use(more...)
	r.Get("/stats", stats)
}
`,
    });
    const { routes, wrappers } = goRouteUnits(at.files(), [ROUTER], at.db);

    expect(wrappersSaid(routes)).toEqual(["stats [r.Use(...)]"]);
    expect(routes[0]?.structure.wrappers?.[0]?.line).toBe(14);
    expect(wrappers).toEqual([]);
  });
});
