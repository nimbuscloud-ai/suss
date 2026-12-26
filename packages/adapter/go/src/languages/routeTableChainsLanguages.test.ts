/**
 * The Go copy of the CLI's cross-language test of route tables written as
 * chains of calls, as axum writes a router, and of routers mounted onto
 * one another, as chi writes them. The declarations and the routes they
 * read are the ones TypeScript, Python and Ruby give there. Go writes a
 * chain over several lines with the dot at the end of each line.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeAppRoutes, imported } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";

import type {
  RouteOutcome,
  RouteSet,
  RouteTableDeclaration,
  ServesRole,
} from "@suss/recognize";

const scoped = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: { fixed: "scope" },
  handler: { value: [{ at: 0 }] },
});

const CHAINS: RouteTableDeclaration = {
  roots: {
    kinds: { router: 0 },
    children: { in: "chain", passes: ["layer", "with_state"] },
    in: "file",
    servedBy: {
      methods: ["into_app"],
      handedTo: [
        { call: imported({ from: ["srv"], named: ["serve"] }), at: 1 },
      ],
    },
  },
  joins: "asWritten",
  loops: [],
  roles: {
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "chain", at: 1, passes: ["layer"] },
    },
    get: scoped("GET"),
    post: scoped("POST"),
    nest: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    merge: { role: "mount", table: [{ at: 0 }], at: [], prefix: "inFront" },
  },
};

const RECEIVERS: RouteTableDeclaration = {
  roots: {
    kinds: { router: 0 },
    children: { in: "receiver" },
    in: "file",
    servedBy: { methods: ["listen"] },
  },
  joins: "asWritten",
  loops: [],
  roles: {
    get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ at: 1 }] },
    },
    mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
  },
};

const CHAIN_GO = `package main

import "srv"

func users() Router {
	return router().
		route("/users", get(index).post(create)).
		route("/users/{id}", get(show))
}

func admin() Router {
	return router().route("/stats", get(stats))
}

func main() {
	base := router()
	app := base.
		route("/health", get(health).layer(timeout)).
		nest("/api", users()).
		fallback(missing)
	withAdmin := app.nest("/admin", admin()).merge(extra()).with_state(state)
	srv.serve(listener, withAdmin)
}

func extra() Router {
	return router().route("/extra", get(more))
}
`;

const BRANCH_GO = `package main

func api(flag bool) Router {
	r := router().route("/a", get(first))
	if flag {
		r = r.nest("/b", inner())
	}
	return r
}

func inner() Router {
	return router().route("/x", get(second))
}

func main() {
	router().nest("/v1", api(true))
}
`;

const SERVED_GO = `package main

import "srv"

func main() {
	stats := router().route("/stats", get(count))
	health := router().route("/health", get(ok))
	app := router().nest("/admin", stats).nest("/ops", health)
	stats.into_app()
	srv.serve(other, health)
}
`;

const RECEIVER_GO = `package main

func made() Router {
	r := router()
	r.get("/x", built)
	return r
}

func main() {
	app := router()
	users := router()
	users.get("/{id}", show)
	admin := router()
	admin.get("/stats", count)
	app.get("/health", ok)
	app.mount("/users", users)
	app.mount("/admin", admin)
	app.mount("/made", made())
	admin.listen(9000)
}
`;

afterAll(removePackProjects);

async function composed(
  source: string,
  table: RouteTableDeclaration,
): Promise<RouteSet> {
  const at = await packProject({ "main.go": source });
  return composeAppRoutes(table, [
    { module: at.module("main.go"), displayPath: "main" },
  ]);
}

/** Each outcome by its method, path and handler, or by its reason and what did not read. */
function said(outcomes: readonly RouteOutcome[]): string[] {
  return outcomes.map((outcome) => {
    if (outcome.kind === "route") {
      return `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}`;
    }
    if ("link" in outcome) {
      return `${outcome.reason} ${outcome.link.method()}`;
    }
    if ("handler" in outcome) {
      return `${outcome.reason} ${outcome.handler.source?.()}`;
    }
    return "value" in outcome
      ? `${outcome.reason} ${outcome.value.source?.()}`
      : outcome.reason;
  });
}

describe("a route table written as a chain of calls, read from Go", () => {
  it("serves each link under the scopes and mounts above it, a mounted router only under its mount, and says a link no role reads is unread", async () => {
    const set = await composed(CHAIN_GO, CHAINS);

    expect(said(set.outcomes)).toEqual([
      "GET /health health",
      "GET /api/users index",
      "POST /api/users create",
      "GET /api/users/{id} show",
      "chainLinkUnread fallback",
      "GET /admin/stats stats",
      "GET /extra more",
    ]);
    expect(set.gaps).toMatchObject([
      { kind: "unread", file: "main", name: "fallback", at: "" },
    ]);
  });

  it("serves the routes a branch adds to a router kept in a name, beside the ones before it", async () => {
    expect(said((await composed(BRANCH_GO, CHAINS)).outcomes)).toEqual([
      "GET /v1/a first",
      "GET /v1/b/x second",
    ]);
  });

  it("walks a mounted router at the top level as well when the program serves it, by a method or by a function it is handed to", async () => {
    expect(said((await composed(SERVED_GO, CHAINS)).outcomes)).toEqual([
      "GET /stats count",
      "GET /health ok",
      "GET /admin/stats count",
      "GET /ops/health ok",
    ]);
  });
});

describe("routers whose entries are calls made on them, one mounted onto another, read from Go", () => {
  it("serves a mounted router under its mount alone, one a function returns included, and at the top level too only when it is served", async () => {
    expect(said((await composed(RECEIVER_GO, RECEIVERS)).outcomes)).toEqual([
      "GET /health ok",
      "GET /users/{id} show",
      "GET /admin/stats count",
      "GET /made/x built",
      "GET /stats count",
    ]);
  });
});
