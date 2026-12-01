/**
 * Routers whose outermost scope or mount is a base path the deployment
 * sets, read from the same app in TypeScript, Python and Ruby through a
 * table that sets `deploymentBase`. An environment value goes into each
 * route's path as a hole named after the variable, and so does a default
 * of empty text taken over one. A route at the base itself, an unread
 * prefix under a base or under settled text, and a default other than
 * empty text keep the reading they have without a base.
 *
 * The table lists no modules, so a call matches by the word it is
 * written with.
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

/** A router whose scopes, mounts and routes are calls made on it, in the gin and chi forms. */
const BASED: RouteTableDeclaration = {
  roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
  joins: "asWritten",
  loops: [],
  deploymentBase: true,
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
    mount: {
      role: "mount",
      table: [{ at: 1 }],
      at: [{ at: 0 }],
      prefix: "inFront",
    },
    get: lastHandler("GET"),
  },
};

const TYPESCRIPT = `
const app = router();
const site = app.use(logged).group(process.env.ROOT);
site.get("/orders", orders);
site.group("/v1").get("/items", items);
site.get("", home);
site.group(process.env.VERSION).get("/x", versioned);

const songs = router();
songs.get("/songs", listed);
app.mount(process.env.API_BASE, songs);

const plain = router();
plain.group("/fixed").group(process.env.LATE).get("/y", late);

const optional = router();
optional.group(process.env.OPT ?? "").get("/z", zed);
optional.group(process.env.SET ?? "/set").get("/w", set);
`;

const PYTHON = `
import os

app = router()
site = app.use(logged).group(os.getenv("ROOT"))
site.get("/orders", orders)
site.group("/v1").get("/items", items)
site.get("", home)
site.group(os.getenv("VERSION")).get("/x", versioned)

songs = router()
songs.get("/songs", listed)
app.mount(os.getenv("API_BASE"), songs)

plain = router()
plain.group("/fixed").group(os.getenv("LATE")).get("/y", late)

optional = router()
optional.group(os.environ.get("OPT", "")).get("/z", zed)
optional.group(os.environ.get("SET", "/set")).get("/w", set)
`;

const RUBY = `
app = router()
site = app.use(logged).group(ENV["ROOT"])
site.get("/orders", orders)
site.group("/v1").get("/items", items)
site.get("", home)
site.group(ENV["VERSION"]).get("/x", versioned)

songs = router()
songs.get("/songs", listed)
app.mount(ENV["API_BASE"], songs)

plain = router()
plain.group("/fixed").group(ENV["LATE"]).get("/y", late)

optional = router()
optional.group(ENV.fetch("OPT", "")).get("/z", zed)
optional.group(ENV.fetch("SET", "/set")).get("/w", set)
`;

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-base-")),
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
  const set = composeAppRoutes(BASED, [{ module, displayPath: "main" }]);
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
  "GET {ROOT}/orders orders [logged]",
  "GET {ROOT}/v1/items items [logged]",
  "prefixUnread home",
  "prefixUnread versioned",
  "GET {API_BASE}/songs listed",
  "prefixUnread late",
  "GET {OPT}/z zed",
  "GET /set/w set",
];

describe("an outermost scope or mount the deployment sets, read as the base from three languages", () => {
  it("puts the base in front of each route under it, in TypeScript", () => {
    expect(said(typescriptModule(TYPESCRIPT))).toEqual(EXPECTED);
  });

  it("does the same in Python", async () => {
    expect(said(await pythonModule(PYTHON))).toEqual(EXPECTED);
  });

  it("does the same in Ruby", () => {
    expect(said(rubyModule(RUBY))).toEqual(EXPECTED);
  });
});
