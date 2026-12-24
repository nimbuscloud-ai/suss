/**
 * Route tables written as chains of calls, as axum writes a router, and
 * routers mounted onto one another, as chi writes them, read from the
 * same app in TypeScript, Python and Ruby. The tables list no modules,
 * so a call matches by the word it is written with, as Ruby needs. A
 * route on a mounted router comes out once, under the mount's path.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  bindModule,
  parsePython,
  factsForFile as pythonFactsForFile,
  pythonModuleOps,
} from "@suss/adapter-python";
import { moduleOpsForFile, preloadRubyGrammar } from "@suss/adapter-ruby";
import { moduleOpsFor, ResolutionStore } from "@suss/adapter-typescript";
import { composeAppRoutes, imported } from "@suss/recognize";
import { createTestProject } from "@suss/test-project";

import type { ModuleOps } from "@suss/extractor";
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

/** A router built by a chain, whose `route` link has the methods it serves chained in its second argument. */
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

/** Routers whose entries are calls made on them, one mounted onto another. */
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

const CHAIN_TYPESCRIPT = `
import { serve } from "srv";

function users() {
  return router()
    .route("/users", get(index).post(create))
    .route("/users/{id}", get(show));
}

function admin() {
  return router().route("/stats", get(stats));
}

const base = router();
const app = base
  .route("/health", get(health).layer(timeout))
  .nest("/api", users())
  .fallback(missing);
const withAdmin = app.nest("/admin", admin()).merge(extra()).with_state(state);
serve(listener, withAdmin);

function extra() {
  return router().route("/extra", get(more));
}
`;

const CHAIN_PYTHON = `
from srv import serve

def users():
    return (
        router()
        .route("/users", get(index).post(create))
        .route("/users/{id}", get(show))
    )

def admin():
    return router().route("/stats", get(stats))

def extra():
    return router().route("/extra", get(more))

base = router()
app = (
    base.route("/health", get(health).layer(timeout))
    .nest("/api", users())
    .fallback(missing)
)
with_admin = app.nest("/admin", admin()).merge(extra()).with_state(state)
serve(listener, with_admin)
`;

const CHAIN_RUBY = `
def users
  router()
    .route("/users", get(index).post(create))
    .route("/users/{id}", get(show))
end

def admin
  router().route("/stats", get(stats))
end

def extra
  router().route("/extra", get(more))
end

base = router()
app = base
  .route("/health", get(health).layer(timeout))
  .nest("/api", users())
  .fallback(missing)
with_admin = app.nest("/admin", admin()).merge(extra()).with_state(state)
serve(listener, with_admin)
`;

const BRANCH_TYPESCRIPT = `
function api(flag) {
  let r = router().route("/a", get(first));
  if (flag) {
    r = r.nest("/b", inner());
  }
  return r;
}

function inner() {
  return router().route("/x", get(second));
}

const app = router().nest("/v1", api(true));
`;

const BRANCH_PYTHON = `
def api(flag):
    r = router().route("/a", get(first))
    if flag:
        r = r.nest("/b", inner())
    return r

def inner():
    return router().route("/x", get(second))

app = router().nest("/v1", api(True))
`;

const BRANCH_RUBY = `
def api(flag)
  r = router().route("/a", get(first))
  if flag
    r = r.nest("/b", inner())
  end
  r
end

def inner
  router().route("/x", get(second))
end

app = router().nest("/v1", api(true))
`;

const SERVED_TYPESCRIPT = `
import { serve } from "srv";

const stats = router().route("/stats", get(count));
const health = router().route("/health", get(ok));
const app = router().nest("/admin", stats).nest("/ops", health);
stats.into_app();
serve(other, health);
`;

const SERVED_PYTHON = `
from srv import serve

stats = router().route("/stats", get(count))
health = router().route("/health", get(ok))
app = router().nest("/admin", stats).nest("/ops", health)
stats.into_app()
serve(other, health)
`;

const SERVED_RUBY = `
stats = router().route("/stats", get(count))
app = router().nest("/admin", stats)
stats.into_app
`;

const RECEIVER_TYPESCRIPT = `
function made() {
  const r = router();
  r.get("/x", built);
  return r;
}
const app = router();
const users = router();
users.get("/{id}", show);
const admin = router();
admin.get("/stats", count);
app.get("/health", ok);
app.mount("/users", users);
app.mount("/admin", admin);
app.mount("/made", made());
admin.listen(9000);
`;

const RECEIVER_PYTHON = `
def made():
    r = router()
    r.get("/x", built)
    return r

app = router()
users = router()
users.get("/{id}", show)
admin = router()
admin.get("/stats", count)
app.get("/health", ok)
app.mount("/users", users)
app.mount("/admin", admin)
app.mount("/made", made())
admin.listen(9000)
`;

const RECEIVER_RUBY = `
def made
  r = router()
  r.get("/x", built)
  r
end

app = router()
users = router()
users.get("/{id}", show)
admin = router()
admin.get("/stats", count)
app.get("/health", ok)
app.mount("/users", users)
app.mount("/admin", admin)
app.mount("/made", made())
admin.listen(9000)
`;

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-chains-")),
  );
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

let files = 0;

function typescriptModule(source: string): ModuleOps {
  const project = createTestProject();
  const file = project.createSourceFile("/main.ts", source);
  return moduleOpsFor(file, ResolutionStore.forPacks([]));
}

async function pythonModule(source: string): Promise<ModuleOps> {
  const file = path.join(root, `main${files++}.py`);
  const tree = await parsePython(source);
  const module = bindModule(tree.rootNode);
  const db = pythonFactsForFile({
    file,
    root: tree.rootNode,
    module,
    packs: [],
  });
  return pythonModuleOps(
    { file, displayPath: "main.py", root: tree.rootNode, module },
    db,
  );
}

function rubyModule(source: string): ModuleOps {
  const file = path.join(root, `main${files++}.rb`);
  fs.writeFileSync(file, source);
  return moduleOpsForFile(file);
}

function composed(module: ModuleOps, table: RouteTableDeclaration): RouteSet {
  return composeAppRoutes(table, [{ module, displayPath: "main" }]);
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

const CHAIN_ROUTES = [
  "GET /health health",
  "GET /api/users index",
  "POST /api/users create",
  "GET /api/users/{id} show",
  "chainLinkUnread fallback",
  "GET /admin/stats stats",
  "GET /extra more",
];

describe("a route table written as a chain of calls, read from three languages", () => {
  it("serves each link under the scopes and mounts above it, a mounted router only under its mount, and says a link no role reads is unread, in TypeScript", () => {
    expect(
      said(composed(typescriptModule(CHAIN_TYPESCRIPT), CHAINS).outcomes),
    ).toEqual(CHAIN_ROUTES);
  });

  it("does the same in Python", async () => {
    expect(
      said(composed(await pythonModule(CHAIN_PYTHON), CHAINS).outcomes),
    ).toEqual(CHAIN_ROUTES);
  });

  it("does the same in Ruby", () => {
    expect(said(composed(rubyModule(CHAIN_RUBY), CHAINS).outcomes)).toEqual(
      CHAIN_ROUTES,
    );
  });

  it("records a link no role reads as a gap at the path of the router it is made on", () => {
    const gaps = composed(typescriptModule(CHAIN_TYPESCRIPT), CHAINS).gaps;
    expect(gaps).toMatchObject([
      { kind: "unread", file: "main", name: "fallback", at: "" },
    ]);
  });

  it("serves the routes a branch adds to a router kept in a name, beside the ones before it", async () => {
    const expected = ["GET /v1/a first", "GET /v1/b/x second"];
    expect(
      said(composed(typescriptModule(BRANCH_TYPESCRIPT), CHAINS).outcomes),
    ).toEqual(expected);
    expect(
      said(composed(await pythonModule(BRANCH_PYTHON), CHAINS).outcomes),
    ).toEqual(expected);
    expect(said(composed(rubyModule(BRANCH_RUBY), CHAINS).outcomes)).toEqual(
      expected,
    );
  });

  it("walks a mounted router at the top level as well when the program serves it, by a method or by a function it is handed to", async () => {
    const expected = [
      "GET /stats count",
      "GET /health ok",
      "GET /admin/stats count",
      "GET /ops/health ok",
    ];
    expect(
      said(composed(typescriptModule(SERVED_TYPESCRIPT), CHAINS).outcomes),
    ).toEqual(expected);
    expect(
      said(composed(await pythonModule(SERVED_PYTHON), CHAINS).outcomes),
    ).toEqual(expected);
    expect(said(composed(rubyModule(SERVED_RUBY), CHAINS).outcomes)).toEqual([
      "GET /stats count",
      "GET /admin/stats count",
    ]);
  });
});

describe("routers whose entries are calls made on them, one mounted onto another, read from three languages", () => {
  const expected = [
    "GET /health ok",
    "GET /users/{id} show",
    "GET /admin/stats count",
    "GET /made/x built",
    "GET /stats count",
  ];

  it("serves a mounted router under its mount alone, one a function returns included, and at the top level too only when it is served, in TypeScript", () => {
    expect(
      said(composed(typescriptModule(RECEIVER_TYPESCRIPT), RECEIVERS).outcomes),
    ).toEqual(expected);
  });

  it("does the same in Python", async () => {
    expect(
      said(composed(await pythonModule(RECEIVER_PYTHON), RECEIVERS).outcomes),
    ).toEqual(expected);
  });

  it("does the same in Ruby", () => {
    expect(
      said(composed(rubyModule(RECEIVER_RUBY), RECEIVERS).outcomes),
    ).toEqual(expected);
  });
});
