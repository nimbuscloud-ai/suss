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
  goUnitSummary,
  readGoFiles,
} from "@suss/adapter-go";
import { restBinding, withServedBesideMetadata } from "@suss/behavioral-ir";
import { checkAll } from "@suss/checker";
import { Database } from "@suss/datalog";
import { assembleSummary } from "@suss/extractor";

import gorillaMuxFramework, { declares } from "./index.js";

import type { GoRoutePack } from "@suss/adapter-go";
import type {
  BehavioralSummary,
  ConfidenceInfo,
  ServedBesideEntry,
} from "@suss/behavioral-ir";
import type { RawTerminal, RouteRole } from "@suss/extractor";

const GO_MOD = `module example.com/app

go 1.22

require github.com/gorilla/mux v1.8.1
`;

const SERVE_MUX_ROLE: RouteRole = {
  role: "serves",
  methods: { inPath: { unstated: ["*"] } },
  path: [{ at: 0 }],
  handler: { value: [{ at: 1 }] },
};

const NET_HTTP_SERVE_MUX: GoRoutePack = {
  name: "net-http",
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
        loops: ["for"],
        roles: { Handle: SERVE_MUX_ROLE, HandleFunc: SERVE_MUX_ROLE },
      },
      sharedRouter: {
        named: "DefaultServeMux",
        builtBy: "NewServeMux",
      },
      pathSyntax: "serveMux",
      inputMapping: {
        type: "positionalParams",
        params: [
          { position: 0, role: "response" },
          { position: 1, role: "request" },
        ],
      },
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

interface MuxRoute {
  readonly route: string;
  readonly handler: string;
  readonly behind: readonly string[];
  readonly unread: string | undefined;
  readonly sends: readonly string[];
  readonly confidence: ConfidenceInfo;
  readonly summary: BehavioralSummary;
}

const projects: string[] = [];

afterEach(() => {
  for (const root of projects.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeProject(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-gorilla-mux-")),
  );
  projects.push(root);
  for (const [name, text] of Object.entries({ "go.mod": GO_MOD, ...files })) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text);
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
  return status.type === "literal"
    ? String(status.value)
    : `(${status.sourceText})`;
}

async function readMuxProject(
  files: Record<string, string>,
  extraPacks: readonly GoRoutePack[] = [],
): Promise<{
  routes: MuxRoute[];
  beside: readonly ServedBesideEntry[];
}> {
  const root = writeProject(files);
  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  const pack = gorillaMuxFramework();
  const units = goRouteUnits(
    read.files.map((parsed) => ({
      parsed,
      displayPath: path.relative(root, parsed.path),
    })),
    [pack, ...extraPacks],
    db,
  );

  const beside = units.servedBeside.get("gorilla-mux") ?? [];
  const routes = units.routes.map((unit) => {
    const { structure, fn } = unit;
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
    const rawSummary = goUnitSummary({
      ...unit,
      structure: {
        ...structure,
        branches: responses?.branches ?? [],
      },
    });
    const summary: BehavioralSummary = {
      ...rawSummary,
      metadata: withServedBesideMetadata(rawSummary.metadata, {
        pack: "gorilla-mux",
        entries: [...beside],
      }),
    };
    return {
      route:
        semantics?.name === "rest"
          ? `${semantics.method ?? "?"} ${semantics.path ?? "?"}`
          : "?",
      handler: structure.identity.name,
      behind: (structure.wrappers ?? []).map((one) => one.name),
      unread: structure.unreadBinding,
      sends: (responses?.branches ?? []).map(({ terminal }) => said(terminal)),
      confidence: summary.confidence,
      summary,
    };
  });

  return {
    routes,
    beside,
  };
}

async function muxRoutes(
  files: Record<string, string>,
  extraPacks: readonly GoRoutePack[] = [],
): Promise<MuxRoute[]> {
  return (await readMuxProject(files, extraPacks)).routes;
}

const HANDLERS = `
func getOrder(w http.ResponseWriter, r *http.Request) {}
func list(w http.ResponseWriter, r *http.Request) {}
func create(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusCreated) }
`;

function inMain(
  statements: string,
  rest = HANDLERS,
  extraImports = "",
): string {
  return `package main

import (
	"net/http"

	"github.com/gorilla/mux"
	${extraImports}
)

func main() {
	r := mux.NewRouter()
	${statements}
}

${rest}
`;
}

describe("@suss/framework-gorilla-mux", () => {
  it("declares github.com/gorilla/mux", () => {
    expect(declares.package).toBe("@suss/framework-gorilla-mux");
    expect(declares.dependencies).toEqual([
      { ecosystem: "go", name: "github.com/gorilla/mux" },
    ]);
  });

  it("reads chained Methods, regex path variables, unstated wildcard methods, Subrouter prefixes, middleware, PathPrefix subtrees, and Name across v1.7 and v1.8", async () => {
    const routes = await muxRoutes({
      "go.mod": `module example.com/app

go 1.22

require github.com/gorilla/mux v1.7.4
`,
      "main.go": `package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

func auth(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func getOrder(w http.ResponseWriter, r *http.Request) {}
func list(w http.ResponseWriter, r *http.Request) {}
func ping(w http.ResponseWriter, r *http.Request) {}
func staticFiles(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter().StrictSlash(true)
	r.HandleFunc("/orders/{id:[0-9]+}", getOrder).Methods("GET", "HEAD").Name("order")
	r.HandleFunc("/ping", ping)
	api := r.PathPrefix("/api").Subrouter()
	api.Use(auth)
	api.Handle("/items", http.HandlerFunc(list)).Methods(http.MethodGet)
	r.PathPrefix("/static/").Handler(http.HandlerFunc(staticFiles))
}
`,
    });

    expect(
      routes.map((r) => ({
        route: r.route,
        handler: r.handler,
        behind: r.behind,
        confidence: r.confidence.level,
      })),
    ).toEqual([
      {
        route: "GET /orders/{id}",
        handler: "getOrder",
        behind: [],
        confidence: "high",
      },
      {
        route: "HEAD /orders/{id}",
        handler: "getOrder",
        behind: [],
        confidence: "high",
      },
      { route: "* /ping", handler: "ping", behind: [], confidence: "high" },
      {
        route: "GET /api/items",
        handler: "list",
        behind: ["auth"],
        confidence: "high",
      },
      {
        route: "* /static/*",
        handler: "staticFiles",
        behind: [],
        confidence: "high",
      },
    ]);
  });

  it("keeps method and path at low confidence for narrowed routes, separates distinct handlers, and folds narrowed registrations on the same handler", async () => {
    const routes = await muxRoutes({
      "main.go": inMain(
        `
	r.HandleFunc("/orders", getOrder).Methods("GET").Queries("format", "json")
	r.HandleFunc("/orders", getOrder).Methods(http.MethodGet).Host("{sub}.example.com").Schemes("https")
	r.HandleFunc("/items", listV1).Methods("GET").Headers("X-Version", "1")
	r.HandleFunc("/items", listV2).Methods("GET").Headers("X-Version", "2")
`,
        `
${HANDLERS}
func listV1(w http.ResponseWriter, r *http.Request) {}
func listV2(w http.ResponseWriter, r *http.Request) {}
`,
      ),
    });

    expect(
      routes.map((r) => ({
        route: r.route,
        handler: r.handler,
        confidence: r.confidence,
      })),
    ).toEqual([
      {
        route: "GET /orders",
        handler: "getOrder",
        confidence: {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Queries`, `Host` and `Schemes`, which suss doesn't compare",
        },
      },
      {
        route: "GET /items",
        handler: "listV1",
        confidence: {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Headers`, which suss doesn't compare",
        },
      },
      {
        route: "GET /items",
        handler: "listV2",
        confidence: {
          source: "inferred_static",
          level: "low",
          reason:
            "this route also matches on `Headers`, which suss doesn't compare",
        },
      },
    ]);
  });

  it("reads a route kept in a variable across statements, and marks it unread when one statement is inside an if", async () => {
    const routes = await muxRoutes({
      "main.go": `package main

import (
	"net/http"
	"os"

	"github.com/gorilla/mux"
)

func getOrder(w http.ResponseWriter, r *http.Request) {}
func create(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	steady := r.Path("/steady")
	steady.Methods("GET")
	steady.HandlerFunc(getOrder)

	branched := r.Path("/branched")
	if os.Getenv("ALLOW_POST") != "" {
		branched.Methods("POST")
	}
	branched.HandlerFunc(create)
}
`,
    });

    expect(routes[0]?.route).toBe("GET /steady");
    expect(routes[0]?.handler).toBe("getOrder");
    expect(routes[0]?.unread).toBeUndefined();

    expect(routes[1]?.route).toBe("? ?");
    expect(routes[1]?.handler).toBe("create");
    expect(routes[1]?.unread).toContain("runs conditionally");
  });

  it("follows a Subrouter() handed to a project helper function in another package", async () => {
    const routes = await muxRoutes({
      "main.go": `package main

import (
	"example.com/app/admin"
	"github.com/gorilla/mux"
)

func main() {
	r := mux.NewRouter()
	sub := r.PathPrefix("/admin").Subrouter()
	admin.Register(sub)
}
`,
      "admin/routes.go": `package admin

import (
	"net/http"

	"github.com/gorilla/mux"
)

func audit(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(w, r)
	})
}

func users(w http.ResponseWriter, r *http.Request) {}

func Register(r *mux.Router) {
	r.Use(audit)
	r.HandleFunc("/users/{id}", users).Methods(http.MethodDelete)
}
`,
    });

    expect(
      routes.map((r) => ({
        route: r.route,
        handler: r.handler,
        behind: r.behind,
      })),
    ).toEqual([
      {
        route: "DELETE /admin/users/{id}",
        handler: "users",
        behind: ["audit"],
      },
    ]);
  });

  it("handles Methods with a variable, a constant, a settled spread slice, and unsettled values", async () => {
    const routes = await muxRoutes({
      "main.go": `package main

import (
	"net/http"
	"os"

	"github.com/gorilla/mux"
)

const putMethod = "PUT"

func dynamicVerbs() []string { return nil }
func h1(w http.ResponseWriter, r *http.Request) {}
func h2(w http.ResponseWriter, r *http.Request) {}
func h3(w http.ResponseWriter, r *http.Request) {}
func h4(w http.ResponseWriter, r *http.Request) {}
func h5(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	localVerb := "PATCH"
	r.HandleFunc("/from-var", h1).Methods(localVerb)
	r.HandleFunc("/from-const", h2).Methods(putMethod, http.MethodOptions)

	verbs := []string{"GET", "POST"}
	r.HandleFunc("/from-slice", h3).Methods(verbs...)

	r.HandleFunc("/dyn-var", h4).Methods(os.Getenv("VERB"))
	r.HandleFunc("/dyn-slice", h5).Methods(dynamicVerbs()...)
}
`,
    });

    expect(
      routes.slice(0, 5).map((r) => [r.route, r.handler, r.unread]),
    ).toEqual([
      ["PATCH /from-var", "h1", undefined],
      ["PUT /from-const", "h2", undefined],
      ["OPTIONS /from-const", "h2", undefined],
      ["GET /from-slice", "h3", undefined],
      ["POST /from-slice", "h3", undefined],
    ]);
    expect(routes[5]?.route).toBe("? ?");
    expect(routes[5]?.handler).toBe("h4");
    expect(routes[5]?.unread).toContain("HTTP method");
    expect(routes[6]?.route).toBe("? ?");
    expect(routes[6]?.handler).toBe("h5");
    expect(routes[6]?.unread).toContain("HTTP method");
  });

  it("emits no route and no gap for a chain without a handler or Subrouter or BuildOnly, and marks an unknown link unread with its name", async () => {
    const { routes, beside } = await readMuxProject({
      "main.go": inMain(
        `
	r.Path("/unused").Methods("GET")
	r.Path("/url-only/{id}").Name("order-url").BuildOnly()
	r.HandleFunc("/with-handler", getOrder).CustomMatcher("x")
	r.Path("/without-handler").CustomBuilder(list)
`,
      ),
    });

    expect(routes).toHaveLength(2);
    expect(routes[0]?.handler).toBe("getOrder");
    expect(routes[0]?.route).toBe("? ?");
    expect(routes[0]?.unread).toContain("`CustomMatcher`");

    expect(routes[1]?.route).toBe("? ?");
    expect(routes[1]?.unread).toContain("`CustomBuilder`");

    // Only the chain without a handler that stopped at `CustomBuilder` leaves a router-level gap;
    // `/unused` and `/url-only/{id}` produce neither a route nor a gap.
    expect(beside.map((entry) => entry.written)).toEqual(["CustomBuilder"]);
  });

  it("places a mux.NewRouter() mounted in net/http with http.Handle and with http.StripPrefix", async () => {
    const rootMounted = await muxRoutes(
      {
        "main.go": `package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

func getOrder(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/orders/{id}", getOrder).Methods(http.MethodGet)
	http.Handle("/", r)
	http.ListenAndServe(":8080", nil)
}
`,
      },
      [NET_HTTP_SERVE_MUX],
    );

    expect(
      rootMounted.filter((r) => r.handler === "getOrder").map((r) => r.route),
    ).toEqual(["GET /orders/{id}"]);

    const stripped = await muxRoutes(
      {
        "main.go": `package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

func getOrder(w http.ResponseWriter, r *http.Request) {}

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/orders/{id}", getOrder).Methods(http.MethodGet)
	http.Handle("/api/", http.StripPrefix("/api", r))
	http.ListenAndServe(":8080", nil)
}
`,
      },
      [NET_HTTP_SERVE_MUX],
    );

    expect(
      stripped.filter((r) => r.handler === "getOrder").map((r) => r.route),
    ).toEqual(["GET /api/orders/{id}"]);
  });

  it("reads response statuses, flushes, and standard-library neverSends calls", async () => {
    const routes = await muxRoutes({
      "main.go": `package main

import (
	"encoding/json"
	"net/http"
	"time"

	"github.com/gorilla/mux"
)

func respond(w http.ResponseWriter, r *http.Request) {
	if r.Header.Get("X-Bad") != "" {
		http.Error(w, "bad", http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(map[string]bool{"ok": true})
}

func stream(w http.ResponseWriter, r *http.Request) {
	w.(http.Flusher).Flush()
	w.WriteHeader(http.StatusInternalServerError)
}

func quiet(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "s", Value: "1"})
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now())
	_ = rc.SetWriteDeadline(time.Now())
	_ = rc.EnableFullDuplex()
	if p, ok := w.(http.Pusher); ok {
		_ = p.Push("/app.js", nil)
	}
	w.WriteHeader(http.StatusAccepted)
	_, _ = w.Write([]byte("queued"))
}

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/respond", respond).Methods("POST")
	r.HandleFunc("/stream", stream).Methods("GET")
	r.HandleFunc("/quiet", quiet).Methods("POST")
}
`,
    });

    expect(routes.find((r) => r.handler === "respond")?.sends).toEqual([
      "400",
      "201",
    ]);
    expect(routes.find((r) => r.handler === "stream")?.sends).toEqual(["200"]);
    expect(routes.find((r) => r.handler === "quiet")?.sends).toEqual(["202"]);
  });

  it("concatenates chained PathPrefix and Path links, intersects repeated Methods calls, and serves empty subrouter paths", async () => {
    const routes = await muxRoutes({
      "main.go": inMain(
        `
	r.PathPrefix("/api").Path("/orders").HandlerFunc(create).Methods("GET", "POST").Methods("POST")
	r.PathPrefix("/api").PathPrefix("/files").Handler(http.HandlerFunc(getOrder))
	r.HandleFunc("/dead", list).Methods("GET").Methods("POST")
	api := r.PathPrefix("/api").Subrouter()
	api.HandleFunc("", list).Methods("GET")
`,
      ),
    });

    expect(routes.map((r) => [r.route, r.handler])).toEqual([
      ["POST /api/orders", "create"],
      ["* /api/files/*", "getOrder"],
      ["GET /api", "list"],
    ]);
  });

  it('pairs a client calling /static with r.PathPrefix("/static").Handler(h) without reporting restMethodOnUnknownPath', async () => {
    const routes = await muxRoutes({
      "main.go": `package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

func staticFiles(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusOK)
}

func main() {
	r := mux.NewRouter()
	r.PathPrefix("/static").Handler(http.HandlerFunc(staticFiles))
}
`,
    });

    expect(routes.map((r) => r.route)).toEqual(["* /static/*"]);

    const clientCall = (name: string, callPath: string): BehavioralSummary =>
      assembleSummary({
        identity: {
          name,
          kind: "client",
          file: "client.go",
          range: { start: 1, end: 3 },
          span: { start: 0, end: 10 },
          exportName: name,
          exportPath: null,
        },
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: callPath,
          recognition: "net-http",
        }),
        parameters: [],
        branches: [],
        bodyContent: "statements",
        dependencyCalls: [],
        declaredContract: null,
      });

    const result = checkAll([
      ...routes.map((r) => r.summary),
      clientCall("fetchStaticRoot", "/static"),
      clientCall("fetchStaticAsset", "/static/app.js"),
      clientCall("fetchMissing", "/other"),
    ]);

    expect(result.pairs.map((p) => p.consumer).sort()).toEqual([
      "client.go::fetchStaticAsset",
      "client.go::fetchStaticRoot",
    ]);
    expect(
      result.findings
        .filter((f) => f.kind === "restMethodOnUnknownPath")
        .map((f) => f.consumer.summary),
    ).toEqual(["client.go::fetchMissing"]);
  });

  it("matches routes in registration order on a mux router while skipping narrowed routes and ServeMux", async () => {
    const { routes } = await readMuxProject(
      {
        "main.go": `package main

import (
	"net/http"

	"github.com/gorilla/mux"
)

func filtered(w http.ResponseWriter, r *http.Request) { w.WriteHeader(202) }
func byID(w http.ResponseWriter, r *http.Request)     { w.WriteHeader(200) }
func special(w http.ResponseWriter, r *http.Request)  { w.WriteHeader(201) }
func orderSpecial(w http.ResponseWriter, r *http.Request) { w.WriteHeader(201) }
func solo(w http.ResponseWriter, r *http.Request)     { w.WriteHeader(204) }
func muxExact(w http.ResponseWriter, r *http.Request) { w.WriteHeader(200) }

func main() {
	r := mux.NewRouter()
	r.HandleFunc("/items/{id}", filtered).Methods("GET").Queries("q", "{q}")
	r.HandleFunc("/items/special", special).Methods("GET")
	r.HandleFunc("/orders/{id}", byID).Methods("GET")
	r.HandleFunc("/orders/special", orderSpecial).Methods("GET")

	other := mux.NewRouter()
	other.HandleFunc("/solo", solo).Methods("GET")
	_ = http.ListenAndServe(":8081", other)

	sm := http.NewServeMux()
	sm.HandleFunc("GET /sm/{id}", byID)
	sm.HandleFunc("GET /sm/exact", muxExact)
	_ = http.ListenAndServe(":8082", sm)

	_ = http.ListenAndServe(":8080", r)
}
`,
      },
      [NET_HTTP_SERVE_MUX],
    );

    const call = (name: string, callPath: string): BehavioralSummary =>
      assembleSummary({
        identity: {
          name,
          kind: "client",
          file: "client.go",
          range: { start: 1, end: 3 },
          span: { start: 0, end: 10 },
          exportName: name,
          exportPath: null,
        },
        boundaryBinding: restBinding({
          transport: "http",
          method: "GET",
          path: callPath,
          recognition: "net-http",
        }),
        parameters: [],
        branches: [],
        bodyContent: "statements",
        dependencyCalls: [],
        declaredContract: null,
      });

    const result = checkAll([
      ...routes.map((r) => r.summary),
      call("getItemSpecial", "/items/special"),
      call("getOrderSpecial", "/orders/special"),
      call("getServeMuxExact", "/sm/exact"),
    ]);

    const providerFor = (consumerName: string) =>
      result.pairs.find((p) => p.consumer.endsWith(consumerName))?.provider;

    // A narrowed route with Queries() does not shadow /items/special registered after it.
    expect(providerFor("getItemSpecial")).toBe("main.go::special");
    // On gorilla/mux, /orders/{id} (byID) is registered before /orders/special and shadows it.
    expect(providerFor("getOrderSpecial")).toBe("main.go::byID");
    // On Go 1.22 ServeMux, specificity wins over registration order.
    expect(providerFor("getServeMuxExact")).toBe("main.go::muxExact");
  });
});
