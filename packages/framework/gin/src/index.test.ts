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

import ginFramework, { declares, GIN_BINDERS } from "./index.js";

import type { ServedBesideEntry } from "@suss/behavioral-ir";
import type { RawTerminal } from "@suss/extractor";

const GO_MOD = `module example.com/app

go 1.22

require github.com/gin-gonic/gin v1.10.0
`;

interface GinRoute {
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
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-go-gin-")),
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
  const doubt = terminal.statusDoubt === undefined ? "" : "?";
  const status = terminal.statusCode;
  if (terminal.unreadSend === true || status === null) {
    return `unread${doubt}`;
  }
  return status.type === "literal"
    ? `${status.value}${doubt}`
    : `(${status.sourceText})${doubt}`;
}

async function readGinProject(files: Record<string, string>): Promise<{
  routes: GinRoute[];
  beside: readonly ServedBesideEntry[];
}> {
  const root = writeProject(files);
  const project = discoverGoProject(root);
  const read = await readGoFiles(project);
  const db = new Database();
  const facts = emitGoFacts(db, project, read);
  bindGoProject(db, { files: read.files, facts });
  const pack = ginFramework();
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
    const responses =
      fn === null
        ? null
        : goResponseBranches(fn, {
            run: { db, facts, read },
            file,
            patterns: pack,
            parameters: structure.parameters,
          });
    const decoded =
      fn === null
        ? []
        : goRequestBodies(fn, {
            run: { db, facts, read },
            file,
            parameters: structure.parameters,
            from: ["context"],
            binders: GIN_BINDERS,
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
      bodies: decoded.map((one) => one.typeText ?? "?"),
    };
  });

  return {
    routes,
    beside: units.servedBeside.get("gin") ?? [],
  };
}

async function ginRoutes(files: Record<string, string>): Promise<GinRoute[]> {
  return (await readGinProject(files)).routes;
}

const HANDLERS = `
func list(c *gin.Context) { c.JSON(200, nil) }
func create(c *gin.Context) { c.JSON(201, nil) }
`;

function inMain(
  statements: string,
  rest = HANDLERS,
  extraImports = "",
): string {
  return `package main

import (
	"github.com/gin-gonic/gin"
	${extraImports}
)

func main() {
	r := gin.Default()
	${statements}
}

${rest}
`;
}

describe("@suss/framework-gin", () => {
  it("declares the github.com/gin-gonic/gin Go dependency", () => {
    expect(declares.package).toBe("@suss/framework-gin");
    expect(declares.kind).toBe("framework");
    expect(declares.dependencies).toEqual([
      { ecosystem: "go", name: "github.com/gin-gonic/gin" },
    ]);
  });

  it("reads routes on gin.Default(), gin.New(), and new(gin.Engine)", async () => {
    const routes = await ginRoutes({
      "main.go": `package main

import "github.com/gin-gonic/gin"

func main() {
	a := gin.Default()
	a.GET("/default", list)

	b := gin.New()
	b.POST("/new", create)

	c := new(gin.Engine)
	c.DELETE("/allocated/:id", remove)
}

${HANDLERS}
func remove(c *gin.Context) { c.Status(204) }
`,
    });

    expect(routes.map((r) => [r.route, r.handler, r.sends])).toEqual([
      ["GET /default", "list", ["200"]],
      ["POST /new", "create", ["201"]],
      ["DELETE /allocated/{id}", "remove", ["204"]],
    ]);
  });

  it("normalizes :param and *wildcard segments and joins group paths with cleaned rules", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(`
	v1 := r.Group("/api/v1/")
	v1.GET("", list)
	v1.GET("/orders/:id", list)
	v1.GET("/files/*filepath", list)
	v1.POST("orders/", create)
`),
    });

    expect(routes.map((r) => r.route)).toEqual([
      "GET /api/v1/",
      "GET /api/v1/orders/{id}",
      "GET /api/v1/files/{filepath*}",
      "POST /api/v1/orders/",
    ]);
  });

  it("follows chained registrations because verb methods and Use return IRoutes", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(
        `
	r.Use(auth).GET("/orders", list).POST("/orders", create)
`,
        `${HANDLERS}
func auth(c *gin.Context) {}
`,
      ),
    });

    expect(routes.map((r) => [r.route, r.handler, r.behind])).toEqual([
      ["GET /orders", "list", ["auth"]],
      ["POST /orders", "create", ["auth"]],
    ]);
  });

  it("reads Any, Handle, Match, and all seven verb methods", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(`
	r.PUT("/orders/:id", list)
	r.PATCH("/orders/:id", list)
	r.HEAD("/orders/:id", list)
	r.OPTIONS("/orders/:id", list)
	r.Any("/ping", list)
	r.Handle("PURGE", "/cache", list)
	r.Match([]string{"GET", "POST"}, "/hook", create)
`),
    });

    expect(routes.map((r) => r.route)).toEqual([
      "PUT /orders/{id}",
      "PATCH /orders/{id}",
      "HEAD /orders/{id}",
      "OPTIONS /orders/{id}",
      "* /ping",
      "PURGE /cache",
      "GET /hook",
      "POST /hook",
    ]);
  });

  it("collects Use, Group, and per-route middleware before the last handler, including middleware factories", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(
        `
	r.Use(cors)
	admin := r.Group("/admin", requireRole("admin"))
	admin.GET("/users", audit, list)
`,
        `${HANDLERS}
func cors(c *gin.Context) {}
func audit(c *gin.Context) {}
func requireRole(role string) gin.HandlerFunc {
	return func(c *gin.Context) {}
}
`,
      ),
    });

    expect(routes).toHaveLength(1);
    expect(routes[0]?.route).toBe("GET /admin/users");
    expect(routes[0]?.handler).toBe("list");
    expect(routes[0]?.behind).toEqual(["cors", "requireRole", "audit"]);
  });

  it("expands project route-registration helpers and range loops over literal slices", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(
        `
	for _, version := range []string{"v1", "v2"} {
		group := r.Group("/" + version)
		registerOrders(group)
	}
`,
        `${HANDLERS}
func registerOrders(rg *gin.RouterGroup) {
	rg.GET("/orders", list)
	rg.POST("/orders", create)
}
`,
      ),
    });

    expect(routes.map((r) => r.route)).toEqual([
      "GET /v1/orders",
      "POST /v1/orders",
      "GET /v2/orders",
      "POST /v2/orders",
    ]);
  });

  it("unwraps gin.WrapF and gin.WrapH to the underlying function or ServeHTTP method", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(
        `
	r.GET("/health", gin.WrapF(health))
	r.GET("/proxy", gin.WrapH(proxyHandler{}))
`,
        `
func health(w http.ResponseWriter, r *http.Request) {}

type proxyHandler struct{}

func (proxyHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {}
`,
        `"net/http"`,
      ),
    });

    expect(routes.map((r) => [r.route, r.handler])).toEqual([
      ["GET /health", "health"],
      ["GET /proxy", "proxyHandler.ServeHTTP"],
    ]);
  });

  it("treats a leading runtime prefix as deploymentBase and records NoRoute and Static in servedBeside", async () => {
    const { routes, beside } = await readGinProject({
      "main.go": inMain(
        `
	base := os.Getenv("BASE_PATH")
	api := r.Group(base)
	api.GET("/orders", list)
	r.Static("/assets", "./public")
	r.NoRoute(notFound)
`,
        `${HANDLERS}
func notFound(c *gin.Context) { c.Status(404) }
`,
        `"os"`,
      ),
    });

    expect(routes.map((r) => r.route)).toEqual(["GET {BASE_PATH}/orders"]);
    expect(beside.some((entry) => entry.path?.startsWith("/assets"))).toBe(
      true,
    );
    expect(
      beside.some(
        (entry) => entry.by === "unread" && entry.written?.endsWith("NoRoute"),
      ),
    ).toBe(true);
  });

  it("keeps statuses certain after context.WithTimeout(c, ...) and declares startsServer methods", async () => {
    expect(ginFramework().routes?.[0]?.startsServer).toEqual([
      "Run",
      "RunTLS",
      "RunUnix",
      "RunFd",
      "RunListener",
    ]);

    const root = writeProject({
      "main.go": inMain(
        `
	r.GET("/orders", withDeadline)
	_ = r.Run(":8080")
`,
        `
func withDeadline(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c, time.Second)
	defer cancel()
	_ = ctx
	c.JSON(http.StatusOK, gin.H{"ok": true})
}
`,
        `"context"\n\t"net/http"\n\t"time"`,
      ),
    });
    const project = discoverGoProject(root);
    const read = await readGoFiles(project);
    const db = new Database();
    const facts = emitGoFacts(db, project, read);
    bindGoProject(db, { files: read.files, facts });
    const pack = ginFramework();
    const { routes } = goRouteUnits(
      read.files.map((parsed) => ({
        parsed,
        displayPath: path.relative(root, parsed.path),
      })),
      [pack],
      db,
    );
    const unit = routes[0];
    if (unit === undefined || unit.fn === null) {
      throw new Error("expected handler function node");
    }
    const responses = goResponseBranches(unit.fn, {
      run: { db, facts, read },
      file: path.resolve(root, unit.structure.identity.file),
      patterns: pack,
      parameters: unit.structure.parameters,
    });
    expect(responses?.branches).toHaveLength(1);
    expect(responses?.branches[0]?.terminal.statusCode).toEqual({
      type: "literal",
      value: 200,
    });
    expect(responses?.branches[0]?.terminal.statusDoubt).toBeUndefined();
  });

  it("reads JSON, abort, string, redirect, earlier c.Status, implicit 200, and response helpers", async () => {
    const routes = await ginRoutes({
      "main.go": inMain(
        `
	r.POST("/orders", handleCreate)
	r.DELETE("/orders/:id", handleDelete)
	r.GET("/redirect", handleRedirect)
	r.GET("/empty", handleImplicit)
`,
        `
type CreateOrderInput struct {
	Quantity int \`json:"quantity"\`
}

func respondErr(c *gin.Context, code int, msg string) {
	c.AbortWithStatusJSON(code, gin.H{"error": msg})
}

func handleCreate(c *gin.Context) {
	var input CreateOrderInput
	if err := c.ShouldBindJSON(&input); err != nil {
		respondErr(c, http.StatusBadRequest, "invalid body")
		return
	}
	if input.Quantity <= 0 {
		c.String(http.StatusUnprocessableEntity, "bad quantity")
		return
	}
	c.PureJSON(http.StatusCreated, input)
}

func handleDelete(c *gin.Context) {
	c.Status(http.StatusAccepted)
	c.Status(http.StatusNoContent)
}

func handleRedirect(c *gin.Context) {
	c.Redirect(http.StatusMovedPermanently, "/v2/orders")
}

func handleImplicit(c *gin.Context) {}
`,
        `"net/http"`,
      ),
    });

    expect(
      routes.map((r) => ({
        route: r.route,
        sends: r.sends,
        bodies: r.bodies,
      })),
    ).toEqual([
      {
        route: "POST /orders",
        sends: ["400", "422", "201"],
        bodies: ["CreateOrderInput"],
      },
      {
        route: "DELETE /orders/{id}",
        sends: ["204"],
        bodies: [],
      },
      {
        route: "GET /redirect",
        sends: ["301"],
        bodies: [],
      },
      {
        route: "GET /empty",
        sends: ["200"],
        bodies: [],
      },
    ]);
  });

  it("matches Gin 1.10 server behavior across enforcing Bind*, c.Writer, external context calls, ShouldBind on GET, and StaticFile", async () => {
    const { routes, beside } = await readGinProject({
      "main.go": inMain(
        `
	r.POST("/bind-auto", bindAuto)
	r.POST("/bind-override", bindOverride)
	r.POST("/bind-reassigned", bindReassigned)
	r.GET("/writer-header", writerHeader)
	r.GET("/writer-write", writerWrite)
	r.GET("/writer-encoder", writerEncoder)
	r.GET("/serve-file", serveFile)
	r.GET("/proxied", proxied)
	r.GET("/search", search)
	r.GET("/db", dbRow)
	r.StaticFile("/config.json", "main.go")
	r.StaticFileFS("/robots.txt", "robots.txt", http.Dir("."))
`,
        `
type Order struct {
	ID int \`json:"id" form:"order_id" binding:"required"\`
}

func bindAuto(c *gin.Context) {
	var in Order
	if err := c.BindJSON(&in); err != nil {
		return
	}
	c.JSON(201, in)
}

func bindOverride(c *gin.Context) {
	var in Order
	if err := c.BindJSON(&in); err != nil {
		c.JSON(422, gin.H{"error": err.Error()})
		return
	}
	c.JSON(201, in)
}

func saveOrder(in Order) (Order, error) {
	if in.ID == 9 {
		return Order{}, errors.New("conflict")
	}
	return in, nil
}

func bindReassigned(c *gin.Context) {
	var in Order
	err := c.BindJSON(&in)
	if err != nil {
		return
	}
	saved, err := saveOrder(in)
	if err != nil {
		c.JSON(409, gin.H{"error": err.Error()})
		return
	}
	c.JSON(201, saved)
}

func writerHeader(c *gin.Context) {
	c.Writer.WriteHeader(404)
}

func writerWrite(c *gin.Context) {
	c.Writer.WriteHeader(201)
	_, _ = c.Writer.Write([]byte("made"))
}

func writerEncoder(c *gin.Context) {
	c.Status(202)
	_ = json.NewEncoder(c.Writer).Encode(Order{ID: 1})
}

func serveFile(c *gin.Context) {
	http.ServeFile(c.Writer, c.Request, "nothing-here")
}

func proxied(c *gin.Context) {
	target, _ := url.Parse("http://127.0.0.1:1")
	httputil.NewSingleHostReverseProxy(target).ServeHTTP(c.Writer, c.Request)
}

func search(c *gin.Context) {
	var in Order
	if err := c.ShouldBind(&in); err != nil {
		c.JSON(422, gin.H{"error": err.Error()})
		return
	}
	c.JSON(200, in)
}

func dbRow(c *gin.Context) {
	db, err := sql.Open("nothing", "")
	if err != nil {
		c.JSON(500, gin.H{"error": "no driver"})
		return
	}
	db.QueryRowContext(c, "select 1")
	c.JSON(200, nil)
}
`,
        `"database/sql"\n\t"encoding/json"\n\t"errors"\n\t"net/http"\n\t"net/http/httputil"\n\t"net/url"`,
      ),
    });

    expect(
      routes.map((r) => ({
        route: r.route,
        sends: r.sends,
        bodies: r.bodies,
      })),
    ).toEqual([
      { route: "POST /bind-auto", sends: ["201", "400"], bodies: ["Order"] },
      {
        route: "POST /bind-override",
        sends: ["400", "201"],
        bodies: ["Order"],
      },
      {
        route: "POST /bind-reassigned",
        sends: ["409", "201", "400"],
        bodies: ["Order"],
      },
      { route: "GET /writer-header", sends: ["404"], bodies: [] },
      { route: "GET /writer-write", sends: ["201"], bodies: [] },
      { route: "GET /writer-encoder", sends: ["202"], bodies: [] },
      { route: "GET /serve-file", sends: ["unread"], bodies: [] },
      { route: "GET /proxied", sends: ["unread"], bodies: [] },
      { route: "GET /search", sends: ["422", "200"], bodies: [] },
      { route: "GET /db", sends: ["500", "200"], bodies: [] },
    ]);

    expect(beside).toEqual([
      expect.objectContaining({
        by: "static",
        path: "/config.json",
        methods: ["GET", "HEAD"],
      }),
      expect.objectContaining({
        by: "static",
        path: "/robots.txt",
        methods: ["GET", "HEAD"],
      }),
    ]);
  });
});
