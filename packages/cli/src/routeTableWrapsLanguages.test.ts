/**
 * Middleware registered on a router as a statement, as gin's and chi's
 * `r.Use(auth)` are, read from the same app in TypeScript, Python and
 * Ruby. It runs around the routes made on that router after it, and
 * around the scopes made there after it, and not around a route made
 * before it. A `use` chained in front of a route covers that route too.
 *
 * The table lists no modules, so a call matches by the word it is
 * written with. Python and Go state a list spread into the arguments,
 * so only Python's copy has the spread case.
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
  ServesRole,
} from "@suss/recognize";

const lastHandler = (method: string): ServesRole => ({
  role: "serves",
  methods: [method],
  path: [{ at: 0 }],
  handler: { value: [{ last: true }] },
});

const WRAPS: RouteTableDeclaration = {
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
    route: {
      role: "scopes",
      path: [{ at: 0 }],
      noValue: "unreadable",
      children: { in: "callback", at: 1 },
    },
    use: {
      role: "wraps",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    get: lastHandler("GET"),
  },
};

const TYPESCRIPT = `
function admin(a) {
  a.use(audit);
  a.get("/stats", stats);
}

const app = router();
app.get("/early", early);
app.use(logged);
app.get("/a", first);
const v1 = app.group("/v1", versioned);
v1.use(auth);
v1.get("/b", second);
app.use(late);
app.get("/c", third);
v1.get("/d", fourth);
app.route("/admin", admin);
app.group("/x").use(scoped).get("/y", chained);
`;

const PYTHON = `
def admin(a):
    a.use(audit)
    a.get("/stats", stats)

app = router()
app.get("/early", early)
app.use(logged)
app.get("/a", first)
v1 = app.group("/v1", versioned)
v1.use(auth)
v1.get("/b", second)
app.use(late)
app.get("/c", third)
v1.get("/d", fourth)
app.route("/admin", admin)
app.group("/x").use(scoped).get("/y", chained)
`;

const RUBY = `
app = router()
app.get("/early", early)
app.use(logged)
app.get("/a", first)
v1 = app.group("/v1", versioned)
v1.use(auth)
v1.get("/b", second)
app.use(late)
app.get("/c", third)
v1.get("/d", fourth)
app.route("/admin", ->(a) { a.use(audit); a.get("/stats", stats) })
app.group("/x").use(scoped).get("/y", chained)
`;

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-wraps-")),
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

/** Each route by its method, path, handler and wrappers, with `+unread` for each registration whose wrappers did not all read. */
function said(module: ModuleOps): string[] {
  const set = composeAppRoutes(WRAPS, [{ module, displayPath: "main" }]);
  return set.outcomes.map((outcome: RouteOutcome) => {
    if (outcome.kind !== "route" && outcome.reason !== "handlerSpread") {
      return outcome.reason;
    }
    const wrappers = [
      ...(outcome.wrappers ?? []).map((one) => one.source?.()),
      ...(outcome.wrappersUnread ?? []).map(() => "+unread"),
    ];
    const around = wrappers.length === 0 ? "" : ` [${wrappers.join(" ")}]`;
    const handler = outcome.kind === "route" ? outcome.handler.source?.() : "?";
    return `${outcome.method} ${outcome.path} ${handler}${around}`;
  });
}

const EXPECTED = [
  "GET /early early",
  "GET /a first [logged]",
  "GET /v1/b second [logged versioned auth]",
  "GET /v1/d fourth [logged versioned auth]",
  "GET /c third [logged late]",
  "GET /admin/stats stats [logged late audit]",
  "GET /x/y chained [logged late scoped]",
];

describe("middleware registered on a router as a statement, read from three languages", () => {
  it("runs around the routes and scopes made on the router after it, in TypeScript", () => {
    expect(said(typescriptModule(TYPESCRIPT))).toEqual(EXPECTED);
  });

  it("does the same in Python", async () => {
    expect(said(await pythonModule(PYTHON))).toEqual(EXPECTED);
  });

  it("does the same in Ruby", () => {
    expect(said(rubyModule(RUBY))).toEqual(EXPECTED);
  });
});

interface HelperCase {
  readonly title: string;
  readonly typescript: string;
  readonly python: string;
  readonly ruby: string;
  readonly expected: readonly string[];
}

/** A function handed the router runs where it is called, wherever the file writes it. */
const HELPERS: readonly HelperCase[] = [
  {
    title: "in a function written above the one that runs before it",
    typescript: `
function secured(r) { r.use(auth); r.get("/me", me); }
function open(r) { r.get("/login", login); }
const app = router();
open(app);
secured(app);
app.get("/after", after);
`,
    python: `
def secured(r):
    r.use(auth)
    r.get("/me", me)

def open_routes(r):
    r.get("/login", login)

app = router()
open_routes(app)
secured(app)
app.get("/after", after)
`,
    ruby: `
def secured(r)
  r.use(auth)
  r.get("/me", me)
end

def open_routes(r)
  r.get("/login", login)
end

app = router()
open_routes(app)
secured(app)
app.get("/after", after)
`,
    expected: [
      "GET /login login",
      "GET /me me [auth]",
      "GET /after after [auth]",
    ],
  },
  {
    title: "in a function two calls down, written below the routes it covers",
    typescript: `
const app = router();
function covered(r) { r.get("/me", me); }
function both(r) { protect(r); covered(r); }
app.get("/early", early);
both(app);
app.get("/after", after);
function protect(r) { r.use(auth); }
`,
    python: `
def covered(r):
    r.get("/me", me)

def both(r):
    protect(r)
    covered(r)

def protect(r):
    r.use(auth)

app = router()
app.get("/early", early)
both(app)
app.get("/after", after)
`,
    ruby: `
def covered(r)
  r.get("/me", me)
end

def both(r)
  protect(r)
  covered(r)
end

def protect(r)
  r.use(auth)
end

app = router()
app.get("/early", early)
both(app)
app.get("/after", after)
`,
    expected: [
      "GET /early early",
      "GET /me me [auth]",
      "GET /after after [auth]",
    ],
  },
  {
    title: "in a function called for two routers",
    typescript: `
function protect(r, guard) { r.use(guard); }
const one = router();
protect(one, auth);
one.get("/one", first);
const two = router();
two.get("/early", early);
protect(two, audit);
two.get("/two", second);
`,
    python: `
def protect(r, guard):
    r.use(guard)

one = router()
protect(one, auth)
one.get("/one", first)
two = router()
two.get("/early", early)
protect(two, audit)
two.get("/two", second)
`,
    ruby: `
def protect(r, guard)
  r.use(guard)
end

one = router()
protect(one, auth)
one.get("/one", first)
two = router()
two.get("/early", early)
protect(two, audit)
two.get("/two", second)
`,
    expected: [
      "GET /one first [auth]",
      "GET /early early",
      "GET /two second [audit]",
    ],
  },
  {
    title: "on what an earlier registration returns",
    typescript: `
const app = router();
app.use(logged).use(auth);
app.get("/a", first);
`,
    python: `
app = router()
app.use(logged).use(auth)
app.get("/a", first)
`,
    ruby: `
app = router()
app.use(logged).use(auth)
app.get("/a", first)
`,
    expected: ["GET /a first [logged auth]"],
  },
];

describe.each(HELPERS)("middleware registered $title", (one) => {
  it("runs around the routes made after the call, in TypeScript", () => {
    expect(said(typescriptModule(one.typescript))).toEqual(one.expected);
  });

  it("does the same in Python", async () => {
    expect(said(await pythonModule(one.python))).toEqual(one.expected);
  });

  it("does the same in Ruby", () => {
    expect(said(rubyModule(one.ruby))).toEqual(one.expected);
  });
});

/** A function that reads the router from around it takes no arguments. A Ruby method can't read the locals around it, so there the router is a constant. */
describe("middleware registered in a closure over the router", () => {
  const expected = [
    "GET /login login",
    "GET /me me [auth]",
    "GET /after after [auth]",
  ];

  it("runs around the routes made after the closure is called, in TypeScript", () => {
    const module = typescriptModule(`
const app = router();
const protect = () => { app.use(auth); app.get("/me", me); };
app.get("/login", login);
protect();
app.get("/after", after);
`);
    expect(said(module)).toEqual(expected);
  });

  it("does the same in Python", async () => {
    const module = await pythonModule(`
app = router()

def protect():
    app.use(auth)
    app.get("/me", me)

app.get("/login", login)
protect()
app.get("/after", after)
`);
    expect(said(module)).toEqual(expected);
  });

  it("does the same in Ruby", () => {
    const module = rubyModule(`
APP = router()

def protect
  APP.use(auth)
  APP.get("/me", me)
end

APP.get("/login", login)
protect()
APP.get("/after", after)
`);
    expect(said(module)).toEqual(expected);
  });
});

describe("middleware registered on each router of a list in a loop", () => {
  const expected = [
    "GET /one first [auth audit]",
    "GET /two second [auth audit]",
  ];

  it("runs around each router's routes, in TypeScript", () => {
    const module = typescriptModule(`
function protect(r) { r.use(auth); }
const one = router();
const two = router();
for (const each of [one, two]) {
  protect(each);
  each.use(audit);
}
one.get("/one", first);
two.get("/two", second);
`);
    expect(said(module)).toEqual(expected);
  });

  it("does the same in Python", async () => {
    const module = await pythonModule(`
def protect(r):
    r.use(auth)

one = router()
two = router()
for each in [one, two]:
    protect(each)
    each.use(audit)
one.get("/one", first)
two.get("/two", second)
`);
    expect(said(module)).toEqual(expected);
  });

  it.todo(
    "does the same in Ruby, where the facts don't tie a block's parameter to the list",
  );
});

describe("a field set to a chain of registrations on itself", () => {
  const other = "GET /other other";

  it("is read to an end in TypeScript", () => {
    const module = typescriptModule(`
const s = { r: router() };
s.r = s.r.use(logged).use(auth);
s.r.get("/a", first);
router().get("/other", other);
`);
    expect(said(module)).toContain(other);
  });

  it("is read to an end in Python", async () => {
    const module = await pythonModule(`
s = Server()
s.r = router()
s.r = s.r.use(logged).use(auth)
s.r.get("/a", first)
router().get("/other", other)
`);
    expect(said(module)).toContain(other);
  });

  it("is read to an end in Ruby", () => {
    const module = rubyModule(`
s = Server.new
s.r = router()
s.r = s.r.use(logged).use(auth)
s.r.get("/a", first)
router().get("/other", other)
`);
    expect(said(module)).toContain(other);
  });
});

describe("middleware registered in a closure a function returns, read in Python", () => {
  it("runs around the routes made after the closure is called, and none before", async () => {
    const module = await pythonModule(`
def guard(r):
    def run():
        r.use(auth)
    return run

app = router()
apply = guard(app)
app.get("/open", open_page)
apply()
app.get("/me", me)
`);
    expect(said(module)).toEqual(["GET /open open_page", "GET /me me [auth]"]);
  });
});

describe("a list of middleware spread into the registration, read in Python", () => {
  it("keeps the registration as one whose wrappers did not all read", async () => {
    const module = await pythonModule(`
app = router()
app.use(logged, *more)
app.get("/a", first)
`);
    expect(said(module)).toEqual(["GET /a first [logged +unread]"]);
  });
});

/** TypeScript and Ruby read the spread itself as the argument, which comes to no function. Python leaves it out and says where it starts. */
describe("a list of handlers spread into a route", () => {
  it("leaves the route its path and no handler suss read, in TypeScript", () => {
    const module = typescriptModule(`
const app = router();
const hs = [auth, show];
app.get("/a", ...hs);
app.get("/b", logged, ...hs);
`);
    expect(said(module)).toEqual(["GET /a ...hs", "GET /b ...hs [logged]"]);
  });

  it("does the same in Python, whatever comes after the list", async () => {
    const module = await pythonModule(`
app = router()
hs = [auth, show]
app.get("/a", *hs)
app.get("/b", logged, *hs)
app.get("/c", *hs, last)
`);
    expect(said(module)).toEqual([
      "GET /a ? [+unread]",
      "GET /b ? [logged +unread]",
      "GET /c ? [+unread]",
    ]);
  });

  it("does the same in Ruby", () => {
    const module = rubyModule(`
app = router()
hs = [auth, show]
app.get("/a", *hs)
app.get("/b", logged, *hs)
`);
    expect(said(module)).toEqual(["GET /a *hs", "GET /b *hs [logged]"]);
  });
});
