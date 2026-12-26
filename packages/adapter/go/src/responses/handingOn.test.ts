import { afterEach, describe, expect, it } from "vitest";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import {
  MAKES_ERROR,
  NET_HTTP,
  ROUTER,
  sent,
} from "../__fixtures__/responseUnits.js";
import { GIN, MUX } from "../__fixtures__/routePacks.js";
import { goRouteUnits } from "../discovery.js";
import { goResponseBranches } from "../responses.js";

import type { StatusFrom, TerminalPattern } from "@suss/extractor";
import type { GoRoutePack } from "../discovery.js";
import type { GoResponsePatterns } from "../terminals.js";

afterEach(removePackProjects);

/**
 * What the middleware on a program's routes sends, by the name of the
 * middleware. Discovery finds the parameter the next handler comes in,
 * as it does in a whole run. A path that hands the request on is
 * `delegate`.
 */
async function sentAround(
  program: string,
  pack: GoRoutePack,
  patterns: GoResponsePatterns,
): Promise<Record<string, string[]>> {
  const at = await packProject({ "main.go": program });
  const { wrappers } = goRouteUnits(at.files(), [pack], at.db);
  return Object.fromEntries(
    wrappers.map(({ structure, fn, next }) => {
      const read = goResponseBranches(fn, {
        run: at,
        file: at.path(structure.identity.file),
        patterns,
        parameters: structure.parameters,
        next,
        isListed: next === null,
      });
      return [structure.identity.name, sent(read?.branches ?? [])];
    }),
  );
}

/** What `around` sends where it is middleware on a ServeMux route. */
async function sentByAround(middleware: string): Promise<string[]> {
  const imports = ["example.com/registry", "net/http"]
    .filter((path) => middleware.includes(`${path.split("/").pop()}.`))
    .map((path) => `import "${path}"\n`)
    .join("");
  const found = await sentAround(
    `package main

${imports}
${middleware}

func home(w http.ResponseWriter, r *http.Request) {}

func main() {
	mux := http.NewServeMux()
	mux.Handle("GET /", around(http.HandlerFunc(home)))
	http.ListenAndServe(":8080", mux)
}
`,
    MUX,
    NET_HTTP,
  );
  const [middle, ...others] = Object.values(found);
  expect(others).toEqual([]);
  return middle ?? [];
}

describe("middleware that calls the handler it was handed", () => {
  it("hands the request on there, and responds on its other paths", async () => {
    expect(
      await sentByAround(`func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "TRACE" {
			http.Error(w, "no", 405)
			return
		}
		next.ServeHTTP(w, r)
	})
}`),
    ).toEqual([
      '405 when r.Method == "TRACE"',
      'delegate none when not r.Method == "TRACE"',
    ]);
  });

  it("can call it as a function, when it takes an http.HandlerFunc", async () => {
    expect(
      await sentByAround(`func around(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) { next(w, r) }
}`),
    ).toEqual(["delegate none when always"]);
  });

  it("can give it another name first, or its ServeHTTP method", async () => {
    expect(
      await sentByAround(`func around(next http.Handler) http.Handler {
	inner := next
	serve := inner.ServeHTTP
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "GET" {
			inner.ServeHTTP(w, r)
			return
		}
		serve(w, r)
	})
}`),
    ).toEqual([
      'delegate none when r.Method == "GET"',
      'delegate none when not r.Method == "GET"',
    ]);
  });

  it("can hand it a writer of its own that keeps the status", async () => {
    expect(
      await sentByAround(`type recorder struct {
	http.ResponseWriter
	status int
}

func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recorded := &recorder{ResponseWriter: w}
		next.ServeHTTP(recorded, r)
	})
}`),
    ).toEqual(["delegate none when always"]);
  });

  it("can leave it to a helper it passes the handler to", async () => {
    expect(
      await sentByAround(`func pass(w http.ResponseWriter, r *http.Request, to http.Handler) {
	if r.Method == "TRACE" {
		http.NotFound(w, r)
		return
	}
	to.ServeHTTP(w, r)
}

func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { pass(w, r, next) })
}`),
    ).toEqual([
      '404 when r.Method == "TRACE"',
      'delegate none when not r.Method == "TRACE"',
    ]);
  });

  it("can return the handler's error, in a framework whose handlers return one", async () => {
    const roots = {
      kinds: { New: 0 },
      children: { in: "receiver" },
      in: "file",
    } as const;
    const web: GoRoutePack = {
      name: "made-up-web",
      protocol: "http",
      routes: [
        {
          table: {
            roots,
            from: ["example.com/web"],
            joins: "merged",
            loops: [],
            roles: {
              GET: {
                role: "serves",
                methods: ["GET"],
                path: [{ at: 0 }],
                handler: { value: [{ at: 1 }] },
              },
              Use: { role: "wraps", wrappers: { from: 0 } },
            },
          },
          pathSyntax: "colons",
          wrapperForm: "takesNext",
          handlerType: {
            importedFrom: ["example.com/web"],
            named: ["HandlerFunc"],
            takes: ["Context"],
          },
          inputMapping: {
            type: "positionalParams",
            params: [{ position: 0, role: "context" }],
          },
        },
      ],
    };

    expect(
      await sentAround(
        `package main

import "example.com/web"

func auth(next web.HandlerFunc) web.HandlerFunc {
	return func(c *web.Context) error {
		if c.Param("token") == "" {
			return web.NewHTTPError(401, "no token")
		}
		return next(c)
	}
}

func home(c *web.Context) error { return c.JSON(200, nil) }

func main() {
	app := web.New()
	app.Use(auth)
	app.GET("/", home)
}
`,
        web,
        { terminals: [...ROUTER.terminals, MAKES_ERROR] },
      ),
    ).toEqual({
      auth: [
        '401 when c.Param("token") == ""',
        'delegate none when not c.Param("token") == ""',
      ],
    });
  });
});

describe("middleware that is a handler, and hands the request on by returning", () => {
  const LAST_STATUS: StatusFrom = {
    earlier: { method: "Status", at: 0, on: "context", keeps: "last" },
    otherwise: 200,
  };
  const TO_THE_END: GoResponsePatterns = {
    terminals: [
      ...ROUTER.terminals,
      ...(["returnStatement", "functionFallthrough"] as const).map(
        (type): TerminalPattern => ({
          kind: "response",
          match: { type },
          extraction: {},
          statusFrom: LAST_STATUS,
        }),
      ),
    ],
  };
  const STOPS: GoResponsePatterns = {
    ...TO_THE_END,
    stopsChain: [{ on: "context", method: "Abort" }],
  };

  const sentByAuth = async (
    body: string,
    patterns = STOPS,
    others = "",
  ): Promise<string[] | undefined> => {
    const found = await sentAround(
      `package main

import "example.com/web"

func auth(c *web.Context) {
${body}
}
${others}
func home(c *web.Context) { c.JSON(200, nil) }

func main() {
	r := web.New()
	r.Use(auth)
	r.GET("/", home)
	r.Run()
}
`,
      GIN,
      patterns,
    );
    return found.auth;
  };

  const REFUSES = `	if c.Param("token") == "" {
		c.Status(401)
		c.Abort()
		return
	}`;

  it("ends where it stops the chain, and hands on where it doesn't", async () => {
    expect(await sentByAuth(REFUSES)).toEqual([
      '401 when c.Param("token") == ""',
      'delegate none when not c.Param("token") == ""',
    ]);
    expect(await sentByAuth("	c.Abort()\n	c.JSON(403, nil)")).toEqual([
      "403 when always",
    ]);
    expect(await sentByAuth("	c.Next()\n	return")).toEqual([
      "delegate none when always",
    ]);
  });

  it("reads a return like any handler's when the pack lists nothing that stops the chain", async () => {
    expect(await sentByAuth(REFUSES, TO_THE_END)).toEqual([
      '401 when c.Param("token") == ""',
      '200 when not c.Param("token") == ""',
    ]);
  });

  it("follows a helper that stops the chain, and is both where only some of its paths do or suss didn't read it", async () => {
    const stop = "\nfunc stop(c *web.Context) { c.Abort() }\n";
    const maybe =
      '\nfunc maybe(c *web.Context) {\n	if c.Param("a") == "" {\n		c.Abort()\n	}\n}\n';

    expect(await sentByAuth("	stop(c)", STOPS, stop)).toEqual([
      "200 when always",
    ]);
    expect(await sentByAuth("	maybe(c)", STOPS, maybe)).toEqual([
      "200 when always",
      "delegate none when always",
    ]);
    expect(await sentByAuth("	web.Check(c)")).toEqual([
      "unread web.Check(c) (unread) when always",
      "delegate none when always",
    ]);
  });
});

describe("middleware that returns a struct with the next handler in it", () => {
  const LOGGER = `type logger struct {
	prefix string
	next   http.Handler
}

func (l *logger) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == "TRACE" {
		http.Error(w, l.prefix, 405)
		return
	}
	l.next.ServeHTTP(w, r)
}
`;
  const HANDS_ON = [
    '405 when r.Method == "TRACE"',
    'delegate none when not r.Method == "TRACE"',
  ];

  it("hands the request on where the struct's method calls it", async () => {
    expect(
      await sentByAround(`${LOGGER}
func around(next http.Handler) http.Handler {
	return &logger{prefix: "a", next: next}
}`),
    ).toEqual(HANDS_ON);
  });

  it("can build the struct in a function, and give the handler straight back on another path", async () => {
    expect(
      await sentByAround(`${LOGGER}
var quiet bool

func newLogger(inner http.Handler) *logger { return &logger{next: inner} }

func around(next http.Handler) http.Handler {
	if quiet {
		return next
	}
	return newLogger(next)
}`),
    ).toEqual(HANDS_ON);
  });
});

describe("a status sent before the request is handed on", () => {
  it("is the one the route responds with", async () => {
    expect(
      await sentByAround(`func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(202)
		next.ServeHTTP(w, r)
	})
}`),
    ).toEqual(["202 when always"]);
  });

  it("is that one too when a helper hands the request on", async () => {
    expect(
      await sentByAround(`func forward(w http.ResponseWriter, r *http.Request, to http.Handler) { to.ServeHTTP(w, r) }

func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(202)
		forward(w, r, next)
	})
}`),
    ).toEqual(["202 when always"]);
  });
});

describe("code suss can't read that is passed the next handler", () => {
  it("may respond when it gets the response as well", async () => {
    expect(
      await sentByAround(`func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { registry.Serve(w, r, next) })
}`),
    ).toEqual(["unread registry.Serve(w, r, next) (unread) when always"]);
  });

  it("can't respond with the handler alone, so the status after it is certain", async () => {
    expect(
      await sentByAround(`func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		registry.Note(next)
		http.Error(w, "down", 503)
	})
}`),
    ).toEqual(["503 when always"]);
  });

  it("isn't the next handler when it is another one the program keeps", async () => {
    expect(
      await sentByAround(`var fallback = registry.Fallback()

func around(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "TRACE" {
			fallback.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}`),
    ).toEqual([
      'delegate none when not r.Method == "TRACE"',
      'unread fallback.ServeHTTP(w, r) (unread) when r.Method == "TRACE"',
    ]);
  });
});
