import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  bindGoProject,
  discoverGoProject,
  emitGoFacts,
  goRequestBodies,
  goResponseBranches,
  goRouteUnits,
  readGoFiles,
} from "@suss/adapter-go";
import { Database } from "@suss/datalog";
import {
  normalizePath,
  pairingKey,
  pairRank,
  restBinding,
  routePathAdmits,
} from "@suss/ir-core";

import chiFramework, { declares } from "./index.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { RawTerminal } from "@suss/extractor";

const GO_MOD = `module example.com/app

go 1.22

require (
	github.com/go-chi/chi/v5 v5.1.0
	github.com/go-chi/render v1.0.3
)
`;

interface ChiRoute {
  readonly route: string;
  readonly handler: string;
  readonly behind: readonly string[];
  readonly unread: string | undefined;
  readonly sends: readonly string[];
  readonly bodies: readonly string[];
}

const projects: string[] = [];

afterEach(() => {
  for (const root of projects.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function writeProject(files: Record<string, string>): string {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-chi-")),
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

async function readChiProject(files: Record<string, string>): Promise<{
  routes: ChiRoute[];
  beside: readonly ServedBesideEntry[];
}> {
  const root = writeProject(files);
  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  const pack = chiFramework();
  const units = goRouteUnits(
    read.files.map((parsed) => ({
      parsed,
      displayPath: path.relative(root, parsed.path),
    })),
    [pack],
    db,
  );

  const routes = units.routes.map(({ structure, fn }) => {
    const semantics = structure.boundaryBinding?.semantics;
    const file = path.resolve(root, structure.identity.file);
    const run = { db, facts, read };
    const responses =
      fn === null
        ? null
        : goResponseBranches(fn, {
            run,
            file,
            patterns: pack,
            parameters: structure.parameters,
          });
    const bodies =
      fn === null
        ? []
        : goRequestBodies(fn, {
            run,
            file,
            parameters: structure.parameters,
            from: ["request"],
            binders: pack.binders,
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
      bodies: bodies.map((one) => one.typeText ?? "?"),
    };
  });

  return {
    routes,
    beside: units.servedBeside.get("chi") ?? [],
  };
}

async function chiRoutes(files: Record<string, string>): Promise<ChiRoute[]> {
  return (await readChiProject(files)).routes;
}

const HANDLERS = `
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

	"github.com/go-chi/chi/v5"
	${extraImports}
)

func main() {
	r := chi.NewRouter()
	${statements}
}

${rest}
`;
}

describe("@suss/framework-chi", () => {
  it("declares both github.com/go-chi/chi/v5 and github.com/go-chi/chi", () => {
    expect(declares.package).toBe("@suss/framework-chi");
    expect(declares.dependencies).toEqual([
      { ecosystem: "go", name: "github.com/go-chi/chi/v5" },
      { ecosystem: "go", name: "github.com/go-chi/chi" },
    ]);
  });

  it("reads Route, Group, Mount with merged slashes, and regex or catch-all patterns", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Route("/api/v1", func(r chi.Router) {
		r.Get("/orders/{id:[0-9]+}", list)
		r.Mount("/", subRouter())
	})
	r.Get("/files/*", list)
`,
        `${HANDLERS}
func subRouter() chi.Router {
	sub := chi.NewRouter()
	sub.Post("/orders", create)
	return sub
}
`,
      ),
    });

    expect(routes.map((r) => [r.route, r.handler])).toEqual([
      ["GET /api/v1/orders/{id}", "list"],
      ["POST /api/v1/orders", "create"],
      ["GET /files/*", "list"],
    ]);
  });

  it("reads routers constructed with chi.NewMux(), new(chi.Mux), Group scopes, and NotFound", async () => {
    const { routes, beside } = await readChiProject({
      "main.go": `package main

import (
	"net/http"

	"github.com/go-chi/chi/v5"
)

func main() {
	a := chi.NewMux()
	a.Group(func(r chi.Router) {
		r.Use(logged)
		r.Put("/orders/{id}", list)
	})
	a.NotFound(missing)

	b := new(chi.Mux)
	b.Patch("/orders/{id}", create)
}

${HANDLERS}
func logged(next http.Handler) http.Handler { return next }
func missing(w http.ResponseWriter, r *http.Request) { http.NotFound(w, r) }
`,
    });

    expect(routes.map((r) => [r.route, r.handler, r.behind])).toEqual([
      ["PUT /orders/{id}", "list", ["logged"]],
      ["PATCH /orders/{id}", "create", []],
    ]);
    expect(
      beside.some(
        (entry) => entry.by === "unread" && entry.written?.endsWith("NotFound"),
      ),
    ).toBe(true);
  });

  it("reads github.com/go-chi/chi v1 routers as well as v5", async () => {
    const routes = await chiRoutes({
      "go.mod":
        "module example.com/app\n\ngo 1.22\n\nrequire github.com/go-chi/chi v1.5.5\n",
      "main.go": `package main

import (
	"net/http"

	"github.com/go-chi/chi"
)

func main() {
	r := chi.NewRouter()
	r.Get("/v1/orders/{id}", list)
}

${HANDLERS}
`,
    });

    expect(routes.map((r) => [r.route, r.handler])).toEqual([
      ["GET /v1/orders/{id}", "list"],
    ]);
  });

  it("keeps statuses certain past neverSends calls and treats w.(http.Flusher).Flush() as sending 200", async () => {
    const root = writeProject({
      "main.go": inMain(
        `
	r.Post("/upload", upload)
	r.Get("/stream", stream)
`,
        `
func upload(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "s"})
	_ = http.MaxBytesReader(w, r.Body, 1024)
	ctrl := http.NewResponseController(w)
	_ = ctrl.SetWriteDeadline(time.Time{})
	w.WriteHeader(http.StatusCreated)
}

func stream(w http.ResponseWriter, r *http.Request) {
	w.(http.Flusher).Flush()
	w.WriteHeader(http.StatusInternalServerError)
}
`,
        `"time"`,
      ),
    });
    const project = discoverGoProject(root);
    const read = await readGoFiles(project);
    const db = new Database();
    const facts = emitGoFacts(db, project, read);
    bindGoProject(db, { files: read.files, facts });
    const pack = chiFramework();
    const { routes } = goRouteUnits(
      read.files.map((parsed) => ({
        parsed,
        displayPath: path.relative(root, parsed.path),
      })),
      [pack],
      db,
    );

    const byName = Object.fromEntries(
      routes.map((unit) => {
        if (unit.fn === null) {
          throw new Error("expected handler function node");
        }
        const responses = goResponseBranches(unit.fn, {
          run: { db, facts, read },
          file: path.resolve(root, unit.structure.identity.file),
          patterns: pack,
          parameters: unit.structure.parameters,
        });
        return [
          unit.structure.identity.name,
          responses?.branches.map((b) => ({
            status: said(b.terminal),
            doubt: b.terminal.statusDoubt,
          })),
        ];
      }),
    );

    expect(byName).toEqual({
      upload: [{ status: "201", doubt: undefined }],
      stream: [{ status: "200", doubt: undefined }],
    });
  });

  it("keeps the first WriteHeader across w.Write, json.NewEncoder, and implicit 200 fallthrough", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Post("/orders", writeOrder)
	r.Get("/health", implicitOk)
`,
        `
func writeOrder(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(http.StatusCreated)
	w.WriteHeader(http.StatusAccepted)
	_ = json.NewEncoder(w).Encode(map[string]bool{"created": true})
}

func implicitOk(w http.ResponseWriter, r *http.Request) {}
`,
        `"encoding/json"`,
      ),
    });

    expect(routes.map((r) => [r.route, r.sends])).toEqual([
      ["POST /orders", ["201"]],
      ["GET /health", ["200"]],
    ]);
  });

  it("reads Use, With, Handle with an inline method, Method, MethodFunc, and StripPrefix", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Use(logged)
	r.With(requireAdmin).Get("/admin", list)
	r.Handle("POST /hook", http.HandlerFunc(create))
	r.MethodFunc("DELETE", "/orders/{id}", list)
`,
        `${HANDLERS}
func logged(next http.Handler) http.Handler { return next }
func requireAdmin(next http.Handler) http.Handler { return next }
`,
      ),
    });

    expect(routes.map((r) => [r.route, r.handler, r.behind])).toEqual([
      ["GET /admin", "list", ["logged", "requireAdmin"]],
      ["POST /hook", "create", ["logged"]],
      ["DELETE /orders/{id}", "list", ["logged"]],
    ]);
  });

  it("reads net/http terminals and go-chi/render responses", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Get("/orders/{id}", show)
	r.Delete("/orders/{id}", remove)
`,
        `
func show(w http.ResponseWriter, r *http.Request) {
	if r.URL.RawQuery == "" {
		http.Error(w, "missing query", http.StatusBadRequest)
		return
	}
	render.JSON(w, r, map[string]string{"ok": "true"})
}

func remove(w http.ResponseWriter, r *http.Request) {
	render.NoContent(w, r)
}
`,
        `"github.com/go-chi/render"`,
      ),
    });

    expect(routes.map((r) => [r.route, r.sends])).toEqual([
      ["GET /orders/{id}", ["400", "200"]],
      ["DELETE /orders/{id}", ["204"]],
    ]);
  });

  it("pairs subrouter root '/' under Route and Mount with client requests lacking a trailing slash", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Route("/articles", func(r chi.Router) {
		r.Get("/", list)
	})
	r.Mount("/admin", adminRouter())
`,
        `${HANDLERS}
func adminRouter() chi.Router {
	sub := chi.NewRouter()
	sub.Get("/", list)
	return sub
}
`,
      ),
    });

    expect(routes.map((r) => r.route)).toEqual([
      "GET /articles/",
      "GET /admin/",
    ]);
    for (const [recorded, bare] of [
      ["/articles/", "/articles"],
      ["/admin/", "/admin"],
    ] as const) {
      const provider = restBinding({
        transport: "http",
        method: "GET",
        path: recorded,
        recognition: "chi",
      });
      const consumer = restBinding({
        transport: "http",
        method: "GET",
        path: bare,
        recognition: "client",
      });
      expect(normalizePath(recorded)).toBe(bare);
      expect(routePathAdmits(recorded, bare)).toBe(true);
      expect(pairingKey(provider)).toBe(pairingKey(consumer));
      expect(pairRank(provider, consumer)).not.toBeNull();
    }
  });

  it("reads render.Status, render.DecodeJSON, and guarded Flush after WriteHeader without doubling", async () => {
    const routes = await chiRoutes({
      "main.go": inMain(
        `
	r.Post("/render-orders", createRender)
	r.Get("/items/{id}", showItem)
	r.Get("/header-wins", headerWins)
	r.Get("/status-then-write", statusThenWrite)
	r.Get("/cookie-flush", cookieFlush)
`,
        `
type Order struct {
	ID int \`json:"id"\`
}

func createRender(w http.ResponseWriter, r *http.Request) {
	var in Order
	if err := render.DecodeJSON(r.Body, &in); err != nil {
		render.Status(r, 400)
		render.Status(r, 422)
		render.JSON(w, r, map[string]string{"error": "bad"})
		return
	}
	render.Status(r, 201)
	render.Respond(w, r, in)
}

func showItem(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if id == "0" {
		render.Status(r, 404)
		render.PlainText(w, r, "missing")
		return
	}
	render.JSON(w, r, Order{ID: 1})
}

func headerWins(w http.ResponseWriter, r *http.Request) {
	w.WriteHeader(201)
	render.Status(r, 422)
	render.JSON(w, r, Order{ID: 1})
}

func statusThenWrite(w http.ResponseWriter, r *http.Request) {
	render.Status(r, 422)
	_, _ = w.Write([]byte("plain"))
}

func cookieFlush(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: "s", Value: "1"})
	w.WriteHeader(202)
	if f, ok := w.(http.Flusher); ok {
		f.Flush()
	}
}
`,
        `"github.com/go-chi/render"`,
      ),
    });

    expect(routes.map((r) => [r.route, r.sends, r.bodies])).toEqual([
      ["POST /render-orders", ["422", "201"], ["Order"]],
      ["GET /items/{id}", ["404", "200"], []],
      ["GET /header-wins", ["201"], []],
      ["GET /status-then-write", ["200"], []],
      ["GET /cookie-flush", ["202"], []],
    ]);
  });
});
