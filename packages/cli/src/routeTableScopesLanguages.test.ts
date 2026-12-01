/**
 * Routers whose scopes are calls made on them, as gin's `Group` and chi's
 * `Route` are, read from the same app in TypeScript, Python and Ruby. A
 * scope is found through the router it is made on, a callback's entries
 * are the calls made on its parameter, and a router handed to a project
 * function has what that function registers on its parameter read at
 * each call, with the function's path parameter read as the call's
 * argument. A handler is the last argument, the ones before it are its
 * wrappers, and a route can write its method in front of its path.
 *
 * The table lists no modules, so a call matches by the word it is
 * written with. Python hands a callback by name, and Ruby as a lambda,
 * since `parameterAt` doesn't place a Ruby block's parameter.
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
import { composeAppRoutes } from "@suss/recognize";
import { createTestProject } from "@suss/test-project";

import type { ModuleOps } from "@suss/extractor";
import type {
  RouteOutcome,
  RouteTableDeclaration,
  ScopesRole,
  ServesRole,
} from "@suss/recognize";

const lastHandler = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

/** A router whose scopes and routes are calls made on it, in the gin and chi forms. */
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

const TYPESCRIPT = `
function health(r) {
  r.get("/health", ok);
}

function crud(r, base) {
  r.get(base, listed);
  r.post(base, auth, create);
}

function nested(r, base) {
  crud(r, base);
}

function one(r, path, handler) {
  r.get(path, handler);
}

function solo(r, path) {
  r.get(path, alone);
}

const app = router();
const v1 = app.group("/v1", logged);
v1.get("/items", auth, items);
v1.use(audit).get("/audit", audited);
v1.options("/*any");
crud(v1, "/orders");
health(v1);
one(v1, "/two", second);
app.route("/admin", (a) => {
  a.get("/stats", stats);
  crud(a, "/users");
});
health(app);
app.batch((b) => {
  b.get("/b", bee);
});
nested(app, "/nested");
one(app, "/one", first);
solo(app, "/solo");
app.group(PREFIX).get("/x", hidden);
app.handle("GET /items/{id}", show);
app.handle("/any", anything);
`;

const PYTHON = `
def health(r):
    r.get("/health", ok)

def crud(r, base):
    r.get(base, listed)
    r.post(base, auth, create)

def nested(r, base):
    crud(r, base)

def one(r, path, handler):
    r.get(path, handler)

def solo(r, path):
    r.get(path, alone)

def admin(a):
    a.get("/stats", stats)
    crud(a, "/users")

def together(b):
    b.get("/b", bee)

app = router()
v1 = app.group("/v1", logged)
v1.get("/items", auth, items)
v1.use(audit).get("/audit", audited)
v1.options("/*any")
crud(v1, "/orders")
health(v1)
one(v1, "/two", second)
app.route("/admin", admin)
health(app)
app.batch(together)
nested(app, "/nested")
one(app, "/one", first)
solo(app, "/solo")
app.group(PREFIX).get("/x", hidden)
app.handle("GET /items/{id}", show)
app.handle("/any", anything)
`;

const RUBY = `
def health(r)
  r.get("/health", ok)
end

def crud(r, base)
  r.get(base, listed)
  r.post(base, auth, create)
end

def nested(r, base)
  crud(r, base)
end

def one(r, path, handler)
  r.get(path, handler)
end

def solo(r, path)
  r.get(path, alone)
end

app = router()
v1 = app.group("/v1", logged)
v1.get("/items", auth, items)
v1.use(audit).get("/audit", audited)
v1.options("/*any")
crud(v1, "/orders")
health(v1)
one(v1, "/two", second)
app.route("/admin", ->(a) { a.get("/stats", stats); crud(a, "/users") })
health(app)
app.batch(->(b) { b.get("/b", bee) })
nested(app, "/nested")
one(app, "/one", first)
solo(app, "/solo")
app.group(PREFIX).get("/x", hidden)
app.handle("GET /items/{id}", show)
app.handle("/any", anything)
`;

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-scopes-")),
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

describe("scopes made on a router, callbacks and project functions it is handed to, read from three languages", () => {
  it("serves each route under the scopes, callbacks and calls to project functions above it, with its wrappers, in TypeScript", () => {
    expect(said(typescriptModule(TYPESCRIPT))).toEqual(EXPECTED);
  });

  it("does the same in Python", async () => {
    expect(said(await pythonModule(PYTHON))).toEqual(EXPECTED);
  });

  it("does the same in Ruby", () => {
    expect(said(rubyModule(RUBY))).toEqual(EXPECTED);
  });
});

/** The same routers, with routes written as decorators made on a router, as FastAPI writes them. */
const DECORATED: RouteTableDeclaration = {
  ...SCOPES,
  roles: {
    group: SCOPES.roles.group as ScopesRole,
    get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { decorated: true },
    },
  },
};

const DECORATED_PYTHON = `
def register(r):
    @r.get("/ping")
    def ping():
        pass

app = router()
admin = app.group("/admin")
register(app)
register(admin)
`;

describe("a route decorated on a function's parameter, read in Python", () => {
  it("serves the route under each router a call hands the function", async () => {
    const set = composeAppRoutes(DECORATED, [
      { module: await pythonModule(DECORATED_PYTHON), displayPath: "main" },
    ]);
    expect(
      set.outcomes.map((outcome) =>
        outcome.kind === "route"
          ? `${outcome.method} ${outcome.path}`
          : outcome.reason,
      ),
    ).toEqual(["GET /admin/ping", "GET /ping"]);
  });
});
