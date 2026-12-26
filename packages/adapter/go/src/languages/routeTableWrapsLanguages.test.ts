/**
 * The Go copy of the CLI's cross-language test of middleware registered
 * on a router as a statement, as gin's and chi's `r.Use(auth)` are. The
 * declaration and the routes it reads are the ones TypeScript, Python
 * and Ruby give there. Go writes in `main` the statements the other
 * languages write at the top of the file.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeAppRoutes } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type { ModuleOps } from "@suss/extractor";
import type {
  RouteOutcome,
  RouteTableDeclaration,
  ServesRole,
} from "@suss/recognize";

const lastHandler = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

const WRAPS: RouteTableDeclaration = {
  roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
  joins: "asWritten",
  loops: [],
  roles: {
    group: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      wrappers: { from: 1 },
      children: { in: "receiver" },
    },
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "callback", at: 1 },
    },
    use: {
      role: "wraps",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    get: lastHandler("GET"),
  },
};

const GO = `package main

func admin(a Router) {
	a.use(audit)
	a.get("/stats", stats)
}

func main() {
	app := router()
	app.get("/early", early)
	app.use(logged)
	app.get("/a", first)
	v1 := app.group("/v1", versioned)
	v1.use(auth)
	v1.get("/b", second)
	app.use(late)
	app.get("/c", third)
	v1.get("/d", fourth)
	app.route("/admin", admin)
	app.group("/x").use(scoped).get("/y", chained)
}
`;

/** What TypeScript, Python and Ruby read from the same app. */
const EXPECTED = [
  "GET /early early",
  "GET /a first [logged]",
  "GET /v1/b second [logged versioned auth]",
  "GET /v1/d fourth [logged versioned auth]",
  "GET /c third [logged late]",
  "GET /admin/stats stats [logged late audit]",
  "GET /x/y chained [logged late scoped]",
];

afterAll(removePackProjects);

/** Each route by its method, path, handler and wrappers, with `+unread` for each registration whose wrappers did not all read. */
function said(...modules: ModuleOps[]): string[] {
  const set = composeAppRoutes(
    WRAPS,
    modules.map((module) => ({ module, displayPath: module.path() })),
  );
  return set.outcomes.map((outcome: RouteOutcome) => {
    if (outcome.kind !== "route" && outcome.reason !== "handlerSpread") {
      return outcome.reason;
    }
    const wrappers = [
      ...(outcome.wrappers ?? []).map((one) => one.source?.()),
      ...(outcome.wrappersUnread ?? []).map(() => "+unread"),
    ];
    const around = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
    const handler = outcome.kind === "route" ? outcome.handler.source?.() : "?";
    return `${outcome.method} ${outcome.path} ${handler}${around}`;
  });
}

describe("middleware registered on a router as a statement, read from Go", () => {
  it("runs around the routes and scopes made on the router after it", async () => {
    const at = await packProject({ "main.go": GO });

    expect(said(at.module("main.go"))).toEqual(EXPECTED);
  });

  it("runs a function handed the router where it is called, wherever the project writes it", async () => {
    const at = await packProject({
      "main.go": `package main

import "example.com/app/guard"

func secured(r Router) {
	guard.Protect(r)
	r.get("/me", me)
}

func open(r Router) {
	r.get("/login", login)
}

func both(r Router) {
	open(r)
	secured(r)
}

func main() {
	app := router()
	both(app)
	app.get("/after", after)
}
`,
      "guard/guard.go": `package guard

func Protect(r Router) {
	r.use(auth).use(audit)
}
`,
    });
    const files = ["main.go", "guard/guard.go"].map((file) => at.module(file));
    const expected = [
      "GET /login login",
      "GET /me me [auth audit]",
      "GET /after after [auth audit]",
    ];

    expect(said(...files)).toEqual(expected);
    expect(said(...files.reverse())).toEqual(expected);
  });

  it("gives each router what a function called for both registers on it", async () => {
    const at = await packProject({
      "main.go": `package main

func protect(r Router, guard Handler) {
	r.use(guard)
}

func main() {
	one := router()
	protect(one, auth)
	one.get("/one", first)
	two := router()
	two.get("/early", early)
	protect(two, audit)
	two.get("/two", second)
}
`,
    });

    expect(said(at.module("main.go"))).toEqual([
      "GET /one first [auth]",
      "GET /early early",
      "GET /two second [audit]",
    ]);
  });

  it("runs a function that reads the router from around it where it is called: a closure, and one over a package's variable", async () => {
    const at = await packProject({
      "closure.go": `package main

func closure() {
	app := router()
	protect := func() {
		app.use(auth)
		app.get("/me", me)
	}
	app.get("/login", login)
	protect()
	app.get("/after", after)
}
`,
      "variable/variable.go": `package variable

var app = router()

func protect() {
	app.use(auth)
}

func routes() {
	app.get("/routed", routed)
}

func main() {
	app.get("/open", open)
	protect()
	routes()
}
`,
    });

    expect(said(at.module("closure.go"))).toEqual([
      "GET /login login",
      "GET /me me [auth]",
      "GET /after after [auth]",
    ]);
    expect(said(at.module("variable/variable.go"))).toEqual([
      "GET /open open",
      "GET /routed routed [auth]",
    ]);
  });

  it("keeps what a test registers on the router it builds off the routes the program makes on its own", async () => {
    const at = await packProject({
      "a_test.go": `package main

func TestApp(t *T) {
	app := build()
	app.use(faked)
	app.get("/test", tested)
}
`,
      "main.go": `package main

func build() Router {
	app := router()
	app.use(logged)
	return app
}

func main() {
	app := build()
	app.get("/a", first)
	app.get("/b", second)
}
`,
    });

    expect(said(at.module("a_test.go"), at.module("main.go")).sort()).toEqual([
      "GET /a first [logged]",
      "GET /b second [logged]",
      "GET /test tested [logged faked]",
    ]);
  });

  it("keeps a registration that spreads a list into its arguments as one whose wrappers did not all read", async () => {
    const at = await packProject({
      "main.go": `package main

func main() {
	app := router()
	app.use(logged, more...)
	app.get("/a", first)
}
`,
    });

    expect(said(at.module("main.go"))).toEqual([
      "GET /a first [logged +unread]",
    ]);
  });
});

describe("a slice spread into a registration, read from Go", () => {
  it("reads each entry of one written in full, in place or behind a local name", async () => {
    const at = await packProject({
      "main.go": `package main

func main() {
	app := router()
	mws := []Handler{logged, audit}
	var hs = []Handler{auth, show}
	app.use(mws...)
	app.get("/named", hs...)
	app.get("/after", limited, hs...)
	app.get("/placed", []Handler{show}...)
}
`,
    });

    expect(said(at.module("main.go"))).toEqual([
      "GET /named show [logged audit auth]",
      "GET /after show [logged audit limited auth]",
      "GET /placed show [logged audit]",
    ]);
  });

  it("gives the route no handler, and middleware it could not read, for a slice written any other way", async () => {
    const at = await packProject({
      "main.go": `package main

var shared = []Handler{auth, show}

func made() []Handler { return []Handler{auth, show} }

func handle(app Router, hs ...Handler) {
	app.get("/param", hs...)
}

func main() {
	app := router()
	grown := []Handler{auth}
	grown = append(grown, show)
	set := []Handler{auth}
	set[0] = show
	handed := []Handler{auth}
	fill(&handed)
	keyed := []Handler{1: show, 0: auth}
	app.get("/grown", limited, grown...)
	app.get("/set", set...)
	app.get("/handed", handed...)
	app.get("/keyed", keyed...)
	app.get("/shared", shared...)
	app.get("/made", made()...)
	handle(app, auth, show)
}
`,
    });

    expect(said(at.module("main.go"))).toEqual([
      "GET /grown ? [limited +unread]",
      "GET /set ? [+unread]",
      "GET /handed ? [+unread]",
      "GET /keyed ? [+unread]",
      "GET /shared ? [+unread]",
      "GET /made ? [+unread]",
      "GET /param ? [+unread]",
    ]);
  });
});
