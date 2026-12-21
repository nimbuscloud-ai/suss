/**
 * The Go copy of the CLI's cross-language test of routers whose scopes
 * are calls made on them, as gin's `Group` and chi's `Route` are. The
 * declaration and the routes it reads are the ones TypeScript, Python
 * and Ruby give there. Go writes in `main` the statements the other
 * languages write at the top of the file, and hands a callback as a func
 * literal.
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

const SCOPES: RouteTableDeclaration = {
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
    use: {
      role: "scopes",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "callback", at: 1 },
    },
    batch: { role: "scopes", children: { in: "callback", at: 0 } },
    get: lastHandler("GET"),
    post: lastHandler("POST"),
    options: lastHandler("OPTIONS"),
    handle: {
      role: "serves",
      methods: { inPath: { unstated: ["*"] } },
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
  },
};

const GO = `package main

func health(r Router) {
	r.get("/health", ok)
}

func crud(r Router, base string) {
	r.get(base, listed)
	r.post(base, auth, create)
}

func nested(r Router, base string) {
	crud(r, base)
}

func one(r Router, path string, handler Handler) {
	r.get(path, handler)
}

func solo(r Router, path string) {
	r.get(path, alone)
}

func main() {
	app := router()
	v1 := app.group("/v1", logged)
	v1.get("/items", auth, items)
	v1.use(audit).get("/audit", audited)
	v1.options("/*any")
	crud(v1, "/orders")
	health(v1)
	one(v1, "/two", second)
	app.route("/admin", func(a Router) {
		a.get("/stats", stats)
		crud(a, "/users")
	})
	health(app)
	app.batch(func(b Router) {
		b.get("/b", bee)
	})
	nested(app, "/nested")
	one(app, "/one", first)
	solo(app, "/solo")
	app.group(PREFIX).get("/x", hidden)
	app.handle("GET /items/{id}", show)
	app.handle("/any", anything)
}
`;

/** What TypeScript, Python and Ruby read from the same app. */
const EXPECTED = [
  "GET /solo alone",
  "GET /v1/items items [logged auth]",
  "GET /v1/audit audited [logged audit]",
  "GET /v1/orders listed [logged]",
  "POST /v1/orders create [logged auth]",
  "GET /v1/health ok [logged]",
  "GET /v1/two second [logged]",
  "GET /admin/stats stats",
  "GET /admin/users listed",
  "POST /admin/users create [auth]",
  "GET /health ok",
  "GET /b bee",
  "GET /nested listed",
  "POST /nested create [auth]",
  "GET /one first",
  "prefixUnread hidden",
  "GET /items/{id} show",
  "* /any anything",
];

afterAll(removePackProjects);

/** Each outcome by its method, path, handler and wrappers, or by its reason and handler. */
function said(module: ModuleOps): string[] {
  const set = composeAppRoutes(SCOPES, [{ module, displayPath: "main" }]);
  return set.outcomes.map((outcome: RouteOutcome) => {
    if (outcome.kind === "route") {
      const wrappers = (outcome.wrappers ?? []).map((one) => one.source?.());
      const around = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
      return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}${around}`;
    }
    return "handler" in outcome
      ? `${outcome.reason} ${outcome.handler.source?.()}`
      : outcome.reason;
  });
}

describe("scopes made on a router, read from Go", () => {
  it("serves each route under the scopes, callbacks and calls to project functions above it, with its wrappers", async () => {
    const at = await packProject({ "main.go": GO });

    expect(said(at.module("main.go"))).toEqual(EXPECTED);
  });
});
