/**
 * A class that keeps a router, built twice and mounted twice, read from
 * the same app in TypeScript, Python and Ruby. Left as it is, a table
 * serves what is registered on one object's router under both mounts.
 * With `constructions` set it reads the router once for each object.
 *
 * No adapter here sets it yet, so these call the composer themselves.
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
import type { RouteTableDeclaration } from "@suss/recognize";

const TABLE: RouteTableDeclaration = {
  roots: { kinds: { router: 0 }, children: { in: "receiver" }, in: "file" },
  joins: "asWritten",
  loops: [],
  roles: {
    get: {
      role: "serves",
      methods: ["GET"],
      path: [{ at: 0 }],
      handler: { value: [{ last: true }] },
    },
    use: {
      role: "scopes",
      wrappers: { from: 0 },
      children: { in: "receiver" },
    },
    mount: {
      role: "mount",
      at: [{ at: 0 }],
      table: [{ at: 1 }],
      prefix: "inFront",
    },
  },
};

const TYPESCRIPT = `
class Server {
  router;
  constructor() {
    this.router = router();
  }
  routes() {
    this.router.get("/items", items);
  }
}

const a = new Server();
const b = new Server();
a.routes();
b.router.get("/more", more);
const root = router();
root.mount("/a", a.router);
root.mount("/b", b.router);
`;

const PYTHON = `
class Server:
    def __init__(self):
        self.router = router()

    def routes(self):
        self.router.get("/items", items)

a = Server()
b = Server()
a.routes()
b.router.get("/more", more)
root = router()
root.mount("/a", a.router)
root.mount("/b", b.router)
`;

const RUBY = `
def build
  router()
end

a = build()
b = build()
a.get("/items", items)
b.get("/more", more)
root = router()
root.mount("/a", a)
root.mount("/b", b)
`;

let root: string;

beforeAll(async () => {
  await preloadRubyGrammar();
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-route-constructions-")),
  );
});

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function typescriptModule(source: string): ModuleOps {
  const file = createTestProject().createSourceFile("/main.ts", source);
  return moduleOpsFor(file, ResolutionStore.forPacks([]));
}

async function pythonModule(source: string): Promise<ModuleOps> {
  const file = path.join(root, "main.py");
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
  const file = path.join(root, "main.rb");
  fs.writeFileSync(file, source);
  return moduleOpsForFile(file);
}

function said(module: ModuleOps, isApart: boolean): string[] {
  const set = composeAppRoutes(
    TABLE,
    [{ module, displayPath: "main" }],
    isApart ? { constructions: { loopAround: () => null } } : {},
  );
  return set.outcomes.map((outcome) =>
    outcome.kind === "route"
      ? `${outcome.method} ${outcome.path} ${outcome.handler.source?.()}`
      : outcome.reason,
  );
}

const APART = ["GET /a/items items", "GET /b/more more"];

describe("a class with a router of its own, built twice and mounted twice", () => {
  it("serves each object's routes where it is mounted, in Python", async () => {
    expect(said(await pythonModule(PYTHON), true)).toEqual(APART);
  });

  // A caller sees each route under both mounts, two of which the app doesn't serve.
  // The TypeScript adapter's call ops don't say which function a call runs, so
  // the table can't follow a router back to the call that built it.
  it.fails("does the same in TypeScript", () => {
    expect(said(typescriptModule(TYPESCRIPT), true)).toEqual(APART);
  });

  it("tells apart two routers one method builds, in Ruby", () => {
    expect(said(rubyModule(RUBY), true)).toEqual(APART);
  });

  it("serves both under both mounts when it isn't asked to tell them apart", () => {
    expect(said(typescriptModule(TYPESCRIPT), false)).toEqual([
      "GET /a/items items",
      "GET /a/more more",
      "GET /b/items items",
      "GET /b/more more",
    ]);
  });
});
