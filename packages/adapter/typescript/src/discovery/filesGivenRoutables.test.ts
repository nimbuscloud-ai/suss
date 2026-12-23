/**
 * filesGivenRoutables.test.ts, end to end from a tsconfig on disk, since
 * the files these tests are about are ones the import gate leaves out.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createTypeScriptAdapter } from "../adapter.js";

import type { CacheDiagnostic, PatternPack } from "@suss/extractor";

// A run from source declines to cache, and one test here needs it to.
vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

const pack: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: ["express", "Router"].map((importName) => ({
    kind: "handler",
    match: {
      type: "registrationCall",
      importModule: "express",
      importName,
      registrationChain: [".get"],
    },
    bindingExtraction: {
      method: { type: "fromRegistration", position: "methodName" },
      path: { type: "fromArgument", position: 0 },
    },
    mount: { method: "use", prefixPosition: 0, targetPosition: 1 },
    requiresImport: ["express"],
  })),
  terminals: [],
  inputMapping: { type: "positionalParams", params: [] },
};

const EXPRESS_TYPES = `
  declare module "express" {
    export interface Express { get(p: string, h: any): any; use(...a: any[]): any }
    export function Router(): Express;
    export default function express(): Express;
  }
`;

const LIST = "const list = (_req: any, res: any) => { res.json([]); };";

let root: string;

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "suss-given-")));
  write({
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "commonjs", strict: true, types: [] },
      include: ["src"],
    }),
    "src/express.d.ts": EXPRESS_TYPES,
  });
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function write(files: Record<string, string>): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

/** The routes a run over the project reports, `GET /tasks` for each. */
async function routes(
  options: {
    walkedDirectory?: string;
    frameworks?: PatternPack[];
    cacheDir?: string;
    onCacheDiagnostic?: (diagnostic: CacheDiagnostic) => void;
  } = {},
): Promise<string[]> {
  const summaries = await createTypeScriptAdapter({
    tsConfigFilePath: path.join(root, "tsconfig.json"),
    frameworks: [pack],
    cacheDir: null,
    ...options,
  }).extractAll();
  return summaries
    .flatMap((summary) => {
      const rest = summary.identity.boundaryBinding?.semantics;
      return rest?.name === "rest" ? [`${rest.method} ${rest.path}`] : [];
    })
    .sort();
}

const app = (body: string): string => `
  import express, { Router } from "express";
  import tasks from "./tasks";
  const app = express();
  ${body}
`;

describe("a file that registers on an app and imports no framework", () => {
  it("reads routes on an untyped parameter the app is passed to", async () => {
    write({
      "src/app.ts": app("tasks(app);"),
      "src/tasks.ts": `${LIST} export default function (app: any) { app.get("/tasks", list); }`,
    });
    expect(await routes()).toEqual(["GET /tasks"]);
  });

  it("follows the app through a file that only passes it on", async () => {
    write({
      "src/app.ts": app("tasks(app);"),
      "src/tasks.ts": `
        import { users } from "./users";
        export default function (app: any) { users(app); }
      `,
      "src/users.ts": `${LIST} export const users = (server: any) => { server.get("/users", list); };`,
    });
    expect(await routes()).toEqual(["GET /users"]);
  });

  it("gives the routes the path their router is mounted at", async () => {
    write({
      "src/app.ts": app(
        `const router = Router(); tasks(router); app.use("/api", router);`,
      ),
      "src/tasks.ts": `${LIST} export default function (router: any) { router.get("/tasks", list); }`,
    });
    expect(await routes()).toEqual(["GET /api/tasks"]);
  });

  it("reads routes on an app imported from the file that builds it", async () => {
    write({
      "src/server.ts": `import express from "express"; export const app = express();`,
      "src/tasks.ts": `import { app } from "./server"; ${LIST} app.get("/tasks", list);`,
    });
    expect(await routes()).toEqual(["GET /tasks"]);
  });

  it("reads no route from a file given something else with a get method", async () => {
    write({
      "src/app.ts": app("tasks(new Map());"),
      "src/tasks.ts": `${LIST} export default function (store: any) { store.get("/tasks", list); }`,
    });
    expect(await routes()).toEqual([]);
  });

  it("keeps to the directory the run walks", async () => {
    write({
      "src/web/app.ts": app("tasks(app);").replace("./tasks", "../tasks"),
      "src/tasks.ts": `${LIST} export default function (app: any) { app.get("/tasks", list); }`,
    });
    expect(
      await routes({ walkedDirectory: path.join(root, "src/web") }),
    ).toEqual([]);
  });

  it("gives a cached run the routes a run without the cache gives, after each edit", async () => {
    const seen: string[] = [];
    const cached = {
      cacheDir: path.join(root, ".suss/cache"),
      onCacheDiagnostic: ({ kind }: CacheDiagnostic) => {
        seen.push(kind);
      },
    };
    const caller = (body: string): string => `
      import { app } from "./server";
      import tasks from "./tasks";
      ${body}
    `;
    const registering = (route: string): string =>
      `${LIST} export default function (app: any) { app.get("${route}", list); }`;
    write({
      "src/server.ts": `import express from "express"; ${LIST} export const app = express(); app.get("/health", list);`,
      "src/caller.ts": caller(""),
      "src/tasks.ts": registering("/tasks"),
    });
    expect(await routes(cached)).toEqual(["GET /health"]);

    const edits: [Record<string, string>, string[]][] = [
      [
        { "src/caller.ts": caller("tasks(app);") },
        ["GET /health", "GET /tasks"],
      ],
      [{ "src/tasks.ts": registering("/jobs") }, ["GET /health", "GET /jobs"]],
      [{ "src/caller.ts": caller("") }, ["GET /health"]],
    ];
    for (const [files, expected] of edits) {
      write(files);
      expect(await routes(cached)).toEqual(expected);
      expect(await routes()).toEqual(expected);
    }
    // Each run after the first reused what the edit left alone.
    expect(seen.filter((kind) => kind === "partial")).toHaveLength(3);
  });

  it("reads a plugin's file again when another file changes how it's registered", async () => {
    const registering: PatternPack = {
      ...pack,
      plugins: {
        method: "register",
        targetPosition: 0,
        appParameter: 0,
        optionsPosition: 1,
        prefix: "prefix",
      },
    };
    const cacheDir = path.join(root, ".suss/cache");
    const server = (body: string): string => `
      import express from "express";
      import tasks from "./tasks";
      ${LIST}
      const app: any = express();
      app.get("/health", list);
      ${body}
    `;
    write({
      "src/server.ts": server(""),
      "src/tasks.ts": `import type { Express } from "express"; ${LIST} export default function (one: any) { one.get("/tasks", list); }`,
    });
    const edits: [string, string[]][] = [
      ["", ["GET /health"]],
      ["app.register(tasks);", ["GET /health", "GET /tasks"]],
      [
        `app.register(tasks, { prefix: "/v1" });`,
        ["GET /health", "GET /v1/tasks"],
      ],
      ["", ["GET /health"]],
    ];
    for (const [body, expected] of edits) {
      write({ "src/server.ts": server(body) });
      const frameworks = [registering];
      expect(await routes({ cacheDir, frameworks })).toEqual(expected);
      expect(await routes({ frameworks })).toEqual(expected);
    }
  });
});
