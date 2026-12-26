/**
 * The Rust copy of the CLI's cross-language test of route tables written
 * as chains of calls, as axum writes a router, and of routers mounted
 * onto one another. The declarations and the routes they read are the
 * ones TypeScript, Python and Ruby give there.
 */

import { afterAll, describe, expect, it } from "vitest";

import { composeAppRoutes, imported } from "@suss/recognize";

import {
  packProject,
  removePackProjects,
} from "../__fixtures__/packProject.js";
import { lines } from "../__fixtures__/rustProject.js";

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

const CHAIN_RUST = lines(
  "fn users() -> Router {",
  "    router()",
  '        .route("/users", get(index).post(create))',
  '        .route("/users/{id}", get(show))',
  "}",
  "",
  "fn admin() -> Router {",
  '    router().route("/stats", get(stats))',
  "}",
  "",
  "fn main() {",
  "    let base = router();",
  "    let app = base",
  '        .route("/health", get(health).layer(timeout))',
  '        .nest("/api", users())',
  "        .fallback(missing);",
  '    let with_admin = app.nest("/admin", admin()).merge(extra()).with_state(state);',
  "    srv::serve(listener, with_admin);",
  "}",
  "",
  "fn extra() -> Router {",
  '    router().route("/extra", get(more))',
  "}",
);

const BRANCH_RUST = lines(
  "fn api(flag: bool) -> Router {",
  '    let mut r = router().route("/a", get(first));',
  "    if flag {",
  '        r = r.nest("/b", inner());',
  "    }",
  "    r",
  "}",
  "",
  "fn inner() -> Router {",
  '    router().route("/x", get(second))',
  "}",
  "",
  "fn main() {",
  '    router().nest("/v1", api(true));',
  "}",
);

const SERVED_RUST = lines(
  "fn main() {",
  '    let stats = router().route("/stats", get(count));',
  '    let health = router().route("/health", get(ok));',
  '    let app = router().nest("/admin", stats).nest("/ops", health);',
  "    stats.into_app();",
  "    srv::serve(other, health);",
  "}",
);

const RECEIVER_RUST = lines(
  "fn made() -> Router {",
  "    let r = router();",
  '    r.get("/x", built);',
  "    r",
  "}",
  "",
  "fn main() {",
  "    let app = router();",
  "    let users = router();",
  '    users.get("/{id}", show);',
  "    let admin = router();",
  '    admin.get("/stats", count);',
  '    app.get("/health", ok);',
  '    app.mount("/users", users);',
  '    app.mount("/admin", admin);',
  '    app.mount("/made", made());',
  "    admin.listen(9000);",
  "}",
);

afterAll(removePackProjects);

async function composed(
  source: string,
  table: RouteTableDeclaration,
): Promise<RouteSet> {
  const at = await packProject({ "src/main.rs": source });
  return composeAppRoutes(table, [
    { module: at.module("src/main.rs"), displayPath: "main" },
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

describe("a route table written as a chain of calls, read from Rust", () => {
  it("serves each link under the scopes and mounts above it, a mounted router only under its mount, and says a link no role reads is unread", async () => {
    const set = await composed(CHAIN_RUST, CHAINS);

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
    expect(said((await composed(BRANCH_RUST, CHAINS)).outcomes)).toEqual([
      "GET /v1/a first",
      "GET /v1/b/x second",
    ]);
  });

  it("walks a mounted router at the top level as well when the program serves it, by a method or by a function it is handed to", async () => {
    expect(said((await composed(SERVED_RUST, CHAINS)).outcomes)).toEqual([
      "GET /stats count",
      "GET /health ok",
      "GET /admin/stats count",
      "GET /ops/health ok",
    ]);
  });
});

describe("routers whose entries are calls made on them, one mounted onto another, read from Rust", () => {
  it("serves a mounted router under its mount alone, one a function returns included, and at the top level too only when it is served", async () => {
    expect(said((await composed(RECEIVER_RUST, RECEIVERS)).outcomes)).toEqual([
      "GET /health ok",
      "GET /users/{id} show",
      "GET /admin/stats count",
      "GET /made/x built",
      "GET /stats count",
    ]);
  });
});
