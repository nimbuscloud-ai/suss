import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  bindGoProject,
  discoverGoProject,
  emitGoFacts,
  goResponseBranches,
  goRouteUnits,
  readGoFiles,
} from "@suss/adapter-go";
import { Database } from "@suss/datalog";

import goNetHttpFramework, { declares } from "./index.js";

import type { RawTerminal } from "@suss/extractor";

const GO_MOD = "module example.com/app\n\ngo 1.22\n";

interface MuxRoute {
  /** `GET /orders/{id}`, or `?` for a method or path suss couldn't read. */
  readonly route: string;
  /** The function or method that serves it. */
  readonly handler: string;
  /** The middleware it runs behind, outermost first. */
  readonly behind: readonly string[];
  /** Why the route has no path, when it has none. */
  readonly unread: string | undefined;
  /**
   * What each path through the handler sends, with the paths that end by
   * returning last. A status, its source text in parentheses when suss
   * couldn't read it, `unread` when code outside the run sends it, or the
   * kind of ending for a path that sends nothing, such as `throw`.
   */
  readonly sends: readonly string[];
}

const projects: string[] = [];

afterEach(() => {
  for (const root of projects.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeProject(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-net-http-")),
  );
  projects.push(root);
  for (const [name, text] of Object.entries({ "go.mod": GO_MOD, ...files })) {
    fs.writeFileSync(path.join(root, name), text);
  }
  return root;
}

function said(terminal: RawTerminal): string {
  if (terminal.kind !== "response") {
    return terminal.kind;
  }

  const status = terminal.statusCode;
  if (terminal.unreadSend === true || status === null) {
    return "unread";
  }
  const doubt = terminal.statusDoubt === undefined ? "" : "?";
  return status.type === "literal"
    ? `${status.value}${doubt}`
    : `(${status.sourceText})`;
}

/** Every route the pack finds in a project of these files, with what its handler sends. */
async function muxRoutes(files: Record<string, string>): Promise<MuxRoute[]> {
  const root = writeProject(files);
  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  const pack = goNetHttpFramework();
  const { routes } = goRouteUnits(
    read.files.map((parsed) => ({
      parsed,
      displayPath: path.relative(root, parsed.path),
    })),
    [pack],
    db,
  );

  return routes.map(({ structure, fn }) => {
    const semantics = structure.boundaryBinding?.semantics;
    const responses =
      fn === null
        ? null
        : goResponseBranches(fn, {
            run: { db, facts, read },
            file: path.resolve(root, structure.identity.file),
            patterns: pack,
            parameters: structure.parameters,
          });
    return {
      route:
        semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path ?? "?"}`
          : "?",
      handler: structure.identity.name,
      behind: (structure.wrappers ?? []).map((one) => one.name),
      unread: structure.unreadBinding,
      sends: (responses?.branches ?? []).map(({ terminal }) => said(terminal)),
    };
  });
}

const SHOW = `
func show(w http.ResponseWriter, r *http.Request) {}
`;

/** A program with the statements in `main`, after it builds `mux`. */
const inMain = (imports: string, statements: string, rest = SHOW): string =>
  `package main

import (${imports})
${rest}
func main() {
	mux := http.NewServeMux()
	${statements}
}
`;

async function routesOf(statements: string, rest = SHOW): Promise<string[]> {
  const found = await muxRoutes({
    "main.go": inMain(`"net/http"`, statements, rest),
  });
  return found.map(({ route, handler }) => `${route} ${handler}`);
}

/** What a handler with this body sends on each of its paths. */
async function sends(
  body: string,
  { imports = `"net/http"`, rest = "" } = {},
): Promise<readonly string[]> {
  const [route] = await muxRoutes({
    "main.go": inMain(
      imports,
      `mux.HandleFunc("/orders", orders)`,
      `${rest}
func orders(w http.ResponseWriter, r *http.Request) {
	${body}
}
`,
    ),
  });
  return route?.sends ?? [];
}

describe("the routes on a ServeMux", () => {
  it("reads the method and the wildcards of a Go 1.22 pattern", async () => {
    expect(
      await routesOf(`
	mux.HandleFunc("GET /orders/{id}", show)
	mux.HandleFunc("POST /orders", show)
	mux.HandleFunc("GET /files/{path...}", show)
	mux.HandleFunc("GET /{$}", show)`),
    ).toEqual([
      "GET /orders/{id} show",
      "POST /orders show",
      "GET /files/{path*} show",
      "GET / show",
    ]);
  });

  it("serves every method where the pattern has none, and everything under a trailing slash", async () => {
    expect(
      await routesOf(`
	mux.HandleFunc("/health", show)
	mux.HandleFunc("/static/", show)
	mux.HandleFunc("/", show)`),
    ).toEqual(["* /health show", "* /static/* show", "* /* show"]);
  });

  it("follows Handle to the function a value serves through, and to the one behind middleware", async () => {
    const found = await muxRoutes({
      "main.go": inMain(
        `"net/http"`,
        `
	mux.Handle("GET /plain", http.HandlerFunc(show))
	mux.Handle("GET /api", &api{})
	mux.Handle("GET /logged", logged(http.HandlerFunc(show)))`,
        `${SHOW}
type api struct{}

func (a *api) ServeHTTP(w http.ResponseWriter, r *http.Request) {}

func logged(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}
`,
      ),
    });
    expect(
      found.map(({ route, handler, behind }) => [route, handler, ...behind]),
    ).toEqual([
      ["GET /plain", "show"],
      ["GET /api", "api.ServeHTTP"],
      ["GET /logged", "show", "logged"],
    ]);
  });

  it("finds the routes a function registers on the mux it is given, in another file", async () => {
    const found = await muxRoutes({
      "main.go": `package main

import "net/http"

func main() {
	mux := http.NewServeMux()
	register(mux)
}
`,
      "routes.go": `package main

import "net/http"
${SHOW}
func register(mux *http.ServeMux) {
	mux.HandleFunc("GET /orders", show)
}
`,
    });
    expect(found.map(({ route }) => route)).toEqual(["GET /orders"]);
  });

  it("finds the routes on a mux built with new", async () => {
    const found = await muxRoutes({
      "main.go": `package main

import "net/http"
${SHOW}
func main() {
	mux := new(http.ServeMux)
	mux.HandleFunc("GET /orders", show)
}
`,
    });
    expect(found.map(({ route }) => route)).toEqual(["GET /orders"]);
  });

  it.each([
    [
      "net/http's own mux",
      `http.HandleFunc("GET /orders", show)
	http.ListenAndServe(":80", nil)`,
      "GET /orders",
    ],
    [
      "a declared mux",
      `var mux http.ServeMux
	mux.HandleFunc("GET /orders", show)
	http.ListenAndServe(":80", &mux)`,
      "GET /orders",
    ],
    [
      "a mux behind StripPrefix",
      `mux := &http.ServeMux{}
	mux.HandleFunc("GET /orders", show)
	http.Handle("/v1/", http.StripPrefix("/v1", mux))
	http.ListenAndServe(":80", nil)`,
      "GET /v1/orders",
    ],
  ])("finds the routes on %s", async (_, statements, route) => {
    const found = await muxRoutes({
      "main.go": `package main

import "net/http"
${SHOW}
func main() {
	${statements}
}
`,
    });
    expect(found.map((one) => `${one.route} ${one.handler}`)).toEqual([
      `${route} show`,
    ]);
  });

  it("reads net/http's own constant for the method in front of a path", async () => {
    expect(
      await routesOf(`
	mux.HandleFunc(http.MethodGet+" /orders", show)
	mux.Handle(http.MethodPost+" /orders", http.HandlerFunc(show))`),
    ).toEqual(["GET /orders show", "POST /orders show"]);
  });

  it("joins a pattern written in pieces, and says why one it can't read has no path", async () => {
    const found = await muxRoutes({
      "main.go": inMain(
        `"net/http"; "os"`,
        `
	const base = "/api"
	mux.HandleFunc("GET "+base+"/orders", show)
	mux.HandleFunc("GET "+os.Getenv("PREFIX")+"/items", show)`,
      ),
    });
    expect(found.map(({ route }) => route)).toEqual(["GET /api/orders", "? ?"]);
    expect(found[1]?.unread).toContain(
      "suss could not settle the route's path to one string",
    );
  });

  it("leaves out a HandleFunc on a type of the project's own", async () => {
    const found = await muxRoutes({
      "main.go": `package main

import "net/http"
${SHOW}
type table struct{}

func (t *table) HandleFunc(path string, handler http.HandlerFunc) {}

func main() {
	t := &table{}
	t.HandleFunc("/orders", show)
}
`,
    });
    expect(found).toEqual([]);
  });
});

describe("what a handler sends", () => {
  it("sends 200 when the handler never writes a status", async () => {
    expect(await sends("")).toEqual(["200"]);
    expect(await sends(`w.Header().Set("Allow", "GET")`)).toEqual(["200"]);
    expect(await sends(`w.Write([]byte("ok"))`)).toEqual(["200"]);
  });

  it("sends the status of the first WriteHeader on the path", async () => {
    expect(await sends("w.WriteHeader(http.StatusNoContent)")).toEqual(["204"]);
    expect(await sends("w.WriteHeader(202)\n\tw.WriteHeader(500)")).toEqual([
      "202",
    ]);
    expect(await sends("w.WriteHeader(201)\n\tw.Write(nil)")).toEqual(["201"]);
  });

  it("gives each path its own status, a bare return included", async () => {
    expect(
      await sends(`if r.URL.Path == "" {
		w.WriteHeader(400)
		return
	}
	if r.Method == "POST" {
		w.WriteHeader(201)
	}
	w.Write(nil)`),
    ).toEqual(["201", "200", "400"]);
  });

  it.each([
    [`http.Error(w, "no", http.StatusForbidden)`, "403"],
    ["http.NotFound(w, r)", "404"],
    [`http.Redirect(w, r, "/login", http.StatusSeeOther)`, "303"],
  ])("reads the status %s sends", async (body, status) => {
    expect(await sends(body)).toEqual([status]);
  });

  it.each([
    [`fmt.Fprint(w, "ok")`, `"fmt"`],
    [`fmt.Fprintf(w, "%d", 1)`, `"fmt"`],
    [`fmt.Fprintln(w, "ok")`, `"fmt"`],
    [`io.WriteString(w, "ok")`, `"io"`],
    ["io.Copy(w, r.Body)", `"io"`],
    ["io.CopyBuffer(w, r.Body, nil)", `"io"`],
    ["io.CopyN(w, r.Body, 8)", `"io"`],
    ["json.NewEncoder(w).Encode(1)", `"encoding/json"`],
  ])("sends the status written before %s", async (body, module) => {
    const imports = `"net/http"; ${module}`;
    expect(await sends(body, { imports })).toEqual(["200"]);
    expect(
      await sends(`w.WriteHeader(http.StatusCreated)\n\t${body}`, { imports }),
    ).toEqual(["201"]);
  });

  it("sends 200 on a flush, whatever is written after it", async () => {
    expect(
      await sends("w.(http.Flusher).Flush()\n\tw.WriteHeader(201)"),
    ).toEqual(["200"]);
    // The controller's `Flush` returns an error where it couldn't, and the 201 is sent then.
    expect(
      await sends(
        "http.NewResponseController(w).Flush()\n\tw.WriteHeader(201)",
      ),
    ).toEqual(["201?"]);
  });

  it.each([
    "r.Body = http.MaxBytesReader(w, r.Body, 1024)",
    `http.SetCookie(w, &http.Cookie{Name: "a"})`,
    "http.NewResponseController(w).EnableFullDuplex()",
    `w.(http.Pusher).Push("/app.js", nil)`,
  ])("is sure of a status written after %s", async (before) => {
    expect(await sends(`${before}\n\tw.WriteHeader(201)`)).toEqual(["201"]);
  });

  it("reads a status written after the encoder is built and before it encodes", async () => {
    expect(
      await sends(
        `encoder := json.NewEncoder(w)
	w.WriteHeader(201)
	encoder.Encode(1)`,
        { imports: `"net/http"; "encoding/json"` },
      ),
    ).toEqual(["201"]);
  });

  it("follows the writer into a helper, with the status its caller passes", async () => {
    expect(
      await sends(
        `if r.URL.Path == "" {
		reply(w, 404, nil)
		return
	}
	reply(w, 200, 1)`,
        {
          imports: `"net/http"; "encoding/json"`,
          rest: `
func reply(w http.ResponseWriter, code int, body any) {
	w.WriteHeader(code)
	json.NewEncoder(w).Encode(body)
}
`,
        },
      ),
    ).toEqual(["404", "200"]);
  });

  it("claims no status where code outside the run sends the response", async () => {
    expect(await sends(`http.ServeFile(w, r, "index.html")`)).toEqual([
      "unread",
    ]);
  });

  it("keeps the source of a status it can't settle", async () => {
    expect(
      await sends("w.WriteHeader(statusOf(r))", {
        rest: "\nfunc statusOf(r *http.Request) int { return len(r.URL.Path) }\n",
      }),
    ).toEqual(["(statusOf(r))"]);
  });

  it("has no response on a path that panics", async () => {
    expect(await sends(`panic("no")`)).toEqual(["throw"]);
  });
});

describe("what the pack declares", () => {
  it("ships with Go, so no manifest names it", () => {
    expect(declares).toMatchObject({
      kind: "framework",
      dependencies: [],
      shippedWith: "go",
      sides: [{ semantics: "rest", role: "provider" }],
    });
    for (const [source, isMatch] of [
      ["mux := http.NewServeMux()", true],
      [`http.HandleFunc("/orders", show)`, true],
      ["var mux http.ServeMux", true],
      ["func logged(next http.Handler) http.Handler", false],
    ] as const) {
      expect(declares.sourcePattern?.test(source), source).toBe(isMatch);
    }
    expect(goNetHttpFramework().name).toBe("go-net-http");
  });
});
