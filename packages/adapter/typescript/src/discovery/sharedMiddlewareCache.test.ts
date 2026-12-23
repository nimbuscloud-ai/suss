/**
 * Routes in two files that share a middleware from a third, over the
 * extraction cache. The middleware is summarized for whichever route the
 * run reaches first, so an edit to any of the three files has to leave
 * both routes with what a run without the cache gives them. A run from
 * source declines to cache, so `../version.js` is mocked here.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

vi.mock("../version.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../version.js")>()),
  declineWhenRunFromSource: (cacheDir: string | null) => cacheDir,
}));

import type { BehavioralSummary } from "@suss/behavioral-ir";
import type { CacheDiagnostic, PatternPack } from "@suss/extractor";
import type { createTypeScriptAdapter as createAdapter } from "../adapter.js";

const PACK: PatternPack = {
  name: "express",
  protocol: "http",
  languages: ["typescript"],
  discovery: [
    {
      kind: "handler",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [".get"],
      },
      bindingExtraction: {
        method: { type: "fromRegistration", position: "methodName" },
        path: { type: "fromArgument", position: 0 },
      },
      requiresImport: ["express"],
    },
    {
      kind: "middleware",
      match: {
        type: "registrationCall",
        importModule: "express",
        importName: "express",
        registrationChain: [],
      },
      wraps: { method: "use", targetPosition: 0, continuationParam: 2 },
      requiresImport: ["express"],
    },
  ],
  terminals: [
    {
      kind: "response",
      match: {
        type: "parameterMethodCall",
        parameterPosition: 1,
        methodChain: ["status", "json"],
      },
      extraction: { statusCode: { from: "argument", position: 0 } },
    },
  ],
  inputMapping: { type: "positionalParams", params: [] },
};

let dir: string;
let createTypeScriptAdapter: typeof createAdapter;

function write(name: string, text: string): void {
  fs.writeFileSync(path.join(dir, "src", name), text);
}

function guards(status: number): string {
  return `
    export const requires = (role: string) => (req: any, res: any, next: any) => {
      if (req.role !== role) { res.status(${status}).json({}); return; }
      next();
    };
    export const guard = requires("admin");
  `;
}

function routeFile(name: string, middleware: string): string {
  return `
    import express from "express";
    import { guard, requires } from "./guards";
    const app = express();
    app.get("/${name}", ${middleware}(req: any, res: any) => { res.status(200).json({}); });
  `;
}

async function run(cached: boolean): Promise<{
  summaries: BehavioralSummary[];
  kind: CacheDiagnostic["kind"] | undefined;
}> {
  const diagnostics: CacheDiagnostic[] = [];
  const noise = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const summaries = await createTypeScriptAdapter({
      tsConfigFilePath: path.join(dir, "tsconfig.json"),
      projectRoot: dir,
      frameworks: [PACK],
      cacheDir: cached ? path.join(dir, ".suss", "cache") : null,
      onCacheDiagnostic: (diagnostic) => diagnostics.push(diagnostic),
    }).extractAll();
    return { summaries, kind: diagnostics.at(-1)?.kind };
  } finally {
    noise.mockRestore();
  }
}

function statusesByPath(
  summaries: readonly BehavioralSummary[],
): Record<string, unknown[]> {
  return Object.fromEntries(
    summaries.flatMap((one) => {
      const semantics = one.identity.boundaryBinding?.semantics;
      const statuses = one.transitions.flatMap(({ output }) =>
        output.type === "response" && output.statusCode?.type === "literal"
          ? [output.statusCode.value]
          : [],
      );
      return semantics?.name === "rest" ? [[semantics.path, statuses]] : [];
    }),
  );
}

/** What a run that reuses some files says, checked against a run that reads them all. */
async function statusesAfterEdit(): Promise<Record<string, unknown[]>> {
  const partial = await run(true);
  const full = await run(false);
  expect(partial.kind).toBe("partial");
  expect(partial.summaries).toEqual(full.summaries);
  return statusesByPath(partial.summaries);
}

beforeAll(async () => {
  vi.resetModules();
  ({ createTypeScriptAdapter } = await import("../adapter.js"));
});

beforeEach(() => {
  dir = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "suss-shared-mw-")),
  );
  fs.mkdirSync(path.join(dir, "src"));
  fs.writeFileSync(
    path.join(dir, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noLib: true }, include: ["src"] }),
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe.each([
  ["a guard in a variable", "guard, "],
  ["a factory called in each route", `requires("admin"), `],
])("two route files that share %s", (_form, middleware) => {
  beforeEach(async () => {
    write("guards.ts", guards(403));
    write("orders.ts", routeFile("orders", middleware));
    write("users.ts", routeFile("users", middleware));
    write("other.ts", "export const other = 1;\n");
    const first = await run(true);
    expect(statusesByPath(first.summaries)).toEqual({
      "/orders": [403, 200],
      "/users": [403, 200],
    });
  });

  it("gives both the new status after an edit to the middleware's file", async () => {
    write("guards.ts", guards(401));

    expect(await statusesAfterEdit()).toEqual({
      "/orders": [401, 200],
      "/users": [401, 200],
    });
  });

  it.each([
    ["orders", "users"],
    ["users", "orders"],
  ])(
    "keeps it on the other route when %s stops listing it",
    async (edited, other) => {
      write(`${edited}.ts`, routeFile(edited, ""));

      expect(await statusesAfterEdit()).toEqual({
        [`/${edited}`]: [200],
        [`/${other}`]: [403, 200],
      });
    },
  );
});
